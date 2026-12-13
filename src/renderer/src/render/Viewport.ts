import * as THREE from 'three'
import { CONFIG } from '../config'

/**
 * Owns the WebGL renderer, the main camera and canvas sizing.
 * Uses a logarithmic depth buffer so centimetre-scale and 100 km-scale objects coexist.
 */
export class Viewport {
  readonly renderer: THREE.WebGLRenderer
  readonly camera: THREE.PerspectiveCamera
  readonly canvas: HTMLCanvasElement
  private readonly resizeObserver: ResizeObserver

  constructor(private readonly container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      logarithmicDepthBuffer: true,
      powerPreference: 'high-performance'
    })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.renderer.toneMappingExposure = 1.0

    this.canvas = this.renderer.domElement
    this.canvas.id = 'scene-canvas'
    this.canvas.tabIndex = 0 // focusable, so keyboard input targets the scene
    this.container.appendChild(this.canvas)

    const { fov, near, far } = CONFIG.camera
    this.camera = new THREE.PerspectiveCamera(fov, 1, near, far)

    this.resizeObserver = new ResizeObserver(() => this.resize())
    this.resizeObserver.observe(this.container)
    this.resize()
  }

  resize(): void {
    const w = Math.max(1, this.container.clientWidth)
    const h = Math.max(1, this.container.clientHeight)
    this.renderer.setSize(w, h, false)
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
  }

  render(scene: THREE.Scene): void {
    this.renderer.render(scene, this.camera)
  }

  dispose(): void {
    this.resizeObserver.disconnect()
    this.renderer.dispose()
    this.canvas.remove()
  }
}
