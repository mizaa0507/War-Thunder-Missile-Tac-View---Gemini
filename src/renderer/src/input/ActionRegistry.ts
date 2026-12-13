import { isTypingTarget } from './dom'

export type ActionId =
  | 'togglePause'
  | 'step'
  | 'resetSim'
  | 'slower'
  | 'faster'
  | 'launchMissile'
  | 'toggleCamera'
  | 'cameraFollow'
  | 'cameraChase'
  | 'cameraSeeker'
  | 'cameraMissile'
  | 'focusMissile'
  | 'toggleSeekerVisuals'
  | 'homeCamera'
  | 'cycleAircraft'
  | 'selectFighterA'
  | 'selectFighterB'
  | 'toggleHelp'

export interface ActionDef {
  id: ActionId
  label: string
  /** KeyboardEvent.code values. */
  keys: readonly string[]
  /** Human-readable key hint. */
  keyHint: string
  /** Allow auto-repeat while the key is held. */
  repeat?: boolean
  run: () => void
}

/**
 * Single registry of user commands, shared by keyboard shortcuts and HUD buttons
 * so both always trigger identical behaviour.
 */
export class ActionRegistry {
  private readonly defs = new Map<ActionId, ActionDef>()
  private readonly byKey = new Map<string, ActionDef>()

  constructor(private readonly target: Window = window) {
    target.addEventListener('keydown', this.onKeyDown)
  }

  register(def: ActionDef): void {
    this.defs.set(def.id, def)
    for (const k of def.keys) this.byKey.set(k, def)
  }

  run(id: ActionId): void {
    this.defs.get(id)?.run()
  }

  get(id: ActionId): ActionDef | undefined {
    return this.defs.get(id)
  }

  all(): ActionDef[] {
    return [...this.defs.values()]
  }

  dispose(): void {
    this.target.removeEventListener('keydown', this.onKeyDown)
  }

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (e.ctrlKey || e.metaKey || e.altKey || isTypingTarget(e.target)) return
    const def = this.byKey.get(e.code)
    if (!def) return
    e.preventDefault()
    if (e.repeat && !def.repeat) return
    def.run()
  }
}
