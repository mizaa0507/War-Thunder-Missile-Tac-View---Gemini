import { quatFromAttitude } from '../aircraft/FlightPath'
import type { AircraftStateSnapshot, Quat, Vec3 } from '../aircraft/types'
import { Emitter } from '../core/Emitter'
import type { FixedStepSystem } from '../core/SimulationClock'
import type { SamLauncherState } from '../scenario/types'
import {
  DEFAULT_AAM_MISSILE_ID,
  getMissileDefinition
} from './definitions'
import {
  extractMissileTrackingAdapter,
  GeometricSeekerTracker
} from './TrackingFoundation'
import {
  GuidanceAutopilotOptions,
  ProportionalNavigationGuidance
} from './GuidanceSystem'
import type {
  MissileDefinition,
  MissileExtensionPorts,
  MissileGuidance,
  MissileGuidanceSnapshot,
  MissileId,
  MissileLifecycleStatus,
  MissileMotorStatus,
  MissileSeeker,
  MissileStateSnapshot,
  MissileTrackingProfileAdapter,
  MissileTrackingSnapshot
} from './types'

export interface MissileSystemOptions {
  readonly enableGuidance?: boolean
  readonly guidanceModel?: MissileGuidance
  readonly guidanceOptions?: GuidanceAutopilotOptions
}

export interface LaunchAamOptions {
  readonly launcherState: AircraftStateSnapshot
  readonly simTime: number
  readonly customLocalOffset?: Readonly<Vec3>
}

export interface LaunchSamOptions {
  readonly launcherState: SamLauncherState
  readonly simTime: number
  readonly targetPosition?: Readonly<Vec3>
  readonly customElevationDeg?: number
  readonly customAzimuthRad?: number
  readonly customLocalOffset?: Readonly<Vec3>
}

export interface MissileSystemEvents extends Record<string, unknown> {
  selectMissile: MissileId
  launch: MissileStateSnapshot
  expired: MissileStateSnapshot
  trackingStateChange: MissileTrackingSnapshot
  reset: void
}

const GRAVITY = 9.80665
const TWO_PI = Math.PI * 2
const DEG_TO_RAD = Math.PI / 180

// Standard ISA atmospheric constants
const ISA_RHO0 = 1.225 // kg/m^3 at sea level
const ISA_T0 = 288.15 // K at sea level
const ISA_LAPSE = 0.0065 // K/m troposphere temperature lapse rate
const ISA_TROPOPAUSE_M = 11_000 // m
const ISA_R = 287.058 // J/(kg*K) specific gas constant for dry air
const ISA_GAMMA = 1.4 // heat capacity ratio
const ISA_T11 = ISA_T0 - ISA_LAPSE * ISA_TROPOPAUSE_M // 216.65 K
const ISA_RHO11 =
  ISA_RHO0 * Math.pow(ISA_T11 / ISA_T0, GRAVITY / (ISA_R * ISA_LAPSE) - 1)

/**
 * Pure 120 Hz fixed-step simulation system for Phase 4A Missile Physics, Propulsion, and Aerodynamics.
 *
 * Key design properties:
 *  - Completely independent of Three.js rendering objects.
 *  - Identical physics engine for IR, SARH, ARH, and SAM missiles.
 *  - Supports ignition delay, single-stage, and multi-stage propulsion with continuous mass reduction.
 *  - Uses 2nd-order RK2 midpoint integration with ISA altitude-dependent air density, Mach wave drag, and gravity.
 *  - Exposes extension ports (`MissileExtensionPorts`) for future Phase 4B guidance, seekers, and IRCCM.
 */
export class MissileSystem implements FixedStepSystem {
  readonly events = new Emitter<MissileSystemEvents>()

  private _selectedMissileId: MissileId = DEFAULT_AAM_MISSILE_ID
  private _definition: MissileDefinition = getMissileDefinition(DEFAULT_AAM_MISSILE_ID)
  private _trackingAdapter: MissileTrackingProfileAdapter = extractMissileTrackingAdapter(
    this._definition
  )
  private _extensions: MissileExtensionPorts

  private _prev: MissileStateSnapshot
  private _curr: MissileStateSnapshot
  private _interpolated: MissileStateSnapshot

  /** Optional callback providing the current launcher pose while the missile is still ATTACHED. */
  private attachedLauncherProvider: (() => {
    position: Vec3
    velocity: Vec3
    headingRad: number
    pitchRad: number
    rollRad: number
    orientation: Quat
    simTime: number
  }) | null = null

  constructor(
    initialMissileId: MissileId = DEFAULT_AAM_MISSILE_ID,
    seekerModel?: MissileSeeker,
    guidanceModel?: MissileGuidance,
    options?: MissileSystemOptions
  ) {
    this._selectedMissileId = initialMissileId
    this._definition = getMissileDefinition(initialMissileId)
    this._trackingAdapter = extractMissileTrackingAdapter(this._definition)
    const guid =
      guidanceModel ??
      (options?.enableGuidance === true
        ? new ProportionalNavigationGuidance(this._definition, options?.guidanceOptions)
        : undefined)
    this._extensions = {
      seeker: seekerModel ?? new GeometricSeekerTracker(this._definition),
      guidance: guid
    }
    const initial = this.buildAttachedSnapshot(0)
    const initialWithTracking = this.evaluateSeekerStep(initial, 0)
    this._prev = initialWithTracking
    this._curr = initialWithTracking
    this._interpolated = initialWithTracking
  }

  // ---------------------------------------------------------------- configuration & extension ports

  setAttachedLauncherProvider(
    provider: () => {
      position: Vec3
      velocity: Vec3
      headingRad: number
      pitchRad: number
      rollRad: number
      orientation: Quat
      simTime: number
    }
  ): void {
    this.attachedLauncherProvider = provider
    if (this._curr.lifecycleStatus === 'ATTACHED') {
      this._extensions.seeker?.reset?.()
      this._extensions.guidance?.reset?.()
      const snap = this.evaluateSeekerStep(this.buildAttachedSnapshot(), 0)
      this._prev = snap
      this._curr = snap
      this._interpolated = snap
    }
  }

  setExtensionPorts(ports: MissileExtensionPorts): void {
    this._extensions = { ...this._extensions, ...ports }
    if (ports.seeker) {
      ports.seeker.configureForMissile?.(this._definition)
    }
    if (ports.guidance) {
      ports.guidance.configureForMissile?.(this._definition)
    }
    if (this._curr.lifecycleStatus === 'ATTACHED') {
      this._extensions.seeker?.reset?.()
      this._extensions.guidance?.reset?.()
      const snap = this.evaluateSeekerStep(this.buildAttachedSnapshot(this._curr.simTime), 0)
      this._prev = snap
      this._curr = snap
      this._interpolated = snap
    }
  }

  get extensionPorts(): Readonly<MissileExtensionPorts> {
    return this._extensions
  }

  get seekerModel(): MissileSeeker | undefined {
    return this._extensions.seeker
  }

  get guidanceModel(): MissileGuidance | undefined {
    return this._extensions.guidance
  }

  get guidanceSnapshot(): MissileGuidanceSnapshot | null {
    return this._curr.guidance ?? this._extensions.guidance?.getSnapshot?.() ?? null
  }

  enableGuidance(enabled: boolean = true, guidanceOptions?: GuidanceAutopilotOptions): void {
    if (enabled) {
      if (!this._extensions.guidance) {
        this._extensions.guidance = new ProportionalNavigationGuidance(this._definition, guidanceOptions)
      } else {
        this._extensions.guidance.configureForMissile?.(this._definition)
      }
    } else {
      this._extensions.guidance = undefined
    }
  }

  get trackingAdapter(): MissileTrackingProfileAdapter {
    return this._trackingAdapter
  }

  get trackingSnapshot(): MissileTrackingSnapshot | null {
    return this._curr.tracking ?? this._extensions.seeker?.getSnapshot?.() ?? null
  }

  get selectedMissileId(): MissileId {
    return this._selectedMissileId
  }

  get selectedDefinition(): MissileDefinition {
    return this._definition
  }

  selectMissile(id: MissileId): void {
    const def = getMissileDefinition(id)
    this._selectedMissileId = def.id
    this._definition = def
    this._trackingAdapter = extractMissileTrackingAdapter(def)
    this._extensions.seeker?.configureForMissile?.(def)
    this._extensions.guidance?.configureForMissile?.(def)
    if (this._curr.lifecycleStatus === 'ATTACHED') {
      const snap = this.evaluateSeekerStep(this.buildAttachedSnapshot(this._curr.simTime), 0)
      this._prev = snap
      this._curr = snap
      this._interpolated = snap
    }
    this.events.emit('selectMissile', def.id)
  }

  // ---------------------------------------------------------------- launch actions

  /**
   * Launch an air-to-air missile from Fighter A.
   *
   * - Inherits Fighter A's exact world velocity vector at release.
   * - Computes world launch position from Fighter A's position, attitude quaternion,
   *   and configurable local launch offset.
   * - Immediately detaches into an independent simulation entity.
   */
  launchFromAircraft(opts: LaunchAamOptions): MissileStateSnapshot {
    const def = this._definition
    const ac = opts.launcherState
    const localOffset = opts.customLocalOffset ?? def.localLaunchOffset
    const worldOffset = rotateVec3ByQuat(localOffset, ac.orientation)

    const position: Vec3 = {
      x: ac.position.x + worldOffset.x,
      y: Math.max(10, ac.position.y + worldOffset.y),
      z: ac.position.z + worldOffset.z
    }
    const ejectionBoost = def.startSpeedMps && def.startSpeedMps > 0 ? def.startSpeedMps : 0
    const noseDir = rotateVec3ByQuat({ x: 0, y: 0, z: -1 }, ac.orientation)
    const velocity: Vec3 = {
      x: ac.velocity.x + noseDir.x * ejectionBoost,
      y: ac.velocity.y + noseDir.y * ejectionBoost,
      z: ac.velocity.z + noseDir.z * ejectionBoost
    }
    const groundSpeed = Math.hypot(velocity.x, velocity.z)
    const headingRad =
      groundSpeed > 1e-3 ? normalizeAnglePositive(Math.atan2(velocity.x, -velocity.z)) : ac.headingRad
    const pitchRad = groundSpeed > 1e-3 ? Math.atan2(velocity.y, groundSpeed) : ac.pitchRad
    const rollRad = 0
    const orientation = quatFromAttitude(headingRad, pitchRad, rollRad)

    const rawInitial = this.buildFlightSnapshot({
      simTime: opts.simTime,
      elapsedFlightTimeSec: 0,
      position,
      velocity,
      acceleration: { x: 0, y: 0, z: 0 },
      headingRad,
      pitchRad,
      rollRad,
      orientation,
      distanceTraveledMeters: 0,
      forceExpired: false
    })
    this._extensions.guidance?.onLaunch?.(rawInitial)
    this._extensions.seeker?.onLaunch?.(rawInitial)
    const initial = this.evaluateSeekerStep(rawInitial, 0)

    this._prev = initial
    this._curr = initial
    this._interpolated = initial
    this.events.emit('launch', initial)
    return initial
  }

  /**
   * Launch a surface-to-air missile from the stationary ground SAM launcher.
   *
   * - Launches from the ground launcher's world position + rotated canister muzzle offset.
   * - Uses configurable launch azimuth and elevation angle (does NOT inherit aircraft velocity).
   * - Starts with a realistic canister ejection velocity along the launch rail direction.
   */
  launchFromSam(opts: LaunchSamOptions): MissileStateSnapshot {
    const def = this._definition
    const sam = opts.launcherState

    let azimuthRad = opts.customAzimuthRad
    if (azimuthRad === undefined) {
      if (opts.targetPosition) {
        const dx = opts.targetPosition.x - sam.position.x
        const dz = opts.targetPosition.z - sam.position.z
        azimuthRad = Math.hypot(dx, dz) > 1e-3 ? normalizeAnglePositive(Math.atan2(dx, -dz)) : sam.headingRad
      } else {
        azimuthRad = sam.headingRad
      }
    }

    const elevDeg = opts.customElevationDeg ?? def.samLaunchElevationDeg ?? 35
    const pitchRad = clamp(elevDeg * DEG_TO_RAD, 5 * DEG_TO_RAD, 85 * DEG_TO_RAD)
    const rollRad = 0
    const launchQuat = quatFromAttitude(azimuthRad, pitchRad, rollRad)

    const localOffset = opts.customLocalOffset ?? def.localLaunchOffset
    const yawOnlyQuat = quatFromAttitude(azimuthRad, 0, 0)
    const worldOffset = rotateVec3ByQuat(localOffset, yawOnlyQuat)

    const position: Vec3 = {
      x: sam.position.x + worldOffset.x,
      y: Math.max(2, sam.position.y + worldOffset.y),
      z: sam.position.z + worldOffset.z
    }

    // Canister gas-generator / rail ejection speed (uses workbook `Start speed: [m/s]` when positive, else 18.0 m/s)
    const ejectionSpeedMps =
      def.startSpeedMps !== undefined && def.startSpeedMps > 0 ? def.startSpeedMps : 18.0
    const cosPitch = Math.cos(pitchRad)
    const velocity: Vec3 = {
      x: ejectionSpeedMps * cosPitch * Math.sin(azimuthRad),
      y: ejectionSpeedMps * Math.sin(pitchRad),
      z: -ejectionSpeedMps * cosPitch * Math.cos(azimuthRad)
    }

    const rawInitial = this.buildFlightSnapshot({
      simTime: opts.simTime,
      elapsedFlightTimeSec: 0,
      position,
      velocity,
      acceleration: { x: 0, y: 0, z: 0 },
      headingRad: azimuthRad,
      pitchRad,
      rollRad,
      orientation: launchQuat,
      distanceTraveledMeters: 0,
      forceExpired: false
    })
    this._extensions.guidance?.onLaunch?.(rawInitial)
    this._extensions.seeker?.onLaunch?.(rawInitial)
    const initial = this.evaluateSeekerStep(rawInitial, 0)

    this._prev = initial
    this._curr = initial
    this._interpolated = initial
    this.events.emit('launch', initial)
    return initial
  }

  // ---------------------------------------------------------------- FixedStepSystem

  fixedUpdate(dt: number, simTime: number, _tick: number): void {
    if (this._curr.lifecycleStatus === 'ATTACHED') {
      const prevTrackState = this._curr.tracking?.trackingState
      this._prev = this._curr
      const rawSnap = this.buildAttachedSnapshot(simTime)
      if (this._extensions.guidance?.computeLateralAccelerationCommand) {
        this._extensions.guidance.computeLateralAccelerationCommand(rawSnap, dt, rawSnap.tracking)
      }
      const snap = this.evaluateSeekerStep(rawSnap, dt)
      this._curr = snap
      if (snap.tracking && snap.tracking.trackingState !== prevTrackState) {
        this.events.emit('trackingStateChange', snap.tracking)
      }
      return
    }

    if (this._curr.lifecycleStatus === 'EXPIRED') {
      this._prev = this._curr
      this._curr = {
        ...this._curr,
        simTime
      }
      return
    }

    this._prev = this._curr
    const prev = this._curr
    const t0 = prev.elapsedFlightTimeSec
    const t1 = t0 + dt
    const tMid = t0 + dt * 0.5

    // Evaluate step-averaged thrust over [t0, t1] and midpoint mass at tMid so stage
    // transitions and burnout boundaries inside dt are integrated with exact impulse.
    const avgThrustN = evaluateAverageThrustOverInterval(this._definition, t0, t1)
    const propMid = evaluatePropulsionAtTime(this._definition, tMid)
    const massMid = Math.max(0.05, propMid.currentMassKg)

    // Compute lateral acceleration command from guidance autopilot
    let lateralAccel: Vec3 = { x: 0, y: 0, z: 0 }
    if (this._extensions.guidance?.computeLateralAccelerationCommand) {
      lateralAccel = this._extensions.guidance.computeLateralAccelerationCommand(
        prev,
        dt,
        prev.tracking
      )
    }

    // Longitudinal thrust unit vector (aligned with current velocity or missile nose if speed ~ 0)
    const longDir0 = getLongitudinalDirection(prev.velocity, prev.orientation)

    // RK2 (Heun / Midpoint) step 1: acceleration at (pos0, vel0)
    const accel0 = computeTotalAcceleration(
      this._definition,
      prev.position,
      prev.velocity,
      longDir0,
      avgThrustN,
      massMid,
      lateralAccel
    )

    const velMid: Vec3 = {
      x: prev.velocity.x + accel0.ax * dt * 0.5,
      y: prev.velocity.y + accel0.ay * dt * 0.5,
      z: prev.velocity.z + accel0.az * dt * 0.5
    }
    const posMid: Vec3 = {
      x: prev.position.x + prev.velocity.x * dt * 0.5,
      y: Math.max(0, prev.position.y + prev.velocity.y * dt * 0.5),
      z: prev.position.z + prev.velocity.z * dt * 0.5
    }
    const longDirMid = getLongitudinalDirection(velMid, prev.orientation)

    // RK2 step 2: acceleration at (posMid, velMid)
    const accelMid = computeTotalAcceleration(
      this._definition,
      posMid,
      velMid,
      longDirMid,
      avgThrustN,
      massMid,
      lateralAccel
    )

    let nextVel: Vec3 = {
      x: prev.velocity.x + accelMid.ax * dt,
      y: prev.velocity.y + accelMid.ay * dt,
      z: prev.velocity.z + accelMid.az * dt
    }

    // Optional physical speed cap only if explicitly configured on the definition
    if (
      this._definition.aerodynamics.enforceListedMaxSpeedCap &&
      this._definition.referenceMaxSpeedMps !== undefined
    ) {
      const spd = Math.hypot(nextVel.x, nextVel.y, nextVel.z)
      if (spd > this._definition.referenceMaxSpeedMps) {
        const scale = this._definition.referenceMaxSpeedMps / spd
        nextVel = { x: nextVel.x * scale, y: nextVel.y * scale, z: nextVel.z * scale }
      }
    }

    const dx = 0.5 * (prev.velocity.x + nextVel.x) * dt
    const dy = 0.5 * (prev.velocity.y + nextVel.y) * dt
    const dz = 0.5 * (prev.velocity.z + nextVel.z) * dt

    const rawNextY = prev.position.y + dy
    const hitGround = rawNextY <= 0
    const nextPos: Vec3 = {
      x: prev.position.x + dx,
      y: Math.max(0, rawNextY),
      z: prev.position.z + dz
    }

    const stepDist = Math.hypot(
      nextPos.x - prev.position.x,
      nextPos.y - prev.position.y,
      nextPos.z - prev.position.z
    )
    const nextDistance = prev.distanceTraveledMeters + stepDist

    const nextSpeed = Math.hypot(nextVel.x, nextVel.y, nextVel.z)
    const nextGroundSpeed = Math.hypot(nextVel.x, nextVel.z)
    const nextHeading =
      nextGroundSpeed > 1e-3
        ? normalizeAnglePositive(Math.atan2(nextVel.x, -nextVel.z))
        : prev.headingRad
    const nextPitch =
      nextSpeed > 1e-3 ? Math.atan2(nextVel.y, nextGroundSpeed) : prev.pitchRad
    const nextRoll = 0
    const nextOrientation = quatFromAttitude(nextHeading, nextPitch, nextRoll)

    const flightTimeExpired = t1 >= this._definition.maxFlightTimeSec - 1e-9
    const rangeLimitExpired =
      this._definition.flightRangeLimitMeters !== undefined &&
      nextDistance >= this._definition.flightRangeLimitMeters
    const forceExpired = flightTimeExpired || rangeLimitExpired || hitGround

    const rawNextSnap = this.buildFlightSnapshot({
      simTime,
      elapsedFlightTimeSec: Math.min(t1, this._definition.maxFlightTimeSec),
      position: nextPos,
      velocity: forceExpired && hitGround ? { x: 0, y: 0, z: 0 } : nextVel,
      acceleration: { x: accelMid.ax, y: accelMid.ay, z: accelMid.az },
      headingRad: nextHeading,
      pitchRad: nextPitch,
      rollRad: nextRoll,
      orientation: nextOrientation,
      distanceTraveledMeters: nextDistance,
      forceExpired
    })
    const prevTrackState = prev.tracking?.trackingState
    const nextSnap = this.evaluateSeekerStep(rawNextSnap, dt)

    this._curr = nextSnap
    if (nextSnap.tracking && nextSnap.tracking.trackingState !== prevTrackState) {
      this.events.emit('trackingStateChange', nextSnap.tracking)
    }
    if (nextSnap.lifecycleStatus === 'EXPIRED' && prev.lifecycleStatus !== 'EXPIRED') {
      this.events.emit('expired', nextSnap)
    }
  }

  reset(): void {
    this._extensions.guidance?.reset?.()
    this._extensions.seeker?.reset?.()
    const rawInitial = this.buildAttachedSnapshot(0)
    const initial = this.evaluateSeekerStep(rawInitial, 0)
    this._prev = initial
    this._curr = initial
    this._interpolated = initial
    this.events.emit('reset', undefined)
  }

  // ---------------------------------------------------------------- interpolation & queries

  updateInterpolated(alpha: number): void {
    if (this._curr.lifecycleStatus === 'ATTACHED') {
      const snap = this.buildAttachedSnapshot(this._curr.simTime)
      this._interpolated = {
        ...snap,
        tracking: this._curr.tracking,
        guidance: this._curr.guidance
      }
      return
    }
    this._interpolated = interpolateMissileState(this._prev, this._curr, alpha)
  }

  private evaluateSeekerStep(
    baseSnap: MissileStateSnapshot,
    dt: number
  ): MissileStateSnapshot {
    const seeker = this._extensions.seeker
    let tracking: MissileTrackingSnapshot | undefined = undefined
    if (seeker?.updateSeeker) {
      tracking = seeker.updateSeeker(baseSnap, dt, this._extensions.targeting) ?? undefined
    }
    if (!tracking && seeker?.getSnapshot) {
      tracking = seeker.getSnapshot() ?? undefined
    }
    const guidSnap = this._extensions.guidance?.getSnapshot?.() ?? undefined
    let finalTracking = tracking ?? baseSnap.tracking
    if (finalTracking && guidSnap) {
      const isSteering = guidSnap.status === 'ACTIVE_GUIDANCE' && guidSnap.actualG > 0.05
      finalTracking = {
        ...finalTracking,
        steeringActive: isSteering,
        controlResponseStatus: isSteering ? 'ACTIVE_STEERING' : 'UNGUIDED_PHASE_4B1_NO_STEERING'
      }
    }
    return {
      ...baseSnap,
      tracking: finalTracking,
      guidance: guidSnap ?? baseSnap.guidance
    }
  }

  get state(): MissileStateSnapshot {
    return this._curr
  }

  get prevState(): MissileStateSnapshot {
    return this._prev
  }

  get interpolatedState(): MissileStateSnapshot {
    return this._interpolated
  }

  get isInFlight(): boolean {
    const s = this._curr.lifecycleStatus
    return s === 'LAUNCHED' || s === 'POWERED' || s === 'COASTING'
  }

  get isLaunched(): boolean {
    return this._curr.lifecycleStatus !== 'ATTACHED'
  }

  /**
   * Manually expire an in-flight missile (e.g. on confirmed target impact).
   * Freezes velocity and acceleration while preserving exact impact position.
   */
  forceExpire(_reason = 'IMPACT'): void {
    if (this._curr.lifecycleStatus === 'ATTACHED' || this._curr.lifecycleStatus === 'EXPIRED') return
    const prev = this._curr
    const expiredSnap = this.buildFlightSnapshot({
      simTime: prev.simTime,
      elapsedFlightTimeSec: prev.elapsedFlightTimeSec,
      position: { ...prev.position },
      velocity: { x: 0, y: 0, z: 0 },
      acceleration: { x: 0, y: 0, z: 0 },
      headingRad: prev.headingRad,
      pitchRad: prev.pitchRad,
      rollRad: prev.rollRad,
      orientation: { ...prev.orientation },
      distanceTraveledMeters: prev.distanceTraveledMeters,
      forceExpired: true
    })
    this._curr = expiredSnap
    this._interpolated = expiredSnap
    this.events.emit('expired', expiredSnap)
  }

  // ---------------------------------------------------------------- snapshot builders

  private buildAttachedSnapshot(simTimeOverride?: number): MissileStateSnapshot {
    const def = this._definition
    const launcher = this.attachedLauncherProvider?.()
    const simTime = simTimeOverride ?? launcher?.simTime ?? 0
    const localOffset = def.localLaunchOffset
    const orientation = launcher?.orientation ?? quatFromAttitude(0, 0, 0)
    const worldOffset = rotateVec3ByQuat(localOffset, orientation)

    const position: Vec3 = launcher
      ? {
          x: launcher.position.x + worldOffset.x,
          y: Math.max(2, launcher.position.y + worldOffset.y),
          z: launcher.position.z + worldOffset.z
        }
      : { x: 0, y: 1000, z: 0 }
    const velocity: Vec3 = launcher ? { ...launcher.velocity } : { x: 0, y: 0, z: 0 }
    const speed = Math.hypot(velocity.x, velocity.y, velocity.z)
    const atm = evaluateAtmosphere(position.y)
    const totalBurnSec = def.stages.reduce((acc, s) => acc + s.burnDurationSec, 0)

    return {
      missileId: def.id,
      missileName: def.name,
      category: def.category,
      guidanceClassification: def.guidanceClassification,
      simTime,
      lifecycleStatus: 'ATTACHED',
      motorStatus: 'ATTACHED',
      position,
      velocity,
      acceleration: { x: 0, y: 0, z: 0 },
      orientation,
      headingRad: launcher?.headingRad ?? 0,
      pitchRad: launcher?.pitchRad ?? 0,
      rollRad: launcher?.rollRad ?? 0,
      speed,
      mach: speed / atm.speedOfSoundMps,
      altitude: position.y,
      currentMassKg: def.initialMassKg,
      remainingPropellantKg: def.propellantMassKg,
      elapsedFlightTimeSec: 0,
      currentStageIndex: null,
      currentStageLabel: `Ready (${def.stages.length}-Stage)`,
      totalStages: def.stages.length,
      remainingStageBurnSec: def.stages[0]?.burnDurationSec ?? 0,
      remainingTotalBurnSec: totalBurnSec,
      currentThrustNewtons: 0,
      currentDragNewtons: 0,
      atmosphericDensityKgPerM3: atm.densityKgPerM3,
      distanceTraveledMeters: 0
    }
  }

  private buildFlightSnapshot(params: {
    simTime: number
    elapsedFlightTimeSec: number
    position: Vec3
    velocity: Vec3
    acceleration: Vec3
    headingRad: number
    pitchRad: number
    rollRad: number
    orientation: Quat
    distanceTraveledMeters: number
    forceExpired: boolean
  }): MissileStateSnapshot {
    const def = this._definition
    const prop = evaluatePropulsionAtTime(def, params.elapsedFlightTimeSec)
    const atm = evaluateAtmosphere(params.position.y)
    const speed = Math.hypot(params.velocity.x, params.velocity.y, params.velocity.z)
    const mach = speed / atm.speedOfSoundMps
    const dragN = computeAerodynamicDragMagnitude(def, atm.densityKgPerM3, speed, mach)

    const lifecycleStatus: MissileLifecycleStatus = params.forceExpired
      ? 'EXPIRED'
      : prop.lifecycleStatus
    const motorStatus: MissileMotorStatus = params.forceExpired ? 'EXPIRED' : prop.motorStatus
    const currentThrustNewtons = params.forceExpired ? 0 : prop.currentThrustNewtons

    return {
      missileId: def.id,
      missileName: def.name,
      category: def.category,
      guidanceClassification: def.guidanceClassification,
      simTime: params.simTime,
      lifecycleStatus,
      motorStatus,
      position: params.position,
      velocity: params.velocity,
      acceleration: params.acceleration,
      orientation: params.orientation,
      headingRad: params.headingRad,
      pitchRad: params.pitchRad,
      rollRad: params.rollRad,
      speed,
      mach,
      altitude: params.position.y,
      currentMassKg: prop.currentMassKg,
      remainingPropellantKg: prop.remainingPropellantKg,
      elapsedFlightTimeSec: params.elapsedFlightTimeSec,
      currentStageIndex: params.forceExpired ? null : prop.currentStageIndex,
      currentStageLabel: params.forceExpired ? 'Expired' : prop.currentStageLabel,
      totalStages: def.stages.length,
      remainingStageBurnSec: params.forceExpired ? 0 : prop.remainingStageBurnSec,
      remainingTotalBurnSec: params.forceExpired ? 0 : prop.remainingTotalBurnSec,
      currentThrustNewtons,
      currentDragNewtons: dragN,
      atmosphericDensityKgPerM3: atm.densityKgPerM3,
      distanceTraveledMeters: params.distanceTraveledMeters
    }
  }
}

// ============================================================================
// Pure Propulsion, Atmosphere, and Aerodynamics Functions (Exported for Testing)
// ============================================================================

export interface PropulsionEvaluation {
  readonly lifecycleStatus: MissileLifecycleStatus
  readonly motorStatus: MissileMotorStatus
  readonly currentStageIndex: number | null
  readonly currentStageLabel: string
  readonly currentThrustNewtons: number
  readonly currentMassKg: number
  readonly remainingPropellantKg: number
  readonly remainingStageBurnSec: number
  readonly remainingTotalBurnSec: number
}

/**
 * Evaluate exact instantaneous propulsion state at `elapsedFlightTimeSec` after launch.
 */
export function evaluatePropulsionAtTime(
  def: MissileDefinition,
  elapsedFlightTimeSec: number
): PropulsionEvaluation {
  const t = Math.max(0, elapsedFlightTimeSec)
  const totalBurnSec = def.stages.reduce((acc, s) => acc + s.burnDurationSec, 0)

  if (t >= def.maxFlightTimeSec - 1e-9) {
    return {
      lifecycleStatus: 'EXPIRED',
      motorStatus: 'EXPIRED',
      currentStageIndex: null,
      currentStageLabel: 'Expired',
      currentThrustNewtons: 0,
      currentMassKg: def.dryMassKg,
      remainingPropellantKg: 0,
      remainingStageBurnSec: 0,
      remainingTotalBurnSec: 0
    }
  }

  // 1. Ignition delay window before Stage 0 ignites
  if (t < def.ignitionDelaySec - 1e-9) {
    return {
      lifecycleStatus: 'LAUNCHED',
      motorStatus: 'IGNITION_DELAY',
      currentStageIndex: null,
      currentStageLabel: `Ignition Delay (${(def.ignitionDelaySec - t).toFixed(2)}s)`,
      currentThrustNewtons: 0,
      currentMassKg: def.initialMassKg,
      remainingPropellantKg: def.propellantMassKg,
      remainingStageBurnSec: def.ignitionDelaySec - t,
      remainingTotalBurnSec: totalBurnSec
    }
  }

  // 2. Check active propulsion stages in sequence (supports 0-burn ejection stages & inter-stage coast gaps)
  let stageCursor = def.ignitionDelaySec
  let consumedPropellantBeforeStage = 0
  let burnElapsedBeforeStage = 0

  for (let i = 0; i < def.stages.length; i++) {
    const stage = def.stages[i]
    const delayBeforeStage = stage.startDelayAfterPrevSec ?? 0

    // Optional inter-stage coast gap (e.g. PL-15 / I-Derby ER conditional Stage 2 activation time)
    if (delayBeforeStage > 0) {
      const burnStart = stageCursor + delayBeforeStage
      if (t < burnStart - 1e-9) {
        const remainingPropellantKg = Math.max(
          0,
          def.propellantMassKg - consumedPropellantBeforeStage
        )
        const currentMassKg = Math.max(
          def.dryMassKg,
          def.initialMassKg - consumedPropellantBeforeStage
        )
        const remainingTotalBurnSec = Math.max(0, totalBurnSec - burnElapsedBeforeStage)
        return {
          lifecycleStatus: 'COASTING',
          motorStatus: 'COASTING',
          currentStageIndex: null,
          currentStageLabel: `Stage ${i + 1} Delay (${(burnStart - t).toFixed(2)}s)`,
          currentThrustNewtons: 0,
          currentMassKg,
          remainingPropellantKg,
          remainingStageBurnSec: burnStart - t,
          remainingTotalBurnSec
        }
      }
      stageCursor = burnStart
    }

    // 0-duration stage (e.g. SATCP Mistral / Starstreak tube throw-off motor):
    // expends its propellant mass instantaneously at `stageCursor` without division by zero
    if (stage.burnDurationSec <= 1e-9) {
      consumedPropellantBeforeStage += stage.propellantMassKg
      continue
    }

    const stageEnd = stageCursor + stage.burnDurationSec

    if (t < stageEnd - 1e-9) {
      const inStageTime = Math.max(0, t - stageCursor)
      const stageFrac = clamp(inStageTime / stage.burnDurationSec, 0, 1)
      const consumedInStage = stage.propellantMassKg * stageFrac
      const totalConsumed = consumedPropellantBeforeStage + consumedInStage
      const remainingPropellantKg = Math.max(0, def.propellantMassKg - totalConsumed)
      const currentMassKg = Math.max(def.dryMassKg, def.initialMassKg - totalConsumed)
      const remainingStageBurnSec = Math.max(0, stageEnd - t)
      const remainingTotalBurnSec = Math.max(
        0,
        totalBurnSec - (burnElapsedBeforeStage + inStageTime)
      )

      return {
        lifecycleStatus: 'POWERED',
        motorStatus: stage.name,
        currentStageIndex: i,
        currentStageLabel: `Stage ${i + 1}/${def.stages.length} · ${stage.name}`,
        currentThrustNewtons: stage.thrustNewtons,
        currentMassKg,
        remainingPropellantKg,
        remainingStageBurnSec,
        remainingTotalBurnSec
      }
    }

    stageCursor = stageEnd
    consumedPropellantBeforeStage += stage.propellantMassKg
    burnElapsedBeforeStage += stage.burnDurationSec
  }

  // 3. Post-burnout unpowered coasting phase (or unpowered dart from t = 0)
  return {
    lifecycleStatus: 'COASTING',
    motorStatus: 'COASTING',
    currentStageIndex: null,
    currentStageLabel:
      def.stages.length === 0 ? 'Unpowered Dart (Coasting)' : 'Coasting (Unpowered)',
    currentThrustNewtons: 0,
    currentMassKg: def.dryMassKg,
    remainingPropellantKg: 0,
    remainingStageBurnSec: 0,
    remainingTotalBurnSec: 0
  }
}

/**
 * Compute time-averaged motor thrust over the step interval [t0, t1] so stage transitions
 * or burnout occurring mid-step deliver exact impulse regardless of step alignment.
 */
export function evaluateAverageThrustOverInterval(
  def: MissileDefinition,
  t0: number,
  t1: number
): number {
  const dt = t1 - t0
  if (dt <= 1e-12) return evaluatePropulsionAtTime(def, t0).currentThrustNewtons

  let impulse = 0
  let stageCursor = def.ignitionDelaySec
  for (const stage of def.stages) {
    stageCursor += stage.startDelayAfterPrevSec ?? 0
    if (stage.burnDurationSec <= 1e-9) {
      continue
    }
    const stageEnd = stageCursor + stage.burnDurationSec
    const overlapStart = Math.max(t0, stageCursor)
    const overlapEnd = Math.min(t1, Math.min(stageEnd, def.maxFlightTimeSec))
    if (overlapEnd > overlapStart) {
      impulse += stage.thrustNewtons * (overlapEnd - overlapStart)
    }
    stageCursor = stageEnd
  }
  return impulse / dt
}

/**
 * Evaluate International Standard Atmosphere (ISA) density and speed of sound at altitude `altitudeMeters`.
 */
export function evaluateAtmosphere(altitudeMeters: number): {
  densityKgPerM3: number
  temperatureKelvin: number
  speedOfSoundMps: number
} {
  const h = Math.max(0, altitudeMeters)
  if (h <= ISA_TROPOPAUSE_M) {
    const T = ISA_T0 - ISA_LAPSE * h
    const rho = ISA_RHO0 * Math.pow(T / ISA_T0, GRAVITY / (ISA_R * ISA_LAPSE) - 1)
    const a = Math.sqrt(ISA_GAMMA * ISA_R * T)
    return { densityKgPerM3: rho, temperatureKelvin: T, speedOfSoundMps: a }
  }

  const T = ISA_T11
  const rho = ISA_RHO11 * Math.exp((-GRAVITY * (h - ISA_TROPOPAUSE_M)) / (ISA_R * T))
  const a = Math.sqrt(ISA_GAMMA * ISA_R * T)
  return { densityKgPerM3: rho, temperatureKelvin: T, speedOfSoundMps: a }
}

/**
 * Compute Mach-dependent wave-drag factor phi(M):
 *  - Subsonic (M < 0.85): 1.0
 *  - Transonic rise (0.85 <= M < 1.25): smooth Hermite rise to transonic peak 2.15
 *  - Supersonic decay (M >= 1.25): Prandtl-Glauert-like decay toward supersonic asymptote
 */
export function evaluateMachWaveDragFactor(mach: number): number {
  const m = Math.max(0, mach)
  if (m < 0.85) return 1.0
  if (m < 1.25) {
    const u = (m - 0.85) / 0.4
    const s = u * u * (3 - 2 * u)
    return 1.0 + 1.15 * s
  }
  return 1.15 + 0.67 / Math.sqrt(Math.max(0.45, m * m - 0.89))
}

/**
 * Compute aerodynamic drag force magnitude in Newtons:
 *   F_drag = 0.5 * rho(h) * v^2 * A_ref * (baseZeroLiftCd * dragCoefficientMultiplier * phi(M))
 */
export function computeAerodynamicDragMagnitude(
  def: MissileDefinition,
  densityKgPerM3: number,
  speedMps: number,
  mach: number
): number {
  if (speedMps <= 1e-5) return 0
  const radius = def.aerodynamics.caliberMeters * 0.5
  const areaRef = Math.PI * radius * radius
  const cd =
    def.aerodynamics.baseZeroLiftCd *
    def.aerodynamics.dragCoefficientMultiplier *
    evaluateMachWaveDragFactor(mach)
  return 0.5 * densityKgPerM3 * speedMps * speedMps * areaRef * cd
}

function computeTotalAcceleration(
  def: MissileDefinition,
  pos: Readonly<Vec3>,
  vel: Readonly<Vec3>,
  longDir: Readonly<Vec3>,
  thrustNewtons: number,
  massKg: number,
  lateralAccel?: Readonly<Vec3>
): { ax: number; ay: number; az: number } {
  const atm = evaluateAtmosphere(pos.y)
  const speed = Math.hypot(vel.x, vel.y, vel.z)
  const mach = speed / atm.speedOfSoundMps
  const dragN = computeAerodynamicDragMagnitude(def, atm.densityKgPerM3, speed, mach)

  const invMass = 1 / Math.max(0.05, massKg)

  const thrustAx = thrustNewtons * longDir.x * invMass
  const thrustAy = thrustNewtons * longDir.y * invMass
  const thrustAz = thrustNewtons * longDir.z * invMass

  let dragAx = 0
  let dragAy = 0
  let dragAz = 0
  if (speed > 1e-5) {
    const dragScale = -dragN * invMass / speed
    dragAx = vel.x * dragScale
    dragAy = vel.y * dragScale
    dragAz = vel.z * dragScale
  }

  const latAx = lateralAccel?.x ?? 0
  const latAy = lateralAccel?.y ?? 0
  const latAz = lateralAccel?.z ?? 0

  return {
    ax: thrustAx + dragAx + latAx,
    ay: thrustAy + dragAy - GRAVITY + latAy,
    az: thrustAz + dragAz + latAz
  }
}

function getLongitudinalDirection(vel: Readonly<Vec3>, orientation: Readonly<Quat>): Vec3 {
  const spd = Math.hypot(vel.x, vel.y, vel.z)
  if (spd > 0.5) {
    return { x: vel.x / spd, y: vel.y / spd, z: vel.z / spd }
  }
  const nose = rotateVec3ByQuat({ x: 0, y: 0, z: -1 }, orientation)
  const len = Math.hypot(nose.x, nose.y, nose.z) || 1
  return { x: nose.x / len, y: nose.y / len, z: nose.z / len }
}

export function rotateVec3ByQuat(v: Readonly<Vec3>, q: Readonly<Quat>): Vec3 {
  // t = 2 * cross(q.xyz, v)
  const tx = 2 * (q.y * v.z - q.z * v.y)
  const ty = 2 * (q.z * v.x - q.x * v.z)
  const tz = 2 * (q.x * v.y - q.y * v.x)
  // v' = v + q.w * t + cross(q.xyz, t)
  return {
    x: v.x + q.w * tx + (q.y * tz - q.z * ty),
    y: v.y + q.w * ty + (q.z * tx - q.x * tz),
    z: v.z + q.w * tz + (q.x * ty - q.y * tx)
  }
}

export function interpolateMissileState(
  prev: MissileStateSnapshot,
  curr: MissileStateSnapshot,
  alpha: number
): MissileStateSnapshot {
  if (prev.lifecycleStatus === 'ATTACHED' || curr.lifecycleStatus === 'ATTACHED') {
    return curr
  }
  const a = clamp(alpha, 0, 1)
  return {
    ...curr,
    simTime: prev.simTime + (curr.simTime - prev.simTime) * a,
    position: {
      x: prev.position.x + (curr.position.x - prev.position.x) * a,
      y: prev.position.y + (curr.position.y - prev.position.y) * a,
      z: prev.position.z + (curr.position.z - prev.position.z) * a
    },
    velocity: {
      x: prev.velocity.x + (curr.velocity.x - prev.velocity.x) * a,
      y: prev.velocity.y + (curr.velocity.y - prev.velocity.y) * a,
      z: prev.velocity.z + (curr.velocity.z - prev.velocity.z) * a
    },
    speed: prev.speed + (curr.speed - prev.speed) * a,
    mach: prev.mach + (curr.mach - prev.mach) * a,
    altitude: prev.altitude + (curr.altitude - prev.altitude) * a,
    currentMassKg: prev.currentMassKg + (curr.currentMassKg - prev.currentMassKg) * a,
    remainingPropellantKg:
      prev.remainingPropellantKg + (curr.remainingPropellantKg - prev.remainingPropellantKg) * a,
    elapsedFlightTimeSec:
      prev.elapsedFlightTimeSec + (curr.elapsedFlightTimeSec - prev.elapsedFlightTimeSec) * a,
    distanceTraveledMeters:
      prev.distanceTraveledMeters + (curr.distanceTraveledMeters - prev.distanceTraveledMeters) * a,
    tracking: curr.tracking,
    guidance: curr.guidance
  }
}

function normalizeAnglePositive(rad: number): number {
  return ((rad % TWO_PI) + TWO_PI) % TWO_PI
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v))
}
