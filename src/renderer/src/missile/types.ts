import type { Quat, Vec3 } from '../aircraft/types'
import type { SamPlatformId } from '../scenario/types'

/**
 * Pure data-driven types, structured missile database schemas, category classifications,
 * simulation states, and future extension interfaces for Phase 4A & Phase 4B.
 * Kept 100% independent of Three.js rendering objects.
 *
 * World coordinate convention:
 *   +X = East (m), +Y = Up / Altitude (m), -Z = North (m)
 */

export type MissileId = string
export type MissileCategory = 'aam' | 'sam'
export type MissileLaunchPlatform = 'air' | 'surface'

/**
 * High-level guidance classification badge (preserved for Phase 4A compatibility
 * and extended for Phase 4B).
 */
export type MissileGuidanceClassification =
  | 'IR'
  | 'IR+OPTICAL'
  | 'SARH'
  | 'ARH'
  | 'CLOS'
  | 'MCLOS'
  | 'SACLOS'
  | 'LOSBR'
  | 'IOG+IR'
  | 'IOG+SARH'
  | 'IOG+ARH'

/**
 * Primary guidance mechanism family (strictly keeps SACLOS, LOSBR, MCLOS, SARH, ARH, IR, IR_OPTICAL distinct).
 */
export type MissileGuidanceMechanism =
  | 'IR'
  | 'IR_OPTICAL'
  | 'SARH'
  | 'ARH'
  | 'SACLOS'
  | 'LOSBR'
  | 'MCLOS'

/**
 * Authoritative 11 worksheet category groups from `Guided Weaponry Data - Hono.xlsx`.
 */
export type MissileCategoryGroupId =
  | 'aam-ir-rear'
  | 'aam-ir-all'
  | 'aam-sarh'
  | 'aam-arh'
  | 'aam-manual'
  | 'sam-ir'
  | 'sam-iroptical'
  | 'sam-sarh'
  | 'sam-arh'
  | 'sam-losbr'
  | 'sam-saclos'

export type IrAspectCapability = 'rear-aspect' | 'all-aspect' | null

export interface MissileCategoryGroupMetadata {
  readonly id: MissileCategoryGroupId
  readonly platform: MissileCategory
  readonly launchPlatform: MissileLaunchPlatform
  readonly worksheetName: string
  readonly label: string
  readonly shortLabel: string
  readonly defaultGuidanceMechanism: MissileGuidanceMechanism
  readonly description: string
}

export interface MissileCapabilities {
  readonly inertialGuidance: boolean
  readonly gnss: boolean
  readonly datalink: boolean
  readonly canDatalinkReconnect: boolean
  readonly irccm: boolean
  readonly dualModeSeeker: boolean
  readonly radarSlaving: boolean
  readonly lockAfterLaunch: boolean
  readonly orientingPhase: boolean
  readonly thrustVectoring: boolean
  readonly loft: boolean
  readonly tailTracer: boolean
  readonly unpoweredDart: boolean
}

/**
 * Provenance classification for each missile parameter so imported spreadsheet values,
 * derived quantities, and temporary simulation assumptions are never conflated.
 */
export type ParameterSourceKind =
  | 'imported-spreadsheet'
  | 'derived'
  | 'temporary-simulation-assumption'

export interface ParameterSourceMetadata {
  readonly kind: ParameterSourceKind
  readonly sourceField?: string
  readonly note: string
}

export type PropulsionStageName = 'BOOST' | 'SUSTAIN'

export interface PropulsionStageDefinition {
  /** 0-based stage index (0 = BOOST, 1 = SUSTAIN). */
  readonly stageIndex: number
  /** Stage role label displayed in HUD when active. */
  readonly name: PropulsionStageName
  /** Longitudinal motor thrust during this stage in Newtons (N). */
  readonly thrustNewtons: number
  /** Burn duration of this stage in seconds (s). May be 0 for instant ejection motor mass drop (e.g. Mistral/Starstreak). */
  readonly burnDurationSec: number
  /** Propellant mass consumed across this stage in kilograms (kg). */
  readonly propellantMassKg: number
  /** Optional coast delay after the previous stage finishes before this stage ignites (s). */
  readonly startDelayAfterPrevSec?: number
}

export interface Stage2ActivationConditions {
  /** `Time from launch above which second stage starts: [s]` */
  readonly minTimeFromLaunchSec: number | null
  /** `ETA to impact below which second stage starts: [s]` (guidance-dependent; stored as metadata in Phase 4B) */
  readonly maxEtaToImpactSec: number | null
  /** `Minimum speed below which second stage starts: [m/s]` */
  readonly minSpeedMps: number | null
  /** `Minimum closure rate below which second stage starts: [m/s]` (guidance-dependent; stored as metadata in Phase 4B) */
  readonly minClosureRateMps: number | null
}

/**
 * Aerodynamic drag parameters for the 3D point-mass flight model.
 */
export interface MissileAerodynamicParameters {
  /** Missile body diameter (m) used to derive reference cross-sectional area A_ref = pi * (d/2)^2. */
  readonly caliberMeters: number
  /** Overall missile length (m) used for procedural visual scaling and finesse reference. */
  readonly lengthMeters: number
  /** Dimensionless drag multiplier (corresponds to spreadsheet CxK multiplier; 1.0 = nominal). */
  readonly dragCoefficientMultiplier: number
  /** Baseline subsonic zero-lift axial drag coefficient Cd0 (temporary aerodynamic model calibration). */
  readonly baseZeroLiftCd: number
  /**
   * Whether `referenceMaxSpeedMps` is a physical speed cap.
   * Defaults to false so maximum listed speed is used for reference/validation only.
   */
  readonly enforceListedMaxSpeedCap?: boolean
}

// ============================================================================
// Structured Phase 4B Profile Groups (Imported from Workbook)
// ============================================================================

export interface MissileIdentityProperties {
  readonly id: MissileId
  readonly displayName: string
  readonly disambiguatedName: string
  readonly shortName: string
  readonly worksheetName: string
  readonly columnLetter: string
  readonly columnIndex: number
  readonly category: MissileCategory
  readonly launchPlatform: MissileLaunchPlatform
  readonly categoryGroupId: MissileCategoryGroupId
  readonly guidanceMechanism: MissileGuidanceMechanism
  readonly guidanceClassification: MissileGuidanceClassification
  readonly rawGuidanceType: string | null
  readonly irAspectCapability: IrAspectCapability
  readonly capabilities: MissileCapabilities
  readonly additionalNotes: string | null
  readonly launchLoadoutLimitG?: number | null
}

export interface MissilePhysicalProperties {
  readonly launchMassKg: number
  readonly stage1FuelMassKg: number | null
  readonly stage2FuelMassKg: number | null
  readonly totalFuelMassKg: number
  readonly dryMassKg: number
  readonly calibreMm: number
  readonly caliberMeters: number
  readonly lengthMeters: number
  readonly comToStabilisersMeters: number | null
}

export interface MissilePropulsionProperties {
  readonly ignitionDelaySec: number
  readonly stage1ForceN: number | null
  readonly stage1BurnTimeSec: number | null
  readonly stage1RawAccelMps2: number | null
  readonly stage1IspSec: number | null
  readonly stage1DeltaVMps: number | null
  readonly stage2ForceN: number | null
  readonly stage2BurnTimeSec: number | null
  readonly stage2IspSec: number | null
  readonly stage2DeltaVMps: number | null
  readonly totalDeltaVMps: number | null
  readonly stage2ActivationConditions: Stage2ActivationConditions | null
}

export interface MissileFlightProperties {
  readonly dragCoefficientMultiplier: number
  readonly simplifiedBallisticCoefficient: number | null
  readonly maxLaunchAngleRaw: string | number | null
  readonly maxAxisValues: number | null
  readonly maxFinAoaDeg: number | string | null
  readonly maxFinLateralAccelG: number | null
  readonly maxLateralAccelG: number | null
  readonly maxAoaDeg: number | null
  readonly wingAreaMultiplier: number | null
  readonly startSpeedMps: number | null
  readonly maxSpeedMps: number | null
  /** Stored for reference only — never used as a physics constraint. */
  readonly statcardMaxSpeedRaw: number | string | null
  /** Stored for reference only — never used as a physics constraint. */
  readonly statcardLaunchRangeKm: number | null
  /** Stored for reference only — never used as a physics constraint. */
  readonly statcardGuaranteedRangeKm: number | null
  readonly minRangeMeters: number | null
  readonly flightRangeLimitKm: number | null
  readonly flightRangeLimitMeters: number | null
  readonly maxGLoad: number | null
  /** Stored for reference only — never used as a physics constraint. */
  readonly statcardMaxGLoad: number | null
  readonly pullLimitSchedule: readonly string[]
  readonly etaPropMultiplierSchedule: readonly string[]
  readonly thrustVectoring: boolean
  readonly thrustVectoringAngleDeg: number | null
  readonly thrustVectoringAngleStage1Deg: number | null
  readonly thrustVectoringAngleStage2Deg: number | null
  readonly loft: boolean
  readonly loftAngleRaw: number | string | null
  readonly loftTargetElevationDeg: number | null
  readonly loftMaxTargetAngularChangeDegPerSec: number | null
  readonly hasTailTracer: boolean | null
}

export interface PidTermsSpec {
  readonly proportional: number | string | null
  readonly integral: number | string | null
  readonly integralLimit: number | string | null
  readonly derivative: number | string | null
  readonly isTimeScheduled: boolean
  readonly timeDependentTable: readonly string[]
}

export interface OrientingPhaseProperties {
  readonly enabled: boolean
  readonly startDelaySec: number | null
  readonly controlTimeSec: number | null
  readonly elevationAdditionMeters: number | null
  readonly pid: PidTermsSpec
}

export interface RadarSeekerParameters {
  readonly sidelobeAttenuationDb: number | null
  readonly transmitterPower: number | null
  readonly transmitterHalfSensitivityAngleDeg: number | null
  readonly transmitterSidelobeSensitivityDb: number | null
  readonly receiverHalfSensitivityAngleDeg: number | null
  readonly receiverSidelobeSensitivityDb: number | null
  readonly distanceMinValueMeters: number | null
  readonly distanceMaxValueRaw: number | null
  readonly distanceWidthMeters: number | null
  readonly distanceMinSignalGateMeters: number | null
  readonly distanceRefWidthMeters: number | null
  readonly distanceGateSearchRangeMeters: number | null
  readonly distanceGateAlphaFilter: number | null
  readonly distanceGateBetaFilter: number | null
  readonly dopplerSpeedMinMps: number | null
  readonly dopplerSpeedMaxMps: number | null
  readonly dopplerSpeedWidthMps: number | null
  readonly dopplerSpeedRefWidthMps: number | null
  readonly dopplerSpeedMinSignalGateMps: number | null
  readonly dopplerSpeedGateSearchRangeMps: number | null
  readonly dopplerSpeedGateAlphaFilter: number | null
  readonly dopplerSpeedGateBetaFilter: number | null
}

export interface OpticalSeekerChannelProperties {
  readonly guidanceTypeRaw: string | null
  readonly guidanceStartDelaySec: number | null
  readonly guidanceDurationSec: number | null
  readonly seekerWarmUpTimeSec: number | null
  readonly seekerSearchDurationSec: number | null
  readonly fieldOfViewDeg: number | null
  readonly gimbalLimitDeg: number | null
  readonly trackRateDegPerSec: number | null
  readonly uncagedSeekerBeforeLaunch: boolean | null
  readonly maxLockAngleBeforeLaunchDeg: number | null
  readonly minSunIncidenceAngleDeg: number | null
  readonly baselineLockRangeAllAspectKm: number | null
  readonly baselineFlareDetectionRangeKm: number | null
  readonly maxLockRangeHardLimitKm: number | null
  readonly irccm: boolean | null
  readonly irccmType: string | null
  readonly irccmFieldOfViewDeg: number | null
  readonly gimbalMemorySec: number | null
  readonly maxBreakLockTimeSec: number | null
  readonly canBeSlavedToRadar: boolean | null
  readonly canLockAfterLaunch: boolean | null
  readonly proportionalNavigationMultiplier: number | null
  readonly baseIndicatedAirSpeedMps: number | null
  readonly pid: PidTermsSpec
}

export interface MissileSeekerGuidanceProperties {
  /** Explicit flag indicating seeker/guidance laws are stored for inspection & future Phase 4C+ activation. */
  readonly guidanceImplementedInSim: boolean
  readonly guidanceTypeRaw: string | null
  readonly guidanceStartDelaySec: number | null
  readonly guidanceDurationSec: number | null
  readonly guidanceRangeKm: number | null
  readonly guidanceLaunchSectorDeg: number | null
  readonly guidanceFovDeg: number | null
  readonly guidanceMaxLeadDeg: number | null
  readonly aimTrackingSensitivity: number | null
  readonly seekerWarmUpTimeSec: number | null
  readonly seekerSearchDurationSec: number | null
  readonly fieldOfViewDeg: number | null
  readonly gimbalLimitDeg: number | null
  readonly trackRateDegPerSec: number | null
  readonly uncagedSeekerBeforeLaunch: boolean | null
  readonly maxLockAngleBeforeLaunchDeg: number | null
  readonly minSunIncidenceAngleDeg: number | null
  readonly baselineLockRangeRearAspectKm: number | null
  readonly baselineLockRangeAllAspectKm: number | null
  readonly baselineFlareDetectionRangeKm: number | null
  readonly baselineIrcmDetectionRangeKm: number | null
  readonly baselineDircmDetectionRangeKm: number | null
  readonly baselineLdircmDetectionRangeKm: number | null
  readonly baselineHeadOnAfterburnerLockRangeKm: number | null
  readonly seekerTurnOnRangeToTargetKm: number | null
  readonly maxLockRangeHardLimitKm: number | null
  readonly irccm: boolean | null
  readonly irccmType: string | null
  readonly irccmFieldOfViewDeg: number | null
  readonly irccmRejectionThreshold: number | null
  readonly irccmReactionTimeSec: number | null
  readonly gimbalMemorySec: number | null
  readonly maxBreakLockTimeSec: number | null
  readonly canBeSlavedToRadar: boolean | null
  readonly canLockAfterLaunch: boolean | null
  readonly band: string | null
  readonly signalType: string | null
  readonly angularSpeedRejectionThresholdDegPerSec: number | null
  readonly accelerationRejectionThresholdRangeRaw: string | null
  readonly inertialGuidanceDriftSpeedMps: number | null
  readonly maxIogGnssGuidanceErrorMeters: number | null
  readonly datalink: boolean | null
  readonly canDatalinkReconnect: boolean | null
  readonly radarTransmitterReceiver: RadarSeekerParameters | null
  readonly proportionalNavigationMultiplier: number | null
  readonly baseIndicatedAirSpeedMps: number | null
  readonly pid: PidTermsSpec
  /** Populated for dual-channel SAM (IROPTICAL) missiles (rows 68–101). */
  readonly secondaryOpticalChannel: OpticalSeekerChannelProperties | null
  /** Populated when Orienting properties section is present on the worksheet. */
  readonly orienting: OrientingPhaseProperties | null
}

export interface MissileFuzeWarheadProperties {
  readonly explosiveMassKgTnt: number | null
  readonly warheadType: string | null
  readonly penetrationMm: number | string | null
  readonly penetrationTable: readonly string[]
  readonly hasProximityFuze: boolean
  readonly proximityFuzeRangeMeters: number | null
  readonly proximityFuzeArmingDistanceMeters: number | null
  readonly proximityFuzeArmingDistanceFromTargetMeters: number | null
  readonly proximityFuzeMinAltitudeMeters: number | null
  readonly proximityFuzeDelaySec: number | null
  readonly impactFuzeSensitivityMm: number | null
  readonly impactFuzeDelayMeters: number | null
}

export interface MissileStructuredProfile {
  readonly identity: MissileIdentityProperties
  readonly physical: MissilePhysicalProperties
  readonly propulsion: MissilePropulsionProperties
  readonly flight: MissileFlightProperties
  readonly seekerAndGuidance: MissileSeekerGuidanceProperties
  readonly fuzeAndWarhead: MissileFuzeWarheadProperties
}

export interface MissileDefinition {
  readonly id: MissileId
  readonly name: string
  readonly disambiguatedName?: string
  readonly shortName: string
  readonly category: MissileCategory
  readonly launchPlatform?: MissileLaunchPlatform
  readonly categoryGroupId?: MissileCategoryGroupId
  readonly guidanceMechanism?: MissileGuidanceMechanism
  readonly guidanceClassification: MissileGuidanceClassification
  readonly irAspectCapability?: IrAspectCapability
  readonly capabilities?: MissileCapabilities
  /**
   * For SAM missiles, identifies which ground launcher system fires this missile by default.
   * Keeps SAM launcher vehicles (SPYDER, FB-10, IRIS-T SLM, NASAMS) distinct from the missiles they fire.
   */
  readonly defaultSamPlatformId?: SamPlatformId
  /** Total mass at launch before propellant consumption (kg). */
  readonly initialMassKg: number
  /** Total propellant mass across all propulsion stages (kg). */
  readonly propellantMassKg: number
  /** Burnout / dry mass after all propellant is expended (kg). */
  readonly dryMassKg: number
  /** Delay between rail/canister release and first stage motor ignition (s). */
  readonly ignitionDelaySec: number
  /** Ordered propulsion stages (supports 0-stage darts, 1-stage boost, or 2-stage boost + sustain). */
  readonly stages: readonly PropulsionStageDefinition[]
  /** Aerodynamic drag configuration. */
  readonly aerodynamics: MissileAerodynamicParameters
  /** Maximum permitted flight time before the missile expires (s). */
  readonly maxFlightTimeSec: number
  /** Optional flight range limit in metres (`Flight range limit: [km]` * 1000). */
  readonly flightRangeLimitMeters?: number
  /** Optional initial canister/rail launch speed in m/s (`Start speed: [m/s]`). */
  readonly startSpeedMps?: number
  /** Reference maximum speed (m/s) for telemetry validation (not used as a constant speed!). */
  readonly referenceMaxSpeedMps?: number
  /**
   * Local launch offset in launcher body frame (+X right, +Y up, -Z forward).
   * For AAM: wing/fuselage station offset relative to Fighter A.
   * For SAM: canister muzzle offset relative to ground launcher origin.
   */
  readonly localLaunchOffset: Readonly<Vec3>
  /** Default elevation angle (degrees above horizon) when launched from a stationary SAM platform. */
  readonly samLaunchElevationDeg?: number
  /** Primary body accent color for 3D visualization and trail. */
  readonly visualColor: string
  /** Exhaust plume color while motor is burning. */
  readonly exhaustColor: string
  /** Summary of data provenance (imported vs temporary simulation assumption). */
  readonly provenanceSummary: string
  /** Per-parameter source metadata. */
  readonly parameterSources: Readonly<Record<string, ParameterSourceMetadata>>
  /** Complete structured workbook profile (populated for all 198 authoritative workbook missiles). */
  readonly profile?: MissileStructuredProfile
}

// ---------------------------------------------------------------- Simulation State

export type MissileLifecycleStatus = 'ATTACHED' | 'LAUNCHED' | 'POWERED' | 'COASTING' | 'EXPIRED'

export type MissileMotorStatus =
  | 'ATTACHED'
  | 'IGNITION_DELAY'
  | 'BOOST'
  | 'SUSTAIN'
  | 'COASTING'
  | 'EXPIRED'

export interface MissileStateSnapshot {
  readonly missileId: MissileId
  readonly missileName: string
  readonly category: MissileCategory
  readonly guidanceClassification: MissileGuidanceClassification
  readonly simTime: number
  readonly lifecycleStatus: MissileLifecycleStatus
  readonly motorStatus: MissileMotorStatus
  /** World position in metres (+X East, +Y Up/Altitude, -Z North). */
  readonly position: Vec3
  /** World velocity vector in m/s. */
  readonly velocity: Vec3
  /** Net world acceleration vector in m/s^2. */
  readonly acceleration: Vec3
  /** Unit orientation quaternion in world space (local -Z = longitudinal nose forward). */
  readonly orientation: Quat
  readonly headingRad: number
  readonly pitchRad: number
  readonly rollRad: number
  /** Current 3D speed ||v|| in m/s. */
  readonly speed: number
  /** Current Mach number ||v|| / a(altitude). */
  readonly mach: number
  /** Current altitude above ground plane (position.y) in metres. */
  readonly altitude: number
  /** Current instantaneous mass in kg. */
  readonly currentMassKg: number
  /** Remaining unburned propellant mass in kg. */
  readonly remainingPropellantKg: number
  /** Elapsed time since launch release in seconds. */
  readonly elapsedFlightTimeSec: number
  /** Active 0-based propulsion stage index, or null during ignition delay / coasting / expired. */
  readonly currentStageIndex: number | null
  /** Human-readable propulsion stage label (e.g. 'Stage 1/2 · BOOST', 'Coast', 'Pre-Launch'). */
  readonly currentStageLabel: string
  /** Total number of propulsion stages configured on this missile. */
  readonly totalStages: number
  /** Remaining burn time in the currently active stage (s). */
  readonly remainingStageBurnSec: number
  /** Remaining total burn time across all unexpended propulsion stages (s). */
  readonly remainingTotalBurnSec: number
  /** Current longitudinal motor thrust force (N). */
  readonly currentThrustNewtons: number
  /** Current aerodynamic drag force magnitude (N). */
  readonly currentDragNewtons: number
  /** Local atmospheric air density rho (kg/m^3) at current altitude. */
  readonly atmosphericDensityKgPerM3: number
  /** Cumulative 3D path distance traveled since launch (m). */
  readonly distanceTraveledMeters: number
  /** Phase 4B.1 live target tracking and seeker state snapshot (independent of Three.js). */
  readonly tracking?: MissileTrackingSnapshot
  /** Phase 4B.2 live guidance autopilot telemetry snapshot (independent of Three.js). */
  readonly guidance?: MissileGuidanceSnapshot
}

// ============================================================================
// Phase 4B.1 — Missile Tracking Foundation Types & Modular Seeker Interfaces
// ============================================================================

export type MissileTrackingState =
  | 'SEARCHING'
  | 'ACQUIRING'
  | 'TRACKING'
  | 'TRACK_LOST'
  | 'REACQUIRING'

export type SeekerWarmUpStatus = 'NOT_APPLICABLE' | 'WARMING_UP' | 'WARM_READY'

export type GuidanceActivationStatus =
  | 'PRE_LAUNCH'
  | 'GUIDANCE_START_DELAY'
  | 'GUIDANCE_WINDOW_ACTIVE'
  | 'GUIDANCE_DURATION_EXPIRED'

export type ControlResponseStatus = 'UNGUIDED_PHASE_4B1_NO_STEERING' | 'ACTIVE_STEERING'

/**
 * Typed adapter over a `MissileDefinition` exposing exact source tracking/seeker fields
 * without mutating source values or inventing missing values.
 * Missing source fields are strictly preserved as `null`.
 */
export interface MissileTrackingProfileAdapter {
  // 1. Missile Identity (preserves unique IDs of duplicate display names)
  readonly missileId: MissileId
  readonly displayName: string
  readonly disambiguatedName: string
  readonly shortName: string
  readonly worksheetName: string | null
  readonly columnLetter: string | null
  readonly category: MissileCategory
  readonly categoryGroupId: MissileCategoryGroupId | null

  // 2. Guidance Type
  readonly guidanceMechanism: MissileGuidanceMechanism | null
  readonly guidanceClassification: MissileGuidanceClassification
  readonly rawGuidanceType: string | null

  // 3. Guidance Timing
  readonly guidanceStartDelaySec: number | null
  readonly guidanceDurationSec: number | null

  // 4. Seeker Warm-Up & Search Data
  readonly seekerWarmUpTimeSec: number | null
  readonly seekerSearchDurationSec: number | null
  readonly uncagedSeekerBeforeLaunch: boolean | null
  readonly maxLockAngleBeforeLaunchDeg: number | null
  readonly canLockAfterLaunch: boolean | null

  // 5. FOV, Gimbal Limits, Tracking Rate
  /** Exact `Field of view: [degrees]` from seeker rows (null if `-`). */
  readonly fieldOfViewDeg: number | null
  /** Exact `Guidance field of view: [degrees]` from command/LOSBR rows (null if `-`). */
  readonly guidanceFovDeg: number | null
  /** Exact `Gimbal limit: [degrees]` (null if `-`). */
  readonly gimbalLimitDeg: number | null
  /** Exact `Track rate: [degrees/second]` (null if `-`). */
  readonly trackRateDegPerSec: number | null

  // 6. Lock & Guidance Ranges
  readonly baselineLockRangeRearAspectKm: number | null
  readonly baselineLockRangeAllAspectKm: number | null
  readonly baselineHeadOnAfterburnerLockRangeKm: number | null
  readonly seekerTurnOnRangeToTargetKm: number | null
  readonly maxLockRangeHardLimitKm: number | null
  readonly guidanceRangeKm: number | null

  // 7. Gimbal Memory, Break-Lock Time, and PN Multiplier
  readonly gimbalMemorySec: number | null
  readonly maxBreakLockTimeSec: number | null
  readonly proportionalNavigationMultiplier: number | null

  // 8. IRCCM Capabilities (Phase 4B.1.1 preparation)
  readonly irccm?: boolean | null
  readonly irccmType?: string | null
  readonly irccmFieldOfViewDeg?: number | null
  /** Configured gate width / tracking gate angle (degrees, or null if unmodeled). Matches irccmFieldOfViewDeg. */
  readonly gateWidthDeg?: number | null

  // 9. Field Availability Audit
  readonly availableFields: readonly string[]
  readonly missingFields: readonly string[]
}

/**
 * 3D Target-Relative Kinematics computed at 120 Hz from actual simulation states
 * of the missile and target aircraft (Fighter B).
 */
export interface TargetRelativeKinematics {
  readonly targetId: string
  readonly targetPosition: Vec3
  readonly targetVelocity: Vec3
  /** r = p_target - p_missile in world metres (+X East, +Y Up, -Z North). */
  readonly relativePosition: Vec3
  /** 3D Euclidean range ||r|| in metres. */
  readonly rangeMeters: number
  /** v_rel = v_target - v_missile in m/s. */
  readonly relativeVelocity: Vec3
  /** Closing speed V_c = -(r · v_rel) / ||r|| in m/s (positive = closing, negative = opening). */
  readonly closingSpeedMps: number
  /** Unit line-of-sight vector u_LOS = r / ||r|| from missile to target. */
  readonly losUnitVector: Vec3
  /** World azimuth of the LOS vector in radians (0 = North/-Z, +pi/2 = East/+X). */
  readonly losAzimuthRad: number
  /** World elevation of the LOS vector in radians (+Up). */
  readonly losElevationRad: number
  /** 3D angular velocity vector of the line of sight omega_LOS = (r x v_rel) / ||r||^2 in rad/s. */
  readonly losAngularVelocityVecRadPerSec: Vec3
  /** Magnitude of line-of-sight angular rate ||omega_LOS|| in rad/s. */
  readonly losAngularRateRadPerSec: number
  /** Magnitude of line-of-sight angular rate in deg/s. */
  readonly losAngularRateDegPerSec: number
  /** Angle between missile longitudinal nose axis (-Z body) and target LOS in degrees (0..180). */
  readonly boresightOffAxisDeg: number
  /** Target aspect angle relative to missile-to-target LOS in degrees (0° = rear aspect, 180° = head-on). */
  readonly targetAspectAngleDeg: number
}

/**
 * Snapshot of the Phase 4B.1 Geometric Tracking Foundation at a specific simulation step.
 * Keeps warm-up, acquisition/tracking, guidance activation delay, and control response strictly separate.
 */
export interface MissileTrackingSnapshot {
  readonly trackerModelId: string
  readonly trackerModelLabel: string
  readonly simTime: number
  readonly missileId: MissileId
  readonly missileName: string

  // --- Concept 1: Seeker Warm-Up (Pre-launch / activation readiness) ---
  readonly seekerWarmUpStatus: SeekerWarmUpStatus
  readonly seekerWarmUpElapsedSec: number
  readonly seekerWarmUpRequiredSec: number | null
  readonly seekerSearchElapsedSec: number
  readonly seekerSearchDurationLimitSec: number | null

  // --- Concept 2: Target Acquisition & Geometric Tracking State ---
  readonly trackingState: MissileTrackingState
  readonly previousTrackingState: MissileTrackingState
  readonly stateTransitionReason: string
  readonly isLocked: boolean
  readonly hasEverTracked: boolean
  /** Progress (0..1) through initial acquisition (`ACQUIRING`) or reacquisition (`REACQUIRING`) dwell gate. */
  readonly acquisitionProgress01: number
  /** Current world-space unit direction of the seeker gimbal look axis. */
  readonly seekerAxisUnit: Vec3
  /** Angle between missile nose axis and seeker gimbal axis (deg). */
  readonly seekerGimbalAngleDeg: number
  /** Angle between seeker gimbal look axis and target LOS (deg). */
  readonly seekerTrackingErrorDeg: number
  /** Elapsed time since track was lost when in TRACK_LOST or REACQUIRING (s). */
  readonly timeSinceTrackLostSec: number
  /** Whether the seeker is currently holding last LOS direction inside its gimbal memory window. */
  readonly inGimbalMemoryWindow: boolean

  // --- Concept 3: Guidance Activation Delay (Post-launch timer) ---
  readonly guidanceActivationStatus: GuidanceActivationStatus
  readonly guidanceStartDelaySec: number | null
  readonly guidanceStartDelayRemainingSec: number
  readonly guidanceDurationSec: number | null
  readonly guidanceDurationRemainingSec: number | null
  /** True only when missile is in flight, guidance start delay has elapsed, and guidance duration has not expired. */
  readonly isGuidanceWindowOpen: boolean

  // --- Concept 4: Missile Control Response (Physical steering — inactive in Phase 4B.1) ---
  readonly controlResponseStatus: ControlResponseStatus
  readonly steeringActive: boolean

  // --- Target-Relative Kinematics (Fighter B) ---
  readonly kinematics: TargetRelativeKinematics | null

  // --- Evaluated Geometric Gate Status & Explicit Assumptions ---
  readonly withinRangeGate: boolean
  readonly withinGimbalLimit: boolean
  /** Whether target is within pre-launch lock angle restriction while attached (always true in flight). */
  readonly withinPreLaunchLockAngle: boolean
  /** Whether pre-launch lock angle restriction is currently active (attached with specified angle). */
  readonly isPreLaunchLockRestricted: boolean
  readonly withinFovGate: boolean
  readonly withinTrackRateLimit: boolean
  readonly effectiveMaxRangeMeters: number | null
  /** Physical seeker head gimbal limit in degrees (e.g. 45° for AIM-9L). */
  readonly effectiveGimbalLimitDeg: number
  /** Pre-launch off-boresight lock angle limit in degrees (e.g. 40° for AIM-9L, or null if unconstrained). */
  readonly effectivePreLaunchLockAngleDeg: number | null
  /** Acquisition search FOV full angle in degrees (null if unmodeled in workbook). */
  readonly acquisitionFovDeg: number | null
  /** Current instantaneous tracking FOV full angle in degrees (null if unmodeled in workbook). */
  readonly trackingFovDeg: number | null
  /** Narrowed IRCCM tracking FOV full angle in degrees (null if missile has no FOV-based IRCCM). */
  readonly irccmNarrowFovDeg: number | null
  /** Exact imported normal seeker FOV full angle in degrees (null if unmodeled/unavailable in workbook). */
  readonly seekerFovDeg?: number | null
  /** Exact imported tracking gate / gate width full angle in degrees (null if unmodeled/unavailable in workbook). */
  readonly gateWidthDeg?: number | null
  /** Geometric half-angle gate currently evaluated by the tracker (degrees). */
  readonly effectiveFovHalfAngleDeg: number
  readonly effectiveTrackRateDegPerSec: number
  readonly activeAssumptions: readonly string[]

  // --- Concept 5: Future Countermeasure Debugging Architecture (Phase 4B.1.1+) ---
  readonly countermeasureDebug?: SeekerCountermeasureDebugState
}

// ---------------------------------------------------------------- Countermeasure Debug Architecture

export type SeekerTargetClassification = 'aircraft' | 'flare' | 'chaff' | 'decoy'

export type SeekerSelectionStatus =
  | 'SELECTED_TARGET'
  | 'REJECTED_OUTSIDE_FOV'
  | 'REJECTED_GIMBAL_LIMIT'
  | 'REJECTED_PRELAUNCH_LOCK_ANGLE'
  | 'REJECTED_RANGE'
  | 'REJECTED_IRCCM'
  | 'CANDIDATE'

export interface SeekerDetectionTarget {
  readonly id: string
  readonly type: SeekerTargetClassification
  readonly position: Vec3
  readonly velocity: Vec3
  readonly angularOffsetFromSeekerDeg: number
  readonly insideFov: boolean
  readonly insideGimbal: boolean
  readonly insidePreLaunchLockAngle: boolean
  readonly selectionStatus: SeekerSelectionStatus
  readonly rejectionReason?: string
}

export interface SeekerCountermeasureDebugState {
  readonly hasIrccmCapability: boolean
  readonly irccmType: string | null
  readonly irccmActive: boolean
  readonly seekerShutoffActive: boolean
  readonly detectedObjects: readonly SeekerDetectionTarget[]
  readonly primaryTargetId: string | null
  readonly trackLossReason: string | null
}

// ---------------------------------------------------------------- Phase 4B.2 & 4B.3 Guidance & Autopilot Interfaces

export type GuidancePhase = 'DIRECT' | 'LOFT' | 'TERMINAL'

export type MissileGuidanceStatus =
  | 'INACTIVE_ATTACHED'
  | 'PRE_GUIDANCE_DELAY'
  | 'ACTIVE_GUIDANCE'
  | 'TRACK_LOST_COAST'
  | 'GUIDANCE_DURATION_EXPIRED'
  | 'DISABLED'

export interface MissileGuidanceSnapshot {
  readonly guidanceLaw: string
  readonly status: MissileGuidanceStatus
  /** Active guidance phase: DIRECT (standard PN), LOFT (climb toward loft angle), or TERMINAL (diving PN). */
  readonly guidancePhase: GuidancePhase
  /** Whether the missile definition supports lofting from authoritative specifications. */
  readonly loftCapable: boolean
  /** Configured loft climb angle in degrees (if loft-capable). */
  readonly loftAngleDeg: number | null
  /** Configured loft target elevation termination threshold in degrees (if loft-capable). */
  readonly loftTargetElevationDeg: number | null
  /** Configured loft max target angular change rate in deg/s (if loft-capable). */
  readonly loftMaxTargetAngularChangeDegPerSec: number | null
  readonly pnMultiplier: number
  /** Commanded lateral acceleration in Gs before physical limits. */
  readonly commandedG: number
  /** Net available lateral acceleration in Gs under current speed, altitude, and motor burn. */
  readonly availableG: number
  /** Actual delivered lateral acceleration in Gs after actuator lag, rate limits, and dynamic authority caps. */
  readonly actualG: number
  /** Rated structural/aerodynamic G ceiling from workbook. */
  readonly maxRatedG: number
  /** Commanded lateral acceleration vector in world space (m/s^2). */
  readonly commandedAccel: Vec3
  /** Actual delivered lateral acceleration vector in world space (m/s^2). */
  readonly actualLateralAccel: Vec3
  /** Whether commanded G exceeds available G. */
  readonly isSaturated: boolean
  /** Aerodynamic control authority cap based on dynamic pressure q/q_ref. */
  readonly speedDependentMaxG: number
  /** Multiplier (0..1) from authoritative pull limit schedule. */
  readonly pullScheduleLimit01: number
  /** Additional lateral G available from active thrust vectoring. */
  readonly thrustVectoringG: number
  /** Closing speed V_c (m/s). */
  readonly closingSpeedMps: number
  /** Line-of-sight angular rate ||omega_LOS|| (deg/s). */
  readonly losAngularRateDegPerSec: number
  /** Local dynamic pressure in kPa. */
  readonly dynamicPressureKPa: number
  /** Active assumptions or guidance law annotations. */
  readonly assumptions: readonly string[]
}

/**
 * Extension interface for missile guidance laws (e.g. Proportional Navigation).
 */
export interface MissileGuidance {
  readonly id?: string
  readonly modelLabel?: string
  readonly guidanceType: MissileGuidanceClassification
  configureForMissile?(def: MissileDefinition): void
  onLaunch?(state: MissileStateSnapshot): void
  computeLateralAccelerationCommand?(
    state: MissileStateSnapshot,
    dt: number,
    tracking?: MissileTrackingSnapshot | null
  ): Vec3
  getSnapshot?(): MissileGuidanceSnapshot | null
  reset?(): void
}

/**
 * Modular Seeker interface supporting Phase 4B.1 Geometric Tracking Foundation and
 * future IR, SARH, and ARH seeker replacements without rewriting MissileSystem.
 */
export interface MissileSeeker {
  readonly id?: string
  readonly modelLabel?: string
  readonly locked: boolean
  readonly lineOfSightUnit?: Vec3
  configureForMissile?(def: MissileDefinition): void
  onLaunch?(state: MissileStateSnapshot): void
  updateSeeker?(
    state: MissileStateSnapshot,
    dt: number,
    targeting?: MissileTargeting
  ): MissileTrackingSnapshot | void
  getSnapshot?(): MissileTrackingSnapshot | null
  reset?(): void
}

/**
 * Interface for feeding target state (Fighter B) to the missile seeker/tracking system.
 */
export interface MissileTargeting {
  getTargetId?(): string
  getTargetPosition?(): Vec3 | null
  getTargetVelocity?(): Vec3 | null
}

/**
 * Extension interface for future proximity fuse / direct impact detection.
 * Not active in Phase 4A/4B.
 */
export interface MissileCollision {
  checkIntersection?(prevState: MissileStateSnapshot, currState: MissileStateSnapshot): boolean
}

/**
 * Extension interface for future flare/chaff and IRCCM countermeasure interactions.
 * Not active in Phase 4A/4B.
 */
export interface MissileCountermeasureInteraction {
  evaluateCountermeasures?(state: MissileStateSnapshot, dt: number): void
}

export interface MissileExtensionPorts {
  guidance?: MissileGuidance
  seeker?: MissileSeeker
  targeting?: MissileTargeting
  collision?: MissileCollision
  countermeasureInteraction?: MissileCountermeasureInteraction
}
