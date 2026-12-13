import * as THREE from 'three'
import type { FixedStepSystem } from '../core/SimulationClock'

/**
 * Debug visual driven purely by simulation time: a radar-style sweep at the origin.
 * It freezes when the clock is paused, speeds up with time scale, and demonstrates the
 * pattern future entities will follow:
 *   fixedUpdate() → advance authoritative state (prev/curr)
 *   render(alpha) → interpolate between prev and curr for smooth visuals at any FPS.
 */
export class ClockProbe implements FixedStepSystem {
  readonly object = new THREE.Group()

  private prevAngle = 0
  private currAngle = 0
  private readonly omega: number
  private readonly disposables: { dispose(): void }[] = []

  constructor(radius = 1000, revolutionsPerSecond = 0.25, color: THREE.ColorRepresentation = '#3fd0c9') {
    this.omega = revolutionsPerSecond * Math.PI * 2
    this.object.name = 'ClockProbe'

    const flat = new THREE.Group()
    flat.rotation.x = -Math.PI / 2 // XY → XZ plane
    flat.position.y = 0.5

    const sectorGeo = new THREE.CircleGeometry(radius, 32, 0, Math.PI / 7)
    const sectorMat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.12,
      depthWrite: false,
      side: THREE.DoubleSide
    })
    const lineGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(radius, 0, 0)])
    const lineMat = new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.95 })
    this.disposables.push(sectorGeo, sectorMat, lineGeo, lineMat)

    flat.add(new THREE.Mesh(sectorGeo, sectorMat), new THREE.Line(lineGeo, lineMat))
    this.object.add(flat)
  }

  fixedUpdate(dt: number, simTime: number): void {
    this.prevAngle = this.omega * (simTime - dt)
    this.currAngle = this.omega * simTime
  }

  reset(): void {
    this.prevAngle = 0
    this.currAngle = 0
  }

  render(alpha: number): void {
    // Rotate clockwise when viewed from above (like a PPI scope).
    this.object.rotation.y = -THREE.MathUtils.lerp(this.prevAngle, this.currAngle, alpha)
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose()
  }
}
