import { Emitter } from './Emitter'

/**
 * Anything that advances deterministically with simulation time
 * (future: missile physics, seeker logic, guidance, aircraft FDM...).
 */
export interface FixedStepSystem {
  /**
   * @param dt      fixed step length in seconds (always identical)
   * @param simTime simulation time in seconds at the *end* of this step
   * @param tick    1-based index of this step
   */
  fixedUpdate(dt: number, simTime: number, tick: number): void
  /** Optional: called when the clock is reset to t = 0. */
  reset?(): void
}

export interface SimulationClockOptions {
  tickRateHz: number
  maxSubSteps: number
  maxFrameTime: number
  timeScale?: number
}

export interface ClockEvents extends Record<string, unknown> {
  pause: void
  resume: void
  reset: void
  timeScale: number
}

/** Per-frame result of {@link SimulationClock.advance}. */
export interface AdvanceResult {
  /** Fixed steps executed this frame. */
  steps: number
  /** Fraction [0,1) of the next step already accumulated – use to interpolate render state. */
  alpha: number
}

/**
 * Fixed-timestep simulation clock ("Fix Your Timestep" accumulator pattern).
 *
 * - Systems always see the same `dt`, so integration is deterministic and frame-rate independent.
 * - Rendering interpolates between the previous and current step using {@link alpha}.
 * - Supports pause/resume, single-stepping while paused, time scaling and reset.
 * - Sim time is derived from an integer tick counter, so it never drifts.
 */
export class SimulationClock {
  readonly fixedDt: number
  readonly tickRateHz: number
  readonly events = new Emitter<ClockEvents>()

  private readonly maxSubSteps: number
  private readonly maxFrameTime: number
  private readonly systems: FixedStepSystem[] = []

  private accumulator = 0
  private _tick = 0
  private _paused = false
  private _timeScale: number
  private _alpha = 0
  private _droppedTime = 0
  private pendingSteps = 0

  constructor(opts: SimulationClockOptions) {
    if (opts.tickRateHz <= 0) throw new Error('tickRateHz must be > 0')
    this.tickRateHz = opts.tickRateHz
    this.fixedDt = 1 / opts.tickRateHz
    this.maxSubSteps = Math.max(1, Math.floor(opts.maxSubSteps))
    this.maxFrameTime = opts.maxFrameTime
    this._timeScale = opts.timeScale ?? 1
  }

  // ---------------------------------------------------------------- systems

  /** Register a system. Systems run in registration order. Returns an unregister function. */
  addSystem(system: FixedStepSystem): () => void {
    this.systems.push(system)
    return () => {
      const i = this.systems.indexOf(system)
      if (i >= 0) this.systems.splice(i, 1)
    }
  }

  // ---------------------------------------------------------------- state

  get simTime(): number {
    return this._tick * this.fixedDt
  }
  get tick(): number {
    return this._tick
  }
  get paused(): boolean {
    return this._paused
  }
  get timeScale(): number {
    return this._timeScale
  }
  /** Interpolation factor between the last two fixed steps. */
  get alpha(): number {
    return this._alpha
  }
  /** Total sim time discarded because the machine could not keep up. */
  get droppedTime(): number {
    return this._droppedTime
  }

  // ---------------------------------------------------------------- control

  pause(): void {
    if (this._paused) return
    this._paused = true
    this.events.emit('pause', undefined)
  }

  resume(): void {
    if (!this._paused) return
    this._paused = false
    this.pendingSteps = 0
    this.events.emit('resume', undefined)
  }

  togglePause(): void {
    if (this._paused) this.resume()
    else this.pause()
  }

  /** Queue `n` single fixed steps. Only valid while paused (auto-pauses if running). */
  step(n = 1): void {
    if (!this._paused) this.pause()
    this.pendingSteps += Math.max(0, Math.floor(n))
  }

  setTimeScale(scale: number): void {
    const s = Math.min(Math.max(scale, 0.001), 1000)
    if (s === this._timeScale) return
    this._timeScale = s
    this.events.emit('timeScale', s)
  }

  reset(): void {
    this._tick = 0
    this.accumulator = 0
    this._alpha = 0
    this._droppedTime = 0
    this.pendingSteps = 0
    for (const s of this.systems) s.reset?.()
    this.events.emit('reset', undefined)
  }

  // ---------------------------------------------------------------- tick

  /**
   * Advance the clock by a real (wall-clock) frame delta, executing as many fixed steps as needed.
   * Call once per rendered frame.
   */
  advance(realDt: number): AdvanceResult {
    const frameDt = Math.min(Math.max(realDt, 0), this.maxFrameTime)
    let steps = 0

    if (this._paused) {
      // Manual single-stepping: run queued steps, keep accumulator (and alpha) untouched.
      while (this.pendingSteps > 0) {
        this.runStep()
        this.pendingSteps--
        steps++
      }
      return { steps, alpha: this._alpha }
    }

    this.accumulator += frameDt * this._timeScale

    while (this.accumulator >= this.fixedDt && steps < this.maxSubSteps) {
      this.runStep()
      this.accumulator -= this.fixedDt
      steps++
    }

    // Couldn't keep up: drop whole steps we can't afford, keep the fractional remainder.
    if (this.accumulator >= this.fixedDt) {
      const excessSteps = Math.floor(this.accumulator / this.fixedDt)
      const excess = excessSteps * this.fixedDt
      this._droppedTime += excess
      this.accumulator -= excess
    }

    this._alpha = this.accumulator / this.fixedDt
    return { steps, alpha: this._alpha }
  }

  private runStep(): void {
    this._tick++
    const t = this._tick * this.fixedDt
    for (const s of this.systems) s.fixedUpdate(this.fixedDt, t, this._tick)
  }
}
