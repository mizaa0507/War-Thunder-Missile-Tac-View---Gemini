import * as THREE from 'three'
import { CONFIG } from '../config'
import { isTypingTarget } from '../input/dom'

const MOVE_KEYS = {
  forward: ['KeyW', 'ArrowUp'],
  back: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  up: ['KeyE', 'PageUp'],
  down: ['KeyQ', 'PageDown']
} as const

/**
 * Spectator-style free-fly camera.
 *  - Hold left/right mouse button to look (pointer lock while held).
 *  - WASD / arrows to move, E/Q (PageUp/PageDown) up/down.
 *  - Shift = boost, Ctrl = slow, mouse wheel = adjust base speed.
 * Runs on real (wall-clock) time so it stays usable while the simulation is paused.
 */
export class FreeFlyControls {
  speed: number = CONFIG.camera.free.baseSpeed
  private _enabled = false

  private yaw = 0
  private pitch = 0
  private looking = false
  private lastX = 0
  private lastY = 0
  private readonly keys = new Set<string>()
  private readonly velocity = new THREE.Vector3()
  private readonly euler = new THREE.Euler(0, 0, 0, 'YXZ')

  // scratch
  private readonly fwd = new THREE.Vector3()
  private readonly right = new THREE.Vector3()
  private readonly wish = new THREE.Vector3()

  constructor(
    private readonly camera: THREE.PerspectiveCamera,
    private readonly dom: HTMLElement
  ) {
    dom.addEventListener('pointerdown', this.onPointerDown)
    window.addEventListener('pointerup', this.onPointerUp)
    window.addEventListener('pointermove', this.onPointerMove)
    dom.addEventListener('wheel', this.onWheel, { passive: false })
    dom.addEventListener('contextmenu', this.onContextMenu)
    window.addEventListener('keydown', this.onKeyDown)
    window.addEventListener('keyup', this.onKeyUp)
    window.addEventListener('blur', this.onBlur)
  }

  get enabled(): boolean {
    return this._enabled
  }
  set enabled(v: boolean) {
    this._enabled = v
    if (!v) {
      this.stopLooking()
      this.keys.clear()
      this.velocity.set(0, 0, 0)
    }
  }

  /** Adopt the camera's current orientation (call before enabling). */
  syncFromCamera(): void {
    this.euler.setFromQuaternion(this.camera.quaternion, 'YXZ')
    this.yaw = this.euler.y
    this.pitch = this.euler.x
    this.velocity.set(0, 0, 0)
  }

  /** Current speed (m/s) including smoothing. */
  get currentSpeed(): number {
    return this.velocity.length()
  }

  update(dt: number): void {
    if (!this._enabled) return
    const cfg = CONFIG.camera.free

    this.euler.set(this.pitch, this.yaw, 0, 'YXZ')
    this.camera.quaternion.setFromEuler(this.euler)

    const axis = (pos: readonly string[], neg: readonly string[]): number =>
      (pos.some((k) => this.keys.has(k)) ? 1 : 0) - (neg.some((k) => this.keys.has(k)) ? 1 : 0)

    const f = axis(MOVE_KEYS.forward, MOVE_KEYS.back)
    const r = axis(MOVE_KEYS.right, MOVE_KEYS.left)
    const u = axis(MOVE_KEYS.up, MOVE_KEYS.down)

    this.camera.getWorldDirection(this.fwd)
    this.right.crossVectors(this.fwd, THREE.Object3D.DEFAULT_UP).normalize()
    this.wish.set(0, 0, 0).addScaledVector(this.fwd, f).addScaledVector(this.right, r)
    this.wish.y += u
    if (this.wish.lengthSq() > 0) this.wish.normalize()

    let mult = 1
    if (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight')) mult = cfg.boost
    else if (this.keys.has('ControlLeft') || this.keys.has('ControlRight')) mult = cfg.slow
    this.wish.multiplyScalar(this.speed * mult)

    // Critically-damped-ish velocity smoothing (frame-rate independent).
    const k = 1 - Math.exp(-dt * 8)
    this.velocity.lerp(this.wish, k)
    this.camera.position.addScaledVector(this.velocity, dt)
    if (this.camera.position.y < 1) this.camera.position.y = 1
  }

  dispose(): void {
    this.enabled = false
    this.dom.removeEventListener('pointerdown', this.onPointerDown)
    window.removeEventListener('pointerup', this.onPointerUp)
    window.removeEventListener('pointermove', this.onPointerMove)
    this.dom.removeEventListener('wheel', this.onWheel)
    this.dom.removeEventListener('contextmenu', this.onContextMenu)
    window.removeEventListener('keydown', this.onKeyDown)
    window.removeEventListener('keyup', this.onKeyUp)
    window.removeEventListener('blur', this.onBlur)
  }

  // ------------------------------------------------------------------ input

  private stopLooking(): void {
    this.looking = false
    if (document.pointerLockElement === this.dom) document.exitPointerLock()
  }

  private readonly onPointerDown = (e: PointerEvent): void => {
    if (!this._enabled || (e.button !== 0 && e.button !== 2)) return
    this.looking = true
    this.lastX = e.clientX
    this.lastY = e.clientY
    this.dom.focus()
    try {
      const p = this.dom.requestPointerLock() as unknown as Promise<void> | undefined
      p?.catch(() => {
        /* lock can be refused (e.g. rapid re-lock); drag-look still works */
      })
    } catch {
      /* ignore */
    }
  }

  private readonly onPointerUp = (): void => {
    if (this.looking) this.stopLooking()
  }

  private readonly onPointerMove = (e: PointerEvent): void => {
    if (!this._enabled || !this.looking) return
    // Under pointer lock the cursor is frozen, so only movementX/Y is meaningful;
    // otherwise client deltas are more reliable (movementX may be 0 for some input sources).
    const locked = document.pointerLockElement === this.dom
    const dx = locked ? e.movementX : e.clientX - this.lastX
    const dy = locked ? e.movementY : e.clientY - this.lastY
    this.lastX = e.clientX
    this.lastY = e.clientY
    const s = CONFIG.camera.free.lookSensitivity
    this.yaw -= dx * s
    this.pitch -= dy * s
    const lim = Math.PI / 2 - 0.001
    this.pitch = Math.max(-lim, Math.min(lim, this.pitch))
  }

  private readonly onWheel = (e: WheelEvent): void => {
    if (!this._enabled) return
    e.preventDefault()
    const cfg = CONFIG.camera.free
    const factor = Math.pow(1.15, -Math.sign(e.deltaY))
    this.speed = Math.min(cfg.maxSpeed, Math.max(cfg.minSpeed, this.speed * factor))
  }

  private readonly onContextMenu = (e: Event): void => e.preventDefault()

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (isTypingTarget(e.target)) return
    this.keys.add(e.code)
  }

  private readonly onKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code)
  }

  private readonly onBlur = (): void => {
    this.keys.clear()
    this.stopLooking()
  }
}
