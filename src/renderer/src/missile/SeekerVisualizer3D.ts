import * as THREE from 'three'
import type { Vec3 } from '../aircraft/types'
import { getMissileNoseUnitVector } from './TrackingFoundation'
import type { MissileStateSnapshot, MissileTrackingSnapshot } from './types'

export const DEBUG_SEEKER_CONE_LENGTH = 500
export const DEBUG_FORWARD_AXIS_LENGTH = 300
export const DEBUG_SEEKER_AXIS_LENGTH = 580

export interface SeekerVisualizer3DOptions {
  readonly showForwardAxis?: boolean
  readonly showSeekerAxis?: boolean
  readonly showFovCone?: boolean
  /** @deprecated Oversized gimbal envelope mesh removed per visual cleanup. Kept for option compatibility. */
  readonly showGimbalEnvelope?: boolean
  readonly showTargetLos?: boolean
}

/**
 * Real-time 3D tactical seeker debug overlay rendered in the Three.js scene.
 *
 * Visualizes:
 *  1. Missile longitudinal forward axis (nose centerline)
 *  2. Actual seeker gimbal pointing direction (seeker look axis)
 *  3. Seeker instantaneous FOV cone (transparent capture volume)
 *  4. Target line-of-sight ray toward Fighter B
 *
 * (The oversized gimbal envelope cone and pre-launch rings have been removed
 * to eliminate scene clutter and keep the tactical view clean and readable.)
 *
 * Originates from the actual missile nose/seeker head both BEFORE launch (attached)
 * and AFTER launch (in-flight).
 * Uses transparent geometry (depthWrite: false) to prevent obscuring aircraft or missile meshes.
 * Strictly decoupled from simulation state (read-only visual consumer).
 */
export class SeekerVisualizer3D {
  readonly root = new THREE.Group()

  // Overall master toggle
  enabled = true

  // Visibility flags: 3D cone meshes removed from tactical view; directional rays preserved
  showForwardAxis = true
  showSeekerAxis = true
  showFovCone = false
  showTargetLos = true

  // Camera state for separating 2D and 3D visualization
  isSeekerCamActive = false
  showConesInSeekerCam = false

  // 1. Missile Forward Axis (Centerline ray)
  private readonly forwardAxisLine: THREE.Line
  private readonly forwardAxisPositions = new Float32Array(6)

  // 2. Seeker Pointing Direction Ray
  private readonly seekerAxisLine: THREE.Line
  private readonly seekerAxisPositions = new Float32Array(6)

  // 3. Seeker FOV Cone (Transparent mesh + base wireframe ring)
  private readonly fovConeMesh: THREE.Mesh
  private readonly fovConeRing: THREE.LineLoop
  private readonly fovConeMat: THREE.MeshBasicMaterial
  private readonly fovRingMat: THREE.LineBasicMaterial

  // 3b. Configured Tracking Gate Cone (narrower IRCCM / tracking gate when modeled)
  private readonly gateConeMesh: THREE.Mesh
  private readonly gateConeRing: THREE.LineLoop
  private readonly gateConeMat: THREE.MeshBasicMaterial
  private readonly gateRingMat: THREE.LineBasicMaterial

  // 4. Target Line-Of-Sight Ray
  private readonly targetLosLine: THREE.Line
  private readonly targetLosPositions = new Float32Array(6)
  private readonly targetLosMat: THREE.LineDashedMaterial

  // Scratch objects for zero per-frame garbage
  private readonly tmpVec3A = new THREE.Vector3()
  private readonly tmpVec3B = new THREE.Vector3()
  private readonly tmpQuat = new THREE.Quaternion()
  private readonly zAxisNeg = new THREE.Vector3(0, 0, -1)

  private readonly disposables: { dispose(): void }[] = []

  constructor(scene: THREE.Scene, options: SeekerVisualizer3DOptions = {}) {
    this.root.name = 'SeekerVisualizer3D'
    if (options.showForwardAxis !== undefined) this.showForwardAxis = options.showForwardAxis
    if (options.showSeekerAxis !== undefined) this.showSeekerAxis = options.showSeekerAxis
    if (options.showFovCone !== undefined) this.showFovCone = options.showFovCone
    if (options.showTargetLos !== undefined) this.showTargetLos = options.showTargetLos

    // 1. Forward Axis Line (Missile Nose Centerline, extended tactical length)
    const fwdGeo = new THREE.BufferGeometry()
    fwdGeo.setAttribute('position', new THREE.BufferAttribute(this.forwardAxisPositions, 3))
    const fwdMat = new THREE.LineBasicMaterial({
      color: '#38bdf8', // Light sky blue
      transparent: true,
      opacity: 0.6,
      depthWrite: false
    })
    this.disposables.push(fwdGeo, fwdMat)
    this.forwardAxisLine = new THREE.Line(fwdGeo, fwdMat)
    this.forwardAxisLine.frustumCulled = false
    this.root.add(this.forwardAxisLine)

    // 2. Seeker Pointing Direction Line (extended tactical length)
    const seekerGeo = new THREE.BufferGeometry()
    seekerGeo.setAttribute('position', new THREE.BufferAttribute(this.seekerAxisPositions, 3))
    const seekerMat = new THREE.LineBasicMaterial({
      color: '#fbbf24', // Amber gold
      transparent: true,
      opacity: 0.9,
      depthWrite: false
    })
    this.disposables.push(seekerGeo, seekerMat)
    this.seekerAxisLine = new THREE.Line(seekerGeo, seekerMat)
    this.seekerAxisLine.frustumCulled = false
    this.root.add(this.seekerAxisLine)

    // 3. Seeker FOV Cone (Unit cone geometry opening along -Z, scaled dynamically to 500m)
    const fovUnitGeo = createUnitConeGeometryOpeningNegZ(32)
    this.disposables.push(fovUnitGeo)
    this.fovConeMat = new THREE.MeshBasicMaterial({
      color: '#10b981', // Emerald green
      transparent: true,
      opacity: 0.08, // Minimal transparent fill per readability refinement
      depthWrite: false,
      side: THREE.DoubleSide
    })
    this.disposables.push(this.fovConeMat)
    this.fovConeMesh = new THREE.Mesh(fovUnitGeo, this.fovConeMat)
    this.fovConeMesh.frustumCulled = false
    this.fovConeMesh.visible = this.showFovCone
    this.root.add(this.fovConeMesh)

    // FOV Cone End Ring (Clearly identifiable outer boundary)
    const ringGeo = createCircleGeometryZ(1, 32)
    this.disposables.push(ringGeo)
    this.fovRingMat = new THREE.LineBasicMaterial({
      color: '#22c55e', // Vibrant green
      transparent: true,
      opacity: 0.8,
      depthWrite: false
    })
    this.disposables.push(this.fovRingMat)
    this.fovConeRing = new THREE.LineLoop(ringGeo, this.fovRingMat)
    this.fovConeRing.frustumCulled = false
    this.fovConeRing.visible = this.showFovCone
    this.root.add(this.fovConeRing)

    // 3b. Configured Tracking Gate Cone (Amber / Yellow, minimal fill, distinct inner boundary)
    this.gateConeMat = new THREE.MeshBasicMaterial({
      color: '#f59e0b', // Warm Amber
      transparent: true,
      opacity: 0.14,
      depthWrite: false,
      side: THREE.DoubleSide
    })
    this.disposables.push(this.gateConeMat)
    this.gateConeMesh = new THREE.Mesh(fovUnitGeo, this.gateConeMat)
    this.gateConeMesh.frustumCulled = false
    this.gateConeMesh.visible = false

    this.gateRingMat = new THREE.LineBasicMaterial({
      color: '#fbbf24', // Amber/Yellow inner boundary ring
      transparent: true,
      opacity: 0.95,
      depthWrite: false
    })
    this.disposables.push(this.gateRingMat)
    this.gateConeRing = new THREE.LineLoop(ringGeo, this.gateRingMat)
    this.gateConeRing.frustumCulled = false
    this.gateConeRing.visible = false

    // 4. Target Line-Of-Sight Ray (Dashed line directly to target)
    const targetGeo = new THREE.BufferGeometry()
    targetGeo.setAttribute('position', new THREE.BufferAttribute(this.targetLosPositions, 3))
    this.targetLosMat = new THREE.LineDashedMaterial({
      color: '#a855f7', // Purple/Violet
      transparent: true,
      opacity: 0.65,
      dashSize: 12,
      gapSize: 8,
      depthWrite: false
    })
    this.disposables.push(targetGeo, this.targetLosMat)
    this.targetLosLine = new THREE.Line(targetGeo, this.targetLosMat)
    this.targetLosLine.frustumCulled = false
    this.root.add(this.targetLosLine)

    scene.add(this.root)
  }

  /**
   * Updates whether the Seeker View camera is active.
   * In Seeker Cam, world-space 3D cones are suppressed by default so the view
   * presents a clean 2D geometric seeker debug overlay without scene clutter.
   */
  setSeekerCamActive(active: boolean): void {
    this.isSeekerCamActive = active
    if (active && !this.showConesInSeekerCam) {
      this.root.visible = false
    } else if (!active && this.enabled) {
      this.root.visible = true
    }
  }

  /**
   * Updates 3D seeker debug geometry from pure simulation state snapshots.
   */
  update(
    missileState: MissileStateSnapshot,
    trackingSnapshot: MissileTrackingSnapshot | null,
    targetPosition: Vec3 | null,
    noseOffsetMeters = 0
  ): void {
    if (!this.enabled || missileState.lifecycleStatus === 'EXPIRED') {
      this.root.visible = false
      return
    }

    // Suppress world-space 3D cones in Seeker Cam by default per presentation separation
    if (this.isSeekerCamActive && !this.showConesInSeekerCam) {
      this.root.visible = false
      return
    }

    this.root.visible = true

    const nose = getMissileNoseUnitVector(missileState.orientation)
    // Anchor visualizer origin at the actual missile nose/seeker head
    const originX = missileState.position.x + nose.x * noseOffsetMeters
    const originY = missileState.position.y + nose.y * noseOffsetMeters
    const originZ = missileState.position.z + nose.z * noseOffsetMeters

    // Adaptive presentation-only cone length:
    // When a target is nearby (< 500m), adapt cone length so it ends right at the target
    // rather than penetrating through it. At long distances or without target, use DEBUG_SEEKER_CONE_LENGTH (500m).
    let coneLength = DEBUG_SEEKER_CONE_LENGTH
    if (targetPosition) {
      const targetDist = Math.hypot(
        targetPosition.x - originX,
        targetPosition.y - originY,
        targetPosition.z - originZ
      )
      if (targetDist > 0) {
        coneLength = Math.max(30, Math.min(DEBUG_SEEKER_CONE_LENGTH, targetDist))
      }
    }

    // 1. Update Missile Forward Axis Line (directional ray from nose)
    const fwdLen = this.showFovCone
      ? Math.min(DEBUG_FORWARD_AXIS_LENGTH, Math.max(60, coneLength * 0.8))
      : DEBUG_FORWARD_AXIS_LENGTH
    if (this.showForwardAxis) {
      this.forwardAxisLine.visible = true
      this.forwardAxisPositions[0] = originX
      this.forwardAxisPositions[1] = originY
      this.forwardAxisPositions[2] = originZ
      this.forwardAxisPositions[3] = originX + nose.x * fwdLen
      this.forwardAxisPositions[4] = originY + nose.y * fwdLen
      this.forwardAxisPositions[5] = originZ + nose.z * fwdLen
      this.forwardAxisLine.geometry.attributes.position.needsUpdate = true
    } else {
      this.forwardAxisLine.visible = false
    }

    const trk = trackingSnapshot
    if (!trk) {
      this.seekerAxisLine.visible = false
      this.fovConeMesh.visible = false
      this.fovConeRing.visible = false
      this.gateConeMesh.visible = false
      this.gateConeRing.visible = false
      this.targetLosLine.visible = false
      return
    }

    // Phase 4B.3.1: Strict Green vs Amber differentiation
    // Normal Seeker FOV: Emerald Green cone with Vibrant Green outer boundary ring
    this.fovConeMat.color.set('#10b981')
    this.fovRingMat.color.set('#22c55e')

    // Configured Tracking Gate: Warm Amber cone with Amber/Yellow inner boundary ring
    this.gateConeMat.color.set('#f59e0b')
    this.gateRingMat.color.set('#fbbf24')

    // 2. Update Seeker Pointing Direction Ray (directional ray along seeker line of sight)
    const seekerLen = this.showFovCone
      ? Math.min(DEBUG_SEEKER_AXIS_LENGTH, Math.max(70, coneLength * 1.15))
      : DEBUG_SEEKER_AXIS_LENGTH
    if (this.showSeekerAxis) {
      this.seekerAxisLine.visible = true
      const sx = trk.seekerAxisUnit.x
      const sy = trk.seekerAxisUnit.y
      const sz = trk.seekerAxisUnit.z
      this.seekerAxisPositions[0] = originX
      this.seekerAxisPositions[1] = originY
      this.seekerAxisPositions[2] = originZ
      this.seekerAxisPositions[3] = originX + sx * seekerLen
      this.seekerAxisPositions[4] = originY + sy * seekerLen
      this.seekerAxisPositions[5] = originZ + sz * seekerLen
      this.seekerAxisLine.geometry.attributes.position.needsUpdate = true
    } else {
      this.seekerAxisLine.visible = false
    }

    // 3. Update Seeker FOV Cone (opens along seekerAxisUnit from nose with exact physical FOV angle)
    const fovConeLength = coneLength
    if (this.showFovCone && typeof trk.seekerFovDeg === 'number') {
      const fovHalfRad = (trk.seekerFovDeg * 0.5 * Math.PI) / 180
      const fovRadius = Math.max(0.1, fovConeLength * Math.tan(fovHalfRad))
      this.fovConeMesh.visible = true
      this.fovConeRing.visible = true

      this.fovConeMesh.position.set(originX, originY, originZ)
      this.tmpVec3A.set(trk.seekerAxisUnit.x, trk.seekerAxisUnit.y, trk.seekerAxisUnit.z).normalize()
      this.tmpQuat.setFromUnitVectors(this.zAxisNeg, this.tmpVec3A)
      this.fovConeMesh.quaternion.copy(this.tmpQuat)
      this.fovConeMesh.scale.set(fovRadius, fovRadius, fovConeLength)

      // Ring positioned at end of FOV cone (along look axis)
      const ringPos = this.tmpVec3B.copy(this.tmpVec3A).multiplyScalar(fovConeLength).add(this.fovConeMesh.position)
      this.fovConeRing.position.copy(ringPos)
      this.fovConeRing.quaternion.copy(this.tmpQuat)
      this.fovConeRing.scale.set(fovRadius, fovRadius, 1)
    } else {
      this.fovConeMesh.visible = false
      this.fovConeRing.visible = false
    }

    // 3b. Update Tracking Gate Cone (narrower tracking/IRCCM gate sharing exact same display length and apex)
    if (this.showFovCone && typeof trk.gateWidthDeg === 'number') {
      if (!this.gateConeMesh.parent) {
        this.root.add(this.gateConeMesh)
        this.root.add(this.gateConeRing)
      }
      const gateHalfRad = (trk.gateWidthDeg * 0.5 * Math.PI) / 180
      const gateRadius = Math.max(0.05, fovConeLength * Math.tan(gateHalfRad))
      this.gateConeMesh.visible = true
      this.gateConeRing.visible = true

      this.gateConeMesh.position.set(originX, originY, originZ)
      this.tmpVec3A.set(trk.seekerAxisUnit.x, trk.seekerAxisUnit.y, trk.seekerAxisUnit.z).normalize()
      this.tmpQuat.setFromUnitVectors(this.zAxisNeg, this.tmpVec3A)
      this.gateConeMesh.quaternion.copy(this.tmpQuat)
      this.gateConeMesh.scale.set(gateRadius, gateRadius, fovConeLength)

      const gateRingPos = this.tmpVec3B.copy(this.tmpVec3A).multiplyScalar(fovConeLength).add(this.gateConeMesh.position)
      this.gateConeRing.position.copy(gateRingPos)
      this.gateConeRing.quaternion.copy(this.tmpQuat)
      this.gateConeRing.scale.set(gateRadius, gateRadius, 1)
    } else {
      this.gateConeMesh.visible = false
      this.gateConeRing.visible = false
    }

    // 4. Target Line-Of-Sight Ray (Missile nose to Fighter B)
    if (this.showTargetLos && targetPosition) {
      this.targetLosLine.visible = true
      this.targetLosPositions[0] = originX
      this.targetLosPositions[1] = originY
      this.targetLosPositions[2] = originZ
      this.targetLosPositions[3] = targetPosition.x
      this.targetLosPositions[4] = targetPosition.y
      this.targetLosPositions[5] = targetPosition.z
      this.targetLosLine.geometry.attributes.position.needsUpdate = true
      this.targetLosLine.computeLineDistances()
    } else {
      this.targetLosLine.visible = false
    }
  }

  toggleAll(visible?: boolean): void {
    const next = visible !== undefined ? visible : !this.enabled
    this.enabled = next
    if (this.isSeekerCamActive) {
      this.showConesInSeekerCam = next
    }
    this.root.visible = this.isSeekerCamActive ? (this.showConesInSeekerCam && next) : next
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose()
    this.root.removeFromParent()
  }
}

/**
 * Creates a unit open cone geometry with apex at (0, 0, 0) and base at Z = -1 with radius = 1.
 */
function createUnitConeGeometryOpeningNegZ(segments: number): THREE.BufferGeometry {
  const positions: number[] = []
  const step = (Math.PI * 2) / segments

  for (let i = 0; i < segments; i++) {
    const a1 = i * step
    const a2 = (i + 1) * step

    const x1 = Math.cos(a1)
    const y1 = Math.sin(a1)
    const x2 = Math.cos(a2)
    const y2 = Math.sin(a2)

    // Triangle: Apex (0, 0, 0), Base 1 (x1, y1, -1), Base 2 (x2, y2, -1)
    positions.push(0, 0, 0)
    positions.push(x1, y1, -1)
    positions.push(x2, y2, -1)
  }

  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geo.computeVertexNormals()
  return geo
}

/**
 * Creates a circle ring line loop geometry in the XY plane at Z = 0 with radius = 1.
 */
function createCircleGeometryZ(radius: number, segments: number): THREE.BufferGeometry {
  const points: number[] = []
  const step = (Math.PI * 2) / segments
  for (let i = 0; i < segments; i++) {
    const a = i * step
    points.push(Math.cos(a) * radius, Math.sin(a) * radius, 0)
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(points, 3))
  return geo
}

