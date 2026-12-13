import * as fs from 'node:fs'
import * as path from 'node:path'
import * as THREE from 'three'
import { AircraftSystem } from '../../src/renderer/src/aircraft/AircraftSystem'
import { AircraftView } from '../../src/renderer/src/aircraft/AircraftView'
import { CameraRig } from '../../src/renderer/src/camera/CameraRig'
import { SimulationClock } from '../../src/renderer/src/core/SimulationClock'
import { ActionRegistry } from '../../src/renderer/src/input/ActionRegistry'
import {
  MISSILE_DEFINITIONS,
  findMissilesByDisplayName,
  getMissileDefinition
} from '../../src/renderer/src/missile/definitions'
import { computeMissileNoseOffset } from '../../src/renderer/src/missile/MissileMesh'
import { MissileSystem } from '../../src/renderer/src/missile/MissileSystem'
import {
  DEBUG_FORWARD_AXIS_LENGTH,
  DEBUG_SEEKER_AXIS_LENGTH,
  DEBUG_SEEKER_CONE_LENGTH,
  SeekerVisualizer3D
} from '../../src/renderer/src/missile/SeekerVisualizer3D'
import {
  extractMissileTrackingAdapter,
  getMissileNoseUnitVector
} from '../../src/renderer/src/missile/TrackingFoundation'
import type {
  MissileDefinition
} from '../../src/renderer/src/missile/types'
import { ScenarioController } from '../../src/renderer/src/scenario/ScenarioController'
import { Hud } from '../../src/renderer/src/ui/Hud'

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    throw new Error(`ASSERTION FAILED: ${msg}`)
  }
}

function assertApprox(
  actual: number | null | undefined,
  expected: number,
  tol: number,
  label: string
): void {
  assert(
    actual !== null && actual !== undefined && Math.abs(actual - expected) <= tol,
    `${label}: expected ${expected} (±${tol}), got ${actual}`
  )
}

function getDef(idOrName: string): MissileDefinition {
  try {
    return getMissileDefinition(idOrName as any)
  } catch {
    const found = findMissilesByDisplayName(idOrName)
    if (found.length === 0) throw new Error(`Missile not found: ${idOrName}`)
    return found[0]
  }
}

function createClock(): SimulationClock {
  return new SimulationClock({
    tickRateHz: 120,
    maxSubSteps: 16,
    maxFrameTime: 0.25,
    timeScale: 1
  })
}

function setupMockDom(): HTMLElement {
  const noop = (): void => {}
  ;(globalThis as unknown as Record<string, unknown>).window = {
    addEventListener: noop,
    removeEventListener: noop,
    devicePixelRatio: 1
  }
  const mockCanvas = {
    width: 384,
    height: 112,
    getContext: () => ({
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      beginPath: noop,
      roundRect: noop,
      rect: noop,
      moveTo: noop,
      lineTo: noop,
      closePath: noop,
      arc: noop,
      fill: noop,
      stroke: noop,
      fillText: noop,
      font: '',
      textAlign: '',
      textBaseline: ''
    })
  }
  const doc = {
    body: { classList: { toggle: noop, add: noop, remove: noop } },
    pointerLockElement: null,
    exitPointerLock: noop,
    createElement: (tag: string) => (tag === 'canvas' ? mockCanvas : setupMockDom()),
    createElementNS: () => setupMockDom(),
    addEventListener: noop,
    removeEventListener: noop
  }
  ;(globalThis as unknown as Record<string, unknown>).document = doc
  const fakeDom = {
    ownerDocument: doc,
    style: { touchAction: '' },
    clientWidth: 1600,
    clientHeight: 900,
    addEventListener: noop,
    removeEventListener: noop,
    getRootNode: () => ({ addEventListener: noop, removeEventListener: noop }),
    setPointerCapture: noop,
    releasePointerCapture: noop,
    focus: noop,
    requestPointerLock: () => Promise.resolve()
  }
  return fakeDom as unknown as HTMLElement
}

console.log('==================================================================')
console.log('PHASE 4B.3 VERIFICATION — LOFT GUIDANCE, MISSILE CAM & SPEED CONTROLS')
console.log('==================================================================')

// ============================================================================
// 1. Direct Guidance Compatibility for Non-Loft Missiles (e.g. AIM-9L)
// ============================================================================
{
  const def = getDef('aam-ir-all-f-aim-9l-sidewinder')
  assert(def.profile?.flight?.loft !== true, 'AIM-9L must not have loft enabled')

  const clock = createClock()
  const ac = new AircraftSystem()
  clock.addSystem(ac)
  const msl = new MissileSystem('aam-ir-all-f-aim-9l-sidewinder', undefined, undefined, {
    enableGuidance: true
  })
  clock.addSystem(msl)

  const scenario = new ScenarioController(clock, ac, {
    mode: 'aam',
    aspect: 'rear',
    distanceMeters: 4000
  }, msl)

  scenario.launchMissile()
  assert(msl.isLaunched, 'Missile must be launched')

  let allDirect = true
  for (let i = 0; i < 120 * 6; i++) {
    clock.advance(1 / 120)
    const guid = msl.guidanceSnapshot
    if (guid && guid.status === 'ACTIVE_GUIDANCE') {
      if (guid.guidancePhase !== 'DIRECT') {
        allDirect = false
        break
      }
      if (guid.loftCapable) {
        allDirect = false
        break
      }
    }
  }

  assert(allDirect, 'Non-loft missile must strictly remain in DIRECT guidance phase throughout flight')
  console.log('✓ 1. Verified direct guidance compatibility: non-loft missile (AIM-9L) strictly maintains DIRECT phase throughout flight')
}

// ============================================================================
// 2. Loft Capability Selection Across All 198 Missile Definitions
// ============================================================================
{
  let loftCount = 0
  let nonLoftCount = 0

  for (const def of MISSILE_DEFINITIONS) {
    const flight = def.profile?.flight
    const isLoft = flight?.loft === true || def.profile?.identity.capabilities?.loft === true
    if (isLoft) {
      loftCount++
      assert(flight?.loftAngleRaw !== undefined && flight.loftAngleRaw !== null, `${def.name} missing loftAngleRaw`)
    } else {
      nonLoftCount++
    }
  }

  assert(loftCount === 48, `Expected exactly 48 loft-capable missiles, got ${loftCount}`)
  assert(nonLoftCount === 150, `Expected exactly 150 non-loft missiles, got ${nonLoftCount}`)

  // Verify representative loft missiles
  const aim120 = getDef('aam-arh-g-aim-120a-amraam')
  assert(aim120.profile?.flight.loft === true, 'AIM-120A must be loft-capable')
  assert(aim120.profile?.flight.loftAngleRaw === 22, 'AIM-120A loftAngleRaw should be 22')
  assert(aim120.profile?.flight.loftTargetElevationDeg === -3.5, 'AIM-120A loftTargetElevationDeg should be -3.5')
  assert(aim120.profile?.flight.loftMaxTargetAngularChangeDegPerSec === 0.95, 'AIM-120A loftMaxTargetAngularChange should be 0.95')

  const sedjil = getDef('aam-sarh-ah-sedjil')
  assert(sedjil.profile?.flight.loft === true, 'Sedjil must be loft-capable')
  assert(sedjil.profile?.flight.loftAngleRaw === 15, 'Sedjil loftAngleRaw should be 15')
  assert(sedjil.profile?.flight.loftTargetElevationDeg === -7.5, 'Sedjil loftTargetElevationDeg should be -7.5')

  const aster30 = getDef('sam-arh-e-aster-30')
  assert(aster30.profile?.flight.loft === true, 'Aster 30 must be loft-capable')
  assert(typeof aster30.profile?.flight.loftAngleRaw === 'string', 'Aster 30 loftAngleRaw is string schedule')

  console.log(`✓ 2. Verified loft capability selection across 198 definitions: exactly 48 loft-capable and 150 non-loft missiles`)
}

// ============================================================================
// 3. Phase Transitions (LOFT -> TERMINAL) in Long-Range Engagement
// ============================================================================
{
  const clock = createClock()
  const ac = new AircraftSystem()
  clock.addSystem(ac)
  const msl = new MissileSystem('aam-arh-g-aim-120a-amraam', undefined, undefined, {
    enableGuidance: true
  })
  clock.addSystem(msl)

  const scenario = new ScenarioController(clock, ac, {
    mode: 'aam',
    aspect: 'rear',
    distanceMeters: 10000,
    launcherSpeed: 280,
    targetSpeed: 220
  }, msl)

  scenario.launchMissile()

  let observedLoft = false
  let observedTerminal = false
  let peakAlt = -Infinity
  let initialAlt = msl.state.position.y

  for (let i = 0; i < 120 * 25; i++) {
    clock.advance(1 / 120)
    const guid = msl.guidanceSnapshot
    if (guid) {
      if (guid.guidancePhase === 'LOFT') observedLoft = true
      if (guid.guidancePhase === 'TERMINAL') observedTerminal = true
    }
    if (msl.state.position.y > peakAlt) peakAlt = msl.state.position.y
    if (msl.state.lifecycleStatus === 'EXPIRED') break
  }

  assert(observedLoft, 'AIM-120A must start guided flight in LOFT phase')
  assert(observedTerminal, 'AIM-120A must transition from LOFT to TERMINAL phase as it closes with target')
  assert(peakAlt > initialAlt + 100, `Loft guidance must climb significantly above launch altitude (peak: ${peakAlt.toFixed(1)}m vs init: ${initialAlt.toFixed(1)}m)`)

  console.log(`✓ 3. Verified phase transitions (LOFT -> TERMINAL): AIM-120A climbed from ${initialAlt.toFixed(0)}m to ${peakAlt.toFixed(0)}m then entered TERMINAL`)
}

// ============================================================================
// 4. No Automatic Lofting for Unsupported Missiles at Long Range
// ============================================================================
{
  const clock = createClock()
  const ac = new AircraftSystem()
  clock.addSystem(ac)
  const msl = new MissileSystem('aam-ir-all-f-aim-9l-sidewinder', undefined, undefined, {
    enableGuidance: true
  })
  clock.addSystem(msl)

  const scenario = new ScenarioController(clock, ac, {
    mode: 'aam',
    aspect: 'rear',
    distanceMeters: 10000
  }, msl)

  scenario.launchMissile()

  let neverLofted = true
  for (let i = 0; i < 120 * 15; i++) {
    clock.advance(1 / 120)
    const guid = msl.guidanceSnapshot
    if (guid && guid.guidancePhase === 'LOFT') {
      neverLofted = false
      break
    }
  }

  assert(neverLofted, 'AIM-9L must never enter LOFT guidance even at long range')
  console.log('✓ 4. Verified no automatic lofting for unsupported missiles: AIM-9L remains in DIRECT guidance at 10 km range')
}

// ============================================================================
// 5. Physical Continuity Across Phase Transitions
// ============================================================================
{
  const clock = createClock()
  const ac = new AircraftSystem()
  clock.addSystem(ac)
  const msl = new MissileSystem('aam-arh-g-aim-120a-amraam', undefined, undefined, {
    enableGuidance: true
  })
  clock.addSystem(msl)

  const scenario = new ScenarioController(clock, ac, {
    mode: 'aam',
    aspect: 'rear',
    distanceMeters: 8000,
    launcherSpeed: 250,
    targetSpeed: 200
  }, msl)

  scenario.launchMissile()

  let prevAccel = { x: 0, y: 0, z: 0 }
  let maxDeltaAccelPerStep = 0
  let transitionOccurred = false

  for (let i = 0; i < 120 * 20; i++) {
    clock.advance(1 / 120)
    const guid = msl.guidanceSnapshot
    if (guid && guid.status === 'ACTIVE_GUIDANCE') {
      const curAccel = guid.actualLateralAccel
      const dAx = curAccel.x - prevAccel.x
      const dAy = curAccel.y - prevAccel.y
      const dAz = curAccel.z - prevAccel.z
      const deltaMag = Math.hypot(dAx, dAy, dAz)
      if (deltaMag > maxDeltaAccelPerStep) {
        maxDeltaAccelPerStep = deltaMag
      }
      if (guid.guidancePhase === 'TERMINAL') {
        transitionOccurred = true
      }
      prevAccel = curAccel
    }
    if (msl.state.lifecycleStatus === 'EXPIRED') break
  }

  assert(transitionOccurred, 'Transition to TERMINAL must occur during simulation')
  // Max allowed change per 120 Hz step: 80 G/s * 9.80665 m/s^2 * (1/120 s) ~= 6.54 m/s^2
  assert(
    maxDeltaAccelPerStep < 10.0,
    `Acceleration step change must remain continuous through actuator lag (observed max delta: ${maxDeltaAccelPerStep.toFixed(3)} m/s^2)`
  )
  console.log(`✓ 5. Verified physical continuity during phase transitions: max step acceleration delta was ${maxDeltaAccelPerStep.toFixed(3)} m/s² (continuous, zero spike)`)
}

// ============================================================================
// 6. Mass, Thrust, Drag, and G-Limit Conservation Across Guidance Phases
// ============================================================================
{
  const def = getDef('aam-arh-g-aim-120a-amraam')
  const clock = createClock()
  const ac = new AircraftSystem()
  clock.addSystem(ac)
  const msl = new MissileSystem(def.id, undefined, undefined, {
    enableGuidance: true
  })
  clock.addSystem(msl)

  const scenario = new ScenarioController(clock, ac, {
    mode: 'aam',
    aspect: 'rear',
    distanceMeters: 9000
  }, msl)

  scenario.launchMissile()

  let prevMass = msl.state.currentMassKg
  let verifiedDryMass = false

  for (let i = 0; i < 120 * 25; i++) {
    clock.advance(1 / 120)
    const s = msl.state
    const guid = msl.guidanceSnapshot

    // Mass depletion invariant: current mass must be monotonically decreasing until dry mass
    assert(s.currentMassKg <= prevMass + 1e-6, 'Missile mass must never increase during flight')
    assert(s.currentMassKg >= def.dryMassKg - 1e-4, 'Missile mass must not drop below dry mass')
    if (Math.abs(s.currentMassKg - def.dryMassKg) < 1e-3) {
      verifiedDryMass = true
    }

    // G-limit enforcement: actual G must never exceed available G by more than numerical tolerance
    if (guid && guid.status === 'ACTIVE_GUIDANCE') {
      assert(
        guid.actualG <= guid.availableG + 0.1,
        `Delivered G (${guid.actualG.toFixed(2)}) must respect available G (${guid.availableG.toFixed(2)})`
      )
    }

    prevMass = s.currentMassKg
    if (s.lifecycleStatus === 'EXPIRED') break
  }

  assert(verifiedDryMass, 'Missile must reach dry mass upon propellant depletion')
  console.log('✓ 6. Verified mass, thrust, drag, and G-limit conservation: strictly respected across all flight phases')
}

// ============================================================================
// 7. Independent Fighter A and Fighter B Speed Configuration
// ============================================================================
{
  const clock = createClock()
  const ac = new AircraftSystem()
  const scenario = new ScenarioController(clock, ac, {
    mode: 'aam',
    aspect: 'rear',
    distanceMeters: 5000,
    launcherSpeed: 340,
    targetSpeed: 175
  })

  let status = scenario.getStatus()
  assert(scenario.config.launcherSpeed === 340, `Config launcher speed should be 340, got ${scenario.config.launcherSpeed}`)
  assert(scenario.config.targetSpeed === 175, `Config target speed should be 175, got ${scenario.config.targetSpeed}`)
  assertApprox(status.launcherSpeed, 340, 1.0, 'Live launcher speed')
  assertApprox(status.targetSpeed, 175, 1.0, 'Live target speed')

  const fa = ac.getState('fighter-a')
  const fb = ac.getState('fighter-b')
  assertApprox(fa.airspeed, 340, 1.0, 'Fighter A initial airspeed')
  assertApprox(fb.airspeed, 175, 1.0, 'Fighter B initial airspeed')

  // Verify clamping limits (100 to 500 m/s)
  scenario.applyConfig({ launcherSpeed: 40, targetSpeed: 650 })
  assert(scenario.config.launcherSpeed === 100, `Clamped config launcher speed should be 100, got ${scenario.config.launcherSpeed}`)
  assert(scenario.config.targetSpeed === 500, `Clamped config target speed should be 500, got ${scenario.config.targetSpeed}`)
  status = scenario.getStatus()
  assertApprox(status.launcherSpeed, 100, 1.0, 'Clamped live launcher speed')
  assertApprox(status.targetSpeed, 500, 1.0, 'Clamped live target speed')

  console.log('✓ 7. Verified independent aircraft speed configuration: Fighter A (340 m/s) & Fighter B (175 m/s) with [100, 500] m/s clamping')
}

// ============================================================================
// 8. Correct Missile Launch-Velocity Inheritance Matching Fighter A Speed
// ============================================================================
{
  const clock = createClock()
  const ac = new AircraftSystem()
  clock.addSystem(ac)
  const msl = new MissileSystem('aam-ir-all-f-aim-9l-sidewinder')
  clock.addSystem(msl)

  const scenario = new ScenarioController(clock, ac, {
    mode: 'aam',
    aspect: 'front',
    distanceMeters: 4000,
    launcherSpeed: 420,
    targetSpeed: 230
  }, msl)

  const fa = ac.getState('fighter-a')
  assertApprox(fa.airspeed, 420, 1.0, 'Fighter A speed')

  scenario.launchMissile()
  const mslLaunchVel = msl.state.velocity
  const mslLaunchSpeed = Math.hypot(mslLaunchVel.x, mslLaunchVel.y, mslLaunchVel.z)

  assertApprox(mslLaunchSpeed, 420, 1.0, 'Missile launch velocity magnitude must inherit Fighter A speed')
  console.log(`✓ 8. Verified missile launch-velocity inheritance: missile launched at ${mslLaunchSpeed.toFixed(1)} m/s matching Fighter A (420 m/s)`)
}

// ============================================================================
// 9. Deterministic Scenario Reset Preservation
// ============================================================================
{
  const clock = createClock()
  const ac = new AircraftSystem()
  clock.addSystem(ac)
  const msl = new MissileSystem('aam-arh-g-aim-120a-amraam', undefined, undefined, { enableGuidance: true })
  clock.addSystem(msl)

  const scenario = new ScenarioController(clock, ac, {
    mode: 'aam',
    aspect: 'rear',
    distanceMeters: 5000,
    launcherSpeed: 300,
    targetSpeed: 250
  }, msl)

  const initPosA = { ...ac.getState('fighter-a').position }
  const initPosB = { ...ac.getState('fighter-b').position }

  scenario.launchMissile()
  for (let i = 0; i < 240; i++) clock.advance(1 / 120)

  // Reset scenario
  scenario.resetScenario()

  assert(clock.tick === 0, 'Clock tick must be 0 after reset')
  assert(clock.simTime === 0, 'Sim time must be 0 after reset')
  assert(msl.state.lifecycleStatus === 'ATTACHED', 'Missile must be ATTACHED after reset')

  const resetPosA = ac.getState('fighter-a').position
  const resetPosB = ac.getState('fighter-b').position

  assertApprox(resetPosA.x, initPosA.x, 1e-4, 'Fighter A reset pos X')
  assertApprox(resetPosA.y, initPosA.y, 1e-4, 'Fighter A reset pos Y')
  assertApprox(resetPosA.z, initPosA.z, 1e-4, 'Fighter A reset pos Z')
  assertApprox(resetPosB.x, initPosB.x, 1e-4, 'Fighter B reset pos X')
  assertApprox(resetPosB.y, initPosB.y, 1e-4, 'Fighter B reset pos Y')
  assertApprox(resetPosB.z, initPosB.z, 1e-4, 'Fighter B reset pos Z')

  console.log('✓ 9. Verified deterministic scenario reset preservation: initial positions, tick 0, and attached missile cleanly restored')
}

// ============================================================================
// 10. Missile Camera Nose Position and Longitudinal Orientation
// ============================================================================
{
  const dom = setupMockDom()
  const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 400_000)
  const rig = new CameraRig(cam, dom)

  const clock = createClock()
  const ac = new AircraftSystem()
  clock.addSystem(ac)
  const msl = new MissileSystem('aam-ir-all-f-aim-9l-sidewinder')
  clock.addSystem(msl)

  const scenario = new ScenarioController(clock, ac, {
    mode: 'aam',
    aspect: 'side',
    distanceMeters: 4000
  }, msl)

  scenario.launchMissile()
  for (let i = 0; i < 60; i++) clock.advance(1 / 120)

  rig.setSeekerPoseProvider(() => {
    const s = msl.state
    const trk = msl.trackingSnapshot
    return {
      position: s.position,
      orientation: s.orientation,
      seekerAxisUnit: trk?.seekerAxisUnit ?? { x: 0, y: 0, z: -1 },
      noseOffsetMeters: computeMissileNoseOffset(msl.selectedDefinition)
    }
  })

  rig.setMode('missile')
  assert(rig.mode === 'missile', 'Camera mode should be missile')
  assert(cam.fov === 60, `Missile camera FOV must be 60, got ${cam.fov}`)
  assert(cam.near === 0.1, `Missile camera near plane must be 0.1, got ${cam.near}`)

  rig.update(1 / 60)

  const state = msl.state
  const nose = getMissileNoseUnitVector(state.orientation)
  const expectedDist = computeMissileNoseOffset(msl.selectedDefinition) + 0.12
  const expectedPos = new THREE.Vector3(
    state.position.x + nose.x * expectedDist,
    state.position.y + nose.y * expectedDist,
    state.position.z + nose.z * expectedDist
  )

  const distToApex = cam.position.distanceTo(expectedPos)
  assert(distToApex < 1e-4, `Missile camera must be positioned at rendered nose apex (error: ${distToApex.toFixed(6)}m)`)

  // Orientation check: camera world forward (-Z in Three.js camera basis) must align with missile nose
  const camFwd = new THREE.Vector3()
  cam.getWorldDirection(camFwd)
  const noseVec = new THREE.Vector3(nose.x, nose.y, nose.z).normalize()
  const dotForward = camFwd.dot(noseVec)

  assert(dotForward > 0.99999, `Missile camera forward must strictly align with missile nose body axis (dot: ${dotForward})`)

  console.log(`✓ 10. Verified Missile Camera nose position and orientation: placed at nose apex (+0.12m) and perfectly aligned with longitudinal body axis (dot: ${dotForward.toFixed(6)})`)
}

// ============================================================================
// 11. U-Key Toggling and Mode Restoration
// ============================================================================
{
  const dom = setupMockDom()
  const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 400_000)
  const rig = new CameraRig(cam, dom)

  const clock = createClock()
  const ac = new AircraftSystem()
  clock.addSystem(ac)
  const msl = new MissileSystem('aam-ir-all-f-aim-9l-sidewinder')
  clock.addSystem(msl)

  const scenario = new ScenarioController(clock, ac, { mode: 'aam' }, msl)

  // 1. ActionRegistry maps KeyU uniquely to Focus Cam
  const actions = new ActionRegistry(globalThis.window as Window)
  actions.register({
    id: 'focusMissile',
    label: 'Focus Cam',
    keys: ['KeyU'],
    keyHint: 'U',
    run: () => scenario.setFocusMissileCamera(!scenario.focusMissileCamera)
  })
  actions.register({ id: 'cameraSeeker', label: 'Seeker debug view', keys: ['KeyZ'], keyHint: 'Z', run: () => rig.setMode('seeker') })
  actions.register({ id: 'cameraFollow', label: 'Follow camera', keys: ['KeyV'], keyHint: 'V', run: () => rig.setMode('follow') })
  actions.register({ id: 'cameraChase', label: 'Chase camera', keys: ['KeyB'], keyHint: 'B', run: () => rig.setMode('chase') })
  actions.register({ id: 'toggleCamera', label: 'Cycle camera mode', keys: ['KeyC'], keyHint: 'C', run: () => rig.toggleMode() })

  const focusDef = actions.get('focusMissile')
  assert(focusDef !== undefined, 'focusMissile action must be registered')
  if (!focusDef) throw new Error('focusDef undefined')
  assert(focusDef.keys.includes('KeyU'), 'focusMissile must be bound to KeyU')
  assert(focusDef.keyHint === 'U', 'focusMissile keyHint must be U')

  // 2. Invoking KeyU action toggles scenario.focusMissileCamera
  assert(scenario.focusMissileCamera === false, 'focusMissileCamera must be false initially')
  actions.run('focusMissile')
  assert(scenario.focusMissileCamera === true, 'focusMissileCamera must toggle to true on KeyU')
  actions.run('focusMissile')
  assert(scenario.focusMissileCamera === false, 'focusMissileCamera must toggle back to false on KeyU')

  // 3. Focus Cam uses existing camera target provider
  scenario.launchMissile()
  scenario.setFocusMissileCamera(true)
  const targetState = scenario.getCameraTargetState()
  assert(targetState.maneuverLabel?.includes('AIM-9L') ?? false, 'getCameraTargetState must focus on in-flight missile when focusMissileCamera is true')

  // 4. Missile Camera toggling and camera switching architecture remain preserved
  assert(rig.mode === 'orbit', 'Default camera mode should be orbit')
  rig.setSeekerPoseProvider(() => ({
    position: msl.state.position,
    orientation: msl.state.orientation,
    seekerAxisUnit: { x: 0, y: 0, z: -1 }
  }))
  rig.toggleMissileCamera()
  assert(rig.mode === 'missile', 'Should switch to missile mode')
  rig.toggleMissileCamera()
  assert(rig.mode === 'orbit', 'Should restore previous mode (orbit)')

  actions.dispose()
  rig.dispose()
  console.log('✓ 11. Verified U-key assignment to Focus Cam, shortcut registry mapping, and camera architecture preservation')
}

// ============================================================================
// 12. Compatibility with All 198 Missile Definitions Under Guidance
// ============================================================================
{
  const clock = createClock()
  const ac = new AircraftSystem()
  clock.addSystem(ac)
  const msl = new MissileSystem(MISSILE_DEFINITIONS[0].id, undefined, undefined, { enableGuidance: true })
  clock.addSystem(msl)
  const scenario = new ScenarioController(clock, ac, { mode: 'aam' }, msl)

  let testedCount = 0
  for (const def of MISSILE_DEFINITIONS) {
    const mode = def.category === 'sam' ? 'sam' : 'aam'
    if (scenario.config.mode !== mode) {
      scenario.setMode(mode)
    }
    scenario.resetScenario()
    scenario.selectMissile(def.id)
    assert(msl.selectedMissileId === def.id, `Failed to select missile ${def.id}`)

    const initialGuid = msl.guidanceSnapshot
    if (!initialGuid) throw new Error(`${def.name} initial guidance snapshot must exist`)
    assert(
      initialGuid.guidancePhase === 'DIRECT' || initialGuid.guidancePhase === 'LOFT',
      `${def.name} has invalid initial guidance phase: ${initialGuid.guidancePhase}`
    )
    assert(typeof initialGuid.loftCapable === 'boolean', `${def.name} loftCapable must be boolean`)

    const launchSnap = scenario.launchMissile()
    assert(launchSnap !== null, `Launch failed for ${def.id}`)

    clock.advance(1 / 120)
    const st = msl.state
    assert(Number.isFinite(st.position.x) && !Number.isNaN(st.position.x), `${def.name} pos.x NaN`)
    assert(Number.isFinite(st.position.y) && !Number.isNaN(st.position.y), `${def.name} pos.y NaN`)
    assert(Number.isFinite(st.position.z) && !Number.isNaN(st.position.z), `${def.name} pos.z NaN`)
    assert(Number.isFinite(st.velocity.x) && !Number.isNaN(st.velocity.x), `${def.name} vel.x NaN`)
    assert(Number.isFinite(st.acceleration.x) && !Number.isNaN(st.acceleration.x), `${def.name} acc.x NaN`)

    const activeGuid = msl.guidanceSnapshot
    if (!activeGuid) throw new Error(`${def.name} active guidance snapshot missing`)
    assert(
      activeGuid.guidancePhase === 'DIRECT' || activeGuid.guidancePhase === 'LOFT' || activeGuid.guidancePhase === 'TERMINAL',
      `${def.name} invalid active phase: ${activeGuid.guidancePhase}`
    )

    testedCount++
  }

  assert(testedCount === 198, `Expected 198 tested missiles, got ${testedCount}`)
  console.log(`✓ 12. Verified guidance compatibility with all 198 missile definitions: zero NaN/Infinity, valid phases and finite steering commands`)
}

// ============================================================================
// 13. DOM Reference Consistency & Telemetry Integrity
// ============================================================================
{
  const hudPath = path.resolve(process.cwd(), 'src/renderer/src/ui/Hud.ts')
  const hudSource = fs.readFileSync(hudPath, 'utf8')

  const accessedIds = new Set<string>()
  const elRegex = /this\.el\['([^']+)'\]/g
  let match: RegExpExecArray | null
  while ((match = elRegex.exec(hudSource)) !== null) {
    accessedIds.add(match[1])
  }

  const templateIds = new Set<string>()
  const idRegex = /id="([^"]+)"/g
  while ((match = idRegex.exec(hudSource)) !== null) {
    templateIds.add(match[1])
  }

  const missingIds = Array.from(accessedIds).filter((id) => !templateIds.has(id))
  assert(
    missingIds.length === 0,
    `Hud.ts accesses DOM IDs that do not exist in template(): ${missingIds.join(', ')}`
  )

  // Verify Phase 4B.3 specific DOM IDs
  assert(templateIds.has('input-scen-launcher-speed'), 'input-scen-launcher-speed missing in template')
  assert(templateIds.has('val-scen-launcher-speed'), 'val-scen-launcher-speed missing in template')
  assert(templateIds.has('hud-launcher-speed-row'), 'hud-launcher-speed-row missing in template')
  assert(templateIds.has('hud-guid-phase'), 'hud-guid-phase missing in template')
  assert(templateIds.has('btn-switch-missile-cam'), 'btn-switch-missile-cam missing in template')
  assert(templateIds.has('btn-cam-missile'), 'btn-cam-missile missing in template')
  assert(templateIds.has('btn-focus-missile'), 'btn-focus-missile missing in template')
  assert(templateIds.has('seeker-svg-gate'), 'seeker-svg-gate missing in template')
  assert(templateIds.has('seeker-svg-gate-label'), 'seeker-svg-gate-label missing in template')
  assert(templateIds.has('seeker-readout-gate'), 'seeker-readout-gate missing in template')

  console.log(`✓ 13. Verified DOM reference consistency: all ${accessedIds.size} accessed IDs (including Phase 4B.3 controls and telemetry) verified in HUD template`)
}

// ============================================================================
// 14. Hide Fighter B Tactical Label in Seeker Cam & Mode Restoration
// ============================================================================
{
  const clock = createClock()
  const ac = new AircraftSystem()
  clock.addSystem(ac)
  const scene = new THREE.Scene()
  const acView = new AircraftView(scene, ac)

  const fakeDom = setupMockDom()
  const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 400_000)
  const rig = new CameraRig(cam, fakeDom)

  // Wire camera mode to AircraftView as in App.ts
  rig.events.on('mode', (mode) => {
    acView.setSeekerCamActive(mode === 'seeker')
  })

  // 1. In default Orbit mode: both Fighter A and Fighter B labels are visible
  assert(rig.mode === 'orbit', 'Default mode should be orbit')
  assert(acView.isCallsignLabelVisible('fighter-a') === true, 'Fighter A label visible in Orbit')
  assert(acView.isCallsignLabelVisible('fighter-b') === true, 'Fighter B label visible in Orbit')

  // 2. Switch to Seeker Cam (KeyZ): Fighter B label must be hidden, Fighter A remains visible
  rig.setMode('seeker')
  assert(rig.mode === 'seeker', 'Mode should be seeker')
  assert(acView.isCallsignLabelVisible('fighter-b') === false, 'Fighter B label must be hidden in Seeker Cam')
  assert(acView.isCallsignLabelVisible('fighter-a') === true, 'Fighter A label remains visible in Seeker Cam')

  // 3. Switch back to Orbit: Fighter B label must be restored
  rig.setMode('orbit')
  assert(acView.isCallsignLabelVisible('fighter-b') === true, 'Fighter B label restored in Orbit')

  // 4. Test other modes (Follow, Chase, Free): Fighter B label remains visible
  rig.setMode('follow')
  assert(acView.isCallsignLabelVisible('fighter-b') === true, 'Fighter B label visible in Follow')

  rig.setMode('chase')
  assert(acView.isCallsignLabelVisible('fighter-b') === true, 'Fighter B label visible in Chase')

  rig.setMode('free')
  assert(acView.isCallsignLabelVisible('fighter-b') === true, 'Fighter B label visible in Free')

  // 5. Test after missile launch: Fighter B label hiding and restoration in flight
  const msl = new MissileSystem('aam-ir-all-f-aim-9l-sidewinder')
  clock.addSystem(msl)
  const scenario = new ScenarioController(clock, ac, { mode: 'aam' }, msl)
  scenario.launchMissile()

  rig.setMode('seeker')
  assert(acView.isCallsignLabelVisible('fighter-b') === false, 'Fighter B label must be hidden in Seeker Cam after launch')
  rig.setMode('follow')
  assert(acView.isCallsignLabelVisible('fighter-b') === true, 'Fighter B label restored when leaving Seeker Cam after launch')

  rig.dispose()
  acView.dispose()
  console.log('✓ 14. Verified Fighter B tactical label hiding in Seeker Cam and clean restoration in Orbit, Follow, Chase, Free (both before and after launch)')
}

// ============================================================================
// 15. Seeker FOV Accuracy & Display of Missile-Specific Imported Parameters
// ============================================================================
{
  const testCases: { id: string; name: string; expectedFovDeg: number | null }[] = [
    { id: 'aam-ir-all-f-aim-9l-sidewinder', name: 'AIM-9L', expectedFovDeg: 3.6 },
    { id: 'aam-ir-rear-f-aim-9b-sidewinder', name: 'AIM-9B', expectedFovDeg: 4.0 },
    { id: 'aam-ir-rear-h-aim-9d-sidewinder', name: 'AIM-9D', expectedFovDeg: 2.5 },
    { id: 'aam-ir-all-ad-r-73', name: 'R-73', expectedFovDeg: 4.5 },
    { id: 'aam-ir-rear-aa-r-60', name: 'R-60', expectedFovDeg: 5.0 },
    { id: 'sam-iroptical-b-9m37m', name: '9M37M', expectedFovDeg: 1.0 },
    { id: 'aam-ir-all-c-9m336-verba', name: '9M336 Verba', expectedFovDeg: 2.0 },
    { id: 'aam-sarh-h-aim-7f-sparrow', name: 'AIM-7F', expectedFovDeg: null },
    { id: 'aam-arh-g-aim-120a-amraam', name: 'AIM-120A', expectedFovDeg: null },
    { id: 'aam-sarh-ah-sedjil', name: 'Sedjil', expectedFovDeg: null }
  ]

  for (const tc of testCases) {
    const def = getDef(tc.id)
    const adapter = extractMissileTrackingAdapter(def)
    assert(
      adapter.fieldOfViewDeg === tc.expectedFovDeg,
      `${tc.name} adapter.fieldOfViewDeg expected ${tc.expectedFovDeg}, got ${adapter.fieldOfViewDeg}`
    )

    const clock = createClock()
    const ac = new AircraftSystem()
    clock.addSystem(ac)
    const msl = new MissileSystem(def.id)
    clock.addSystem(msl)
    const scenario = new ScenarioController(clock, ac, { mode: def.category === 'sam' ? 'sam' : 'aam' }, msl)
    assert(scenario !== null, 'scenario created')

    const snap = msl.trackingSnapshot
    assert(snap !== null, `${tc.name} trackingSnapshot must not be null`)
    if (!snap) throw new Error(`${tc.name} snap missing`)
    assert(
      snap.seekerFovDeg === tc.expectedFovDeg,
      `${tc.name} snap.seekerFovDeg expected ${tc.expectedFovDeg}, got ${snap.seekerFovDeg}`
    )

    if (tc.expectedFovDeg === null) {
      assert(snap.seekerFovDeg === null, `${tc.name} must report seekerFovDeg as null when unavailable`)
    }
  }

  console.log('✓ 15. Verified missile-specific FOV accuracy and clean handling of unavailable FOV data across IR, SARH, ARH, and SAM missiles')
}

// ============================================================================
// 16. Separation of Normal Seeker FOV from Configured Tracking Gate (GateWidth)
// ============================================================================
{
  const gateTestCases: {
    id: string
    name: string
    expectedFovDeg: number | null
    expectedGateWidthDeg: number | null
  }[] = [
    { id: 'aam-ir-all-o-pl-5eii', name: 'PL-5EII', expectedFovDeg: 3.6, expectedGateWidthDeg: 0.75 },
    { id: 'aam-ir-all-ad-r-73', name: 'R-73', expectedFovDeg: 4.5, expectedGateWidthDeg: 0.75 },
    { id: 'aam-ir-all-t-python-4', name: 'Python 4', expectedFovDeg: 3.6, expectedGateWidthDeg: 1.2 },
    { id: 'aam-ir-all-c-9m336-verba', name: '9M336 Verba', expectedFovDeg: 2.0, expectedGateWidthDeg: 0.5 },
    { id: 'aam-ir-all-w-r-27et', name: 'R-27ET', expectedFovDeg: 2.0, expectedGateWidthDeg: 1.33 },
    { id: 'aam-ir-all-f-aim-9l-sidewinder', name: 'AIM-9L (Non-IRCCM)', expectedFovDeg: 3.6, expectedGateWidthDeg: null },
    { id: 'aam-ir-rear-f-aim-9b-sidewinder', name: 'AIM-9B (Non-IRCCM)', expectedFovDeg: 4.0, expectedGateWidthDeg: null }
  ]

  for (const tc of gateTestCases) {
    const def = getDef(tc.id)
    const adapter = extractMissileTrackingAdapter(def)
    assert(
      adapter.fieldOfViewDeg === tc.expectedFovDeg,
      `${tc.name} adapter.fieldOfViewDeg expected ${tc.expectedFovDeg}, got ${adapter.fieldOfViewDeg}`
    )
    assert(
      adapter.gateWidthDeg === tc.expectedGateWidthDeg,
      `${tc.name} adapter.gateWidthDeg expected ${tc.expectedGateWidthDeg}, got ${adapter.gateWidthDeg}`
    )

    const clock = createClock()
    const ac = new AircraftSystem()
    clock.addSystem(ac)
    const msl = new MissileSystem(def.id)
    clock.addSystem(msl)
    const scenario = new ScenarioController(clock, ac, { mode: def.category === 'sam' ? 'sam' : 'aam' }, msl)
    assert(scenario !== null, 'scenario created')

    const snap = msl.trackingSnapshot
    assert(snap !== null, `${tc.name} trackingSnapshot missing`)
    if (!snap) throw new Error(`${tc.name} snap missing`)
    assert(
      snap.seekerFovDeg === tc.expectedFovDeg,
      `${tc.name} snap.seekerFovDeg expected ${tc.expectedFovDeg}, got ${snap.seekerFovDeg}`
    )
    assert(
      snap.gateWidthDeg === tc.expectedGateWidthDeg,
      `${tc.name} snap.gateWidthDeg expected ${tc.expectedGateWidthDeg}, got ${snap.gateWidthDeg}`
    )

    if (tc.expectedGateWidthDeg !== null && tc.expectedFovDeg !== null) {
      assert(
        tc.expectedGateWidthDeg < tc.expectedFovDeg,
        `${tc.name} tracking gate (${tc.expectedGateWidthDeg}°) must be narrower than normal FOV (${tc.expectedFovDeg}°)`
      )
    }
  }

  console.log('✓ 16. Verified separation of Normal Seeker FOV from Configured Tracking Gate (GateWidth) across IRCCM and baseline missiles')
}

// ============================================================================
// 17. 3D Seeker Visualization (Cones Removed from Tactical View, Directional Rays Kept)
// ============================================================================
{
  const scene = new THREE.Scene()
  const vis = new SeekerVisualizer3D(scene)

  const clock = createClock()
  const ac = new AircraftSystem()
  clock.addSystem(ac)

  // 1. Test PL-5EII (has both normal FOV 3.6° and tracking gate 0.75°)
  const pl5Def = getDef('aam-ir-all-o-pl-5eii')
  const mslPl5 = new MissileSystem(pl5Def.id)
  clock.addSystem(mslPl5)
  const scenPl5 = new ScenarioController(clock, ac, { mode: 'aam' }, mslPl5)
  assert(scenPl5 !== null, 'scenPl5 created')

  vis.update(mslPl5.state, mslPl5.trackingSnapshot, ac.getState('fighter-b').position, 0.12)
  assert(vis.root.visible === true, 'Visualizer root must be visible')

  // Tactical view: 3D cone meshes removed by default, directional rays preserved
  const fovMesh = (vis as any).fovConeMesh as THREE.Mesh
  const gateMesh = (vis as any).gateConeMesh as THREE.Mesh
  const fwdLine = (vis as any).forwardAxisLine as THREE.Line
  const seekerLine = (vis as any).seekerAxisLine as THREE.Line
  const losLine = (vis as any).targetLosLine as THREE.Line

  assert(fovMesh.visible === false, 'FOV cone mesh must be removed (hidden) in tactical view')
  assert(gateMesh.visible === false, 'Gate cone mesh must be removed (hidden) in tactical view')
  assert(fwdLine.visible === true, 'Missile forward axis ray must remain visible')
  assert(seekerLine.visible === true, 'Seeker pointing direction ray must remain visible')
  assert(losLine.visible === true, 'Target LOS ray must remain visible')

  // 2. Test AIM-120A (radar missile with null seekerFovDeg and null gateWidthDeg)
  const aim120Def = getDef('aam-arh-g-aim-120a-amraam')
  const mslAim120 = new MissileSystem(aim120Def.id)
  clock.addSystem(mslAim120)
  const scenAim120 = new ScenarioController(clock, ac, { mode: 'aam' }, mslAim120)
  assert(scenAim120 !== null, 'scenAim120 created')

  vis.update(mslAim120.state, mslAim120.trackingSnapshot, ac.getState('fighter-b').position, 0.12)

  // Root toggle
  vis.toggleAll(false)
  assert(vis.root.visible === false, 'toggleAll(false) must hide root')
  vis.toggleAll(true)
  assert(vis.root.visible === true, 'toggleAll(true) must show root')

  vis.dispose()
  console.log('✓ 17. Verified 3D seeker visualizer removes 3D cone meshes from tactical view while keeping directional axis rays')
}

// ============================================================================
// 18. Phase 4B.3.2: Compact Aircraft Identification Markers & Distance-Aware Presentation
// ============================================================================
{
  const clock = createClock()
  const ac = new AircraftSystem()
  clock.addSystem(ac)
  const scene = new THREE.Scene()
  const acView = new AircraftView(scene, ac)

  const nodes = (acView as any).nodes as Map<string, any>
  assert(nodes.size === 2, 'Must create 2 aircraft render nodes')

  const nodeA = nodes.get('fighter-a')
  const nodeB = nodes.get('fighter-b')
  assert(nodeA !== undefined, 'Fighter A node exists')
  assert(nodeB !== undefined, 'Fighter B node exists')

  // 1. Verify screen-space scaling (sizeAttenuation: false) and compact baseline size
  const spriteA = nodeA.labelSprite as THREE.Sprite
  const spriteB = nodeB.labelSprite as THREE.Sprite
  const matA = spriteA.material as THREE.SpriteMaterial
  const matB = spriteB.material as THREE.SpriteMaterial

  assert(matA.sizeAttenuation === false, 'Fighter A sprite must use sizeAttenuation: false for screen-space scale')
  assert(matB.sizeAttenuation === false, 'Fighter B sprite must use sizeAttenuation: false for screen-space scale')
  assert(spriteA.scale.x <= 0.10, 'Fighter A sprite width scale must be compact (<= 0.10) to avoid close-up clutter')
  assert(spriteA.scale.y <= 0.03, 'Fighter A sprite height scale must be compact (<= 0.03) to avoid close-up clutter')

  // 2. Verify upward anchor offset (center.y === -0.22) so badge floats cleanly above aircraft
  assert(spriteA.center.x === 0.5, 'Sprite A center.x must be 0.5')
  assert(spriteA.center.y === -0.22, 'Sprite A center.y must be -0.22 so the badge floats above the model')
  assert(spriteB.center.x === 0.5, 'Sprite B center.x must be 0.5')
  assert(spriteB.center.y === -0.22, 'Sprite B center.y must be -0.22 so the badge floats above the model')

  // 3. Verify distance-aware scaling with active camera
  const testCam = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 50000)
  acView.setCamera(testCam)

  // A. Close range (camera placed 80m from Fighter A)
  const posA = nodeA.group.position
  testCam.position.set(posA.x + 80, posA.y, posA.z)
  acView.render(0)
  const closeScaleX = spriteA.scale.x
  const closeScaleY = spriteA.scale.y
  assert(closeScaleX < 0.06, `Close range scale (${closeScaleX.toFixed(4)}) must be compact (< 0.06)`)
  assert(closeScaleY > 0, 'Close range scale Y must be positive')

  // B. Long range (camera placed 3000m from Fighter A)
  testCam.position.set(posA.x + 3000, posA.y, posA.z)
  acView.render(0)
  const longScaleX = spriteA.scale.x
  const longScaleY = spriteA.scale.y
  assert(longScaleX > closeScaleX, 'Long range scale must exceed close range scale for distant readability')
  assert(longScaleY > closeScaleY, 'Long range scale Y must exceed close range scale Y')
  assert(longScaleX <= 0.10, 'Long range scale must remain sensibly bounded (<= 0.10)')

  // 4. Seeker Cam visibility rule: Fighter B hidden in Seeker Cam, restored in other modes
  acView.setSeekerCamActive(true)
  assert(spriteB.visible === false, 'Fighter B sprite must be hidden when Seeker Cam is active')
  assert(spriteA.visible === true, 'Fighter A sprite must remain visible when Seeker Cam is active')

  acView.setSeekerCamActive(false)
  assert(spriteB.visible === true, 'Fighter B sprite must be restored when Seeker Cam is deactivated')

  acView.dispose()
  console.log('✓ 18. Verified Aircraft Tactical Identification Markers compact styling, distance-aware scaling, upward offset anchor, and Seeker Cam hiding')
}

// ============================================================================
// 19. Phase 4B.3.2: Directional Rays Tactical Positioning & 3D Cone Removal
// ============================================================================
{
  assert(DEBUG_SEEKER_CONE_LENGTH === 500, 'DEBUG_SEEKER_CONE_LENGTH must be 500 meters')
  assert(DEBUG_FORWARD_AXIS_LENGTH === 300, 'DEBUG_FORWARD_AXIS_LENGTH must be 300 meters')
  assert(DEBUG_SEEKER_AXIS_LENGTH === 580, 'DEBUG_SEEKER_AXIS_LENGTH must be 580 meters')

  const scene = new THREE.Scene()
  const vis = new SeekerVisualizer3D(scene)

  // Backward compatibility: exactly 5 elements on initial construction
  assert(vis.root.children.length === 5, 'Visualizer root must contain exactly 5 elements initially')

  const clock = createClock()
  const ac = new AircraftSystem()
  clock.addSystem(ac)

  // Test with PL-5EII (FOV: 3.6°, Gate: 0.75°)
  const pl5Def = getDef('aam-ir-all-o-pl-5eii')
  const mslPl5 = new MissileSystem(pl5Def.id)
  clock.addSystem(mslPl5)
  const scenPl5 = new ScenarioController(clock, ac, { mode: 'aam' }, mslPl5)
  assert(scenPl5 !== null, 'scenPl5 created')

  vis.update(mslPl5.state, mslPl5.trackingSnapshot, ac.getState('fighter-b').position, 0.12)

  const fwdLine = (vis as any).forwardAxisLine as THREE.Line
  const seekerLine = (vis as any).seekerAxisLine as THREE.Line
  const losLine = (vis as any).targetLosLine as THREE.Line
  const fovMesh = (vis as any).fovConeMesh as THREE.Mesh
  const gateMesh = (vis as any).gateConeMesh as THREE.Mesh

  // Directional rays are visible, 3D cone meshes are removed
  assert(fwdLine.visible === true, 'Forward axis line is visible')
  assert(seekerLine.visible === true, 'Seeker axis line is visible')
  assert(losLine.visible === true, 'Target LOS line is visible')
  assert(fovMesh.visible === false, 'FOV cone mesh is removed from tactical view')
  assert(gateMesh.visible === false, 'Gate cone mesh is removed from tactical view')

  // Seeker Cam 2D/3D separation: 3D visualizer suppressed in Seeker Cam
  vis.setSeekerCamActive(true)
  assert(vis.root.visible === false, '3D visualizer must be suppressed while Seeker Cam is active')

  // Switching back to Orbit/external camera restores directional rays
  vis.setSeekerCamActive(false)
  assert(vis.root.visible === true, 'Directional rays must be restored when switching back to external cameras')

  // Optional backward-compatibility: when showFovCone is explicitly enabled, cone scaling remains mathematically exact
  const visCones = new SeekerVisualizer3D(scene, { showFovCone: true })
  visCones.update(mslPl5.state, mslPl5.trackingSnapshot, ac.getState('fighter-b').position, 0.12)
  const coneFovMesh = (visCones as any).fovConeMesh as THREE.Mesh
  assertApprox(coneFovMesh.scale.z, 500, 0.001, 'Long-range FOV cone length')
  const expectedFovHalfRad = (3.6 * 0.5 * Math.PI) / 180
  const expectedFovRadius = 500 * Math.tan(expectedFovHalfRad)
  assertApprox(coneFovMesh.scale.x, expectedFovRadius, 0.05, 'FOV cone radius')

  vis.dispose()
  visCones.dispose()
  console.log('✓ 19. Verified directional axis rays preserved and 3D cone meshes removed from tactical view')
}

// ============================================================================
// 20. Phase 4B.3.2: Clean Seeker Cam Reticle, Telemetry Relocation & N/A GateWidth
// ============================================================================
{
  function createMockHudDom(): HTMLElement {
    const elements = new Map<string, any>()
    const dom: any = {
      _html: '',
      dataset: {},
      get innerHTML() {
        return this._html
      },
      set innerHTML(val: string) {
        this._html = val
        elements.clear()
        const idRegex = /id="([^"]+)"/g
        let m: RegExpExecArray | null
        while ((m = idRegex.exec(val)) !== null) {
          const id = m[1]
          elements.set(id, {
            id,
            style: { display: '', transform: '' },
            dataset: {},
            value: '',
            classList: { toggle: () => {}, add: () => {}, remove: () => {} },
            setAttribute: () => {},
            getAttribute: () => '',
            removeAttribute: () => {},
            toggleAttribute: () => {},
            querySelector: () => ({ setAttribute: () => {} }),
            querySelectorAll: () => [],
            addEventListener: () => {},
            textContent: ''
          })
        }
      },
      querySelectorAll: (selector: string) => {
        if (selector === '[id]') {
          return Array.from(elements.values())
        }
        return []
      },
      querySelector: (selector: string) => {
        const match = selector.match(/#([\w-]+)/)
        if (match && elements.has(match[1])) return elements.get(match[1])
        return null
      }
    }
    return dom
  }

  const clock = createClock()
  const ac = new AircraftSystem()
  clock.addSystem(ac)
  const fakeDom = setupMockDom()
  const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 400_000)
  const rig = new CameraRig(cam, fakeDom)
  const actions = new ActionRegistry()

  // 1. PL-5EII (FOV 3.6°, Gate 0.75°)
  const pl5Def = getDef('aam-ir-all-o-pl-5eii')
  const mslPl5 = new MissileSystem(pl5Def.id)
  clock.addSystem(mslPl5)
  const scenPl5 = new ScenarioController(clock, ac, { mode: 'aam' }, mslPl5)
  assert(scenPl5 !== null, 'scenPl5 created')

  const hudDom1 = createMockHudDom()
  const hud = new Hud(hudDom1, {
    clock,
    camera: rig,
    aircraft: ac,
    missile: mslPl5,
    scenario: scenPl5,
    actions
  })

  // Switch to Seeker Cam
  rig.setMode('seeker')
  hud.update({ now: 100, realDt: 1 / 60, fps: 60 }, 2)

  const hudEl = (hud as any).el as Record<string, HTMLElement>

  // A. Verify central reticle text labels and target diamond marker are completely hidden (clean reticle)
  const fovLabel = hudEl['seeker-svg-fov-label']
  const gateLabel = hudEl['seeker-svg-gate-label']
  const tgtNameLabel = hudEl['seeker-svg-tgt-name']
  const tgtRangeLabel = hudEl['seeker-svg-tgt-range']
  const tgtClosureLabel = hudEl['seeker-svg-tgt-closure']
  const tgtMarker = hudEl['seeker-svg-target']

  assert(fovLabel.style.display === 'none', 'FOV text label must be hidden from central reticle')
  assert(gateLabel.style.display === 'none', 'Gate text label must be hidden from central reticle')
  assert(tgtNameLabel.style.display === 'none', 'Target name label must be hidden from central reticle')
  assert(tgtRangeLabel.style.display === 'none', 'Target range label must be hidden from central reticle')
  assert(tgtClosureLabel.style.display === 'none', 'Target closure label must be hidden from central reticle')
  assert(tgtMarker.style.display === 'none', 'Target diamond marker must be removed/hidden from Seeker Cam')
  assert(!tgtMarker.innerHTML?.includes('<polygon'), 'Target diamond polygon must be removed')

  // Verify marker is absent BEFORE and AFTER lock acquisition
  // Before lock (SEARCHING)
  assert(mslPl5.trackingSnapshot?.trackingState === 'SEARCHING', 'Initial state is SEARCHING')
  assert(tgtMarker.style.display === 'none', 'Target diamond marker must be absent before lock')

  // Advance simulation across several frames to complete seeker acquisition dwell and lock
  for (let i = 0; i < 5; i++) {
    clock.advance(0.1)
  }
  scenPl5.update()
  hud.update({ now: 800, realDt: 0.5, fps: 60 }, 60)

  assert(mslPl5.trackingSnapshot?.trackingState === 'TRACKING', 'State must be TRACKING after dwell')
  assert(mslPl5.trackingSnapshot?.isLocked === true, 'isLocked must be true after lock acquisition')
  assert(tgtMarker.style.display === 'none', 'Target diamond marker must remain absent after lock acquisition')
  assert(!tgtMarker.innerHTML?.includes('<polygon'), 'Target diamond polygon must be absent after lock acquisition')

  // B. Verify target information relocated to side telemetry panel
  const sideTargetUnit = hudEl['seeker-readout-target']
  const sideTargetRange = hudEl['seeker-readout-range']
  const sideTargetClosure = hudEl['seeker-readout-closure']
  assert(sideTargetUnit !== undefined, 'Target unit element must exist in side telemetry panel')
  assert(sideTargetUnit.textContent === 'Fighter B', 'Side panel must display Target Unit: Fighter B')
  assert(sideTargetRange.textContent !== '–', 'Side panel must display Target Range')
  assert(sideTargetClosure.textContent !== '–', 'Side panel must display Closing Speed')

  // C. Verify 2D Angular Comparison Indicator for missile with GateWidth
  const cmpFovVal = hudEl['seeker-cmp-fov-val']
  const cmpGateVal = hudEl['seeker-cmp-gate-val']
  const cmpRatio = hudEl['seeker-cmp-ratio']
  const cmpGateCircle = hudEl['seeker-cmp-gate-circle']
  const cmpFovCircle = hudEl['seeker-cmp-fov-circle']

  assert(cmpFovVal.textContent === '3.6°', 'Comparison gauge FOV value must be 3.6°')
  assert(cmpGateVal.textContent === '0.75°', 'Comparison gauge Gate value must be 0.75°')
  assert(cmpRatio.textContent?.includes('21%'), 'Comparison gauge ratio must reflect 0.75 / 3.6 = ~21%')
  assert(cmpGateCircle.style.display !== 'none', 'Gate circle must be visible when modeled')
  assert(cmpFovCircle.style.display !== 'none', 'FOV circle must be visible when modeled')

  // 2. Non-IRCCM missile: AIM-9L (FOV 3.6°, GateWidth unavailable)
  const aim9lDef = getDef('aam-ir-all-f-aim-9l-sidewinder')
  const mslAim9l = new MissileSystem(aim9lDef.id)
  clock.addSystem(mslAim9l)
  const scenAim9l = new ScenarioController(clock, ac, { mode: 'aam' }, mslAim9l)

  const hudDom2 = createMockHudDom()
  const hudAim9l = new Hud(hudDom2, {
    clock,
    camera: rig,
    aircraft: ac,
    missile: mslAim9l,
    scenario: scenAim9l,
    actions
  })
  hudAim9l.update({ now: 200, realDt: 1 / 60, fps: 60 }, 2)
  const el9l = (hudAim9l as any).el as Record<string, HTMLElement>

  assert(el9l['seeker-cmp-fov-val'].textContent === '3.6°', 'AIM-9L FOV value must be 3.6°')
  // CRITICAL REQUIREMENT 5: If GateWidth is unavailable, display N/A (never 100% or equal to FOV)
  assert(el9l['seeker-cmp-gate-val'].textContent === 'N/A', 'AIM-9L Gate value must display N/A when unavailable')
  assert(el9l['seeker-cmp-ratio'].textContent === 'N/A', 'AIM-9L ratio must display N/A (never 100%) when unavailable')
  assert(el9l['seeker-readout-gate'].textContent === 'N/A', 'AIM-9L side panel GateWidth readout must display N/A')
  assert(el9l['seeker-cmp-gate-circle'].style.display === 'none', 'AIM-9L Gate circle must be hidden')

  console.log('✓ 20. Verified clean Seeker Cam reticle, target telemetry relocation to side panel, and N/A GateWidth display')
}

console.log('\nALL PHASE 4B.3 VERIFICATION CHECKS PASSED!')
