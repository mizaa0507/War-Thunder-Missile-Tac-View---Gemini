import type { Quat, Vec3 } from '../aircraft/types'
import type {
  ControlResponseStatus,
  GuidanceActivationStatus,
  MissileDefinition,
  MissileSeeker,
  MissileStateSnapshot,
  MissileTargeting,
  MissileTrackingProfileAdapter,
  MissileTrackingSnapshot,
  MissileTrackingState,
  SeekerWarmUpStatus,
  SeekerCountermeasureDebugState,
  TargetRelativeKinematics
} from './types'

const DEG_TO_RAD = Math.PI / 180
const RAD_TO_DEG = 180 / Math.PI
const TWO_PI = Math.PI * 2

export const GEOMETRIC_TRACKER_MODEL_ID = 'geometric-los-foundation'
export const GEOMETRIC_TRACKER_MODEL_LABEL =
  'Geometric LOS Tracker (Phase 4B.1 Foundation — Not Full IR/SARH/ARH Seeker)'

/** Continuous dwell time required inside FOV & rate gates to complete SEARCHING -> ACQUIRING -> TRACKING (s). */
export const DEFAULT_ACQUISITION_DWELL_SEC = 0.15
/** Continuous dwell time required inside FOV & rate gates to complete TRACK_LOST -> REACQUIRING -> TRACKING (s). */
export const DEFAULT_REACQUISITION_DWELL_SEC = 0.1

/**
 * Fallback geometric parameters used ONLY when a missile's source workbook column has `-` (null)
 * for a geometric gate. Source adapter fields remain strictly `null` (unavailable), and any
 * fallback used during geometric evaluation is explicitly recorded in `activeAssumptions`.
 */
export const GEOMETRIC_FALLBACK_CONSTANTS = {
  gimbalLimitDeg: 30.0,
  fovHalfAngleDeg: 5.0,
  trackRateDegPerSec: 30.0,
  gimbalMemorySec: 1.0,
  maxBreakLockTimeSec: 3.0
} as const

// ============================================================================
// 1. Typed Missile Tracking Profile Adapter
// ============================================================================

/**
 * Extracts a typed `MissileTrackingProfileAdapter` from a `MissileDefinition`.
 *
 * - Keeps all source spreadsheet values 100% unchanged.
 * - Preserves globally unique `missileId` and `disambiguatedName` for duplicate display names.
 * - Missing source values (`-` or blank in the workbook) remain `null` — never invented.
 * - Audits which tracking parameters are present vs missing in `availableFields` and `missingFields`.
 */
export function extractMissileTrackingAdapter(
  def: MissileDefinition
): MissileTrackingProfileAdapter {
  const p = def.profile
  const id = p?.identity
  const sg = p?.seekerAndGuidance

  const guidanceStartDelaySec = sg?.guidanceStartDelaySec ?? null
  const guidanceDurationSec = sg?.guidanceDurationSec ?? def.maxFlightTimeSec ?? null
  const seekerWarmUpTimeSec = sg?.seekerWarmUpTimeSec ?? null
  const seekerSearchDurationSec = sg?.seekerSearchDurationSec ?? null
  const uncagedSeekerBeforeLaunch = sg?.uncagedSeekerBeforeLaunch ?? null
  const maxLockAngleBeforeLaunchDeg = sg?.maxLockAngleBeforeLaunchDeg ?? null
  const canLockAfterLaunch = sg?.canLockAfterLaunch ?? null
  const fieldOfViewDeg = sg?.fieldOfViewDeg ?? null
  const guidanceFovDeg = sg?.guidanceFovDeg ?? null
  const gimbalLimitDeg = sg?.gimbalLimitDeg ?? null
  const trackRateDegPerSec = sg?.trackRateDegPerSec ?? null
  const baselineLockRangeRearAspectKm = sg?.baselineLockRangeRearAspectKm ?? null
  const baselineLockRangeAllAspectKm = sg?.baselineLockRangeAllAspectKm ?? null
  const baselineHeadOnAfterburnerLockRangeKm = sg?.baselineHeadOnAfterburnerLockRangeKm ?? null
  const seekerTurnOnRangeToTargetKm = sg?.seekerTurnOnRangeToTargetKm ?? null
  const maxLockRangeHardLimitKm = sg?.maxLockRangeHardLimitKm ?? null
  const guidanceRangeKm = sg?.guidanceRangeKm ?? null
  const gimbalMemorySec = sg?.gimbalMemorySec ?? null
  const maxBreakLockTimeSec = sg?.maxBreakLockTimeSec ?? null
  const proportionalNavigationMultiplier = sg?.proportionalNavigationMultiplier ?? null

  const irccm = sg?.irccm ?? null
  const irccmType = sg?.irccmType ?? null
  const irccmFieldOfViewDeg = sg?.irccmFieldOfViewDeg ?? null

  const auditedFields: Readonly<Record<string, unknown>> = {
    guidanceStartDelaySec,
    guidanceDurationSec,
    seekerWarmUpTimeSec,
    seekerSearchDurationSec,
    uncagedSeekerBeforeLaunch,
    maxLockAngleBeforeLaunchDeg,
    canLockAfterLaunch,
    fieldOfViewDeg,
    guidanceFovDeg,
    gimbalLimitDeg,
    trackRateDegPerSec,
    baselineLockRangeRearAspectKm,
    baselineLockRangeAllAspectKm,
    baselineHeadOnAfterburnerLockRangeKm,
    seekerTurnOnRangeToTargetKm,
    maxLockRangeHardLimitKm,
    guidanceRangeKm,
    gimbalMemorySec,
    maxBreakLockTimeSec,
    proportionalNavigationMultiplier
  }

  const availableFields: string[] = []
  const missingFields: string[] = []
  for (const [key, val] of Object.entries(auditedFields)) {
    if (val !== null && val !== undefined) {
      availableFields.push(key)
    } else {
      missingFields.push(key)
    }
  }

  return {
    missileId: def.id,
    displayName: id?.displayName ?? def.name,
    disambiguatedName: id?.disambiguatedName ?? def.disambiguatedName ?? def.name,
    shortName: id?.shortName ?? def.shortName,
    worksheetName: id?.worksheetName ?? null,
    columnLetter: id?.columnLetter ?? null,
    category: def.category,
    categoryGroupId: id?.categoryGroupId ?? def.categoryGroupId ?? null,
    guidanceMechanism: id?.guidanceMechanism ?? def.guidanceMechanism ?? null,
    guidanceClassification: def.guidanceClassification,
    rawGuidanceType: id?.rawGuidanceType ?? sg?.guidanceTypeRaw ?? null,
    guidanceStartDelaySec,
    guidanceDurationSec,
    seekerWarmUpTimeSec,
    seekerSearchDurationSec,
    uncagedSeekerBeforeLaunch,
    maxLockAngleBeforeLaunchDeg,
    canLockAfterLaunch,
    fieldOfViewDeg,
    guidanceFovDeg,
    gimbalLimitDeg,
    trackRateDegPerSec,
    baselineLockRangeRearAspectKm,
    baselineLockRangeAllAspectKm,
    baselineHeadOnAfterburnerLockRangeKm,
    seekerTurnOnRangeToTargetKm,
    maxLockRangeHardLimitKm,
    guidanceRangeKm,
    gimbalMemorySec,
    maxBreakLockTimeSec,
    proportionalNavigationMultiplier,
    irccm,
    irccmType,
    irccmFieldOfViewDeg,
    gateWidthDeg: irccmFieldOfViewDeg,
    availableFields,
    missingFields
  }
}

// ============================================================================
// 2. Pure 3D Target-Relative Kinematics (Independent of Three.js)
// ============================================================================

/**
 * Computes exact 3D relative position, range, relative velocity, closing speed,
 * line-of-sight unit vector, line-of-sight angular velocity vector & magnitude,
 * boresight off-axis angle, and target aspect angle.
 */
export function computeTargetRelativeKinematics(
  missileState: Pick<MissileStateSnapshot, 'position' | 'velocity' | 'orientation'>,
  targetPosition: Readonly<Vec3>,
  targetVelocity: Readonly<Vec3>,
  targetId = 'fighter-b'
): TargetRelativeKinematics {
  const rx = targetPosition.x - missileState.position.x
  const ry = targetPosition.y - missileState.position.y
  const rz = targetPosition.z - missileState.position.z
  const rangeSq = rx * rx + ry * ry + rz * rz
  const rangeMeters = Math.sqrt(rangeSq)

  const vrx = targetVelocity.x - missileState.velocity.x
  const vry = targetVelocity.y - missileState.velocity.y
  const vrz = targetVelocity.z - missileState.velocity.z

  const noseUnit = getMissileNoseUnitVector(missileState.orientation)

  let ux = noseUnit.x
  let uy = noseUnit.y
  let uz = noseUnit.z
  let closingSpeedMps = 0
  let omegaX = 0
  let omegaY = 0
  let omegaZ = 0

  if (rangeMeters > 1e-6) {
    const invRange = 1 / rangeMeters
    ux = rx * invRange
    uy = ry * invRange
    uz = rz * invRange

    // Closing speed V_c = -(r · v_rel) / ||r|| = -u_LOS · v_rel
    closingSpeedMps = -(ux * vrx + uy * vry + uz * vrz)

    // Line-of-sight angular velocity vector: omega_LOS = (r x v_rel) / ||r||^2
    const invRangeSq = 1 / rangeSq
    omegaX = (ry * vrz - rz * vry) * invRangeSq
    omegaY = (rz * vrx - rx * vrz) * invRangeSq
    omegaZ = (rx * vry - ry * vrx) * invRangeSq
  }

  const losAngularRateRadPerSec = Math.hypot(omegaX, omegaY, omegaZ)
  const losAngularRateDegPerSec = losAngularRateRadPerSec * RAD_TO_DEG

  const horizLen = Math.hypot(ux, uz)
  const losAzimuthRad = horizLen > 1e-6 ? normalizeAnglePositive(Math.atan2(ux, -uz)) : 0
  const losElevationRad = Math.asin(clamp(uy, -1, 1))

  const cosBoresight = clamp(noseUnit.x * ux + noseUnit.y * uy + noseUnit.z * uz, -1, 1)
  const boresightOffAxisDeg = Math.acos(cosBoresight) * RAD_TO_DEG

  // Target aspect angle: 0° = rear aspect (target flying along LOS away from missile), 180° = head-on
  const targetSpeed = Math.hypot(targetVelocity.x, targetVelocity.y, targetVelocity.z)
  let targetAspectAngleDeg = 0
  if (targetSpeed > 1e-5) {
    const cosAspect = clamp(
      (ux * targetVelocity.x + uy * targetVelocity.y + uz * targetVelocity.z) / targetSpeed,
      -1,
      1
    )
    targetAspectAngleDeg = Math.acos(cosAspect) * RAD_TO_DEG
  }

  return {
    targetId,
    targetPosition: { x: targetPosition.x, y: targetPosition.y, z: targetPosition.z },
    targetVelocity: { x: targetVelocity.x, y: targetVelocity.y, z: targetVelocity.z },
    relativePosition: { x: rx, y: ry, z: rz },
    rangeMeters,
    relativeVelocity: { x: vrx, y: vry, z: vrz },
    closingSpeedMps,
    losUnitVector: { x: ux, y: uy, z: uz },
    losAzimuthRad,
    losElevationRad,
    losAngularVelocityVecRadPerSec: { x: omegaX, y: omegaY, z: omegaZ },
    losAngularRateRadPerSec,
    losAngularRateDegPerSec,
    boresightOffAxisDeg,
    targetAspectAngleDeg
  }
}

// ============================================================================
// 3. Geometric Seeker Tracker (Phase 4B.1 Replaceable Seeker Implementation)
// ============================================================================

export interface GeometricSeekerTrackerOptions {
  /** Dwell time required in ACQUIRING before transitioning to TRACKING (s). */
  readonly acquisitionDwellSec?: number
  /** Dwell time required in REACQUIRING before transitioning back to TRACKING (s). */
  readonly reacquisitionDwellSec?: number
  /**
   * Whether the seeker begins already warmed up at scenario initialization (default: true).
   * Can be set to false (or triggered via `startColdWarmUp()`) to step through cold warm-up explicitly.
   */
  readonly startWarmedUp?: boolean
}

/**
 * Deterministic 120 Hz Geometric Seeker & Target Tracker for Phase 4B.1.
 *
 * Implements `MissileSeeker` so future IR, SARH, and ARH seeker models can replace or
 * extend this class without modifying `MissileSystem`.
 */
export class GeometricSeekerTracker implements MissileSeeker {
  readonly id = GEOMETRIC_TRACKER_MODEL_ID
  readonly modelLabel = GEOMETRIC_TRACKER_MODEL_LABEL

  private _definition: MissileDefinition
  private _adapter: MissileTrackingProfileAdapter
  private readonly _acquisitionDwellSec: number
  private readonly _reacquisitionDwellSec: number
  private _startWarmedUp: boolean

  // Internal deterministic state
  private _trackingState: MissileTrackingState = 'SEARCHING'
  private _previousTrackingState: MissileTrackingState = 'SEARCHING'
  private _stateTransitionReason = 'Initialized in SEARCHING state'
  private _hasEverTracked = false
  private _seekerWarmUpElapsedSec = 0
  private _seekerSearchElapsedSec = 0
  private _acquisitionTimerSec = 0
  private _timeSinceTrackLostSec = 0
  private _seekerAxisUnit: Vec3 = { x: 0, y: 0, z: -1 }
  private _lastLockedLosUnit: Vec3 | null = null
  private _snapshot: MissileTrackingSnapshot

  constructor(
    initialDefinition: MissileDefinition,
    options: GeometricSeekerTrackerOptions = {}
  ) {
    this._definition = initialDefinition
    this._adapter = extractMissileTrackingAdapter(initialDefinition)
    this._acquisitionDwellSec = options.acquisitionDwellSec ?? DEFAULT_ACQUISITION_DWELL_SEC
    this._reacquisitionDwellSec = options.reacquisitionDwellSec ?? DEFAULT_REACQUISITION_DWELL_SEC
    this._startWarmedUp = options.startWarmedUp ?? true
    this._seekerWarmUpElapsedSec = this._startWarmedUp
      ? (this._adapter.seekerWarmUpTimeSec ?? 0)
      : 0
    this._snapshot = this.buildInitialSnapshot()
  }

  get adapter(): MissileTrackingProfileAdapter {
    return this._adapter
  }

  get locked(): boolean {
    return this._trackingState === 'TRACKING'
  }

  get lineOfSightUnit(): Vec3 | undefined {
    return this._snapshot.kinematics?.losUnitVector
  }

  configureForMissile(def: MissileDefinition): void {
    this._definition = def
    this._adapter = extractMissileTrackingAdapter(def)
    this.reset()
  }

  /**
   * Optional test/simulation control to force a cold seeker spool-up from 0s
   * so `WARMING_UP -> WARM_READY` can be tested independently of launch.
   */
  startColdWarmUp(): void {
    this._startWarmedUp = false
    this._seekerWarmUpElapsedSec = 0
    this._trackingState = 'SEARCHING'
    this._previousTrackingState = 'SEARCHING'
    this._acquisitionTimerSec = 0
    this._stateTransitionReason = 'Seeker warming up (cold start)'
    this._snapshot = {
      ...this._snapshot,
      seekerWarmUpStatus:
        this._adapter.seekerWarmUpTimeSec !== null && this._adapter.seekerWarmUpTimeSec > 0
          ? 'WARMING_UP'
          : 'NOT_APPLICABLE',
      seekerWarmUpElapsedSec: 0,
      trackingState: 'SEARCHING',
      previousTrackingState: 'SEARCHING',
      isLocked: false,
      acquisitionProgress01: 0,
      stateTransitionReason: this._stateTransitionReason
    }
  }

  onLaunch(_state: MissileStateSnapshot): void {
    // Launching does NOT reset an already-acquired pre-launch lock, nor does it
    // conflate seeker warm-up with post-launch guidance start delay.
  }

  reset(): void {
    this._trackingState = 'SEARCHING'
    this._previousTrackingState = 'SEARCHING'
    this._stateTransitionReason = 'Reset to SEARCHING'
    this._hasEverTracked = false
    this._seekerWarmUpElapsedSec = this._startWarmedUp
      ? (this._adapter.seekerWarmUpTimeSec ?? 0)
      : 0
    this._seekerSearchElapsedSec = 0
    this._acquisitionTimerSec = 0
    this._timeSinceTrackLostSec = 0
    this._seekerAxisUnit = { x: 0, y: 0, z: -1 }
    this._lastLockedLosUnit = null
    this._snapshot = this.buildInitialSnapshot()
  }

  getSnapshot(): MissileTrackingSnapshot {
    return this._snapshot
  }

  /**
   * Advances the geometric tracking foundation by one fixed simulation step `dt`.
   */
  updateSeeker(
    missileState: MissileStateSnapshot,
    dt: number,
    targeting?: MissileTargeting
  ): MissileTrackingSnapshot {
    const adapter = this._adapter
    const noseUnit = getMissileNoseUnitVector(missileState.orientation)

    // Initialize seeker axis to missile nose on first frame if uninitialized
    if (
      this._seekerSearchElapsedSec === 0 &&
      this._trackingState === 'SEARCHING' &&
      this._acquisitionTimerSec === 0 &&
      !this._hasEverTracked
    ) {
      this._seekerAxisUnit = { ...noseUnit }
    }

    // ------------------------------------------------------------------
    // Concept 1: Seeker Warm-Up (independent of post-launch guidance delay)
    // ------------------------------------------------------------------
    let seekerWarmUpStatus: SeekerWarmUpStatus = 'NOT_APPLICABLE'
    const warmUpReq = adapter.seekerWarmUpTimeSec
    if (warmUpReq !== null && warmUpReq > 0) {
      this._seekerWarmUpElapsedSec = Math.min(warmUpReq, this._seekerWarmUpElapsedSec + dt)
      seekerWarmUpStatus =
        this._seekerWarmUpElapsedSec + 1e-9 >= warmUpReq ? 'WARM_READY' : 'WARMING_UP'
    }
    const isWarmReady = seekerWarmUpStatus !== 'WARMING_UP'

    if (isWarmReady && this._trackingState !== 'TRACKING') {
      this._seekerSearchElapsedSec += dt
    }

    // ------------------------------------------------------------------
    // Concept 3: Guidance Activation Delay (Post-launch timer)
    // ------------------------------------------------------------------
    const guidanceDelayReq = adapter.guidanceStartDelaySec ?? 0
    const guidanceDurationReq = adapter.guidanceDurationSec
    let guidanceActivationStatus: GuidanceActivationStatus = 'PRE_LAUNCH'
    let guidanceStartDelayRemainingSec = guidanceDelayReq
    let guidanceDurationRemainingSec: number | null = guidanceDurationReq
    let isGuidanceWindowOpen = false

    if (missileState.lifecycleStatus === 'ATTACHED') {
      guidanceActivationStatus = 'PRE_LAUNCH'
      guidanceStartDelayRemainingSec = guidanceDelayReq
      guidanceDurationRemainingSec = guidanceDurationReq
      isGuidanceWindowOpen = false
    } else if (missileState.lifecycleStatus === 'EXPIRED') {
      guidanceActivationStatus = 'GUIDANCE_DURATION_EXPIRED'
      guidanceStartDelayRemainingSec = 0
      guidanceDurationRemainingSec = 0
      isGuidanceWindowOpen = false
    } else {
      const flightT = missileState.elapsedFlightTimeSec
      if (flightT + 1e-9 < guidanceDelayReq) {
        guidanceActivationStatus = 'GUIDANCE_START_DELAY'
        guidanceStartDelayRemainingSec = Math.max(0, guidanceDelayReq - flightT)
        guidanceDurationRemainingSec =
          guidanceDurationReq !== null ? Math.max(0, guidanceDurationReq - flightT) : null
        isGuidanceWindowOpen = false
      } else if (guidanceDurationReq !== null && flightT >= guidanceDurationReq - 1e-9) {
        guidanceActivationStatus = 'GUIDANCE_DURATION_EXPIRED'
        guidanceStartDelayRemainingSec = 0
        guidanceDurationRemainingSec = 0
        isGuidanceWindowOpen = false
      } else {
        guidanceActivationStatus = 'GUIDANCE_WINDOW_ACTIVE'
        guidanceStartDelayRemainingSec = 0
        guidanceDurationRemainingSec =
          guidanceDurationReq !== null ? Math.max(0, guidanceDurationReq - flightT) : null
        isGuidanceWindowOpen = true
      }
    }

    // ------------------------------------------------------------------
    // Concept 4: Missile Control Response (Inactive in Phase 4B.1)
    // ------------------------------------------------------------------
    const controlResponseStatus: ControlResponseStatus = 'UNGUIDED_PHASE_4B1_NO_STEERING'
    const steeringActive = false

    // ------------------------------------------------------------------
    // Resolve Effective Geometric Gates & Record Explicit Assumptions
    // ------------------------------------------------------------------
    const assumptions: string[] = [
      'Geometric LOS tracking model (Phase 4B.1 foundation — no IR plume/contrast, radar RCS/Doppler, or countermeasure physics)'
    ]

    // 1. Effective Max Range Gate
    let effectiveMaxRangeMeters: number | null = null
    if (adapter.maxLockRangeHardLimitKm !== null) {
      effectiveMaxRangeMeters = adapter.maxLockRangeHardLimitKm * 1000
    } else if (adapter.guidanceRangeKm !== null) {
      effectiveMaxRangeMeters = adapter.guidanceRangeKm * 1000
      assumptions.push(
        `Max lock range (hard limit) unavailable; using Guidance range (${adapter.guidanceRangeKm} km)`
      )
    } else if (adapter.baselineLockRangeAllAspectKm !== null) {
      effectiveMaxRangeMeters = adapter.baselineLockRangeAllAspectKm * 1000
    } else if (adapter.baselineLockRangeRearAspectKm !== null) {
      effectiveMaxRangeMeters = adapter.baselineLockRangeRearAspectKm * 1000
    } else if (this._definition.flightRangeLimitMeters !== undefined) {
      effectiveMaxRangeMeters = this._definition.flightRangeLimitMeters
      assumptions.push(
        `Seeker lock range unavailable in workbook; using Flight range limit (${(this._definition.flightRangeLimitMeters / 1000).toFixed(1)} km) as geometric range ceiling`
      )
    } else {
      effectiveMaxRangeMeters = null
      assumptions.push('No lock or flight range limit in source profile; range gate unbounded')
    }

    // 2. Effective FOV Half-Angle Gate
    let effectiveFovHalfAngleDeg: number
    if (adapter.fieldOfViewDeg !== null && adapter.fieldOfViewDeg > 0) {
      // Seeker FOV is full cone width in degrees; half-angle is 0.5 * FOV (minimum 1.0° numerical capture half-cone)
      effectiveFovHalfAngleDeg = Math.max(1.0, adapter.fieldOfViewDeg * 0.5)
    } else {
      const rxHalfSens =
        this._definition.profile?.seekerAndGuidance.radarTransmitterReceiver
          ?.receiverHalfSensitivityAngleDeg ?? null
      if (rxHalfSens !== null && rxHalfSens > 0) {
        effectiveFovHalfAngleDeg = rxHalfSens
        assumptions.push(
          `Field of view unavailable on radar sheet; using Receiver angle of half sensitivity (${rxHalfSens}°)`
        )
      } else if (adapter.guidanceFovDeg !== null && adapter.guidanceFovDeg > 0) {
        effectiveFovHalfAngleDeg = Math.min(10.0, Math.max(1.5, adapter.guidanceFovDeg * 0.25))
        assumptions.push(
          `Seeker FOV unavailable; using geometric capture gate (${effectiveFovHalfAngleDeg.toFixed(1)}°) inside Guidance FOV (${adapter.guidanceFovDeg}°)`
        )
      } else {
        effectiveFovHalfAngleDeg = GEOMETRIC_FALLBACK_CONSTANTS.fovHalfAngleDeg
        assumptions.push(
          `Field of view unavailable in workbook; using ${GEOMETRIC_FALLBACK_CONSTANTS.fovHalfAngleDeg}° geometric capture half-angle`
        )
      }
    }

    // 3. Effective Gimbal Limit (Physical seeker head gimbal envelope)
    let effectiveGimbalLimitDeg: number
    if (adapter.gimbalLimitDeg !== null && adapter.gimbalLimitDeg > 0) {
      effectiveGimbalLimitDeg = adapter.gimbalLimitDeg
    } else if (adapter.guidanceFovDeg !== null && adapter.guidanceFovDeg > 0) {
      effectiveGimbalLimitDeg = adapter.guidanceFovDeg * 0.5
      assumptions.push(
        `Gimbal limit unavailable in workbook; using 0.5 * Guidance FOV (${effectiveGimbalLimitDeg.toFixed(1)}°)`
      )
    } else {
      effectiveGimbalLimitDeg = GEOMETRIC_FALLBACK_CONSTANTS.gimbalLimitDeg
      assumptions.push(
        `Gimbal limit unavailable in workbook; using ${GEOMETRIC_FALLBACK_CONSTANTS.gimbalLimitDeg}° geometric cone limit`
      )
    }

    // Pre-launch lock angle constraint (independent from physical gimbal limit)
    let effectivePreLaunchLockAngleDeg: number | null = null
    let isPreLaunchLockRestricted = false
    if (missileState.lifecycleStatus === 'ATTACHED') {
      if (
        adapter.maxLockAngleBeforeLaunchDeg !== null &&
        adapter.maxLockAngleBeforeLaunchDeg > 0
      ) {
        effectivePreLaunchLockAngleDeg = Math.min(
          effectiveGimbalLimitDeg,
          Math.max(adapter.maxLockAngleBeforeLaunchDeg, effectiveFovHalfAngleDeg)
        )
        isPreLaunchLockRestricted = true
      }
    }

    // 4. Effective Track Rate Limit
    let effectiveTrackRateDegPerSec: number
    if (adapter.trackRateDegPerSec !== null && adapter.trackRateDegPerSec > 0) {
      effectiveTrackRateDegPerSec = adapter.trackRateDegPerSec
    } else {
      effectiveTrackRateDegPerSec = GEOMETRIC_FALLBACK_CONSTANTS.trackRateDegPerSec
      assumptions.push(
        `Track rate unavailable in workbook; using ${GEOMETRIC_FALLBACK_CONSTANTS.trackRateDegPerSec}°/s geometric slew rate`
      )
    }

    // 5. Effective Gimbal Memory & Break-Lock Time
    const effectiveGimbalMemorySec =
      adapter.gimbalMemorySec ?? GEOMETRIC_FALLBACK_CONSTANTS.gimbalMemorySec
    if (adapter.gimbalMemorySec === null) {
      assumptions.push(
        `Gimbal memory unavailable in workbook; using ${GEOMETRIC_FALLBACK_CONSTANTS.gimbalMemorySec}s memory window`
      )
    }
    const effectiveMaxBreakLockTimeSec =
      adapter.maxBreakLockTimeSec ?? GEOMETRIC_FALLBACK_CONSTANTS.maxBreakLockTimeSec
    if (adapter.maxBreakLockTimeSec === null) {
      assumptions.push(
        `Maximum break lock time unavailable in workbook; using ${GEOMETRIC_FALLBACK_CONSTANTS.maxBreakLockTimeSec}s break-lock timeout`
      )
    }

    // ------------------------------------------------------------------
    // Target Kinematics & Geometric State Machine
    // ------------------------------------------------------------------
    const targetPos = targeting?.getTargetPosition?.() ?? null
    const targetVel = targeting?.getTargetVelocity?.() ?? null
    const targetId = targeting?.getTargetId?.() ?? 'fighter-b'

    if (!targetPos || !targetVel || missileState.lifecycleStatus === 'EXPIRED') {
      if (missileState.lifecycleStatus === 'EXPIRED' && this._trackingState === 'TRACKING') {
        this.transitionTo('TRACK_LOST', 'Missile flight expired')
      }
      this._snapshot = {
        trackerModelId: this.id,
        trackerModelLabel: this.modelLabel,
        simTime: missileState.simTime,
        missileId: adapter.missileId,
        missileName: adapter.disambiguatedName,
        seekerWarmUpStatus,
        seekerWarmUpElapsedSec: this._seekerWarmUpElapsedSec,
        seekerWarmUpRequiredSec: warmUpReq,
        seekerSearchElapsedSec: this._seekerSearchElapsedSec,
        seekerSearchDurationLimitSec: adapter.seekerSearchDurationSec,
        trackingState: this._trackingState,
        previousTrackingState: this._previousTrackingState,
        stateTransitionReason: this._stateTransitionReason,
        isLocked: false,
        hasEverTracked: this._hasEverTracked,
        acquisitionProgress01: 0,
        seekerAxisUnit: { ...this._seekerAxisUnit },
        seekerGimbalAngleDeg: angleBetweenUnitVectorsDeg(noseUnit, this._seekerAxisUnit),
        seekerTrackingErrorDeg: 0,
        timeSinceTrackLostSec: this._timeSinceTrackLostSec,
        inGimbalMemoryWindow: false,
        guidanceActivationStatus,
        guidanceStartDelaySec: adapter.guidanceStartDelaySec,
        guidanceStartDelayRemainingSec,
        guidanceDurationSec: adapter.guidanceDurationSec,
        guidanceDurationRemainingSec,
        isGuidanceWindowOpen,
        controlResponseStatus,
        steeringActive,
        kinematics: null,
        withinRangeGate: false,
        withinGimbalLimit: false,
        withinPreLaunchLockAngle: !isPreLaunchLockRestricted,
        isPreLaunchLockRestricted,
        withinFovGate: false,
        withinTrackRateLimit: false,
        effectiveMaxRangeMeters,
        effectiveGimbalLimitDeg,
        effectivePreLaunchLockAngleDeg,
        acquisitionFovDeg: adapter.fieldOfViewDeg ?? adapter.guidanceFovDeg ?? null,
        trackingFovDeg: adapter.fieldOfViewDeg ?? adapter.guidanceFovDeg ?? null,
        irccmNarrowFovDeg: adapter.irccmFieldOfViewDeg ?? null,
        seekerFovDeg: adapter.fieldOfViewDeg,
        gateWidthDeg: adapter.irccmFieldOfViewDeg ?? null,
        effectiveFovHalfAngleDeg,
        effectiveTrackRateDegPerSec,
        activeAssumptions: assumptions,
        countermeasureDebug: {
          hasIrccmCapability: adapter.irccm === true,
          irccmType: adapter.irccmType ?? null,
          irccmActive: false,
          seekerShutoffActive: false,
          detectedObjects: [],
          primaryTargetId: null,
          trackLossReason: this._trackingState === 'TRACK_LOST' ? this._stateTransitionReason : null
        }
      }
      return this._snapshot
    }

    const kinematics = computeTargetRelativeKinematics(
      missileState,
      targetPos,
      targetVel,
      targetId
    )

    const withinRangeGate =
      effectiveMaxRangeMeters === null || kinematics.rangeMeters <= effectiveMaxRangeMeters
    const withinGimbalLimit = kinematics.boresightOffAxisDeg <= effectiveGimbalLimitDeg + 1e-6
    const withinPreLaunchLockAngle =
      !isPreLaunchLockRestricted ||
      effectivePreLaunchLockAngleDeg === null ||
      kinematics.boresightOffAxisDeg <= effectivePreLaunchLockAngleDeg + 1e-6
    const withinTrackRateLimit =
      kinematics.losAngularRateDegPerSec <= effectiveTrackRateDegPerSec * 1.05 + 1e-6

    // Determine desired seeker gimbal look direction and slew at effectiveTrackRateDegPerSec
    const maxSlewStepRad =
      dt > 0 ? effectiveTrackRateDegPerSec * DEG_TO_RAD * dt : Math.PI

    let desiredSeekerDir = noseUnit
    if (isWarmReady && withinRangeGate && withinGimbalLimit && withinPreLaunchLockAngle) {
      desiredSeekerDir = kinematics.losUnitVector
    } else if (
      this._trackingState === 'TRACK_LOST' &&
      this._timeSinceTrackLostSec <= effectiveGimbalMemorySec &&
      this._lastLockedLosUnit !== null
    ) {
      desiredSeekerDir = this._lastLockedLosUnit
    }

    const slewedAxis = rotateUnitVectorToward(
      this._seekerAxisUnit,
      desiredSeekerDir,
      maxSlewStepRad
    )
    // Clamp seeker look axis within effectiveGimbalLimitDeg around missile noseUnit
    this._seekerAxisUnit = clampUnitVectorToCone(
      slewedAxis,
      noseUnit,
      effectiveGimbalLimitDeg * DEG_TO_RAD
    )

    const seekerGimbalAngleDeg = angleBetweenUnitVectorsDeg(noseUnit, this._seekerAxisUnit)
    const seekerTrackingErrorDeg = angleBetweenUnitVectorsDeg(
      this._seekerAxisUnit,
      kinematics.losUnitVector
    )
    const withinFovGate = seekerTrackingErrorDeg <= effectiveFovHalfAngleDeg + 1e-6

    // State machine evaluation (only advance state transitions and timers when dt > 0)
    if (dt > 0) {
      switch (this._trackingState) {
        case 'SEARCHING': {
          this._timeSinceTrackLostSec = 0
          if (isWarmReady && withinRangeGate && withinGimbalLimit && withinPreLaunchLockAngle) {
            this._acquisitionTimerSec = dt
            this.transitionTo(
              'ACQUIRING',
              'Target within geometric range, gimbal envelope, and lock limits; acquiring lock'
            )
            if (
              withinFovGate &&
              withinTrackRateLimit &&
              this._acquisitionTimerSec + 1e-9 >= this._acquisitionDwellSec
            ) {
              this._hasEverTracked = true
              this._lastLockedLosUnit = { ...kinematics.losUnitVector }
              this.transitionTo('TRACKING', 'Target acquired inside seeker FOV gate')
            }
          } else {
            this._acquisitionTimerSec = 0
          }
          break
        }

        case 'ACQUIRING': {
          if (!isWarmReady || !withinRangeGate || !withinGimbalLimit || !withinPreLaunchLockAngle) {
            this._acquisitionTimerSec = 0
            this.transitionTo(
              'SEARCHING',
              !withinPreLaunchLockAngle
                ? `Target off-boresight (${kinematics.boresightOffAxisDeg.toFixed(1)}°) exceeded pre-launch lock angle limit (${effectivePreLaunchLockAngleDeg?.toFixed(1)}°)`
                : !withinGimbalLimit
                  ? 'Target exited gimbal limit before acquisition completed'
                  : !withinRangeGate
                    ? 'Target exceeded lock range before acquisition completed'
                    : 'Seeker warm-up incomplete'
            )
          } else if (withinFovGate && withinTrackRateLimit) {
            this._acquisitionTimerSec += dt
            if (this._acquisitionTimerSec + 1e-9 >= this._acquisitionDwellSec) {
              this._hasEverTracked = true
              this._timeSinceTrackLostSec = 0
              this._lastLockedLosUnit = { ...kinematics.losUnitVector }
              this.transitionTo(
                'TRACKING',
                'Seeker centered within FOV and rate gates; target lock established'
              )
            }
          } else {
            // Still slewing toward target inside gimbal envelope; hold timer until inside FOV
            this._acquisitionTimerSec = Math.max(0, this._acquisitionTimerSec - dt * 0.5)
          }
          break
        }

        case 'TRACKING': {
          if (!withinRangeGate || !withinGimbalLimit || !withinPreLaunchLockAngle || !withinFovGate || !withinTrackRateLimit) {
            this._timeSinceTrackLostSec = dt
            this._acquisitionTimerSec = 0
            const reason = !withinPreLaunchLockAngle
              ? `Target off-boresight (${kinematics.boresightOffAxisDeg.toFixed(1)}°) exceeded pre-launch lock angle limit (${effectivePreLaunchLockAngleDeg?.toFixed(1)}°)`
              : !withinGimbalLimit
                ? `Target off-boresight (${kinematics.boresightOffAxisDeg.toFixed(1)}°) exceeded gimbal limit (${effectiveGimbalLimitDeg.toFixed(1)}°)`
                : !withinRangeGate
                  ? `Target range (${(kinematics.rangeMeters / 1000).toFixed(2)} km) exceeded max lock range`
                  : !withinTrackRateLimit
                    ? `Target LOS rate (${kinematics.losAngularRateDegPerSec.toFixed(1)}°/s) exceeded track rate (${effectiveTrackRateDegPerSec.toFixed(1)}°/s)`
                    : `Target tracking error (${seekerTrackingErrorDeg.toFixed(1)}°) exceeded seeker FOV half-angle (${effectiveFovHalfAngleDeg.toFixed(1)}°)`
            this.transitionTo('TRACK_LOST', reason)
          } else {
            this._timeSinceTrackLostSec = 0
            this._lastLockedLosUnit = { ...kinematics.losUnitVector }
          }
          break
        }

        case 'TRACK_LOST': {
          this._timeSinceTrackLostSec += dt
          if (
            withinRangeGate &&
            withinGimbalLimit &&
            withinPreLaunchLockAngle &&
            withinTrackRateLimit &&
            this._timeSinceTrackLostSec <= effectiveMaxBreakLockTimeSec + 1e-9
          ) {
            this._acquisitionTimerSec = withinFovGate ? dt : 0
            this.transitionTo(
              'REACQUIRING',
              'Target re-entered geometric envelope within break-lock window; slewing to reacquire'
            )
            if (
              withinFovGate &&
              this._acquisitionTimerSec + 1e-9 >= this._reacquisitionDwellSec
            ) {
              this._timeSinceTrackLostSec = 0
              this._lastLockedLosUnit = { ...kinematics.losUnitVector }
              this.transitionTo('TRACKING', 'Target reacquired inside seeker FOV gate')
            }
          } else if (this._timeSinceTrackLostSec > effectiveMaxBreakLockTimeSec + 1e-9) {
            this._acquisitionTimerSec = 0
            this._lastLockedLosUnit = null
            this.transitionTo(
              'SEARCHING',
              `Break-lock timeout (${effectiveMaxBreakLockTimeSec.toFixed(1)}s) exceeded; reverting to SEARCHING`
            )
          }
          break
        }

        case 'REACQUIRING': {
          this._timeSinceTrackLostSec += dt
          if (!withinRangeGate || !withinGimbalLimit || !withinPreLaunchLockAngle || !withinTrackRateLimit) {
            this._acquisitionTimerSec = 0
            if (this._timeSinceTrackLostSec > effectiveMaxBreakLockTimeSec + 1e-9) {
              this._lastLockedLosUnit = null
              this.transitionTo(
                'SEARCHING',
                'Target exited envelope during reacquisition and break-lock time expired'
              )
            } else {
              this.transitionTo(
                'TRACK_LOST',
                'Target exited geometric envelope during reacquisition'
              )
            }
          } else if (withinFovGate) {
            this._acquisitionTimerSec += dt
            if (this._acquisitionTimerSec + 1e-9 >= this._reacquisitionDwellSec) {
              this._timeSinceTrackLostSec = 0
              this._lastLockedLosUnit = { ...kinematics.losUnitVector }
              this.transitionTo('TRACKING', 'Target reacquired inside seeker FOV gate')
            }
          } else if (this._timeSinceTrackLostSec > effectiveMaxBreakLockTimeSec + 1e-9) {
            this._acquisitionTimerSec = 0
            this._lastLockedLosUnit = null
            this.transitionTo(
              'SEARCHING',
              'Break-lock timeout expired before seeker could center on target'
            )
          }
          break
        }
      }
    }

    let acquisitionProgress01 = 0
    if (this._trackingState === 'TRACKING') {
      acquisitionProgress01 = 1
    } else if (this._trackingState === 'ACQUIRING') {
      acquisitionProgress01 = clamp(
        this._acquisitionTimerSec / Math.max(1e-6, this._acquisitionDwellSec),
        0,
        1
      )
    } else if (this._trackingState === 'REACQUIRING') {
      acquisitionProgress01 = clamp(
        this._acquisitionTimerSec / Math.max(1e-6, this._reacquisitionDwellSec),
        0,
        1
      )
    }

    const inGimbalMemoryWindow =
      (this._trackingState === 'TRACK_LOST' || this._trackingState === 'REACQUIRING') &&
      this._timeSinceTrackLostSec <= effectiveGimbalMemorySec + 1e-9

    const countermeasureDebug: SeekerCountermeasureDebugState = {
      hasIrccmCapability: adapter.irccm === true,
      irccmType: adapter.irccmType ?? null,
      irccmActive: false,
      seekerShutoffActive: false,
      detectedObjects: [
        {
          id: targetId,
          type: 'aircraft',
          position: { ...targetPos },
          velocity: { ...targetVel },
          angularOffsetFromSeekerDeg: seekerTrackingErrorDeg,
          insideFov: withinFovGate,
          insideGimbal: withinGimbalLimit,
          insidePreLaunchLockAngle: withinPreLaunchLockAngle,
          selectionStatus:
            this._trackingState === 'TRACKING'
              ? 'SELECTED_TARGET'
              : !withinRangeGate
                ? 'REJECTED_RANGE'
                : !withinGimbalLimit
                  ? 'REJECTED_GIMBAL_LIMIT'
                  : !withinPreLaunchLockAngle
                    ? 'REJECTED_PRELAUNCH_LOCK_ANGLE'
                    : withinFovGate
                      ? 'CANDIDATE'
                      : 'REJECTED_OUTSIDE_FOV',
          rejectionReason:
            this._trackingState === 'TRACKING'
              ? undefined
              : !withinRangeGate
                ? 'Target exceeds max lock range'
                : !withinGimbalLimit
                  ? 'Target exceeds physical gimbal limit'
                  : !withinPreLaunchLockAngle
                    ? 'Target exceeds pre-launch lock angle'
                    : !withinFovGate
                      ? 'Target outside seeker instantaneous FOV'
                      : undefined
        }
      ],
      primaryTargetId: this._trackingState === 'TRACKING' ? targetId : null,
      trackLossReason: this._trackingState === 'TRACK_LOST' ? this._stateTransitionReason : null
    }

    this._snapshot = {
      trackerModelId: this.id,
      trackerModelLabel: this.modelLabel,
      simTime: missileState.simTime,
      missileId: adapter.missileId,
      missileName: adapter.disambiguatedName,
      seekerWarmUpStatus,
      seekerWarmUpElapsedSec: this._seekerWarmUpElapsedSec,
      seekerWarmUpRequiredSec: warmUpReq,
      seekerSearchElapsedSec: this._seekerSearchElapsedSec,
      seekerSearchDurationLimitSec: adapter.seekerSearchDurationSec,
      trackingState: this._trackingState,
      previousTrackingState: this._previousTrackingState,
      stateTransitionReason: this._stateTransitionReason,
      isLocked: this._trackingState === 'TRACKING',
      hasEverTracked: this._hasEverTracked,
      acquisitionProgress01,
      seekerAxisUnit: { ...this._seekerAxisUnit },
      seekerGimbalAngleDeg,
      seekerTrackingErrorDeg,
      timeSinceTrackLostSec: this._timeSinceTrackLostSec,
      inGimbalMemoryWindow,
      guidanceActivationStatus,
      guidanceStartDelaySec: adapter.guidanceStartDelaySec,
      guidanceStartDelayRemainingSec,
      guidanceDurationSec: adapter.guidanceDurationSec,
      guidanceDurationRemainingSec,
      isGuidanceWindowOpen,
      controlResponseStatus,
      steeringActive,
      kinematics,
      withinRangeGate,
      withinGimbalLimit,
      withinPreLaunchLockAngle,
      isPreLaunchLockRestricted,
      withinFovGate,
      withinTrackRateLimit,
      effectiveMaxRangeMeters,
      effectiveGimbalLimitDeg,
      effectivePreLaunchLockAngleDeg,
      acquisitionFovDeg: adapter.fieldOfViewDeg ?? adapter.guidanceFovDeg ?? null,
      trackingFovDeg: adapter.fieldOfViewDeg ?? adapter.guidanceFovDeg ?? null,
      irccmNarrowFovDeg: adapter.irccmFieldOfViewDeg ?? null,
      seekerFovDeg: adapter.fieldOfViewDeg,
      gateWidthDeg: adapter.irccmFieldOfViewDeg ?? null,
      effectiveFovHalfAngleDeg,
      effectiveTrackRateDegPerSec,
      activeAssumptions: assumptions,
      countermeasureDebug
    }

    return this._snapshot
  }

  private transitionTo(next: MissileTrackingState, reason: string): void {
    if (this._trackingState !== next) {
      this._previousTrackingState = this._trackingState
      this._trackingState = next
    }
    this._stateTransitionReason = reason
  }

  private buildInitialSnapshot(): MissileTrackingSnapshot {
    const adapter = this._adapter
    const warmUpReq = adapter.seekerWarmUpTimeSec
    const seekerWarmUpStatus: SeekerWarmUpStatus =
      warmUpReq === null || warmUpReq <= 0
        ? 'NOT_APPLICABLE'
        : this._seekerWarmUpElapsedSec >= warmUpReq
          ? 'WARM_READY'
          : 'WARMING_UP'

    const effectiveGimbalLimitDeg =
      adapter.gimbalLimitDeg ?? GEOMETRIC_FALLBACK_CONSTANTS.gimbalLimitDeg
    const effectiveFovHalfAngleDeg =
      adapter.fieldOfViewDeg !== null
        ? Math.max(1.0, adapter.fieldOfViewDeg * 0.5)
        : GEOMETRIC_FALLBACK_CONSTANTS.fovHalfAngleDeg
    const effectivePreLaunchLockAngleDeg =
      adapter.maxLockAngleBeforeLaunchDeg !== null && adapter.maxLockAngleBeforeLaunchDeg > 0
        ? Math.min(
            effectiveGimbalLimitDeg,
            Math.max(adapter.maxLockAngleBeforeLaunchDeg, effectiveFovHalfAngleDeg)
          )
        : null

    return {
      trackerModelId: this.id,
      trackerModelLabel: this.modelLabel,
      simTime: 0,
      missileId: adapter.missileId,
      missileName: adapter.disambiguatedName,
      seekerWarmUpStatus,
      seekerWarmUpElapsedSec: this._seekerWarmUpElapsedSec,
      seekerWarmUpRequiredSec: warmUpReq,
      seekerSearchElapsedSec: 0,
      seekerSearchDurationLimitSec: adapter.seekerSearchDurationSec,
      trackingState: 'SEARCHING',
      previousTrackingState: 'SEARCHING',
      stateTransitionReason: this._stateTransitionReason,
      isLocked: false,
      hasEverTracked: false,
      acquisitionProgress01: 0,
      seekerAxisUnit: { ...this._seekerAxisUnit },
      seekerGimbalAngleDeg: 0,
      seekerTrackingErrorDeg: 0,
      timeSinceTrackLostSec: 0,
      inGimbalMemoryWindow: false,
      guidanceActivationStatus: 'PRE_LAUNCH',
      guidanceStartDelaySec: adapter.guidanceStartDelaySec,
      guidanceStartDelayRemainingSec: adapter.guidanceStartDelaySec ?? 0,
      guidanceDurationSec: adapter.guidanceDurationSec,
      guidanceDurationRemainingSec: adapter.guidanceDurationSec,
      isGuidanceWindowOpen: false,
      controlResponseStatus: 'UNGUIDED_PHASE_4B1_NO_STEERING',
      steeringActive: false,
      kinematics: null,
      withinRangeGate: false,
      withinGimbalLimit: false,
      withinPreLaunchLockAngle: effectivePreLaunchLockAngleDeg === null,
      isPreLaunchLockRestricted: effectivePreLaunchLockAngleDeg !== null,
      withinFovGate: false,
      withinTrackRateLimit: false,
      effectiveMaxRangeMeters:
        adapter.maxLockRangeHardLimitKm !== null ? adapter.maxLockRangeHardLimitKm * 1000 : null,
      effectiveGimbalLimitDeg,
      effectivePreLaunchLockAngleDeg,
      acquisitionFovDeg: adapter.fieldOfViewDeg ?? adapter.guidanceFovDeg ?? null,
      trackingFovDeg: adapter.fieldOfViewDeg ?? adapter.guidanceFovDeg ?? null,
      irccmNarrowFovDeg: adapter.irccmFieldOfViewDeg ?? null,
      seekerFovDeg: adapter.fieldOfViewDeg,
      gateWidthDeg: adapter.irccmFieldOfViewDeg ?? null,
      effectiveFovHalfAngleDeg,
      effectiveTrackRateDegPerSec:
        adapter.trackRateDegPerSec ?? GEOMETRIC_FALLBACK_CONSTANTS.trackRateDegPerSec,
      activeAssumptions: [
        'Geometric LOS tracking model (Phase 4B.1 foundation — no IR plume/contrast, radar RCS/Doppler, or countermeasure physics)'
      ],
      countermeasureDebug: {
        hasIrccmCapability: adapter.irccm === true,
        irccmType: adapter.irccmType ?? null,
        irccmActive: false,
        seekerShutoffActive: false,
        detectedObjects: [],
        primaryTargetId: null,
        trackLossReason: null
      }
    }
  }
}

// ============================================================================
// Vector Math Helpers (Pure, Zero Three.js Dependency)
// ============================================================================

export function getMissileNoseUnitVector(orientation: Readonly<Quat>): Vec3 {
  // Local nose forward is -Z = (0, 0, -1)
  const vx = 0
  const vy = 0
  const vz = -1
  const tx = 2 * (orientation.y * vz - orientation.z * vy)
  const ty = 2 * (orientation.z * vx - orientation.x * vz)
  const tz = 2 * (orientation.x * vy - orientation.y * vx)
  const rx = vx + orientation.w * tx + (orientation.y * tz - orientation.z * ty)
  const ry = vy + orientation.w * ty + (orientation.z * tx - orientation.x * tz)
  const rz = vz + orientation.w * tz + (orientation.x * ty - orientation.y * tx)
  const len = Math.hypot(rx, ry, rz) || 1
  return { x: rx / len, y: ry / len, z: rz / len }
}

export function getMissileUpUnitVector(orientation: Readonly<Quat>): Vec3 {
  // Local up is +Y = (0, 1, 0)
  const vx = 0
  const vy = 1
  const vz = 0
  const tx = 2 * (orientation.y * vz - orientation.z * vy)
  const ty = 2 * (orientation.z * vx - orientation.x * vz)
  const tz = 2 * (orientation.x * vy - orientation.y * vx)
  const rx = vx + orientation.w * tx + (orientation.y * tz - orientation.z * ty)
  const ry = vy + orientation.w * ty + (orientation.z * tx - orientation.x * tz)
  const rz = vz + orientation.w * tz + (orientation.x * ty - orientation.y * tx)
  const len = Math.hypot(rx, ry, rz) || 1
  return { x: rx / len, y: ry / len, z: rz / len }
}

export function angleBetweenUnitVectorsDeg(a: Readonly<Vec3>, b: Readonly<Vec3>): number {
  const dot = clamp(a.x * b.x + a.y * b.y + a.z * b.z, -1, 1)
  return Math.acos(dot) * RAD_TO_DEG
}

export function rotateUnitVectorToward(
  from: Readonly<Vec3>,
  to: Readonly<Vec3>,
  maxAngleRad: number
): Vec3 {
  const dot = clamp(from.x * to.x + from.y * to.y + from.z * to.z, -1, 1)
  const theta = Math.acos(dot)
  if (theta <= 1e-7 || maxAngleRad >= theta) {
    const len = Math.hypot(to.x, to.y, to.z) || 1
    return { x: to.x / len, y: to.y / len, z: to.z / len }
  }
  if (maxAngleRad <= 0) {
    return { x: from.x, y: from.y, z: from.z }
  }
  const f = maxAngleRad / theta
  const sinTheta = Math.sin(theta)
  if (sinTheta > 1e-6) {
    const wFrom = Math.sin((1 - f) * theta) / sinTheta
    const wTo = Math.sin(f * theta) / sinTheta
    const rx = from.x * wFrom + to.x * wTo
    const ry = from.y * wFrom + to.y * wTo
    const rz = from.z * wFrom + to.z * wTo
    const len = Math.hypot(rx, ry, rz) || 1
    return { x: rx / len, y: ry / len, z: rz / len }
  }
  const rx = from.x + (to.x - from.x) * f
  const ry = from.y + (to.y - from.y) * f
  const rz = from.z + (to.z - from.z) * f
  const len = Math.hypot(rx, ry, rz) || 1
  return { x: rx / len, y: ry / len, z: rz / len }
}

export function clampUnitVectorToCone(
  vec: Readonly<Vec3>,
  coneAxis: Readonly<Vec3>,
  maxConeAngleRad: number
): Vec3 {
  const dot = clamp(vec.x * coneAxis.x + vec.y * coneAxis.y + vec.z * coneAxis.z, -1, 1)
  const angle = Math.acos(dot)
  if (angle <= maxConeAngleRad + 1e-7) {
    return { x: vec.x, y: vec.y, z: vec.z }
  }
  return rotateUnitVectorToward(coneAxis, vec, maxConeAngleRad)
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v))
}

function normalizeAnglePositive(rad: number): number {
  return ((rad % TWO_PI) + TWO_PI) % TWO_PI
}
