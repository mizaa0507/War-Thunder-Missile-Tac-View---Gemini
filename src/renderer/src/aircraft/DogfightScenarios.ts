/** Scenario identity is independent of entry aspect and aircraft movement presets. */
export type ImplementedDogfightScenario = 'general' | 'horizontal-rate' | 'vertical-rate'
export type DogfightScenarioId = ImplementedDogfightScenario | 'rolling-scissors' | 'vertical-spiral'

export interface DogfightPriorities {
  readonly radiusAdvantageThreshold: number
  readonly recoveryEntrySpeed: number
  readonly recoveryExitSpeed: number
  readonly verticalTrackingGain: number
  readonly maxClimbIntent: number
  /** Adapt rate-turn load to measured specific power; no engine/drag model in the pilot. */
  readonly sustainableRateControl: boolean
}

type ScenarioDefinition = {
  readonly id: ImplementedDogfightScenario
  readonly label: string
  readonly implemented: true
  readonly priorities: Readonly<DogfightPriorities>
} | {
  readonly id: Exclude<DogfightScenarioId, ImplementedDogfightScenario>
  readonly label: string
  readonly implemented: false
}

/** Future definitions deliberately have no executable policy. */
export const DOGFIGHT_SCENARIOS: readonly ScenarioDefinition[] = [
  { id: 'general', label: 'General DOGFIGHT', implemented: true, priorities: Object.freeze({
    radiusAdvantageThreshold: 0.82, recoveryEntrySpeed: 165, recoveryExitSpeed: 190,
    verticalTrackingGain: 0.06, maxClimbIntent: 10, sustainableRateControl: false
  }) },
  { id: 'horizontal-rate', label: 'Horizontal Rate Fight', implemented: true, priorities: Object.freeze({
    radiusAdvantageThreshold: 0.65, recoveryEntrySpeed: 178, recoveryExitSpeed: 205,
    verticalTrackingGain: 0.04, maxClimbIntent: 4, sustainableRateControl: true
  }) },
  { id: 'vertical-rate', label: 'Vertical Rate Fight', implemented: true, priorities: Object.freeze({
    radiusAdvantageThreshold: 0.65, recoveryEntrySpeed: 178, recoveryExitSpeed: 205,
    verticalTrackingGain: 0.04, maxClimbIntent: 4, sustainableRateControl: true
  }) },
  { id: 'rolling-scissors', label: 'Rolling Scissors', implemented: false },
  { id: 'vertical-spiral', label: 'Vertical Spiral', implemented: false }
]

export function isImplementedDogfightScenario(id: unknown): id is ImplementedDogfightScenario {
  return DOGFIGHT_SCENARIOS.some(s => s.id === id && s.implemented)
}

export function getDogfightScenario(id: ImplementedDogfightScenario): Extract<ScenarioDefinition, { implemented: true }> {
  const definition = DOGFIGHT_SCENARIOS.find(s => s.id === id && s.implemented)
  if (!definition || !definition.implemented) throw new Error(`Unimplemented DOGFIGHT scenario: ${id}`)
  return definition
}

