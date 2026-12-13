import {DogfightPilot} from '../../src/renderer/src/aircraft/DogfightPilot'
import {DogfightDynamics} from '../../src/renderer/src/aircraft/DogfightDynamics'
import {writeFileSync} from 'node:fs'


import assert from 'node:assert/strict'
import {AircraftSystem} from '../../src/renderer/src/aircraft/AircraftSystem'
import {ScenarioController} from '../../src/renderer/src/scenario/ScenarioController'
import {SimulationClock} from '../../src/renderer/src/core/SimulationClock'
import type {AircraftStateSnapshot as S} from '../../src/renderer/src/aircraft/types'
const dt=1/120, deg=180/Math.PI
const dot=(a:any,b:any)=>a.x*b.x+a.y*b.y+a.z*b.z
const norm=(a:any)=>Math.hypot(a.x,a.y,a.z)
const sub=(a:any,b:any)=>({x:a.x-b.x,y:a.y-b.y,z:a.z-b.z})
const angle=(a:any,b:any)=>Math.acos(Math.max(-1,Math.min(1,dot(a,b)/Math.max(1e-9,norm(a)*norm(b)))))*deg
const signed=(x:number)=>Math.atan2(Math.sin(x),Math.cos(x))
const mean=(a:number[])=>a.reduce((x,y)=>x+y,0)/a.length
export function geometry(a:S,b:S) {
  const los=sub(b.position,a.position),rel=sub(b.velocity,a.velocity)
  return {separation:norm(los),closure:-dot(los,rel)/Math.max(1,norm(los)),
    headingDifference:Math.abs(signed(a.headingRad-b.headingRad))*deg,
    noseA:angle(a.velocity,los),noseB:angle(b.velocity,{x:-los.x,y:-los.y,z:-los.z}),
    aspectA:angle(b.velocity,los),aspectB:angle(a.velocity,{x:-los.x,y:-los.y,z:-los.z})}
}
function run(aspect:'front'|'rear'|'side',a:number,b:number) {
 const clock=new SimulationClock({tickRateHz:120,maxSubSteps:32,maxFrameTime:.25})
 const ac=new AircraftSystem();clock.addSystem(ac)
 const sc=new ScenarioController(clock,ac,{mode:'dogfight',aspect,launcherSpeed:a,targetSpeed:b,targetAltitude:2000,distanceMeters:800})
 const rows:any[]=[],transitions:any[]=[],stateTimes:Record<string,number>[]=[{},{}]
 let lastLabels=['',''],maxG=0,maxRoll=0,maxStep=0,minSep=Infinity,maxSep=0,headings=[0,0],lastHeadings=[ac.getState('fighter-a').headingRad,ac.getState('fighter-b').headingRad]
 for(let tick=0;tick<=14400;tick++) {
  const sa=ac.getState('fighter-a'),sb=ac.getState('fighter-b'),g=geometry(sa,sb)
  minSep=Math.min(minSep,g.separation);maxSep=Math.max(maxSep,g.separation)
  const states=[sa,sb]
  for(let i=0;i<2;i++) {
   const s=states[i];if(tick<14400) stateTimes[i][s.maneuverLabel]=(stateTimes[i][s.maneuverLabel]??0)+dt
   if(lastLabels[i]!==s.maneuverLabel) {transitions.push({time:tick*dt,id:s.id,from:lastLabels[i],to:s.maneuverLabel,...g,speed:s.airspeed,g:s.loadFactorG});lastLabels[i]=s.maneuverLabel}
   headings[i]+=signed(s.headingRad-lastHeadings[i]);lastHeadings[i]=s.headingRad
  }
  if(tick%120===0) rows.push({time:tick*dt,...g,turnsA:headings[0]/(2*Math.PI),turnsB:headings[1]/(2*Math.PI),
   a:{position:sa.position,speed:sa.airspeed,g:sa.loadFactorG,heading:sa.headingRad*deg,bank:sa.rollRad*deg,pitch:sa.pitchRad*deg,state:sa.maneuverLabel},
   b:{position:sb.position,speed:sb.airspeed,g:sb.loadFactorG,heading:sb.headingRad*deg,bank:sb.rollRad*deg,pitch:sb.pitchRad*deg,state:sb.maneuverLabel}})
  if(tick===14400)break
  clock.advance(dt);sc.update()
  for(let i=0;i<2;i++) {
   const n=ac.getState(i===0?'fighter-a':'fighter-b'),old=states[i]
   assert(Object.values(n.position).every(Number.isFinite),'finite position')
   assert(n.loadFactorG!<=Math.min(8,9*(n.airspeed/185)**2)+1e-8,'available G cap')
   const roll=Math.abs(n.bodyRollRateRadPerSec!)*deg;maxRoll=Math.max(maxRoll,roll);assert(roll<=120+1e-7,'roll limit')
   const step=norm(sub(n.position,old.position));maxStep=Math.max(maxStep,step)
   assert(step<=Math.max(n.airspeed,old.airspeed)*dt+1e-7,'no teleport')
   const q=n.orientation
   const nose={x:-2*(q.x*q.z+q.w*q.y),y:-2*(q.y*q.z-q.w*q.x),z:-(1-2*(q.x*q.x+q.y*q.y))}
   assert(dot(nose,n.velocity)/Math.max(1,n.airspeed)>1-1e-9,'orientation follows velocity')
   assert(Math.abs(n.bodyRollRateRadPerSec!-old.bodyRollRateRadPerSec!)*deg<=360*dt+1e-7,'roll acceleration limit')
   maxG=Math.max(maxG,n.loadFactorG!)
  }
 }
 // A repeat orbit is a measured return of relative geometry after a full own revolution,
 // not merely a state label. Count separate completed revolutions after t=30.
 const repeatCounts=[0,0],repeatEvents:any[]=[]
 for(let i=0;i<2;i++) {
  let anchor=30
  for(let j=31;j<rows.length;j++) {
   const key=i===0?'turnsA':'turnsB',nose=i===0?'noseA':'noseB',asp=i===0?'aspectA':'aspectB'
   if(Math.abs(rows[j][key]-rows[anchor][key])<1)continue
   const x=rows[anchor],y=rows[j]
   const repeated=Math.abs(y.separation-x.separation)/Math.max(200,x.separation)<.12 && Math.abs(y[nose]-x[nose])<15 && Math.abs(y[asp]-x[asp])<15
   if(repeated){repeatCounts[i]++;repeatEvents.push({id:i===0?'fighter-a':'fighter-b',start:x.time,end:y.time,separationStart:x.separation,separationEnd:y.separation,noseStart:x[nose],noseEnd:y[nose],aspectStart:x[asp],aspectEnd:y[asp]})}
   anchor=j
  }
 }
 const late=rows.filter(r=>r.time>=90)
 return {aspect,speedA:a,speedB:b,rows,transitions,stateTimes,summary:{minSep,maxSep,finalSep:rows.at(-1).separation,
  lateMeanSep:mean(late.map(r=>r.separation)),lateMinNoseA:Math.min(...late.map(r=>r.noseA)),lateMinNoseB:Math.min(...late.map(r=>r.noseB)),
  repeatCounts,repeatEvents,maxG,maxRoll,maxStep,final:rows.at(-1)}}
}
const results=[]
for(const aspect of ['rear','side','front'] as const) for(const [a,b] of [[185,185],[220,220],[280,280],[195,200],[280,190]]) {
 const trial=run(aspect,a,b),repeat=run(aspect,a,b);assert.deepEqual(trial,repeat,'exact deterministic 120s run')
 // Primary regression checks compare measured full-revolution geometry, not state counts.
 if(aspect==='rear'&&a===185&&b===185) assert(trial.summary.repeatCounts.every(n=>n<3),'leave the old five-revolution rear orbit lock')
 if(aspect==='side'&&a===220&&b===220) assert(trial.summary.repeatCounts.every(n=>n<=2),'reduce repeated side-orbit geometry versus baseline four')
 if(aspect==='front'&&a===220&&b===220) assert(trial.summary.repeatCounts.every(n=>n<=1),'leave the old front repeated-circle pattern')
 results.push(trial);console.log(aspect,a,b,JSON.stringify(trial.summary),'TRANSITIONS',trial.transitions.length)
}
let rejoinEpisodes=0, rejoinClosing=0, energyEpisodes=0, energyGain=0
for(const trial of results) for(const id of ['fighter-a','fighter-b']) {
 const key=id==='fighter-a'?'a':'b',ts=trial.transitions.filter(t=>t.id===id)
 for(let i=1;i<ts.length;i++) {
  const entry=ts[i],end=ts[i+1]?.time??120
  if(end-entry.time<1)continue
  const samples=trial.rows.filter(r=>r.time>=entry.time&&r.time<=end)
  if(samples.length<2)continue
  if(entry.to.includes('Rejoin')&&entry.closure<0) {
   rejoinEpisodes++
   if(samples.some(r=>r.closure>0))rejoinClosing++
  }
  if(entry.to.includes('Energy Recovery')) {
   energyEpisodes++
   if(samples.at(-1)![key].speed-samples[0][key].speed>10&&samples.some(r=>r[key].g<3))energyGain++
  }
 }
}
assert(rejoinEpisodes>20&&rejoinClosing/rejoinEpisodes>.5,'intercept decisions produce positive closure, not just label changes')
assert(energyEpisodes>10&&energyGain/energyEpisodes>.5,'recovery decisions unload and regain measured speed')
console.log('Measured response evidence',JSON.stringify({rejoinEpisodes,rejoinClosing,energyEpisodes,energyGain}))
if(process.argv[2]) writeFileSync(process.argv[2],JSON.stringify(results,null,2))
console.log('PASS all 15 x 120s engagements and exact repeats')

// Geometry counterfactuals use the same controller with physical snapshots.
// These are decisions at test inputs, not scripted trajectories in the application.
{
  const state=(id:'fighter-a'|'fighter-b',p:{x:number;y:number;z:number},speed:number,heading=0):S=>
    new DogfightDynamics(id,p,speed,heading).snapshot()
  const a=state('fighter-a',{x:0,y:2000,z:0},185)
  const b=state('fighter-b',{x:0,y:2000,z:-700},185)
  assert(new DogfightPilot().command(a,b).label.includes('Lead Pursuit'),'rear attacker recognizes offensive perch')
  assert(new DogfightPilot().command(b,a).label.includes('Defensive'),'rear defender recognizes threat')
  const fast=state('fighter-a',{x:0,y:2000,z:0},320)
  const near=state('fighter-b',{x:0,y:2000,z:-200},185)
  const overshoot=new DogfightPilot().command(fast,near)
  assert(overshoot.label.includes('Lag Pursuit')&&overshoot.throttle<1,'CPA risk causes lag/throttle response')
  const escaping=state('fighter-b',{x:0,y:2000,z:-2400},280)
  assert(new DogfightPilot().command(a,escaping).label.includes('Rejoin'),'escaping opponent causes interception')
  const low=state('fighter-a',{x:0,y:2000,z:0},150)
  const crossing=state('fighter-b',{x:700,y:2000,z:-600},220,Math.PI/2)
  assert(new DogfightPilot().command(low,crossing).label.includes('Energy Recovery'),'energy deficit unloads')
  const radiusTarget=state('fighter-b',{x:500,y:2000,z:1000},280,Math.PI/2)
  assert(new DogfightPilot().command(a,radiusTarget).label.includes('Radius Fight'),'radius advantage changes objective')
  const pure=state('fighter-b',{x:40,y:2000,z:-250},185)
  assert(new DogfightPilot().command(a,pure).label.includes('Pure Pursuit'),'near aligned target chooses pure pursuit')
  const headOn=state('fighter-b',{x:70,y:2000,z:-800},185,Math.PI)
  assert(!new DogfightPilot().command(a,headOn).label.includes('Overshoot'),'head-on merge is not a pursuit overshoot')
  const shifted=state('fighter-b',{x:650,y:2000,z:-400},185)
  assert.notDeepEqual(new DogfightPilot().command(a,b),new DogfightPilot().command(a,shifted),'same own state reacts to changed target geometry')
  const pilot=new DogfightPilot()
  // Feed a completed revolution with unchanged unhelpful relative geometry.
  let orbitIntent
  for(let h=0;h<2*Math.PI+.1;h+=.05) {
    const self={...state('fighter-a',{x:0,y:2000,z:0},220,h),loadFactorG:8}
    const bearing=h+100/deg
    const target=state('fighter-b',{x:1000*Math.sin(bearing),y:2000,z:-1000*Math.cos(bearing)},220,h+Math.PI)
    orbitIntent=pilot.command(self,target)
  }
  assert(orbitIntent!.label.includes('Ineffective Orbit'),'unchanged geometry after a revolution causes repositioning')
  const copy=pilot.clone()
  assert.deepEqual(copy.command(a,b),pilot.command(a,b),'preview clone preserves pilot memory independently')
  console.log('PASS geometry counterfactuals: offense/defense, CPA, rejoin, energy, radius, pure, head-on, orbit progress and clone')
}

