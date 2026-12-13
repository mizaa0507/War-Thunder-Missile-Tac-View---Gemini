import type { ImplementedDogfightScenario } from '../aircraft/DogfightScenarios'
import type { ManeuverPreset, Quat, Vec3 } from '../aircraft/types'

/**
 * Pure types and constants for Phase 3 Engagement Scenario Controller.
 * Kept completely independent of Three.js rendering objects.
 */

export type ScenarioMode = 'free' | 'aam' | 'sam' | 'dogfight'
export type EngagementAspect = 'rear' | 'side' | 'front'
export type SamPlatformId = 'spyder' | 'fb-10' | 'iris-t-slm' | 'nasams'
export type ScenarioLifecycleState = 'READY' | 'ACTIVE' | 'COMPLETE'

/**
 * Extension point for missile engagement outcome codes.
 */
export type FutureMissileOutcome =
  | 'TARGET_IMPACT'
  | 'MISSILE_MISSED'
  | 'SEEKER_LOST'
  | 'MISSILE_EXPIRED'
  | 'IMPACT'
  | 'MISS'

export type ScenarioCompletionReason =
  | 'TIME_LIMIT_REACHED'
  | 'USER_TERMINATED'
  | 'BOUNDARY_REACHED'
  | FutureMissileOutcome

export type EngagementOutcome = 'NONE' | 'IMPACT' | 'MISS'

export interface EngagementOutcomeInfo {
  readonly type: 'IMPACT' | 'MISS'
  readonly title: string
  readonly message: string
  readonly simTime: number
  readonly distanceMeters: number
}

export interface ScenarioCompletionInfo {
  readonly reason: ScenarioCompletionReason
  readonly title: string
  readonly message: string
  readonly completedAtSimTime: number
  readonly finalRangeMeters: number
}

export interface ManeuverPresetDefinition {
  readonly id: ManeuverPreset
  readonly label: string
  readonly shortLabel: string
  readonly description: string
}

export const MANEUVER_PRESETS: readonly ManeuverPresetDefinition[] = [
  {
    id: 'straight',
    label: 'Straight Flight',
    shortLabel: 'Straight',
    description: 'Mostly straight flight with subtle, smooth directional and altitude trim.'
  },
  {
    id: 'gentle',
    label: 'Gentle Maneuvers',
    shortLabel: 'Gentle',
    description: 'Smooth, modest heading waves, shallow banking turns, and mild altitude shifts.'
  },
  {
    id: 'evasive',
    label: 'Evasive Maneuvers',
    shortLabel: 'Evasive',
    description: 'Pronounced weaving S-turns and active climb/descent maneuvers.'
  },
  {
    id: 'defensive-break',
    label: 'Defensive Break',
    shortLabel: 'Break',
    description: 'Deliberate high-bank defensive break turn and diving altitude change.'
  }
] as const

export interface SamPlatformDefinition {
  readonly id: SamPlatformId
  readonly name: string
  readonly fullName: string
  readonly primaryColor: string
  readonly accentColor: string
  readonly canisterCount: number
  readonly elevationDeg: number
}

export const SAM_PLATFORMS: readonly SamPlatformDefinition[] = [
  {
    id: 'spyder',
    name: 'SPYDER',
    fullName: 'SPYDER-SR/MR Mobile SAM',
    primaryColor: '#3b82f6',
    accentColor: '#7dd3fc',
    canisterCount: 4,
    elevationDeg: 38
  },
  {
    id: 'fb-10',
    name: 'FB-10',
    fullName: 'FB-10A Short-Range SAM',
    primaryColor: '#2563eb',
    accentColor: '#60a5fa',
    canisterCount: 8,
    elevationDeg: 32
  },
  {
    id: 'iris-t-slm',
    name: 'IRIS-T SLM',
    fullName: 'IRIS-T SLM Medium-Range SAM',
    primaryColor: '#0284c7',
    accentColor: '#38bdf8',
    canisterCount: 4,
    elevationDeg: 52
  },
  {
    id: 'nasams',
    name: 'NASAMS',
    fullName: 'NASAMS III Canister Launcher',
    primaryColor: '#1d4ed8',
    accentColor: '#93c5fd',
    canisterCount: 6,
    elevationDeg: 30
  }
] as const

export const SCENARIO_LIMITS = {
  distanceKm: { min: 0.5, max: 15.0, step: 0.1, default: 4.0 },
  distanceMeters: { min: 500, max: 15_000, default: 4_000 },
  launcherSpeed: { min: 100, max: 500, step: 5, default: 250 },
  targetSpeed: { min: 100, max: 500, step: 5, default: 260 },
  targetAltitude: { min: 200, max: 6_000, step: 50, default: 1_500 },
  durationLimitSec: { min: 10, max: 120, step: 5, default: 35 },
  maxArenaRangeMeters: 35_000,
  aamLauncherSpeed: 250,
  defensiveBreakDefaultTriggerSec: 3.5
} as const

export interface ScenarioConfig {
  /** Tactical policy, independent of Rear/Side/Front initial geometry. */
  readonly dogfightScenario: ImplementedDogfightScenario
  readonly mode: ScenarioMode
  readonly aspect: EngagementAspect
  /** Deterministic aircraft movement preset (default: 'gentle'). */
  readonly maneuverPreset: ManeuverPreset
  /** Initial engagement separation distance in 3D world metres (500 m to 15,000 m). */
  readonly distanceMeters: number
  /** Fighter A (launch aircraft) initial airspeed in m/s (100 to 500 m/s, default: 250). */
  readonly launcherSpeed: number
  /** Target initial airspeed in m/s (100 to 500 m/s, default: 260). */
  readonly targetSpeed: number
  /** Target initial altitude in metres. */
  readonly targetAltitude: number
  /** Selected SAM launcher platform identity (used when mode === 'sam'). */
  readonly samPlatform: SamPlatformId
  /** Configurable demonstration duration limit in seconds before scenario completes. */
  readonly durationLimitSec: number
}

export const DEFAULT_SCENARIO_CONFIG: ScenarioConfig = {
  dogfightScenario: 'general',
  mode: 'free',
  aspect: 'front',
  maneuverPreset: 'gentle',
  distanceMeters: SCENARIO_LIMITS.distanceMeters.default,
  launcherSpeed: SCENARIO_LIMITS.launcherSpeed.default,
  targetSpeed: SCENARIO_LIMITS.targetSpeed.default,
  targetAltitude: SCENARIO_LIMITS.targetAltitude.default,
  samPlatform: 'spyder',
  durationLimitSec: SCENARIO_LIMITS.durationLimitSec.default
}

export interface SamLauncherState {
  readonly active: boolean
  readonly platformId: SamPlatformId
  readonly platformName: string
  readonly fullName: string
  /** World position in metres (stationary at origin 0, 0, 0). */
  readonly position: Vec3
  /** World velocity in m/s (always 0, 0, 0). */
  readonly velocity: Vec3
  /** Azimuth orientation in radians (0 = North -Z). */
  readonly headingRad: number
  readonly pitchRad: number
  readonly rollRad: number
  readonly orientation: Quat
}

export interface ScenarioStatus {
  readonly mode: ScenarioMode
  readonly modeLabel: string
  readonly lifecycleState: ScenarioLifecycleState
  readonly completionInfo: ScenarioCompletionInfo | null
  readonly aspect: EngagementAspect
  readonly aspectLabel: string
  /** Current angle (degrees, 0..180) between target velocity and launcher-to-target LOS. */
  readonly aspectAngleDeg: number
  readonly maneuverPreset: ManeuverPreset
  readonly maneuverPresetLabel: string
  /** Live 3D Euclidean distance between launcher and target in metres. */
  readonly actualRangeMeters: number
  /** Live horizontal ground distance between launcher and target in metres. */
  readonly horizontalRangeMeters: number
  /** Configured initial 3D distance in metres. */
  readonly configuredDistanceMeters: number
  /** Live launcher ground speed in m/s (or 0 for SAM). */
  readonly launcherSpeed: number
  /** Live target ground speed in m/s. */
  readonly targetSpeed: number
  /** Live target altitude in metres. */
  readonly targetAltitude: number
  readonly durationLimitSec: number
  readonly launcherName: string
  readonly targetName: string
  readonly samPlatform: SamPlatformId
  readonly samPlatformName: string
  readonly engagementOutcome?: EngagementOutcome
  readonly engagementOutcomeInfo?: EngagementOutcomeInfo | null
}

export function getSamPlatformDefinition(id: SamPlatformId): SamPlatformDefinition {
  const found = SAM_PLATFORMS.find((p) => p.id === id)
  if (!found) throw new Error(`Unknown SAM platform: ${id}`)
  return found
}

export function getManeuverPresetDefinition(id: ManeuverPreset): ManeuverPresetDefinition {
  const found = MANEUVER_PRESETS.find((p) => p.id === id)
  if (!found) throw new Error(`Unknown maneuver preset: ${id}`)
  return found
}
