import * as THREE from 'three'
import { AircraftSystem } from './aircraft/AircraftSystem'
import { AircraftView } from './aircraft/AircraftView'
import { CameraRig } from './camera/CameraRig'
import { CONFIG } from './config'
import { FrameLoop, type FrameInfo } from './core/FrameLoop'
import { SimulationClock } from './core/SimulationClock'
import { ActionRegistry } from './input/ActionRegistry'
import { computeMissileNoseOffset } from './missile/MissileMesh'
import { MissileSystem } from './missile/MissileSystem'
import { MissileView } from './missile/MissileView'
import { Viewport } from './render/Viewport'
import { SamLauncherView } from './scenario/SamLauncherView'
import { ScenarioController } from './scenario/ScenarioController'
import { ClockProbe } from './scene/ClockProbe'
import { Environment } from './scene/Environment'
import { Hud } from './ui/Hud'

/** Anything with interpolated visuals derived from fixed-step state. */
export interface Interpolated {
  render(alpha: number): void
}

/**
 * Composition root. Wires modules together; contains no domain logic itself.
 *
 *   FrameLoop (rAF, real time)
 *     ├─ SimulationClock.advance()  → FixedStepSystem.fixedUpdate()  (sim time, fixed dt)
 *     ├─ ScenarioController.update()                                 (lifecycle management)
 *     ├─ Interpolated.render(alpha)                                  (visual smoothing)
 *     ├─ CameraRig.update()                                          (real time – works while paused)
 *     ├─ Viewport.render()
 *     └─ Hud.update()
 */
export class App {
  readonly scene = new THREE.Scene()
  readonly viewport: Viewport
  readonly clock: SimulationClock
  readonly environment: Environment
  readonly aircraft: AircraftSystem
  readonly missile: MissileSystem
  readonly scenario: ScenarioController
  readonly aircraftView: AircraftView
  readonly samLauncherView: SamLauncherView
  readonly missileView: MissileView
  readonly cameraRig: CameraRig
  readonly actions: ActionRegistry
  readonly hud: Hud

  private readonly interpolated: Interpolated[] = []
  private readonly loop: FrameLoop
  private firstFrameLogged = false
  private pointerDownX = 0
  private pointerDownY = 0

  constructor(viewportEl: HTMLElement, hudEl: HTMLElement) {
    this.viewport = new Viewport(viewportEl)
    this.clock = new SimulationClock({
      tickRateHz: CONFIG.sim.tickRateHz,
      maxSubSteps: CONFIG.sim.maxSubSteps,
      maxFrameTime: CONFIG.sim.maxFrameTime,
      timeScale: CONFIG.sim.defaultTimeScale
    })
    this.environment = new Environment(this.scene)
    this.cameraRig = new CameraRig(this.viewport.camera, this.viewport.canvas)

    // Debug probe: visual proof that the fixed-step clock runs / pauses / scales.
    const probe = new ClockProbe()
    this.scene.add(probe.object)
    this.clock.addSystem(probe)
    this.interpolated.push(probe)

    // Deterministic aircraft simulation + Missile Physics (Phase 4A) + Scenario Controller + 3D views.
    this.aircraft = new AircraftSystem()
    this.clock.addSystem(this.aircraft)

    this.missile = new MissileSystem(undefined, undefined, undefined, { enableGuidance: true })
    this.clock.addSystem(this.missile)

    this.scenario = new ScenarioController(this.clock, this.aircraft, {}, this.missile)

    this.aircraftView = new AircraftView(this.scene, this.aircraft)
    this.interpolated.push(this.aircraftView)

    this.samLauncherView = new SamLauncherView(this.scene, this.scenario, this.aircraft)
    this.interpolated.push(this.samLauncherView)

    this.missileView = new MissileView(this.scene, this.missile)
    this.interpolated.push(this.missileView)

    this.cameraRig.setTargetProvider(() => this.scenario.getCameraTargetState())
    this.cameraRig.setSeekerPoseProvider(() => {
      const state = this.missile.interpolatedState
      const trk = this.missile.trackingSnapshot
      if (!trk) return undefined
      const def = this.missile.selectedDefinition
      return {
        position: state.position,
        orientation: state.orientation,
        seekerAxisUnit: trk.seekerAxisUnit,
        fovDeg: trk.effectiveFovHalfAngleDeg * 2,
        isLocked: trk.isLocked,
        noseOffsetMeters: computeMissileNoseOffset(def)
      }
    })
    this.aircraft.events.on('select', () => this.cameraRig.notifyTargetChanged())
    this.scenario.events.on('change', () => this.cameraRig.notifyTargetChanged())
    this.scenario.events.on('focusChange', () => this.cameraRig.notifyTargetChanged())
    this.cameraRig.events.on('mode', (mode) => {
      const isSeeker = mode === 'seeker'
      this.aircraftView.setSeekerCamActive(isSeeker)
      this.missileView.setSeekerCamActive(isSeeker)
    })
    const isSeekerInit = this.cameraRig.mode === 'seeker'
    this.aircraftView.setSeekerCamActive(isSeekerInit)
    this.missileView.setSeekerCamActive(isSeekerInit)
    this.aircraftView.setCamera(this.viewport.camera)

    this.viewport.canvas.addEventListener('pointerdown', this.onCanvasPointerDown)
    this.viewport.canvas.addEventListener('pointerup', this.onCanvasPointerUp)

    this.actions = new ActionRegistry()
    this.registerActions()

    this.hud = new Hud(hudEl, {
      clock: this.clock,
      camera: this.cameraRig,
      aircraft: this.aircraft,
      missile: this.missile,
      scenario: this.scenario,
      actions: this.actions,
      missileView: this.missileView
    })
    this.loop = new FrameLoop(this.frame)
  }

  start(): void {
    ;(window as unknown as { __tacviewApp?: App }).__tacviewApp = this
    this.loop.start()
    this.viewport.canvas.focus()
    console.info(
      `[app] started · three r${THREE.REVISION} · sim ${this.clock.tickRateHz} Hz (dt=${(this.clock.fixedDt * 1000).toFixed(3)} ms)`
    )
  }

  dispose(): void {
    this.loop.stop()
    this.viewport.canvas.removeEventListener('pointerdown', this.onCanvasPointerDown)
    this.viewport.canvas.removeEventListener('pointerup', this.onCanvasPointerUp)
    this.actions.dispose()
    this.cameraRig.dispose()
    this.missileView.dispose()
    this.samLauncherView.dispose()
    this.aircraftView.dispose()
    this.environment.dispose()
    this.viewport.dispose()
  }

  private readonly frame = (info: FrameInfo): void => {
    const { steps, alpha } = this.clock.advance(info.realDt)
    this.scenario.update()
    for (const r of this.interpolated) r.render(alpha)

    this.cameraRig.update(info.realDt)
    this.environment.update(this.viewport.camera)
    this.viewport.render(this.scene)
    this.hud.update(info, steps)

    if (!this.firstFrameLogged) {
      this.firstFrameLogged = true
      const gl = this.viewport.renderer.getContext()
      const dbg = gl.getExtension('WEBGL_debug_renderer_info')
      const gpu = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)
      const r = this.viewport.renderer.info.render
      console.info(`[app] first frame rendered · ${r.calls} draw calls · ${r.triangles} tris · GPU: ${gpu}`)
    }
  }

  private readonly onCanvasPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0) return
    this.pointerDownX = e.clientX
    this.pointerDownY = e.clientY
  }

  private readonly onCanvasPointerUp = (e: PointerEvent): void => {
    if (e.button !== 0) return
    if (Math.hypot(e.clientX - this.pointerDownX, e.clientY - this.pointerDownY) > 5) return
    const picked = this.aircraftView.pickAircraft(
      e.clientX,
      e.clientY,
      this.viewport.canvas,
      this.viewport.camera
    )
    if (picked) {
      this.scenario.selectUnit(picked)
    }
  }

  private registerActions(): void {
    const { clock, cameraRig, scenario } = this
    const scales = CONFIG.sim.timeScales
    const shiftScale = (dir: 1 | -1): void => {
      const cur = clock.timeScale
      const next =
        dir > 0
          ? (scales.find((s) => s > cur + 1e-9) ?? scales[scales.length - 1])
          : ([...scales].reverse().find((s) => s < cur - 1e-9) ?? scales[0])
      clock.setTimeScale(next)
    }

    this.actions.register({ id: 'togglePause', label: 'Pause / resume', keys: ['Space'], keyHint: 'Space', run: () => clock.togglePause() })
    this.actions.register({ id: 'step', label: 'Single step (paused)', keys: ['Period'], keyHint: '.', repeat: true, run: () => { clock.step(1); scenario.update() } })
    this.actions.register({ id: 'resetSim', label: 'Reset scenario', keys: ['Backspace'], keyHint: 'Backspace', run: () => scenario.resetScenario() })
    this.actions.register({ id: 'launchMissile', label: 'Launch missile', keys: ['KeyL'], keyHint: 'L', run: () => scenario.launchMissile() })
    this.actions.register({ id: 'slower', label: 'Slower', keys: ['BracketLeft', 'Minus', 'NumpadSubtract'], keyHint: '[', run: () => shiftScale(-1) })
    this.actions.register({ id: 'faster', label: 'Faster', keys: ['BracketRight', 'Equal', 'NumpadAdd'], keyHint: ']', run: () => shiftScale(1) })
    this.actions.register({ id: 'cycleAircraft', label: 'Switch unit focus', keys: ['Tab'], keyHint: 'Tab', run: () => scenario.cycleFocus() })
    this.actions.register({ id: 'selectFighterA', label: 'Focus Blue (Fighter A / SAM)', keys: ['Digit1'], keyHint: '1', run: () => scenario.selectUnit('fighter-a') })
    this.actions.register({ id: 'selectFighterB', label: 'Focus Red (Fighter B)', keys: ['Digit2'], keyHint: '2', run: () => scenario.selectUnit('fighter-b') })
    this.actions.register({ id: 'toggleCamera', label: 'Cycle camera mode', keys: ['KeyC'], keyHint: 'C', run: () => cameraRig.toggleMode() })
    this.actions.register({ id: 'cameraFollow', label: 'Follow camera', keys: ['KeyV'], keyHint: 'V', run: () => cameraRig.setMode('follow') })
    this.actions.register({ id: 'cameraChase', label: 'Chase camera', keys: ['KeyB'], keyHint: 'B', run: () => cameraRig.setMode('chase') })
    this.actions.register({ id: 'cameraSeeker', label: 'Seeker debug view', keys: ['KeyZ'], keyHint: 'Z', run: () => cameraRig.setMode('seeker') })
    this.actions.register({ id: 'focusMissile', label: 'Focus Cam', keys: ['KeyU'], keyHint: 'U', run: () => scenario.setFocusMissileCamera(!scenario.focusMissileCamera) })
    this.actions.register({ id: 'cameraMissile', label: 'Missile nose camera', keys: [], keyHint: '', run: () => cameraRig.toggleMissileCamera() })
    this.actions.register({ id: 'toggleSeekerVisuals', label: 'Toggle 3D seeker cones', keys: ['KeyK'], keyHint: 'K', run: () => this.missileView.seekerVisualizer.toggleAll() })
    this.actions.register({ id: 'homeCamera', label: 'Reset camera', keys: ['KeyF', 'Home'], keyHint: 'F', run: () => cameraRig.home() })
    this.actions.register({ id: 'toggleHelp', label: 'Toggle help', keys: ['KeyH', 'F1'], keyHint: 'H', run: () => this.hud.toggleHelp() })
  }
}
