import * as THREE from 'three'
import { AircraftSystem } from '../../src/renderer/src/aircraft/AircraftSystem'
import type { ManeuverPreset } from '../../src/renderer/src/aircraft/types'
import { CameraRig } from '../../src/renderer/src/camera/CameraRig'
import { SimulationClock } from '../../src/renderer/src/core/SimulationClock'
import {
  computeAspectAngleDeg,
  ScenarioController
} from '../../src/renderer/src/scenario/ScenarioController'
import {
  DEFAULT_SCENARIO_CONFIG,
  type EngagementAspect
} from '../../src/renderer/src/scenario/types'

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    throw new Error(`ASSERTION FAILED: ${msg}`)
  }
}

function makeMockCanvas(): HTMLCanvasElement {
  const listeners = new Map<string, Set<EventListener>>()
  const mockDoc = {
    pointerLockElement: null,
    exitPointerLock: () => {},
    addEventListener: () => {},
    removeEventListener: () => {}
  }
  ;(globalThis as unknown as { document?: unknown }).document = mockDoc
  ;(globalThis as unknown as { window?: unknown }).window = {
    addEventListener: () => {},
    removeEventListener: () => {}
  }
  return {
    style: {},
    ownerDocument: mockDoc,
    getRootNode: () => mockDoc,
    addEventListener: (type: string, fn: EventListener) => {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type)!.add(fn)
    },
    removeEventListener: (type: string, fn: EventListener) => {
      listeners.get(type)?.delete(fn)
    },
    setPointerCapture: () => {},
    releasePointerCapture: () => {},
    getBoundingClientRect: () => ({
      left: 0,
      top: 0,
      width: 1280,
      height: 720,
      right: 1280,
      bottom: 720,
      x: 0,
      y: 0,
      toJSON: () => ({})
    })
  } as unknown as HTMLCanvasElement
}

function runVerification(): void {
  const clock = new SimulationClock({
    tickRateHz: 120,
    maxSubSteps: 16,
    maxFrameTime: 0.25,
    timeScale: 1
  })
  const aircraft = new AircraftSystem()
  clock.addSystem(aircraft)
  const scenario = new ScenarioController(clock, aircraft)

  // 1. Verify Gentle Maneuvers is the default preset
  assert(
    DEFAULT_SCENARIO_CONFIG.maneuverPreset === 'gentle' &&
      scenario.config.maneuverPreset === 'gentle',
    'Gentle Maneuvers must be the default movement preset'
  )
  console.log('✓ 1. Default movement preset is Gentle Maneuvers')

  // 2. Verify Rear, Side, and Front Aspect produce distinct, natural initial geometries
  //    with non-collinear positions/headings and accurate aspect angles (~0°, ~90°, ~180°)
  const aspects: EngagementAspect[] = ['rear', 'side', 'front']
  for (const mode of ['aam', 'sam'] as const) {
    for (const aspect of aspects) {
      scenario.applyConfig({
        mode,
        aspect,
        distanceMeters: 4500,
        targetSpeed: 260,
        targetAltitude: 1600
      })

      const launcherPos =
        mode === 'aam' ? aircraft.getState('fighter-a').position : scenario.samLauncher.position
      const target = aircraft.getState('fighter-b')

      // Check lateral & vertical offsets (not rigidly collinear on X=0 or identical altitude in AAM)
      const dx = target.position.x - launcherPos.x
      const dy = target.position.y - launcherPos.y
      assert(Math.abs(dx) > 50, `${mode}/${aspect} must have lateral positional offset (dx=${dx.toFixed(1)})`)
      if (mode === 'aam') {
        const launcher = aircraft.getState('fighter-a')
        assert(
          Math.abs(dy) > 15,
          `AAM/${aspect} must have vertical offset between aircraft (dy=${dy.toFixed(1)})`
        )
        assert(
          Math.abs(launcher.headingRad - target.headingRad) > 0.08,
          `AAM/${aspect} must not place Fighter A and Fighter B on identical headings`
        )
      }

      // Check aspect angle definition (0° = Rear, 90° = Side, 180° = Front, with natural deviation)
      const angleDeg = computeAspectAngleDeg(launcherPos, target.position, target.velocity)
      if (aspect === 'rear') {
        assert(
          angleDeg > 5 && angleDeg < 26,
          `${mode}/rear aspect angle should be ~0° with natural offset (got ${angleDeg.toFixed(2)}°)`
        )
      } else if (aspect === 'side') {
        assert(
          angleDeg > 80 && angleDeg < 100,
          `${mode}/side aspect angle should be ~90° (got ${angleDeg.toFixed(2)}°)`
        )
      } else {
        assert(
          angleDeg > 154 && angleDeg < 176,
          `${mode}/front aspect angle should be ~180° with offset approach (got ${angleDeg.toFixed(2)}°)`
        )
      }
    }
  }
  console.log('✓ 2. Rear, Side, and Front Aspect produce distinct, natural offset geometries in AAM & SAM')

  // 3. Verify initial engagement distance matches user setting across 0.5 km – 15.0 km in actual 3D world coordinates
  const testDistancesKm = [0.5, 1.2, 2.5, 4.0, 7.5, 11.3, 15.0]
  for (const mode of ['aam', 'sam'] as const) {
    for (const aspect of aspects) {
      for (const dKm of testDistancesKm) {
        scenario.applyConfig({
          mode,
          aspect,
          distanceMeters: dKm * 1000,
          targetAltitude: 1500
        })
        const status = scenario.getStatus()
        const expectedMeters = dKm * 1000
        assert(
          Math.abs(status.actualRangeMeters - expectedMeters) < 1e-4,
          `${mode}/${aspect} at ${dKm} km: 3D distance was ${status.actualRangeMeters}, expected ${expectedMeters}`
        )
      }
    }
  }
  console.log('✓ 3. Initial 3D world-space engagement distance matches setting across 0.5–15.0 km in AAM & SAM')

  // 4. Verify Straight Flight, Gentle Maneuvers, Evasive Maneuvers, and Defensive Break presets
  //    + bank direction matches turn direction + pitch & velocity orientation consistency
  const presets: ManeuverPreset[] = ['straight', 'gentle', 'evasive', 'defensive-break']
  const maxBankByPreset: Record<ManeuverPreset, number> = {
    straight: 0,
    gentle: 0,
    evasive: 0,
    'defensive-break': 0
  }
  const headingSpanByPreset: Record<ManeuverPreset, number> = {
    straight: 0,
    gentle: 0,
    evasive: 0,
    'defensive-break': 0
  }

  for (const preset of presets) {
    scenario.applyConfig({
      mode: 'aam',
      aspect: 'front',
      maneuverPreset: preset,
      distanceMeters: 6000,
      targetSpeed: 260,
      targetAltitude: 1800,
      durationLimitSec: 30
    })

    const initialHeadingB = aircraft.getState('fighter-b').headingRad
    let maxHeadingDiff = 0
    let maxBankAbs = 0

    // Step 15 seconds (1800 ticks at 120 Hz)
    for (let i = 0; i < 1800; i++) {
      clock.advance(1 / 120)
      scenario.update()

      for (const id of ['fighter-a', 'fighter-b'] as const) {
        const st = aircraft.getState(id)
        const yawRate = st.yawRateRadPerSec ?? 0

        // Bank direction must match turn direction
        if (Math.abs(st.rollRad) > 1e-5) {
          assert(
            Math.sign(st.rollRad) === Math.sign(yawRate),
            `[${preset}/${id}] Bank sign (${st.rollRad}) must match yawRate sign (${yawRate})`
          )
        }

        // Pitch must match vertical velocity atan2(vy, groundSpeed)
        const expectedPitch = Math.atan2(st.velocity.y, st.groundSpeed)
        assert(
          Math.abs(st.pitchRad - expectedPitch) < 1e-6,
          `[${preset}/${id}] Pitch (${st.pitchRad}) must match vertical velocity pitch (${expectedPitch})`
        )

        // Orientation quaternion must align local -Z with 3D velocity vector
        const q = new THREE.Quaternion(
          st.orientation.x,
          st.orientation.y,
          st.orientation.z,
          st.orientation.w
        )
        const noseWorld = new THREE.Vector3(0, 0, -1).applyQuaternion(q)
        const velUnit = new THREE.Vector3(st.velocity.x, st.velocity.y, st.velocity.z).normalize()
        const dot = noseWorld.dot(velUnit)
        assert(
          dot > 0.99999,
          `[${preset}/${id}] Aircraft nose (-Z) must align with 3D velocity (dot=${dot})`
        )

        if (id === 'fighter-b') {
          maxBankAbs = Math.max(maxBankAbs, Math.abs(st.rollRad))
          let hDiff = Math.abs(st.headingRad - initialHeadingB)
          if (hDiff > Math.PI) hDiff = 2 * Math.PI - hDiff
          maxHeadingDiff = Math.max(maxHeadingDiff, hDiff)
        }
      }
    }

    maxBankByPreset[preset] = (maxBankAbs * 180) / Math.PI
    headingSpanByPreset[preset] = (maxHeadingDiff * 180) / Math.PI
  }

  // Verify hierarchy of maneuver intensity: straight < gentle < evasive < defensive-break
  assert(
    maxBankByPreset.straight < 5 &&
      maxBankByPreset.gentle > 12 &&
      maxBankByPreset.gentle < 32 &&
      maxBankByPreset.evasive > 42 &&
      maxBankByPreset['defensive-break'] > 58,
    `Unexpected bank hierarchy: ${JSON.stringify(maxBankByPreset)}`
  )
  assert(
    headingSpanByPreset['defensive-break'] > 65,
    `Defensive break should produce a large heading change (got ${headingSpanByPreset['defensive-break'].toFixed(1)}°)`
  )
  console.log(
    `✓ 4. All 4 movement presets verified (max bank deg: Straight=${maxBankByPreset.straight.toFixed(1)}°, Gentle=${maxBankByPreset.gentle.toFixed(1)}°, Evasive=${maxBankByPreset.evasive.toFixed(1)}°, Break=${maxBankByPreset['defensive-break'].toFixed(1)}°)`
  )
  console.log('✓ 5. Bank direction strictly matches turn direction across all ticks and presets')
  console.log('✓ 6. Pitch and 3D velocity orientation alignment verified (dot > 0.99999)')

  // 5. Verify explicit triggerDefensiveBreak() action
  scenario.applyConfig({
    mode: 'aam',
    aspect: 'rear',
    maneuverPreset: 'straight',
    distanceMeters: 4000
  })
  clock.advance(1.0)
  scenario.triggerDefensiveBreak()
  assert(
    scenario.config.maneuverPreset === 'defensive-break',
    'triggerDefensiveBreak() must switch active preset to defensive-break'
  )
  for (let i = 0; i < 240; i++) clock.advance(1 / 120)
  assert(
    aircraft.getState('fighter-b').maneuverLabel.includes('Defensive Break Turn'),
    'Fighter B must enter Defensive Break Turn after explicit trigger'
  )
  console.log('✓ 7. Explicit triggerDefensiveBreak() test action works without fake missile launch')

  // 6. Verify Scenario Lifecycle states (READY -> ACTIVE -> COMPLETE) & clean stop on completion
  scenario.applyConfig({
    mode: 'aam',
    aspect: 'side',
    maneuverPreset: 'gentle',
    distanceMeters: 4000,
    durationLimitSec: 10
  })
  assert(scenario.lifecycleState === 'READY', 'Lifecycle state must be READY at t = 0')
  assert(scenario.completionInfo === null, 'completionInfo must be null when READY')

  clock.advance(1.0)
  scenario.update()
  assert(scenario.lifecycleState === 'ACTIVE', 'Lifecycle state must transition to ACTIVE when running')

  // Advance past durationLimitSec (10s)
  for (let i = 0; i < 100; i++) {
    clock.advance(0.1)
    scenario.update()
  }
  assert(scenario.lifecycleState === 'COMPLETE', 'Lifecycle state must transition to COMPLETE at duration limit')
  assert(clock.paused === true, 'Clock must pause cleanly when scenario reaches COMPLETE')
  assert(
    scenario.completionInfo?.reason === 'TIME_LIMIT_REACHED',
    `Expected TIME_LIMIT_REACHED, got ${scenario.completionInfo?.reason}`
  )

  const posAtCompleteA = { ...aircraft.getState('fighter-a').position }
  const posAtCompleteB = { ...aircraft.getState('fighter-b').position }

  // Attempting to advance while COMPLETE must preserve final positions
  clock.advance(1.0)
  scenario.update()
  assert(
    aircraft.getState('fighter-a').position.x === posAtCompleteA.x &&
      aircraft.getState('fighter-b').position.z === posAtCompleteB.z,
    'Final positions must remain preserved when scenario is COMPLETE'
  )
  console.log('✓ 8. Scenario lifecycle (READY -> ACTIVE -> COMPLETE) and position preservation verified')

  // 7. Verify Restart recreates the scenario deterministically
  scenario.resetScenario()
  assert(scenario.lifecycleState === 'READY', 'Restart must restore READY state')
  assert(clock.tick === 0 && clock.simTime === 0, 'Restart must reset clock to t = 0')
  clock.resume()
  for (let i = 0; i < 240; i++) {
    clock.advance(1 / 120)
    scenario.update()
  }
  const run1PosB = { ...aircraft.getState('fighter-b').position }
  const run1HdgB = aircraft.getState('fighter-b').headingRad

  scenario.resetScenario()
  clock.resume()
  for (let i = 0; i < 240; i++) {
    clock.advance(1 / 120)
    scenario.update()
  }
  const run2PosB = { ...aircraft.getState('fighter-b').position }
  const run2HdgB = aircraft.getState('fighter-b').headingRad
  assert(
    run1PosB.x === run2PosB.x &&
      run1PosB.y === run2PosB.y &&
      run1PosB.z === run2PosB.z &&
      run1HdgB === run2HdgB,
    'Restart must recreate the scenario with bit-exact deterministic state'
  )
  console.log('✓ 9. Deterministic Restart verified')

  // 8. Verify Free Flight, AAM, and SAM modes + pause, resume, single-step, speed scaling, and cameras
  scenario.setMode('free')
  assert(
    aircraft.isAircraftActive('fighter-a') && aircraft.isAircraftActive('fighter-b'),
    'Both aircraft active in Free Flight'
  )
  scenario.setMode('sam')
  assert(
    !aircraft.isAircraftActive('fighter-a') &&
      aircraft.isAircraftActive('fighter-b') &&
      scenario.samLauncher.active,
    'SAM mode activates ground launcher and Fighter B only'
  )

  clock.pause()
  const tickBeforeStep = clock.tick
  clock.step(1)
  clock.advance(0.016)
  assert(clock.tick === tickBeforeStep + 1, 'Single-step must advance exactly 1 tick while paused')

  clock.setTimeScale(2)
  assert(clock.timeScale === 2, 'Time scale update must work')
  clock.setTimeScale(1)

  const threeCam = new THREE.PerspectiveCamera(55, 16 / 9, 1, 200000)
  const rig = new CameraRig(threeCam, makeMockCanvas())
  rig.setTargetProvider(() => scenario.getCameraTargetState())
  for (const camMode of ['orbit', 'free', 'follow', 'chase'] as const) {
    rig.setMode(camMode)
    rig.update(1 / 60)
    assert(rig.mode === camMode, `Camera mode ${camMode} must work`)
  }
  rig.dispose()
  console.log('✓ 10. Free Flight, AAM, SAM, pause/resume/step/scale, and all 4 camera modes verified')

  // 9. Verify future countermeasure extension port operates independently of maneuver presets
  aircraft.setCountermeasureConfig('fighter-b', {
    mode: 'burst',
    burstCount: 3,
    releaseIntervalSec: 0.75
  })
  const cmCfg = aircraft.getCountermeasureConfig('fighter-b')
  assert(
    cmCfg.mode === 'burst' && cmCfg.burstCount === 3 && cmCfg.releaseIntervalSec === 0.75,
    'CountermeasureControllerPort must store burst/periodic/interval configuration independently'
  )
  console.log('✓ 11. CountermeasureControllerPort extension point verified')
  console.log('\nALL PHASE 3 REFINEMENT VERIFICATION CHECKS PASSED!')
}

runVerification()
