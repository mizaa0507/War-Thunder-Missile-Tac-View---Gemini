import { Quaternion, Vector3 } from 'three'
import { quatFromAttitude } from './FlightPath'
import type { AircraftId, AircraftStateSnapshot, Vec3 } from './types'

export const DOGFIGHT_GRAVITY = 9.80665
const G = DOGFIGHT_GRAVITY
const RAD = Math.PI / 180
const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x))
const signed = (x: number): number => Math.atan2(Math.sin(x), Math.cos(x))

/** Generic simulation envelope, not performance data for a named aircraft. */
export function availableDogfightG(speed: number): number {
  return Math.min(9, 9 * (speed / 185) ** 2)
}

export interface DogfightControl {
  targetBankRad: number
  normalLoadG: number
  throttle: number
  /** Body-axis roll command for future controllers; bypasses bank hold, not limits. */
  rollRateRadPerSec?: number
}

/** No wind, coordinated point mass: body nose follows velocity; dorsal axis is lift.
 * Parallel transport preserves the maneuver plane through vertical flight, with no Euler integration.
 * Lift does no work. Gravity exchanges KE/PE; generic propulsion and drag change total energy.
 */
export class DogfightDynamics {
  private position = new Vector3()
  private velocity = new Vector3()
  private attitude = new Quaternion()
  private rollRate = 0
  private load = 1
  private time = 0
  private yawRate = 0
  private pathRate = 0

  constructor(private readonly id: AircraftId, position: Vec3, speed: number,
    heading = 0, pitch = 0, bank = 0) {
    this.position.copy(position)
    const q = quatFromAttitude(heading, pitch, bank)
    this.attitude.set(q.x, q.y, q.z, q.w)
    this.velocity.set(0, 0, -Math.max(0, speed)).applyQuaternion(this.attitude)
    this.load = Math.min(1, availableDogfightG(speed))
  }

  clone(): DogfightDynamics {
    const copy = new DogfightDynamics(this.id, this.position, 0)
    copy.velocity.copy(this.velocity)
    copy.attitude.copy(this.attitude)
    copy.rollRate = this.rollRate
    copy.load = this.load
    copy.time = this.time
    copy.yawRate = this.yawRate
    copy.pathRate = this.pathRate
    return copy
  }

  step(dt: number, command: DogfightControl, label = 'Dogfight'): AircraftStateSnapshot {
    if (!(dt > 0) || !Number.isFinite(dt)) throw new Error('Invalid dogfight timestep')
    // Previews also use the same <=120 Hz integration, never a coarse physics step.
    const steps = Math.max(1, Math.ceil(dt * 120 - 1e-9))
    for (let i = 0; i < steps; i++) this.integrate(dt / steps, command)
    return this.snapshot(label)
  }

  private integrate(dt: number, command: DogfightControl): void {
    const before = this.velocity.clone()
    const speed = before.length()
    const forward = new Vector3(0, 0, -1).applyQuaternion(this.attitude)
    const bank = this.bankAngle()
    const wantedRate = clamp(command.rollRateRadPerSec ?? signed(command.targetBankRad - bank) * 4.5,
      -120 * RAD, 120 * RAD)
    // Finite roll acceleration prevents instantaneous roll-rate reversal.
    const nextRate = this.rollRate + clamp(wantedRate - this.rollRate, -360 * RAD * dt, 360 * RAD * dt)
    this.attitude.premultiply(new Quaternion().setFromAxisAngle(forward, (this.rollRate + nextRate) * 0.5 * dt))
    this.rollRate = nextRate
    this.load += clamp(clamp(command.normalLoadG, 0, 8) - this.load, -12 * dt, 12 * dt)
    this.load = clamp(this.load, 0, availableDogfightG(speed))
    const up = new Vector3(0, 1, 0).applyQuaternion(this.attitude)
    // All coefficients are transparent generic accelerations (m/s²), not engine tables.
    // Parasitic drag ~v²; induced drag ~n²/v² with a low-speed denominator regularization.
    const axial = (v: number): number => 8 * clamp(command.throttle, 0, 1)
      - 2 * (v / 200) ** 2 - 0.12 * this.load ** 2 * (200 / Math.max(v, 40)) ** 2
    const accel = (v: Vector3): Vector3 => {
      const direction = v.lengthSq() > 1e-12 ? v.clone().normalize() : forward.clone()
      const lift = up.clone().addScaledVector(direction, -up.dot(direction)).normalize()
      return lift.multiplyScalar(this.load * G).add(new Vector3(0, -G, 0))
        .addScaledVector(direction, axial(v.length()))
    }
    // Explicit midpoint force evaluation; trapezoidal position integration.
    const mid = before.clone().addScaledVector(accel(before), dt * 0.5)
    this.velocity.addScaledVector(accel(mid), dt)
    const newSpeed = this.velocity.length()
    const nextForward = newSpeed > 1e-9 ? this.velocity.clone().normalize() : forward
    this.attitude.premultiply(new Quaternion().setFromUnitVectors(forward, nextForward)).normalize()
    this.position.addScaledVector(before.clone().add(this.velocity), dt * 0.5)
    this.load = Math.min(this.load, availableDogfightG(newSpeed))
    this.pathRate = Math.atan2(forward.clone().cross(nextForward).length(), forward.dot(nextForward)) / dt
    const oldHeading = Math.atan2(before.x, -before.z)
    const newHeading = Math.atan2(this.velocity.x, -this.velocity.z)
    this.yawRate = Math.hypot(this.velocity.x, this.velocity.z) > 1e-6
      ? signed(newHeading - oldHeading) / dt : 0
    this.time += dt
  }

  private bankAngle(): number {
    const f = new Vector3(0, 0, -1).applyQuaternion(this.attitude)
    const up = new Vector3(0, 1, 0).applyQuaternion(this.attitude)
    // Bank is undefined exactly vertical; use body roll there, physics remains quaternion based.
    const right = new Vector3(-f.z, 0, f.x)
    if (right.lengthSq() < 1e-12) return 0
    right.normalize()
    const levelUp = right.clone().cross(f)
    return Math.atan2(up.dot(right), up.dot(levelUp))
  }

  snapshot(label = 'Dogfight'): AircraftStateSnapshot {
    const speed = this.velocity.length()
    const groundSpeed = Math.hypot(this.velocity.x, this.velocity.z)
    return {
      id: this.id, simTime: this.time, position: { ...this.position }, velocity: { ...this.velocity },
      orientation: { x: this.attitude.x, y: this.attitude.y, z: this.attitude.z, w: this.attitude.w }, airspeed: speed, groundSpeed,
      headingRad: (Math.atan2(this.velocity.x, -this.velocity.z) + 2 * Math.PI) % (2 * Math.PI),
      pitchRad: Math.atan2(this.velocity.y, groundSpeed), rollRad: this.bankAngle(),
      loadFactorG: this.load, yawRateRadPerSec: this.yawRate,
      turnRadiusMeters: Math.abs(this.yawRate) > 1e-9 ? groundSpeed / Math.abs(this.yawRate) : Infinity,
      flightPathRateRadPerSec: this.pathRate,
      flightPathRadiusMeters: this.pathRate > 1e-9 ? speed / this.pathRate : Infinity,
      specificEnergyJPerKg: speed * speed / 2 + G * this.position.y,
      bodyRollRateRadPerSec: this.rollRate, maneuverLabel: label
    }
  }
}
