/**
 * Pure simulation types for aircraft state, movement presets, and future countermeasure extensions.
 * Kept independent of Three.js rendering objects.
 *
 * World coordinate convention:
 *   +X = East (m), +Y = Up / Altitude (m), -Z = North (m)
 */

export type AircraftId = 'fighter-a' | 'fighter-b'
export type AircraftTeam = 'blue' | 'red'

export type ManeuverPreset = 'straight' | 'gentle' | 'evasive' | 'defensive-break'

export interface Vec3 {
  x: number
  y: number
  z: number
}

export interface Quat {
  x: number
  y: number
  z: number
  w: number
}

export interface ManeuverLeg {
  /** Duration of this leg in seconds. */
  readonly duration: number
  /** Net heading change over this leg in degrees (+ = right turn, - = left turn, 0 = straight). */
  readonly turnDeg: number
  /** Target altitude change over this leg in metres (+ = climb, - = descend, 0 = level). */
  readonly altitudeDelta: number
  /** Target airspeed at the end of this leg in m/s. */
  readonly targetSpeed: number
  /** Human-readable maneuver phase description. */
  readonly label: string
}

export interface AircraftDefinition {
  readonly id: AircraftId
  readonly name: string
  readonly callsign: string
  readonly airframe: string
  readonly team: AircraftTeam
  readonly primaryColor: string
  readonly accentColor: string
  readonly initialPosition: Readonly<Vec3>
  /** Initial heading in degrees (0 = North, 90 = East). */
  readonly initialHeadingDeg: number
  /** Initial airspeed in m/s. */
  readonly initialSpeed: number
  /** Half-cycle maneuver legs (net turn must be ±180°; second half-cycle mirrors automatically). */
  readonly halfCycleLegs: readonly ManeuverLeg[]
}

export interface AircraftStateSnapshot {
  readonly id: AircraftId
  readonly simTime: number
  /** World position in metres (+X East, +Y Up, -Z North). */
  readonly position: Vec3
  /** World velocity vector in m/s. */
  readonly velocity: Vec3
  /** Total 3D airspeed ||v|| in m/s. */
  readonly airspeed: number
  /** Horizontal ground speed sqrt(vx^2 + vz^2) in m/s. */
  readonly groundSpeed: number
  /** Heading in radians [0, 2π), 0 = North (-Z), π/2 = East (+X). */
  readonly headingRad: number
  /** Pitch in radians (-π/2, π/2), + = nose up / climbing. */
  readonly pitchRad: number
  /** Roll (bank angle) in radians (-π, π], + = right wing down. */
  readonly rollRad: number
  /** Instantaneous yaw rate d(heading)/dt in rad/s (+ = turning right, - = turning left). */
  readonly yawRateRadPerSec?: number
  /** Instantaneous normal load factor (G) pulled by the aircraft. */
  readonly loadFactorG?: number
  /** Instantaneous horizontal turn radius in metres. */
  readonly turnRadiusMeters?: number
  /** DOGFIGHT: measured 3D velocity-direction rate and curvature radius (not horizontal yaw). */
  readonly flightPathRateRadPerSec?: number
  readonly flightPathRadiusMeters?: number
  /** DOGFIGHT: specific mechanical energy v²/2 + g*h, J/kg. */
  readonly specificEnergyJPerKg?: number
  /** DOGFIGHT: body-axis roll rate, independent of Euler bank singularities. */
  readonly bodyRollRateRadPerSec?: number
  /** Unit orientation quaternion in world space (local -Z = nose forward, +Y = dorsal up, +X = right wing). */
  readonly orientation: Quat
  /** Active maneuver label. */
  readonly maneuverLabel: string
}

// ---------------------------------------------------------------- Future Countermeasure Extension Point

export type CountermeasureReleaseMode = 'off' | 'single' | 'burst' | 'periodic'

export interface CountermeasureLoadoutConfig {
  readonly mode: CountermeasureReleaseMode
  /** Number of countermeasures per burst (1 to 3). */
  readonly burstCount: 1 | 2 | 3
  /** Interval in seconds between releases in burst or periodic mode. */
  readonly releaseIntervalSec: number
}

export const DEFAULT_COUNTERMEASURE_CONFIG: CountermeasureLoadoutConfig = {
  mode: 'off',
  burstCount: 2,
  releaseIntervalSec: 1.5
}

/**
 * Extension port for future manual and automatic flare/chaff controls.
 * Operates independently of aircraft maneuver presets.
 */
export interface CountermeasureControllerPort {
  getCountermeasureConfig(id: AircraftId): CountermeasureLoadoutConfig
  setCountermeasureConfig(id: AircraftId, config: Partial<CountermeasureLoadoutConfig>): void
}
