import { DOGFIGHT_SCENARIOS, getDogfightScenario } from '../aircraft/DogfightScenarios'
import * as THREE from 'three'
import type { AircraftSystem } from '../aircraft/AircraftSystem'
import type { AircraftId, ManeuverPreset } from '../aircraft/types'
import type { CameraMode, CameraRig } from '../camera/CameraRig'
import { CONFIG } from '../config'
import type { FrameInfo } from '../core/FrameLoop'
import type { SimulationClock } from '../core/SimulationClock'
import type { ActionId, ActionRegistry } from '../input/ActionRegistry'
import {
  getCategoryGroupsByPlatform,
  getMissilesByCategory,
  getMissilesByCategoryGroup,
  WORKBOOK_CATALOG_METADATA
} from '../missile/definitions'
import type { MissileSystem } from '../missile/MissileSystem'
import type { MissileView } from '../missile/MissileView'
import { getMissileNoseUnitVector } from '../missile/TrackingFoundation'
import type {
  MissileCategory,
  MissileCategoryGroupId,
  MissileDefinition,
  MissileId,
  MissileMotorStatus,
  MissileTrackingState
} from '../missile/types'
import type { ScenarioController } from '../scenario/ScenarioController'
import {
  type EngagementAspect,
  MANEUVER_PRESETS,
  SAM_PLATFORMS,
  type SamPlatformId,
  SCENARIO_LIMITS,
  type ScenarioMode
} from '../scenario/types'
import { formatDistance, formatScale, formatSigned, formatSimTime } from './format'

export interface HudDeps {
  clock: SimulationClock
  camera: CameraRig
  aircraft: AircraftSystem
  missile: MissileSystem
  scenario: ScenarioController
  actions: ActionRegistry
  missileView?: MissileView
}

const ICON = {
  play: '<svg viewBox="0 0 24 24"><path d="M8 5.5v13l10.5-6.5z"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/></svg>',
  step: '<svg viewBox="0 0 24 24"><path d="M6 5.5v13L15 12zM16 5h2.5v14H16z"/></svg>',
  reset: '<svg viewBox="0 0 24 24"><path d="M12 5a7 7 0 1 1-6.6 4.7l1.9.6A5 5 0 1 0 12 7v3L7.5 6 12 2z"/></svg>',
  slower: '<svg viewBox="0 0 24 24"><path d="M11.5 6v12L3 12zM21 6v12l-8.5-6z"/></svg>',
  faster: '<svg viewBox="0 0 24 24"><path d="M12.5 6v12L21 12zM3 6v12l8.5-6z"/></svg>',
  home: '<svg viewBox="0 0 24 24"><path d="M12 3 3 10.5V21h6.5v-6h5v6H21V10.5z"/></svg>',
  help: '<svg viewBox="0 0 24 24"><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 16h-2v-2h2zm2.1-7.7-.9.9c-.7.7-1.2 1.3-1.2 2.8h-2v-.5c0-1.1.5-2.1 1.2-2.8l1.2-1.3A2 2 0 1 0 10 8H8a4 4 0 1 1 7.1 2.3z"/></svg>',
  logo: '<svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="16" cy="16" r="13" opacity=".35"/><circle cx="16" cy="16" r="7.5" opacity=".6"/><path d="M16 1v6M16 25v6M1 16h6M25 16h6"/><path d="M16 16 26 7" stroke-width="2.2" stroke-linecap="round"/><circle cx="16" cy="16" r="1.8" fill="currentColor" stroke="none"/></svg>'
} as const

/** DOM overlay: engagement scenario setup, missile controls & telemetry, simulation transport, aircraft telemetry, camera info and help. */
export class Hud {
  private readonly el: Record<string, HTMLElement> = {}
  private lastRefresh = 0
  private stepsAcc = 0
  private framesAcc = 0
  private readonly fwd = new THREE.Vector3()
  private readonly euler = new THREE.Euler(0, 0, 0, 'YXZ')
  private readonly camQuatInverse = new THREE.Quaternion()
  private readonly tmpVec3A = new THREE.Vector3()

  constructor(
    private readonly root: HTMLElement,
    private readonly deps: HudDeps
  ) {
    root.innerHTML = this.template()
    root.querySelectorAll<HTMLElement>('[id]').forEach((n) => (this.el[n.id] = n))
    this.bind()
    this.syncClockState()
    this.syncCameraMode()
    this.syncScenarioControls()
    this.syncMissileSelector()
    this.syncSelectedAircraft()
    this.syncSeekerVisualsButton()
    this.updateScenarioReadout()
    this.updateMissileReadout()
    this.updateAircraftReadout()
    this.updateCameraReadout()
    this.updateSeekerCameraOverlay()
  }

  toggleHelp(): void {
    this.el['hud-help'].classList.toggle('is-hidden')
  }

  /** Called every frame; DOM writes are throttled to CONFIG.hud.refreshHz (unless single-stepping). */
  update(info: FrameInfo, steps: number): void {
    this.stepsAcc += steps
    this.framesAcc++

    const { clock } = this.deps
    // α bar is cheap (transform only) – update every frame for smoothness.
    this.el['hud-alpha'].style.transform = `scaleX(${clock.alpha.toFixed(3)})`

    // Update real-time seeker overlay and visual toggles every frame
    this.updateSeekerCameraOverlay()
    this.syncSeekerVisualsButton()

    const forceImmediate = clock.paused && steps > 0
    if (!forceImmediate && info.now - this.lastRefresh < 1000 / CONFIG.hud.refreshHz) return
    this.lastRefresh = info.now

    this.el['hud-time'].textContent = formatSimTime(clock.simTime)
    this.el['hud-tick'].textContent = clock.tick.toLocaleString('en-US')
    this.el['hud-steps'].textContent = (this.stepsAcc / Math.max(1, this.framesAcc)).toFixed(2)
    this.el['hud-fps'].textContent = info.fps.toFixed(0)
    this.el['hud-dropped'].textContent = `${clock.droppedTime.toFixed(3)} s`
    this.stepsAcc = 0
    this.framesAcc = 0

    this.updateScenarioReadout()
    this.updateMissileReadout()
    this.updateAircraftReadout()
    this.updateCameraReadout()
  }

  // ------------------------------------------------------------------ internals

  private bind(): void {
    const { actions, clock, camera, aircraft, missile, scenario } = this.deps

    this.root.querySelectorAll<HTMLButtonElement>('button[data-action]').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => e.preventDefault())
      btn.addEventListener('click', () => actions.run(btn.dataset.action as ActionId))
      const def = actions.get(btn.dataset.action as ActionId)
      if (def) btn.title = `${def.label}  [${def.keyHint}]`
    })

    this.root.querySelectorAll<HTMLButtonElement>('button[data-mode]').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => e.preventDefault())
      btn.addEventListener('click', () => camera.setMode(btn.dataset.mode as CameraMode))
    })

    this.root.querySelectorAll<HTMLButtonElement>('button[data-aircraft]').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => e.preventDefault())
      btn.addEventListener('click', () => scenario.selectUnit(btn.dataset.aircraft as AircraftId))
    })

    // Scenario mode buttons (Free Flight / AAM / SAM)
    this.root.querySelectorAll<HTMLButtonElement>('button[data-scenario-mode]').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => e.preventDefault())
      btn.addEventListener('click', () => {
        scenario.setMode(btn.dataset.scenarioMode as ScenarioMode)
      })
    })

    this.el['input-dogfight-scenario'].addEventListener('change', () => {
      const input = this.el['input-dogfight-scenario'] as HTMLSelectElement
      scenario.setDogfightScenario(input.value)
      this.syncScenarioControls()
    })

    // Engagement aspect buttons (Rear / Side / Front)
    this.root.querySelectorAll<HTMLButtonElement>('button[data-scenario-aspect]').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => e.preventDefault())
      btn.addEventListener('click', () => {
        const aspect = btn.dataset.scenarioAspect as EngagementAspect
        const nextMode = scenario.config.mode === 'free' ? 'aam' : scenario.config.mode
        scenario.applyConfig({ mode: nextMode, aspect })
      })
    })

    // Aircraft movement preset buttons (Straight / Gentle / Evasive / Break)
    this.root.querySelectorAll<HTMLButtonElement>('button[data-maneuver-preset]').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => e.preventDefault())
      btn.addEventListener('click', () => {
        const maneuverPreset = btn.dataset.maneuverPreset as ManeuverPreset
        const nextMode = scenario.config.mode === 'free' ? 'aam' : scenario.config.mode
        scenario.applyConfig({ mode: nextMode, maneuverPreset })
      })
    })

    // SAM platform buttons (SPYDER / FB-10 / IRIS-T SLM / NASAMS)
    this.root.querySelectorAll<HTMLButtonElement>('button[data-sam-platform]').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => e.preventDefault())
      btn.addEventListener('click', () => {
        scenario.setSamPlatform(btn.dataset.samPlatform as SamPlatformId)
      })
    })

    // Sliders
    const distInput = this.el['input-scen-distance'] as HTMLInputElement
    const launcherSpdInput = this.el['input-scen-launcher-speed'] as HTMLInputElement | undefined
    const spdInput = this.el['input-scen-speed'] as HTMLInputElement
    const altInput = this.el['input-scen-altitude'] as HTMLInputElement

    distInput.addEventListener('input', () => {
      this.el['val-scen-distance'].textContent = `${Number(distInput.value).toFixed(1)} km`
    })
    distInput.addEventListener('change', () => this.applyFormScenario())

    if (launcherSpdInput) {
      launcherSpdInput.addEventListener('input', () => {
        this.el['val-scen-launcher-speed'].textContent = `${Number(launcherSpdInput.value).toFixed(0)} m/s`
      })
      launcherSpdInput.addEventListener('change', () => this.applyFormScenario())
    }

    spdInput.addEventListener('input', () => {
      this.el['val-scen-speed'].textContent = `${Number(spdInput.value).toFixed(0)} m/s`
    })
    spdInput.addEventListener('change', () => this.applyFormScenario())

    altInput.addEventListener('input', () => {
      this.el['val-scen-altitude'].textContent = `${Number(altInput.value).toFixed(0)} m`
    })
    altInput.addEventListener('change', () => this.applyFormScenario())

    const applyBtn = this.el['btn-scen-apply'] as HTMLButtonElement
    applyBtn.addEventListener('pointerdown', (e) => e.preventDefault())
    applyBtn.addEventListener('click', () => this.applyFormScenario())

    const breakBtn = this.el['btn-scen-break'] as HTMLButtonElement
    breakBtn.addEventListener('pointerdown', (e) => e.preventDefault())
    breakBtn.addEventListener('click', () => {
      if (scenario.config.mode === 'free') {
        scenario.applyConfig({ mode: 'aam', maneuverPreset: 'defensive-break' })
      } else {
        scenario.triggerDefensiveBreak()
      }
    })

    const endBtn = this.el['btn-scen-end'] as HTMLButtonElement
    endBtn.addEventListener('pointerdown', (e) => e.preventDefault())
    endBtn.addEventListener('click', () => scenario.terminateScenario())

    const bannerRestartBtn = this.el['btn-banner-restart'] as HTMLButtonElement
    bannerRestartBtn.addEventListener('pointerdown', (e) => e.preventDefault())
    bannerRestartBtn.addEventListener('click', () => scenario.resetScenario())

    // Focus camera on in-flight missile button
    const focusMslBtn = this.el['btn-focus-missile'] as HTMLButtonElement
    focusMslBtn.addEventListener('pointerdown', (e) => e.preventDefault())
    focusMslBtn.addEventListener('click', () => {
      scenario.setFocusMissileCamera(!scenario.focusMissileCamera)
    })

    // Missile Launch Platform filter buttons (AAM / SAM)
    this.root.querySelectorAll<HTMLButtonElement>('button[data-msl-platform]').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => e.preventDefault())
      btn.addEventListener('click', () => {
        const plat = btn.dataset.mslPlatform as MissileCategory
        if (plat === 'sam' && scenario.config.mode !== 'sam') {
          scenario.setMode('sam')
        } else if (plat === 'aam' && scenario.config.mode === 'sam') {
          scenario.setMode('aam')
        }
      })
    })

    // Missile dropdown selector + Prev / Next cycle buttons
    const mslSelect = this.el['select-missile-profile'] as HTMLSelectElement
    mslSelect.addEventListener('change', () => {
      scenario.selectMissile(mslSelect.value as MissileId)
    })

    const prevMslBtn = this.el['btn-msl-prev'] as HTMLButtonElement
    prevMslBtn.addEventListener('pointerdown', (e) => e.preventDefault())
    prevMslBtn.addEventListener('click', () => this.stepMissileInActiveGroup(-1))

    const nextMslBtn = this.el['btn-msl-next'] as HTMLButtonElement
    nextMslBtn.addEventListener('pointerdown', (e) => e.preventDefault())
    nextMslBtn.addEventListener('click', () => this.stepMissileInActiveGroup(1))

    // Seeker visualization & camera shortcut buttons
    const toggleVisBtn = this.el['btn-toggle-seeker-vis'] as HTMLButtonElement | undefined
    if (toggleVisBtn) {
      toggleVisBtn.addEventListener('pointerdown', (e) => e.preventDefault())
      toggleVisBtn.addEventListener('click', () => {
        actions.run('toggleSeekerVisuals')
        this.syncSeekerVisualsButton()
      })
    }

    const switchSeekerBtn = this.el['btn-switch-seeker-cam'] as HTMLButtonElement | undefined
    if (switchSeekerBtn) {
      switchSeekerBtn.addEventListener('pointerdown', (e) => e.preventDefault())
      switchSeekerBtn.addEventListener('click', () => {
        camera.setMode('seeker')
      })
    }

    const switchMissileBtn = this.el['btn-switch-missile-cam'] as HTMLButtonElement | undefined
    if (switchMissileBtn) {
      switchMissileBtn.addEventListener('pointerdown', (e) => e.preventDefault())
      switchMissileBtn.addEventListener('click', () => {
        camera.toggleMissileCamera()
      })
    }

    clock.events.on('pause', () => this.syncClockState())
    clock.events.on('resume', () => this.syncClockState())
    clock.events.on('timeScale', () => this.syncClockState())
    clock.events.on('reset', () => {
      this.el['hud-time'].textContent = formatSimTime(0)
      this.el['hud-tick'].textContent = '0'
      this.updateScenarioReadout()
      this.updateMissileReadout()
      this.updateAircraftReadout()
      this.updateCameraReadout()
    })

    camera.events.on('mode', () => {
      this.syncCameraMode()
      this.updateCameraReadout()
    })

    aircraft.events.on('select', () => {
      this.syncSelectedAircraft()
      this.updateAircraftReadout()
      this.updateCameraReadout()
    })

    missile.events.on('selectMissile', () => {
      this.syncMissileSelector()
      this.updateMissileReadout()
      this.updateSeekerCameraOverlay()
    })
    missile.events.on('launch', () => {
      this.updateMissileReadout()
      this.updateScenarioReadout()
      this.updateSeekerCameraOverlay()
    })
    missile.events.on('expired', () => {
      this.updateMissileReadout()
      this.updateScenarioReadout()
      this.updateSeekerCameraOverlay()
    })
    missile.events.on('reset', () => {
      this.updateMissileReadout()
      this.updateSeekerCameraOverlay()
    })

    scenario.events.on('change', () => {
      this.syncScenarioControls()
      this.syncMissileSelector()
      this.syncSelectedAircraft()
      this.updateScenarioReadout()
      this.updateMissileReadout()
      this.updateAircraftReadout()
      this.updateCameraReadout()
    })

    scenario.events.on('lifecycleChange', () => {
      this.updateScenarioReadout()
      this.updateMissileReadout()
    })

    scenario.events.on('focusChange', () => {
      this.syncSelectedAircraft()
      this.updateMissileReadout()
      this.updateCameraReadout()
    })
  }

  private applyFormScenario(): void {
    const distInput = this.el['input-scen-distance'] as HTMLInputElement
    const launcherSpdInput = this.el['input-scen-launcher-speed'] as HTMLInputElement | undefined
    const spdInput = this.el['input-scen-speed'] as HTMLInputElement
    const altInput = this.el['input-scen-altitude'] as HTMLInputElement

    this.deps.scenario.applyConfig({
      distanceMeters: Number(distInput.value) * 1000,
      launcherSpeed: launcherSpdInput ? Number(launcherSpdInput.value) : undefined,
      targetSpeed: Number(spdInput.value),
      targetAltitude: Number(altInput.value)
    })
  }

  private syncClockState(): void {
    const { clock } = this.deps
    const state = clock.paused ? 'paused' : 'running'
    this.el['hud-status'].dataset.state = state
    this.el['hud-status-label'].textContent = state.toUpperCase()
    this.el['btn-play'].dataset.state = state
    this.el['btn-play'].innerHTML = clock.paused ? ICON.play : ICON.pause
    this.el['btn-step'].toggleAttribute('disabled', !clock.paused)
    document.body.classList.toggle('is-paused', clock.paused)
    const scale = formatScale(clock.timeScale)
    this.el['hud-scale'].textContent = scale
    this.el['hud-scale-big'].textContent = scale
  }

  private syncCameraMode(): void {
    const mode = this.deps.camera.mode
    this.el['hud-cam-mode'].textContent = mode.toUpperCase()
    this.el['btn-cam-orbit'].classList.toggle('is-active', mode === 'orbit')
    this.el['btn-cam-free'].classList.toggle('is-active', mode === 'free')
    this.el['btn-cam-follow'].classList.toggle('is-active', mode === 'follow')
    this.el['btn-cam-chase'].classList.toggle('is-active', mode === 'chase')
    this.el['btn-cam-seeker']?.classList.toggle('is-active', mode === 'seeker')
    this.el['btn-cam-missile']?.classList.toggle('is-active', mode === 'missile')
    this.el['btn-switch-seeker-cam']?.classList.toggle('is-active', mode === 'seeker')
    this.el['btn-switch-missile-cam']?.classList.toggle('is-active', mode === 'missile')
    this.el['hud-cam-extra-label'].textContent =
      mode === 'free' ? 'Speed' : mode === 'seeker' || mode === 'missile' ? 'Gimbal' : 'Range'
    this.root.dataset.cameraMode = mode
    this.updateSeekerCameraOverlay()
  }

  private syncSeekerVisualsButton(): void {
    const isVis = this.deps.missileView?.seekerVisualizer.enabled ?? true
    this.el['btn-toggle-seeker-vis']?.classList.toggle('is-active', isVis)
  }

  private syncScenarioControls(): void {
    const cfg = this.deps.scenario.config

    this.root.querySelectorAll<HTMLButtonElement>('button[data-scenario-mode]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.scenarioMode === cfg.mode)
    })

    this.root.querySelectorAll<HTMLButtonElement>('button[data-scenario-aspect]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.scenarioAspect === cfg.aspect)
    })

    this.root.querySelectorAll<HTMLButtonElement>('button[data-maneuver-preset]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.maneuverPreset === cfg.maneuverPreset)
    })

    this.root.querySelectorAll<HTMLButtonElement>('button[data-sam-platform]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.samPlatform === cfg.samPlatform)
    })

    this.el['hud-dogfight-scenario-row'].classList.toggle('is-hidden', cfg.mode !== 'dogfight')
    ;(this.el['input-dogfight-scenario'] as HTMLSelectElement).value = cfg.dogfightScenario

    this.el['hud-sam-group'].classList.toggle('is-hidden', cfg.mode !== 'sam')
    if (this.el['hud-launcher-speed-row']) {
      this.el['hud-launcher-speed-row'].classList.toggle('is-hidden', cfg.mode === 'sam')
    }
    this.el['hud-engagement-params'].classList.toggle('is-dimmed', cfg.mode === 'free')

    const distKm = cfg.distanceMeters / 1000
    const distInput = this.el['input-scen-distance'] as HTMLInputElement
    const launcherSpdInput = this.el['input-scen-launcher-speed'] as HTMLInputElement | undefined
    const spdInput = this.el['input-scen-speed'] as HTMLInputElement
    const altInput = this.el['input-scen-altitude'] as HTMLInputElement

    distInput.value = distKm.toFixed(1)
    if (launcherSpdInput) {
      launcherSpdInput.value = cfg.launcherSpeed.toFixed(0)
    }
    spdInput.value = cfg.targetSpeed.toFixed(0)
    altInput.value = cfg.targetAltitude.toFixed(0)

    this.el['val-scen-distance'].textContent = `${distKm.toFixed(1)} km`
    if (this.el['val-scen-launcher-speed']) {
      this.el['val-scen-launcher-speed'].textContent = `${cfg.launcherSpeed.toFixed(0)} m/s`
    }
    this.el['val-scen-speed'].textContent = `${cfg.targetSpeed.toFixed(0)} m/s`
    this.el['val-scen-altitude'].textContent = `${cfg.targetAltitude.toFixed(0)} m`
  }

  private stepMissileInActiveGroup(delta: -1 | 1): void {
    const { missile, scenario } = this.deps
    const selectedDef = missile.selectedDefinition
    const activeGroup =
      selectedDef.categoryGroupId ??
      (scenario.config.mode === 'sam' ? 'sam-ir' : 'aam-ir-all')
    const groupList = getMissilesByCategoryGroup(activeGroup)
    if (groupList.length === 0) return
    const idx = groupList.findIndex((m) => m.id === selectedDef.id)
    const nextIdx = idx < 0 ? 0 : (idx + delta + groupList.length) % groupList.length
    scenario.selectMissile(groupList[nextIdx].id)
  }

  private syncMissileSelector(): void {
    const { missile, scenario } = this.deps
    const platform: MissileCategory = scenario.config.mode === 'sam' ? 'sam' : 'aam'
    const selectedId = missile.selectedMissileId
    const selectedDef = missile.selectedDefinition

    // 1. Platform toggle buttons (AAM vs SAM)
    this.root.querySelectorAll<HTMLButtonElement>('button[data-msl-platform]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.mslPlatform === platform)
    })

    // 2. Guidance category group tabs for the active platform
    const groups = getCategoryGroupsByPlatform(platform)
    const activeGroupId: MissileCategoryGroupId =
      selectedDef.category === platform && selectedDef.categoryGroupId
        ? selectedDef.categoryGroupId
        : groups[0].id

    const catContainer = this.el['hud-msl-cat-groups']
    catContainer.className = `seg ${groups.length === 6 ? 'seg--3' : 'seg--5'}`
    catContainer.innerHTML = groups
      .map((g) => {
        const count = WORKBOOK_CATALOG_METADATA.countsByCategoryGroup[g.id] ?? 0
        return `<button class="seg__btn${g.id === activeGroupId ? ' is-active' : ''}" data-msl-group="${g.id}" title="${g.worksheetName} (${count} missiles) — ${g.description}">${g.shortLabel} <small>${count}</small></button>`
      })
      .join('')

    catContainer.querySelectorAll<HTMLButtonElement>('button[data-msl-group]').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => e.preventDefault())
      btn.addEventListener('click', () => {
        scenario.selectMissileCategoryGroup(btn.dataset.mslGroup as MissileCategoryGroupId)
      })
    })

    // 3. Individual Missile <select> dropdown for the active category group
    let available = getMissilesByCategoryGroup(activeGroupId)
    if (available.length === 0) {
      available = getMissilesByCategory(platform)
    }
    const selectEl = this.el['select-missile-profile'] as HTMLSelectElement
    selectEl.innerHTML = available
      .map((m) => {
        const label = m.disambiguatedName ?? m.name
        return `<option value="${m.id}"${m.id === selectedId ? ' selected' : ''}>${label}</option>`
      })
      .join('')
    if (available.some((m) => m.id === selectedId)) {
      selectEl.value = selectedId
    }

    // 4. Only display motor stages supported by the selected missile
    const hasSustainer = selectedDef.stages.some(
      (s) => s.name === 'SUSTAIN' && s.burnDurationSec > 0
    )
    const hasBoost = selectedDef.stages.some((s) => s.name === 'BOOST' && s.burnDurationSec > 0)
    const hasDelay = selectedDef.ignitionDelaySec > 0
    this.el['pill-motor-delay'].classList.toggle('is-hidden', !hasDelay)
    this.el['pill-motor-boost'].classList.toggle('is-hidden', !hasBoost)
    this.el['pill-motor-sustain'].classList.toggle('is-hidden', !hasSustainer)

    // 5. Populate Source Specifications card (distinct from live telemetry)
    this.renderSourceSpecifications(selectedDef)
  }

  private renderSourceSpecifications(def: MissileDefinition): void {
    const prof = def.profile
    this.el['hud-msl-name'].textContent = def.disambiguatedName ?? def.name

    const rawGuid = prof?.identity.rawGuidanceType ?? def.guidanceClassification
    const sheetInfo = prof
      ? `${prof.identity.worksheetName} [Col ${prof.identity.columnLetter}]`
      : def.provenanceSummary
    this.el['hud-msl-provenance'].textContent = `${rawGuid} · ${sheetInfo}`

    // Capability badges
    const caps: string[] = []
    if (prof) {
      const c = prof.identity.capabilities
      if (prof.identity.irAspectCapability === 'all-aspect') caps.push('ALL-ASPECT')
      else if (prof.identity.irAspectCapability === 'rear-aspect') caps.push('REAR-ASPECT')
      if (c.irccm) caps.push(`IRCCM${prof.seekerAndGuidance.irccmType ? ` (${prof.seekerAndGuidance.irccmType})` : ''}`)
      if (c.dualModeSeeker) caps.push('DUAL IR+OPTICAL')
      if (c.inertialGuidance) caps.push('IOG')
      if (c.gnss) caps.push('GNSS')
      if (c.datalink) caps.push(c.canDatalinkReconnect ? 'DL (RECONNECT)' : 'DL')
      if (c.thrustVectoring) caps.push('TVC')
      if (c.loft) caps.push('LOFT')
      if (c.orientingPhase) caps.push('ORIENTING')
      if (c.unpoweredDart) caps.push('UNPOWERED DART')
    }
    this.el['hud-msl-caps'].innerHTML =
      caps.length > 0
        ? caps.map((tag) => `<span class="cap-tag">${tag}</span>`).join('')
        : '<span class="cap-tag cap-tag--dim">STANDARD</span>'

    // Source Specification Grid
    this.el['hud-msl-spec-mass'].textContent = `${def.initialMassKg.toFixed(1)} / ${def.dryMassKg.toFixed(1)} kg`

    if (def.stages.length === 0) {
      this.el['hud-msl-spec-thrust'].textContent = `Unpowered (${def.startSpeedMps ?? 0} m/s)`
      this.el['hud-msl-spec-burn'].textContent = '0.0s (Dart)'
    } else if (def.stages.length === 1) {
      const s0 = def.stages[0]
      this.el['hud-msl-spec-thrust'].textContent = `1-Stg · ${(s0.thrustNewtons / 1000).toFixed(1)} kN`
      this.el['hud-msl-spec-burn'].textContent = `${s0.burnDurationSec.toFixed(2)}s${def.ignitionDelaySec > 0 ? ` (+${def.ignitionDelaySec}s dly)` : ''}`
    } else {
      const s0 = def.stages[0]
      const s1 = def.stages[1]
      this.el['hud-msl-spec-thrust'].textContent = `${(s0.thrustNewtons / 1000).toFixed(1)} / ${(s1.thrustNewtons / 1000).toFixed(1)} kN`
      const gapNote =
        s1.startDelayAfterPrevSec && s1.startDelayAfterPrevSec > 0
          ? ` (+${s1.startDelayAfterPrevSec.toFixed(1)}s gap)`
          : ''
      this.el['hud-msl-spec-burn'].textContent = `${s0.burnDurationSec.toFixed(2)}s + ${s1.burnDurationSec.toFixed(2)}s${gapNote}`
    }

    const maxG = prof?.flight.maxGLoad
    const cxk = def.aerodynamics.dragCoefficientMultiplier
    this.el['hud-msl-spec-gload'].textContent = `${maxG !== null && maxG !== undefined ? `${maxG} G` : '–'} · CxK ${cxk}`

    const calMm = prof?.physical.calibreMm ?? Math.round(def.aerodynamics.caliberMeters * 1000)
    this.el['hud-msl-spec-dim'].textContent = `${calMm} mm · ${def.aerodynamics.lengthMeters.toFixed(2)} m`

    const proxRange = prof?.fuzeAndWarhead.hasProximityFuze
      ? `${prof.fuzeAndWarhead.proximityFuzeRangeMeters ?? 0}m Prox`
      : 'Impact'
    const rangeKm = prof?.flight.flightRangeLimitKm
    this.el['hud-msl-spec-fuze'].textContent = `${proxRange} · ${rangeKm !== null && rangeKm !== undefined ? `${rangeKm} km` : `${def.maxFlightTimeSec}s`}`

    // Source Seeker / Tracking Adapter specs (preserving null as '–')
    const adapter = this.deps.missile.trackingAdapter
    const fovStr =
      adapter.fieldOfViewDeg !== null
        ? `${adapter.fieldOfViewDeg}°`
        : adapter.guidanceFovDeg !== null
          ? `${adapter.guidanceFovDeg}° (G)`
          : '–'
    const gimStr = adapter.gimbalLimitDeg !== null ? `${adapter.gimbalLimitDeg}°` : '–'
    this.el['hud-msl-spec-fov-gim'].textContent = `${fovStr} / ${gimStr}`

    const preLockStr =
      adapter.maxLockAngleBeforeLaunchDeg !== null
        ? `${adapter.maxLockAngleBeforeLaunchDeg}°`
        : '–'
    const irccmStr = adapter.irccmType ?? (adapter.irccm ? 'Yes' : '–')
    if (this.el['hud-msl-spec-prelock-irccm']) {
      this.el['hud-msl-spec-prelock-irccm'].textContent = `${preLockStr} · ${irccmStr}`
    }

    const trkStr = adapter.trackRateDegPerSec !== null ? `${adapter.trackRateDegPerSec}°/s` : '–'
    const pnStr =
      adapter.proportionalNavigationMultiplier !== null
        ? `PN×${adapter.proportionalNavigationMultiplier}`
        : 'PN –'
    this.el['hud-msl-spec-trk-pn'].textContent = `${trkStr} · ${pnStr}`

    const memStr = adapter.gimbalMemorySec !== null ? `${adapter.gimbalMemorySec}s` : '–'
    const brkStr = adapter.maxBreakLockTimeSec !== null ? `${adapter.maxBreakLockTimeSec}s` : '–'
    const dlyStr =
      adapter.guidanceStartDelaySec !== null ? `${adapter.guidanceStartDelaySec}s` : '–'
    this.el['hud-msl-spec-mem-dly'].textContent = `${memStr}/${brkStr} · dly ${dlyStr}`
  }

  private syncSelectedAircraft(): void {
    const { aircraft, scenario } = this.deps
    const cfg = scenario.config
    const id = aircraft.selectedId
    const def = aircraft.selectedDefinition

    const isSam = cfg.mode === 'sam'
    const mslFocus = scenario.focusMissileCamera
    const blueActive = !mslFocus && (isSam ? scenario.samCameraFocus === 'launcher' : id === 'fighter-a')
    const redActive = !mslFocus && (isSam ? scenario.samCameraFocus === 'target' : id === 'fighter-b')

    const blueLabel = isSam ? `SAM (${scenario.samLauncher.platformName})` : 'Fighter A'

    this.el['label-select-a'].textContent = blueLabel
    this.el['label-transport-a'].textContent = blueLabel

    this.el['btn-select-a'].classList.toggle('is-active', blueActive)
    this.el['btn-select-b'].classList.toggle('is-active', redActive)
    this.el['btn-transport-ac-a'].classList.toggle('is-active', blueActive)
    this.el['btn-transport-ac-b'].classList.toggle('is-active', redActive)

    this.el['hud-aircraft'].dataset.team = def.team
    this.el['hud-ac-team'].textContent = def.team.toUpperCase()
    this.el['hud-ac-team'].dataset.team = def.team
    this.el['hud-ac-name'].textContent = def.name
    this.el['hud-ac-callsign'].textContent = `${def.callsign} · ${def.airframe}`
  }

  private updateScenarioReadout(): void {
    const status = this.deps.scenario.getStatus()
    this.el['hud-scen-mode-badge'].textContent =
      status.mode === 'free'
        ? 'FREE FLIGHT'
        : status.mode === 'dogfight'
          ? 'DOGFIGHT'
          : status.mode.toUpperCase()
    this.el['hud-scen-lifecycle'].textContent = status.lifecycleState
    this.el['hud-scen-lifecycle'].dataset.lifecycle = status.lifecycleState

    const outcomeBadge = this.el['hud-scen-outcome-badge']
    if (outcomeBadge) {
      if (status.engagementOutcome === 'IMPACT') {
        outcomeBadge.classList.remove('is-hidden')
        outcomeBadge.textContent = 'IMPACT'
        outcomeBadge.style.background = 'rgba(239, 68, 68, 0.25)'
        outcomeBadge.style.color = '#f87171'
        outcomeBadge.style.borderColor = 'rgba(239, 68, 68, 0.6)'
      } else if (status.engagementOutcome === 'MISS') {
        outcomeBadge.classList.remove('is-hidden')
        outcomeBadge.textContent = 'MISS'
        outcomeBadge.style.background = 'rgba(245, 158, 11, 0.25)'
        outcomeBadge.style.color = '#fbbf24'
        outcomeBadge.style.borderColor = 'rgba(245, 158, 11, 0.6)'
      } else {
        outcomeBadge.classList.add('is-hidden')
      }
    }

    this.el['hud-scen-mode'].textContent = status.modeLabel
    this.el['hud-scen-state'].textContent =
      status.engagementOutcome !== 'NONE'
        ? `${status.lifecycleState} (${status.engagementOutcome})`
        : status.lifecycleState
    this.el['hud-scen-aspect'].textContent =
      status.mode === 'free'
        ? 'Scripted Circuit'
        : status.mode === 'dogfight'
          ? `Tactical Entry (${status.aspectAngleDeg.toFixed(0)}°)`
          : `${status.aspectLabel} (${status.aspectAngleDeg.toFixed(0)}°)`
    this.el['hud-scen-preset'].textContent =
      status.mode === 'dogfight' ? getDogfightScenario(this.deps.scenario.config.dogfightScenario).label : status.maneuverPresetLabel
    this.el['hud-scen-range'].textContent = formatRangeKm(status.actualRangeMeters)
    this.el['hud-scen-launcher'].textContent = status.launcherName

    // Non-intrusive completion / impact banner
    const banner = this.el['hud-completion-banner']
    const bannerChip = this.el['hud-banner-chip']
    const hasImpact = status.engagementOutcome === 'IMPACT'
    const isComplete = status.lifecycleState === 'COMPLETE' && status.completionInfo !== null

    if (hasImpact && this.deps.clock.paused) {
      banner.classList.remove('is-hidden')
      if (bannerChip) {
        bannerChip.textContent = 'IMPACT'
        bannerChip.dataset.lifecycle = 'COMPLETE'
        bannerChip.style.background = 'rgba(239, 68, 68, 0.35)'
        bannerChip.style.color = '#fca5a5'
        bannerChip.style.borderColor = 'rgba(239, 68, 68, 0.8)'
      }
      this.el['hud-banner-title'].textContent = 'IMPACT CONFIRMED'
      this.el['hud-banner-msg'].textContent =
        status.engagementOutcomeInfo?.message ??
        'Target impact confirmed. Simulation paused. Resume [Space] to continue flight.'
    } else if (isComplete && status.completionInfo) {
      banner.classList.remove('is-hidden')
      if (bannerChip) {
        bannerChip.textContent = 'COMPLETE'
        bannerChip.dataset.lifecycle = 'COMPLETE'
        bannerChip.style.background = ''
        bannerChip.style.color = ''
        bannerChip.style.borderColor = ''
      }
      this.el['hud-banner-title'].textContent = status.completionInfo.title
      this.el['hud-banner-msg'].textContent = status.completionInfo.message
    } else {
      banner.classList.add('is-hidden')
    }
  }

  private updateMissileReadout(): void {
    const { missile, scenario } = this.deps
    const state = missile.interpolatedState

    this.el['hud-msl-lifecycle'].textContent = state.lifecycleStatus
    this.el['hud-msl-lifecycle'].dataset.mslState = state.lifecycleStatus

    // Highlight active motor stage pill
    const motorMap: Record<MissileMotorStatus, string | null> = {
      ATTACHED: null,
      IGNITION_DELAY: 'pill-motor-delay',
      BOOST: 'pill-motor-boost',
      SUSTAIN: 'pill-motor-sustain',
      COASTING: 'pill-motor-coast',
      EXPIRED: 'pill-motor-expired'
    }
    const activePillId = motorMap[state.motorStatus]
    for (const pid of [
      'pill-motor-delay',
      'pill-motor-boost',
      'pill-motor-sustain',
      'pill-motor-coast',
      'pill-motor-expired'
    ]) {
      this.el[pid].classList.toggle('is-active', pid === activePillId)
    }

    this.el['hud-msl-speed'].textContent = `${state.speed.toFixed(0)} m/s (M${state.mach.toFixed(2)})`
    this.el['hud-msl-time'].textContent = `${state.elapsedFlightTimeSec.toFixed(2)} s`
    this.el['hud-msl-stage'].textContent = state.currentStageLabel
    this.el['hud-msl-burn'].textContent = `${state.remainingTotalBurnSec.toFixed(2)} s`
    this.el['hud-msl-mass'].textContent = `${state.currentMassKg.toFixed(1)} kg`
    this.el['hud-msl-prop'].textContent = `${state.remainingPropellantKg.toFixed(1)} kg`
    this.el['hud-msl-dist'].textContent =
      state.distanceTraveledMeters >= 1000
        ? `${(state.distanceTraveledMeters / 1000).toFixed(2)} km`
        : `${state.distanceTraveledMeters.toFixed(0)} m`
    this.el['hud-msl-alt'].textContent = `${state.altitude.toFixed(0)} m`

    const launchBtn = this.el['btn-launch-missile'] as HTMLButtonElement
    const isScenarioComplete = scenario.lifecycleState === 'COMPLETE'
    launchBtn.toggleAttribute('disabled', isScenarioComplete)
    launchBtn.textContent =
      state.lifecycleStatus === 'ATTACHED' ? 'Launch Missile [L]' : 'Re-Launch Missile [L]'

    const focusBtn = this.el['btn-focus-missile'] as HTMLButtonElement
    focusBtn.toggleAttribute('disabled', !missile.isLaunched)
    focusBtn.classList.toggle('is-active', scenario.focusMissileCamera && missile.isLaunched)

    // Phase 4B.1 Live Geometric Seeker & Target Tracking Readout
    const trk = missile.trackingSnapshot ?? state.tracking
    if (trk) {
      const trkMap: Record<MissileTrackingState, string> = {
        SEARCHING: 'pill-trk-searching',
        ACQUIRING: 'pill-trk-acquiring',
        TRACKING: 'pill-trk-tracking',
        TRACK_LOST: 'pill-trk-lost',
        REACQUIRING: 'pill-trk-reacquiring'
      }
      const activeTrkPill = trkMap[trk.trackingState]
      for (const pid of [
        'pill-trk-searching',
        'pill-trk-acquiring',
        'pill-trk-tracking',
        'pill-trk-lost',
        'pill-trk-reacquiring'
      ]) {
        this.el[pid].classList.toggle('is-active', pid === activeTrkPill)
      }

      // Separate Timing & Control Concepts
      this.el['hud-trk-warmup'].textContent =
        trk.seekerWarmUpStatus === 'NOT_APPLICABLE'
          ? 'Warm-Up: N/A'
          : trk.seekerWarmUpStatus === 'WARM_READY'
            ? `Warm: Ready (${trk.seekerWarmUpRequiredSec ?? 0}s)`
            : `Warm: ${trk.seekerWarmUpElapsedSec.toFixed(1)}/${trk.seekerWarmUpRequiredSec ?? 0}s`

      this.el['hud-trk-guid-gate'].textContent =
        trk.guidanceActivationStatus === 'PRE_LAUNCH'
          ? `Guid Dly: ${trk.guidanceStartDelaySec ?? 0}s (Pre)`
          : trk.guidanceActivationStatus === 'GUIDANCE_START_DELAY'
            ? `Guid Dly: ${trk.guidanceStartDelayRemainingSec.toFixed(2)}s`
            : trk.guidanceActivationStatus === 'GUIDANCE_WINDOW_ACTIVE'
              ? `Guid Gate: Open (${trk.guidanceDurationRemainingSec !== null ? `${trk.guidanceDurationRemainingSec.toFixed(1)}s` : 'Active'})`
              : 'Guid Gate: Expired'

      const guid = state.guidance ?? missile.guidanceSnapshot
      this.el['hud-trk-ctrl-mode'].textContent = trk.steeringActive
        ? `Ctrl: Steering (${guid?.guidancePhase ?? 'PN'})`
        : guid && guid.status !== 'DISABLED'
          ? `Ctrl: ${guid.status === 'PRE_GUIDANCE_DELAY' ? 'Pre-Guid' : guid.status === 'TRACK_LOST_COAST' ? 'Coast' : 'Standby'}`
          : 'Ctrl: Off (Unguided)'
      if (this.el['hud-guid-law']) {
        this.el['hud-guid-law'].textContent = guid ? guid.guidanceLaw : 'Unguided'
      }
      if (this.el['hud-guid-phase']) {
        this.el['hud-guid-phase'].textContent = guid ? guid.guidancePhase : 'DIRECT'
      }
      if (this.el['hud-guid-cmd-g']) {
        this.el['hud-guid-cmd-g'].textContent = guid ? `${guid.commandedG.toFixed(1)} G` : '0.0 G'
      }
      if (this.el['hud-guid-act-g']) {
        this.el['hud-guid-act-g'].textContent = guid
          ? `${guid.actualG.toFixed(1)} G / ${guid.availableG.toFixed(1)} G`
          : '0.0 G'
      }
      if (this.el['hud-guid-sat']) {
        if (guid?.isSaturated) {
          this.el['hud-guid-sat'].textContent = 'SATURATED'
          this.el['hud-guid-sat'].style.color = '#ef4444'
        } else {
          this.el['hud-guid-sat'].textContent = 'NOMINAL'
          this.el['hud-guid-sat'].style.color = ''
        }
      }
      if (this.el['hud-msl-g']) {
        this.el['hud-msl-g'].textContent = guid
          ? `${guid.actualG.toFixed(1)} G / ${guid.maxRatedG.toFixed(0)} G`
          : '0.0 G'
      }
      if (this.el['hud-msl-guid-status']) {
        this.el['hud-msl-guid-status'].textContent = guid ? guid.status : 'DISABLED'
      }

      const kin = trk.kinematics
      if (kin) {
        this.el['hud-trk-range'].textContent =
          kin.rangeMeters >= 1000
            ? `${(kin.rangeMeters / 1000).toFixed(2)} km`
            : `${kin.rangeMeters.toFixed(0)} m`
        this.el['hud-trk-closing'].textContent = `${formatSigned(kin.closingSpeedMps, 0)} m/s`
        const preLockNote =
          trk.isPreLaunchLockRestricted && trk.effectivePreLaunchLockAngleDeg !== null
            ? ` (Pre ${trk.effectivePreLaunchLockAngleDeg.toFixed(0)}°)`
            : ''
        this.el['hud-trk-boresight'].textContent = `${kin.boresightOffAxisDeg.toFixed(1)}° / ${trk.effectiveGimbalLimitDeg.toFixed(0)}°${preLockNote}`
        if (this.el['hud-trk-prelock']) {
          this.el['hud-trk-prelock'].textContent =
            trk.effectivePreLaunchLockAngleDeg !== null
              ? trk.isPreLaunchLockRestricted
                ? trk.withinPreLaunchLockAngle
                  ? `Within Gate (≤${trk.effectivePreLaunchLockAngleDeg.toFixed(0)}°)`
                  : `BLOCKED (>${trk.effectivePreLaunchLockAngleDeg.toFixed(0)}°)`
                : `Lifted (${trk.effectivePreLaunchLockAngleDeg.toFixed(0)}° Pre)`
              : 'Unrestricted'
          this.el['hud-trk-prelock'].style.color =
            trk.isPreLaunchLockRestricted && !trk.withinPreLaunchLockAngle ? 'var(--warn)' : ''
        }
        this.el['hud-trk-los-rate'].textContent = `${kin.losAngularRateDegPerSec.toFixed(2)}°/s`
        this.el['hud-trk-error'].textContent = `${trk.seekerTrackingErrorDeg.toFixed(1)}° / ${trk.effectiveFovHalfAngleDeg.toFixed(1)}°`
        this.el['hud-trk-status-note'].textContent =
          trk.trackingState === 'TRACKING'
            ? 'Locked (Geometric)'
            : trk.trackingState === 'TRACK_LOST' || trk.trackingState === 'REACQUIRING'
              ? `Lost ${trk.timeSinceTrackLostSec.toFixed(2)}s${trk.inGimbalMemoryWindow ? ' (Mem)' : ''}`
              : trk.trackingState === 'ACQUIRING'
                ? `Acq ${(trk.acquisitionProgress01 * 100).toFixed(0)}%`
                : 'Searching'
      } else {
        this.el['hud-trk-range'].textContent = '–'
        this.el['hud-trk-closing'].textContent = '–'
        this.el['hud-trk-boresight'].textContent = '–'
        if (this.el['hud-trk-prelock']) {
          this.el['hud-trk-prelock'].textContent = '–'
          this.el['hud-trk-prelock'].style.color = ''
        }
        this.el['hud-trk-los-rate'].textContent = '–'
        this.el['hud-trk-error'].textContent = '–'
        this.el['hud-trk-status-note'].textContent = trk.trackingState
      }
    }
  }

  private updateAircraftReadout(): void {
    const state = this.deps.aircraft.selectedInterpolatedState
    const east = state.position.x
    const north = -state.position.z
    const alt = state.position.y

    const headingDeg = (THREE.MathUtils.radToDeg(state.headingRad) + 360) % 360
    const pitchDeg = THREE.MathUtils.radToDeg(state.pitchRad)
    const rollDeg = THREE.MathUtils.radToDeg(state.rollRad)

    const gText = state.loadFactorG ? ` · ${state.loadFactorG.toFixed(1)}G` : ''
    const turnRateDeg = Math.abs(THREE.MathUtils.radToDeg(state.yawRateRadPerSec ?? 0))
    const turnText = turnRateDeg > 0.5 ? ` · ${turnRateDeg.toFixed(0)}°/s` : ''
    const rText =
      state.turnRadiusMeters && Number.isFinite(state.turnRadiusMeters) && state.turnRadiusMeters < 10000
        ? ` (R ${state.turnRadiusMeters.toFixed(0)}m)`
        : ''

    this.el['hud-ac-phase'].textContent = `${state.maneuverLabel}${gText}${turnText}${rText}`
    this.el['hud-ac-pos'].textContent = `E ${formatSigned(east, 0)} m · N ${formatSigned(north, 0)} m`
    this.el['hud-ac-alt'].textContent = `${alt.toFixed(0)} m`
    this.el['hud-ac-spd'].textContent = `${state.groundSpeed.toFixed(0)} m/s`
    this.el['hud-ac-hdg'].textContent = `${headingDeg.toFixed(0).padStart(3, '0')}°`
    this.el['hud-ac-pitch'].textContent = `${formatSigned(pitchDeg, 1)}°`
    this.el['hud-ac-roll'].textContent = `${formatSigned(rollDeg, 1)}°`
  }

  private updateCameraReadout(): void {
    const { camera } = this.deps
    const cam = camera.camera
    const p = cam.position
    cam.getWorldDirection(this.fwd)
    this.euler.setFromQuaternion(cam.quaternion, 'YXZ')
    const heading = (THREE.MathUtils.radToDeg(Math.atan2(this.fwd.x, -this.fwd.z)) + 360) % 360
    const pitch = THREE.MathUtils.radToDeg(Math.asin(THREE.MathUtils.clamp(this.fwd.y, -1, 1)))

    this.el['hud-cam-e'].textContent = formatDistance(p.x)
    this.el['hud-cam-n'].textContent = formatDistance(-p.z)
    this.el['hud-cam-alt'].textContent = formatDistance(p.y)
    this.el['hud-cam-hdg'].textContent = `${heading.toFixed(0).padStart(3, '0')}°`
    this.el['hud-cam-pitch'].textContent = `${formatSigned(pitch, 1)}°`
    this.el['hud-cam-extra'].textContent =
      camera.mode === 'free'
        ? `${camera.free.currentSpeed.toFixed(0)} / ${camera.free.speed.toFixed(0)} m/s`
        : camera.mode === 'seeker'
          ? `${(this.deps.missile.trackingSnapshot?.effectiveGimbalLimitDeg ?? 0).toFixed(0)}°`
          : camera.mode === 'missile'
            ? 'Nose POV'
            : formatDistance(camera.activeRange)
  }

  private updateSeekerCameraOverlay(): void {
    const overlay = this.el['hud-seeker-cam-overlay']
    if (!overlay) return

    const isSeeker = this.deps.camera.mode === 'seeker'
    overlay.style.display = isSeeker ? 'flex' : 'none'
    overlay.classList.toggle('is-hidden', !isSeeker)
    if (!isSeeker) return

    const { missile, aircraft, camera } = this.deps
    const state = missile.interpolatedState
    const trk = missile.trackingSnapshot ?? state.tracking
    if (!trk) return

    const tan20 = Math.tan(THREE.MathUtils.degToRad(20))

    // 1. Normal Seeker FOV Circle (Instantaneous optical capture cone)
    const fovCircle = this.el['seeker-svg-fov'] as unknown as SVGCircleElement | undefined
    const fovLabel = this.el['seeker-svg-fov-label'] as unknown as SVGTextElement | undefined
    if (typeof trk.seekerFovDeg === 'number') {
      const fovHalfAngleDeg = trk.seekerFovDeg * 0.5
      const fovRadius = (Math.tan(THREE.MathUtils.degToRad(fovHalfAngleDeg)) / tan20) * 300
      if (fovCircle) {
        fovCircle.style.display = ''
        fovCircle.setAttribute('r', fovRadius.toFixed(1))
      }
      if (fovLabel) {
        // Floating label hidden from center reticle per Phase 4B.3.1 uncluttered design
        fovLabel.style.display = 'none'
        fovLabel.setAttribute('y', (300 - fovRadius - 6).toFixed(1))
        fovLabel.textContent = `FOV ${trk.seekerFovDeg.toFixed(1)}°`
      }
      if (this.el['seeker-readout-fov']) {
        this.el['seeker-readout-fov'].textContent = `${trk.seekerFovDeg.toFixed(1)}°`
      }
    } else {
      if (fovCircle) fovCircle.style.display = 'none'
      if (fovLabel) fovLabel.style.display = 'none'
      if (this.el['seeker-readout-fov']) {
        this.el['seeker-readout-fov'].textContent = 'FOV: Unavailable'
      }
    }

    // 1b. Configured Tracking Gate Circle (Narrower IRCCM / tracking gate when modeled)
    const gateCircle = this.el['seeker-svg-gate'] as unknown as SVGCircleElement | undefined
    const gateLabel = this.el['seeker-svg-gate-label'] as unknown as SVGTextElement | undefined
    if (typeof trk.gateWidthDeg === 'number') {
      const gateHalfAngleDeg = trk.gateWidthDeg * 0.5
      const gateRadius = (Math.tan(THREE.MathUtils.degToRad(gateHalfAngleDeg)) / tan20) * 300
      if (gateCircle) {
        gateCircle.style.display = ''
        gateCircle.setAttribute('r', gateRadius.toFixed(1))
      }
      if (gateLabel) {
        // Floating label hidden from center reticle per Phase 4B.3.1 uncluttered design
        gateLabel.style.display = 'none'
        gateLabel.setAttribute('y', (300 + gateRadius + 14).toFixed(1))
        gateLabel.textContent = `GATE ${trk.gateWidthDeg.toFixed(2)}°`
      }
      if (this.el['seeker-readout-gate']) {
        this.el['seeker-readout-gate'].textContent = `${trk.gateWidthDeg.toFixed(2)}°`
      }
    } else {
      if (gateCircle) gateCircle.style.display = 'none'
      if (gateLabel) gateLabel.style.display = 'none'
      if (this.el['seeker-readout-gate']) {
        this.el['seeker-readout-gate'].textContent = 'N/A'
      }
    }

    // 1c. 2D Angular Comparison Indicator (Concentric circles in Seeker HUD panel)
    const cmpFovCircle = this.el['seeker-cmp-fov-circle'] as unknown as SVGCircleElement | undefined
    const cmpGateCircle = this.el['seeker-cmp-gate-circle'] as unknown as SVGCircleElement | undefined
    const cmpFovVal = this.el['seeker-cmp-fov-val']
    const cmpGateVal = this.el['seeker-cmp-gate-val']
    const cmpRatio = this.el['seeker-cmp-ratio']

    if (typeof trk.seekerFovDeg === 'number') {
      const baseR = 38
      if (cmpFovCircle) {
        cmpFovCircle.style.display = ''
        cmpFovCircle.setAttribute('r', baseR.toString())
      }
      if (cmpFovVal) cmpFovVal.textContent = `${trk.seekerFovDeg.toFixed(1)}°`

      if (typeof trk.gateWidthDeg === 'number') {
        const ratio = trk.gateWidthDeg / trk.seekerFovDeg
        const gateR = Math.max(4, Math.min(baseR, baseR * ratio))
        if (cmpGateCircle) {
          cmpGateCircle.style.display = ''
          cmpGateCircle.setAttribute('r', gateR.toFixed(1))
        }
        if (cmpGateVal) cmpGateVal.textContent = `${trk.gateWidthDeg.toFixed(2)}°`
        if (cmpRatio) cmpRatio.textContent = `${(ratio * 100).toFixed(0)}% (${ratio.toFixed(2)}×)`
      } else {
        if (cmpGateCircle) cmpGateCircle.style.display = 'none'
        if (cmpGateVal) cmpGateVal.textContent = 'N/A'
        if (cmpRatio) cmpRatio.textContent = 'N/A'
      }
    } else {
      if (cmpFovCircle) cmpFovCircle.style.display = 'none'
      if (cmpGateCircle) cmpGateCircle.style.display = 'none'
      if (cmpFovVal) cmpFovVal.textContent = 'Unavailable'
      if (cmpGateVal) cmpGateVal.textContent = 'N/A'
      if (cmpRatio) cmpRatio.textContent = 'N/A'
    }

    // 2. Physical Gimbal Limit Circle
    const gimDeg = trk.effectiveGimbalLimitDeg
    const gimRadius = (Math.tan(THREE.MathUtils.degToRad(gimDeg)) / tan20) * 300
    const gimCircle = this.el['seeker-svg-gimbal'] as unknown as SVGCircleElement | undefined
    const gimLabel = this.el['seeker-svg-gimbal-label'] as unknown as SVGTextElement | undefined
    if (gimCircle) gimCircle.setAttribute('r', gimRadius.toFixed(1))
    if (gimLabel) {
      gimLabel.setAttribute('y', Math.max(16, 300 - gimRadius + 14).toFixed(1))
      gimLabel.textContent = `GIMBAL LIMIT ${gimDeg.toFixed(0)}°`
    }

    // 3. Pre-Launch Lock Limit Circle
    const preLockDeg = trk.effectivePreLaunchLockAngleDeg
    const preLockCircle = this.el['seeker-svg-prelock'] as unknown as SVGCircleElement | undefined
    const preLockLabel = this.el['seeker-svg-prelock-label'] as unknown as SVGTextElement | undefined
    if (preLockCircle && preLockLabel) {
      if (trk.isPreLaunchLockRestricted && preLockDeg !== null) {
        const preRadius = (Math.tan(THREE.MathUtils.degToRad(preLockDeg)) / tan20) * 300
        preLockCircle.style.display = ''
        preLockLabel.style.display = ''
        preLockCircle.setAttribute('r', preRadius.toFixed(1))
        preLockLabel.setAttribute('y', Math.max(30, 300 - preRadius + 14).toFixed(1))
        preLockLabel.textContent = `PRE-LAUNCH LOCK ${preLockDeg.toFixed(0)}°`
        preLockCircle.setAttribute('stroke', trk.withinPreLaunchLockAngle ? '#f59e0b' : '#ef4444')
      } else {
        preLockCircle.style.display = 'none'
        preLockLabel.style.display = 'none'
      }
    }

    // 4. Missile Forward Boresight (Nose marker)
    const nose = getMissileNoseUnitVector(state.orientation)
    this.camQuatInverse.copy(camera.camera.quaternion).invert()
    this.tmpVec3A.set(nose.x, nose.y, nose.z).applyQuaternion(this.camQuatInverse)

    const noseG = this.el['seeker-svg-boresight'] as unknown as SVGGElement | undefined
    if (noseG) {
      const fwdDist = -this.tmpVec3A.z
      if (fwdDist > 0.05) {
        noseG.style.display = ''
        const nx = (this.tmpVec3A.x / (fwdDist * tan20)) * 300
        const ny = (this.tmpVec3A.y / (fwdDist * tan20)) * 300
        const sx = Math.min(580, Math.max(20, 300 + nx))
        const sy = Math.min(580, Math.max(20, 300 - ny))
        noseG.setAttribute('transform', `translate(${(sx - 300).toFixed(1)}, ${(sy - 300).toFixed(1)})`)
      } else {
        noseG.style.display = 'none'
      }
    }

    // 5. Target LOS Marker (Fighter B) - Diamond marker removed per Seeker Cam refinement to keep 3D aircraft model unobstructed
    const tgtG = this.el['seeker-svg-target'] as unknown as SVGGElement | undefined
    if (tgtG) {
      tgtG.style.display = 'none'
    }
    const tgtName = this.el['seeker-svg-tgt-name']
    const tgtRange = this.el['seeker-svg-tgt-range']
    const tgtClosure = this.el['seeker-svg-tgt-closure']
    if (tgtName) tgtName.style.display = 'none'
    if (tgtRange) tgtRange.style.display = 'none'
    if (tgtClosure) tgtClosure.style.display = 'none'

    // 6. Readout Box
    const kin = trk.kinematics
    if (this.el['seeker-readout-target']) {
      this.el['seeker-readout-target'].textContent = aircraft.getDefinition('fighter-b')?.name ?? 'Fighter B'
    }
    if (this.el['seeker-readout-state']) {
      this.el['seeker-readout-state'].textContent = `${trk.trackingState} (${trk.isLocked ? 'LOCKED' : 'NO LOCK'})`
    }
    if (this.el['seeker-readout-gimbal']) this.el['seeker-readout-gimbal'].textContent = `${trk.effectiveGimbalLimitDeg.toFixed(1)}°`
    if (this.el['seeker-readout-prelock']) {
      this.el['seeker-readout-prelock'].textContent =
        trk.effectivePreLaunchLockAngleDeg !== null
          ? `${trk.effectivePreLaunchLockAngleDeg.toFixed(0)}° (${trk.isPreLaunchLockRestricted ? (trk.withinPreLaunchLockAngle ? 'WITHIN' : 'BLOCKED') : 'LIFTED'})`
          : 'UNCONSTRAINED'
    }
    if (this.el['seeker-readout-boresight']) {
      this.el['seeker-readout-boresight'].textContent = kin ? `${kin.boresightOffAxisDeg.toFixed(1)}°` : '–'
    }
    if (this.el['seeker-readout-error']) {
      this.el['seeker-readout-error'].textContent = `${trk.seekerTrackingErrorDeg.toFixed(2)}°`
    }
    if (this.el['seeker-readout-los-rate']) {
      this.el['seeker-readout-los-rate'].textContent = kin ? `${kin.losAngularRateDegPerSec.toFixed(2)}°/s` : '–'
    }
    if (this.el['seeker-readout-range']) {
      this.el['seeker-readout-range'].textContent = kin ? formatRangeKm(kin.rangeMeters) : '–'
    }
    if (this.el['seeker-readout-closure']) {
      this.el['seeker-readout-closure'].textContent = kin ? `${formatSigned(kin.closingSpeedMps, 0)} m/s` : '–'
    }
    if (this.el['seeker-readout-irccm']) {
      this.el['seeker-readout-irccm'].textContent =
        trk.countermeasureDebug?.hasIrccmCapability
          ? `${trk.countermeasureDebug.irccmType ?? 'ACTIVE'}`
          : 'NONE'
    }

    const guid = state.guidance ?? missile.guidanceSnapshot
    if (this.el['seeker-readout-guid-law']) {
      this.el['seeker-readout-guid-law'].textContent = guid ? guid.guidanceLaw : 'UNGUIDED'
    }
    if (this.el['seeker-readout-cmd-g']) {
      this.el['seeker-readout-cmd-g'].textContent = guid ? `${guid.commandedG.toFixed(1)} G` : '0.0 G'
    }
    if (this.el['seeker-readout-act-g']) {
      this.el['seeker-readout-act-g'].textContent = guid
        ? `${guid.actualG.toFixed(1)} G / ${guid.availableG.toFixed(1)} G`
        : '0.0 G'
    }
    if (this.el['seeker-readout-sat']) {
      if (guid?.isSaturated) {
        this.el['seeker-readout-sat'].textContent = 'SATURATED'
        this.el['seeker-readout-sat'].style.color = '#ef4444'
      } else {
        this.el['seeker-readout-sat'].textContent = 'NOMINAL'
        this.el['seeker-readout-sat'].style.color = '#34d399'
      }
    }
  }

  private template(): string {
    const { clock, actions } = this.deps
    const v = (window as unknown as { tacview?: { versions?: { electron: string; chrome: string } } }).tacview?.versions
    const build = v
      ? `Electron ${v.electron} · Chromium ${v.chrome.split('.')[0]} · three r${THREE.REVISION}`
      : `Browser preview · three r${THREE.REVISION}`

    const helpRows = actions
      .all()
      .map((a) => `<li><span>${a.label}</span><kbd>${a.keyHint}</kbd></li>`)
      .join('')

    const presetButtons = MANEUVER_PRESETS.map(
      (p) =>
        `<button class="seg__btn${p.id === 'gentle' ? ' is-active' : ''}" id="btn-preset-${p.id}" data-maneuver-preset="${p.id}" title="${p.description}">${p.shortLabel}</button>`
    ).join('')

    const samButtons = SAM_PLATFORMS.map(
      (p) =>
        `<button class="seg__btn" id="btn-sam-${p.id}" data-sam-platform="${p.id}">${p.name}</button>`
    ).join('')

    return /* html */ `
      <header class="panel brand" id="hud-brand">
        <div class="brand__mark">${ICON.logo}</div>
        <div class="brand__text">
          <div class="brand__title">MISSILE <span>TACVIEW</span></div>
          <div class="brand__sub">Technical Demonstrator · Phase 4B.4 (${WORKBOOK_CATALOG_METADATA.totalMissiles} Missiles)</div>
        </div>
      </header>

      <aside class="panel completion-banner is-hidden" id="hud-completion-banner" role="status" aria-live="polite">
        <div class="completion-banner__body">
          <span class="chip chip--lifecycle" id="hud-banner-chip" data-lifecycle="COMPLETE">COMPLETE</span>
          <div class="completion-banner__text">
            <div class="completion-banner__title" id="hud-banner-title">Scenario Complete</div>
            <div class="completion-banner__msg" id="hud-banner-msg">Final positions preserved for inspection.</div>
          </div>
        </div>
        <button class="btn-banner-restart" id="btn-banner-restart" type="button">Restart Scenario</button>
      </aside>

      <!-- Phase 4B.1.1 Seeker Camera Overlay -->
      <div class="seeker-cam-overlay is-hidden" id="hud-seeker-cam-overlay" style="display: none;" aria-label="Seeker view camera overlay">
        <aside class="seeker-cam-banner">
          <div class="seeker-cam-banner__title">GEOMETRIC SEEKER DEBUG VIEW</div>
          <div class="seeker-cam-banner__subtitle">Phase 4B.1.1 — Not Physical IR/Radar · Unit Cones &amp; Reticle</div>
        </aside>

        <svg class="seeker-cam-svg" viewBox="0 0 600 600" id="seeker-svg-root" xmlns="http://www.w3.org/2000/svg">
          <!-- Center reticle crosshairs & dot -->
          <line x1="288" y1="300" x2="312" y2="300" stroke="#34d399" stroke-width="1.2" opacity="0.7"/>
          <line x1="300" y1="288" x2="300" y2="312" stroke="#34d399" stroke-width="1.2" opacity="0.7"/>
          <circle cx="300" cy="300" r="2.5" fill="#34d399"/>

          <!-- Seeker FOV circle (Green, clear outer boundary, minimal transparent fill) -->
          <circle id="seeker-svg-fov" cx="300" cy="300" r="26" fill="rgba(34, 197, 94, 0.04)" stroke="#22c55e" stroke-width="1.8" stroke-dasharray="5 3"/>
          <text id="seeker-svg-fov-label" x="300" y="270" text-anchor="middle" fill="#22c55e" class="seeker-svg-label" style="display: none;">FOV 3.6°</text>

          <!-- Configured Tracking Gate circle (Amber, distinct fine dashed inner boundary, minimal fill) -->
          <circle id="seeker-svg-gate" cx="300" cy="300" r="10" fill="rgba(245, 158, 11, 0.06)" stroke="#f59e0b" stroke-width="1.8" stroke-dasharray="2 2" style="display: none;"/>
          <text id="seeker-svg-gate-label" x="300" y="318" text-anchor="middle" fill="#f59e0b" class="seeker-svg-label" style="display: none;">GATE 0.75°</text>

          <!-- Pre-launch lock angle circle (if restricted) -->
          <circle id="seeker-svg-prelock" cx="300" cy="300" r="200" fill="none" stroke="#f59e0b" stroke-width="1.2" stroke-dasharray="8 4" opacity="0.8"/>
          <text id="seeker-svg-prelock-label" x="300" y="96" text-anchor="middle" fill="#f59e0b" class="seeker-svg-label">PRE-LAUNCH LOCK LIMIT 40°</text>

          <!-- Physical Gimbal limit circle -->
          <circle id="seeker-svg-gimbal" cx="300" cy="300" r="240" fill="none" stroke="#ef4444" stroke-width="1.4" stroke-dasharray="10 5" opacity="0.6"/>
          <text id="seeker-svg-gimbal-label" x="300" y="56" text-anchor="middle" fill="#ef4444" class="seeker-svg-label">GIMBAL LIMIT 45°</text>

          <!-- Missile Forward Boresight Marker (crosshair showing missile longitudinal nose heading) -->
          <g id="seeker-svg-boresight">
            <circle cx="300" cy="300" r="7" fill="none" stroke="#38bdf8" stroke-width="1.5"/>
            <line x1="300" y1="290" x2="300" y2="310" stroke="#38bdf8" stroke-width="1.2"/>
            <line x1="290" y1="300" x2="310" y2="300" stroke="#38bdf8" stroke-width="1.2"/>
            <text x="312" y="296" fill="#38bdf8" class="seeker-svg-label">NOSE</text>
          </g>

          <!-- Target Line-Of-Sight Marker (Diamond marker removed to keep 3D target aircraft visible and unobstructed) -->
          <g id="seeker-svg-target" style="display: none;">
            <text id="seeker-svg-tgt-name" x="318" y="295" fill="#e2e8f0" class="seeker-svg-target-title" style="display: none;">TGT: FIGHTER B</text>
            <text id="seeker-svg-tgt-range" x="318" y="308" fill="#94a3b8" class="seeker-svg-target-data" style="display: none;">RNG 4.82 km</text>
            <text id="seeker-svg-tgt-closure" x="318" y="320" fill="#94a3b8" class="seeker-svg-target-data" style="display: none;">VC +450 m/s</text>
          </g>
        </svg>

        <aside class="seeker-cam-readout" id="hud-seeker-cam-readout">
          <span class="readout-pill" id="seeker-readout-state">TRACKING (LOCKED)</span>

          <!-- 2D Angular Comparison Indicator -->
          <div class="cmp-gauge" id="seeker-cmp-gauge" aria-label="Angular comparison gauge">
            <div class="cmp-gauge__head">
              <span class="cmp-gauge__title">ANGULAR COMPARISON</span>
              <span class="cmp-gauge__ratio" id="seeker-cmp-ratio">N/A</span>
            </div>
            <div class="cmp-gauge__body">
              <svg class="cmp-gauge__svg" viewBox="0 0 100 100" id="seeker-cmp-svg" xmlns="http://www.w3.org/2000/svg">
                <circle cx="50" cy="50" r="1.5" fill="#94a3b8"/>
                <circle id="seeker-cmp-fov-circle" cx="50" cy="50" r="38" fill="rgba(34, 197, 94, 0.08)" stroke="#22c55e" stroke-width="1.8" stroke-dasharray="4 2"/>
                <circle id="seeker-cmp-gate-circle" cx="50" cy="50" r="16" fill="rgba(245, 158, 11, 0.14)" stroke="#f59e0b" stroke-width="1.8" stroke-dasharray="2 2" style="display: none;"/>
              </svg>
              <div class="cmp-gauge__legend">
                <div class="cmp-gauge__item"><i class="dot dot--fov"></i><span>Normal FOV:</span><b id="seeker-cmp-fov-val">3.6°</b></div>
                <div class="cmp-gauge__item"><i class="dot dot--gate"></i><span>Config Gate:</span><b id="seeker-cmp-gate-val">N/A</b></div>
              </div>
            </div>
          </div>

          <div class="readout-metric"><span>Seeker Model</span><b>GEOMETRIC LOS</b></div>
          <div class="readout-metric"><span>Target Unit</span><b id="seeker-readout-target">FIGHTER B</b></div>
          <div class="readout-metric"><span>NORMAL SEEKER FOV</span><b id="seeker-readout-fov">3.6°</b></div>
          <div class="readout-metric"><span>CONFIGURED GATE (CONFIG)</span><b id="seeker-readout-gate">N/A</b></div>
          <div class="readout-metric"><span>Gimbal Limit</span><b id="seeker-readout-gimbal">45.0°</b></div>
          <div class="readout-metric"><span>Pre-Launch Gate</span><b id="seeker-readout-prelock">40.0° (LIFTED)</b></div>
          <div class="readout-metric"><span>Off-Boresight</span><b id="seeker-readout-boresight">12.4°</b></div>
          <div class="readout-metric"><span>Tracking Error</span><b id="seeker-readout-error">0.02°</b></div>
          <div class="readout-metric"><span>LOS Ang. Rate</span><b id="seeker-readout-los-rate">0.45°/s</b></div>
          <div class="readout-metric"><span>Target Range</span><b id="seeker-readout-range">4.82 km</b></div>
          <div class="readout-metric"><span>Closing Speed</span><b id="seeker-readout-closure">+450 m/s</b></div>
          <div class="readout-metric"><span>IRCCM Mode</span><b id="seeker-readout-irccm">NONE</b></div>
          <div class="readout-metric"><span>Guidance Law</span><b id="seeker-readout-guid-law">PN (N=4)</b></div>
          <div class="readout-metric"><span>Commanded G</span><b id="seeker-readout-cmd-g">0.0 G</b></div>
          <div class="readout-metric"><span>Actual / Avail</span><b id="seeker-readout-act-g">0.0 G / 30.0 G</b></div>
          <div class="readout-metric"><span>G Saturation</span><b id="seeker-readout-sat">NOMINAL</b></div>
        </aside>
      </div>

      <div class="hud__left">
        <section class="panel scenario" id="hud-scenario" aria-label="Engagement scenario setup">
          <div class="panel__head">
            <h2 class="panel__title">Engagement Setup</h2>
            <div class="panel__badges">
              <span class="chip chip--lifecycle" id="hud-scen-lifecycle" data-lifecycle="READY">READY</span>
              <span class="chip" id="hud-scen-mode-badge">FREE FLIGHT</span>
              <span class="chip is-hidden" id="hud-scen-outcome-badge">IMPACT</span>
            </div>
          </div>

          <div class="scen__row">
            <span class="scen__label">Scenario Mode</span>
            <div class="seg seg--4-inline" role="group" aria-label="Scenario mode">
              <button class="seg__btn is-active" id="btn-mode-free" data-scenario-mode="free">Free Flight</button>
              <button class="seg__btn" id="btn-mode-aam" data-scenario-mode="aam">AAM</button>
              <button class="seg__btn" id="btn-mode-sam" data-scenario-mode="sam">SAM</button>
              <button class="seg__btn" id="btn-mode-dogfight" data-scenario-mode="dogfight">Dogfight</button>
            </div>
          </div>

          <div class="scen__row is-hidden" id="hud-dogfight-scenario-row">
            <label class="scen__label" for="input-dogfight-scenario">Dogfight Scenario</label>
            <select class="msl__select" id="input-dogfight-scenario" aria-label="Dogfight scenario">
              ${DOGFIGHT_SCENARIOS.map(s => `<option value="${s.id}" ${s.implemented ? '' : 'disabled'}>${s.label}${s.implemented ? '' : ' — Not implemented'}</option>`).join('')}
            </select>
          </div>

          <div class="scen__params" id="hud-engagement-params">
            <div class="scen__row">
              <span class="scen__label">Target Aspect (Initial Geometry)</span>
              <div class="seg seg--3" role="group" aria-label="Target aspect">
                <button class="seg__btn" id="btn-aspect-rear" data-scenario-aspect="rear">Rear</button>
                <button class="seg__btn" id="btn-aspect-side" data-scenario-aspect="side">Side</button>
                <button class="seg__btn is-active" id="btn-aspect-front" data-scenario-aspect="front">Front</button>
              </div>
            </div>

            <div class="scen__row">
              <span class="scen__label">Movement Preset</span>
              <div class="seg seg--4-inline" role="group" aria-label="Aircraft movement preset">${presetButtons}</div>
            </div>

            <div class="scen__row is-hidden" id="hud-sam-group">
              <span class="scen__label">SAM Platform</span>
              <div class="seg seg--4" role="group" aria-label="SAM platform">${samButtons}</div>
            </div>

            <div class="scen__slider">
              <div class="scen__slider-head">
                <label for="input-scen-distance">Initial 3D Distance</label>
                <output id="val-scen-distance">${SCENARIO_LIMITS.distanceKm.default.toFixed(1)} km</output>
              </div>
              <input
                type="range"
                id="input-scen-distance"
                min="${SCENARIO_LIMITS.distanceKm.min}"
                max="${SCENARIO_LIMITS.distanceKm.max}"
                step="${SCENARIO_LIMITS.distanceKm.step}"
                value="${SCENARIO_LIMITS.distanceKm.default}"
              />
            </div>

            <div class="scen__slider" id="hud-launcher-speed-row">
              <div class="scen__slider-head">
                <label for="input-scen-launcher-speed">Fighter A Speed (Launcher)</label>
                <output id="val-scen-launcher-speed">${SCENARIO_LIMITS.launcherSpeed.default} m/s</output>
              </div>
              <input
                type="range"
                id="input-scen-launcher-speed"
                min="${SCENARIO_LIMITS.launcherSpeed.min}"
                max="${SCENARIO_LIMITS.launcherSpeed.max}"
                step="${SCENARIO_LIMITS.launcherSpeed.step}"
                value="${SCENARIO_LIMITS.launcherSpeed.default}"
              />
            </div>

            <div class="scen__slider">
              <div class="scen__slider-head">
                <label for="input-scen-speed">Fighter B Speed (Target)</label>
                <output id="val-scen-speed">${SCENARIO_LIMITS.targetSpeed.default} m/s</output>
              </div>
              <input
                type="range"
                id="input-scen-speed"
                min="${SCENARIO_LIMITS.targetSpeed.min}"
                max="${SCENARIO_LIMITS.targetSpeed.max}"
                step="${SCENARIO_LIMITS.targetSpeed.step}"
                value="${SCENARIO_LIMITS.targetSpeed.default}"
              />
            </div>

            <div class="scen__slider">
              <div class="scen__slider-head">
                <label for="input-scen-altitude">Target Altitude</label>
                <output id="val-scen-altitude">${SCENARIO_LIMITS.targetAltitude.default} m</output>
              </div>
              <input
                type="range"
                id="input-scen-altitude"
                min="${SCENARIO_LIMITS.targetAltitude.min}"
                max="${SCENARIO_LIMITS.targetAltitude.max}"
                step="${SCENARIO_LIMITS.targetAltitude.step}"
                value="${SCENARIO_LIMITS.targetAltitude.default}"
              />
            </div>
          </div>

          <div class="scen__actions">
            <button class="btn-apply" id="btn-scen-apply" type="button">Apply / Reset</button>
            <button class="btn-sub" id="btn-scen-break" type="button" title="Trigger immediate defensive break maneuver on Fighter B">Break Now</button>
            <button class="btn-sub btn-sub--warn" id="btn-scen-end" type="button" title="End current scenario and preserve positions">Complete</button>
          </div>

          <dl class="stats stats--scen">
            <div><dt>Mode</dt><dd id="hud-scen-mode">Free Flight</dd></div>
            <div><dt>State</dt><dd id="hud-scen-state">READY</dd></div>
            <div><dt>3D Range</dt><dd id="hud-scen-range">–</dd></div>
            <div><dt>Aspect</dt><dd id="hud-scen-aspect">Scripted Circuit</dd></div>
            <div><dt>Movement</dt><dd id="hud-scen-preset">Gentle Maneuvers</dd></div>
            <div><dt>Launcher</dt><dd id="hud-scen-launcher">Fighter A</dd></div>
          </dl>
        </section>

        <section class="panel missile" id="hud-missile" aria-label="Missile database, propulsion and telemetry">
          <div class="panel__head">
            <h2 class="panel__title">Missile Database &amp; Physics</h2>
            <span class="chip chip--msl" id="hud-msl-lifecycle" data-msl-state="ATTACHED">ATTACHED</span>
          </div>

          <div class="scen__row">
            <span class="scen__label">1. Launch Platform</span>
            <div class="seg seg--full" role="group" aria-label="Missile launch platform">
              <button class="seg__btn is-active" id="btn-msl-plat-aam" data-msl-platform="aam" type="button">Air-to-Air · AAM (${WORKBOOK_CATALOG_METADATA.aamCount})</button>
              <button class="seg__btn" id="btn-msl-plat-sam" data-msl-platform="sam" type="button">Surface-to-Air · SAM (${WORKBOOK_CATALOG_METADATA.samCount})</button>
            </div>
          </div>

          <div class="scen__row">
            <span class="scen__label">2. Guidance Category</span>
            <div class="seg seg--5" id="hud-msl-cat-groups" role="group" aria-label="Select missile guidance category"></div>
          </div>

          <div class="scen__row">
            <span class="scen__label">3. Missile Profile (Workbook)</span>
            <div class="msl__picker">
              <button class="btn-step-msl" id="btn-msl-prev" type="button" title="Previous missile in category">‹</button>
              <select class="msl__select" id="select-missile-profile" aria-label="Select individual missile"></select>
              <button class="btn-step-msl" id="btn-msl-next" type="button" title="Next missile in category">›</button>
            </div>
          </div>

          <div class="msl__spec-card" aria-label="Source workbook specifications">
            <div class="msl__spec-head">
              <span class="msl__spec-title">SOURCE SPECS (HONO WORKBOOK)</span>
              <span class="chip chip--sim-mode" title="Seeker & guidance laws are stored as metadata in Phase 4B; flight physics is currently unguided.">PHYSICS-ONLY · UNGUIDED</span>
            </div>
            <div class="msl__identity">
              <div class="msl__name" id="hud-msl-name">AIM-9L Sidewinder</div>
              <div class="msl__prov" id="hud-msl-provenance">IR · AAM (IR all-aspect) [Col F]</div>
            </div>
            <div class="msl__caps" id="hud-msl-caps"></div>
            <dl class="stats stats--spec">
              <div><dt>Mass (Lch/Dry)</dt><dd id="hud-msl-spec-mass">84.5 / 57.1 kg</dd></div>
              <div><dt>Thrust</dt><dd id="hud-msl-spec-thrust">1-Stg · 10.8 kN</dd></div>
              <div><dt>Burn Time</dt><dd id="hud-msl-spec-burn">5.30s</dd></div>
              <div><dt>Max G / Drag</dt><dd id="hud-msl-spec-gload">30 G · CxK 3.4</dd></div>
              <div><dt>Calibre / Len</dt><dd id="hud-msl-spec-dim">127 mm · 2.85 m</dd></div>
              <div><dt>Fuze / Range</dt><dd id="hud-msl-spec-fuze">5m Prox · 18 km</dd></div>
              <div><dt>FOV / Gimbal</dt><dd id="hud-msl-spec-fov-gim">3.6° / 45°</dd></div>
              <div><dt>Pre-Lock / IRCCM</dt><dd id="hud-msl-spec-prelock-irccm">40° · –</dd></div>
              <div><dt>Track / PN</dt><dd id="hud-msl-spec-trk-pn">22°/s · PN×4</dd></div>
              <div><dt>Mem/Brk · Dly</dt><dd id="hud-msl-spec-mem-dly">1s/3s · dly 0.4s</dd></div>
            </dl>
          </div>

          <div class="msl__spec-card msl__trk-card" aria-label="Live geometric target tracking foundation">
            <div class="msl__spec-head">
              <span class="msl__spec-title">SEEKER TRACKING &amp; GUIDANCE</span>
              <span class="chip chip--trk-model" title="Proportional navigation guidance and dynamic G-limits">PN GUIDANCE · 120 HZ</span>
            </div>
            <div class="msl__trk-strip" aria-label="Seeker tracking state machine">
              <span class="motor-pill trk-pill is-active" id="pill-trk-searching">SEARCH</span>
              <span class="motor-pill trk-pill" id="pill-trk-acquiring">ACQUIRE</span>
              <span class="motor-pill trk-pill" id="pill-trk-tracking">TRACKING</span>
              <span class="motor-pill trk-pill" id="pill-trk-lost">LOST</span>
              <span class="motor-pill trk-pill" id="pill-trk-reacquiring">REACQ</span>
            </div>
            <div class="msl__phase-sep" aria-label="Separate warm-up, guidance delay, and control states">
              <span class="phase-chip" id="hud-trk-warmup">Warm: Ready</span>
              <span class="phase-chip" id="hud-trk-guid-gate">Guid Dly: 0.4s</span>
              <span class="phase-chip" id="hud-trk-ctrl-mode">Ctrl: Steering (PN)</span>
            </div>
            <dl class="stats stats--spec">
              <div><dt>Target Range</dt><dd id="hud-trk-range">5.00 km</dd></div>
              <div><dt>Closing Spd</dt><dd id="hud-trk-closing">+450 m/s</dd></div>
              <div><dt>Off-Boresight</dt><dd id="hud-trk-boresight">0.0° / 45°</dd></div>
              <div><dt>Pre-Lock Gate</dt><dd id="hud-trk-prelock">Within Gate (≤40°)</dd></div>
              <div><dt>LOS Ang. Rate</dt><dd id="hud-trk-los-rate">0.00°/s</dd></div>
              <div><dt>Seeker Error</dt><dd id="hud-trk-error">0.0° / 1.8°</dd></div>
              <div><dt>Lock Status</dt><dd id="hud-trk-status-note">Searching</dd></div>
              <div><dt>Guidance Law</dt><dd id="hud-guid-law">Proportional Nav</dd></div>
              <div><dt>Guidance Phase</dt><dd id="hud-guid-phase">DIRECT</dd></div>
              <div><dt>Commanded G</dt><dd id="hud-guid-cmd-g">0.0 G</dd></div>
              <div><dt>Actual / Avail</dt><dd id="hud-guid-act-g">0.0 G / 30.0 G</dd></div>
              <div><dt>G Saturation</dt><dd id="hud-guid-sat">NOMINAL</dd></div>
            </dl>
          </div>

          <div class="msl__actions">
            <button class="btn-launch" id="btn-launch-missile" data-action="launchMissile" type="button">Launch Missile [L]</button>
            <button class="btn-sub" id="btn-focus-missile" type="button" disabled title="Focus camera on in-flight missile [U]">Focus Cam [U]</button>
          </div>
          <div class="msl__vis-bar">
            <button class="btn-vis is-active" id="btn-toggle-seeker-vis" type="button" title="Toggle 3D seeker FOV and gimbal cones in tactical scene [K]">3D Cones [K]</button>
            <button class="btn-vis" id="btn-switch-seeker-cam" type="button" title="Switch to Seeker Cam [Z]">Seeker Cam [Z]</button>
            <button class="btn-vis" id="btn-switch-missile-cam" type="button" title="Toggle Missile Nose POV Camera">Missile Cam</button>
          </div>

          <div class="msl__live-head">LIVE FLIGHT TELEMETRY (120 HZ)</div>
          <div class="msl__motor-strip" aria-label="Motor status stages">
            <span class="motor-pill" id="pill-motor-delay">IGNITION DELAY</span>
            <span class="motor-pill" id="pill-motor-boost">BOOST</span>
            <span class="motor-pill" id="pill-motor-sustain">SUSTAIN</span>
            <span class="motor-pill" id="pill-motor-coast">COASTING</span>
            <span class="motor-pill" id="pill-motor-expired">EXPIRED</span>
          </div>

          <dl class="stats stats--msl">
            <div><dt>Speed / Mach</dt><dd id="hud-msl-speed">0 m/s (M0.00)</dd></div>
            <div><dt>Flight Time</dt><dd id="hud-msl-time">0.00 s</dd></div>
            <div><dt>Stage</dt><dd id="hud-msl-stage">Ready</dd></div>
            <div><dt>Rem. Burn</dt><dd id="hud-msl-burn">0.00 s</dd></div>
            <div><dt>Curr. Mass</dt><dd id="hud-msl-mass">84.5 kg</dd></div>
            <div><dt>Propellant</dt><dd id="hud-msl-prop">27.4 kg</dd></div>
            <div><dt>Dist. Traveled</dt><dd id="hud-msl-dist">0 m</dd></div>
            <div><dt>Altitude</dt><dd id="hud-msl-alt">680 m</dd></div>
            <div><dt>G-Load (Act/Max)</dt><dd id="hud-msl-g">0.0 G / 30 G</dd></div>
            <div><dt>Guidance Mode</dt><dd id="hud-msl-guid-status">INACTIVE</dd></div>
          </dl>
        </section>
      </div>

      <div class="hud__right">
        <section class="panel sim" id="hud-sim" aria-label="Simulation clock">
          <div class="panel__head">
            <h2 class="panel__title">Simulation</h2>
            <span class="status" id="hud-status" data-state="running"><i></i><b id="hud-status-label">RUNNING</b></span>
          </div>
          <div class="sim__time"><span class="sim__t">T+</span><span id="hud-time">${formatSimTime(0)}</span></div>
          <div class="alpha" title="Interpolation α between fixed steps">
            <span>STEP α</span><div class="alpha__track"><div class="alpha__fill" id="hud-alpha"></div></div>
          </div>
          <dl class="stats">
            <div><dt>Tick</dt><dd id="hud-tick">0</dd></div>
            <div><dt>Rate</dt><dd id="hud-rate">${clock.tickRateHz} Hz</dd></div>
            <div><dt>Scale</dt><dd id="hud-scale">×1</dd></div>
            <div><dt>Steps/frame</dt><dd id="hud-steps">0.00</dd></div>
            <div><dt>FPS</dt><dd id="hud-fps">–</dd></div>
            <div><dt>Dropped</dt><dd id="hud-dropped">0.000 s</dd></div>
          </dl>
        </section>

        <section class="panel aircraft" id="hud-aircraft" data-team="blue" aria-label="Selected aircraft telemetry">
          <div class="panel__head">
            <h2 class="panel__title">Aircraft Telemetry</h2>
            <span class="chip chip--team" id="hud-ac-team" data-team="blue">BLUE</span>
          </div>

          <div class="seg seg--full aircraft__tabs" role="group" aria-label="Select platform focus">
            <button class="seg__btn seg__btn--blue is-active" id="btn-select-a" data-aircraft="fighter-a">
              <i class="dot dot--blue"></i><span id="label-select-a">Fighter A</span>
            </button>
            <button class="seg__btn seg__btn--red" id="btn-select-b" data-aircraft="fighter-b">
              <i class="dot dot--red"></i>Fighter B
            </button>
          </div>

          <div class="aircraft__identity">
            <div>
              <div class="aircraft__name" id="hud-ac-name">Fighter A</div>
              <div class="aircraft__sub" id="hud-ac-callsign">VIPER 1-1 · F-16C Block 50</div>
            </div>
            <span class="aircraft__phase" id="hud-ac-phase">Straight Climb</span>
          </div>

          <dl class="stats stats--aircraft">
            <div class="stats__wide">
              <dt>Position (East · North)</dt>
              <dd id="hud-ac-pos">E −850 m · N −650 m</dd>
            </div>
            <div><dt>Altitude</dt><dd id="hud-ac-alt">680 m</dd></div>
            <div><dt>Ground Speed</dt><dd id="hud-ac-spd">235 m/s</dd></div>
            <div><dt>Heading</dt><dd id="hud-ac-hdg">015°</dd></div>
            <div><dt>Pitch</dt><dd id="hud-ac-pitch">+0.0°</dd></div>
            <div><dt>Roll</dt><dd id="hud-ac-roll">+0.0°</dd></div>
          </dl>
        </section>

        <section class="panel cam" id="hud-camera" aria-label="Camera">
          <div class="panel__head">
            <h2 class="panel__title">Camera</h2>
            <span class="chip" id="hud-cam-mode">ORBIT</span>
          </div>
          <dl class="stats">
            <div><dt>East</dt><dd id="hud-cam-e">–</dd></div>
            <div><dt>North</dt><dd id="hud-cam-n">–</dd></div>
            <div><dt>Alt</dt><dd id="hud-cam-alt">–</dd></div>
            <div><dt>Heading</dt><dd id="hud-cam-hdg">–</dd></div>
            <div><dt>Pitch</dt><dd id="hud-cam-pitch">–</dd></div>
            <div><dt id="hud-cam-extra-label">Range</dt><dd id="hud-cam-extra">–</dd></div>
          </dl>
        </section>
      </div>

      <nav class="panel transport" id="hud-transport" aria-label="Simulation transport">
        <button class="btn" id="btn-reset" data-action="resetSim" aria-label="Reset simulation">${ICON.reset}</button>
        <button class="btn" id="btn-step" data-action="step" aria-label="Single step">${ICON.step}</button>
        <button class="btn btn--primary" id="btn-play" data-action="togglePause" aria-label="Pause or resume">${ICON.pause}</button>
        <span class="transport__sep"></span>
        <button class="btn" id="btn-slower" data-action="slower" aria-label="Slower">${ICON.slower}</button>
        <span class="transport__scale" id="hud-scale-big">×1</span>
        <button class="btn" id="btn-faster" data-action="faster" aria-label="Faster">${ICON.faster}</button>
        <span class="transport__sep"></span>
        <div class="seg" role="group" aria-label="Unit focus selection">
          <button class="seg__btn seg__btn--blue is-active" id="btn-transport-ac-a" data-aircraft="fighter-a"><i class="dot dot--blue"></i><span id="label-transport-a">Fighter A</span></button>
          <button class="seg__btn seg__btn--red" id="btn-transport-ac-b" data-aircraft="fighter-b"><i class="dot dot--red"></i>Fighter B</button>
        </div>
        <span class="transport__sep"></span>
        <div class="seg" role="group" aria-label="Camera mode">
          <button class="seg__btn" id="btn-cam-orbit" data-mode="orbit">Orbit</button>
          <button class="seg__btn" id="btn-cam-free" data-mode="free">Free</button>
          <button class="seg__btn" id="btn-cam-follow" data-mode="follow">Follow</button>
          <button class="seg__btn" id="btn-cam-chase" data-mode="chase">Chase</button>
          <button class="seg__btn" id="btn-cam-seeker" data-mode="seeker">Seeker</button>
          <button class="seg__btn" id="btn-cam-missile" data-mode="missile">Missile</button>
        </div>
        <button class="btn" id="btn-home" data-action="homeCamera" aria-label="Reset camera">${ICON.home}</button>
        <button class="btn" id="btn-help" data-action="toggleHelp" aria-label="Toggle help">${ICON.help}</button>
      </nav>

      <aside class="panel help is-hidden" id="hud-help" aria-label="Controls">
        <h2 class="panel__title">Controls</h2>
        <ul class="help__list">${helpRows}</ul>
        <div class="help__group help__group--orbit">
          <h3>Orbit / Follow camera</h3>
          <p><kbd>LMB</kbd> rotate · <kbd>RMB</kbd> pan · <kbd>Wheel</kbd> zoom</p>
        </div>
        <div class="help__group help__group--free">
          <h3>Free camera</h3>
          <p><kbd>Hold LMB/RMB</kbd> look · <kbd>W A S D</kbd> move · <kbd>E</kbd>/<kbd>Q</kbd> up/down</p>
          <p><kbd>Shift</kbd> boost · <kbd>Ctrl</kbd> slow · <kbd>Wheel</kbd> base speed</p>
        </div>
      </aside>

      <footer class="build" id="hud-build">${build}</footer>
    `
  }
}

function formatRangeKm(meters: number): string {
  return `${(meters / 1000).toFixed(2)} km`
}
