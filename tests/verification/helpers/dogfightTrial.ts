import type { ImplementedDogfightScenario } from '../../../src/renderer/src/aircraft/DogfightScenarios'
import assert from 'node:assert/strict'
import {AircraftSystem} from '../../../src/renderer/src/aircraft/AircraftSystem'
import {ScenarioController} from '../../../src/renderer/src/scenario/ScenarioController'
import {SimulationClock} from '../../../src/renderer/src/core/SimulationClock'
import type {AircraftStateSnapshot as S} from '../../../src/renderer/src/aircraft/types'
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
export function runTrial(aspect:'front'|'rear'|'side',a:number,b:number,dogfightScenario:ImplementedDogfightScenario='general', altitude=2000) {
 const clock=new SimulationClock({tickRateHz:120,maxSubSteps:32,maxFrameTime:.25})
 const ac=new AircraftSystem();clock.addSystem(ac)
 const sc=new ScenarioController(clock,ac,{mode:'dogfight',aspect,dogfightScenario,launcherSpeed:a,targetSpeed:b,targetAltitude:altitude,distanceMeters:800})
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
   ...(dogfightScenario==='vertical-rate'?{relativeVerticalVelocity:sb.velocity.y-sa.velocity.y,energyA:sa.specificEnergyJPerKg,energyB:sb.specificEnergyJPerKg,verticalVelocityA:sa.velocity.y,verticalVelocityB:sb.velocity.y}:{}),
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
