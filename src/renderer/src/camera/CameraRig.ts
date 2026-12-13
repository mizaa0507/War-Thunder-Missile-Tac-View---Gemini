import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import type { AircraftStateSnapshot, Quat, Vec3 } from '../aircraft/types'
import { CONFIG } from '../config'
import { Emitter } from '../core/Emitter'
import { getMissileNoseUnitVector, getMissileUpUnitVector } from '../missile/TrackingFoundation'
import { FreeFlyControls } from './FreeFlyControls'

export type CameraMode = 'orbit' | 'free' | 'follow' | 'chase' | 'seeker' | 'missile'

const MODE_CYCLE: readonly CameraMode[] = ['orbit', 'follow', 'chase', 'seeker', 'free']

export interface SeekerCameraPose {
  readonly position: Vec3
  readonly orientation: Quat
  readonly seekerAxisUnit: Vec3
  readonly fovDeg?: number
  readonly isLocked?: boolean
  /** Offset along missile nose vector from mesh origin to rendered nose apex (meters). */
  readonly noseOffsetMeters?: number
}

export interface CameraRigEvents extends Record<string, unknown> {
  mode: CameraMode
}

/**
 * Owns all camera control schemes (Orbit, Free, Follow, Chase) and switches
 * between them or between target aircraft smoothly without sudden jumps or jitter.
 */
export class CameraRig {
  readonly orbit: OrbitControls
  readonly free: FreeFlyControls
  readonly events = new Emitter<CameraRigEvents>()

  private _mode: CameraMode = 'orbit'
  private lastOrbitDistance = 1000
  private targetProvider: (() => AircraftStateSnapshot | undefined) | null = null
  private seekerPoseProvider: (() => SeekerCameraPose | undefined) | null = null
  private previousModeBeforeMissileCam: CameraMode = 'orbit'

  // Follow camera state (horizon-level spherical orbit around moving aircraft)
  private followAzimuth = Math.PI
  private followElevation: number = CONFIG.camera.follow.defaultElevationRad
  private followDistance: number = CONFIG.camera.follow.defaultDistance
  private followDragging = false
  private lastPointerX = 0
  private lastPointerY = 0

  // Chase camera state (damped pursuit behind aircraft velocity/attitude)
  private chaseDistance: number = CONFIG.camera.chase.defaultDistance
  private chaseHeading = 0
  private chasePitch = 0
  private chaseRoll = 0
  private chaseInitialized = false

  // Smooth transition state (interpolated in target-relative space to avoid lag/kinks)
  private transitionActive = false
  private transitionElapsed = 0
  private readonly transitionDuration: number = CONFIG.camera.transitionDuration
  private readonly transitionStartOffset = new THREE.Vector3()
  private readonly transitionStartQuat = new THREE.Quaternion()

  // Smooth orbit focus transition state
  private orbitTransitionActive = false
  private orbitTransitionElapsed = 0
  private readonly orbitStartPos = new THREE.Vector3()
  private readonly orbitEndPos = new THREE.Vector3()
  private readonly orbitStartTarget = new THREE.Vector3()
  private readonly orbitEndTarget = new THREE.Vector3()

  // Scratch objects
  private readonly tmpVec = new THREE.Vector3()
  private readonly tmpTargetPos = new THREE.Vector3()
  private readonly tmpDesiredOffset = new THREE.Vector3()
  private readonly tmpDesiredPos = new THREE.Vector3()
  private readonly tmpLookAt = new THREE.Vector3()
  private readonly tmpUp = new THREE.Vector3()
  private readonly tmpMat = new THREE.Matrix4()
  private readonly tmpDesiredQuat = new THREE.Quaternion()

  constructor(
    readonly camera: THREE.PerspectiveCamera,
    private readonly dom: HTMLElement
  ) {
    const o = new OrbitControls(camera, dom)
    o.enableDamping = true
    o.dampingFactor = 0.08
    o.screenSpacePanning = false // pan across the ground plane
    o.zoomToCursor = true
    o.minDistance = CONFIG.camera.orbit.minDistance
    o.maxDistance = CONFIG.camera.orbit.maxDistance
    o.maxPolarAngle = Math.PI * 0.495 // stay above the horizon
    o.zoomSpeed = 1.2
    this.orbit = o

    this.free = new FreeFlyControls(camera, dom)

    dom.addEventListener('pointerdown', this.onPointerDown)
    window.addEventListener('pointerup', this.onPointerUp)
    window.addEventListener('pointermove', this.onPointerMove)
    dom.addEventListener('wheel', this.onWheel, { passive: false })

    this.home()
  }

  get mode(): CameraMode {
    return this._mode
  }

  /** Current camera-to-target distance in Orbit, Follow, or Chase mode. */
  get activeRange(): number {
    if (this._mode === 'orbit') {
      return this.camera.position.distanceTo(this.orbit.target)
    }
    if (this._mode === 'seeker' || this._mode === 'missile') {
      return 0
    }
    const target = this.targetProvider?.()
    if (target) {
      this.tmpTargetPos.set(target.position.x, target.position.y, target.position.z)
      return this.camera.position.distanceTo(this.tmpTargetPos)
    }
    return this._mode === 'follow' ? this.followDistance : this.chaseDistance
  }

  /** Register a provider returning the selected aircraft's alpha-interpolated state. */
  setTargetProvider(provider: () => AircraftStateSnapshot | undefined): void {
    this.targetProvider = provider
  }

  /** Register a provider returning the missile seeker camera pose. */
  setSeekerPoseProvider(provider: () => SeekerCameraPose | undefined): void {
    this.seekerPoseProvider = provider
  }

  /** Notify the rig that the selected aircraft or launcher focus changed so camera transitions smoothly. */
  notifyTargetChanged(): void {
    const target = this.targetProvider?.()
    if (!target) return

    if (this._mode === 'follow' || this._mode === 'chase') {
      if (this._mode === 'follow') {
        this.followAzimuth = target.headingRad + Math.PI
      } else {
        this.chaseHeading = target.headingRad
        this.chasePitch = target.pitchRad
        this.chaseRoll = target.rollRad
        this.chaseInitialized = true
      }
      this.beginTargetTransition(target)
    } else if (this._mode === 'orbit') {
      this.orbitStartPos.copy(this.camera.position)
      this.orbitStartTarget.copy(this.orbit.target)
      this.orbitEndTarget.set(target.position.x, target.position.y, target.position.z)

      // Preserve current camera offset direction at a comfortable tactical inspection range
      this.tmpVec.copy(this.camera.position).sub(this.orbit.target)
      if (this.tmpVec.lengthSq() < 1) this.tmpVec.set(-180, 90, 240)
      const desiredDist = THREE.MathUtils.clamp(this.tmpVec.length(), 160, 1200)
      this.tmpVec.setLength(desiredDist)
      if (this.orbitEndTarget.y + this.tmpVec.y < 25) {
        this.tmpVec.y = Math.max(40, 25 - this.orbitEndTarget.y)
      }
      this.orbitEndPos.copy(this.orbitEndTarget).add(this.tmpVec)
      this.orbitTransitionElapsed = 0
      this.orbitTransitionActive = true
    }
  }

  setMode(mode: CameraMode): void {
    if (mode === this._mode) return
    const prevMode = this._mode

    if (prevMode === 'orbit') {
      this.lastOrbitDistance = this.camera.position.distanceTo(this.orbit.target)
    } else if (prevMode === 'seeker' || prevMode === 'missile') {
      this.camera.fov = CONFIG.camera.fov
      this.camera.near = CONFIG.camera.near
      this.camera.updateProjectionMatrix()
    }

    // Disable all mode-specific controls first
    this.orbit.enabled = false
    this.free.enabled = false
    this.followDragging = false
    this.orbitTransitionActive = false

    const target = this.targetProvider?.()

    if (mode === 'free') {
      this.transitionActive = false
      this.camera.up.set(0, 1, 0)
      this.free.syncFromCamera()
      this.free.enabled = true
    } else if (mode === 'seeker') {
      this.transitionActive = false
      this.camera.fov = 40
      this.camera.near = 0.1
      this.camera.updateProjectionMatrix()
    } else if (mode === 'missile') {
      this.transitionActive = false
      this.camera.fov = 60
      this.camera.near = 0.1
      this.camera.updateProjectionMatrix()
    } else if (mode === 'orbit') {
      this.transitionActive = false
      this.camera.up.set(0, 1, 0)

      if ((prevMode === 'follow' || prevMode === 'chase') && target) {
        this.orbit.target.set(target.position.x, target.position.y, target.position.z)
      } else {
        // Place the orbit pivot in front of the camera: on the ground if looking down, else at last distance.
        const fwd = this.camera.getWorldDirection(this.tmpVec)
        let dist = this.lastOrbitDistance
        if (fwd.y < -0.05) dist = -this.camera.position.y / fwd.y
        dist = THREE.MathUtils.clamp(dist, CONFIG.camera.orbit.minDistance * 2, 50_000)
        this.orbit.target.copy(this.camera.position).addScaledVector(fwd, dist)
      }
      this.orbit.enabled = true
      this.orbit.update()
    } else if (mode === 'follow') {
      if (target) {
        // Initialize follow camera behind and slightly above the aircraft's current heading
        this.followAzimuth = target.headingRad + Math.PI
        this.followElevation = CONFIG.camera.follow.defaultElevationRad
        this.beginTargetTransition(target)
      }
    } else if (mode === 'chase') {
      if (target) {
        this.chaseHeading = target.headingRad
        this.chasePitch = target.pitchRad
        this.chaseRoll = target.rollRad
        this.chaseInitialized = true
        this.beginTargetTransition(target)
      }
    }

    this._mode = mode
    this.events.emit('mode', mode)
  }

  /** Toggle forward-looking nose POV Missile Camera (U key). Restores previous mode on toggle off. */
  toggleMissileCamera(): void {
    if (this._mode === 'missile') {
      const restoreMode =
        this.previousModeBeforeMissileCam === 'missile'
          ? 'orbit'
          : this.previousModeBeforeMissileCam
      this.setMode(restoreMode)
    } else {
      const pose = this.seekerPoseProvider?.()
      if (!pose) {
        // Missile camera unavailable if no active missile
        return
      }
      this.previousModeBeforeMissileCam = this._mode === 'seeker' ? 'orbit' : this._mode
      this.setMode('missile')
    }
  }

  /** Cycle through camera modes: Orbit -> Follow -> Chase -> Free -> Orbit. */
  toggleMode(): void {
    const idx = MODE_CYCLE.indexOf(this._mode)
    const next = idx === -1 ? 'orbit' : MODE_CYCLE[(idx + 1) % MODE_CYCLE.length]
    this.setMode(next)
  }

  /** Return to the default viewpoint for the current mode. */
  home(): void {
    const target = this.targetProvider?.()
    if ((this._mode === 'follow' || this._mode === 'chase') && target) {
      this.followDistance = CONFIG.camera.follow.defaultDistance
      this.followElevation = CONFIG.camera.follow.defaultElevationRad
      this.followAzimuth = target.headingRad + Math.PI
      this.chaseDistance = CONFIG.camera.chase.defaultDistance
      this.chaseHeading = target.headingRad
      this.chasePitch = target.pitchRad
      this.chaseRoll = target.rollRad
      this.beginTargetTransition(target)
      return
    }

    this.transitionActive = false
    this.orbitTransitionActive = false
    this.camera.up.set(0, 1, 0)
    const { position, target: homeTarget } = CONFIG.camera.home
    this.camera.position.set(...position)
    this.orbit.target.set(...homeTarget)
    this.camera.lookAt(this.orbit.target)
    this.orbit.update()
    this.free.syncFromCamera()
  }

  /** Real-time update; independent of the simulation clock. */
  update(realDt: number): void {
    const dt = Math.min(Math.max(realDt, 0), 0.1)

    if (this._mode === 'orbit') {
      if (this.orbitTransitionActive) {
        this.orbitTransitionElapsed += dt
        const u = Math.min(1, this.orbitTransitionElapsed / this.transitionDuration)
        const s = u * u * (3 - 2 * u)
        this.camera.position.lerpVectors(this.orbitStartPos, this.orbitEndPos, s)
        this.orbit.target.lerpVectors(this.orbitStartTarget, this.orbitEndTarget, s)
        if (u >= 1) this.orbitTransitionActive = false
      }
      this.orbit.update(dt)
      return
    }
    if (this._mode === 'free') {
      this.free.update(dt)
      return
    }
    if (this._mode === 'seeker') {
      const pose = this.seekerPoseProvider?.()
      if (pose) {
        const nose = getMissileNoseUnitVector(pose.orientation)
        // Position camera at actual seeker head on the nose, slightly forward (+0.12m) to avoid geometry clipping
        const noseDist = (pose.noseOffsetMeters ?? 3.7) + 0.12
        this.camera.position.set(
          pose.position.x + nose.x * noseDist,
          pose.position.y + nose.y * noseDist,
          pose.position.z + nose.z * noseDist
        )
        const missileUp = getMissileUpUnitVector(pose.orientation)
        const camFwd = this.tmpVec
          .set(pose.seekerAxisUnit.x, pose.seekerAxisUnit.y, pose.seekerAxisUnit.z)
          .normalize()
        const camUp = this.tmpUp.set(missileUp.x, missileUp.y, missileUp.z)
        let camRight = this.tmpDesiredOffset.crossVectors(camFwd, camUp).normalize()
        if (camRight.lengthSq() < 1e-4) {
          camRight.set(1, 0, 0)
        }
        const orthoUp = this.tmpDesiredPos.crossVectors(camRight, camFwd).normalize()
        this.tmpMat.makeBasis(camRight, orthoUp, this.tmpLookAt.copy(camFwd).negate())
        this.camera.quaternion.setFromRotationMatrix(this.tmpMat)
      }
      return
    }
    if (this._mode === 'missile') {
      const pose = this.seekerPoseProvider?.()
      if (pose) {
        const nose = getMissileNoseUnitVector(pose.orientation)
        // Position camera at actual missile nose apex (+0.12m to prevent mesh clipping)
        const noseDist = (pose.noseOffsetMeters ?? 3.7) + 0.12
        this.camera.position.set(
          pose.position.x + nose.x * noseDist,
          pose.position.y + nose.y * noseDist,
          pose.position.z + nose.z * noseDist
        )
        const missileUp = getMissileUpUnitVector(pose.orientation)
        // Fixed forward-looking nose POV along missile body longitudinal forward axis (never auto-centering target)
        const camFwd = this.tmpVec.set(nose.x, nose.y, nose.z).normalize()
        const camUp = this.tmpUp.set(missileUp.x, missileUp.y, missileUp.z)
        let camRight = this.tmpDesiredOffset.crossVectors(camFwd, camUp).normalize()
        if (camRight.lengthSq() < 1e-4) {
          camRight.set(1, 0, 0)
        }
        const orthoUp = this.tmpDesiredPos.crossVectors(camRight, camFwd).normalize()
        this.tmpMat.makeBasis(camRight, orthoUp, this.tmpLookAt.copy(camFwd).negate())
        this.camera.quaternion.setFromRotationMatrix(this.tmpMat)
      } else {
        // Missile no longer active: restore previous mode
        const restore =
          this.previousModeBeforeMissileCam === 'missile'
            ? 'orbit'
            : this.previousModeBeforeMissileCam
        this.setMode(restore)
      }
      return
    }

    const target = this.targetProvider?.()
    if (!target) return

    this.tmpTargetPos.set(target.position.x, target.position.y, target.position.z)

    if (this._mode === 'follow') {
      this.computeFollowPose(this.tmpTargetPos, this.tmpDesiredOffset, this.tmpDesiredQuat)
    } else {
      this.computeChasePose(target, dt, this.tmpDesiredOffset, this.tmpDesiredQuat)
    }

    if (this.transitionActive) {
      this.transitionElapsed += dt
      const u = Math.min(1, this.transitionElapsed / this.transitionDuration)
      // Smooth cubic ease-in-out in target-relative space
      const s = u * u * (3 - 2 * u)

      this.tmpVec.lerpVectors(this.transitionStartOffset, this.tmpDesiredOffset, s)
      this.camera.position.copy(this.tmpTargetPos).add(this.tmpVec)
      if (this.camera.position.y < 2) this.camera.position.y = 2

      this.camera.quaternion.copy(this.transitionStartQuat).slerp(this.tmpDesiredQuat, s)

      if (u >= 1) {
        this.transitionActive = false
      }
    } else {
      this.camera.position.copy(this.tmpTargetPos).add(this.tmpDesiredOffset)
      if (this.camera.position.y < 2) this.camera.position.y = 2
      this.camera.quaternion.copy(this.tmpDesiredQuat)
    }
  }

  dispose(): void {
    this.orbit.dispose()
    this.free.dispose()
    this.dom.removeEventListener('pointerdown', this.onPointerDown)
    window.removeEventListener('pointerup', this.onPointerUp)
    window.removeEventListener('pointermove', this.onPointerMove)
    this.dom.removeEventListener('wheel', this.onWheel)
    this.events.clear()
  }

  // ------------------------------------------------------------------ Follow & Chase pose math

  private beginTargetTransition(target: AircraftStateSnapshot): void {
    this.tmpTargetPos.set(target.position.x, target.position.y, target.position.z)
    this.transitionStartOffset.copy(this.camera.position).sub(this.tmpTargetPos)
    this.transitionStartQuat.copy(this.camera.quaternion)
    this.transitionElapsed = 0
    this.transitionActive = true
  }

  private computeFollowPose(
    targetPos: THREE.Vector3,
    outOffset: THREE.Vector3,
    outQuat: THREE.Quaternion
  ): void {
    const horizDist = this.followDistance * Math.cos(this.followElevation)
    const vertDist = this.followDistance * Math.sin(this.followElevation)

    outOffset.set(
      horizDist * Math.sin(this.followAzimuth),
      vertDist,
      -horizDist * Math.cos(this.followAzimuth)
    )

    // Ensure camera stays above ground plane
    if (targetPos.y + outOffset.y < 3) {
      outOffset.y = 3 - targetPos.y
    }

    this.tmpDesiredPos.copy(targetPos).add(outOffset)
    this.tmpUp.set(0, 1, 0)
    this.camera.up.copy(this.tmpUp)
    this.tmpMat.lookAt(this.tmpDesiredPos, targetPos, this.tmpUp)
    outQuat.setFromRotationMatrix(this.tmpMat)
  }

  private computeChasePose(
    target: AircraftStateSnapshot,
    dt: number,
    outOffset: THREE.Vector3,
    outQuat: THREE.Quaternion
  ): void {
    const cfg = CONFIG.camera.chase
    if (!this.chaseInitialized) {
      this.chaseHeading = target.headingRad
      this.chasePitch = target.pitchRad
      this.chaseRoll = target.rollRad
      this.chaseInitialized = true
    } else {
      const k = 1 - Math.exp(-dt * 10)
      this.chaseHeading = lerpAngle(this.chaseHeading, target.headingRad, k)
      this.chasePitch += (target.pitchRad - this.chasePitch) * k
      this.chaseRoll += (target.rollRad - this.chaseRoll) * k
    }

    const scale = this.chaseDistance / cfg.defaultDistance
    const backDist = this.chaseDistance
    const upDist = cfg.heightOffset * Math.sqrt(scale)

    // Forward unit vector along damped chase attitude
    const cosP = Math.cos(this.chasePitch)
    const sinP = Math.sin(this.chasePitch)
    const sinH = Math.sin(this.chaseHeading)
    const cosH = Math.cos(this.chaseHeading)

    const fwdX = cosP * sinH
    const fwdY = sinP
    const fwdZ = -cosP * cosH

    // Position behind and above the aircraft
    outOffset.set(-fwdX * backDist, -fwdY * backDist + upDist, -fwdZ * backDist)
    if (target.position.y + outOffset.y < 3) {
      outOffset.y = 3 - target.position.y
    }

    this.tmpDesiredPos.set(
      target.position.x + outOffset.x,
      target.position.y + outOffset.y,
      target.position.z + outOffset.z
    )

    // Look slightly ahead of the aircraft along its velocity vector
    this.tmpLookAt.set(
      target.position.x + fwdX * cfg.lookAheadDistance,
      target.position.y + fwdY * cfg.lookAheadDistance + 2,
      target.position.z + fwdZ * cfg.lookAheadDistance
    )

    // Subtle bank coupling: tilt up vector slightly around forward axis
    const coupledRoll = this.chaseRoll * cfg.bankCoupling
    const rightX = cosH
    const rightZ = sinH
    const cosR = Math.cos(coupledRoll)
    const sinR = Math.sin(coupledRoll)
    this.tmpUp.set(-rightX * sinR, cosR, -rightZ * sinR).normalize()
    this.camera.up.copy(this.tmpUp)

    this.tmpMat.lookAt(this.tmpDesiredPos, this.tmpLookAt, this.tmpUp)
    outQuat.setFromRotationMatrix(this.tmpMat)
  }

  // ------------------------------------------------------------------ Pointer & Wheel input for Follow / Chase

  private readonly onPointerDown = (e: PointerEvent): void => {
    this.orbitTransitionActive = false
    if (this._mode !== 'follow') return
    if (e.button !== 0 && e.button !== 2) return
    this.followDragging = true
    this.lastPointerX = e.clientX
    this.lastPointerY = e.clientY
  }

  private readonly onPointerUp = (): void => {
    this.followDragging = false
  }

  private readonly onPointerMove = (e: PointerEvent): void => {
    if (this._mode !== 'follow' || !this.followDragging) return
    const dx = e.clientX - this.lastPointerX
    const dy = e.clientY - this.lastPointerY
    this.lastPointerX = e.clientX
    this.lastPointerY = e.clientY

    const sens = CONFIG.camera.follow.lookSensitivity
    this.followAzimuth = (this.followAzimuth + dx * sens + Math.PI * 2) % (Math.PI * 2)
    this.followElevation = THREE.MathUtils.clamp(
      this.followElevation + dy * sens,
      -0.35,
      Math.PI * 0.46
    )
  }

  private readonly onWheel = (e: WheelEvent): void => {
    if (this._mode !== 'follow' && this._mode !== 'chase') return
    e.preventDefault()
    const factor = Math.pow(1.14, Math.sign(e.deltaY))
    if (this._mode === 'follow') {
      const cfg = CONFIG.camera.follow
      this.followDistance = THREE.MathUtils.clamp(
        this.followDistance * factor,
        cfg.minDistance,
        cfg.maxDistance
      )
    } else {
      const cfg = CONFIG.camera.chase
      this.chaseDistance = THREE.MathUtils.clamp(
        this.chaseDistance * factor,
        cfg.minDistance,
        cfg.maxDistance
      )
    }
  }
}

function lerpAngle(a: number, b: number, t: number): number {
  const twoPi = Math.PI * 2
  let diff = ((b - a + Math.PI) % twoPi) - Math.PI
  if (diff < -Math.PI) diff += twoPi
  return ((a + diff * t) % twoPi + twoPi) % twoPi
}
