import type { Vec3 } from '../aircraft/types'
import { evaluateAtmosphere } from './MissileSystem'
import { extractMissileTrackingAdapter } from './TrackingFoundation'
import type {
  GuidancePhase,
  MissileDefinition,
  MissileGuidance,
  MissileGuidanceClassification,
  MissileGuidanceSnapshot,
  MissileGuidanceStatus,
  MissileMotorStatus,
  MissileStateSnapshot,
  MissileTrackingProfileAdapter,
  MissileTrackingSnapshot
} from './types'

const GRAVITY = 9.80665
const DEG_TO_RAD = Math.PI / 180

export interface AvailableGResult {
  /** Structural/fin aerodynamic ceiling in Gs (e.g. 11G for AIM-9B, 30G for AIM-9L). */
  readonly maxRatedG: number
  /** Speed and altitude-dependent aerodynamic G limit (proportional to dynamic pressure q / q_ref). */
  readonly speedDependentMaxG: number
  /** Pull limit schedule multiplier (0..1) based on elapsed flight time. */
  readonly pullScheduleLimit01: number
  /** Additional lateral G available from active thrust vectoring during motor burn. */
  readonly thrustVectoringG: number
  /** Net available lateral G taking all physical constraints into account. */
  readonly netAvailableG: number
  /** Local dynamic pressure in kPa. */
  readonly dynamicPressureKPa: number
}

export interface GuidanceAutopilotOptions {
  /** Actuator first-order lag time constant tau in seconds (default: 0.06s = 60ms). */
  readonly actuatorTimeConstantSec?: number
  /** Maximum lateral G onset rate in G/s (default: 80 G/s). */
  readonly maxGOnsetRatePerSec?: number
  /** Fallback Proportional Navigation constant if not specified in workbook (default: 4.0). */
  readonly defaultPnMultiplier?: number
  /** Reference indicated airspeed in m/s at which aerodynamic fins deliver full rated G (default: 500 m/s). */
  readonly defaultReferenceSpeedMps?: number
  /**
   * Whether to compensate for the normal component of gravity (-g_perp) in the guidance loop
   * to eliminate ballistic altitude sag at long ranges (default: true).
   */
  readonly enableGravityCompensation?: boolean
}

/**
 * Parses authoritative workbook `pullLimitSchedule` strings.
 *
 * Example formats:
 *  - `['0,35 s / 0%', '0,4 s / 100%']`
 *  - `['0.2 s / 0%', '0.3 s / 50%', '1.5 s / 75%', '3 s / 100%']`
 *
 * Returns a factor in [0, 1] representing the autopilot pull authority at `flightTimeSec`.
 */
export function parsePullLimitSchedule(
  schedule: readonly string[] | undefined,
  flightTimeSec: number
): number {
  if (!schedule || schedule.length === 0) return 1.0

  const points: { timeSec: number; factor: number }[] = []
  const regex = /(\d+(?:[.,]\d+)?)\s*s\s*\/\s*(\d+(?:[.,]\d+)?)\s*%/i

  for (const entry of schedule) {
    const match = regex.exec(entry)
    if (!match) continue
    const t = parseFloat(match[1].replace(',', '.'))
    const pct = parseFloat(match[2].replace(',', '.'))
    if (!isNaN(t) && !isNaN(pct)) {
      points.push({ timeSec: t, factor: Math.max(0, Math.min(1, pct / 100)) })
    }
  }

  if (points.length === 0) return 1.0
  points.sort((a, b) => a.timeSec - b.timeSec)

  if (flightTimeSec <= points[0].timeSec) {
    return points[0].factor
  }
  const last = points[points.length - 1]
  if (flightTimeSec >= last.timeSec) {
    return last.factor
  }

  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i]
    const p1 = points[i + 1]
    if (flightTimeSec >= p0.timeSec && flightTimeSec <= p1.timeSec) {
      const span = p1.timeSec - p0.timeSec
      if (span <= 1e-6) return p1.factor
      const u = (flightTimeSec - p0.timeSec) / span
      return p0.factor + (p1.factor - p0.factor) * u
    }
  }

  return 1.0
}

/**
 * Evaluates the physically available lateral G-limit for a missile given its current
 * flight conditions (altitude, airspeed, mass, motor status, and elapsed flight time).
 *
 * Physics Principles:
 *  1. Structural / aerodynamic rated G (from workbook `Maximum G-load:`).
 *  2. Aerodynamic lift scales with dynamic pressure q = 0.5 * rho(h) * v^2 relative to
 *     reference dynamic pressure q_ref = 0.5 * rho_0 * v_ref^2. At low airspeed or very high
 *     altitude, control fins cannot deliver full structural G.
 *  3. Thrust Vectoring (TVC): If enabled in workbook (`Thrust vectoring: true`), the deflected
 *     motor jet adds lateral acceleration while the rocket motor is burning (`BOOST` or `SUSTAIN`).
 *  4. Pull Limit Schedule: If specified in workbook (`Flight time when pull limit reaches:`),
 *     restricts autopilot authority during early post-launch flight.
 */
export function evaluateAvailableG(
  def: MissileDefinition,
  altitudeM: number,
  speedMps: number,
  motorStatus: MissileMotorStatus,
  flightTimeSec: number,
  massKg: number,
  currentThrustN: number = 0,
  defaultRefSpeedMps: number = 500
): AvailableGResult {
  // 1. Authoritative structural/fin rated G
  const flight = def.profile?.flight
  let maxRatedG = flight?.maxGLoad ?? flight?.maxLateralAccelG ?? null
  if (maxRatedG === null || maxRatedG <= 0) {
    // Isolated documented fallback for the 4/198 profiles lacking G-load in workbook
    maxRatedG = def.category === 'sam' ? 30.0 : 20.0
  }

  // 2. Reference dynamic pressure and speed-dependent aerodynamic ceiling
  const atm = evaluateAtmosphere(altitudeM)
  const rho0 = 1.225 // kg/m^3 sea level ISA
  const q = 0.5 * atm.densityKgPerM3 * speedMps * speedMps

  // Authoritative baseIndicatedAirSpeed from workbook (stored in km/h on the sheet, e.g. 1800 or 1620)
  let refSpeedMps = defaultRefSpeedMps
  const rawBias = def.profile?.seekerAndGuidance.baseIndicatedAirSpeedMps
  if (rawBias !== null && rawBias !== undefined && rawBias > 0) {
    // If > 200, it is in km/h; convert to m/s (1800 km/h -> 500 m/s; 1620 km/h -> 450 m/s)
    refSpeedMps = rawBias > 200 ? rawBias / 3.6 : rawBias
  }
  const qRef = 0.5 * rho0 * refSpeedMps * refSpeedMps

  // Aerodynamic authority factor (clamped to 1.0; fins cannot exceed rated structural G)
  const qRatio = qRef > 1 ? Math.min(1.0, q / qRef) : 1.0
  const speedDependentMaxG = maxRatedG * qRatio

  // 3. Thrust Vectoring lateral contribution during active motor burn
  let thrustVectoringG = 0
  const hasTvc = flight?.thrustVectoring === true
  const isBurning = motorStatus === 'BOOST' || motorStatus === 'SUSTAIN'
  if (hasTvc && isBurning && currentThrustN > 0 && massKg > 0.1) {
    const tvcAngleDeg = flight.thrustVectoringAngleDeg ?? 15.0
    const tvcSin = Math.sin(tvcAngleDeg * DEG_TO_RAD)
    const tvcForceN = currentThrustN * tvcSin
    thrustVectoringG = tvcForceN / (massKg * GRAVITY)
  }

  // 4. Autopilot pull limit schedule factor
  const pullScheduleLimit01 = parsePullLimitSchedule(flight?.pullLimitSchedule, flightTimeSec)

  // 5. Net available lateral G
  const combinedG = Math.min(maxRatedG, speedDependentMaxG + thrustVectoringG)
  const netAvailableG = Math.max(0, combinedG * pullScheduleLimit01)

  return {
    maxRatedG,
    speedDependentMaxG,
    pullScheduleLimit01,
    thrustVectoringG,
    netAvailableG,
    dynamicPressureKPa: q / 1000
  }
}

/**
 * Deterministic Proportional Navigation (PN) guidance and autopilot steering system.
 *
 * Implements:
 *  - 3D True/Pure Proportional Navigation guidance law: a_cmd = N * V_c * (omega_LOS x v_hat)
 *  - Strictly orthogonal lateral acceleration commands (zero longitudinal energy corruption)
 *  - Speed and altitude dependent aerodynamic control authority
 *  - Missile-specific G-limit enforcement from authoritative workbook profiles
 *  - Realistic autopilot actuator lag and rate-of-onset limits (no instantaneous impossible turns)
 *  - Clean separation of Commanded G, Available G, Actual G, and Saturation telemetry
 *  - Complete tracking integration: inactive during pre-launch delay, holds/decays on track loss,
 *    and restores steering upon valid reacquisition.
 */
export class ProportionalNavigationGuidance implements MissileGuidance {
  readonly id = 'proportional-navigation-pn'
  readonly modelLabel = 'Proportional Navigation (PN) Guidance & Autopilot'

  private _definition: MissileDefinition
  private _adapter: MissileTrackingProfileAdapter
  private readonly _actuatorTau: number
  private readonly _maxGOnsetRate: number
  private readonly _defaultPnMultiplier: number
  private readonly _defaultRefSpeedMps: number
  private readonly _enableGravityCompensation: boolean

  // Loft guidance configuration and state
  private _loftCapable: boolean = false
  private _loftAngleDeg: number | null = null
  private _loftTargetElevationDeg: number | null = null
  private _loftMaxTargetAngularChangeDegPerSec: number | null = null
  private _guidancePhase: 'DIRECT' | 'LOFT' | 'TERMINAL' = 'DIRECT'

  // Internal continuous state
  private _actualLateralAccel: Vec3 = { x: 0, y: 0, z: 0 }
  private _snapshot: MissileGuidanceSnapshot

  constructor(
    initialDefinition: MissileDefinition,
    options: GuidanceAutopilotOptions = {}
  ) {
    this._definition = initialDefinition
    this._adapter = extractMissileTrackingAdapter(initialDefinition)
    this._actuatorTau = options.actuatorTimeConstantSec ?? 0.06 // 60 ms
    this._maxGOnsetRate = options.maxGOnsetRatePerSec ?? 80.0 // 80 G/s
    this._defaultPnMultiplier = options.defaultPnMultiplier ?? 4.0
    this._defaultRefSpeedMps = options.defaultReferenceSpeedMps ?? 500.0
    this._enableGravityCompensation = options.enableGravityCompensation ?? true

    this.initializeLoftParameters()
    this._snapshot = this.createDefaultSnapshot('INACTIVE_ATTACHED', 0)
  }

  get guidanceType(): MissileGuidanceClassification {
    return this._definition.guidanceClassification
  }

  get guidancePhase(): GuidancePhase {
    return this._guidancePhase
  }

  get loftCapable(): boolean {
    return this._loftCapable
  }

  configureForMissile(def: MissileDefinition): void {
    this._definition = def
    this._adapter = extractMissileTrackingAdapter(def)
    this.initializeLoftParameters()
    this.reset()
  }

  private initializeLoftParameters(): void {
    const flight = this._definition.profile?.flight
    const caps = this._definition.profile?.identity.capabilities
    this._loftCapable = flight?.loft === true || caps?.loft === true
    this._loftAngleDeg = null
    this._loftTargetElevationDeg = null
    this._loftMaxTargetAngularChangeDegPerSec = null

    if (this._loftCapable && flight) {
      if (typeof flight.loftAngleRaw === 'number') {
        this._loftAngleDeg = flight.loftAngleRaw
      } else if (typeof flight.loftAngleRaw === 'string') {
        const m = /(\d+(?:\.\d+)?)/.exec(flight.loftAngleRaw)
        this._loftAngleDeg = m ? parseFloat(m[1]) : null
      }
      this._loftTargetElevationDeg = flight.loftTargetElevationDeg ?? null
      this._loftMaxTargetAngularChangeDegPerSec =
        flight.loftMaxTargetAngularChangeDegPerSec ?? null
    }

    this._guidancePhase = this._loftCapable ? 'LOFT' : 'DIRECT'
  }

  onLaunch(_state: MissileStateSnapshot): void {
    this._actualLateralAccel = { x: 0, y: 0, z: 0 }
    this._guidancePhase = this._loftCapable ? 'LOFT' : 'DIRECT'
    this._snapshot = this.createDefaultSnapshot('PRE_GUIDANCE_DELAY', 0)
  }

  reset(): void {
    this._actualLateralAccel = { x: 0, y: 0, z: 0 }
    this._guidancePhase = this._loftCapable ? 'LOFT' : 'DIRECT'
    this._snapshot = this.createDefaultSnapshot('INACTIVE_ATTACHED', 0)
  }

  getSnapshot(): MissileGuidanceSnapshot {
    return this._snapshot
  }

  /**
   * Computes the commanded lateral acceleration vector in world coordinates (m/s^2)
   * for the current simulation step `dt`.
   */
  computeLateralAccelerationCommand(
    missileState: MissileStateSnapshot,
    dt: number,
    tracking?: MissileTrackingSnapshot | null
  ): Vec3 {
    const def = this._definition
    const adapter = this._adapter
    const isAttached = missileState.lifecycleStatus === 'ATTACHED'

    // 1. Attached prior to launch: strictly zero steering
    if (isAttached) {
      this._actualLateralAccel = { x: 0, y: 0, z: 0 }
      this._snapshot = this.createDefaultSnapshot('INACTIVE_ATTACHED', missileState.simTime)
      return { x: 0, y: 0, z: 0 }
    }

    // 2. Evaluate available physical G capacity for current flight state
    const avail = evaluateAvailableG(
      def,
      missileState.altitude,
      missileState.speed,
      missileState.motorStatus,
      missileState.elapsedFlightTimeSec,
      missileState.currentMassKg,
      missileState.currentThrustNewtons,
      this._defaultRefSpeedMps
    )

    // 3. Check guidance window and seeker tracking state
    const isWindowOpen = tracking?.isGuidanceWindowOpen ?? false
    const isTracking = tracking?.trackingState === 'TRACKING'
    const kin = tracking?.kinematics ?? null

    let status: MissileGuidanceStatus = 'INACTIVE_ATTACHED'
    if (tracking?.guidanceActivationStatus === 'GUIDANCE_START_DELAY') {
      status = 'PRE_GUIDANCE_DELAY'
    } else if (tracking?.guidanceActivationStatus === 'GUIDANCE_DURATION_EXPIRED') {
      status = 'GUIDANCE_DURATION_EXPIRED'
    } else if (tracking?.trackingState === 'TRACK_LOST' || tracking?.trackingState === 'REACQUIRING') {
      status = 'TRACK_LOST_COAST'
    } else if (isWindowOpen && isTracking && kin) {
      status = 'ACTIVE_GUIDANCE'
    } else {
      status = 'PRE_GUIDANCE_DELAY'
    }

    // Proportional navigation constant N (from workbook, e.g. 4 for AIM-9, 6 for AIM-7 / MICA)
    const pnMultiplier = adapter.proportionalNavigationMultiplier ?? this._defaultPnMultiplier

    let commandedAccel: Vec3 = { x: 0, y: 0, z: 0 }
    let commandedG = 0
    let isSaturated = false

    // 4. Calculate Proportional Navigation guidance commands when active
    if (status === 'ACTIVE_GUIDANCE' && kin && missileState.speed > 1.0) {
      // Evaluate phase transition if currently in LOFT
      if (this._guidancePhase === 'LOFT') {
        let terminateLoft = false

        // 1. Target line-of-sight angular change condition
        if (
          this._loftMaxTargetAngularChangeDegPerSec !== null &&
          kin.losAngularRateDegPerSec > this._loftMaxTargetAngularChangeDegPerSec
        ) {
          terminateLoft = true
        }

        // 2. Target elevation angle condition (relative to horizon)
        // When missile climbs high above target, losElevationRad becomes negative.
        if (
          this._loftTargetElevationDeg !== null &&
          kin.losElevationRad * (180 / Math.PI) <= this._loftTargetElevationDeg
        ) {
          terminateLoft = true
        }

        // 3. Close-range terminal handoff safety (< 2500m)
        if (kin.rangeMeters < 2500) {
          terminateLoft = true
        }

        if (terminateLoft) {
          this._guidancePhase = 'TERMINAL'
        }
      }

      const vSpd = missileState.speed
      const vHat: Vec3 = {
        x: missileState.velocity.x / vSpd,
        y: missileState.velocity.y / vSpd,
        z: missileState.velocity.z / vSpd
      }

      // Closing velocity V_c: use closing speed, bounded below by a fraction of missile speed
      // so guidance remains responsive during lateral/rear pursuits
      const closingSpeed = kin.closingSpeedMps
      const effectiveVc = Math.max(closingSpeed, vSpd * 0.4, 40.0)

      // omega_LOS x v_hat: cross product of LOS rate vector and missile flight path unit vector
      const omega = kin.losAngularVelocityVecRadPerSec
      const crossX = omega.y * vHat.z - omega.z * vHat.y
      const crossY = omega.z * vHat.x - omega.x * vHat.z
      const crossZ = omega.x * vHat.y - omega.y * vHat.x

      // Commanded acceleration vector: a_cmd = N * V_c * (omega_LOS x v_hat) - g_perp
      const gain = pnMultiplier * effectiveVc
      let ax = gain * crossX
      let ay = gain * crossY
      let az = gain * crossZ

      // In LOFT phase: pitch steering toward designated climb angle
      if (this._guidancePhase === 'LOFT' && this._loftAngleDeg !== null) {
        const groundSpeed = Math.hypot(missileState.velocity.x, missileState.velocity.z)
        const currentPitchRad = Math.atan2(missileState.velocity.y, groundSpeed)
        const targetPitchRad = this._loftAngleDeg * DEG_TO_RAD
        const pitchErrorRad = targetPitchRad - currentPitchRad

        // Smooth pitch acceleration: a_pitch = k * v * sin(pitchError)
        // Proportional gain k = 2.5 s^-1 brings pitch smoothly to target climb angle without overshoot
        const loftPitchAccel = 2.5 * vSpd * Math.sin(pitchErrorRad)
        ay = loftPitchAccel
      }

      // Classical Gravity Bias / Compensation:
      // In Earth's gravitational field g = (0, -g0, 0), the normal gravity component
      // g_perp = g - (g · v_hat) * v_hat causes constant downward trajectory sag at long ranges.
      // Adding -g_perp = (0, g0, 0) - (g0 * v_hat.y) * v_hat supplies the required normal lift
      // so PN lateral guidance commands pure collision-course steering without gravity lag.
      if (this._enableGravityCompensation) {
        const gDotV = -GRAVITY * vHat.y
        ax += 0 - gDotV * vHat.x
        ay += GRAVITY - gDotV * vHat.y
        az += 0 - gDotV * vHat.z
      }

      // Strictly ensure orthogonal to flight path: a_lat = a - (a · v_hat) * v_hat
      const dotV = ax * vHat.x + ay * vHat.y + az * vHat.z
      ax -= dotV * vHat.x
      ay -= dotV * vHat.y
      az -= dotV * vHat.z

      const rawMag = Math.hypot(ax, ay, az)
      commandedG = rawMag / GRAVITY
      commandedAccel = { x: ax, y: ay, z: az }

      // Saturation against available lateral G
      isSaturated = commandedG > avail.netAvailableG + 1e-4

      const allowedG = Math.min(commandedG, avail.netAvailableG)
      const allowedMag = allowedG * GRAVITY

      let targetAccel: Vec3 = { x: 0, y: 0, z: 0 }
      if (rawMag > 1e-6) {
        const scale = allowedMag / rawMag
        targetAccel = { x: ax * scale, y: ay * scale, z: az * scale }
      }

      // 5. Continuous autopilot actuator dynamics (lag & G-onset rate limiter)
      if (dt > 1e-6) {
        const tau = Math.max(0.005, this._actuatorTau)
        const alpha = Math.min(1.0, dt / tau)

        // Raw lag step
        const dAx = (targetAccel.x - this._actualLateralAccel.x) * alpha
        const dAy = (targetAccel.y - this._actualLateralAccel.y) * alpha
        const dAz = (targetAccel.z - this._actualLateralAccel.z) * alpha

        // Rate limit: max delta acceleration per step = maxGOnsetRate * g0 * dt
        const maxStepMag = this._maxGOnsetRate * GRAVITY * dt
        const stepMag = Math.hypot(dAx, dAy, dAz)
        let rateScale = 1.0
        if (stepMag > maxStepMag && stepMag > 1e-6) {
          rateScale = maxStepMag / stepMag
        }

        this._actualLateralAccel = {
          x: this._actualLateralAccel.x + dAx * rateScale,
          y: this._actualLateralAccel.y + dAy * rateScale,
          z: this._actualLateralAccel.z + dAz * rateScale
        }
      } else {
        this._actualLateralAccel = { ...targetAccel }
      }
    } else {
      // Inactive, track lost, or pre-guidance delay: decay existing lateral acceleration smoothly to 0
      if (dt > 1e-6) {
        const decay = Math.max(0, 1.0 - dt / Math.max(0.01, this._actuatorTau))
        this._actualLateralAccel = {
          x: this._actualLateralAccel.x * decay,
          y: this._actualLateralAccel.y * decay,
          z: this._actualLateralAccel.z * decay
        }
      } else {
        this._actualLateralAccel = { x: 0, y: 0, z: 0 }
      }
    }

    // 6. Hard limit actual delivered lateral acceleration to net available G
    const actualMag = Math.hypot(
      this._actualLateralAccel.x,
      this._actualLateralAccel.y,
      this._actualLateralAccel.z
    )
    const maxAvailMag = avail.netAvailableG * GRAVITY
    if (actualMag > maxAvailMag && actualMag > 1e-6) {
      const cap = maxAvailMag / actualMag
      this._actualLateralAccel = {
        x: this._actualLateralAccel.x * cap,
        y: this._actualLateralAccel.y * cap,
        z: this._actualLateralAccel.z * cap
      }
    }

    const actualG = Math.hypot(
      this._actualLateralAccel.x,
      this._actualLateralAccel.y,
      this._actualLateralAccel.z
    ) / GRAVITY

    // Build complete live guidance snapshot
    this._snapshot = {
      guidanceLaw: `Proportional Navigation (N=${pnMultiplier})`,
      status,
      guidancePhase: this._guidancePhase,
      loftCapable: this._loftCapable,
      loftAngleDeg: this._loftAngleDeg,
      loftTargetElevationDeg: this._loftTargetElevationDeg,
      loftMaxTargetAngularChangeDegPerSec: this._loftMaxTargetAngularChangeDegPerSec,
      pnMultiplier,
      commandedG,
      availableG: avail.netAvailableG,
      actualG,
      maxRatedG: avail.maxRatedG,
      commandedAccel,
      actualLateralAccel: { ...this._actualLateralAccel },
      isSaturated,
      speedDependentMaxG: avail.speedDependentMaxG,
      pullScheduleLimit01: avail.pullScheduleLimit01,
      thrustVectoringG: avail.thrustVectoringG,
      closingSpeedMps: kin?.closingSpeedMps ?? 0,
      losAngularRateDegPerSec: kin?.losAngularRateDegPerSec ?? 0,
      dynamicPressureKPa: avail.dynamicPressureKPa,
      assumptions: [
        'Pure Proportional Navigation (a_cmd = N * V_c * (omega_LOS x v_hat))',
        'Speed-dependent maneuverability scales with dynamic pressure q / q_ref (ref indicated airspeed: 500 m/s)',
        'Actuator lag modeled with 60 ms first-order time constant and 80 G/s rate limit'
      ]
    }

    return { ...this._actualLateralAccel }
  }

  private createDefaultSnapshot(
    status: MissileGuidanceStatus,
    _simTime: number
  ): MissileGuidanceSnapshot {
    const flight = this._definition.profile?.flight
    const maxRatedG = flight?.maxGLoad ?? flight?.maxLateralAccelG ?? (this._definition.category === 'sam' ? 30.0 : 20.0)
    const pn = this._adapter.proportionalNavigationMultiplier ?? this._defaultPnMultiplier

    return {
      guidanceLaw: `Proportional Navigation (N=${pn})`,
      status,
      guidancePhase: this._loftCapable ? 'LOFT' : 'DIRECT',
      loftCapable: this._loftCapable,
      loftAngleDeg: this._loftAngleDeg,
      loftTargetElevationDeg: this._loftTargetElevationDeg,
      loftMaxTargetAngularChangeDegPerSec: this._loftMaxTargetAngularChangeDegPerSec,
      pnMultiplier: pn,
      commandedG: 0,
      availableG: maxRatedG,
      actualG: 0,
      maxRatedG,
      commandedAccel: { x: 0, y: 0, z: 0 },
      actualLateralAccel: { x: 0, y: 0, z: 0 },
      isSaturated: false,
      speedDependentMaxG: maxRatedG,
      pullScheduleLimit01: 1.0,
      thrustVectoringG: 0,
      closingSpeedMps: 0,
      losAngularRateDegPerSec: 0,
      dynamicPressureKPa: 0,
      assumptions: [
        'Pure Proportional Navigation (a_cmd = N * V_c * (omega_LOS x v_hat))',
        'Speed-dependent maneuverability scales with dynamic pressure q / q_ref (ref indicated airspeed: 500 m/s)',
        'Actuator lag modeled with 60 ms first-order time constant and 80 G/s rate limit'
      ]
    }
  }
}
