import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { AircraftSystem, EngagementFlightPropagator, type EngagementSpawnSpec } from '../../src/renderer/src/aircraft/AircraftSystem'
import { DogfightDynamics } from '../../src/renderer/src/aircraft/DogfightDynamics'
import { DogfightPilot } from '../../src/renderer/src/aircraft/DogfightPilot'
import { DOGFIGHT_SCENARIOS, getDogfightScenario } from '../../src/renderer/src/aircraft/DogfightScenarios'
import { ScenarioController } from '../../src/renderer/src/scenario/ScenarioController'
import { SimulationClock } from '../../src/renderer/src/core/SimulationClock'
import { Hud } from '../../src/renderer/src/ui/Hud'
import { runTrial } from './helpers/dogfightTrial'

const dt = 1 / 120
const clockFor = (): SimulationClock => new SimulationClock({ tickRateHz: 120, maxSubSteps: 32, maxFrameTime: .25 })
const snapshots = (a: AircraftSystem) => a.allIds().map(id => a.getState(id))

// Identity/configuration and physical initialization are independent axes.
for (const aspect of ['rear', 'side', 'front'] as const) {
  const clock = clockFor(), ac = new AircraftSystem(); clock.addSystem(ac)
  const sc = new ScenarioController(clock, ac, { mode: 'dogfight', aspect, dogfightScenario: 'horizontal-rate', launcherSpeed: 195, targetSpeed: 280 })
  const initial = snapshots(ac)
  const referenceClock = clockFor(), referenceAircraft = new AircraftSystem()
  referenceClock.addSystem(referenceAircraft)
  new ScenarioController(referenceClock, referenceAircraft, { mode: 'dogfight', aspect, dogfightScenario: 'general', launcherSpeed: 195, targetSpeed: 280 })
  assert.deepEqual(initial, snapshots(referenceAircraft), 'policy selection does not alter aspect spawn geometry')
  for (let i = 0; i < 600; i++) clock.advance(dt)
  const firstRun = snapshots(ac)
  sc.resetScenario()
  assert.equal(sc.config.dogfightScenario, 'horizontal-rate')
  assert.equal(sc.config.aspect, aspect)
  assert.deepEqual(snapshots(ac), initial, 'scenario restart restores exact initialization')
  for (let i = 0; i < 600; i++) clock.advance(dt)
  assert.deepEqual(snapshots(ac), firstRun, 'restart clears energy-policy memory and repeats exactly')
  clock.reset()
  assert.equal(sc.config.dogfightScenario, 'horizontal-rate')
  assert.deepEqual(snapshots(ac), initial, 'clock reset preserves selected policy and initial states')
  const paused = snapshots(ac); clock.pause(); clock.advance(.1)
  assert.deepEqual(snapshots(ac), paused)
  clock.step(); clock.advance(0); assert.equal(clock.tick, 1)
  clock.resume(); clock.setTimeScale(2); clock.advance(dt); assert.equal(clock.tick, 3)
  for (const otherAspect of ['front', 'rear', 'side'] as const) {
    sc.setAspect(otherAspect)
    assert.equal(sc.config.aspect, otherAspect)
    assert.equal(sc.config.dogfightScenario, 'horizontal-rate')
  }
  sc.setLauncherSpeed(220); sc.setTargetSpeed(185)
  assert.equal(sc.config.dogfightScenario, 'horizontal-rate')
  assert.equal(ac.getState('fighter-a').airspeed, 220)
  assert(Math.abs(ac.getState('fighter-b').airspeed - 185) < 1e-9)
  for (const mode of ['aam', 'sam', 'free', 'dogfight'] as const) {
    sc.setMode(mode); assert.equal(sc.config.dogfightScenario, 'horizontal-rate')
  }
  assert.equal(sc.setDogfightScenario('general'), true)
  assert.equal(sc.config.aspect, 'side', 'changing scenario does not change aspect')
  assert.equal(sc.setDogfightScenario('horizontal-rate'), true)
  const beforeInvalid = snapshots(ac), tick = clock.tick
  for (const unavailable of ['rolling-scissors', 'vertical-spiral', 'invalid']) {
    assert.equal(sc.setDogfightScenario(unavailable), false)
    assert.equal(sc.config.dogfightScenario, 'horizontal-rate')
    assert.deepEqual(snapshots(ac), beforeInvalid); assert.equal(clock.tick, tick)
  }
}

// A non-DOGFIGHT run must be identical regardless of the stored DOGFIGHT policy.
for (const mode of ['aam', 'sam', 'free'] as const) {
  const versions = (['general', 'horizontal-rate'] as const).map(dogfightScenario => {
    const clock = clockFor(), aircraft = new AircraftSystem(); clock.addSystem(aircraft)
    new ScenarioController(clock, aircraft, { mode, dogfightScenario })
    for (let i = 0; i < 1200; i++) clock.advance(dt)
    return snapshots(aircraft)
  })
  assert.deepEqual(versions[0], versions[1], `${mode} ignores DOGFIGHT policy`)
}

// Preview clones the physical state and sustainable-load observer, without touching live state.
{
  const spawn: EngagementSpawnSpec = { id: 'fighter-a', active: true, role: 'dogfight-a', isDogfight: true,
    dogfightScenario: 'horizontal-rate', initialPosition: { x: 0, y: 2000, z: 0 }, headingRad: 0,
    speed: 195, maneuverPreset: 'gentle', maneuverLabel: 'test' }
  const a = new EngagementFlightPropagator(spawn), b = new EngagementFlightPropagator(spawn)
  const target = new DogfightDynamics('fighter-b', { x: 700, y: 2000, z: 100 }, 195, Math.PI).snapshot()
  for (let i = 0; i < 1200; i++) { a.step(dt, target); b.step(dt, target) }
  a.samplePreviewFromCurrent(4, 20)
  assert.deepEqual(a.step(dt, target), b.step(dt, target), 'preview cannot mutate sustainable-load history')
}

// Shared geometry responses remain, and the horizontal policy actually changes rate priorities.
{
  const own = new DogfightDynamics('fighter-a', { x: 0, y: 2000, z: 0 }, 195).snapshot()
  const target = new DogfightDynamics('fighter-b', { x: 700, y: 2000, z: 100 }, 195, Math.PI).snapshot()
  const pilot = new DogfightPilot('horizontal-rate')
  assert(pilot.command(own, target).label.includes('Rate Fight'))
  const slow = { ...new DogfightDynamics('fighter-a', own.position, 185).snapshot(), simTime: 1 }
  const observed = pilot.command(slow, target)
  const general = new DogfightPilot().command(slow, target)
  assert(observed.targetBankRad < general.targetBankRad, 'observed energy loss unloads rate turn without changing physics')
  const copy = pilot.clone()
  assert.deepEqual(pilot.command({ ...slow, simTime: 2 }, target), copy.command({ ...slow, simTime: 2 }, target))
  const rear = new DogfightDynamics('fighter-b', { x: 0, y: 2000, z: -700 }, 195).snapshot()
  assert(new DogfightPilot('horizontal-rate').command(own, rear).label.includes('Lead Pursuit'))
  assert(new DogfightPilot('horizontal-rate').command(rear, own).label.includes('Defensive'))
  const near = new DogfightDynamics('fighter-b', { x: 0, y: 2000, z: -200 }, 185).snapshot()
  const fast = new DogfightDynamics('fighter-a', own.position, 320).snapshot()
  assert(new DogfightPilot('horizontal-rate').command(fast, near).label.includes('Lag Pursuit'))
}

// Verify actual generated UI markup, rather than source-text placeholders.
{
  const savedWindow = globalThis.window
  ;(globalThis as any).window = {}
  const html = (Hud.prototype as any).template.call({ deps: { clock: { tickRateHz: 120 }, actions: { all: () => [] } } }) as string
  ;(globalThis as any).window = savedWindow
  const selector = html.match(/<select[^>]*id="input-dogfight-scenario"[^>]*>([\s\S]*?)<\/select>/)![1]
  assert(selector.includes('Horizontal Rate Fight'))
  for (const definition of DOGFIGHT_SCENARIOS) {
    const option = selector.match(new RegExp(`<option value="${definition.id}"([^>]*)>([^<]*)</option>`))!
    assert(option, definition.id)
    assert.equal(option[1].includes('disabled'), !definition.implemented)
    if (!definition.implemented) assert(option[2].includes('Not implemented'))
  }
  assert(html.includes('data-scenario-aspect="rear"') && html.includes('data-scenario-aspect="front"'))
  assert.throws(() => getDogfightScenario('rolling-scissors' as any))
}

const results: any[] = []
for (const aspect of ['rear', 'side', 'front'] as const) {
  for (const [a, b] of [[185, 185], [220, 220], [280, 280], [195, 200], [280, 190]]) {
    const horizontal = runTrial(aspect, a, b, 'horizontal-rate')
    assert.deepEqual(horizontal, runTrial(aspect, a, b, 'horizontal-rate'), 'bit-exact 120s Horizontal Rate Fight repeat')
    const general = runTrial(aspect, a, b, 'general')
    assert.notDeepEqual(horizontal.rows, general.rows, 'selected policy has an observable tactical effect')
    if (aspect === 'rear' && a === 185 && b === 185) assert(horizontal.summary.repeatCounts.every(n => n <= 1), 'avoid the old repeated rear orbit lock')
    if (aspect === 'side' && a === 220 && b === 220) assert(horizontal.summary.repeatCounts.every(n => n <= 2), 'limit recurring side geometry while permitting slow tactical progress')
    if (aspect === 'front' && a === 220 && b === 220) assert(horizontal.summary.repeatCounts.every(n => n <= 1), 'retain an exit from the old front orbit pattern')
    // Detect actual full-revolution geometry returns. Symmetric stalemates are allowed;
    // repeated warning counts remain observations rather than a manufactured winner.
    results.push({ aspect, a, b, horizontal, general })
    console.log('HORIZONTAL', aspect, a, b, JSON.stringify(horizontal.summary), 'GENERAL repeats', general.summary.repeatCounts)
  }
}
const warnings = results.reduce((n, r) => n + r.horizontal.summary.repeatCounts[0] + r.horizontal.summary.repeatCounts[1], 0)
const recovery = results.filter(r => r.horizontal.stateTimes.some((s: Record<string, number>) => s['Dogfight · Energy Recovery'] > 0)).length
const rejoin = results.filter(r => r.horizontal.stateTimes.some((s: Record<string, number>) => s['Dogfight · Rejoin · Intercept'] > 0)).length
assert(recovery > 0 && rejoin > 0, 'horizontal priority retains recovery and rejoin responses')
console.log('HORIZONTAL SUMMARY', JSON.stringify({ cases: results.length, warnings, recoveryCases: recovery, rejoinCases: rejoin }))
if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(results, null, 2))
console.log('PASS Horizontal Rate Fight selection, persistence, UI availability, 120s repeatability, physics and compatibility')
