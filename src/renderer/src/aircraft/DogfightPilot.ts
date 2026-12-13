import { VerticalDogfightDirector } from './VerticalDogfightDirector'
import { getDogfightScenario, type ImplementedDogfightScenario } from './DogfightScenarios'
import type { AircraftStateSnapshot as State, Vec3 } from './types'
import { availableDogfightG, DOGFIGHT_GRAVITY as G } from './DogfightDynamics'

export type DogfightTactic = 'merge' | 'rate' | 'radius' | 'lead' | 'pure' | 'lag' | 'defend' | 'rejoin' | 'recover' | 'reposition'
export interface DogfightIntent {
  normalLoadG?: number
  rollRateRadPerSec?: number
  targetBankRad: number
  targetClimbRate: number
  throttle: number
  label: string
}
export interface DogfightGeometry {
  range: number
  closure: number
  bearing: number
  nose: number
  targetNose: number
  aspect: number
  headingDifference: number
  losRate: number
  ownRadius: number
  targetRadius: number
  ownRate: number
  targetRate: number
  availableG: number
  specificEnergyDifference: number
  closestApproachTime: number
  closestApproachRange: number
}
const PI2 = 2 * Math.PI
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v))
const signed = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a))
const dot = (a: Vec3, b: Vec3): number => a.x*b.x + a.y*b.y + a.z*b.z
const magnitude = (v: Vec3): number => Math.hypot(v.x,v.y,v.z)
const angle = (a: Vec3,b: Vec3): number => Math.acos(clamp(dot(a,b)/Math.max(1e-9,magnitude(a)*magnitude(b)),-1,1))

export function dogfightGeometry(self: State, target: State): DogfightGeometry {
  const r = {x:target.position.x-self.position.x,y:target.position.y-self.position.y,z:target.position.z-self.position.z}
  const v = {x:target.velocity.x-self.velocity.x,y:target.velocity.y-self.velocity.y,z:target.velocity.z-self.velocity.z}
  const range = magnitude(r), backwards = {x:-r.x,y:-r.y,z:-r.z}
  const availableG = Math.min(8,availableDogfightG(self.airspeed))
  const targetG = Math.min(8,availableDogfightG(target.airspeed))
  const acceleration = G*Math.sqrt(Math.max(0.01,availableG**2-1))
  const targetAcceleration = G*Math.sqrt(Math.max(0.01,targetG**2-1))
  const closestApproachTime = Math.max(0,-dot(r,v)/Math.max(1,dot(v,v)))
  return { range,closure:-dot(r,v)/Math.max(1,range),
    bearing:signed(Math.atan2(r.x,-r.z)-self.headingRad),nose:angle(self.velocity,r),
    targetNose:angle(target.velocity,backwards),aspect:angle(target.velocity,r),
    headingDifference:Math.abs(signed(self.headingRad-target.headingRad)),
    losRate:(-r.z*v.x+r.x*v.z)/Math.max(1,r.x*r.x+r.z*r.z),
    ownRadius:self.airspeed**2/acceleration,targetRadius:target.airspeed**2/targetAcceleration,
    ownRate:acceleration/Math.max(1,self.airspeed),targetRate:targetAcceleration/Math.max(1,target.airspeed),
    availableG,specificEnergyDifference:(self.airspeed**2-target.airspeed**2)/2+G*(self.position.y-target.position.y),
    closestApproachTime,closestApproachRange:Math.hypot(r.x+v.x*closestApproachTime,r.y+v.y*closestApproachTime,r.z+v.z*closestApproachTime)
  }
}

const labels: Record<DogfightTactic,string> = {
  merge:'Merge',rate:'Two-Circle Rate Fight',radius:'One-Circle Radius Fight',
  lead:'Lead Pursuit',pure:'Pure Pursuit',lag:'Lag Pursuit · Overshoot Avoidance',
  defend:'Defensive Radius Fight',rejoin:'Rejoin · Intercept',
  recover:'Energy Recovery',reposition:'Reposition · Ineffective Orbit'
}

/** Geometry-driven generic pilot. No aspect preset, aircraft type, weapon or RNG input.
 * Hysteresis uses geometry/energy thresholds, never timed reversals or maneuver sequences.
 */
export class DogfightPilot {
  private vertical = new VerticalDogfightDirector()
  private tactic: DogfightTactic = 'merge'
  private turnSign: number = 1
  private previousHeading: number | null = null
  private rotation = 0
  private orbitStart: {range:number;nose:number;aspect:number} | null = null
  private ineffectiveOrbit = false

  private energySample: { time: number; energy: number } | null = null
  private filteredSpecificPower = 0
  private rateLoadBudget = 8

  constructor(private readonly scenario: ImplementedDogfightScenario = 'general') {}

  clone(): DogfightPilot {
    const copy = new DogfightPilot(this.scenario)
    copy.vertical = this.vertical.clone()
    copy.tactic=this.tactic;copy.turnSign=this.turnSign;copy.previousHeading=this.previousHeading
    copy.rotation=this.rotation;copy.orbitStart=this.orbitStart?{...this.orbitStart}:null
    copy.ineffectiveOrbit=this.ineffectiveOrbit
    copy.energySample=this.energySample ? { ...this.energySample } : null
    copy.filteredSpecificPower=this.filteredSpecificPower
    copy.rateLoadBudget=this.rateLoadBudget
    return copy
  }

  command(self: State, target?: State | null): DogfightIntent {
    if(!target) return {targetBankRad:0,targetClimbRate:0,throttle:0.55,label:'Dogfight · Solo Level Flight'}
    const priorities = getDogfightScenario(this.scenario).priorities
    if (priorities.sustainableRateControl) this.observeRateEnergy(self)
    const g=dogfightGeometry(self,target)
    if(this.previousHeading===null) this.turnSign=Math.abs(g.bearing)>0.02?Math.sign(g.bearing):Math.sign(g.losRate)||1
    this.assessOrbit(self,g)
    // Energy hysteresis is a speed band around the inherited generic corner approximation.
    // Threat and overshoot gates use actual nose/closure/CPA rather than spawn aspect.
    const threat=g.targetNose<0.65 && g.nose>1.8 && g.range<Math.max(1100,1.8*g.targetRadius)
    const holdingOffense=this.tactic==='lead'||this.tactic==='pure'
    const offense=g.aspect<(holdingOffense?1.4:1.25) && g.nose<(holdingOffense?1.3:1.2)
    const escaping=g.closure < -25 && g.range>Math.max(1100,g.ownRadius+g.targetRadius)
    const distant=g.range>Math.max(1700,2*(g.ownRadius+g.targetRadius))
    const holdingRejoin=this.tactic==='rejoin' && g.range>Math.max(1100,1.25*(g.ownRadius+g.targetRadius))
    const overshoot=g.aspect<1.4 && g.headingDifference<1.4 && g.closure>35 && g.nose<1.1 && g.closestApproachTime<Math.max(1.2,self.airspeed/(G*Math.max(2,g.availableG)))
      && g.closestApproachRange<Math.max(200,g.targetRadius*.65)
    const energyDisadvantage=g.specificEnergyDifference < -.18*185**2
    const lowEnergy=(self.airspeed<priorities.recoveryEntrySpeed || (self.airspeed<185 && energyDisadvantage && g.nose>1.2))
      && (!threat || g.targetNose>0.35)
    const recovering=this.tactic==='recover' && self.airspeed<priorities.recoveryExitSpeed && !threat
    const repositioning=this.tactic==='reposition' && ((self.loadFactorG ?? 1)>3.2
      || ((!distant&&!escaping) && (g.nose>0.65 || g.closure<0)))
      && !threat && !(g.nose<.3 && g.aspect<.7)

    let next: DogfightTactic
    if(lowEnergy||recovering) next='recover'
    else if(threat) next='defend'
    else if(overshoot || (this.tactic==='lag' && g.closure>15 && g.nose<1.25 && g.range<900)) next='lag'
    else if((this.ineffectiveOrbit&&!offense)||repositioning) next='reposition'
    else if(distant||escaping||holdingRejoin) next='rejoin'
    else if(offense) {
      // Nose-aligned near target: pure pursuit avoids unnecessarily cutting across its turn.
      if(g.range<450 && g.nose<0.45) next='pure'
      else next='lead'
    }
    else if(g.nose<0.5 && g.headingDifference<1.1) next='pure'
    else if(g.ownRadius<g.targetRadius*priorities.radiusAdvantageThreshold && g.headingDifference>1.2) next='radius'
    else next='rate'
    this.tactic=next
    if(next==='recover'||next==='reposition') this.ineffectiveOrbit=false

    let feedForward=0
    const maxG=Math.max(1.05,g.availableG)
    let bankLimit=Math.acos(1/maxG),throttle=1
    // Only rate fighting uses the sustainable budget. Threat/pursuit/CPA responses
    // retain full transient authority rather than being locked to a rate circle.
    if (next === 'rate' && priorities.sustainableRateControl) {
      bankLimit = Math.min(bankLimit, Math.acos(1 / Math.max(1.05, this.rateLoadBudget)))
    }
    // Predicted intercept point from real target velocity. No trajectory forcing.
    const leadTime=clamp(g.range/Math.max(120,self.airspeed+target.airspeed),0,4)
    let lead=0
    if(next==='lead'||next==='rejoin') lead=leadTime
    if(next==='rate') lead=leadTime*(g.ownRate >= g.targetRate ? 0.35 : 0.15)
    if(next==='lag') {lead=-clamp(g.targetRadius/Math.max(80,target.airspeed),.4,2);throttle=clamp(.65-(self.airspeed-target.airspeed)/180,.1,1)}
    if(next==='recover'||next==='reposition') {
      // Unload and fly a lag intercept rather than burning energy in another max-G orbit.
      lead=-clamp(g.targetRadius/Math.max(80,target.airspeed),.5,2)
      bankLimit=Math.acos(1/(next==='recover'?2:3))
      if(next==='reposition') throttle=clamp(.7+(225-self.airspeed)/100,.15,1)
    }
    const aimX=target.position.x+target.velocity.x*lead-self.position.x
    const aimZ=target.position.z+target.velocity.z*lead-self.position.z
    const desiredHeading=Math.atan2(aimX,-aimZ)
    let error=signed(desiredHeading-self.headingRad)
    // In the aft ambiguity region preserve the achieved turn direction until LOS resolves it.
    // This is geometry hysteresis, not a permanent spawn-time direction.
    if(Math.abs(error)>2.65) error=this.turnSign*Math.abs(error)
    else if(Math.abs(error)>.12) this.turnSign=Math.sign(error)
    if(next==='pure') feedForward=g.losRate
    const gain=next==='lag' ? 0.65 : next==='rejoin' ? 0.8 : 1.15
    const desiredYaw=clamp(error*gain+feedForward,-g.ownRate,g.ownRate)
    const bank=clamp(Math.atan2(self.groundSpeed*desiredYaw,G),-bankLimit,bankLimit)
    // Legacy altitude trim stays identical for General/Horizontal; the vertical director below uses coupled load/roll.
    const verticalError=target.position.y-self.position.y
    const targetClimbRate=clamp(verticalError*priorities.verticalTrackingGain,-priorities.maxClimbIntent,priorities.maxClimbIntent)
    const intent = {targetBankRad:bank,targetClimbRate,throttle,label:`Dogfight · ${labels[next]}`}
    return this.scenario === 'vertical-rate' ? this.vertical.command(self, target, g, next, intent) : intent
  }

  /** Estimate energy retention from actual flight, without copying thrust or drag equations.
   * Called on fixed-step snapshots; previews clone this memory and restart clears it.
   */
  private observeRateEnergy(self: State): void {
    const energy = self.airspeed ** 2 / 2 + G * self.position.y
    const previous = this.energySample
    if (previous && self.simTime > previous.time) {
      const dt = self.simTime - previous.time
      const measuredPower = (energy - previous.energy) / dt
      this.filteredSpecificPower += (measuredPower - this.filteredSpecificPower) * (1 - Math.exp(-dt))
      if (this.tactic === 'rate') {
        // Near the inherited corner speed, preserve energy. At high speed allow
        // modest energy expenditure for angular positioning; no speed override.
        const desiredPower = clamp((195 - self.airspeed) * 5, -100, 100)
        const loadRate = clamp((this.filteredSpecificPower - desiredPower) * 0.0008, -1.2, 0.6)
        this.rateLoadBudget = clamp(this.rateLoadBudget + loadRate * dt, 2.5, 8)
      }
    }
    this.energySample = { time: self.simTime, energy }
  }

  private assessOrbit(self: State,g: DogfightGeometry): void {
    if(!this.orbitStart) this.orbitStart={range:g.range,nose:g.nose,aspect:g.aspect}
    if(this.previousHeading!==null) this.rotation+=signed(self.headingRad-this.previousHeading)
    this.previousHeading=self.headingRad
    if(Math.abs(this.rotation)<PI2) return
    const start=this.orbitStart
    // A full revolution that returns to effectively the same unhelpful geometry.
    // A favorable perch is allowed to remain unresolved; it is not forced to reverse.
    this.ineffectiveOrbit=Math.abs(g.range-start.range)<Math.max(150,.15*start.range)
      && Math.abs(g.nose-start.nose)<.3 && Math.abs(g.aspect-start.aspect)<.3
      && (g.nose>.8 || g.aspect>1.3)
    this.rotation=0;this.orbitStart={range:g.range,nose:g.nose,aspect:g.aspect}
  }
}

