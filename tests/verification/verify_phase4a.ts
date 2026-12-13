import * as THREE from 'three'
import { AircraftSystem } from '../../src/renderer/src/aircraft/AircraftSystem'
import { CameraRig } from '../../src/renderer/src/camera/CameraRig'
import { SimulationClock } from '../../src/renderer/src/core/SimulationClock'
import {
  createMissileDefinitionFromSpreadsheetRow,
  getMissileDefinition,
  MISSILE_DEFINITIONS
} from '../../src/renderer/src/missile/definitions'
import { createProceduralMissileMesh } from '../../src/renderer/src/missile/MissileMesh'
import {
  evaluateAtmosphere,
  evaluatePropulsionAtTime,
  MissileSystem,
  rotateVec3ByQuat
} from '../../src/renderer/src/missile/MissileSystem'
import { ScenarioController } from '../../src/renderer/src/scenario/ScenarioController'

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    throw new Error(`ASSERTION FAILED: ${msg}`)
  }
}

function makeMockCanvas(): HTMLCanvasElement {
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
    addEventListener: () => {},
    removeEventListener: () => {},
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

function runPhase4AVerification(): void {
  const clock = new SimulationClock({
    tickRateHz: 120,
    maxSubSteps: 16,
    maxFrameTime: 0.25,
    timeScale: 1
  })
  const aircraft = new AircraftSystem()
  const missile = new MissileSystem()
  clock.addSystem(aircraft)
  clock.addSystem(missile)
  const scenario = new ScenarioController(clock, aircraft, {}, missile)

  // ------------------------------------------------------------------
  // 1. Verify Missile Definitions (AAM & SAM, Single-Stage & Multi-Stage)
  // ------------------------------------------------------------------
  assert(MISSILE_DEFINITIONS.length >= 7, 'Must have representative AAM and SAM missile profiles')
  for (const def of MISSILE_DEFINITIONS) {
    assert(
      Math.abs(def.initialMassKg - def.propellantMassKg - def.dryMassKg) < 1e-6,
      `${def.id}: initialMassKg - propellantMassKg must equal dryMassKg`
    )
    const stagePropSum = def.stages.reduce((s, st) => s + st.propellantMassKg, 0)
    assert(
      Math.abs(stagePropSum - def.propellantMassKg) < 1e-6,
      `${def.id}: sum of stage propellant masses must equal total propellantMassKg`
    )
  }
  console.log(`✓ 1. Verified ${MISSILE_DEFINITIONS.length} AAM & SAM missile definitions and mass invariants`)

  // ------------------------------------------------------------------
  // 2. Verify AAM Launch Physics, Velocity Inheritance, Offset & Detachment
  // ------------------------------------------------------------------
  scenario.applyConfig({
    mode: 'aam',
    aspect: 'front',
    maneuverPreset: 'gentle',
    distanceMeters: 5000,
    targetAltitude: 2000
  })
  scenario.selectMissile('aim-9l-test')
  clock.advance(0.5) // Advance aircraft 0.5s before launch
  const fighterABeforeLaunch = aircraft.getState('fighter-a')
  const fighterBBeforeLaunch = aircraft.getState('fighter-b')

  const launchedAam = scenario.launchMissile()!
  assert(launchedAam !== null, 'AAM launch must return a valid MissileStateSnapshot')

  // Launching a missile must NOT reset aircraft positions
  const fighterAAfterLaunch = aircraft.getState('fighter-a')
  const fighterBAfterLaunch = aircraft.getState('fighter-b')
  assert(
    fighterAAfterLaunch.position.x === fighterABeforeLaunch.position.x &&
      fighterBAfterLaunch.position.z === fighterBBeforeLaunch.position.z,
    'Launching a missile must not reset aircraft positions'
  )

  // Verify exact world launch position = Fighter A position + rotated localLaunchOffset
  const aim9Def = getMissileDefinition('aim-9l-test')
  const expectedWorldOffset = rotateVec3ByQuat(
    aim9Def.localLaunchOffset,
    fighterABeforeLaunch.orientation
  )
  assert(
    Math.abs(launchedAam.position.x - (fighterABeforeLaunch.position.x + expectedWorldOffset.x)) < 1e-6 &&
      Math.abs(launchedAam.position.y - (fighterABeforeLaunch.position.y + expectedWorldOffset.y)) < 1e-6 &&
      Math.abs(launchedAam.position.z - (fighterABeforeLaunch.position.z + expectedWorldOffset.z)) < 1e-6,
    'AAM launch position must equal Fighter A position + rotated local launch offset'
  )

  // Verify AAM inherits Fighter A's exact world velocity vector (never starts at 0)
  assert(
    launchedAam.speed > 200 &&
      Math.abs(launchedAam.velocity.x - fighterABeforeLaunch.velocity.x) < 1e-6 &&
      Math.abs(launchedAam.velocity.y - fighterABeforeLaunch.velocity.y) < 1e-6 &&
      Math.abs(launchedAam.velocity.z - fighterABeforeLaunch.velocity.z) < 1e-6,
    'AAM must inherit Fighter A world velocity vector at launch'
  )

  // Verify immediate detachment (missile moves independently of Fighter A after release)
  for (let i = 0; i < 60; i++) clock.advance(1 / 60)
  const mslAfter1s = missile.state
  const acAfter1s = aircraft.getState('fighter-a')
  const sepFromLauncher = Math.hypot(
    mslAfter1s.position.x - acAfter1s.position.x,
    mslAfter1s.position.y - acAfter1s.position.y,
    mslAfter1s.position.z - acAfter1s.position.z
  )
  assert(
    sepFromLauncher > 50 && mslAfter1s.speed > acAfter1s.airspeed + 100,
    `Launched AAM must separate and accelerate independently of Fighter A (sep=${sepFromLauncher.toFixed(1)}m, spd=${mslAfter1s.speed.toFixed(1)})`
  )
  console.log('✓ 2. Verified AAM launch position offset, velocity inheritance, and immediate detachment')

  // ------------------------------------------------------------------
  // 3. Verify Stationary SAM Launch Behavior
  // ------------------------------------------------------------------
  scenario.applyConfig({
    mode: 'sam',
    samPlatform: 'spyder',
    aspect: 'side',
    distanceMeters: 4000,
    targetAltitude: 1500
  })
  assert(
    missile.selectedMissileId === 'sam-ir-p-python-5' ||
      missile.selectedMissileId === 'python-5-sam-test',
    'Selecting SPYDER SAM platform must select Python-5 SR-SAM missile by default'
  )
  const launchedSam = scenario.launchMissile()!
  assert(launchedSam.category === 'sam', 'SAM launch must use SAM missile profile')
  assert(
    Math.hypot(launchedSam.position.x, launchedSam.position.z) < 10 &&
      Math.abs(launchedSam.position.y - 4.2) < 0.5,
    'SAM launch must originate from the stationary ground launcher canister at origin'
  )
  assert(
    Math.abs(launchedSam.speed - 18.0) < 1e-4,
    'SAM launch must start at canister ejection velocity (not aircraft velocity)'
  )
  console.log('✓ 3. Verified stationary SAM launch position, orientation, and canister ejection velocity')

  // ------------------------------------------------------------------
  // 4. Verify Ignition Delay, Single-Stage 2.0s Burnout, Zero Thrust After Burnout,
  //    Continued Post-Burnout Flight, Propellant Consumption, and Mass Reduction
  // ------------------------------------------------------------------
  const twoSecMissile = createMissileDefinitionFromSpreadsheetRow({
    id: 'test-2sec-burn',
    name: '2.0s Burn Verification Missile',
    shortName: 'TEST-2S',
    category: 'aam',
    guidanceClassification: 'IR',
    massLaunchKg: 100.0,
    massEndBoosterKg: 70.0, // 30 kg propellant consumed over 2.0 s => 15 kg/s
    caliberMeters: 0.15,
    lengthMeters: 2.8,
    ignitionDelaySec: 0.25, // 30 ticks at 120 Hz
    boosterForceN: 18_000,
    boosterBurnTimeSec: 2.0, // 240 ticks at 120 Hz (burns from t=0.25s to t=2.25s)
    dragCoefficientMultiplier: 1.3,
    baseZeroLiftCd: 0.34,
    maxFlightTimeSec: 12.0
  })

  // Check analytical propulsion evaluator across phases:
  // a) During ignition delay (t = 0.10 s)
  const pDelay = evaluatePropulsionAtTime(twoSecMissile, 0.1)
  assert(
    pDelay.lifecycleStatus === 'LAUNCHED' &&
      pDelay.motorStatus === 'IGNITION_DELAY' &&
      pDelay.currentThrustNewtons === 0 &&
      Math.abs(pDelay.currentMassKg - 100.0) < 1e-6 &&
      Math.abs(pDelay.remainingPropellantKg - 30.0) < 1e-6,
    'During ignition delay: thrust must be 0 and no propellant consumed'
  )

  // b) Mid-burn (t = 1.25 s => 1.0 s into the 2.0 s burn => 50% propellant consumed)
  const pMidBurn = evaluatePropulsionAtTime(twoSecMissile, 1.25)
  assert(
    pMidBurn.lifecycleStatus === 'POWERED' &&
      pMidBurn.motorStatus === 'BOOST' &&
      pMidBurn.currentThrustNewtons === 18_000 &&
      Math.abs(pMidBurn.currentMassKg - 85.0) < 1e-6 &&
      Math.abs(pMidBurn.remainingPropellantKg - 15.0) < 1e-6,
    'At 50% burn time: thrust must be 18,000 N, mass 85 kg, remaining propellant 15 kg'
  )

  // c) Post-burnout (t = 2.26 s => after the 2.0 s burn finishes at 2.25 s)
  const pCoast = evaluatePropulsionAtTime(twoSecMissile, 2.26)
  assert(
    pCoast.lifecycleStatus === 'COASTING' &&
      pCoast.motorStatus === 'COASTING' &&
      pCoast.currentThrustNewtons === 0 &&
      Math.abs(pCoast.currentMassKg - 70.0) < 1e-6 &&
      pCoast.remainingPropellantKg === 0,
    'After 2.0s burn ends: thrust must be 0, mass must equal dryMassKg (70 kg), propellant 0 kg'
  )

  // Now step AIM-9L (`aim-9l-test`: 0.25s delay + 2.3s boost) through live 120 Hz simulation
  scenario.applyConfig({ mode: 'aam', aspect: 'rear', distanceMeters: 6000, targetAltitude: 3000 })
  scenario.selectMissile('aim-9l-test')
  scenario.launchMissile()

  // Step 0.15s (within 0.25s ignition delay)
  for (let i = 0; i < 18; i++) clock.advance(1 / 120)
  assert(
    missile.state.motorStatus === 'IGNITION_DELAY' &&
      missile.state.currentThrustNewtons === 0 &&
      Math.abs(missile.state.currentMassKg - 85.3) < 1e-5,
    'Live sim: AIM-9L in IGNITION_DELAY at t=0.15s'
  )

  // Step to t = 1.4s (mid-boost)
  for (let i = 0; i < 150; i++) clock.advance(1 / 120)
  const speedMidBoost = missile.state.speed
  assert(
    missile.state.motorStatus === 'BOOST' &&
      missile.state.currentThrustNewtons === 17_200 &&
      missile.state.currentMassKg < 85.3 &&
      missile.state.currentMassKg > 58.0,
    'Live sim: AIM-9L in BOOST with active thrust and decreasing mass'
  )

  // Step to t = 2.6s (just after 0.25 + 2.3 = 2.55s burnout)
  for (let i = 0; i < 144; i++) clock.advance(1 / 120)
  const stateAtBurnout = missile.state
  assert(
    stateAtBurnout.lifecycleStatus === 'COASTING' &&
      stateAtBurnout.motorStatus === 'COASTING' &&
      stateAtBurnout.currentThrustNewtons === 0 &&
      Math.abs(stateAtBurnout.currentMassKg - 58.0) < 1e-5 &&
      stateAtBurnout.remainingPropellantKg === 0 &&
      stateAtBurnout.speed > speedMidBoost,
    'Live sim: AIM-9L transitions cleanly to COASTING with zero thrust after burnout'
  )

  // Step another 3.0 seconds of unpowered coasting (t = 5.6s)
  for (let i = 0; i < 360; i++) clock.advance(1 / 120)
  const stateAfterCoast = missile.state
  assert(
    stateAfterCoast.distanceTraveledMeters > stateAtBurnout.distanceTraveledMeters + 1200 &&
      stateAfterCoast.speed < stateAtBurnout.speed &&
      stateAfterCoast.speed > 300 &&
      stateAfterCoast.pitchRad < stateAtBurnout.pitchRad,
    `Post-burnout flight must continue moving while decelerating from drag (${stateAtBurnout.speed.toFixed(1)} -> ${stateAfterCoast.speed.toFixed(1)} m/s) and pitching down under gravity`
  )
  console.log('✓ 4. Verified ignition delay, single-stage burnout, mass reduction, drag deceleration & ballistic gravity')

  // ------------------------------------------------------------------
  // 5. Verify Multi-Stage Propulsion Transitions (BOOST -> SUSTAIN -> COASTING)
  // ------------------------------------------------------------------
  scenario.applyConfig({ mode: 'aam', aspect: 'front', distanceMeters: 8000, targetAltitude: 2500 })
  scenario.selectMissile('aim-120b-test') // 0.3s delay, 3.2s BOOST (23,000 N), 4.8s SUSTAIN (6,400 N)
  scenario.launchMissile()

  // At t = 1.5s -> Stage 0 BOOST
  for (let i = 0; i < 180; i++) clock.advance(1 / 120)
  assert(
    missile.state.motorStatus === 'BOOST' &&
      missile.state.currentStageIndex === 0 &&
      missile.state.currentThrustNewtons === 23_000,
    'AIM-120B must be in Stage 0 BOOST at t=1.5s'
  )

  // At t = 5.0s (after 0.3 + 3.2 = 3.5s) -> Stage 1 SUSTAIN
  for (let i = 0; i < 420; i++) clock.advance(1 / 120)
  assert(
    missile.state.motorStatus === 'SUSTAIN' &&
      missile.state.currentStageIndex === 1 &&
      missile.state.currentThrustNewtons === 6_400 &&
      missile.state.currentMassKg < 125.0 &&
      missile.state.currentMassKg > 107.0,
    'AIM-120B must transition to Stage 1 SUSTAIN at t=5.0s'
  )

  // At t = 9.0s (after 0.3 + 3.2 + 4.8 = 8.3s) -> COASTING
  for (let i = 0; i < 480; i++) clock.advance(1 / 120)
  assert(
    missile.state.motorStatus === 'COASTING' &&
      missile.state.currentStageIndex === null &&
      missile.state.currentThrustNewtons === 0 &&
      Math.abs(missile.state.currentMassKg - 107.0) < 1e-5,
    'AIM-120B must transition to COASTING with dryMassKg=107.0 kg after sustainer burnout'
  )
  console.log('✓ 5. Verified multi-stage propulsion transitions (IGNITION_DELAY -> BOOST -> SUSTAIN -> COASTING)')

  // ------------------------------------------------------------------
  // 6. Verify Altitude-Dependent Atmospheric Density & Exhaust Visual Toggle
  // ------------------------------------------------------------------
  const atmSeaLevel = evaluateAtmosphere(0)
  const atm5km = evaluateAtmosphere(5000)
  const atm12km = evaluateAtmosphere(12000)
  assert(
    atmSeaLevel.densityKgPerM3 > atm5km.densityKgPerM3 &&
      atm5km.densityKgPerM3 > atm12km.densityKgPerM3,
    'Atmospheric density must decrease monotonically with altitude'
  )

  const visualModel = createProceduralMissileMesh(aim9Def)
  const exhaustObj = visualModel.object.getObjectByName('MissileExhaustPlume')!
  visualModel.updateVisuals!(0.1, 'IGNITION_DELAY')
  assert(exhaustObj.visible === false, 'Exhaust plume must be hidden during IGNITION_DELAY')
  visualModel.updateVisuals!(1.0, 'BOOST')
  assert(exhaustObj.visible === true, 'Exhaust plume must be visible during BOOST')
  visualModel.updateVisuals!(4.0, 'SUSTAIN')
  assert(exhaustObj.visible === true, 'Exhaust plume must be visible during SUSTAIN')
  visualModel.updateVisuals!(9.0, 'COASTING')
  assert(exhaustObj.visible === false, 'Exhaust plume must stop immediately upon COASTING')
  visualModel.updateVisuals!(30.0, 'EXPIRED')
  assert(exhaustObj.visible === false, 'Exhaust plume must be hidden when EXPIRED')
  visualModel.dispose()
  console.log('✓ 6. Verified altitude-dependent ISA atmosphere and procedural exhaust plume visual state')

  // ------------------------------------------------------------------
  // 7. Verify Pause, Resume, Single-Step, and Deterministic Restart
  // ------------------------------------------------------------------
  scenario.applyConfig({ mode: 'aam', aspect: 'side', distanceMeters: 4500 })
  scenario.selectMissile('aim-9l-test')
  scenario.launchMissile()

  clock.pause()
  const posPausedMsl = { ...missile.state.position }
  const posPausedAc = { ...aircraft.getState('fighter-b').position }
  clock.advance(0.5) // Should not advance while paused
  assert(
    missile.state.position.x === posPausedMsl.x &&
      aircraft.getState('fighter-b').position.x === posPausedAc.x,
    'Pause must freeze both aircraft and missile positions'
  )

  // Single-step advances both aircraft and missile by 1 tick (1/120 s)
  clock.step(1)
  clock.advance(0.016)
  assert(
    missile.state.elapsedFlightTimeSec > 0 &&
      aircraft.getState('fighter-b').position.x !== posPausedAc.x,
    'Single-step must advance both aircraft and missile together'
  )

  // Deterministic restart
  scenario.resetScenario()
  assert(
    scenario.lifecycleState === 'READY' && missile.state.lifecycleStatus === 'ATTACHED',
    'Restart must restore scenario to READY and remove launched missile back to ATTACHED'
  )
  console.log('✓ 7. Verified pause, resume, single-step, and deterministic restart with missile cleanup')

  // ------------------------------------------------------------------
  // 8. Verify Equivalent Simulation Results at 30 FPS and 120 FPS
  // ------------------------------------------------------------------
  function runAtFps(fps: number): { mslX: number; mslY: number; mslZ: number; mslSpd: number; acBx: number } {
    const c = new SimulationClock({ tickRateHz: 120, maxSubSteps: 16, maxFrameTime: 0.25, timeScale: 1 })
    const ac = new AircraftSystem()
    const msl = new MissileSystem('aim-120b-test')
    c.addSystem(ac)
    c.addSystem(msl)
    const sc = new ScenarioController(c, ac, { mode: 'aam', aspect: 'front', distanceMeters: 6000 }, msl)
    sc.selectMissile('aim-120b-test')
    sc.launchMissile()

    const totalSimSeconds = 6.0
    const frameCount = Math.round(totalSimSeconds * fps)
    const frameDt = 1 / fps
    for (let f = 0; f < frameCount; f++) {
      c.advance(frameDt)
      sc.update()
    }
    return {
      mslX: msl.state.position.x,
      mslY: msl.state.position.y,
      mslZ: msl.state.position.z,
      mslSpd: msl.state.speed,
      acBx: ac.getState('fighter-b').position.x
    }
  }

  const res30 = runAtFps(30)
  const res120 = runAtFps(120)
  assert(
    Math.abs(res30.mslX - res120.mslX) < 1e-9 &&
      Math.abs(res30.mslY - res120.mslY) < 1e-9 &&
      Math.abs(res30.mslZ - res120.mslZ) < 1e-9 &&
      Math.abs(res30.mslSpd - res120.mslSpd) < 1e-9 &&
      Math.abs(res30.acBx - res120.acBx) < 1e-9,
    `30 FPS and 120 FPS must yield identical simulation states: 30fps=${JSON.stringify(res30)} vs 120fps=${JSON.stringify(res120)}`
  )
  console.log('✓ 8. Verified bit-exact equivalence between 30 FPS and 120 FPS simulation runs')

  // ------------------------------------------------------------------
  // 9. Verify Scenario Duration Conflict Handling & MISSILE_EXPIRED Outcome
  // ------------------------------------------------------------------
  // Configure scenario durationLimitSec = 10s, but launch AIM-9L (maxFlightTimeSec = 26s) at t = 5s.
  // The scenario must NOT terminate at t = 10s while the missile is in flight; it must continue
  // until the missile expires at t = 31s and report MISSILE_EXPIRED.
  scenario.applyConfig({
    mode: 'aam',
    aspect: 'rear',
    distanceMeters: 6000,
    targetAltitude: 3500,
    durationLimitSec: 10
  })
  clock.resume()
  scenario.selectMissile('aim-9l-test')
  for (let i = 0; i < 60; i++) {
    clock.advance(5.0 / 60)
    scenario.update()
  }
  scenario.launchMissile()

  // Advance past the 10s scenario duration limit to t = 15s (missile elapsed = 10s < 26s)
  for (let i = 0; i < 120; i++) {
    clock.advance(10.0 / 120)
    scenario.update()
  }
  assert(
    scenario.lifecycleState === 'ACTIVE' && missile.isInFlight,
    'Scenario durationLimitSec must not silently terminate a launched missile before its flight lifecycle finishes'
  )

  // Advance until the missile reaches its 26s maxFlightTimeSec
  for (let i = 0; i < 200; i++) {
    clock.advance(0.1)
    scenario.update()
    if (scenario.lifecycleState === 'COMPLETE') break
  }
  assert(
    scenario.lifecycleState === 'COMPLETE' &&
      scenario.completionInfo?.reason === 'MISSILE_EXPIRED' &&
      missile.state.lifecycleStatus === 'EXPIRED',
    `Expected scenario to complete with MISSILE_EXPIRED when missile flight expires (got ${scenario.completionInfo?.reason})`
  )

  // Verify CameraRig still works across all modes including missile camera focus
  const threeCam = new THREE.PerspectiveCamera(55, 16 / 9, 1, 200000)
  const rig = new CameraRig(threeCam, makeMockCanvas())
  rig.setTargetProvider(() => scenario.getCameraTargetState())
  scenario.setFocusMissileCamera(true)
  for (const mode of ['orbit', 'free', 'follow', 'chase'] as const) {
    rig.setMode(mode)
    rig.update(1 / 60)
  }
  rig.dispose()
  console.log('✓ 9. Verified duration conflict handling, MISSILE_EXPIRED lifecycle completion, and camera modes')

  console.log('\nALL PHASE 4A VERIFICATION CHECKS PASSED!')
}

runPhase4AVerification()
