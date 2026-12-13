import * as THREE from 'three'
import { AircraftSystem } from '../../src/renderer/src/aircraft/AircraftSystem'
import { CameraRig } from '../../src/renderer/src/camera/CameraRig'
import { SimulationClock } from '../../src/renderer/src/core/SimulationClock'
import { ActionRegistry } from '../../src/renderer/src/input/ActionRegistry'
import { MissileSystem } from '../../src/renderer/src/missile/MissileSystem'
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
console.log('PHASE 4B.4 VERIFICATION — CONTINUOUS ENGAGEMENT & DOGFIGHT SUITE')
console.log('==================================================================')

// ============================================================================
// 1. Continuous Engagement: Confirmed Impact Auto-Pause & State Preservation
// ============================================================================
{
  const clock = createClock()
  const ac = new AircraftSystem()
  clock.addSystem(ac)
  const msl = new MissileSystem('aam-ir-all-f-aim-9l-sidewinder', undefined, undefined, {
    enableGuidance: true
  })
  clock.addSystem(msl)

  // Launch at short range (800m rear aspect) with Fighter A closing
  const scenario = new ScenarioController(
    clock,
    ac,
    {
      mode: 'aam',
      aspect: 'rear',
      distanceMeters: 800,
      launcherSpeed: 300,
      targetSpeed: 200,
      targetAltitude: 2000
    },
    msl
  )

  let impactEventFired = false
  scenario.events.on('impact', () => {
    impactEventFired = true
  })

  scenario.launchMissile()
  assert(msl.isLaunched, 'Missile must be launched')

  // Advance simulation at 120 Hz until impact occurs (or up to 4.0s)
  let steps = 0
  const maxSteps = 120 * 4
  while (!clock.paused && steps < maxSteps) {
    clock.advance(1 / 120)
    scenario.update()
    steps++
  }

  assert(clock.paused, 'Simulation must automatically pause on confirmed impact')
  assert(impactEventFired, 'ScenarioController must emit "impact" event')
  assert(scenario.engagementOutcome === 'IMPACT', 'Scenario engagementOutcome must be IMPACT')
  assert(
    scenario.engagementOutcomeInfo !== null && scenario.engagementOutcomeInfo.type === 'IMPACT',
    'Scenario engagementOutcomeInfo must describe IMPACT'
  )
  assert(
    scenario.engagementOutcomeInfo!.distanceMeters <= 12.0,
    `Miss distance at impact must be <= 12.0m (got ${scenario.engagementOutcomeInfo?.distanceMeters}m)`
  )

  // Record positions at pause
  const posAAtPause = { ...ac.getState('fighter-a').position }
  const posBAtPause = { ...ac.getState('fighter-b').position }
  const mslPosAtPause = { ...msl.state.position }
  const pauseSimTime = clock.simTime

  // Verify pausing preserves positions
  clock.advance(1 / 120)
  scenario.update()
  assert(
    clock.simTime === pauseSimTime,
    'Clock must not advance while paused on confirmed impact'
  )
  assert(
    ac.getState('fighter-a').position.x === posAAtPause.x &&
      ac.getState('fighter-b').position.x === posBAtPause.x,
    'Aircraft positions must remain frozen while paused'
  )

  // Now resume flight — simulation must continue from exact paused state!
  clock.resume()
  assert(!clock.paused, 'Clock must be running after resume')
  assert(
    scenario.lifecycleState === 'ACTIVE',
    'Scenario lifecycleState must return to ACTIVE on resume'
  )

  // Advance 2.0s of continuous flight
  for (let i = 0; i < 240; i++) {
    clock.advance(1 / 120)
    scenario.update()
  }

  // Surviving aircraft continue flying smoothly
  const posAAfter = ac.getState('fighter-a').position
  const posBAfter = ac.getState('fighter-b').position
  const distTravelledA = Math.hypot(posAAfter.x - posAAtPause.x, posAAfter.z - posAAtPause.z)
  const distTravelledB = Math.hypot(posBAfter.x - posBAtPause.x, posBAfter.z - posBAtPause.z)

  assert(
    distTravelledA > 300,
    `Fighter A must continue flying after resume (travelled ${distTravelledA.toFixed(1)}m)`
  )
  assert(
    distTravelledB > 200,
    `Fighter B must continue flying after resume (travelled ${distTravelledB.toFixed(1)}m)`
  )

  // Missile remains frozen at impact location
  const mslDrift = Math.hypot(
    msl.state.position.x - mslPosAtPause.x,
    msl.state.position.y - mslPosAtPause.y,
    msl.state.position.z - mslPosAtPause.z
  )
  assert(
    mslDrift < 1e-4,
    `Expired missile must remain at impact coordinates (drift: ${mslDrift}m)`
  )

  // Verify re-launching missile in continuous flight without scenario reset
  const msl2 = scenario.launchMissile()
  assert(msl2 !== null && msl.isInFlight, 'Re-launching missile in continuous engagement must succeed')
  assert(scenario.engagementOutcome === 'NONE', 'Outcome must reset to NONE on re-launch')
  assertApprox(msl.state.speed, ac.getState('fighter-a').groundSpeed, 10, 'Re-launched missile speed')
  for (let i = 0; i < 60; i++) {
    clock.advance(1 / 120)
    scenario.update()
  }
  assert(msl.isInFlight, 'Re-launched missile must be actively flying')

  console.log(
    '✓ 1. Verified continuous engagement: confirmed impact auto-pause, state preservation, resume continuation, surviving aircraft flight, and mid-flight re-launch'
  )
}

// ============================================================================
// 2. Miss Reporting Without Scenario Termination
// ============================================================================
{
  const clock = createClock()
  const ac = new AircraftSystem()
  clock.addSystem(ac)
  // Use unguided AIM-9B at 6 km front aspect — will pass wide without hitting
  const msl = new MissileSystem('aam-ir-rear-f-aim-9b-sidewinder', undefined, undefined, {
    enableGuidance: false
  })
  clock.addSystem(msl)

  const scenario = new ScenarioController(
    clock,
    ac,
    {
      mode: 'aam',
      aspect: 'front',
      distanceMeters: 4000,
      maneuverPreset: 'defensive-break'
    },
    msl
  )

  let missEventFired = false
  scenario.events.on('miss', () => {
    missEventFired = true
  })

  scenario.launchMissile()
  assert(msl.isLaunched, 'Missile must be launched')

  // Run simulation until missile passes or expires
  for (let i = 0; i < 120 * 6; i++) {
    clock.advance(1 / 120)
    scenario.update()
  }

  assert(missEventFired, 'ScenarioController must emit "miss" event')
  assert(scenario.engagementOutcome === 'MISS', 'Scenario outcome must be MISS')
  assert(!clock.paused, 'Missile miss must NOT automatically freeze or end the scenario')
  assert(
    scenario.lifecycleState === 'ACTIVE',
    'Scenario must remain ACTIVE after miss for continuous engagement'
  )

  console.log('✓ 2. Verified miss reporting without scenario termination')
}

// ============================================================================
// 3. Fighter A Pursuit in AAM Scenarios (Bank-to-Turn & Geometry Tracking)
// ============================================================================
{
  const clock = createClock()
  const ac = new AircraftSystem()
  clock.addSystem(ac)

  // Configure AAM scenario with Fighter B flying gentle maneuvers
  const scenario = new ScenarioController(clock, ac, {
    mode: 'aam',
    aspect: 'rear',
    distanceMeters: 3000,
    launcherSpeed: 300,
    targetSpeed: 200,
    maneuverPreset: 'gentle'
  })

  const stateA0 = ac.getState('fighter-a')
  const stateB0 = ac.getState('fighter-b')
  const initialDist = Math.hypot(
    stateB0.position.x - stateA0.position.x,
    stateB0.position.z - stateA0.position.z
  )

  let maxBankDeg = 0
  let maxPitchDeg = 0
  let maxStepPosDelta = 0

  let prevPos = { ...stateA0.position }
  for (let i = 0; i < 120 * 5; i++) {
    clock.advance(1 / 120)
    scenario.update()

    const sA = ac.getState('fighter-a')
    const bankDeg = Math.abs(sA.rollRad) * (180 / Math.PI)
    const pitchDeg = Math.abs(sA.pitchRad) * (180 / Math.PI)
    maxBankDeg = Math.max(maxBankDeg, bankDeg)
    maxPitchDeg = Math.max(maxPitchDeg, pitchDeg)

    const stepDist = Math.hypot(sA.position.x - prevPos.x, sA.position.z - prevPos.z)
    maxStepPosDelta = Math.max(maxStepPosDelta, stepDist)
    prevPos = { ...sA.position }
  }

  const stateAEnd = ac.getState('fighter-a')
  const stateBEnd = ac.getState('fighter-b')
  const finalDist = Math.hypot(
    stateBEnd.position.x - stateAEnd.position.x,
    stateBEnd.position.z - stateAEnd.position.z
  )

  // Fighter A (300 m/s) closing on Fighter B (200 m/s)
  assert(
    finalDist < initialDist,
    `Fighter A must close distance on Fighter B in pursuit (initial ${initialDist.toFixed(1)}m -> final ${finalDist.toFixed(1)}m)`
  )
  assert(
    maxBankDeg > 5.0 && maxBankDeg <= 75.0,
    `Fighter A pursuit must execute bank-to-turn with realistic bank limits (got max ${maxBankDeg.toFixed(1)}°)`
  )
  assert(
    maxPitchDeg < 35.0,
    `Fighter A pursuit pitch must remain within realistic operational envelope (got max ${maxPitchDeg.toFixed(1)}°)`
  )
  // Speed is 300 m/s -> max step distance at 120 Hz is ~2.5m (no teleportation)
  assert(
    maxStepPosDelta < 3.5,
    `Fighter A step motion must be continuous with zero teleportation (max step delta: ${maxStepPosDelta.toFixed(3)}m)`
  )

  console.log(
    `✓ 3. Verified Fighter A active pursuit in AAM (distance closed from ${initialDist.toFixed(0)}m to ${finalDist.toFixed(0)}m, bank max ${maxBankDeg.toFixed(1)}°, step delta <= ${maxStepPosDelta.toFixed(2)}m)`
  )
}

// ============================================================================
// 4. Overshoot & Reversal Dynamics (No Teleportation or Instant Snaps)
// ============================================================================
{
  const clock = createClock()
  const ac = new AircraftSystem()
  clock.addSystem(ac)

  // Start Fighter A close behind Fighter B with high speed difference (450 m/s vs 150 m/s)
  const scenario = new ScenarioController(clock, ac, {
    mode: 'aam',
    aspect: 'rear',
    distanceMeters: 500,
    launcherSpeed: 450,
    targetSpeed: 150,
    maneuverPreset: 'straight'
  })

  let overshot = false
  let maxYawRate = 0
  let prevHeading = ac.getState('fighter-a').headingRad

  // Run 6 seconds
  for (let i = 0; i < 120 * 6; i++) {
    clock.advance(1 / 120)
    scenario.update()

    const sA = ac.getState('fighter-a')
    const sB = ac.getState('fighter-b')

    // Relative along-track coordinate (Fighter A passing ahead of Fighter B)
    if (sA.position.z > sB.position.z + 50) {
      overshot = true
    }

    let dH = sA.headingRad - prevHeading
    while (dH > Math.PI) dH -= 2 * Math.PI
    while (dH < -Math.PI) dH += 2 * Math.PI
    const yawRate = Math.abs(dH) * 120 * (180 / Math.PI)
    maxYawRate = Math.max(maxYawRate, yawRate)
    prevHeading = sA.headingRad
  }

  assert(overshot, 'Fighter A must overshoot Fighter B when flying substantially faster')
  // Max yaw rate should be bounded by coordinated bank-to-turn rate (< 60 deg/s), zero instantaneous snap
  assert(
    maxYawRate < 60,
    `Overshoot turn reversal must be smooth and rate-limited without angular snapping (max yaw rate: ${maxYawRate.toFixed(1)}°/s)`
  )

  console.log(
    `✓ 4. Verified authentic overshoot behavior (overshot target naturally, max yaw rate ${maxYawRate.toFixed(1)}°/s without snapping)`
  )
}

// ============================================================================
// 5. Dogfight Scenario Mode: Reciprocal 3D Tactical Maneuvering
// ============================================================================
{
  const clock = createClock()
  const ac = new AircraftSystem()
  clock.addSystem(ac)

  const scenario = new ScenarioController(clock, ac, {
    mode: 'dogfight',
    distanceMeters: 2000,
    launcherSpeed: 280,
    targetSpeed: 280,
    targetAltitude: 3000
  })

  assert(scenario.config.mode === 'dogfight', 'Scenario mode must be dogfight')
  const status = scenario.getStatus()
  assert(status.mode === 'dogfight', 'ScenarioStatus mode must be dogfight')
  assert(status.modeLabel.includes('Dogfight'), 'Mode label must describe Dogfight')

  let minRange = Infinity
  let maxRange = 0
  let maxBankA = 0
  let maxBankB = 0
  let altMinA = Infinity
  let altMaxA = -Infinity
  let altMinB = Infinity
  let altMaxB = -Infinity

  // Simulate 15 seconds of dynamic BFM (1800 ticks at 120 Hz)
  for (let i = 0; i < 120 * 15; i++) {
    clock.advance(1 / 120)
    scenario.update()

    const sA = ac.getState('fighter-a')
    const sB = ac.getState('fighter-b')

    const r = Math.hypot(
      sA.position.x - sB.position.x,
      sA.position.y - sB.position.y,
      sA.position.z - sB.position.z
    )
    minRange = Math.min(minRange, r)
    maxRange = Math.max(maxRange, r)

    maxBankA = Math.max(maxBankA, Math.abs(sA.rollRad) * (180 / Math.PI))
    maxBankB = Math.max(maxBankB, Math.abs(sB.rollRad) * (180 / Math.PI))

    altMinA = Math.min(altMinA, sA.position.y)
    altMaxA = Math.max(altMaxA, sA.position.y)
    altMinB = Math.min(altMinB, sB.position.y)
    altMaxB = Math.max(altMaxB, sB.position.y)

    // Invariant: zero NaN or Infinity
    assert(Number.isFinite(sA.position.x) && Number.isFinite(sA.position.y), 'Fighter A pos finite')
    assert(Number.isFinite(sB.position.x) && Number.isFinite(sB.position.y), 'Fighter B pos finite')
  }

  // Both aircraft must actively bank and turn
  assert(maxBankA > 20.0, `Fighter A must bank dynamically in Dogfight (got ${maxBankA.toFixed(1)}°)`)
  assert(maxBankB > 20.0, `Fighter B must bank dynamically in Dogfight (got ${maxBankB.toFixed(1)}°)`)

  // A two-circle rate fight should remain largely level. The old test required
  // artificial yo-yo altitude swings even with no tactical reason for them.
  const altSpreadA = altMaxA - altMinA
  const altSpreadB = altMaxB - altMinB
  assert(
    altSpreadA < 100.0,
    `Fighter A must avoid scripted altitude oscillations (altitude delta: ${altSpreadA.toFixed(1)}m)`
  )
  assert(
    altSpreadB < 100.0,
    `Fighter B must avoid scripted altitude oscillations (altitude delta: ${altSpreadB.toFixed(1)}m)`
  )

  // Distance must fluctuate naturally as aircraft engage in two-circle rate fighting.
  assert(
    maxRange - minRange > 200,
    `Dogfight geometry must vary dynamically (range spread: ${(maxRange - minRange).toFixed(1)}m)`
  )

  console.log(
    `✓ 5. Verified Dogfight mode reciprocal 3D maneuvering (Bank A: ${maxBankA.toFixed(1)}°, Bank B: ${maxBankB.toFixed(1)}°, Alt delta A: ${altSpreadA.toFixed(0)}m, Alt delta B: ${altSpreadB.toFixed(0)}m)`
  )
}

// ============================================================================
// 6. Independent Aircraft Speed Controls Respected in Continuous Simulation
// ============================================================================
{
  const clock = createClock()
  const ac = new AircraftSystem()
  clock.addSystem(ac)

  const scenario = new ScenarioController(clock, ac, {
    mode: 'dogfight',
    distanceMeters: 2500,
    launcherSpeed: 380,
    targetSpeed: 210,
    targetAltitude: 2500
  })

  // Run 4 seconds
  for (let i = 0; i < 120 * 4; i++) {
    clock.advance(1 / 120)
    scenario.update()
  }

  const sA = ac.getState('fighter-a')
  const sB = ac.getState('fighter-b')

  assertApprox(sA.groundSpeed, 380, 20, 'Fighter A configured speed')
  assertApprox(sB.groundSpeed, 210, 20, 'Fighter B configured speed')

  console.log(
    `✓ 6. Verified independent aircraft speeds in continuous dogfight (A: ${sA.groundSpeed.toFixed(0)} m/s vs 380 m/s, B: ${sB.groundSpeed.toFixed(0)} m/s vs 210 m/s)`
  )
}

// ============================================================================
// 7. Deterministic Restart & Bit-Exact Reproducibility
// ============================================================================
{
  function runDogfight(_seed: number): {
    ax: number
    ay: number
    az: number
    bx: number
    by: number
    bz: number
  } {
    const clock = createClock()
    const ac = new AircraftSystem()
    clock.addSystem(ac)
    const sc = new ScenarioController(clock, ac, {
      mode: 'dogfight',
      distanceMeters: 2200,
      launcherSpeed: 320,
      targetSpeed: 260
    })

    for (let i = 0; i < 120 * 5; i++) {
      clock.advance(1 / 120)
      sc.update()
    }

    const a = ac.getState('fighter-a').position
    const b = ac.getState('fighter-b').position
    return { ax: a.x, ay: a.y, az: a.z, bx: b.x, by: b.y, bz: b.z }
  }

  const run1 = runDogfight(1)
  const run2 = runDogfight(2)

  assert(
    Math.abs(run1.ax - run2.ax) < 1e-9 &&
      Math.abs(run1.ay - run2.ay) < 1e-9 &&
      Math.abs(run1.az - run2.az) < 1e-9 &&
      Math.abs(run1.bx - run2.bx) < 1e-9 &&
      Math.abs(run1.by - run2.by) < 1e-9 &&
      Math.abs(run1.bz - run2.bz) < 1e-9,
    `Dogfight simulation must be 100% deterministic (diff: ${Math.abs(run1.ax - run2.ax)})`
  )

  // Verify scenario reset restores initial state exactly
  const clock = createClock()
  const ac = new AircraftSystem()
  clock.addSystem(ac)
  const sc = new ScenarioController(clock, ac, { mode: 'dogfight', distanceMeters: 2000 })
  const initA = { ...ac.getState('fighter-a').position }
  const initB = { ...ac.getState('fighter-b').position }

  for (let i = 0; i < 240; i++) clock.advance(1 / 120)
  sc.resetScenario()

  const resetA = ac.getState('fighter-a').position
  const resetB = ac.getState('fighter-b').position
  assert(
    Math.abs(resetA.x - initA.x) < 1e-6 &&
      Math.abs(resetA.z - initA.z) < 1e-6 &&
      Math.abs(resetB.x - initB.x) < 1e-6 &&
      Math.abs(resetB.z - initB.z) < 1e-6,
    'Reset scenario must restore exact initial positions'
  )

  console.log('✓ 7. Verified bit-exact determinism and clean scenario restart')
}

// ============================================================================
// 8. Scenario Compatibility & Camera Target Continuity
// ============================================================================
{
  const clock = createClock()
  const ac = new AircraftSystem()
  clock.addSystem(ac)
  const sc = new ScenarioController(clock, ac, { mode: 'dogfight' })

  // Mode switching
  sc.setMode('free')
  assert(sc.config.mode === 'free', 'Switch to free flight')
  sc.setMode('sam')
  assert(sc.config.mode === 'sam', 'Switch to SAM')
  sc.setMode('aam')
  assert(sc.config.mode === 'aam', 'Switch to AAM')
  sc.setMode('dogfight')
  assert(sc.config.mode === 'dogfight', 'Switch back to dogfight')

  // Camera targets
  const targetA = sc.getCameraTargetState()
  assert(targetA.position !== undefined, 'Camera target must provide valid snapshot')
  sc.selectUnit('fighter-b')
  const targetB = sc.getCameraTargetState()
  assert(targetB.position !== undefined, 'Camera target Fighter B valid')

  console.log('✓ 8. Verified scenario compatibility and camera target continuity')
}

// ============================================================================
// 9. UI & HUD DOM Reference Consistency (Including Phase 4B.4 Dogfight Controls)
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

  const mockTarget = setupMockDom()
  const mockRoot = createMockHudDom()
  const clock = createClock()
  const ac = new AircraftSystem()
  clock.addSystem(ac)
  const msl = new MissileSystem('aam-ir-all-f-aim-9l-sidewinder')
  clock.addSystem(msl)
  const sc = new ScenarioController(clock, ac, { mode: 'dogfight' }, msl)
  const actions = new ActionRegistry(mockTarget as unknown as Window)
  const threeCam = new THREE.PerspectiveCamera()
  const camera = new CameraRig(threeCam, mockTarget)

  const hud = new Hud(mockRoot, {
    actions,
    clock,
    camera,
    aircraft: ac,
    missile: msl,
    scenario: sc
  })

  // Verify dogfight mode button exists
  const dogfightBtn = mockRoot.querySelector('#btn-mode-dogfight')
  assert(dogfightBtn !== null, '#btn-mode-dogfight must exist in template')

  // Verify outcome badge element exists
  const outcomeBadge = mockRoot.querySelector('#hud-scen-outcome-badge')
  assert(outcomeBadge !== null, '#hud-scen-outcome-badge must exist in template')

  // Verify banner chip exists
  const bannerChip = mockRoot.querySelector('#hud-banner-chip')
  assert(bannerChip !== null, '#hud-banner-chip must exist in template')

  // Update HUD
  hud.update({ now: 1000, fps: 60, realDt: 1 / 60 }, 1)

  console.log('✓ 9. Verified HUD template DOM consistency and Phase 4B.4 Dogfight UI controls')
}

// ============================================================================
// 10. Phase 4B.4.1 Dogfight BFM Refinement Verification
//     (Turn Performance, Tight Initial Geometry, Coherent G-Limiting, Multi-Speed BFM)
// ============================================================================
{
  console.log('\n--- Phase 4B.4.1 BFM Refinement & Turn Performance ---')

  // A. Initial Geometry Validation
  {
    const clock = createClock()
    const ac = new AircraftSystem()
    clock.addSystem(ac)
    const sc = new ScenarioController(clock, ac, {
      mode: 'dogfight',
      distanceMeters: 800,
      targetAltitude: 2000
    })
    assertApprox(sc.config.launcherSpeed, 195, 1e-6, 'Default DOGFIGHT entry speed A')
    assertApprox(sc.config.targetSpeed, 200, 1e-6, 'Default DOGFIGHT entry speed B')

    const stateA = ac.getState('fighter-a')
    const stateB = ac.getState('fighter-b')

    const dx = stateB.position.x - stateA.position.x
    const dy = stateB.position.y - stateA.position.y
    const dz = stateB.position.z - stateA.position.z
    const initialRange3D = Math.hypot(dx, dy, dz)

    assertApprox(dx, 70, 1.0, 'Head-on lateral pass offset')
    assertApprox(dy, 15, 1.0, 'Initial altitude split')
    assert(
      initialRange3D >= 500 && initialRange3D <= 1000,
      `Initial separation must be in authentic 500-1000m bracket (got ${initialRange3D.toFixed(1)}m)`
    )
    assertApprox(stateA.headingRad, 0, 1e-3, 'Fighter A initial heading (North)')
    assertApprox(stateB.headingRad, Math.PI - 4 * (Math.PI / 180), 1e-3, 'Fighter B slightly converging initial heading')

    console.log(
      `✓ 10A. Verified tight initial geometry: 3D range ${initialRange3D.toFixed(1)}m, lateral pass ${dx.toFixed(1)}m, altitude split ${dy.toFixed(1)}m, opposing headings`
    )
  }

  // Switching from default AAM speeds should choose a corner-speed BFM entry,
  // while user-adjusted controls must be preserved across mode changes.
  {
    const clock = createClock()
    const ac = new AircraftSystem()
    clock.addSystem(ac)
    const sc = new ScenarioController(clock, ac)
    sc.setMode('dogfight')
    assertApprox(sc.config.launcherSpeed, 195, 1e-6, 'Dogfight mode switch starter speed A')
    assertApprox(sc.config.targetSpeed, 200, 1e-6, 'Dogfight mode switch starter speed B')
    sc.setLauncherSpeed(285)
    sc.setTargetSpeed(175)
    sc.setMode('aam')
    sc.setMode('dogfight')
    assertApprox(sc.config.launcherSpeed, 285, 1e-6, 'Dogfight preserves manually set launcher speed')
    assertApprox(sc.config.targetSpeed, 175, 1e-6, 'Dogfight preserves manually set target speed')
  }

  // A true rear-aspect perch is already an offensive position: the attacker
  // should lead-pursue, while the defending aircraft chooses a rate turn.
  {
    const clock = createClock()
    const ac = new AircraftSystem()
    clock.addSystem(ac)
    const sc = new ScenarioController(clock, ac, {
      mode: 'dogfight', aspect: 'rear', distanceMeters: 700,
      launcherSpeed: 185, targetSpeed: 185
    })
    clock.advance(1 / 120)
    sc.update()
    assert(ac.getState('fighter-a').maneuverLabel.includes('Lead Pursuit'),
      'Rear-aspect attacker must retain real offensive geometry')
    assert(ac.getState('fighter-b').maneuverLabel.includes('Defensive Radius Fight') ||
      ac.getState('fighter-b').maneuverLabel.includes('Rate Fight') ||
      ac.getState('fighter-b').maneuverLabel.includes('Defensive Rate Turn'),
      'Rear-aspect defender must enter a sustained rate turn')
  }

  // B. BFM Flight Performance Across Multiple Speed Combinations
  interface SpeedTrial {
    name: string
    speedA: number
    speedB: number
  }

  const trials: SpeedTrial[] = [
    { name: 'Default Focused Merge (195/200 m/s)', speedA: 195, speedB: 200 },
    { name: 'Equal Combat Speeds (220 m/s)', speedA: 220, speedB: 220 },
    { name: 'Corner Speed Engagement (185 m/s)', speedA: 185, speedB: 185 },
    { name: 'Asymmetric Speeds (280 m/s vs 190 m/s)', speedA: 280, speedB: 190 }
  ]

  for (const trial of trials) {
    const clock = createClock()
    const ac = new AircraftSystem()
    clock.addSystem(ac)
    const sc = new ScenarioController(clock, ac, {
      mode: 'dogfight',
      distanceMeters: 800,
      launcherSpeed: trial.speedA,
      targetSpeed: trial.speedB,
      targetAltitude: 2000
    })

    let maxTurnRateA = 0
    let maxTurnRateB = 0
    let minTurnRadiusA = Infinity
    let minTurnRadiusB = Infinity
    let maxLoadFactorA = 0
    let maxLoadFactorB = 0
    let maxRollRateA = 0
    let maxRollRateB = 0
    let maxStepDeltaA = 0
    let maxStepDeltaB = 0
    let minEngageDist = Infinity
    let maxEngageDist = 0
    let accumulatedTurnRateA = 0
    let accumulatedTurnRateB = 0
    let accumulatedLoadA = 0
    let accumulatedLoadB = 0
    let accumulatedDistance = 0
    let combatSamples = 0
    const tacticalObjectivesA = new Set<string>()
    const tacticalObjectivesB = new Set<string>()
    let rateFightSamplesA = 0
    let rateFightSamplesB = 0
    let bankReversalsA = 0
    let bankReversalsB = 0
    let lastSignA = 0
    let lastSignB = 0
    let minAspectA = 180
    let minAspectB = 180
    let maxAltitudeExcursionA = 0
    let maxAltitudeExcursionB = 0

    let prevPosA = { ...ac.getState('fighter-a').position }
    let prevPosB = { ...ac.getState('fighter-b').position }
    const initialAltitudeA = prevPosA.y
    const initialAltitudeB = prevPosB.y
    let prevRollA = ac.getState('fighter-a').rollRad
    let prevRollB = ac.getState('fighter-b').rollRad

    // Simulate 25 seconds of dogfight (3000 ticks at 120 Hz)
    const totalTicks = 120 * 25
    for (let i = 0; i < totalTicks; i++) {
      clock.advance(1 / 120)
      sc.update()

      const sA = ac.getState('fighter-a')
      const sB = ac.getState('fighter-b')

      tacticalObjectivesA.add(sA.maneuverLabel)
      tacticalObjectivesB.add(sB.maneuverLabel)
      // Step position continuity (no teleportation)
      const stepA = Math.hypot(sA.position.x - prevPosA.x, sA.position.y - prevPosA.y, sA.position.z - prevPosA.z)
      const stepB = Math.hypot(sB.position.x - prevPosB.x, sB.position.y - prevPosB.y, sB.position.z - prevPosB.z)
      maxStepDeltaA = Math.max(maxStepDeltaA, stepA)
      maxStepDeltaB = Math.max(maxStepDeltaB, stepB)
      prevPosA = { ...sA.position }
      prevPosB = { ...sB.position }

      // Roll rate
      const rollRateA = (Math.abs(sA.rollRad - prevRollA) * 120 * 180) / Math.PI
      const rollRateB = (Math.abs(sB.rollRad - prevRollB) * 120 * 180) / Math.PI
      maxRollRateA = Math.max(maxRollRateA, rollRateA)
      maxRollRateB = Math.max(maxRollRateB, rollRateB)
      prevRollA = sA.rollRad
      prevRollB = sB.rollRad

      // Turn metrics
      const turnRateDegA = (Math.abs(sA.yawRateRadPerSec ?? 0) * 180) / Math.PI
      const turnRateDegB = (Math.abs(sB.yawRateRadPerSec ?? 0) * 180) / Math.PI
      maxTurnRateA = Math.max(maxTurnRateA, turnRateDegA)
      maxTurnRateB = Math.max(maxTurnRateB, turnRateDegB)
      maxAltitudeExcursionA = Math.max(maxAltitudeExcursionA, Math.abs(sA.position.y - initialAltitudeA))
      maxAltitudeExcursionB = Math.max(maxAltitudeExcursionB, Math.abs(sB.position.y - initialAltitudeB))

      if (sA.turnRadiusMeters && Number.isFinite(sA.turnRadiusMeters)) {
        minTurnRadiusA = Math.min(minTurnRadiusA, sA.turnRadiusMeters)
      }
      if (sB.turnRadiusMeters && Number.isFinite(sB.turnRadiusMeters)) {
        minTurnRadiusB = Math.min(minTurnRadiusB, sB.turnRadiusMeters)
      }

      if (sA.loadFactorG) maxLoadFactorA = Math.max(maxLoadFactorA, sA.loadFactorG)
      if (sB.loadFactorG) maxLoadFactorB = Math.max(maxLoadFactorB, sB.loadFactorG)

      const dist = Math.hypot(
        sA.position.x - sB.position.x,
        sA.position.y - sB.position.y,
        sA.position.z - sB.position.z
      )
      minEngageDist = Math.min(minEngageDist, dist)
      maxEngageDist = Math.max(maxEngageDist, dist)

      if (i >= 120 * 3) {
        combatSamples++
        accumulatedTurnRateA += turnRateDegA
        accumulatedTurnRateB += turnRateDegB
        accumulatedLoadA += sA.loadFactorG ?? 1
        accumulatedLoadB += sB.loadFactorG ?? 1
        accumulatedDistance += dist
        if (sA.maneuverLabel.includes('Rate Fight') || sA.maneuverLabel.includes('Defensive Rate Turn') || sA.maneuverLabel.includes('Overshoot Recovery')) rateFightSamplesA++
        if (sB.maneuverLabel.includes('Rate Fight') || sB.maneuverLabel.includes('Defensive Rate Turn') || sB.maneuverLabel.includes('Overshoot Recovery')) rateFightSamplesB++

        // A reversal only counts once the bank is established past 12° on either side.
        const signA = Math.abs(sA.rollRad) > 12 * Math.PI / 180 ? Math.sign(sA.rollRad) : 0
        const signB = Math.abs(sB.rollRad) > 12 * Math.PI / 180 ? Math.sign(sB.rollRad) : 0
        if (signA !== 0) {
          if (lastSignA !== 0 && signA !== lastSignA) bankReversalsA++
          lastSignA = signA
        }
        if (signB !== 0) {
          if (lastSignB !== 0 && signB !== lastSignB) bankReversalsB++
          lastSignB = signB
        }

        // Relative aspect angle: 0° = on the opponent's tail, 180° = head-on.
        const dx = sB.position.x - sA.position.x
        const dz = sB.position.z - sA.position.z
        const horizontalRange = Math.max(1, Math.hypot(dx, dz))
        const aspectA = Math.acos(Math.max(-1, Math.min(1, (dx * Math.sin(sB.headingRad) - dz * Math.cos(sB.headingRad)) / horizontalRange))) * 180 / Math.PI
        const aspectB = Math.acos(Math.max(-1, Math.min(1, (-dx * Math.sin(sA.headingRad) + dz * Math.cos(sA.headingRad)) / horizontalRange))) * 180 / Math.PI
        minAspectA = Math.min(minAspectA, aspectA)
        minAspectB = Math.min(minAspectB, aspectB)
      }

      // Zero NaN or Infinity throughout
      assert(Number.isFinite(sA.position.x) && Number.isFinite(sA.rollRad), 'A finite state')
      assert(Number.isFinite(sB.position.x) && Number.isFinite(sB.rollRad), 'B finite state')
    }

    // Verify coherent G-limited turning performance matching flight mechanics
    const minExpectedRateA = ((77.0 / trial.speedA) * 180) / Math.PI - 1.5
    const minExpectedRateB = ((77.0 / trial.speedB) * 180) / Math.PI - 1.5
    const maxExpectedRadiusA = (trial.speedA * trial.speedA) / 70.0
    const maxExpectedRadiusB = (trial.speedB * trial.speedB) / 70.0

    assert(
      maxTurnRateA >= minExpectedRateA,
      `Fighter A turn rate must reach >= ${minExpectedRateA.toFixed(1)}°/s at ${trial.speedA} m/s (got ${maxTurnRateA.toFixed(1)}°/s)`
    )
    assert(
      maxTurnRateB >= minExpectedRateB,
      `Fighter B turn rate must reach >= ${minExpectedRateB.toFixed(1)}°/s at ${trial.speedB} m/s (got ${maxTurnRateB.toFixed(1)}°/s)`
    )

    assert(
      minTurnRadiusA <= maxExpectedRadiusA,
      `Fighter A turn radius must be tight (<= ${maxExpectedRadiusA.toFixed(0)}m, got ${minTurnRadiusA.toFixed(0)}m)`
    )
    assert(
      minTurnRadiusB <= maxExpectedRadiusB,
      `Fighter B turn radius must be tight (<= ${maxExpectedRadiusB.toFixed(0)}m, got ${minTurnRadiusB.toFixed(0)}m)`
    )

    assert(
      maxLoadFactorA >= 6.0 && maxLoadFactorA <= 9.0,
      `Fighter A G load must be in 6.0-9.0G combat envelope (got ${maxLoadFactorA.toFixed(1)}G)`
    )
    assert(
      maxLoadFactorB >= 6.0 && maxLoadFactorB <= 9.0,
      `Fighter B G load must be in 6.0-9.0G combat envelope (got ${maxLoadFactorB.toFixed(1)}G)`
    )

    // Roll rate limit check
    assert(
      maxRollRateA <= 125,
      `Fighter A roll rate must respect ~120°/s limit (got ${maxRollRateA.toFixed(1)}°/s)`
    )
    assert(
      maxRollRateB <= 125,
      `Fighter B roll rate must respect ~120°/s limit (got ${maxRollRateB.toFixed(1)}°/s)`
    )

    // Retain smooth turns without oscillatory bank reversals in these 25 s cases.
    assert(bankReversalsA <= 3 && bankReversalsB <= 3,
      `BFM must not oscillate between bank directions (A: ${bankReversalsA}, B: ${bankReversalsB})`)
    // Phase 4B.4.2.2A replaces the fixed >=60% rate-policy golden expectation.
    // Decision correctness and physical responses are tested in verify_phase4b422a.
    assert(tacticalObjectivesA.size >= 2 && tacticalObjectivesB.size >= 2,
      `Geometry-aware objectives must respond (rate observation A: ${(100 * rateFightSamplesA / combatSamples).toFixed(0)}%, B: ${(100 * rateFightSamplesB / combatSamples).toFixed(0)}%)`)
    assert(maxAltitudeExcursionA < 100 && maxAltitudeExcursionB < 100,
      `BFM should not yo-yo without reason (A: ${maxAltitudeExcursionA.toFixed(0)}m, B: ${maxAltitudeExcursionB.toFixed(0)}m)`)

    // Zero teleportation
    assert(
      maxStepDeltaA < 3.5,
      `Fighter A motion must be continuous (max step delta: ${maxStepDeltaA.toFixed(2)}m)`
    )
    assert(
      maxStepDeltaB < 3.5,
      `Fighter B motion must be continuous (max step delta: ${maxStepDeltaB.toFixed(2)}m)`
    )

    // Tight arena bounds: aircraft must NOT drift miles apart (stay within two-circle arena)
    assert(
      maxEngageDist <= 3200,
      `Aircraft must remain within close dogfight arena (max separation: ${maxEngageDist.toFixed(0)}m)`
    )

    console.log(
      `✓ 10B. [${trial.name}]:
        • Turn Rate: A = ${maxTurnRateA.toFixed(1)}°/s, B = ${maxTurnRateB.toFixed(1)}°/s
        • Turn Radius: A = ${minTurnRadiusA.toFixed(0)}m, B = ${minTurnRadiusB.toFixed(0)}m
        • Load Factor: A = ${maxLoadFactorA.toFixed(1)}G, B = ${maxLoadFactorB.toFixed(1)}G
        • 3s-25s average rate: A = ${(accumulatedTurnRateA / combatSamples).toFixed(1)}°/s, B = ${(accumulatedTurnRateB / combatSamples).toFixed(1)}°/s
        • 3s-25s average G: A = ${(accumulatedLoadA / combatSamples).toFixed(1)}, B = ${(accumulatedLoadB / combatSamples).toFixed(1)}
        • Separation: min = ${minEngageDist.toFixed(0)}m, max = ${maxEngageDist.toFixed(0)}m, avg = ${(accumulatedDistance / combatSamples).toFixed(0)}m
        • Closest opponent-tail aspect: A = ${minAspectA.toFixed(1)}°, B = ${minAspectB.toFixed(1)}°
        • Rate-fight fraction: A = ${(100 * rateFightSamplesA / combatSamples).toFixed(0)}%, B = ${(100 * rateFightSamplesB / combatSamples).toFixed(0)}%
        • Established bank reversals: A = ${bankReversalsA}, B = ${bankReversalsB}
        • Peak altitude excursion: A = ${maxAltitudeExcursionA.toFixed(0)}m, B = ${maxAltitudeExcursionB.toFixed(0)}m
        • Max Step Delta: A = ${maxStepDeltaA.toFixed(2)}m, B = ${maxStepDeltaB.toFixed(2)}m`
    )
  }
}

console.log('\nALL PHASE 4B.4 & 4B.4.1 VERIFICATION CHECKS PASSED!')


