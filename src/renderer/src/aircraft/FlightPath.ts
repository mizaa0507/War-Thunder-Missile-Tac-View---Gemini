import type {
  AircraftDefinition,
  AircraftId,
  AircraftStateSnapshot,
  ManeuverLeg,
  Quat,
  Vec3
} from './types'

const DEG_TO_RAD = Math.PI / 180
const TWO_PI = Math.PI * 2
const GRAVITY = 9.80665
/** Fraction of a turn/climb leg used for smooth cosine roll-in and roll-out ramps. */
const RAMP_FRACTION = 0.22
const MAX_BANK_RAD = 72 * DEG_TO_RAD

/**
 * Predefined tactical flight paths for Fighter A (Blue) and Fighter B (Red).
 *
 * Each path defines a half-cycle of maneuver legs whose net turn is ±180°.
 * The full circuit mirrors the second half-cycle (with opposite climb deltas),
 * guaranteeing an exact periodic loop with straight flight, banking turns,
 * and altitude climbs/descents that stays in the central arena indefinitely.
 */
export const AIRCRAFT_DEFINITIONS: readonly AircraftDefinition[] = [
  {
    id: 'fighter-a',
    name: 'Fighter A',
    callsign: 'VIPER 1-1',
    airframe: 'F-16C Block 50',
    team: 'blue',
    primaryColor: '#2f8cff',
    accentColor: '#6ec6ff',
    initialPosition: { x: -850, y: 680, z: 650 },
    initialHeadingDeg: 15,
    initialSpeed: 235,
    halfCycleLegs: [
      {
        duration: 7,
        turnDeg: 0,
        altitudeDelta: 130,
        targetSpeed: 245,
        label: 'Straight Climb'
      },
      {
        duration: 10,
        turnDeg: 135,
        altitudeDelta: 170,
        targetSpeed: 235,
        label: 'Right Bank Climbing Turn'
      },
      {
        duration: 6,
        turnDeg: 0,
        altitudeDelta: 0,
        targetSpeed: 260,
        label: 'High-Alt Straight Dash'
      },
      {
        duration: 7,
        turnDeg: 45,
        altitudeDelta: -60,
        targetSpeed: 235,
        label: 'Right Bank Turn'
      }
    ]
  },
  {
    id: 'fighter-b',
    name: 'Fighter B',
    callsign: 'FLANKER 2-1',
    airframe: 'Su-27SM',
    team: 'red',
    primaryColor: '#ff4757',
    accentColor: '#ff8a93',
    initialPosition: { x: 820, y: 960, z: -620 },
    initialHeadingDeg: 205,
    initialSpeed: 255,
    halfCycleLegs: [
      {
        duration: 6,
        turnDeg: 0,
        altitudeDelta: 0,
        targetSpeed: 265,
        label: 'Straight Level Cruise'
      },
      {
        duration: 7,
        turnDeg: 65,
        altitudeDelta: 180,
        targetSpeed: 245,
        label: 'Right Bank Climb'
      },
      {
        duration: 5,
        turnDeg: 0,
        altitudeDelta: -80,
        targetSpeed: 260,
        label: 'Straight Shallow Dive'
      },
      {
        duration: 12,
        turnDeg: -245,
        altitudeDelta: -260,
        targetSpeed: 255,
        label: 'Left Bank Diving Turn'
      }
    ]
  }
] as const

interface CompiledLeg {
  readonly startTime: number
  readonly endTime: number
  readonly duration: number
  readonly startSpeed: number
  readonly endSpeed: number
  readonly turnRad: number
  readonly altitudeDelta: number
  readonly label: string
}

/**
 * Stateful deterministic propagator for a single aircraft.
 * Steps forward using the fixed simulation timestep `dt`.
 */
export class AircraftFlightPropagator {
  readonly def: AircraftDefinition
  private readonly fullCycleLegs: readonly CompiledLeg[]
  private readonly cycleDuration: number

  private simTime = 0
  private pos: Vec3 = { x: 0, y: 0, z: 0 }
  private headingRad = 0
  private rollRad = 0

  constructor(def: AircraftDefinition) {
    this.def = def
    const mirroredLegs: ManeuverLeg[] = def.halfCycleLegs.map((leg) => ({
      duration: leg.duration,
      turnDeg: leg.turnDeg,
      altitudeDelta: -leg.altitudeDelta,
      targetSpeed: leg.targetSpeed,
      label:
        leg.altitudeDelta > 0
          ? leg.label.replace('Climb', 'Descent').replace('Climbing', 'Descending')
          : leg.altitudeDelta < 0
            ? leg.label.replace('Dive', 'Climb').replace('Diving', 'Climbing')
            : leg.label
    }))

    const allLegs = [...def.halfCycleLegs, ...mirroredLegs]
    const compiled: CompiledLeg[] = []
    let t = 0
    let prevSpeed = def.initialSpeed
    for (const leg of allLegs) {
      compiled.push({
        startTime: t,
        endTime: t + leg.duration,
        duration: leg.duration,
        startSpeed: prevSpeed,
        endSpeed: leg.targetSpeed,
        turnRad: leg.turnDeg * DEG_TO_RAD,
        altitudeDelta: leg.altitudeDelta,
        label: leg.label
      })
      t += leg.duration
      prevSpeed = leg.targetSpeed
    }
    this.fullCycleLegs = compiled
    this.cycleDuration = t
    this.reset()
  }

  /** Restore initial t = 0 state. */
  reset(): AircraftStateSnapshot {
    this.simTime = 0
    this.pos = {
      x: this.def.initialPosition.x,
      y: this.def.initialPosition.y,
      z: this.def.initialPosition.z
    }
    this.headingRad = normalizeAnglePositive(this.def.initialHeadingDeg * DEG_TO_RAD)
    this.rollRad = 0
    return this.buildSnapshot()
  }

  /** Advance one deterministic fixed timestep `dt` (seconds). */
  step(dt: number): AircraftStateSnapshot {
    const t0 = this.simTime
    const tMid = t0 + dt * 0.5
    const t1 = t0 + dt

    const cmdMid = this.evaluateInstantCommands(tMid)
    const cmdEnd = this.evaluateInstantCommands(t1)

    // Advance heading using midpoint yaw rate.
    const nextHeading = normalizeAnglePositive(this.headingRad + cmdMid.yawRate * dt)
    const midHeading = this.headingRad + cmdMid.yawRate * dt * 0.5

    // Decompose midpoint velocity into horizontal (East/North) and vertical (Up).
    const climbRateMid = clamp(cmdMid.climbRate, -cmdMid.speed * 0.7, cmdMid.speed * 0.7)
    const groundSpeedMid = Math.sqrt(Math.max(0, cmdMid.speed * cmdMid.speed - climbRateMid * climbRateMid))
    const vxMid = groundSpeedMid * Math.sin(midHeading)
    const vzMid = -groundSpeedMid * Math.cos(midHeading)

    this.pos.x += vxMid * dt
    this.pos.y = Math.max(50, this.pos.y + climbRateMid * dt)
    this.pos.z += vzMid * dt

    this.headingRad = nextHeading
    this.simTime = t1

    // Coordinated bank angle from lateral centripetal acceleration a_lat = v_ground * yawRate
    const climbRateEnd = clamp(cmdEnd.climbRate, -cmdEnd.speed * 0.7, cmdEnd.speed * 0.7)
    const groundSpeedEnd = Math.sqrt(Math.max(0, cmdEnd.speed * cmdEnd.speed - climbRateEnd * climbRateEnd))
    const targetRoll = clamp(Math.atan2(groundSpeedEnd * cmdEnd.yawRate, GRAVITY), -MAX_BANK_RAD, MAX_BANK_RAD)

    // Smooth roll rate response so wings roll smoothly into and out of turns.
    const rollBlend = 1 - Math.exp(-dt * 6.5)
    this.rollRad += (targetRoll - this.rollRad) * rollBlend
    if (Math.abs(targetRoll) < 1e-4 && Math.abs(this.rollRad) < 1e-3) {
      this.rollRad = 0
    }

    return this.buildSnapshot()
  }

  /** Sample a preview trajectory in world coordinates across one full cycle. */
  sampleOrbitPreview(samples = 240): Vec3[] {
    const probe = new AircraftFlightPropagator(this.def)
    const dt = this.cycleDuration / samples
    const pts: Vec3[] = []
    for (let i = 0; i <= samples; i++) {
      const snap = i === 0 ? probe.reset() : probe.step(dt)
      pts.push({ x: snap.position.x, y: snap.position.y, z: snap.position.z })
    }
    return pts
  }

  private buildSnapshot(): AircraftStateSnapshot {
    const cmd = this.evaluateInstantCommands(this.simTime)
    const climbRate = clamp(cmd.climbRate, -cmd.speed * 0.7, cmd.speed * 0.7)
    const groundSpeed = Math.sqrt(Math.max(0, cmd.speed * cmd.speed - climbRate * climbRate))
    const vx = groundSpeed * Math.sin(this.headingRad)
    const vy = climbRate
    const vz = -groundSpeed * Math.cos(this.headingRad)

    const pitchRad = Math.atan2(vy, groundSpeed)
    const orientation = quatFromAttitude(this.headingRad, pitchRad, this.rollRad)

    return {
      id: this.def.id,
      simTime: this.simTime,
      position: { x: this.pos.x, y: this.pos.y, z: this.pos.z },
      velocity: { x: vx, y: vy, z: vz },
      airspeed: cmd.speed,
      groundSpeed,
      headingRad: this.headingRad,
      pitchRad,
      rollRad: this.rollRad,
      yawRateRadPerSec: cmd.yawRate,
      orientation,
      maneuverLabel: cmd.label
    }
  }

  private evaluateInstantCommands(simTime: number): {
    yawRate: number
    climbRate: number
    speed: number
    label: string
  } {
    const cycleTime = ((simTime % this.cycleDuration) + this.cycleDuration) % this.cycleDuration
    const leg =
      this.fullCycleLegs.find((l) => cycleTime >= l.startTime && cycleTime < l.endTime) ??
      this.fullCycleLegs[this.fullCycleLegs.length - 1]

    const u = clamp((cycleTime - leg.startTime) / leg.duration, 0, 1)
    const profile = trapezoidalProfile(u, RAMP_FRACTION)
    const yawRate = (leg.turnRad / leg.duration) * profile
    const climbRate = (leg.altitudeDelta / leg.duration) * profile
    const smoothU = u * u * (3 - 2 * u)
    const speed = leg.startSpeed + (leg.endSpeed - leg.startSpeed) * smoothU

    return { yawRate, climbRate, speed, label: leg.label }
  }
}

/**
 * Smooth trapezoidal envelope over u in [0, 1] whose integral over [0, 1] is exactly 1.
 * Starts at 0, cosine-ramps to steady plateau 1/(1 - r), and cosine-ramps back to 0.
 */
function trapezoidalProfile(u: number, r: number): number {
  const scale = 1 / (1 - r)
  if (u < r) {
    return 0.5 * (1 - Math.cos((Math.PI * u) / r)) * scale
  }
  if (u > 1 - r) {
    return 0.5 * (1 - Math.cos((Math.PI * (1 - u)) / r)) * scale
  }
  return scale
}

/**
 * Build a unit quaternion from (headingRad, pitchRad, rollRad) in world space:
 *  - Local aircraft nose is -Z, dorsal up is +Y, right wing is +X.
 *  - Intrinsic rotation order Y (yaw = -heading) -> X (pitch = +pitch) -> Z (roll = -roll).
 *  - Guarantees local -Z maps strictly to the unit velocity vector.
 */
export function quatFromAttitude(headingRad: number, pitchRad: number, rollRad: number): Quat {
  const hy = -headingRad * 0.5
  const hx = pitchRad * 0.5
  const hz = -rollRad * 0.5

  const cy = Math.cos(hy)
  const sy = Math.sin(hy)
  const cx = Math.cos(hx)
  const sx = Math.sin(hx)
  const cz = Math.cos(hz)
  const sz = Math.sin(hz)

  // Intrinsic Y * X * Z
  return {
    x: cy * sx * cz + sy * cx * sz,
    y: sy * cx * cz - cy * sx * sz,
    z: cy * cx * sz - sy * sx * cz,
    w: cy * cx * cz + sy * sx * sz
  }
}

/** Interpolate between two fixed-step snapshots using sub-step factor alpha in [0, 1). */
export function interpolateAircraftState(
  prev: AircraftStateSnapshot,
  curr: AircraftStateSnapshot,
  alpha: number
): AircraftStateSnapshot {
  const a = clamp(alpha, 0, 1)
  return {
    id: curr.id,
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
    airspeed: prev.airspeed + (curr.airspeed - prev.airspeed) * a,
    groundSpeed: prev.groundSpeed + (curr.groundSpeed - prev.groundSpeed) * a,
    headingRad: lerpAnglePositive(prev.headingRad, curr.headingRad, a),
    pitchRad: prev.pitchRad + (curr.pitchRad - prev.pitchRad) * a,
    rollRad: prev.rollRad + (curr.rollRad - prev.rollRad) * a,
    yawRateRadPerSec:
      (prev.yawRateRadPerSec ?? 0) + ((curr.yawRateRadPerSec ?? 0) - (prev.yawRateRadPerSec ?? 0)) * a,
    loadFactorG:
      (prev.loadFactorG ?? 1) + ((curr.loadFactorG ?? 1) - (prev.loadFactorG ?? 1)) * a,
    turnRadiusMeters:
      Number.isFinite(curr.turnRadiusMeters) && Number.isFinite(prev.turnRadiusMeters)
        ? (prev.turnRadiusMeters ?? 0) + ((curr.turnRadiusMeters ?? 0) - (prev.turnRadiusMeters ?? 0)) * a
        : (curr.turnRadiusMeters ?? prev.turnRadiusMeters ?? Infinity),
    orientation: slerpQuat(prev.orientation, curr.orientation, a),
    maneuverLabel: curr.maneuverLabel
  }
}

function slerpQuat(a: Quat, b: Quat, t: number): Quat {
  let bx = b.x
  let by = b.y
  let bz = b.z
  let bw = b.w

  let cosHalfTheta = a.x * bx + a.y * by + a.z * bz + a.w * bw
  if (cosHalfTheta < 0) {
    cosHalfTheta = -cosHalfTheta
    bx = -bx
    by = -by
    bz = -bz
    bw = -bw
  }

  if (cosHalfTheta >= 0.9995) {
    const x = a.x + (bx - a.x) * t
    const y = a.y + (by - a.y) * t
    const z = a.z + (bz - a.z) * t
    const w = a.w + (bw - a.w) * t
    const invLen = 1 / Math.hypot(x, y, z, w)
    return { x: x * invLen, y: y * invLen, z: z * invLen, w: w * invLen }
  }

  const halfTheta = Math.acos(cosHalfTheta)
  const sinHalfTheta = Math.sqrt(1 - cosHalfTheta * cosHalfTheta)
  const ratioA = Math.sin((1 - t) * halfTheta) / sinHalfTheta
  const ratioB = Math.sin(t * halfTheta) / sinHalfTheta

  return {
    x: a.x * ratioA + bx * ratioB,
    y: a.y * ratioA + by * ratioB,
    z: a.z * ratioA + bz * ratioB,
    w: a.w * ratioA + bw * ratioB
  }
}

function normalizeAnglePositive(rad: number): number {
  return ((rad % TWO_PI) + TWO_PI) % TWO_PI
}

function lerpAnglePositive(a: number, b: number, t: number): number {
  let diff = ((b - a + Math.PI) % TWO_PI) - Math.PI
  if (diff < -Math.PI) diff += TWO_PI
  return normalizeAnglePositive(a + diff * t)
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v))
}

export function getAircraftDefinition(id: AircraftId): AircraftDefinition {
  const def = AIRCRAFT_DEFINITIONS.find((d) => d.id === id)
  if (!def) throw new Error(`Unknown aircraft id: ${id}`)
  return def
}

