import * as THREE from 'three'
import { CONFIG } from '../config'
import { SkyDome } from './SkyDome'

/**
 * World coordinate convention (used by all future systems):
 *   +X = East, +Y = Up, -Z = North   (metres)
 */
export const PALETTE = {
  zenith: '#060b16',
  horizon: '#2b3b55',
  groundFar: '#07090d',
  ground: '#0b1017',
  gridMinor: '#1c2a3b',
  gridMajor: '#2f4a68',
  gridAxis: '#4f7cab',
  ring: '#3fd0c9',
  label: '#9fd8ff',
  sun: '#ffd7a8'
} as const

/** Static world: sky, fog, lights, ground plane, grids, range rings and compass labels. */
export class Environment {
  readonly root = new THREE.Group()
  readonly sky: SkyDome
  readonly sunDirection = new THREE.Vector3(-0.45, 0.35, -0.82).normalize()
  private readonly disposables: { dispose(): void }[] = []

  constructor(private readonly scene: THREE.Scene) {
    this.root.name = 'Environment'

    scene.fog = new THREE.Fog(PALETTE.horizon, CONFIG.world.fogNear, CONFIG.world.fogFar)

    this.sky = new SkyDome(
      { zenith: PALETTE.zenith, horizon: PALETTE.horizon, ground: PALETTE.groundFar, sun: PALETTE.sun },
      this.sunDirection
    )
    this.root.add(this.sky.mesh)

    this.addLights()
    this.addGround()
    this.addGrids()
    this.addRangeRings()
    this.addOriginMarker()

    scene.add(this.root)
  }

  /** Per-frame visual upkeep (not simulation). */
  update(camera: THREE.Camera): void {
    this.sky.follow(camera)
  }

  dispose(): void {
    this.sky.dispose()
    for (const d of this.disposables) d.dispose()
    this.scene.remove(this.root)
  }

  // ------------------------------------------------------------------ builders

  private addLights(): void {
    const hemi = new THREE.HemisphereLight('#a9c1e6', '#151a22', 0.8)
    const sun = new THREE.DirectionalLight('#fff0db', 2.2)
    sun.position.copy(this.sunDirection).multiplyScalar(10_000)
    this.root.add(hemi, sun)
  }

  private addGround(): void {
    const size = CONFIG.world.groundSize
    const geo = new THREE.PlaneGeometry(size, size)
    const mat = new THREE.MeshStandardMaterial({ color: PALETTE.ground, roughness: 1, metalness: 0 })
    const ground = new THREE.Mesh(geo, mat)
    ground.name = 'Ground'
    ground.rotation.x = -Math.PI / 2
    ground.position.y = -1 // geometric offset below the grid (polygonOffset is ignored with log depth)
    this.root.add(ground)
    this.disposables.push(geo, mat)
  }

  private addGrids(): void {
    const makeGrid = (size: number, divisions: number, axis: string, line: string, opacity: number) => {
      const grid = new THREE.GridHelper(size, divisions, axis, line)
      const mat = grid.material as THREE.LineBasicMaterial
      mat.transparent = true
      mat.opacity = opacity
      mat.depthWrite = false
      this.disposables.push(grid.geometry, mat)
      return grid
    }
    // 100 m cells out to ±10 km, 1 km cells out to ±100 km.
    const minor = makeGrid(20_000, 200, PALETTE.gridMinor, PALETTE.gridMinor, 0.45)
    const major = makeGrid(200_000, 200, PALETTE.gridAxis, PALETTE.gridMajor, 0.7)
    minor.name = 'GridMinor'
    major.name = 'GridMajor'
    major.position.y = 0.05
    this.root.add(minor, major)
  }

  private addRangeRings(): void {
    const mat = new THREE.LineBasicMaterial({ color: PALETTE.ring, transparent: true, opacity: 0.55, depthWrite: false })
    this.disposables.push(mat)
    const segments = 256

    for (const km of CONFIG.world.rangeRingsKm) {
      const r = km * 1000
      const pts: THREE.Vector3[] = []
      for (let i = 0; i < segments; i++) {
        const a = (i / segments) * Math.PI * 2
        pts.push(new THREE.Vector3(Math.cos(a) * r, 0.2, Math.sin(a) * r))
      }
      const geo = new THREE.BufferGeometry().setFromPoints(pts)
      this.disposables.push(geo)
      const ring = new THREE.LineLoop(geo, mat)
      ring.name = `RangeRing_${km}km`
      this.root.add(ring)

      // Label on the east side of each ring.
      const label = this.makeLabel(`${km} km`, PALETTE.ring)
      label.position.set(r, 40, 0)
      this.root.add(label)
    }

    // Compass labels on the 10 km ring.
    const R = 10_000
    const compass: [string, number, number][] = [
      ['N', 0, -R],
      ['E', R * 1.04, -R * 0.06],
      ['S', 0, R],
      ['W', -R, 0]
    ]
    for (const [txt, x, z] of compass) {
      const l = this.makeLabel(txt, PALETTE.label, true)
      l.position.set(x, 60, z)
      this.root.add(l)
    }
  }

  private addOriginMarker(): void {
    const axes = new THREE.AxesHelper(200)
    axes.position.y = 0.3
    this.disposables.push(axes.geometry, axes.material as THREE.Material)

    const geo = new THREE.CylinderGeometry(2, 2, 40, 12)
    const mat = new THREE.MeshStandardMaterial({ color: '#0f1a26', emissive: PALETTE.ring, emissiveIntensity: 1.4 })
    this.disposables.push(geo, mat)
    const post = new THREE.Mesh(geo, mat)
    post.position.y = 20
    post.name = 'OriginPost'

    this.root.add(axes, post)
  }

  /** Screen-space (non-attenuated) text sprite. */
  private makeLabel(text: string, color: string, bold = false): THREE.Sprite {
    const canvas = document.createElement('canvas')
    canvas.width = 256
    canvas.height = 64
    const ctx = canvas.getContext('2d')!
    ctx.font = `${bold ? 700 : 500} 34px "JetBrains Mono", ui-monospace, monospace`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.shadowColor = 'rgba(0,0,0,0.8)'
    ctx.shadowBlur = 8
    ctx.fillStyle = color
    ctx.fillText(text, 128, 32)

    const tex = new THREE.CanvasTexture(canvas)
    tex.colorSpace = THREE.SRGBColorSpace
    tex.anisotropy = 4
    const mat = new THREE.SpriteMaterial({ map: tex, sizeAttenuation: false, depthWrite: false, transparent: true })
    this.disposables.push(tex, mat)
    const sprite = new THREE.Sprite(mat)
    sprite.scale.set(0.1, 0.025, 1)
    sprite.name = `Label_${text}`
    return sprite
  }
}
