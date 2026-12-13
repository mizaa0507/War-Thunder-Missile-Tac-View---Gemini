import { isImplementedDogfightScenario } from '../aircraft/DogfightScenarios'
import type { AircraftSystem, EngagementSpawnSpec } from '../aircraft/AircraftSystem'
import { quatFromAttitude } from '../aircraft/FlightPath'
import type { AircraftId, AircraftStateSnapshot, ManeuverPreset, Vec3 } from '../aircraft/types'
import { Emitter } from '../core/Emitter'
import type { SimulationClock } from '../core/SimulationClock'
import {
  DEFAULT_AAM_MISSILE_ID,
  DEFAULT_MISSILE_ID_BY_GROUP,
  getDefaultMissileForSamPlatform,
  getMissileCategoryGroupMetadata,
  getMissileDefinition,
  getMissilesByCategory,
  getMissilesByCategoryGroup
} from '../missile/definitions'
import type { MissileSystem } from '../missile/MissileSystem'
import type { MissileCategoryGroupId, MissileId, MissileStateSnapshot } from '../missile/types'
import {
  DEFAULT_SCENARIO_CONFIG,
  type EngagementAspect,
  type EngagementOutcome,
  type EngagementOutcomeInfo,
  getManeuverPresetDefinition,
  getSamPlatformDefinition,
  type SamLauncherState,
  type SamPlatformId,
  SCENARIO_LIMITS,
  type ScenarioCompletionInfo,
  type ScenarioCompletionReason,
  type ScenarioConfig,
  type ScenarioLifecycleState,
  type ScenarioMode,
  type ScenarioStatus
} from './types'

export type SamCameraFocus = 'launcher' | 'target'

export interface ScenarioControllerEvents extends Record<string, unknown> {
  change: ScenarioConfig
  focusChange: SamCameraFocus
  lifecycleChange: ScenarioLifecycleState
  missileLaunch: MissileStateSnapshot
  impact: EngagementOutcomeInfo
  miss: EngagementOutcomeInfo
}

const DEG_TO_RAD = Math.PI / 180
const RAD_TO_DEG = 180 / Math.PI
const TWO_PI = Math.PI * 2
// Simulation entry speeds (~380-390 kt). At an 8G turn cap this gives a
// ~0.5 km radius; keeping the 250/260 m/s global AAM defaults made the BFM
// arena much wider. These are scenario presets, not aircraft performance data.
const DOGFIGHT_ENTRY_SPEED_A = 195
const DOGFIGHT_ENTRY_SPEED_B = 200

/**
 * Modular Engagement Scenario Controller.
 *
 * Responsibilities:
 *  - Stores and validates scenario configuration (Free Flight, AAM, SAM)
 *  - Computes deterministic initial transforms with natural positional/heading offsets
 *    while preserving exact 3D Euclidean world-space separation distance
 *  - Drives deterministic natural aircraft movement presets (Straight, Gentle, Evasive, Defensive Break)
 *  - Coordinates Phase 4A missile selection, AAM/SAM launch physics, and MISSILE_EXPIRED lifecycle
 *  - Manages explicit scenario lifecycle states: READY, ACTIVE, COMPLETE
 *  - Manages stationary ground SAM launcher state at world origin (0, 0, 0)
 *  - Coordinates clean scenario reset/reinitialization with SimulationClock, AircraftSystem, and MissileSystem
 *
 * Completely independent of Three.js rendering objects.
 */
export class ScenarioController {
  readonly events = new Emitter<ScenarioControllerEvents>()
  private _config: ScenarioConfig
  private _samLauncher: SamLauncherState
  private _samCameraFocus: SamCameraFocus = 'target'
  private _lifecycleState: ScenarioLifecycleState = 'READY'
  private _completionInfo: ScenarioCompletionInfo | null = null
  private _missile: MissileSystem | null = null
  private _focusMissileCamera = false
  private _impactTriggered = false
  private _missTriggered = false
  private _closestApproachDist = Infinity
  private _engagementOutcome: EngagementOutcome = 'NONE'
  private _engagementOutcomeInfo: EngagementOutcomeInfo | null = null

  constructor(
    private readonly clock: SimulationClock,
    private readonly aircraft: AircraftSystem,
    initialConfig: Partial<ScenarioConfig> = {},
    missileSystem?: MissileSystem
  ) {
    this._config = sanitizeConfig({
      ...DEFAULT_SCENARIO_CONFIG,
      ...(initialConfig.mode === 'dogfight'
        ? { launcherSpeed: DOGFIGHT_ENTRY_SPEED_A, targetSpeed: DOGFIGHT_ENTRY_SPEED_B }
        : {}),
      ...initialConfig // Explicit user-configured speeds always win.
    })
    this._samLauncher = buildSamLauncherState(this._config)
    if (missileSystem) {
      this.attachMissileSystem(missileSystem)
    }
    this.initializeScenario(false)

    // Keep lifecycle synchronized with clock reset & resume events
    this.clock.events.on('reset', () => {
      this._completionInfo = null
      this._focusMissileCamera = false
      this._impactTriggered = false
      this._missTriggered = false
      this._closestApproachDist = Infinity
      this._engagementOutcome = 'NONE'
      this._engagementOutcomeInfo = null
      this.setLifecycleState(this.clock.tick > 0 ? 'ACTIVE' : 'READY')
    })

    this.clock.events.on('resume', () => {
      if (this._lifecycleState === 'COMPLETE') {
        if (this._completionInfo?.reason === 'USER_TERMINATED') {
          // Preserve final positions when explicitly terminated by user
          this.clock.pause()
        } else {
          // Continuous engagement: resuming continues flight from exact paused state!
          this.setLifecycleState('ACTIVE')
        }
      }
    })
  }

  // ---------------------------------------------------------------- missile integration

  attachMissileSystem(missile: MissileSystem): void {
    this._missile = missile
    missile.setExtensionPorts({
      targeting: {
        getTargetId: () => 'fighter-b',
        getTargetPosition: () => ({ ...this.aircraft.getState('fighter-b').position }),
        getTargetVelocity: () => ({ ...this.aircraft.getState('fighter-b').velocity })
      }
    })
    missile.setAttachedLauncherProvider(() => {
      if (this._config.mode === 'sam') {
        const target = this.aircraft.getState('fighter-b')
        const dx = target.position.x - this._samLauncher.position.x
        const dz = target.position.z - this._samLauncher.position.z
        const az =
          Math.hypot(dx, dz) > 1e-3
            ? normalizeAnglePositive(Math.atan2(dx, -dz))
            : this._samLauncher.headingRad
        const elevRad = getSamPlatformDefinition(this._config.samPlatform).elevationDeg * DEG_TO_RAD
        return {
          position: { ...this._samLauncher.position },
          velocity: { x: 0, y: 0, z: 0 },
          headingRad: az,
          pitchRad: elevRad,
          rollRad: 0,
          orientation: quatFromAttitude(az, elevRad, 0),
          simTime: this.clock.simTime
        }
      }
      const ac = this.aircraft.getState('fighter-a')
      return {
        position: { ...ac.position },
        velocity: { ...ac.velocity },
        headingRad: ac.headingRad,
        pitchRad: ac.pitchRad,
        rollRad: ac.rollRad,
        orientation: { ...ac.orientation },
        simTime: ac.simTime
      }
    })

    missile.events.on('expired', () => {
      if (!this._impactTriggered && !this._missTriggered) {
        this._missTriggered = true
        this._engagementOutcome = 'MISS'
        const missInfo: EngagementOutcomeInfo = {
          type: 'MISS',
          title: 'MISS',
          message: `Missile flight expired without target impact (${Number.isFinite(this._closestApproachDist) ? this._closestApproachDist.toFixed(1) + ' m' : '–'} closest distance). Continuous engagement active.`,
          simTime: this.clock.simTime,
          distanceMeters: Number.isFinite(this._closestApproachDist) ? this._closestApproachDist : 0
        }
        this._engagementOutcomeInfo = missInfo
        this.events.emit('miss', missInfo)
      }
      if (this.clock.simTime >= this._config.durationLimitSec - 1e-6) {
        this.completeScenario('MISSILE_EXPIRED')
      }
    })

    this.syncMissileCategoryWithScenario()
  }

  get missile(): MissileSystem | null {
    return this._missile
  }

  get focusMissileCamera(): boolean {
    return this._focusMissileCamera
  }

  setFocusMissileCamera(focusMissile: boolean): void {
    this._focusMissileCamera = focusMissile
    this.events.emit('focusChange', this._samCameraFocus)
  }

  /**
   * Select a missile definition by ID.
   * If a missile has not been launched yet, updates the attached missile ready on the rail/canister
   * without resetting aircraft positions.
   */
  selectMissile(id: MissileId): void {
    if (!this._missile) return
    const def = getMissileDefinition(id)
    // Only allow selecting a missile compatible with the active launcher category
    const requiredCat = this._config.mode === 'sam' ? 'sam' : 'aam'
    if (def.category !== requiredCat) return
    this._missile.selectMissile(id)
  }

  /**
   * Select a missile guidance category group (e.g. 'aam-sarh', 'sam-arh') and pick its default missile.
   */
  selectMissileCategoryGroup(groupId: MissileCategoryGroupId): void {
    if (!this._missile) return
    const meta = getMissileCategoryGroupMetadata(groupId)
    const requiredCat = this._config.mode === 'sam' ? 'sam' : 'aam'
    if (meta.platform !== requiredCat) {
      this.setMode(meta.platform === 'sam' ? 'sam' : 'aam')
    }
    const defaultId = DEFAULT_MISSILE_ID_BY_GROUP[groupId]
    const groupMissiles = getMissilesByCategoryGroup(groupId)
    const targetId =
      groupMissiles.find((m) => m.id === defaultId)?.id ?? groupMissiles[0]?.id
    if (targetId) {
      this._missile.selectMissile(targetId)
    }
  }

  /**
   * Launch the currently selected missile from Fighter A (AAM/Free Flight) or the ground SAM launcher (SAM mode).
   *
   * - Does NOT reset aircraft positions.
   * - Transitions scenario from READY to ACTIVE if launched at t = 0.
   * - Immediately detaches the missile into an independent simulation entity.
   */
  launchMissile(): MissileStateSnapshot | null {
    if (!this._missile || this._lifecycleState === 'COMPLETE') return null

    if (this._lifecycleState === 'READY') {
      this.setLifecycleState('ACTIVE')
    }

    // Reset outcome tracking for new missile launch
    this._impactTriggered = false
    this._missTriggered = false
    this._closestApproachDist = Infinity
    this._engagementOutcome = 'NONE'
    this._engagementOutcomeInfo = null

    let launched: MissileStateSnapshot
    if (this._config.mode === 'sam') {
      const samDef = getSamPlatformDefinition(this._config.samPlatform)
      const targetState = this.aircraft.getState('fighter-b')
      launched = this._missile.launchFromSam({
        launcherState: this._samLauncher,
        simTime: this.clock.simTime,
        targetPosition: targetState.position,
        customElevationDeg:
          this._missile.selectedDefinition.samLaunchElevationDeg ?? samDef.elevationDeg
      })
    } else {
      const fighterA = this.aircraft.getState('fighter-a')
      launched = this._missile.launchFromAircraft({
        launcherState: fighterA,
        simTime: this.clock.simTime
      })
    }

    this.events.emit('missileLaunch', launched)
    return launched
  }

  // ---------------------------------------------------------------- getters

  get config(): ScenarioConfig {
    return this._config
  }

  get samLauncher(): SamLauncherState {
    return this._samLauncher
  }

  get samCameraFocus(): SamCameraFocus {
    return this._samCameraFocus
  }

  get lifecycleState(): ScenarioLifecycleState {
    return this._lifecycleState
  }

  get completionInfo(): ScenarioCompletionInfo | null {
    return this._completionInfo
  }

  get engagementOutcome(): EngagementOutcome {
    return this._engagementOutcome
  }

  get engagementOutcomeInfo(): EngagementOutcomeInfo | null {
    return this._engagementOutcomeInfo
  }

  /**
   * Returns the current camera focus state (the in-flight missile if focused,
   * the ground SAM launcher when focused in SAM mode, or the selected aircraft).
   */
  getCameraTargetState(): AircraftStateSnapshot {
    if (this._focusMissileCamera && this._missile && this._missile.isLaunched) {
      const ms = this._missile.interpolatedState
      return {
        id: 'fighter-a',
        simTime: ms.simTime,
        position: { ...ms.position },
        velocity: { ...ms.velocity },
        airspeed: ms.speed,
        groundSpeed: Math.hypot(ms.velocity.x, ms.velocity.z),
        headingRad: ms.headingRad,
        pitchRad: ms.pitchRad,
        rollRad: ms.rollRad,
        yawRateRadPerSec: 0,
        orientation: { ...ms.orientation },
        maneuverLabel: `${ms.missileName} (${ms.motorStatus})`
      }
    }

    if (this._config.mode === 'sam' && this._samCameraFocus === 'launcher') {
      return {
        id: 'fighter-a',
        simTime: this.clock.simTime,
        position: { ...this._samLauncher.position },
        velocity: { ...this._samLauncher.velocity },
        airspeed: 0,
        groundSpeed: 0,
        headingRad: this._samLauncher.headingRad,
        pitchRad: 0,
        rollRad: 0,
        yawRateRadPerSec: 0,
        orientation: { ...this._samLauncher.orientation },
        maneuverLabel: 'Stationary SAM Site'
      }
    }
    return this.aircraft.selectedInterpolatedState
  }

  // ---------------------------------------------------------------- lifecycle update

  /**
   * Evaluate scenario lifecycle progression (READY -> ACTIVE -> COMPLETE).
   *
   * Conflict handling between scenario duration limits and missile flight lifecycle:
   *  - If a missile is currently in flight (`isInFlight`), the scenario duration limit does NOT
   *    silently terminate the scenario early; instead, the scenario remains ACTIVE until the
   *    missile finishes its configured flight window (`MISSILE_EXPIRED`).
   */
  update(): void {
    if (this._lifecycleState === 'COMPLETE') {
      if (this._completionInfo?.reason === 'USER_TERMINATED') {
        if (!this.clock.paused) {
          this.clock.pause()
        }
        return
      }
    }

    if (this.clock.tick > 0 && this._lifecycleState === 'READY') {
      this.setLifecycleState('ACTIVE')
    }

    // 1. In-flight missile trajectory tracking & confirmed impact/miss evaluation
    if (this._missile && this._missile.isInFlight) {
      const m0 = this._missile.prevState.position
      const m1 = this._missile.state.position
      const t0 = this.aircraft.getPrevState('fighter-b').position
      const t1 = this.aircraft.getState('fighter-b').position

      // Relative separation vector at start & end of step
      const r0x = m0.x - t0.x
      const r0y = m0.y - t0.y
      const r0z = m0.z - t0.z
      const r1x = m1.x - t1.x
      const r1y = m1.y - t1.y
      const r1z = m1.z - t1.z

      const drx = r1x - r0x
      const dry = r1y - r0y
      const drz = r1z - r0z
      const drSq = drx * drx + dry * dry + drz * drz

      let dMin = Math.hypot(r1x, r1y, r1z)
      if (drSq > 1e-6) {
        const u = clamp(-(r0x * drx + r0y * dry + r0z * drz) / drSq, 0, 1)
        dMin = Math.hypot(r0x + u * drx, r0y + u * dry, r0z + u * drz)
      }
      this._closestApproachDist = Math.min(this._closestApproachDist, dMin)

      // Confirmed impact check: within 12.0m physical collision radius
      const IMPACT_RADIUS_METERS = 12.0
      if (dMin <= IMPACT_RADIUS_METERS && !this._impactTriggered) {
        this._impactTriggered = true
        this._missile.forceExpire('IMPACT')
        this._engagementOutcome = 'IMPACT'
        const info: EngagementOutcomeInfo = {
          type: 'IMPACT',
          title: 'IMPACT',
          message: `Direct impact confirmed on Fighter B at T+${this.clock.simTime.toFixed(2)}s (${dMin.toFixed(1)} m miss distance). Simulation paused.`,
          simTime: this.clock.simTime,
          distanceMeters: dMin
        }
        this._engagementOutcomeInfo = info
        this._completionInfo = {
          reason: 'TARGET_IMPACT',
          title: 'IMPACT',
          message: info.message,
          completedAtSimTime: this.clock.simTime,
          finalRangeMeters: dMin
        }
        this.events.emit('impact', info)
        // Automatically pause simulation; positions and states are preserved
        this.clock.pause()
        return
      }

      // Check closest approach miss (distance has passed closest approach and is now opening)
      const currentDist = Math.hypot(r1x, r1y, r1z)
      if (
        !this._impactTriggered &&
        !this._missTriggered &&
        Number.isFinite(this._closestApproachDist) &&
        currentDist > this._closestApproachDist + 20.0 &&
        dMin > IMPACT_RADIUS_METERS
      ) {
        this._missTriggered = true
        this._engagementOutcome = 'MISS'
        const info: EngagementOutcomeInfo = {
          type: 'MISS',
          title: 'MISS',
          message: `Missile missed Fighter B (closest approach: ${this._closestApproachDist.toFixed(1)} m). Continuous engagement active.`,
          simTime: this.clock.simTime,
          distanceMeters: this._closestApproachDist
        }
        this._engagementOutcomeInfo = info
        this._completionInfo = {
          reason: 'MISSILE_MISSED',
          title: 'MISS',
          message: info.message,
          completedAtSimTime: this.clock.simTime,
          finalRangeMeters: this._closestApproachDist
        }
        this.events.emit('miss', info)
      }

      return
    }

    // 2. If a launched missile has expired without target impact, report MISS
    if (this._missile && this._missile.state.lifecycleStatus === 'EXPIRED') {
      if (!this._impactTriggered && !this._missTriggered) {
        this._missTriggered = true
        this._engagementOutcome = 'MISS'
        const missDist = Number.isFinite(this._closestApproachDist) ? this._closestApproachDist : 0
        const info: EngagementOutcomeInfo = {
          type: 'MISS',
          title: 'MISS',
          message: `Missile flight expired without target impact (${Number.isFinite(this._closestApproachDist) ? this._closestApproachDist.toFixed(1) + ' m' : '–'} closest approach). Continuous engagement active.`,
          simTime: this.clock.simTime,
          distanceMeters: missDist
        }
        this._engagementOutcomeInfo = info
        this.events.emit('miss', info)

        if (this.clock.simTime >= this._config.durationLimitSec - 1e-6) {
          this.completeScenario('MISSILE_EXPIRED')
          return
        }
      }
    }

    // 3. When no missile is in flight, AAM and SAM engagement scenarios complete at durationLimitSec
    // (Dogfight, Free Flight, and post-impact continuous engagement continue continuously).
    if (
      this._config.mode !== 'free' &&
      this._config.mode !== 'dogfight' &&
      !this._impactTriggered &&
      this.clock.tick > 0
    ) {
      if (this._lifecycleState !== 'COMPLETE' && this.clock.simTime >= this._config.durationLimitSec - 1e-6) {
        this.completeScenario('TIME_LIMIT_REACHED')
        return
      }

      const range = this.computeCurrent3DRange()
      if (range >= SCENARIO_LIMITS.maxArenaRangeMeters) {
        this.completeScenario('BOUNDARY_REACHED')
      }
    }
  }

  /**
   * Explicitly transition the scenario into the COMPLETE state and pause movement
   * so final aircraft and missile positions are preserved for inspection.
   */
  completeScenario(reason: ScenarioCompletionReason = 'USER_TERMINATED'): void {
    if (this._lifecycleState === 'COMPLETE') return

    const finalRange = this.computeCurrent3DRange()
    const simTime = this.clock.simTime
    const { title, message } = describeCompletionReason(
      reason,
      simTime,
      finalRange,
      this._missile?.state ?? null
    )

    this._completionInfo = {
      reason,
      title,
      message,
      completedAtSimTime: simTime,
      finalRangeMeters: finalRange
    }
    this.clock.pause()
    this.setLifecycleState('COMPLETE')
  }

  /** Explicit user/test action to end the current scenario cleanly. */
  terminateScenario(): void {
    this.completeScenario('USER_TERMINATED')
  }

  /**
   * Explicit test/UI action to trigger a deliberate defensive break maneuver on Fighter B
   * at the current simulation time without pretending a missile launch occurred.
   */
  triggerDefensiveBreak(): void {
    if (this._config.mode === 'free') return
    this._config = { ...this._config, maneuverPreset: 'defensive-break' }
    this.aircraft.triggerDefensiveBreak(this.clock.simTime)
    this.events.emit('change', this._config)
  }

  // ---------------------------------------------------------------- configuration mutations

  setMode(mode: ScenarioMode): void {
    if (mode !== 'dogfight') {
      this.applyConfig({ mode })
      return
    }
    const usingUntouchedDefaultSpeeds =
      this._config.mode !== 'dogfight' &&
      this._config.launcherSpeed === SCENARIO_LIMITS.launcherSpeed.default &&
      this._config.targetSpeed === SCENARIO_LIMITS.targetSpeed.default
    this.applyConfig({
      mode,
      ...(this._config.distanceMeters > 1200 ? { distanceMeters: 800 } : {}),
      ...(usingUntouchedDefaultSpeeds
        ? { launcherSpeed: DOGFIGHT_ENTRY_SPEED_A, targetSpeed: DOGFIGHT_ENTRY_SPEED_B }
        : {})
    })
  }

  setAspect(aspect: EngagementAspect): void {
    this.applyConfig({ aspect })
  }

  setManeuverPreset(maneuverPreset: ManeuverPreset): void {
    this.applyConfig({ maneuverPreset })
  }

  setDistanceKm(distanceKm: number): void {
    this.applyConfig({ distanceMeters: distanceKm * 1000 })
  }

  setDistanceMeters(distanceMeters: number): void {
    this.applyConfig({ distanceMeters })
  }

  setLauncherSpeed(launcherSpeed: number): void {
    this.applyConfig({ launcherSpeed })
  }

  /** Disabled future scenarios cannot be selected through UI or this API. */
  setDogfightScenario(id: string): boolean {
    if (!isImplementedDogfightScenario(id)) return false
    if (id !== this._config.dogfightScenario) this.applyConfig({ dogfightScenario: id })
    return true
  }

  setTargetSpeed(targetSpeed: number): void {
    this.applyConfig({ targetSpeed })
  }

  setTargetAltitude(targetAltitude: number): void {
    this.applyConfig({ targetAltitude })
  }

  setSamPlatform(samPlatform: SamPlatformId): void {
    this.applyConfig({ samPlatform })
  }

  setDurationLimitSec(durationLimitSec: number): void {
    this.applyConfig({ durationLimitSec })
  }

  /**
   * Apply updated scenario settings and cleanly reset/reinitialize the scenario
   * at t = 0 so aircraft never unexpectedly teleport mid-flight.
   */
  applyConfig(partial: Partial<ScenarioConfig>): void {
    const prevPlatform = this._config.samPlatform
    const prevMode = this._config.mode
    this._config = sanitizeConfig({ ...this._config, ...partial })
    this._samLauncher = buildSamLauncherState(this._config)

    if (
      this._missile &&
      (this._config.mode !== prevMode || this._config.samPlatform !== prevPlatform)
    ) {
      this.syncMissileCategoryWithScenario(this._config.samPlatform !== prevPlatform)
    }

    this.initializeScenario(true)
  }

  /** Reset the current scenario back to its initial t = 0 READY configuration (including missile removal). */
  resetScenario(): void {
    this.initializeScenario(true)
  }

  // ---------------------------------------------------------------- focus / selection helpers

  /** Select either the Blue platform (Fighter A or SAM Launcher) or Red platform (Fighter B). */
  selectUnit(slot: AircraftId): void {
    this._focusMissileCamera = false
    if (this._config.mode === 'sam') {
      const nextFocus: SamCameraFocus = slot === 'fighter-a' ? 'launcher' : 'target'
      this.aircraft.select('fighter-b')
      if (nextFocus !== this._samCameraFocus) {
        this._samCameraFocus = nextFocus
        this.events.emit('focusChange', nextFocus)
      } else {
        this.events.emit('focusChange', nextFocus)
      }
    } else {
      this.aircraft.select(slot)
      this.events.emit('focusChange', this._samCameraFocus)
    }
  }

  /** Cycle camera focus between active scenario units (Tab key). */
  cycleFocus(): void {
    this._focusMissileCamera = false
    if (this._config.mode === 'sam') {
      this._samCameraFocus = this._samCameraFocus === 'launcher' ? 'target' : 'launcher'
      this.events.emit('focusChange', this._samCameraFocus)
    } else {
      this.aircraft.cycleSelected(1)
    }
  }

  // ---------------------------------------------------------------- live status

  getStatus(): ScenarioStatus {
    const cfg = this._config
    const samDef = getSamPlatformDefinition(cfg.samPlatform)
    const presetDef = getManeuverPresetDefinition(cfg.maneuverPreset)

    if (cfg.mode === 'free') {
      const a = this.aircraft.getInterpolatedState('fighter-a')
      const b = this.aircraft.getInterpolatedState('fighter-b')
      const dx = b.position.x - a.position.x
      const dy = b.position.y - a.position.y
      const dz = b.position.z - a.position.z
      return {
        mode: 'free',
        modeLabel: 'Free Flight',
        lifecycleState: this._lifecycleState,
        completionInfo: this._completionInfo,
        aspect: cfg.aspect,
        aspectLabel: formatAspectLabel(cfg.aspect),
        aspectAngleDeg: computeAspectAngleDeg(a.position, b.position, b.velocity),
        maneuverPreset: cfg.maneuverPreset,
        maneuverPresetLabel: 'Scripted Circuit',
        actualRangeMeters: Math.hypot(dx, dy, dz),
        horizontalRangeMeters: Math.hypot(dx, dz),
        configuredDistanceMeters: cfg.distanceMeters,
        launcherSpeed: a.groundSpeed,
        targetSpeed: b.groundSpeed,
        targetAltitude: b.position.y,
        durationLimitSec: cfg.durationLimitSec,
        launcherName: 'Fighter A',
        targetName: 'Fighter B',
        samPlatform: cfg.samPlatform,
        samPlatformName: samDef.name,
        engagementOutcome: this._engagementOutcome,
        engagementOutcomeInfo: this._engagementOutcomeInfo
      }
    }

    if (cfg.mode === 'dogfight') {
      const a = this.aircraft.getInterpolatedState('fighter-a')
      const b = this.aircraft.getInterpolatedState('fighter-b')
      const dx = b.position.x - a.position.x
      const dy = b.position.y - a.position.y
      const dz = b.position.z - a.position.z
      return {
        mode: 'dogfight',
        modeLabel: 'Dogfight (BFM)',
        lifecycleState: this._lifecycleState,
        completionInfo: this._completionInfo,
        aspect: cfg.aspect,
        aspectLabel: formatAspectLabel(cfg.aspect),
        aspectAngleDeg: computeAspectAngleDeg(a.position, b.position, b.velocity),
        maneuverPreset: cfg.maneuverPreset,
        maneuverPresetLabel: 'Dynamic BFM',
        actualRangeMeters: Math.hypot(dx, dy, dz),
        horizontalRangeMeters: Math.hypot(dx, dz),
        configuredDistanceMeters: cfg.distanceMeters,
        launcherSpeed: a.groundSpeed,
        targetSpeed: b.groundSpeed,
        targetAltitude: b.position.y,
        durationLimitSec: cfg.durationLimitSec,
        launcherName: 'Fighter A (Blue)',
        targetName: 'Fighter B (Red)',
        samPlatform: cfg.samPlatform,
        samPlatformName: samDef.name,
        engagementOutcome: this._engagementOutcome,
        engagementOutcomeInfo: this._engagementOutcomeInfo
      }
    }

    if (cfg.mode === 'aam') {
      const launcher = this.aircraft.getInterpolatedState('fighter-a')
      const target = this.aircraft.getInterpolatedState('fighter-b')
      const dx = target.position.x - launcher.position.x
      const dy = target.position.y - launcher.position.y
      const dz = target.position.z - launcher.position.z
      return {
        mode: 'aam',
        modeLabel: 'Air-to-Air (AAM)',
        lifecycleState: this._lifecycleState,
        completionInfo: this._completionInfo,
        aspect: cfg.aspect,
        aspectLabel: formatAspectLabel(cfg.aspect),
        aspectAngleDeg: computeAspectAngleDeg(launcher.position, target.position, target.velocity),
        maneuverPreset: cfg.maneuverPreset,
        maneuverPresetLabel: presetDef.label,
        actualRangeMeters: Math.hypot(dx, dy, dz),
        horizontalRangeMeters: Math.hypot(dx, dz),
        configuredDistanceMeters: cfg.distanceMeters,
        launcherSpeed: launcher.groundSpeed,
        targetSpeed: target.groundSpeed,
        targetAltitude: target.position.y,
        durationLimitSec: cfg.durationLimitSec,
        launcherName: 'Fighter A',
        targetName: 'Fighter B',
        samPlatform: cfg.samPlatform,
        samPlatformName: samDef.name,
        engagementOutcome: this._engagementOutcome,
        engagementOutcomeInfo: this._engagementOutcomeInfo
      }
    }

    // SAM mode
    const launcherPos = this._samLauncher.position
    const target = this.aircraft.getInterpolatedState('fighter-b')
    const dx = target.position.x - launcherPos.x
    const dy = target.position.y - launcherPos.y
    const dz = target.position.z - launcherPos.z
    return {
      mode: 'sam',
      modeLabel: 'Surface-to-Air (SAM)',
      lifecycleState: this._lifecycleState,
      completionInfo: this._completionInfo,
      aspect: cfg.aspect,
      aspectLabel: formatAspectLabel(cfg.aspect),
      aspectAngleDeg: computeAspectAngleDeg(launcherPos, target.position, target.velocity),
      maneuverPreset: cfg.maneuverPreset,
      maneuverPresetLabel: presetDef.label,
      actualRangeMeters: Math.hypot(dx, dy, dz),
      horizontalRangeMeters: Math.hypot(dx, dz),
      configuredDistanceMeters: cfg.distanceMeters,
      launcherSpeed: 0,
      targetSpeed: target.groundSpeed,
      targetAltitude: target.position.y,
      durationLimitSec: cfg.durationLimitSec,
      launcherName: samDef.name,
      targetName: 'Fighter B',
      samPlatform: cfg.samPlatform,
      samPlatformName: samDef.name,
      engagementOutcome: this._engagementOutcome,
      engagementOutcomeInfo: this._engagementOutcomeInfo
    }
  }

  // ---------------------------------------------------------------- internal helpers

  private syncMissileCategoryWithScenario(forcePlatformDefault = false): void {
    if (!this._missile) return
    const currentDef = this._missile.selectedDefinition
    if (this._config.mode === 'sam') {
      if (currentDef.category !== 'sam' || forcePlatformDefault) {
        const samMsl = getDefaultMissileForSamPlatform(this._config.samPlatform)
        this._missile.selectMissile(samMsl.id)
      }
    } else {
      if (currentDef.category !== 'aam') {
        const aamList = getMissilesByCategory('aam')
        const preferred = aamList.find((m) => m.id === DEFAULT_AAM_MISSILE_ID) ?? aamList[0]
        if (preferred) {
          this._missile.selectMissile(preferred.id)
        }
      }
    }
  }

  private computeCurrent3DRange(): number {
    if (this._config.mode === 'sam') {
      const l = this._samLauncher.position
      const t = this.aircraft.getState('fighter-b').position
      return Math.hypot(t.x - l.x, t.y - l.y, t.z - l.z)
    }
    const a = this.aircraft.getState('fighter-a').position
    const b = this.aircraft.getState('fighter-b').position
    return Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z)
  }

  private setLifecycleState(next: ScenarioLifecycleState): void {
    if (this._lifecycleState === next) return
    this._lifecycleState = next
    this.events.emit('lifecycleChange', next)
  }

  private initializeScenario(emitChange: boolean): void {
    const cfg = this._config
    this._completionInfo = null
    this._focusMissileCamera = false

    if (cfg.mode === 'free') {
      this._samLauncher = buildSamLauncherState(cfg)
      this.aircraft.useFreeFlightMode()
      this.clock.reset()
      this._missile?.reset()
      this.setLifecycleState('READY')
      if (emitChange) this.events.emit('change', cfg)
      return
    }

    const spawns = computeEngagementSpawns(cfg)
    this._samLauncher = buildSamLauncherState(cfg)
    this.aircraft.useEngagementSpawns(spawns)

    if (cfg.mode === 'sam') {
      this.aircraft.select('fighter-b')
    }

    this.clock.reset()
    this._missile?.reset()
    this.setLifecycleState('READY')
    if (emitChange) this.events.emit('change', cfg)
  }
}

/**
 * Compute angle (degrees, 0..180) between the target's 3D velocity vector and the
 * 3D line-of-sight vector from launcher to target:
 *  - Rear Aspect  : ~0°   (target moving away from launcher)
 *  - Side Aspect  : ~90°  (target moving perpendicular to LOS)
 *  - Front Aspect : ~180° (target approaching launcher)
 */
export function computeAspectAngleDeg(
  launcherPos: Readonly<Vec3>,
  targetPos: Readonly<Vec3>,
  targetVel: Readonly<Vec3>
): number {
  const lx = targetPos.x - launcherPos.x
  const ly = targetPos.y - launcherPos.y
  const lz = targetPos.z - launcherPos.z
  const losLen = Math.hypot(lx, ly, lz)
  const velLen = Math.hypot(targetVel.x, targetVel.y, targetVel.z)
  if (losLen < 1e-6 || velLen < 1e-6) return 0

  const cosTheta = clamp(
    (lx * targetVel.x + ly * targetVel.y + lz * targetVel.z) / (losLen * velLen),
    -1,
    1
  )
  return Math.acos(cosTheta) * RAD_TO_DEG
}

/**
 * Compute initial aircraft positions, headings, attitudes, and movement presets for AAM & SAM modes.
 */
export function computeEngagementSpawns(cfg: ScenarioConfig): EngagementSpawnSpec[] {
  const D = cfg.distanceMeters
  const targetSpeed = cfg.targetSpeed

  const targetBaseLabel =
    cfg.aspect === 'rear'
      ? 'Rear-Aspect Target'
      : cfg.aspect === 'side'
        ? 'Side-Aspect Crossing'
        : 'Front-Aspect Approach'

  if (cfg.mode === 'dogfight') {
    const targetAlt = cfg.targetAltitude
    const launcherSpeed = cfg.launcherSpeed
    const targetSpeed = cfg.targetSpeed

    // Authentic close combat merge separation: 500 to 1000m (default 800m if unconfigured or wide)
    const sepMeters =
      cfg.distanceMeters >= 500 && cfg.distanceMeters <= 1200
        ? clamp(cfg.distanceMeters, 500, 1000)
        : 800

    let posA: Vec3
    let posB: Vec3
    let headingA = 0
    let headingB = 0
    let pitchA = 0
    let pitchB = 0
    let rollA = 0
    let rollB = 0
    let labelA = 'Dogfight · Two-Circle Merge Flow'
    let labelB = 'Dogfight · Two-Circle Merge Flow'

    if (cfg.aspect === 'rear') {
      // Offensive perch: Fighter A trailing Fighter B at close combat range
      const perchDist = clamp(sepMeters, 500, 750)
      posA = { x: -20, y: Math.max(160, targetAlt - 25), z: perchDist * 0.5 }
      posB = { x: 20, y: targetAlt, z: -perchDist * 0.5 }
      headingA = 0
      headingB = 8.0 * DEG_TO_RAD
      pitchA = 0.5 * DEG_TO_RAD
      pitchB = 1.0 * DEG_TO_RAD
      rollA = 0
      rollB = 5.0 * DEG_TO_RAD
      labelA = 'Dogfight · Offensive Perch'
      labelB = 'Dogfight · Tactical Defender'
    } else if (cfg.aspect === 'side') {
      // Converging crossing merge entry at authentic close combat distance
      const halfZ = sepMeters * 0.4
      posA = { x: -sepMeters * 0.45, y: targetAlt, z: halfZ }
      posB = { x: sepMeters * 0.15, y: targetAlt + 15, z: -halfZ }
      headingA = 45 * DEG_TO_RAD
      headingB = 210 * DEG_TO_RAD
      pitchA = 0
      pitchB = 0
      rollA = 0
      rollB = 0
      labelA = 'Dogfight · Converging Merge'
      labelB = 'Dogfight · Converging Merge'
    } else {
      // Default: Head-on merge with realistic high-speed pass offset (70m total) and altitude split (15m)
      const halfZ = sepMeters * 0.5
      const lateralOffset = 35 // 70m total lateral separation for high-speed pass
      posA = { x: -lateralOffset, y: targetAlt, z: halfZ }
      posB = { x: lateralOffset, y: targetAlt + 15, z: -halfZ }
      headingA = 0
      // A slight converging-heading asymmetry makes equal-speed pilots respond
      // to a real angular difference instead of tracing perfectly mirrored circles.
      headingB = Math.PI - 4 * DEG_TO_RAD
      pitchA = 0
      pitchB = 0
      rollA = 0
      rollB = 0
      labelA = 'Dogfight · Two-Circle Merge Flow'
      labelB = 'Dogfight · Two-Circle Merge Flow'
    }

    return [
      {
        id: 'fighter-a',
        active: true,
        role: 'dogfight-a',
        isDogfight: true,
        dogfightScenario: cfg.dogfightScenario,
        maneuverPreset: cfg.maneuverPreset,
        initialPosition: posA,
        headingRad: headingA,
        speed: launcherSpeed,
        pitchRad: pitchA,
        rollRad: rollA,
        turnBiasSign: 1,
        maneuverLabel: labelA
      },
      {
        id: 'fighter-b',
        active: true,
        role: 'dogfight-b',
        isDogfight: true,
        dogfightScenario: cfg.dogfightScenario,
        maneuverPreset: cfg.maneuverPreset,
        initialPosition: posB,
        headingRad: headingB,
        speed: targetSpeed,
        pitchRad: pitchB,
        rollRad: rollB,
        turnBiasSign: 1,
        defensiveBreakTriggerSec: SCENARIO_LIMITS.defensiveBreakDefaultTriggerSec,
        maneuverLabel: labelB
      }
    ]
  }

  if (cfg.mode === 'aam') {
    const targetAlt = cfg.targetAltitude
    const maxVerticalOffset = Math.min(210, D * 0.14)
    const verticalOffset = clamp(D * 0.055, 25, maxVerticalOffset)
    const launcherAlt = Math.max(160, targetAlt - verticalOffset)
    const dy = targetAlt - launcherAlt

    const rHoriz = Math.sqrt(Math.max(0, D * D - dy * dy))

    let losAzimuthRad = 0
    let launcherHeadingRad = 0
    let targetHeadingRad = 0
    let targetPitchRad = 0
    let targetRollRad = 0
    let turnBiasSign: 1 | -1 = 1

    const bankScale = cfg.maneuverPreset === 'straight' ? 0.2 : 1.0

    if (cfg.aspect === 'rear') {
      losAzimuthRad = 7.0 * DEG_TO_RAD
      launcherHeadingRad = normalizeAnglePositive(losAzimuthRad - 3.5 * DEG_TO_RAD)
      targetHeadingRad = normalizeAnglePositive(losAzimuthRad + 10.5 * DEG_TO_RAD)
      targetPitchRad = 1.8 * DEG_TO_RAD * bankScale
      targetRollRad = 7.5 * DEG_TO_RAD * bankScale
      turnBiasSign = 1
    } else if (cfg.aspect === 'side') {
      losAzimuthRad = -12.0 * DEG_TO_RAD
      launcherHeadingRad = normalizeAnglePositive(-2.5 * DEG_TO_RAD)
      targetHeadingRad = normalizeAnglePositive(losAzimuthRad + 88.5 * DEG_TO_RAD)
      targetPitchRad = -1.2 * DEG_TO_RAD * bankScale
      targetRollRad = 11.0 * DEG_TO_RAD * bankScale
      turnBiasSign = 1
    } else {
      losAzimuthRad = 8.0 * DEG_TO_RAD
      launcherHeadingRad = normalizeAnglePositive(2.5 * DEG_TO_RAD)
      targetHeadingRad = normalizeAnglePositive(losAzimuthRad + Math.PI - 11.0 * DEG_TO_RAD)
      targetPitchRad = -1.6 * DEG_TO_RAD * bankScale
      targetRollRad = -8.5 * DEG_TO_RAD * bankScale
      turnBiasSign = -1
    }

    const dx = rHoriz * Math.sin(losAzimuthRad)
    const dz = -rHoriz * Math.cos(losAzimuthRad)

    const launcherPos: Vec3 = {
      x: -dx * 0.35,
      y: launcherAlt,
      z: -dz * 0.5
    }
    const targetPos: Vec3 = {
      x: launcherPos.x + dx,
      y: launcherPos.y + dy,
      z: launcherPos.z + dz
    }

    const launcherLabel =
      cfg.aspect === 'rear'
        ? 'Rear-Aspect Pursuit'
        : cfg.aspect === 'side'
          ? 'Side-Aspect Intercept'
          : 'Offset Head-On Intercept'

    return [
      {
        id: 'fighter-a',
        active: true,
        role: 'launcher',
        maneuverPreset: cfg.maneuverPreset,
        initialPosition: launcherPos,
        headingRad: launcherHeadingRad,
        speed: cfg.launcherSpeed,
        pitchRad: 0.8 * DEG_TO_RAD,
        rollRad: 2.5 * DEG_TO_RAD,
        turnBiasSign: 1,
        maneuverLabel: launcherLabel
      },
      {
        id: 'fighter-b',
        active: true,
        role: 'target',
        maneuverPreset: cfg.maneuverPreset,
        initialPosition: targetPos,
        headingRad: targetHeadingRad,
        speed: targetSpeed,
        pitchRad: targetPitchRad,
        rollRad: targetRollRad,
        turnBiasSign,
        defensiveBreakTriggerSec: SCENARIO_LIMITS.defensiveBreakDefaultTriggerSec,
        maneuverLabel: targetBaseLabel
      }
    ]
  }

  const effectiveAlt = Math.min(cfg.targetAltitude, D * 0.78)
  const rHoriz = Math.sqrt(Math.max(0, D * D - effectiveAlt * effectiveAlt))
  const elevLosRad = Math.asin(clamp(effectiveAlt / D, 0, 0.95))

  let losAzimuthRad = 0
  let targetHeadingRad = 0
  let targetPitchRad = 0
  let targetRollRad = 0
  let turnBiasSign: 1 | -1 = 1

  const samBankScale = cfg.maneuverPreset === 'straight' ? 0.2 : 1.0

  if (cfg.aspect === 'rear') {
    losAzimuthRad = 6.5 * DEG_TO_RAD
    targetHeadingRad = normalizeAnglePositive(losAzimuthRad + 9.0 * DEG_TO_RAD)
    targetPitchRad = clamp(elevLosRad * 0.35, 1.5 * DEG_TO_RAD, 8.0 * DEG_TO_RAD) * samBankScale
    targetRollRad = 7.0 * DEG_TO_RAD * samBankScale
    turnBiasSign = 1
  } else if (cfg.aspect === 'side') {
    losAzimuthRad = -11.5 * DEG_TO_RAD
    targetHeadingRad = normalizeAnglePositive(losAzimuthRad + 88.5 * DEG_TO_RAD)
    targetPitchRad = 0
    targetRollRad = 11.0 * DEG_TO_RAD * samBankScale
    turnBiasSign = 1
  } else {
    losAzimuthRad = 7.5 * DEG_TO_RAD
    targetHeadingRad = normalizeAnglePositive(losAzimuthRad + Math.PI - 9.5 * DEG_TO_RAD)
    targetPitchRad = -clamp(elevLosRad * 0.3, 1.0 * DEG_TO_RAD, 6.5 * DEG_TO_RAD) * samBankScale
    targetRollRad = -8.0 * DEG_TO_RAD * samBankScale
    turnBiasSign = -1
  }

  const dx = rHoriz * Math.sin(losAzimuthRad)
  const dz = -rHoriz * Math.cos(losAzimuthRad)

  return [
    {
      id: 'fighter-a',
      active: false,
      role: 'launcher',
      maneuverPreset: cfg.maneuverPreset,
      initialPosition: { x: 0, y: effectiveAlt, z: 0 },
      headingRad: 0,
      speed: 0,
      pitchRad: 0,
      rollRad: 0,
      maneuverLabel: 'Inactive (SAM Mode)'
    },
    {
      id: 'fighter-b',
      active: true,
      role: 'target',
      maneuverPreset: cfg.maneuverPreset,
      initialPosition: { x: dx, y: effectiveAlt, z: dz },
      headingRad: targetHeadingRad,
      speed: targetSpeed,
      pitchRad: targetPitchRad,
      rollRad: targetRollRad,
      turnBiasSign,
      defensiveBreakTriggerSec: SCENARIO_LIMITS.defensiveBreakDefaultTriggerSec,
      maneuverLabel: `SAM Target · ${targetBaseLabel}`
    }
  ]
}

function buildSamLauncherState(cfg: ScenarioConfig): SamLauncherState {
  const def = getSamPlatformDefinition(cfg.samPlatform)
  const headingRad = 0
  return {
    active: cfg.mode === 'sam',
    platformId: def.id,
    platformName: def.name,
    fullName: def.fullName,
    position: { x: 0, y: 0, z: 0 },
    velocity: { x: 0, y: 0, z: 0 },
    headingRad,
    pitchRad: 0,
    rollRad: 0,
    orientation: quatFromAttitude(headingRad, 0, 0)
  }
}

function sanitizeConfig(raw: ScenarioConfig): ScenarioConfig {
  const distanceMeters = clamp(
    Number.isFinite(raw.distanceMeters) ? raw.distanceMeters : SCENARIO_LIMITS.distanceMeters.default,
    SCENARIO_LIMITS.distanceMeters.min,
    SCENARIO_LIMITS.distanceMeters.max
  )
  const launcherSpeed = clamp(
    Number.isFinite(raw.launcherSpeed) ? raw.launcherSpeed : SCENARIO_LIMITS.launcherSpeed.default,
    SCENARIO_LIMITS.launcherSpeed.min,
    SCENARIO_LIMITS.launcherSpeed.max
  )
  const targetSpeed = clamp(
    Number.isFinite(raw.targetSpeed) ? raw.targetSpeed : SCENARIO_LIMITS.targetSpeed.default,
    SCENARIO_LIMITS.targetSpeed.min,
    SCENARIO_LIMITS.targetSpeed.max
  )
  const targetAltitude = clamp(
    Number.isFinite(raw.targetAltitude) ? raw.targetAltitude : SCENARIO_LIMITS.targetAltitude.default,
    SCENARIO_LIMITS.targetAltitude.min,
    SCENARIO_LIMITS.targetAltitude.max
  )
  const durationLimitSec = clamp(
    Number.isFinite(raw.durationLimitSec)
      ? raw.durationLimitSec
      : SCENARIO_LIMITS.durationLimitSec.default,
    SCENARIO_LIMITS.durationLimitSec.min,
    SCENARIO_LIMITS.durationLimitSec.max
  )
  const maneuverPreset: ManeuverPreset =
    raw.maneuverPreset === 'straight' ||
    raw.maneuverPreset === 'gentle' ||
    raw.maneuverPreset === 'evasive' ||
    raw.maneuverPreset === 'defensive-break'
      ? raw.maneuverPreset
      : 'gentle'

  return {
    dogfightScenario: isImplementedDogfightScenario(raw.dogfightScenario) ? raw.dogfightScenario : 'general',
    mode: raw.mode,
    aspect: raw.aspect,
    maneuverPreset,
    distanceMeters,
    launcherSpeed,
    targetSpeed,
    targetAltitude,
    samPlatform: raw.samPlatform,
    durationLimitSec
  }
}

function describeCompletionReason(
  reason: ScenarioCompletionReason,
  simTime: number,
  finalRangeMeters: number,
  missileState: MissileStateSnapshot | null
): { title: string; message: string } {
  const rangeKm = (finalRangeMeters / 1000).toFixed(2)
  const timeStr = `${simTime.toFixed(1)}s`
  switch (reason) {
    case 'MISSILE_EXPIRED': {
      const mslDistKm = missileState ? (missileState.distanceTraveledMeters / 1000).toFixed(2) : '0.00'
      const mslFlightStr = missileState ? `${missileState.elapsedFlightTimeSec.toFixed(1)}s` : timeStr
      return {
        title: 'Scenario Complete · MISSILE_EXPIRED',
        message: `Unguided missile flight reached its limit (${mslFlightStr}, ${mslDistKm} km traveled). Final positions preserved.`
      }
    }
    case 'TIME_LIMIT_REACHED':
      return {
        title: 'Scenario Complete · Duration Reached',
        message: `Demonstration window (${timeStr}) completed at ${rangeKm} km separation. Final aircraft positions preserved for inspection.`
      }
    case 'BOUNDARY_REACHED':
      return {
        title: 'Scenario Complete · Arena Boundary',
        message: `Separation reached ${rangeKm} km at T+${timeStr}. Final aircraft positions preserved for inspection.`
      }
    case 'USER_TERMINATED':
      return {
        title: 'Scenario Complete · Ended by User',
        message: `Engagement stopped at T+${timeStr} (${rangeKm} km separation). Press Restart to recreate the scenario.`
      }
    default:
      return {
        title: `Scenario Complete · ${reason}`,
        message: `Completed at T+${timeStr} (${rangeKm} km separation).`
      }
  }
}

function formatAspectLabel(aspect: EngagementAspect): string {
  switch (aspect) {
    case 'rear':
      return 'Rear Aspect'
    case 'side':
      return 'Side Aspect'
    case 'front':
      return 'Front Aspect'
  }
}

function normalizeAnglePositive(rad: number): number {
  return ((rad % TWO_PI) + TWO_PI) % TWO_PI
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v))
}
