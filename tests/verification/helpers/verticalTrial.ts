import assert from 'node:assert/strict'
import { Quaternion, Vector3 } from 'three'
import { AircraftSystem } from '../../../src/renderer/src/aircraft/AircraftSystem'
import { ScenarioController } from '../../../src/renderer/src/scenario/ScenarioController'
import { SimulationClock } from '../../../src/renderer/src/core/SimulationClock'
import type { AircraftStateSnapshot as S } from '../../../src/renderer/src/aircraft/types'

/** 120 Hz vertical-fight measurement harness. It only observes physical snapshots;
 * it never changes aircraft state. Used for before/after comparison and the
 * Phase 4B.4.2.2C.2 regression suite.
 */
const dt = 1 / 120, deg = 180 / Math.PI

/** Inclination of the instantaneous maneuver plane (velocity × lift):
 * 1 = vertical plane (loop-like), 0 = horizontal plane (flat turn). Well defined in vertical flight. */
export function maneuverPlaneVerticality(s: S): number {
  const q = new Quaternion(s.orientation.x, s.orientation.y, s.orientation.z, s.orientation.w)
  const dorsal = new Vector3(0, 1, 0).applyQuaternion(q)
  const v = new Vector3(s.velocity.x, s.velocity.y, s.velocity.z)
  const n = v.clone().cross(dorsal)
  if (n.lengthSq() < 1e-12) return 1
  n.normalize()
  return Math.sqrt(Math.max(0, 1 - n.y * n.y))
}

interface Episode { start: number; entrySpeed: number; entryAltitude: number; maxPitch: number;
  apexSpeed: number; apexAltitude: number; end: number; recovered: boolean; recoveredSpeed: number }

class AircraftMetrics {
  maxPitch = -90; minPitch = 90; minSpeed = Infinity; maxSpeed = 0; minAltitude = Infinity; maxAltitude = -Infinity
  maxG = 0; minEnergy = Infinity; maxEnergy = -Infinity
  timeAbove45 = 0; timeAbove60 = 0; timeAbove75 = 0; timeBelowMinus45 = 0; timeBelow120 = 0
  weightedVertical = 0; weightedLoad = 0; invertedTime = 0
  episodes: Episode[] = []
  private open: Episode | null = null
  private watch: Episode | null = null
  observe(s: S, t: number): void {
    const p = s.pitchRad * deg, g = s.loadFactorG ?? 1, e = s.specificEnergyJPerKg ?? 0
    this.maxPitch = Math.max(this.maxPitch, p); this.minPitch = Math.min(this.minPitch, p)
    this.minSpeed = Math.min(this.minSpeed, s.airspeed); this.maxSpeed = Math.max(this.maxSpeed, s.airspeed)
    this.minAltitude = Math.min(this.minAltitude, s.position.y); this.maxAltitude = Math.max(this.maxAltitude, s.position.y)
    this.maxG = Math.max(this.maxG, g); this.minEnergy = Math.min(this.minEnergy, e); this.maxEnergy = Math.max(this.maxEnergy, e)
    if (p > 45) this.timeAbove45 += dt
    if (p > 60) this.timeAbove60 += dt
    if (p > 75) this.timeAbove75 += dt
    if (p < -45) this.timeBelowMinus45 += dt
    if (s.airspeed < 120) this.timeBelow120 += dt
    const q = s.orientation, dorsalY = 1 - 2 * (q.x * q.x + q.z * q.z)
    if (dorsalY < 0) this.invertedTime += dt
    this.weightedVertical += g * maneuverPlaneVerticality(s); this.weightedLoad += g
    // Steep-climb episode: pitch above 60°; apex and later energy recovery are measured, not commanded.
    if (!this.open && p > 60) this.open = { start: t, entrySpeed: s.airspeed, entryAltitude: s.position.y, maxPitch: p,
      apexSpeed: s.airspeed, apexAltitude: s.position.y, end: t, recovered: false, recoveredSpeed: s.airspeed }
    const ep = this.open
    if (ep) {
      ep.maxPitch = Math.max(ep.maxPitch, p)
      if (s.airspeed < ep.apexSpeed) ep.apexSpeed = s.airspeed
      ep.apexAltitude = Math.max(ep.apexAltitude, s.position.y)
      if (p < 0) { ep.end = t; this.episodes.push(ep); this.watch = ep; this.open = null }
    }
    const w = this.watch
    if (w && !this.open) {
      w.recoveredSpeed = Math.max(w.recoveredSpeed, s.airspeed)
      if (s.airspeed > w.apexSpeed + 40) w.recovered = true
    }
  }
  finish(): object {
    if (this.open) this.episodes.push({ ...this.open, end: Infinity })
    return { maxPitch: this.maxPitch, minPitch: this.minPitch, minSpeed: this.minSpeed, maxSpeed: this.maxSpeed,
      minAltitude: this.minAltitude, maxAltitude: this.maxAltitude, maxG: this.maxG, minEnergy: this.minEnergy, maxEnergy: this.maxEnergy,
      timeAbove45: this.timeAbove45, timeAbove60: this.timeAbove60, timeAbove75: this.timeAbove75,
      timeBelowMinus45: this.timeBelowMinus45, timeBelow120: this.timeBelow120, invertedTime: this.invertedTime,
      verticalPlaneLoadFraction: this.weightedVertical / Math.max(1e-9, this.weightedLoad),
      steepClimbs: this.episodes.length, recoveredClimbs: this.episodes.filter(e => e.recovered).length,
      episodes: this.episodes }
  }
}

export function verticalTrial(aspect: 'front' | 'rear' | 'side', a: number, b: number, altitude = 2000, seconds = 120) {
  const clock = new SimulationClock({ tickRateHz: 120, maxSubSteps: 32, maxFrameTime: .25 })
  const ac = new AircraftSystem(); clock.addSystem(ac)
  const sc = new ScenarioController(clock, ac, { mode: 'dogfight', aspect, dogfightScenario: 'vertical-rate',
    launcherSpeed: a, targetSpeed: b, targetAltitude: altitude, distanceMeters: 800 })
  const metrics = [new AircraftMetrics(), new AircraftMetrics()]
  const rows: any[] = []
  const ticks = Math.round(seconds * 120)
  let minSep = Infinity, maxSep = 0, maxStep = 0, maxRoll = 0
  for (let tick = 0; tick <= ticks; tick++) {
    const states = [ac.getState('fighter-a'), ac.getState('fighter-b')]
    const t = tick * dt
    const sep = Math.hypot(states[1].position.x - states[0].position.x, states[1].position.y - states[0].position.y, states[1].position.z - states[0].position.z)
    minSep = Math.min(minSep, sep); maxSep = Math.max(maxSep, sep)
    states.forEach((s, i) => metrics[i].observe(s, t))
    if (tick % 120 === 0) rows.push({ time: t, separation: sep, ...Object.fromEntries(states.map((s, i) => [i ? 'b' : 'a', {
      position: s.position, speed: s.airspeed, g: s.loadFactorG, pitch: s.pitchRad * deg, bank: s.rollRad * deg,
      heading: s.headingRad * deg, energy: s.specificEnergyJPerKg, verticalVelocity: s.velocity.y,
      planeVerticality: maneuverPlaneVerticality(s), state: s.maneuverLabel }])) })
    if (tick === ticks) break
    clock.advance(dt); sc.update()
    for (let i = 0; i < 2; i++) {
      const n = ac.getState(i ? 'fighter-b' : 'fighter-a'), old = states[i]
      assert(Object.values(n.position).every(Number.isFinite) && Number.isFinite(n.airspeed), 'finite state')
      assert(n.loadFactorG! <= Math.min(8, 9 * (n.airspeed / 185) ** 2) + 1e-8, 'available G cap')
      const roll = Math.abs(n.bodyRollRateRadPerSec!) * deg; maxRoll = Math.max(maxRoll, roll)
      assert(roll <= 120 + 1e-7, 'roll rate limit')
      assert(Math.abs(n.bodyRollRateRadPerSec! - old.bodyRollRateRadPerSec!) * deg <= 360 * dt + 1e-7, 'roll acceleration limit')
      const step = Math.hypot(n.position.x - old.position.x, n.position.y - old.position.y, n.position.z - old.position.z)
      maxStep = Math.max(maxStep, step)
      assert(step <= Math.max(n.airspeed, old.airspeed) * dt + 1e-7, 'no teleport')
      const q = n.orientation
      const nose = { x: -2 * (q.x * q.z + q.w * q.y), y: -2 * (q.y * q.z - q.w * q.x), z: -(1 - 2 * (q.x * q.x + q.y * q.y)) }
      assert((nose.x * n.velocity.x + nose.y * n.velocity.y + nose.z * n.velocity.z) / Math.max(1, n.airspeed) > 1 - 1e-9, 'orientation follows velocity')
    }
  }
  return { aspect, speedA: a, speedB: b, altitude, metrics: metrics.map(m => m.finish()), minSep, maxSep, maxStep, maxRoll, rows }
}

