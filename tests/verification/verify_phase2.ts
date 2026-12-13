import assert from 'node:assert/strict'
import * as THREE from 'three'
import { SimulationClock } from '../../src/renderer/src/core/SimulationClock'
import { AircraftSystem } from '../../src/renderer/src/aircraft/AircraftSystem'
import { createProceduralFighterMesh } from '../../src/renderer/src/aircraft/FighterMesh'
import { AIRCRAFT_DEFINITIONS } from '../../src/renderer/src/aircraft/FlightPath'
import { CameraRig } from '../../src/renderer/src/camera/CameraRig'

function setupMockDom(): HTMLElement {
  const noop = () => {}
  ;(globalThis as unknown as Record<string, unknown>).window = {
    addEventListener: noop,
    removeEventListener: noop,
    devicePixelRatio: 1
  }
  const doc = {
    pointerLockElement: null,
    exitPointerLock: noop,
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

function runTests(): void {
  console.log('--- Phase 2 Verification Suite ---')

  // 1. Verify Aircraft 3D Geometry & Modularity
  for (const def of AIRCRAFT_DEFINITIONS) {
    const model = createProceduralFighterMesh(def)
    const names = model.object.children[0].children.map((c) => c.name)
    assert(names.includes('Fuselage'), `${def.name} missing Fuselage`)
    assert(names.includes('Wings'), `${def.name} missing Wings`)
    assert(names.includes('Stabilizers'), `${def.name} missing Stabilizers`)
    assert(names.includes('VerticalTails'), `${def.name} missing VerticalTails`)
    model.dispose()
  }
  console.log('[PASS] 1. Fighter A (Blue) & Fighter B (Red) 3D meshes include Fuselage, Wings, Stabilizers, and VerticalTails.')

  // 2. Verify Fixed-Step Clock Integration, Pause, Resume, Single-Step, and Restart
  const clock = new SimulationClock({
    tickRateHz: 120,
    maxSubSteps: 16,
    maxFrameTime: 0.25,
    timeScale: 1
  })
  const aircraft = new AircraftSystem()
  clock.addSystem(aircraft)

  const initA = structuredClone(aircraft.getState('fighter-a'))
  const initB = structuredClone(aircraft.getState('fighter-b'))

  // Advance 1 second of real time (120 ticks)
  for (let i = 0; i < 60; i++) {
    clock.advance(1 / 60)
  }
  assert.equal(clock.tick, 120)
  const after1sA = structuredClone(aircraft.getState('fighter-a'))
  const after1sB = structuredClone(aircraft.getState('fighter-b'))
  assert.notDeepEqual(after1sA.position, initA.position, 'Fighter A should move when clock advances')
  assert.notDeepEqual(after1sB.position, initB.position, 'Fighter B should move when clock advances')

  // Pause must freeze aircraft positions
  clock.pause()
  for (let i = 0; i < 30; i++) {
    clock.advance(1 / 60)
  }
  assert.deepEqual(aircraft.getState('fighter-a').position, after1sA.position, 'Paused Fighter A must not move')
  assert.deepEqual(aircraft.getState('fighter-b').position, after1sB.position, 'Paused Fighter B must not move')
  console.log('[PASS] 2. Pausing freezes both aircraft positions.')

  // Single-step while paused must advance by exactly 1 fixed tick (1/120 s)
  clock.step(1)
  clock.advance(1 / 60)
  assert.equal(clock.tick, 121)
  const afterStepA = structuredClone(aircraft.getState('fighter-a'))
  assert.notDeepEqual(afterStepA.position, after1sA.position, 'Single-step must advance Fighter A')
  assert(Math.abs(afterStepA.simTime - 121 / 120) < 1e-9, 'Single-step simTime must equal 121/120 s')
  console.log('[PASS] 3. Single-step advances aircraft by exactly one 120 Hz tick.')

  // Resume must continue advancing
  clock.resume()
  clock.advance(1 / 60)
  assert(clock.tick > 121, 'Resume must continue advancing ticks')
  console.log('[PASS] 4. Resume continues advancing aircraft.')

  // Restart (reset) must restore exact initial positions and orientations
  clock.reset()
  assert.equal(clock.tick, 0)
  assert.deepEqual(aircraft.getState('fighter-a'), initA, 'Reset must restore Fighter A initial state')
  assert.deepEqual(aircraft.getState('fighter-b'), initB, 'Reset must restore Fighter B initial state')
  console.log('[PASS] 5. Restart restores exact initial positions and orientations.')

  // 3. Verify Frame-Rate Independence (30 FPS vs 120 FPS over 10 seconds of sim time)
  const clock30 = new SimulationClock({ tickRateHz: 120, maxSubSteps: 16, maxFrameTime: 0.25 })
  const sys30 = new AircraftSystem()
  clock30.addSystem(sys30)
  for (let i = 0; i < 300; i++) clock30.advance(1 / 30) // 10.0 s at 30 FPS

  const clock120 = new SimulationClock({ tickRateHz: 120, maxSubSteps: 16, maxFrameTime: 0.25 })
  const sys120 = new AircraftSystem()
  clock120.addSystem(sys120)
  for (let i = 0; i < 1200; i++) clock120.advance(1 / 120) // 10.0 s at 120 FPS

  assert.equal(clock30.tick, clock120.tick)
  assert.deepEqual(sys30.getState('fighter-a'), sys120.getState('fighter-a'))
  assert.deepEqual(sys30.getState('fighter-b'), sys120.getState('fighter-b'))
  console.log('[PASS] 6. Aircraft movement is 100% deterministic and frame-rate independent.')

  // 4. Verify Straight Flight, Banking Turns, Altitude Changes, and Velocity-Aligned Orientation
  clock.reset()
  let sawStraightA = false
  let sawBankA = false
  let sawClimbA = false
  let sawDescentA = false

  let sawStraightB = false
  let sawLeftBankB = false
  let sawRightBankB = false
  let sawClimbB = false
  let sawDescentB = false

  const forwardVec = new THREE.Vector3()
  const quat = new THREE.Quaternion()
  const velUnit = new THREE.Vector3()

  // Simulate 60 seconds (7,200 ticks at 120 Hz)
  for (let tick = 0; tick < 7200; tick++) {
    clock.advance(1 / 120)
    const a = aircraft.getState('fighter-a')
    const b = aircraft.getState('fighter-b')

    if (Math.abs(a.rollRad) < 0.02) sawStraightA = true
    if (a.rollRad > 0.35) sawBankA = true
    if (a.velocity.y > 5) sawClimbA = true
    if (a.velocity.y < -5) sawDescentA = true

    if (Math.abs(b.rollRad) < 0.02) sawStraightB = true
    if (b.rollRad > 0.3) sawRightBankB = true
    if (b.rollRad < -0.35) sawLeftBankB = true
    if (b.velocity.y > 5) sawClimbB = true
    if (b.velocity.y < -5) sawDescentB = true

    // Verify orientation quaternion aligns local nose (-Z) with velocity vector
    for (const s of [a, b]) {
      quat.set(s.orientation.x, s.orientation.y, s.orientation.z, s.orientation.w)
      forwardVec.set(0, 0, -1).applyQuaternion(quat)
      velUnit.set(s.velocity.x, s.velocity.y, s.velocity.z).normalize()
      const dot = forwardVec.dot(velUnit)
      assert(dot > 0.999999, `Aircraft ${s.id} nose not aligned with velocity (dot=${dot})`)
    }
  }

  assert(sawStraightA && sawBankA && sawClimbA && sawDescentA, 'Fighter A did not execute all maneuver types')
  assert(
    sawStraightB && sawLeftBankB && sawRightBankB && sawClimbB && sawDescentB,
    'Fighter B did not execute all maneuver types'
  )
  console.log('[PASS] 7. Both aircraft execute straight flight, banking turns, climbs/descents, and align with velocity.')

  // 5. Verify Camera Rig Modes (Orbit, Free, Follow, Chase) & Smooth Transitions
  clock.reset()
  const dom = setupMockDom()
  const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 400_000)
  const rig = new CameraRig(cam, dom)
  rig.setTargetProvider(() => aircraft.selectedInterpolatedState)
  aircraft.events.on('select', () => rig.notifyTargetChanged())

  assert.equal(rig.mode, 'orbit')
  rig.update(1 / 60)

  // Switch to Follow mode: verify smooth transition without instantaneous snap to final offset
  rig.setMode('follow')
  assert.equal(rig.mode, 'follow')
  rig.update(1 / 60)
  const posEarlyFollow = cam.position.clone()
  for (let i = 0; i < 60; i++) {
    const { alpha } = clock.advance(1 / 60)
    aircraft.updateInterpolated(alpha)
    rig.update(1 / 60)
  }
  const targetA = aircraft.selectedInterpolatedState
  const distFollow = cam.position.distanceTo(
    new THREE.Vector3(targetA.position.x, targetA.position.y, targetA.position.z)
  )
  assert(Math.abs(distFollow - 140) < 1.0, `Follow camera should settle at 140m distance (got ${distFollow})`)
  assert.notDeepEqual(posEarlyFollow, cam.position)

  // Switch to Chase mode
  rig.setMode('chase')
  assert.equal(rig.mode, 'chase')
  for (let i = 0; i < 60; i++) {
    const { alpha } = clock.advance(1 / 60)
    aircraft.updateInterpolated(alpha)
    rig.update(1 / 60)
  }

  // Switch selected aircraft to Fighter B while in Chase mode & verify smooth transition (zero jump at t=0)
  const beforeSwitchPos = cam.position.clone()
  aircraft.select('fighter-b')
  rig.update(0) // dt = 0 right at switch
  assert(
    cam.position.distanceTo(beforeSwitchPos) < 1e-6,
    'Switching aircraft must have zero instantaneous jump at t=0'
  )
  for (let i = 0; i < 60; i++) {
    const { alpha } = clock.advance(1 / 60)
    aircraft.updateInterpolated(alpha)
    rig.update(1 / 60)
  }
  const targetB = aircraft.selectedInterpolatedState
  const distChaseB = cam.position.distanceTo(
    new THREE.Vector3(targetB.position.x, targetB.position.y, targetB.position.z)
  )
  assert(distChaseB < 100, `Chase camera should track Fighter B closely (got ${distChaseB})`)

  // Switch back to Free and Orbit modes
  rig.setMode('free')
  assert.equal(rig.mode, 'free')
  rig.update(1 / 60)

  rig.setMode('orbit')
  assert.equal(rig.mode, 'orbit')
  rig.update(1 / 60)

  rig.dispose()
  console.log('[PASS] 8. CameraRig supports Orbit, Free, Follow, and Chase modes + aircraft selection with smooth transitions.')
}

runTests()
