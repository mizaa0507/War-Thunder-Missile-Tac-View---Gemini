import { Vector3, Quaternion } from 'three'
import type { AircraftStateSnapshot as State } from './types'
import type { DogfightGeometry, DogfightIntent, DogfightTactic } from './DogfightPilot'
import { availableDogfightG, DOGFIGHT_GRAVITY as G } from './DogfightDynamics'

/** Tactical phases. Each one only selects a desired flight-path direction and a load
 * ceiling; the shared lift solver below turns that into body roll rate and normal load.
 * Transitions depend on measured energy, lift authority and opponent geometry, never time.
 */
type VerticalPhase = 'engage' | 'zoom' | 'over-top' | 'dive' | 'pull-out'
const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x))
const v3 = (p: { x: number; y: number; z: number }): Vector3 => new Vector3(p.x, p.y, p.z)
const UP = new Vector3(0, 1, 0)
const DEG = Math.PI / 180

/** Lowest speed at which the shared generic lift envelope provides `g` load (bisection
 * of availableDogfightG, so the pilot does not duplicate the envelope formula). */
function speedForAvailableG(g: number): number {
  let lo = 1, hi = 600
  for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (availableDogfightG(mid) >= g) hi = mid; else lo = mid }
  return hi
}
/** Speed where the 8 G command ceiling first becomes available (generic corner, ~174 m/s). */
const CORNER = speedForAvailableG(8)
/** Lift-authority margin: speed where only 2 G remains available (~87 m/s). Used to plan the
 * pitch-over so that the aircraft keeps control authority; it is not a stall model. */
const LIFT_MARGIN = speedForAvailableG(2)
/** Speed at which the aircraft is considered to have regained fighting energy. */
const REENGAGE = CORNER + 15

const LABELS: Record<VerticalPhase, string> = {
  engage: 'Vertical Engage', zoom: 'Zoom Climb', 'over-top': 'Over the Top',
  dive: 'Energy Dive', 'pull-out': 'Pull-Out'
}

/** Vertical-plane tactical director for Vertical Rate Fight. It never sets position,
 * velocity, orientation or speed: every output is a load/roll/throttle request to the
 * unchanged DogfightDynamics integrator. Gravity performs all kinetic/potential exchange.
 */
export class VerticalDogfightDirector {
  private phase: VerticalPhase = 'engage'
  /** Measured, filtered rate of airspeed change (m/s²) from actual snapshots. */
  private speedRate = 0
  private lastSample: { time: number; speed: number } | null = null

  clone(): VerticalDogfightDirector {
    const copy = new VerticalDogfightDirector()
    copy.phase = this.phase; copy.speedRate = this.speedRate
    copy.lastSample = this.lastSample ? { ...this.lastSample } : null
    return copy
  }

  command(self: State, target: State, g: DogfightGeometry, tactic: DogfightTactic, base: DogfightIntent): DogfightIntent {
    this.observe(self)
    const p = v3(self.position), vel = v3(self.velocity), speed = Math.max(1, self.airspeed)
    const forward = vel.clone().divideScalar(speed)
    const q = new Quaternion(self.orientation.x, self.orientation.y, self.orientation.z, self.orientation.w)
    const dorsal = new Vector3(0, 1, 0).applyQuaternion(q)
    const los = v3(target.position).sub(p)
    const range = Math.max(1, los.length())
    const dy = los.y, pitch = self.pitchRad
    const targetVy = target.velocity.y

    // Lead/lag aim point from the opponent's actual velocity (shared tactical intent).
    const closing = Math.max(120, self.airspeed + target.airspeed)
    const lead = tactic === 'lag' || tactic === 'reposition' ? -clamp(range / closing, .4, 1.5)
      : tactic === 'pure' ? 0 : clamp(range / closing, 0, 3)
    const aim = v3(target.position).addScaledVector(v3(target.velocity), lead).sub(p)
    const aimDir = aim.lengthSq() > 1e-6 ? aim.clone().normalize() : forward.clone()
    const noseToAim = Math.acos(clamp(forward.dot(aimDir), -1, 1))
    // Horizontal reference toward the opponent; well defined even when own flight is vertical.
    const towardTarget = horizontal(aim, horizontal(vel, horizontal(dorsal, new Vector3(0, 0, -1))))

    // Ground pull-out reserve: radius at available load, response latency and margin.
    // It changes commands only; there is no altitude clamp anywhere.
    const reserve = pullOutReserve(speed, Math.max(0, -pitch))
    const groundRisk = self.position.y < reserve
    const maxDescent = maxSafeDescent(self.position.y, speed)

    // Over-the-top direction: the opponent when he is below and reachable; otherwise a
    // nose-low attitude on the side the nose already points (least rotation at low lift).
    const ownAzimuth = horizontal(vel, towardTarget)
    const overTopDirection = dy < 0 && noseToAim < 100 * DEG ? aimDir.clone()
      : ownAzimuth.clone().multiplyScalar(Math.cos(20 * DEG)).addScaledVector(UP, -Math.sin(20 * DEG))

    // Pitch-over planning: predicted speed after rotating the flight path onto that
    // direction at the lift available near the margin speed, using measured deceleration.
    const decel = Math.max(this.lastSample && this.speedRate !== 0 ? -this.speedRate : G * Math.sin(Math.max(0, pitch)), .5)
    const rotation = Math.acos(clamp(forward.dot(overTopDirection.clone().normalize()), -1, 1))
    const pitchRate = availableDogfightG(LIFT_MARGIN) * G / LIFT_MARGIN
    const rollTime = Math.abs(rollAngle(forward, dorsal, overTopDirection)) / (120 * DEG) + .3
    const speedAfterPitchOver = speed - decel * (rotation / pitchRate + rollTime)
    const climbUnsustainable = pitch > 45 * DEG && speedAfterPitchOver < LIFT_MARGIN

    // ---- Phase transitions (geometry, energy and lift authority only).
    const energyForVertical = speed > CORNER && !groundRisk
    const targetAboveClimbing = dy > 200 || (dy > 120 && targetVy > 15)
    const verticalReversal = g.nose > 100 * DEG && range < 3000 && g.specificEnergyDifference > -3000
    const energyAdvantage = dy > -150 && g.specificEnergyDifference > 8000 && g.nose > 45 * DEG
    const overshootRisk = tactic === 'lag'
    if (groundRisk && this.phase !== 'pull-out' && (pitch < 5 * DEG || this.phase === 'dive')) this.phase = 'pull-out'
    switch (this.phase) {
      case 'engage':
        if (climbUnsustainable) this.phase = 'over-top'
        else if (energyForVertical && pitch > -30 * DEG && (overshootRisk || targetAboveClimbing || verticalReversal || energyAdvantage)) this.phase = 'zoom'
        else if (speed < LIFT_MARGIN + 25 && !groundRisk) this.phase = pitch > 20 * DEG ? 'over-top' : 'dive'
        break
      case 'zoom': {
        const aboveAndSeparating = speed < 120 && pitch > 30 * DEG && dy < -250 && targetVy < self.velocity.y - 10
        const pointingAtTarget = dy > 0 && noseToAim < 30 * DEG
        if (climbUnsustainable || aboveAndSeparating || range > 4000) this.phase = 'over-top'
        else if (pointingAtTarget) this.phase = 'engage'
        break
      }
      case 'over-top':
        if (pitch < -5 * DEG) this.phase = speed < REENGAGE ? 'dive' : 'engage'
        else if (pitch < 20 * DEG && speed >= REENGAGE) this.phase = 'engage'
        break
      case 'dive':
        if (speed >= REENGAGE) this.phase = 'engage'
        break
      case 'pull-out':
        if (self.velocity.y >= 0 && self.position.y > reserve + 200) this.phase = 'engage'
        break
    }

    // ---- Desired flight-path direction and load ceiling for the phase.
    let desired: Vector3, loadCap = 8
    switch (this.phase) {
      case 'zoom': {
        // Committed steep climb toward the opponent's azimuth. Near vertical this rolls
        // the lift vector onto the opponent, as the over-the-top pull will require.
        const elevation = clamp(Math.atan2(aim.y, Math.hypot(aim.x, aim.z)), 85 * DEG, 88 * DEG)
        desired = towardTarget.clone().multiplyScalar(Math.cos(elevation)).addScaledVector(UP, Math.sin(elevation))
        loadCap = 7
        break
      }
      case 'over-top': {
        // At low speed the shared envelope limits lift, so gravity does most of the rotation.
        desired = overTopDirection.clone()
        break
      }
      case 'dive': {
        // Nose-low, low-load energy recovery; steeper only with ample altitude.
        const angle = -(25 + 30 * clamp((self.position.y - 1500) / 2500, 0, 1)) * DEG
        const diveAtTarget = dy < -100 && noseToAim < 60 * DEG && Math.atan2(aim.y, Math.hypot(aim.x, aim.z)) > -70 * DEG
        desired = diveAtTarget ? aimDir.clone()
          : towardTarget.clone().multiplyScalar(Math.cos(angle)).addScaledVector(UP, Math.sin(angle))
        loadCap = 3
        break
      }
      case 'pull-out': {
        const heading = horizontal(vel, towardTarget)
        desired = heading.multiplyScalar(Math.cos(15 * DEG)).addScaledVector(UP, Math.sin(15 * DEG))
        break
      }
      default: {
        // 3D pursuit using the vertical: with excess speed, large angular demands are
        // flown in a lift plane tilted upward (high yo-yo); when slow they tilt downward
        // (low yo-yo, gravity-assisted turn). Low altitude removes the nose-low option.
        let bias = clamp((speed - CORNER) / 60, -.5, .8) * clamp(noseToAim / (Math.PI / 2), 0, 1)
        if (self.position.y < reserve + 900) bias = Math.max(0, bias)
        desired = aimDir.clone().addScaledVector(UP, bias)
      }
    }
    desired.normalize()
    // Altitude-aware path floor: never request a descent steeper than the height allows
    // to be recovered with the available load (a command limit, not a position limit).
    if (this.phase !== 'pull-out' && desired.y < -Math.sin(maxDescent)) {
      desired = horizontal(desired, ownAzimuth).multiplyScalar(Math.cos(maxDescent)).addScaledVector(UP, -Math.sin(maxDescent))
    }

    // ---- Shared lift solver: desired normal acceleration plus gravity compensation.
    let turnAxis = desired.clone().addScaledVector(forward, -desired.dot(forward))
    const angle = Math.acos(clamp(forward.dot(desired), -1, 1))
    if (turnAxis.lengthSq() < 1e-10) turnAxis = dorsal.clone().addScaledVector(forward, -dorsal.dot(forward))
    turnAxis.normalize()
    const lift = turnAxis.multiplyScalar(speed * 1.2 * angle)
    lift.add(UP.clone().multiplyScalar(G).addScaledVector(forward, -G * forward.y))
    const liftG = lift.length() / G
    const roll = rollAngle(forward, dorsal, lift)
    // Lift actually produced is the requested lift projected onto the achieved dorsal axis.
    const normalLoadG = clamp(liftG, 0, loadCap) * clamp(Math.cos(roll), 0, 1)
    const rollRateRadPerSec = clamp(3 * roll, -120 * DEG, 120 * DEG) * clamp(liftG / .5, 0, 1)
    return { ...base, normalLoadG, rollRateRadPerSec, throttle: 1, label: `${base.label} · ${LABELS[this.phase]}` }
  }

  /** Measured airspeed rate; previews clone it and restart constructs a fresh director. */
  private observe(self: State): void {
    const last = this.lastSample
    if (last && self.simTime > last.time) {
      const dt = self.simTime - last.time
      const rate = (self.airspeed - last.speed) / dt
      this.speedRate += (rate - this.speedRate) * (1 - Math.exp(-dt / .5))
    }
    if (!last || self.simTime !== last.time) this.lastSample = { time: self.simTime, speed: self.airspeed }
  }
}

/** Height needed to recover level flight from a descent angle at the available load:
 * 1.5× the circular pull-out arc, 1.5 s of roll/load response at current speed and 500 m. */
function pullOutReserve(speed: number, descent: number): number {
  const radius = speed * speed / (G * Math.max(.5, Math.min(8, availableDogfightG(speed)) - 1))
  return 500 + 1.5 * radius * (1 - Math.cos(descent)) + 1.5 * speed * Math.sin(descent)
}

/** Steepest descent (5° resolution) whose pull-out reserve fits within the current height. */
function maxSafeDescent(height: number, speed: number): number {
  let best = 0
  for (let d = 5; d <= 90; d += 5) if (pullOutReserve(speed, d * DEG) <= height) best = d * DEG
  return best
}

/** Unit horizontal component of `v`, or `fallback` when `v` is (nearly) vertical. */
function horizontal(v: Vector3, fallback: Vector3): Vector3 {
  const h = new Vector3(v.x, 0, v.z)
  return h.lengthSq() > 1e-6 * Math.max(1, v.lengthSq()) ? h.normalize() : fallback.clone()
}

/** Signed body-roll angle about `forward` that places the dorsal axis on `direction`. */
function rollAngle(forward: Vector3, dorsal: Vector3, direction: Vector3): number {
  const d = direction.clone().addScaledVector(forward, -direction.dot(forward))
  if (d.lengthSq() < 1e-12) return 0
  d.normalize()
  return Math.atan2(forward.dot(dorsal.clone().cross(d)), dorsal.dot(d))
}
