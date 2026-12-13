import type { ImplementedDogfightScenario } from './DogfightScenarios'
import { DogfightPilot } from './DogfightPilot'
import { DogfightDynamics } from './DogfightDynamics'
import { Emitter } from '../core/Emitter'
import type { FixedStepSystem } from '../core/SimulationClock'
import {
  AIRCRAFT_DEFINITIONS,
  AircraftFlightPropagator,
  interpolateAircraftState,
  quatFromAttitude
} from './FlightPath'
import {
  type AircraftDefinition,
  type AircraftId,
  type AircraftStateSnapshot,
  type CountermeasureControllerPort,
  type CountermeasureLoadoutConfig,
  DEFAULT_COUNTERMEASURE_CONFIG,
  type ManeuverPreset,
  type Vec3
} from './types'

export type EngagementUnitRole = 'launcher' | 'target' | 'dogfight-a' | 'dogfight-b'

export interface EngagementSpawnSpec {
  readonly id: AircraftId
  readonly active: boolean
  readonly role: EngagementUnitRole
  readonly maneuverPreset: ManeuverPreset
  readonly initialPosition: Readonly<Vec3>
  readonly headingRad: number
  readonly speed: number
  readonly pitchRad?: number
  readonly rollRad?: number
  /** Deterministic preferred initial turn direction (+1 = right, -1 = left). */
  readonly turnBiasSign?: 1 | -1
  /** Scenario time (seconds) at which the defensive break triggers automatically. */
  readonly defensiveBreakTriggerSec?: number
  /** Flag indicating dynamic Dogfight mode behavior. */
  readonly isDogfight?: boolean
  readonly dogfightScenario?: ImplementedDogfightScenario
  readonly maneuverLabel: string
}

export interface AircraftSystemEvents extends Record<string, unknown> {
  select: AircraftId
  reset: void
  scenarioChanged: void
}

interface AircraftSlot {
  readonly def: AircraftDefinition
  readonly propagator: AircraftFlightPropagator
  readonly freeOrbitPreview: readonly Vec3[]
  orbitPreview: readonly Vec3[]
  active: boolean
  customSpawn: EngagementSpawnSpec | null
  engagementPropagator: EngagementFlightPropagator | null
  countermeasureConfig: CountermeasureLoadoutConfig
  prev: AircraftStateSnapshot
  curr: AircraftStateSnapshot
  interpolated: AircraftStateSnapshot
}

const TWO_PI = Math.PI * 2
const DEG_TO_RAD = Math.PI / 180
const GRAVITY = 9.80665

// ------------------------------------------------------------------ Coherent Fighter Flight Dynamics
// Generic simulation normal-load ceiling; not a verified aircraft/pilot rating:
const MAX_STRUCTURAL_G = 9.0
// Corner airspeed in m/s (approx 360 knots / Mach 0.55-0.60):
const CORNER_SPEED_MPS = 185
// Maximum roll rate in rad/s (approx 120°/s):
const MAX_ROLL_RATE_RAD_PER_SEC = 120 * DEG_TO_RAD
// Baseline preset bank limit for straight / gentle / evasive presets:
const PRESET_MAX_BANK_RAD = 74 * DEG_TO_RAD
const MAX_BANK_RAD = PRESET_MAX_BANK_RAD

/**
 * Compute the maximum available normal load factor Nz (in Gs) as a function of airspeed.
 * Aerodynamically lift-limited below corner speed; structurally G-limited above.
 */
function getAvailableLoadFactorG(airspeedMps: number): number {
  if (airspeedMps <= 1e-3) return 1.0
  const ratio = airspeedMps / CORNER_SPEED_MPS
  const liftLimitedG = MAX_STRUCTURAL_G * ratio * ratio
  return clamp(Math.min(MAX_STRUCTURAL_G, liftLimitedG), 1.05, MAX_STRUCTURAL_G)
}

/**
 * Compute the maximum allowable coordinated bank angle (in radians) for a given airspeed and G cap.
 * In a coordinated level turn, Nz = 1 / cos(phi) => phi_max = arccos(1 / Nz_avail).
 */
function getMaxCoordinatedBankRad(airspeedMps: number, gCap: number = MAX_STRUCTURAL_G): number {
  const availG = Math.min(gCap, getAvailableLoadFactorG(airspeedMps))
  return Math.acos(1 / availG)
}

/**
 * Deterministic fixed-timestep simulation system for all aircraft.
 * Completely independent of Three.js rendering objects.
 *
 * Also implements `CountermeasureControllerPort` so future manual and automatic
 * flare/chaff systems can configure release modes independently of maneuver presets.
 */
export class AircraftSystem implements FixedStepSystem, CountermeasureControllerPort {
  readonly events = new Emitter<AircraftSystemEvents>()
  private readonly slots = new Map<AircraftId, AircraftSlot>()
  private readonly order: readonly AircraftId[]
  private _selectedId: AircraftId = 'fighter-a'

  constructor(definitions: readonly AircraftDefinition[] = AIRCRAFT_DEFINITIONS) {
    this.order = definitions.map((d) => d.id)
    for (const def of definitions) {
      const propagator = new AircraftFlightPropagator(def)
      const initial = propagator.reset()
      const freeOrbitPreview = propagator.sampleOrbitPreview(240)
      propagator.reset()
      this.slots.set(def.id, {
        def,
        propagator,
        freeOrbitPreview,
        orbitPreview: freeOrbitPreview,
        active: true,
        customSpawn: null,
        engagementPropagator: null,
        countermeasureConfig: { ...DEFAULT_COUNTERMEASURE_CONFIG },
        prev: initial,
        curr: initial,
        interpolated: initial
      })
    }
  }

  // ---------------------------------------------------------------- Scenario Mode Hooks

  /** Restore Phase 2 Free Flight scripted paths for all aircraft. */
  useFreeFlightMode(): void {
    for (const slot of this.slots.values()) {
      slot.active = true
      slot.customSpawn = null
      slot.engagementPropagator = null
      slot.orbitPreview = slot.freeOrbitPreview
      const initial = slot.propagator.reset()
      slot.prev = initial
      slot.curr = initial
      slot.interpolated = initial
    }
    this.events.emit('scenarioChanged', undefined)
    this.events.emit('reset', undefined)
  }

  /** Configure deterministic engagement spawn states and movement propagators for AAM or SAM mode. */
  useEngagementSpawns(spawns: readonly EngagementSpawnSpec[]): void {
    for (const spawn of spawns) {
      const slot = this.slots.get(spawn.id)
      if (!slot) continue
      slot.active = spawn.active
      slot.customSpawn = spawn
      const engagementProp = new EngagementFlightPropagator(spawn)
      slot.engagementPropagator = engagementProp
      const initial = engagementProp.reset()
      slot.prev = initial
      slot.curr = initial
      slot.interpolated = initial
      slot.orbitPreview = spawn.active ? engagementProp.samplePreview(38, 120) : []
    }

    // If the currently selected aircraft became inactive (e.g. Fighter A in SAM mode),
    // automatically select an active aircraft.
    const currentSlot = this.slots.get(this._selectedId)
    if (currentSlot && !currentSlot.active) {
      const activeId = this.order.find((id) => this.slots.get(id)?.active)
      if (activeId) {
        this._selectedId = activeId
        this.events.emit('select', activeId)
      }
    }

    this.events.emit('scenarioChanged', undefined)
    this.events.emit('reset', undefined)
  }

  /**
   * Explicitly trigger a defensive break maneuver on the target aircraft at the given simulation time.
   * Does not pretend a missile launch occurred.
   */
  triggerDefensiveBreak(atSimTime?: number): void {
    const targetSlot = this.slots.get('fighter-b')
    if (!targetSlot || !targetSlot.engagementPropagator) return
    const triggerTime = atSimTime ?? targetSlot.curr.simTime
    targetSlot.engagementPropagator.triggerDefensiveBreakNow(triggerTime)
    targetSlot.orbitPreview = targetSlot.active
      ? targetSlot.engagementPropagator.samplePreviewFromCurrent(35, 100)
      : []
    this.events.emit('scenarioChanged', undefined)
  }

  // ---------------------------------------------------------------- CountermeasureControllerPort

  getCountermeasureConfig(id: AircraftId): CountermeasureLoadoutConfig {
    const slot = this.slots.get(id)
    if (!slot) throw new Error(`Unknown aircraft id: ${id}`)
    return slot.countermeasureConfig
  }

  setCountermeasureConfig(id: AircraftId, config: Partial<CountermeasureLoadoutConfig>): void {
    const slot = this.slots.get(id)
    if (!slot) throw new Error(`Unknown aircraft id: ${id}`)
    const nextInterval =
      config.releaseIntervalSec !== undefined
        ? Math.max(0.1, Math.min(30, config.releaseIntervalSec))
        : slot.countermeasureConfig.releaseIntervalSec
    slot.countermeasureConfig = {
      ...slot.countermeasureConfig,
      ...config,
      releaseIntervalSec: nextInterval
    }
  }

  // ---------------------------------------------------------------- FixedStepSystem

  fixedUpdate(dt: number, _simTime: number, _tick: number): void {
    // 1. Advance prev state for all active slots
    for (const slot of this.slots.values()) {
      if (!slot.active) continue
      slot.prev = slot.curr
    }

    const slotA = this.slots.get('fighter-a')
    const slotB = this.slots.get('fighter-b')
    const stateA = slotA?.active ? slotA.prev : null
    const stateB = slotB?.active ? slotB.prev : null

    // 2. Compute next state with reciprocal opponent awareness
    for (const slot of this.slots.values()) {
      if (!slot.active) continue
      if (slot.engagementPropagator) {
        const opponent = slot.def.id === 'fighter-a' ? stateB : stateA
        slot.curr = slot.engagementPropagator.step(dt, opponent)
      } else {
        slot.curr = slot.propagator.step(dt)
      }
    }
  }

  reset(): void {
    for (const slot of this.slots.values()) {
      if (slot.engagementPropagator && slot.customSpawn) {
        const initial = slot.engagementPropagator.reset()
        slot.prev = initial
        slot.curr = initial
        slot.interpolated = initial
        slot.orbitPreview = slot.active ? slot.engagementPropagator.samplePreview(38, 120) : []
      } else {
        const initial = slot.propagator.reset()
        slot.prev = initial
        slot.curr = initial
        slot.interpolated = initial
      }
    }
    this.events.emit('reset', undefined)
  }

  // ---------------------------------------------------------------- interpolation

  /** Update cached interpolated states for all aircraft at the current render frame alpha. */
  updateInterpolated(alpha: number): void {
    for (const slot of this.slots.values()) {
      if (!slot.active) continue
      slot.interpolated = interpolateAircraftState(slot.prev, slot.curr, alpha)
    }
  }

  // ---------------------------------------------------------------- queries & selection

  get selectedId(): AircraftId {
    return this._selectedId
  }

  get selectedDefinition(): AircraftDefinition {
    return this.getDefinition(this._selectedId)
  }

  /** Authoritative fixed-step state of the selected aircraft. */
  get selectedState(): AircraftStateSnapshot {
    return this.getState(this._selectedId)
  }

  /** Alpha-interpolated state of the selected aircraft for smooth camera & HUD updates. */
  get selectedInterpolatedState(): AircraftStateSnapshot {
    return this.getInterpolatedState(this._selectedId)
  }

  isAircraftActive(id: AircraftId): boolean {
    return this.slots.get(id)?.active ?? false
  }

  select(id: AircraftId): void {
    const slot = this.slots.get(id)
    if (!slot || !slot.active || id === this._selectedId) return
    this._selectedId = id
    this.events.emit('select', id)
  }

  cycleSelected(dir: 1 | -1 = 1): AircraftId {
    const activeIds = this.order.filter((id) => this.isAircraftActive(id))
    if (activeIds.length === 0) return this._selectedId
    const idx = activeIds.indexOf(this._selectedId)
    const nextIdx = (idx + dir + activeIds.length) % activeIds.length
    const next = activeIds[nextIdx]
    this.select(next)
    return next
  }

  allIds(): readonly AircraftId[] {
    return this.order
  }

  allDefinitions(): AircraftDefinition[] {
    return this.order.map((id) => this.getDefinition(id))
  }

  getDefinition(id: AircraftId): AircraftDefinition {
    const slot = this.slots.get(id)
    if (!slot) throw new Error(`Unknown aircraft id: ${id}`)
    return slot.def
  }

  /** Authoritative fixed-step state at the latest completed tick. */
  getState(id: AircraftId): AircraftStateSnapshot {
    const slot = this.slots.get(id)
    if (!slot) throw new Error(`Unknown aircraft id: ${id}`)
    return slot.curr
  }

  /** Previous fixed-step state at the start of the current tick. */
  getPrevState(id: AircraftId): AircraftStateSnapshot {
    const slot = this.slots.get(id)
    if (!slot) throw new Error(`Unknown aircraft id: ${id}`)
    return slot.prev
  }

  /** Sub-step interpolated state at the current render frame. */
  getInterpolatedState(id: AircraftId): AircraftStateSnapshot {
    const slot = this.slots.get(id)
    if (!slot) throw new Error(`Unknown aircraft id: ${id}`)
    return slot.interpolated
  }

  getOrbitPreview(id: AircraftId): readonly Vec3[] {
    const slot = this.slots.get(id)
    if (!slot) throw new Error(`Unknown aircraft id: ${id}`)
    return slot.orbitPreview
  }
}

/**
 * Deterministic engagement flight propagator supporting natural movement presets:
 *  - 'straight'         : Mostly straight with subtle, smooth heading & altitude trim
 *  - 'gentle'           : Smooth, modest heading waves, shallow banking turns, mild altitude changes
 *  - 'evasive'          : Pronounced weaving S-turns and active climb/descent maneuvers
 *  - 'defensive-break'  : Deliberate high-bank defensive break turn + diving altitude change
 *
 * DOGFIGHT uses the isolated quaternion/lift/energy integrator in DogfightDynamics.
 * The following coordinated-turn relationships describe the unchanged AAM/SAM presets:
 *  - Instantaneous turn rate is driven directly by the smoothed bank angle `rollRad` via
 *    coordinated turn kinematics: `yawRate = (g * tan(rollRad)) / groundSpeed`.
 *    Therefore right bank (`rollRad > 0`) strictly turns right (`yawRate > 0`) and
 *    left bank (`rollRad < 0`) strictly turns left (`yawRate < 0`) at every single tick.
 *  - Pitch angle `pitchRad = atan2(vy, groundSpeed)` corresponds directly to vertical velocity.
 *  - Orientation quaternion aligns local nose (-Z) with the 3D velocity vector.
 */
export class EngagementFlightPropagator {
  private readonly spawn: EngagementSpawnSpec
  private dynamics: DogfightDynamics | null = null
  private simTime = 0
  private pos: Vec3 = { x: 0, y: 0, z: 0 }
  private headingRad = 0
  private rollRad = 0
  private climbRate = 0
  private speed = 0
  private activePreset: ManeuverPreset
  private breakTriggerSec: number
  private dogfightPilot = new DogfightPilot()

  constructor(spawn: EngagementSpawnSpec) {
    this.spawn = spawn
    this.activePreset = spawn.maneuverPreset
    this.breakTriggerSec = spawn.defensiveBreakTriggerSec ?? 3.5
    this.reset()
  }

  reset(): AircraftStateSnapshot {
    this.simTime = 0
    this.pos = {
      x: this.spawn.initialPosition.x,
      y: this.spawn.initialPosition.y,
      z: this.spawn.initialPosition.z
    }
    this.headingRad = normalizeAnglePositive(this.spawn.headingRad)
    this.rollRad = clamp(this.spawn.rollRad ?? 0, -MAX_BANK_RAD, MAX_BANK_RAD)
    const initialPitch = clamp(this.spawn.pitchRad ?? 0, -45 * DEG_TO_RAD, 45 * DEG_TO_RAD)
    this.speed = Math.max(0, this.spawn.speed)
    this.climbRate = this.speed * Math.sin(initialPitch)
    this.activePreset = this.spawn.maneuverPreset
    this.breakTriggerSec = this.spawn.defensiveBreakTriggerSec ?? 3.5
    this.dogfightPilot = new DogfightPilot(this.spawn.dogfightScenario ?? 'general')
    if (this.isDogfight) {
      this.dynamics = new DogfightDynamics(this.spawn.id, this.pos, this.speed,
        this.headingRad, this.spawn.pitchRad ?? 0, this.spawn.rollRad ?? 0)
      return this.dynamics.snapshot(this.spawn.maneuverLabel)
    }
    return this.buildSnapshot(this.spawn.maneuverLabel)
  }

  /** Trigger a deliberate defensive break maneuver starting at `simTime`. */
  triggerDefensiveBreakNow(simTime: number): void {
    this.activePreset = 'defensive-break'
    this.breakTriggerSec = simTime
  }

  step(dt: number, opponent?: AircraftStateSnapshot | null): AircraftStateSnapshot {
    if (!this.spawn.active || (!this.dynamics && this.speed <= 1e-3)) {
      this.simTime += dt
      return this.buildSnapshot(this.spawn.maneuverLabel)
    }

    const tMid = this.simTime + dt * 0.5
    const cmd = this.evaluateCommands(tMid, opponent)

    if (this.dynamics) {
      const previous = this.dynamics.snapshot()
      // Convert pilot intent into lift demand, never prescribed vertical velocity.
      const verticalSupport = GRAVITY + (cmd.targetClimbRate - previous.velocity.y) * 1.8
      const normalG = verticalSupport / (GRAVITY * Math.max(0.08,
        Math.cos(previous.rollRad) * Math.cos(previous.pitchRad)))
      const state = this.dynamics.step(dt, {
        targetBankRad: cmd.targetBankRad, normalLoadG: cmd.normalLoadG ?? normalG, throttle: cmd.throttle ?? 1,
        rollRateRadPerSec: cmd.rollRateRadPerSec
      }, cmd.label)
      this.simTime = state.simTime
      this.pos = { ...state.position }
      this.speed = state.airspeed
      this.headingRad = state.headingRad
      this.rollRad = state.rollRad
      this.climbRate = state.velocity.y
      return state
    }

    // Coherent G-limited bank constraint:
    const isDogfightMode =
      this.spawn.isDogfight || this.spawn.role === 'dogfight-a' || this.spawn.role === 'dogfight-b'
    const maxBankAllowed = isDogfightMode
      ? getMaxCoordinatedBankRad(this.speed, MAX_STRUCTURAL_G)
      : Math.min(PRESET_MAX_BANK_RAD, getMaxCoordinatedBankRad(this.speed, MAX_STRUCTURAL_G))
    const targetBank = clamp(cmd.targetBankRad, -maxBankAllowed, maxBankAllowed)

    // Smooth bank angle response with realistic roll rate onset limit (approx 120°/s)
    const maxRollStep = MAX_ROLL_RATE_RAD_PER_SEC * dt
    const desiredRollDelta = (targetBank - this.rollRad) * (1 - Math.exp(-dt * 4.5))
    const rollDelta = clamp(desiredRollDelta, -maxRollStep, maxRollStep)
    const prevRoll = this.rollRad
    this.rollRad += rollDelta
    if (Math.abs(targetBank) < 1e-4 && Math.abs(this.rollRad) < 1e-4) {
      this.rollRad = 0
    }
    const midRoll = 0.5 * (prevRoll + this.rollRad)

    // Smooth airspeed response.
    const speedBlend = 1 - Math.exp(-dt * 2.0)
    this.speed = Math.max(60, this.speed + (cmd.targetSpeed - this.speed) * speedBlend)

    // Smooth vertical climb rate response with soft floor protection near terrain.
    let desiredClimb = clamp(cmd.targetClimbRate, -this.speed * 0.55, this.speed * 0.55)
    if (this.pos.y < 220 && desiredClimb < 0) {
      const floorFactor = clamp((this.pos.y - 110) / 110, 0, 1)
      desiredClimb = desiredClimb * floorFactor + 8 * (1 - floorFactor)
    }
    const climbBlend = 1 - Math.exp(-dt * 2.6)
    const prevClimb = this.climbRate
    this.climbRate += (desiredClimb - this.climbRate) * climbBlend
    const midClimb = 0.5 * (prevClimb + this.climbRate)

    // Coordinated G-limited turn kinematics:
    const groundSpeedMid = Math.sqrt(Math.max(1, this.speed * this.speed - midClimb * midClimb))
    const aLateralMid = GRAVITY * Math.tan(midRoll)
    const yawRateMid = aLateralMid / groundSpeedMid

    const midHeading = this.headingRad + yawRateMid * dt * 0.5
    this.headingRad = normalizeAnglePositive(this.headingRad + yawRateMid * dt)

    const vxMid = groundSpeedMid * Math.sin(midHeading)
    const vzMid = -groundSpeedMid * Math.cos(midHeading)

    this.pos.x += vxMid * dt
    this.pos.y = Math.max(60, this.pos.y + midClimb * dt)
    this.pos.z += vzMid * dt
    this.simTime += dt

    return this.buildSnapshot(cmd.label)
  }

  /** Sample a deterministic trajectory preview from t = 0. */
  samplePreview(durationSec: number, samples: number): Vec3[] {
    const probe = new EngagementFlightPropagator(this.spawn)
    probe.activePreset = this.activePreset
    probe.breakTriggerSec = this.breakTriggerSec
    const dt = durationSec / samples
    const pts: Vec3[] = []
    for (let i = 0; i <= samples; i++) {
      const snap = i === 0 ? probe.reset() : probe.step(dt)
      pts.push({ x: snap.position.x, y: snap.position.y, z: snap.position.z })
    }
    return pts
  }

  /** Sample a deterministic trajectory preview forward from the current state. */
  samplePreviewFromCurrent(durationSec: number, samples: number): Vec3[] {
    const probe = new EngagementFlightPropagator(this.spawn)
    probe.dynamics = this.dynamics?.clone() ?? null
    probe.simTime = this.simTime
    probe.pos = { ...this.pos }
    probe.headingRad = this.headingRad
    probe.rollRad = this.rollRad
    probe.climbRate = this.climbRate
    probe.speed = this.speed
    probe.activePreset = this.activePreset
    probe.breakTriggerSec = this.breakTriggerSec
    probe.dogfightPilot = this.dogfightPilot.clone()

    const dt = durationSec / samples
    const pts: Vec3[] = [{ ...this.pos }]
    for (let i = 1; i <= samples; i++) {
      const snap = probe.step(dt)
      pts.push({ x: snap.position.x, y: snap.position.y, z: snap.position.z })
    }
    return pts
  }

  private get isDogfight(): boolean {
    return !!this.spawn.isDogfight || this.spawn.role === 'dogfight-a' || this.spawn.role === 'dogfight-b'
  }

  private buildSnapshot(label: string): AircraftStateSnapshot {
    if (this.dynamics) return this.dynamics.snapshot(label)
    if (!this.spawn.active || this.speed <= 1e-3) {
      const headingRad = normalizeAnglePositive(this.headingRad)
      return {
        id: this.spawn.id,
        simTime: this.simTime,
        position: { x: this.pos.x, y: this.pos.y, z: this.pos.z },
        velocity: { x: 0, y: 0, z: 0 },
        airspeed: 0,
        groundSpeed: 0,
        headingRad,
        pitchRad: 0,
        rollRad: 0,
        yawRateRadPerSec: 0,
        loadFactorG: 1.0,
        turnRadiusMeters: Infinity,
        orientation: quatFromAttitude(headingRad, 0, 0),
        maneuverLabel: label
      }
    }

    const vy = clamp(this.climbRate, -this.speed * 0.7, this.speed * 0.7)
    const groundSpeed = Math.sqrt(Math.max(1, this.speed * this.speed - vy * vy))
    const vx = groundSpeed * Math.sin(this.headingRad)
    const vz = -groundSpeed * Math.cos(this.headingRad)
    const pitchRad = Math.atan2(vy, groundSpeed)

    const aLateral = GRAVITY * Math.tan(this.rollRad)
    const aLateralMag = Math.abs(aLateral)
    const yawRateRadPerSec = aLateral / groundSpeed
    const loadFactorG = Math.sqrt(1 + (aLateral / GRAVITY) * (aLateral / GRAVITY))
    const turnRadiusMeters =
      aLateralMag > 1e-3 ? (groundSpeed * groundSpeed) / aLateralMag : Infinity

    return {
      id: this.spawn.id,
      simTime: this.simTime,
      position: { x: this.pos.x, y: this.pos.y, z: this.pos.z },
      velocity: { x: vx, y: vy, z: vz },
      airspeed: this.speed,
      groundSpeed,
      headingRad: this.headingRad,
      pitchRad,
      rollRad: this.rollRad,
      yawRateRadPerSec,
      loadFactorG,
      turnRadiusMeters,
      orientation: quatFromAttitude(this.headingRad, pitchRad, this.rollRad),
      maneuverLabel: label
    }
  }

  private evaluateCommands(
    t: number,
    opponent?: AircraftStateSnapshot | null
  ): {
    targetBankRad: number
    targetClimbRate: number
    targetSpeed: number
    normalLoadG?: number
    rollRateRadPerSec?: number
    throttle?: number
    label: string
  } {
    const sign = this.spawn.turnBiasSign ?? 1
    const baseSpeed = this.spawn.speed
    const baseLabel = this.spawn.maneuverLabel

    // DOGFIGHT: independent pilot consumes only current self/opponent physical state.
    if (this.isDogfight && this.dynamics) {
      return { ...this.dogfightPilot.command(this.dynamics.snapshot(), opponent), targetSpeed: baseSpeed }
    }

    // 2. AAM Mode Launcher Aircraft (Fighter A): Actively chases Fighter B in bank-to-turn pursuit
    if (this.spawn.role === 'launcher') {
      if (opponent) {
        const dx = opponent.position.x - this.pos.x
        const dy = opponent.position.y - this.pos.y
        const dz = opponent.position.z - this.pos.z
        const range3D = Math.hypot(dx, dy, dz)

        // Line-of-sight azimuth from Fighter A to Fighter B
        const losAzimuth = normalizeAnglePositive(Math.atan2(dx, -dz))
        const angleOffBoresight = Math.abs(normalizeAngleSigned(losAzimuth - this.headingRad))

        // Dynamic lead time (reduces to 0 at close range to allow natural overshoots)
        const leadTimeSec =
          range3D > 150
            ? clamp(range3D / Math.max(this.speed, 60), 0.1, 1.8) * Math.cos(angleOffBoresight * 0.5)
            : 0
        const aimX = opponent.position.x + opponent.velocity.x * leadTimeSec
        const aimY = opponent.position.y + opponent.velocity.y * leadTimeSec
        const aimZ = opponent.position.z + opponent.velocity.z * leadTimeSec

        const aimDx = aimX - this.pos.x
        const aimDy = aimY - this.pos.y
        const aimDz = aimZ - this.pos.z
        const aimAzimuth = normalizeAnglePositive(Math.atan2(aimDx, -aimDz))

        // Heading error to lead aim point
        const headingError = normalizeAngleSigned(aimAzimuth - this.headingRad)
        const targetBankRad = clamp(headingError * 2.2, -MAX_BANK_RAD, MAX_BANK_RAD)

        // Vertical climb/dive tracking with pitch/speed limits
        const maxClimb = this.speed * 0.45
        const targetClimbRate = clamp(aimDy * 0.8 + opponent.velocity.y * 0.4, -maxClimb, maxClimb)

        let label = `${baseLabel} · Pursuit`
        if (angleOffBoresight > 1.57) {
          label = `${baseLabel} · Overshoot Reversal`
        } else if (range3D < 1200 && angleOffBoresight < 0.25) {
          label = `${baseLabel} · Pure Pursuit`
        } else if (range3D >= 1200) {
          label = `${baseLabel} · Lead Pursuit`
        }

        return {
          targetBankRad,
          targetClimbRate,
          targetSpeed: baseSpeed,
          label
        }
      }

      // Fallback if no opponent in AAM
      const bankDeg =
        this.activePreset === 'straight'
          ? 2.2 * Math.sin(0.32 * t + 0.3)
          : 9.5 * Math.sin(0.28 * t + 0.35) + 3.5 * Math.cos(0.62 * t)
      const climbRate =
        this.activePreset === 'straight'
          ? 1.5 * Math.cos(0.25 * t)
          : 4.5 * Math.sin(0.26 * t + 0.5)
      return {
        targetBankRad: sign * bankDeg * DEG_TO_RAD,
        targetClimbRate: climbRate,
        targetSpeed: baseSpeed + 3 * Math.sin(0.2 * t),
        label: `${baseLabel} · Lead Trim`
      }
    }

    // 3. Target aircraft (Fighter B) executes the selected movement preset in AAM & SAM:
    switch (this.activePreset) {
      case 'straight': {
        const bankDeg = 2.8 * Math.sin(0.34 * t + 0.4)
        const climbRate = 2.4 * Math.sin(0.26 * t + 0.8)
        return {
          targetBankRad: sign * bankDeg * DEG_TO_RAD,
          targetClimbRate: climbRate,
          targetSpeed: baseSpeed,
          label: `${baseLabel} · Straight Flight`
        }
      }

      case 'gentle': {
        // Smooth, modest heading waves and shallow banking turns (up to ~22° bank)
        // with small altitude undulations (±13 m/s).
        const bankDeg = 20.0 * Math.sin(0.27 * t + 0.15) + 5.5 * Math.sin(0.68 * t + 1.1)
        const climbRate = 10.5 * Math.sin(0.31 * t + 0.45) + 3.5 * Math.cos(0.64 * t)
        const speedMod = 5.0 * Math.cos(0.27 * t)
        const turnDirLabel =
          Math.abs(bankDeg) < 4
            ? 'Gentle Cruise'
            : sign * bankDeg > 0
              ? 'Gentle Right Bank'
              : 'Gentle Left Bank'
        return {
          targetBankRad: sign * bankDeg * DEG_TO_RAD,
          targetClimbRate: climbRate,
          targetSpeed: baseSpeed + speedMod,
          label: `${baseLabel} · ${turnDirLabel}`
        }
      }

      case 'evasive': {
        // Pronounced weaving S-turns (up to ~58° bank) and active climb/descent maneuvers.
        const bankDeg = 52.0 * Math.sin(0.46 * t + 0.2) + 12.0 * Math.cos(0.88 * t)
        const climbRate = -24.0 * Math.sin(0.42 * t + 0.25) + 11.0 * Math.cos(0.85 * t)
        const speedMod = -8.0 * Math.sin(0.42 * t)
        const phaseLabel =
          Math.abs(bankDeg) < 10
            ? 'Evasive Transition'
            : sign * bankDeg > 0
              ? 'Evasive Right Weave'
              : 'Evasive Left Weave'
        return {
          targetBankRad: sign * bankDeg * DEG_TO_RAD,
          targetClimbRate: climbRate,
          targetSpeed: baseSpeed + speedMod,
          label: `${baseLabel} · ${phaseLabel}`
        }
      }

      case 'defensive-break': {
        if (t < this.breakTriggerSec) {
          // Pre-break ingress: smooth shallow trim before the scheduled break event
          const preBankDeg = 6.5 * Math.sin(0.4 * t)
          return {
            targetBankRad: sign * preBankDeg * DEG_TO_RAD,
            targetClimbRate: 3.0 * Math.cos(0.35 * t),
            targetSpeed: baseSpeed,
            label: `${baseLabel} · Pre-Break Ingress`
          }
        }

        const tau = t - this.breakTriggerSec
        if (tau < 12.5) {
          // High-bank defensive break turn + diving altitude change
          const ramp = Math.min(1, tau / 1.2)
          const smoothRamp = ramp * ramp * (3 - 2 * ramp)
          const bankDeg = 71.5 * smoothRamp
          const diveRate = -34.0 * smoothRamp
          return {
            targetBankRad: sign * bankDeg * DEG_TO_RAD,
            targetClimbRate: diveRate,
            targetSpeed: Math.max(120, baseSpeed - 15.0 * smoothRamp),
            label: `${baseLabel} · Defensive Break Turn`
          }
        }

        if (tau < 20.5) {
          // Smooth reversal & pull-out
          const u = (tau - 12.5) / 8.0
          const bankDeg = -42.0 * Math.sin(Math.PI * u)
          const climbRate = 18.0 * Math.sin(Math.PI * u)
          return {
            targetBankRad: sign * bankDeg * DEG_TO_RAD,
            targetClimbRate: climbRate,
            targetSpeed: baseSpeed,
            label: `${baseLabel} · Defensive Reversal`
          }
        }

        // Post-break egress with gentle weaving
        const postT = tau - 20.5
        const bankDeg = 22.0 * Math.sin(0.34 * postT)
        const climbRate = 8.0 * Math.cos(0.3 * postT)
        return {
          targetBankRad: sign * bankDeg * DEG_TO_RAD,
          targetClimbRate: climbRate,
          targetSpeed: baseSpeed,
          label: `${baseLabel} · Post-Break Egress`
        }
      }
    }
  }
}

function normalizeAngleSigned(rad: number): number {
  let a = ((rad % TWO_PI) + TWO_PI) % TWO_PI
  if (a > Math.PI) a -= TWO_PI
  return a
}

function normalizeAnglePositive(rad: number): number {
  return ((rad % TWO_PI) + TWO_PI) % TWO_PI
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v))
}
