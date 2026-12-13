import assert from 'node:assert/strict'
import { writeFileSync, readFileSync } from 'node:fs'
import { runTrial } from './helpers/dogfightTrial'
import { verticalTrial } from './helpers/verticalTrial'
import { DogfightPilot } from '../../src/renderer/src/aircraft/DogfightPilot'
import { DogfightDynamics } from '../../src/renderer/src/aircraft/DogfightDynamics'
import { AircraftSystem, EngagementFlightPropagator, type EngagementSpawnSpec } from '../../src/renderer/src/aircraft/AircraftSystem'
import { SimulationClock } from '../../src/renderer/src/core/SimulationClock'
import { ScenarioController } from '../../src/renderer/src/scenario/ScenarioController'
import { DOGFIGHT_SCENARIOS } from '../../src/renderer/src/aircraft/DogfightScenarios'
import { Hud } from '../../src/renderer/src/ui/Hud'

const dt=1/120
const clockFor=()=>new SimulationClock({tickRateHz:120,maxSubSteps:32,maxFrameTime:.25})
const states=(ac:AircraftSystem)=>ac.allIds().map(id=>ac.getState(id))
for(const aspect of ['rear','side','front'] as const) {
 const clock=clockFor(),ac=new AircraftSystem();clock.addSystem(ac)
 const sc=new ScenarioController(clock,ac,{mode:'dogfight',aspect,dogfightScenario:'vertical-rate',launcherSpeed:280,targetSpeed:190})
 const initial=states(ac)
 const otherClock=clockFor(),other=new AircraftSystem();otherClock.addSystem(other)
 new ScenarioController(otherClock,other,{mode:'dogfight',aspect,dogfightScenario:'horizontal-rate',launcherSpeed:280,targetSpeed:190})
 assert.deepEqual(initial,states(other),'vertical selection leaves aspect geometry intact')
 for(let i=0;i<3600;i++)clock.advance(dt)
 const flown=states(ac)
 sc.resetScenario();assert.equal(sc.config.dogfightScenario,'vertical-rate');assert.deepEqual(states(ac),initial)
 for(let i=0;i<3600;i++)clock.advance(dt)
 assert.deepEqual(states(ac),flown,'restart clears all vertical and common pilot memory')
 clock.reset();assert.deepEqual(states(ac),initial)
 const paused=states(ac);clock.pause();clock.advance(.1);assert.deepEqual(states(ac),paused)
 clock.step();clock.advance(0);assert.equal(clock.tick,1)
 clock.resume();clock.setTimeScale(2);clock.advance(dt);assert.equal(clock.tick,3)
 for(const a of ['front','rear','side'] as const){sc.setAspect(a);assert.equal(sc.config.dogfightScenario,'vertical-rate')}
 sc.setLauncherSpeed(185);sc.setTargetSpeed(220)
 assert(Math.abs(ac.getState('fighter-a').airspeed-185)<1e-9);assert(Math.abs(ac.getState('fighter-b').airspeed-220)<1e-9)
 for(const mode of ['aam','sam','free','dogfight'] as const){sc.setMode(mode);assert.equal(sc.config.dogfightScenario,'vertical-rate')}
 assert.equal(sc.config.aspect,'side')
 for(const unavailable of ['rolling-scissors','vertical-spiral'])assert.equal(sc.setDogfightScenario(unavailable),false)
}
for(const mode of ['aam','sam','free'] as const){
 const versions=(['general','horizontal-rate','vertical-rate'] as const).map(dogfightScenario=>{
  const c=clockFor(),a=new AircraftSystem();c.addSystem(a);new ScenarioController(c,a,{mode,dogfightScenario})
  for(let i=0;i<1200;i++)c.advance(dt)
  return states(a)
 })
 assert.deepEqual(versions[0],versions[2]);assert.deepEqual(versions[1],versions[2])
}
{
 const spawn:EngagementSpawnSpec={id:'fighter-a',active:true,role:'dogfight-a',isDogfight:true,dogfightScenario:'vertical-rate',initialPosition:{x:0,y:2000,z:0},headingRad:0,speed:280,maneuverPreset:'gentle',maneuverLabel:'test'}
 const a=new EngagementFlightPropagator(spawn),b=new EngagementFlightPropagator(spawn)
 const target=new DogfightDynamics('fighter-b',{x:500,y:2500,z:-500},220,Math.PI).snapshot()
 for(let i=0;i<1200;i++){a.step(dt,target);b.step(dt,target)}
 a.samplePreviewFromCurrent(4,20);assert.deepEqual(a.step(dt,target),b.step(dt,target),'preview deep-clones vertical memory')
 const own=new DogfightDynamics('fighter-a',{x:0,y:2000,z:0},280).snapshot()
 const high={...target,position:{...target.position,y:2600}},low={...target,position:{...target.position,y:1400}}
 const up=new DogfightPilot('vertical-rate').command(own,high),down=new DogfightPilot('vertical-rate').command(own,low)
 assert.notDeepEqual(up,down,'relative altitude changes coupled controls')
 assert(up.label.includes('Zoom Climb') && !down.label.includes('Zoom Climb'),'target significantly above triggers zoom climb while target below stays in 3D engagement')
 const slow=new DogfightDynamics('fighter-a',own.position,160).snapshot()
 assert(!new DogfightPilot('vertical-rate').command(slow,high).label.includes('Zoom Climb'),'below corner speed refuses zoom')
 const verySlow=new DogfightDynamics('fighter-a',own.position,105).snapshot()
 assert(new DogfightPilot('vertical-rate').command(verySlow,high).label.includes('Energy Dive'),'low energy near lift margin enters recovery dive')
 const level={...high,position:{...high.position,y:2050}}
 const own210=new DogfightDynamics('fighter-a',own.position,210).snapshot()
 const falling={...level,velocity:{...level.velocity,y:-100},pitchRad:-.4}
 assert.notDeepEqual(new DogfightPilot('vertical-rate').command(own210,level),new DogfightPilot('vertical-rate').command(own210,falling),'vertical velocity and flight path affect control')
 const pilot=new DogfightPilot('vertical-rate');pilot.command(own,high)
 assert.deepEqual(pilot.command({...own,simTime:1},falling),pilot.clone().command({...own,simTime:1},falling))
 const saved=globalThis.window;(globalThis as any).window={}
 const html=(Hud.prototype as any).template.call({deps:{clock:{tickRateHz:120},actions:{all:()=>[]}}}) as string
 ;(globalThis as any).window=saved
 for(const entry of DOGFIGHT_SCENARIOS){const option=html.match(new RegExp(`<option value="${entry.id}"([^>]*)>([^<]*)</option>`))!;assert.equal(option[1].includes('disabled'),!entry.implemented)}
}
// Compare measured trajectories and all summary fields with the preceding phase.
const previous=JSON.parse(readFileSync('verification-results/phase4b422b/measurements.json','utf8'))
const previousGeneral=JSON.parse(readFileSync('verification-results/phase4b422a/after.json','utf8'))
for(const old of previous){
 const h=runTrial(old.aspect,old.a,old.b,'horizontal-rate'),g=runTrial(old.aspect,old.a,old.b,'general')
 assert.deepEqual(h,old.horizontal,'Horizontal trajectories remain bit-identical')
 assert.deepEqual(g.summary,old.general.summary,'General measured summary unchanged')
 assert.deepEqual(g.stateTimes,old.general.stateTimes,'General occupancy unchanged')
 assert.deepEqual(g,previousGeneral.find((r:any)=>r.aspect===old.aspect&&r.speedA===old.a&&r.speedB===old.b),'General full measured trajectories remain bit-identical')
}
const beforeVertical=JSON.parse(readFileSync('verification-results/phase4b422c2/before.json','utf8'))
const results:any[]=[]
for(const aspect of ['rear','side','front'] as const) {
 for(const [a,b,altitude] of [[185,185,2000],[220,220,2000],[280,280,2000],[195,200,2000],[280,190,2000],[190,280,2000],[220,220,600]]) {
  const trial=verticalTrial(aspect,a,b,altitude)
  assert.deepEqual(trial,verticalTrial(aspect,a,b,altitude),'exact 120s vertical repeat')
  const rows=trial.rows
  const metrics=(trial.metrics as any[]).map((m,idx)=>{
   const id=idx?'b':'a',samples=rows.map((r:any)=>r[id])
   const phases=samples.map((s:any)=>s.state.split(' · ').at(-1))
   const crossings=samples.filter((s:any,i:number)=>i>0 && ((Math.abs(s.pitch)<15 && Math.abs(samples[i-1].pitch)>=15) || s.pitch*samples[i-1].pitch<=0)).length
   return {...m,horizontalReturns:crossings,phases:[...new Set(phases)]}
  })
  assert(metrics.every((m:any)=>m.minAltitude>0),'pull-out reserve avoids terrain in matrix')
  assert(metrics.every((m:any)=>m.maxPitch>80 && m.minPitch<-45 && m.timeAbove60>20),'both aircraft commit to steep vertical climbs and descents')
  assert(metrics.some((m:any)=>m.minSpeed<110 && m.timeBelow120>3) && metrics.every((m:any)=>m.minSpeed<140),'aircraft exchange kinetic energy into low-speed apex conditions')
  assert(metrics.every((m:any)=>m.verticalPlaneLoadFraction>0.85),'maneuver plane is genuinely vertical rather than flat horizontal turning')
  assert(metrics.every((m:any)=>m.steepClimbs>=2 && m.recoveredClimbs>=1),'both aircraft pitch over from steep climbs and recover energy in dives')
  assert(metrics.every((m:any)=>m.horizontalReturns>=2 && m.phases.length>=3),'non-scripted multi-phase vertical fighting with repeated horizon crossings')
  const prior=beforeVertical.find((r:any)=>r.aspect===aspect&&r.speedA===a&&r.speedB===b&&r.altitude===altitude)
  assert(prior,'matching baseline entry exists')
  for(let i=0;i<2;i++){
   assert(metrics[i].maxPitch>prior.metrics[i].maxPitch+30,'steep climb pitch exceeds previous flat climbing circles')
   assert(metrics[i].minSpeed<prior.metrics[i].minSpeed-70,'apex speed bleeds significantly lower than previous corner-speed floor')
   assert(metrics[i].verticalPlaneLoadFraction>prior.metrics[i].verticalPlaneLoadFraction+0.25,'vertical maneuver plane fraction significantly increased')
  }
  results.push({...trial,initialAltitude:altitude,metrics})
  console.log('VERTICAL',aspect,a,b,altitude,JSON.stringify(metrics.map((m:any)=>({p:[Math.round(m.minPitch),Math.round(m.maxPitch)],v:[Math.round(m.minSpeed),Math.round(m.maxSpeed)],alt:[Math.round(m.minAltitude),Math.round(m.maxAltitude)],t60:+m.timeAbove60.toFixed(1),vf:+m.verticalPlaneLoadFraction.toFixed(2),climbs:`${m.recoveredClimbs}/${m.steepClimbs}`,phases:m.phases}))))
 }
}
assert(results.every(r=>r.metrics.every((m:any)=>m.maxAltitude-m.minAltitude>1500)),'all cases maneuver through large vertical altitude excursions')
assert(results.some(r=>r.rows.some((row:any)=>row.a.state!==row.b.state)),'independent tactical decisions')
// Explicit initial altitude/kinetic asymmetry, using the exact same pilot/control boundary.
function energyTrial(ha:number,hb:number,va:number,vb:number){
 const physical=[new DogfightDynamics('fighter-a',{x:0,y:ha,z:0},va),new DogfightDynamics('fighter-b',{x:600,y:hb,z:-800},vb,Math.PI*.6)]
 const pilots=[new DogfightPilot('vertical-rate'),new DogfightPilot('vertical-rate')]
 const rows:any[]=[];let maxEnergyResidual=0,maxSegment=0,segment=[0,0],last=['','']
 for(let tick=0;tick<14400;tick++){
  const before=physical.map(p=>p.snapshot()),commands=before.map((s,i)=>pilots[i].command(s,before[1-i]))
  for(let i=0;i<2;i++){
   const cmd=commands[i];assert(cmd.normalLoadG!==undefined && cmd.rollRateRadPerSec!==undefined)
   const after=physical[i].step(dt,{targetBankRad:cmd.targetBankRad,normalLoadG:cmd.normalLoadG!,rollRateRadPerSec:cmd.rollRateRadPerSec,throttle:cmd.throttle})
   const speed=(before[i].airspeed+after.airspeed)/2,n=after.loadFactorG!
   const expected= speed*(8*cmd.throttle-2*(speed/200)**2-.12*n*n*(200/Math.max(speed,40))**2)*dt
   const residual=Math.abs(after.specificEnergyJPerKg!-before[i].specificEnergyJPerKg!-expected)
   maxEnergyResidual=Math.max(maxEnergyResidual,residual)
   const phase=cmd.label.split(' · ').at(-1)!
   segment[i]=phase===last[i]?segment[i]+dt:0;last[i]=phase;maxSegment=Math.max(maxSegment,segment[i])
   assert(Number.isFinite(after.airspeed)&&after.position.y>0)
  }
  if(tick%120===0)rows.push({time:(tick+1)*dt,a:physical[0].snapshot(commands[0].label),b:physical[1].snapshot(commands[1].label)})
 }
 assert(maxEnergyResidual<1,'energy change accounted for by unchanged propulsion/drag within midpoint integration tolerance')
 return {ha,hb,va,vb,rows,maxEnergyResidual,maxSegment}
}
const energyCases=[[1500,2500,280,220],[2500,1500,220,280],[2000,2200,170,260]].map(([ha,hb,va,vb])=>{
 const trial=energyTrial(ha,hb,va,vb);assert.deepEqual(trial,energyTrial(ha,hb,va,vb));return trial
})
assert(energyCases.some(r=>r.rows.some((s,i)=>i>0 && s.a.position.y>r.rows[i-1].a.position.y+10 && s.a.airspeed<r.rows[i-1].a.airspeed)),'measured climb exchanges speed for height')
assert(energyCases.some(r=>r.rows.some((s,i)=>i>0 && s.a.position.y<r.rows[i-1].a.position.y-10 && s.a.airspeed>r.rows[i-1].a.airspeed)),'measured descent recovers speed')
if(process.argv[2])writeFileSync(process.argv[2],JSON.stringify({results,energyCases},null,2))
console.log('PASS Vertical selection, restart, previews, geometry responses, 120s repeatability, energy accounting and preserved General/Horizontal trajectories')




