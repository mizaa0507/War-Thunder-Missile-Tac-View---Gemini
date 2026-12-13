import assert from 'node:assert/strict'
import { Quaternion, Vector3 } from 'three'
import { DogfightDynamics, availableDogfightG, DOGFIGHT_GRAVITY as G } from '../../src/renderer/src/aircraft/DogfightDynamics'
import { AircraftSystem, EngagementFlightPropagator } from '../../src/renderer/src/aircraft/AircraftSystem'
import { ScenarioController } from '../../src/renderer/src/scenario/ScenarioController'
import { SimulationClock } from '../../src/renderer/src/core/SimulationClock'
import { MissileSystem } from '../../src/renderer/src/missile/MissileSystem'
import type { AircraftStateSnapshot } from '../../src/renderer/src/aircraft/types'

const dt = 1 / 120, deg = 180 / Math.PI
const vec = (v: {x: number; y: number; z: number}): Vector3 => new Vector3(v.x, v.y, v.z)
const distance = (a: AircraftStateSnapshot, b: AircraftStateSnapshot): number => vec(a.position).distanceTo(vec(b.position))
const energy = (s: AircraftStateSnapshot): number => s.airspeed ** 2 / 2 + G * s.position.y
const near = (a: number, b: number, tolerance: number, label: string): void => assert(Math.abs(a-b) < tolerance, `${label}: ${a} vs ${b}`)

function invariant(a: AircraftStateSnapshot, b: AircraftStateSnapshot): void {
  for (const x of [...Object.values(b.position), ...Object.values(b.velocity), ...Object.values(b.orientation)]) assert(Number.isFinite(x))
  near(vec(b.velocity).length(), b.airspeed, 1e-8, 'speed')
  const q = new Quaternion(b.orientation.x, b.orientation.y, b.orientation.z, b.orientation.w)
  near(q.length(), 1, 1e-10, 'unit quaternion')
  const nose = new Vector3(0,0,-1).applyQuaternion(q)
  assert(nose.dot(vec(b.velocity).normalize()) > 1 - 1e-10, 'nose follows flight path')
  assert((b.loadFactorG ?? 0) <= Math.min(8, availableDogfightG(b.airspeed)) + 1e-8, 'G ceiling')
  assert(Math.abs(b.bodyRollRateRadPerSec ?? 0) <= 120 / deg + 1e-9, 'roll rate')
  assert(Math.abs((b.bodyRollRateRadPerSec ?? 0) - (a.bodyRollRateRadPerSec ?? 0)) <= 360 / deg * dt + 1e-8, 'roll acceleration')
  assert(distance(a,b) <= Math.max(a.airspeed,b.airspeed) * dt + 1e-8, 'continuous position')
  const qa = new Quaternion(a.orientation.x,a.orientation.y,a.orientation.z,a.orientation.w)
  assert(qa.angleTo(q) < 0.08, 'continuous quaternion through vertical')
  const oldDirection=vec(a.velocity).normalize(), newDirection=vec(b.velocity).normalize()
  const measuredRate = Math.atan2(oldDirection.clone().cross(newDirection).length(),oldDirection.dot(newDirection)) / dt
  near(measuredRate,b.flightPathRateRadPerSec ?? 0, 1e-5, 'measured path rate')
  if(measuredRate>1e-4) near(b.flightPathRadiusMeters!, b.airspeed/measuredRate,
    0.01+b.flightPathRadiusMeters!*1e-5, 'curvature radius')
  // Independently reconstruct aerodynamic normal acceleration from velocity change.
  // Remove gravity and axial acceleration; no reliance on the telemetry G formula.
  const middle=vec(a.velocity).add(vec(b.velocity)).normalize()
  const aerodynamic=vec(b.velocity).sub(vec(a.velocity)).divideScalar(dt).add(new Vector3(0,G,0))
  const normal=aerodynamic.addScaledVector(middle,-aerodynamic.dot(middle)).length()/G
  near(normal,b.loadFactorG!,0.12,'G reconstructed from trajectory')
}

function turn(name: string, climb: number): AircraftStateSnapshot {
  const bank = Math.PI / 3
  const f = new DogfightDynamics('fighter-a', {x:0,y:4000,z:0}, 220, 0, 0, bank)
  let s = f.snapshot(), initial = s, maxG = 0
  for (let i=0;i<120*12;i++) {
    const next = f.step(dt, {targetBankRad:bank,
      normalLoadG:(G+(climb-s.velocity.y)*1.8)/(G*Math.cos(s.rollRad)*Math.cos(s.pitchRad)), throttle:0.35})
    invariant(s,next); s=next; maxG=Math.max(maxG,s.loadFactorG ?? 0)
  }
  if (climb === 0) assert(Math.abs(s.position.y-initial.position.y)<1, 'level turn altitude')
  if (climb > 0) assert(s.position.y-initial.position.y>180 && s.airspeed<initial.airspeed, 'climbing turn trades kinetic energy')
  if (climb < 0) assert(s.position.y-initial.position.y < -180 && s.airspeed>initial.airspeed, 'descending turn gains kinetic energy')
  console.log(JSON.stringify({test:name, speed:s.airspeed,g:s.loadFactorG,maxG,
    rateDeg:(s.flightPathRateRadPerSec ?? 0)*deg,radius:s.flightPathRadiusMeters,
    bankDeg:s.rollRad*deg,pitchDeg:s.pitchRad*deg,altitude:s.position.y,deltaEnergy:energy(s)-energy(initial)}))
  return s
}
turn('level turn',0); turn('climbing turn',20); turn('descending turn',-20)

// Vertical loop and oblique / changing planes: body lift, no position trajectories.
for (const mode of ['vertical','oblique','changing']) {
  const f = new DogfightDynamics('fighter-a',{x:0,y:5000,z:0},300)
  let s=f.snapshot(), maxPitch=0,minPitch=0,backwards=false, maxAltitude=5000
  for (let i=0;i<120*35;i++) {
    const rollRate = mode === 'changing' && i>720 && i<960 ? 35/deg : 0
    const next=f.step(dt,{targetBankRad:0,normalLoadG:6,throttle:1,
      rollRateRadPerSec:mode==='oblique' && i<120 ? 40/deg : rollRate})
    invariant(s,next); s=next
    maxPitch=Math.max(maxPitch,s.pitchRad*deg);minPitch=Math.min(minPitch,s.pitchRad*deg)
    maxAltitude=Math.max(maxAltitude,s.position.y)
    backwards ||= s.velocity.z>50
  }
  console.log(JSON.stringify({test:mode,speed:s.airspeed,g:s.loadFactorG,rateDeg:(s.flightPathRateRadPerSec ?? 0)*deg,
    radius:s.flightPathRadiusMeters,bankDeg:s.rollRad*deg,pitchDeg:s.pitchRad*deg,altitude:s.position.y,maxAltitude,maxPitch,minPitch}))
  assert(maxPitch>(mode==='vertical' ? 85 : 30) && minPitch < -30 && backwards, `${mode}: upward, inverted, downward flight`)
}

// Lift cannot create energy: compare accumulated propulsive/drag work at midpoint.
for (const load of [1,8]) {
  const f=new DogfightDynamics('fighter-a',{x:0,y:6000,z:0},220)
  let s=f.snapshot(), initial=s, work=0
  for(let i=0;i<120*10;i++) {
    const next=f.step(dt,{targetBankRad:load===8 ? Math.acos(1/8) : 0,normalLoadG:load,throttle:0})
    invariant(s,next)
    const v=(s.airspeed+next.airspeed)/2, n=(s.loadFactorG!+next.loadFactorG!)/2
    work+=(-2*(v/200)**2-0.12*n*n*(200/Math.max(v,40))**2)*v*dt
    s=next
  }
  // Independent trapezoidal work estimate includes a finite 12 G/s load ramp;
  // allow <0.15% of the high-G energy loss for quadrature / envelope clipping.
  near(energy(s)-energy(initial),work,20,'mechanical energy vs dissipative work (J/kg)')
  assert(energy(s)<energy(initial))
  console.log(JSON.stringify({test:`idle ${load}G`,speed:s.airspeed,deltaEnergy:energy(s)-energy(initial),work}))
}

// Smooth roll reversal and low speed lift envelope (no minimum fictitious 1G).
for (const speed of [40,100,185,500]) {
  const f=new DogfightDynamics('fighter-a',{x:0,y:6000,z:0},speed)
  let s=f.snapshot()
  for(let i=0;i<120*4;i++) {
    const next=f.step(dt,{targetBankRad:0,normalLoadG:99,throttle:1,rollRateRadPerSec:(i<240 ? 999 : -999)})
    invariant(s,next); s=next
  }
}

function engagement(a: number,b: number): string {
  const clock=new SimulationClock({tickRateHz:120,maxSubSteps:32,maxFrameTime:0.25})
  const ac=new AircraftSystem();clock.addSystem(ac)
  const missile=new MissileSystem('aam-ir-all-f-aim-9l-sidewinder')
  const sc=new ScenarioController(clock,ac,{mode:'dogfight',launcherSpeed:a,targetSpeed:b,targetAltitude:2000},missile)
  const initial=JSON.stringify(ac.allIds().map(id=>ac.getState(id)))
  const initialA=ac.getState('fighter-a'), initialB=ac.getState('fighter-b')
  near(ac.getState('fighter-a').airspeed,a,1e-8,'initial A');near(ac.getState('fighter-b').airspeed,b,1e-8,'initial B')
  let minSeparation=Infinity,maxSeparation=0, maxG=0,minAspect=180
  for(let i=0;i<120*60;i++) {
    const oldA=ac.getState('fighter-a'),oldB=ac.getState('fighter-b')
    clock.advance(dt);sc.update()
    const sa=ac.getState('fighter-a'),sb=ac.getState('fighter-b')
    invariant(oldA,sa);invariant(oldB,sb)
    const sep=distance(sa,sb);minSeparation=Math.min(minSeparation,sep);maxSeparation=Math.max(maxSeparation,sep)
    const los=vec(sb.position).sub(vec(sa.position)).normalize()
    minAspect=Math.min(minAspect,Math.acos(Math.max(-1,Math.min(1,los.dot(vec(sb.velocity).normalize()))))*deg)
    maxG=Math.max(maxG,sa.loadFactorG!,sb.loadFactorG!)
  }
  const sa=ac.getState('fighter-a'), sb=ac.getState('fighter-b')
  const final=JSON.stringify([sa,sb])
  assert(Math.abs(sa.airspeed-a)>1 && Math.abs(sb.airspeed-b)>1,'setup does not overwrite energy')
  clock.pause();clock.advance(0.1);assert.equal(JSON.stringify([ac.getState('fighter-a'),ac.getState('fighter-b')]),final)
  clock.step();clock.advance(0);assert.equal(clock.tick,7201)
  clock.resume();clock.advance(dt);assert.equal(clock.tick,7202)
  clock.setTimeScale(2);clock.advance(dt);assert.equal(clock.tick,7204,'simulation speed scales fixed ticks')
  sc.resetScenario();assert.equal(JSON.stringify(ac.allIds().map(id=>ac.getState(id))),initial,'exact restart')
  for(const mode of ['free','sam','aam','dogfight'] as const) {
    sc.setMode(mode);clock.advance(dt);sc.update()
    assert(Number.isFinite(ac.getState('fighter-b').airspeed))
  }
  console.log(JSON.stringify({test:`60s ${a}/${b}`,speedA:sa.airspeed,speedB:sb.airspeed,maxG,
    gA:sa.loadFactorG,gB:sb.loadFactorG,
    rateA:sa.flightPathRateRadPerSec!*deg,radiusA:sa.flightPathRadiusMeters,
    rateB:sb.flightPathRateRadPerSec!*deg,radiusB:sb.flightPathRadiusMeters,
    bankA:sa.rollRad*deg,pitchA:sa.pitchRad*deg,altitudeA:sa.position.y,
    bankB:sb.rollRad*deg,pitchB:sb.pitchRad*deg,altitudeB:sb.position.y,
    deltaEnergyA:energy(sa)-energy(initialA),deltaEnergyB:energy(sb)-energy(initialB),
    separation:distance(sa,sb),minSeparation,maxSeparation,minAspect,
    aspect:Math.acos(Math.max(-1,Math.min(1,vec(sb.position).sub(vec(sa.position)).normalize().dot(vec(sb.velocity).normalize()))))*deg}))
  return final
}
for(const [a,b] of [[195,200],[220,220],[185,185],[280,190]]) assert.equal(engagement(a,b),engagement(a,b),'bit exact repeat')

// Existing launch-state inheritance with an actual steep, rolling DOGFIGHT snapshot.
{
  const f=new DogfightDynamics('fighter-a',{x:100,y:5000,z:200},270)
  let s=f.snapshot()
  for(let i=0;i<180;i++) s=f.step(dt,{targetBankRad:0,normalLoadG:6,throttle:1,rollRateRadPerSec:0.4})
  const m=new MissileSystem('aam-ir-all-f-aim-9l-sidewinder')
  const launched=m.launchFromAircraft({launcherState:s,simTime:s.simTime})
  const difference=vec(launched.velocity).sub(vec(s.velocity))
  assert(difference.clone().cross(vec(s.velocity).normalize()).length()<1e-8,'ejection aligned to actual nose')
  const f2=new EngagementFlightPropagator({id:'fighter-a',active:true,role:'dogfight-a',isDogfight:true,
    initialPosition:{x:0,y:4000,z:0},headingRad:0,pitchRad:0.5,speed:230,maneuverPreset:'gentle',maneuverLabel:'test'})
  f2.step(dt);const before=f2.step(dt);f2.samplePreviewFromCurrent(2,10)
  const reference=new EngagementFlightPropagator({id:'fighter-a',active:true,role:'dogfight-a',isDogfight:true,
    initialPosition:{x:0,y:4000,z:0},headingRad:0,pitchRad:0.5,speed:230,maneuverPreset:'gentle',maneuverLabel:'test'})
  reference.step(dt); reference.step(dt)
  assert.deepEqual(f2.step(dt),reference.step(dt))
  assert(before.pitchRad>0.4,'spawn pitch preserved')
}
console.log('PASS Phase 4B.4.2.1 dynamics, energy, continuity, independence, lifecycle and launch compatibility')
