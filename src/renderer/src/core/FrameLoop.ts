export interface FrameInfo {
  /** Real elapsed seconds since the previous frame (unclamped). */
  realDt: number
  /** High-resolution timestamp (ms). */
  now: number
  /** Smoothed frames-per-second. */
  fps: number
}

/** requestAnimationFrame driver with FPS smoothing. Owns no game logic. */
export class FrameLoop {
  private rafId = 0
  private last = 0
  private fps = 60
  private running = false

  constructor(private readonly onFrame: (info: FrameInfo) => void) {}

  start(): void {
    if (this.running) return
    this.running = true
    this.last = performance.now()
    this.rafId = requestAnimationFrame(this.frame)
  }

  stop(): void {
    this.running = false
    cancelAnimationFrame(this.rafId)
  }

  private readonly frame = (now: number): void => {
    if (!this.running) return
    const realDt = Math.max(0, (now - this.last) / 1000)
    this.last = now
    if (realDt > 0) this.fps += (1 / realDt - this.fps) * 0.05
    this.onFrame({ realDt, now, fps: this.fps })
    this.rafId = requestAnimationFrame(this.frame)
  }
}
