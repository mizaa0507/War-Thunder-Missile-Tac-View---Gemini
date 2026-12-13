import * as THREE from 'three'
import type { Interpolated } from '../App'
import {
  computeMissileNoseOffset,
  createProceduralMissileMesh,
  type MissileModelFactory,
  type MissileVisualModel
} from './MissileMesh'
import { SeekerVisualizer3D, type SeekerVisualizer3DOptions } from './SeekerVisualizer3D'
import type { MissileSystem } from './MissileSystem'
import type { MissileId } from './types'

const MISSILE_TRAIL_CAPACITY = 600
const MISSILE_TRAIL_SAMPLE_SEC = 0.03

/**
 * Scene view layer that syncs the 3D missile mesh, motor exhaust plume,
 * flight trajectory trail, altitude stem, and tactical callsign badge
 * from the pure {@link MissileSystem} simulation state.
 */
export class MissileView implements Interpolated {
  readonly root = new THREE.Group()
  readonly seekerVisualizer: SeekerVisualizer3D
  private readonly missileGroup = new THREE.Group()
  private currentMissileId: MissileId | null = null
  private currentModel: MissileVisualModel | null = null
  private labelSprite: THREE.Sprite | null = null

  private readonly trailLine: THREE.Line
  private readonly trailPositions = new Float32Array(MISSILE_TRAIL_CAPACITY * 3)
  private trailCount = 0
  private lastTrailSimTime = -1

  private readonly altitudeLine: THREE.Line
  private readonly altitudePositions = new Float32Array(6)

  private readonly disposables: { dispose(): void }[] = []

  get noseOffsetMeters(): number {
    return this.currentModel?.noseOffsetMeters ?? computeMissileNoseOffset(this.system.selectedDefinition)
  }

  /** Sync Seeker Cam mode to 3D visualizer to separate 2D and 3D presentation. */
  setSeekerCamActive(active: boolean): void {
    this.seekerVisualizer.setSeekerCamActive(active)
  }

  constructor(
    private readonly scene: THREE.Scene,
    private readonly system: MissileSystem,
    private readonly modelFactory: MissileModelFactory = createProceduralMissileMesh,
    visualizerOptions?: SeekerVisualizer3DOptions
  ) {
    this.root.name = 'MissileLayer'
    this.missileGroup.name = 'ActiveMissileRoot'
    this.root.add(this.missileGroup)

    this.seekerVisualizer = new SeekerVisualizer3D(this.scene, visualizerOptions)

    // Flight trajectory trail in world space
    const trailGeo = new THREE.BufferGeometry()
    trailGeo.setAttribute('position', new THREE.BufferAttribute(this.trailPositions, 3))
    trailGeo.setDrawRange(0, 0)
    const trailMat = new THREE.LineBasicMaterial({
      color: '#fbbf24',
      transparent: true,
      opacity: 0.9,
      depthWrite: false
    })
    this.disposables.push(trailGeo, trailMat)
    this.trailLine = new THREE.Line(trailGeo, trailMat)
    this.trailLine.frustumCulled = false
    this.trailLine.name = 'MissileTrajectoryTrail'
    this.root.add(this.trailLine)

    // Tactical altitude drop-line to ground plane
    const altGeo = new THREE.BufferGeometry()
    altGeo.setAttribute('position', new THREE.BufferAttribute(this.altitudePositions, 3))
    const altMat = new THREE.LineDashedMaterial({
      color: '#fbbf24',
      transparent: true,
      opacity: 0.42,
      dashSize: 16,
      gapSize: 12,
      depthWrite: false
    })
    this.disposables.push(altGeo, altMat)
    this.altitudeLine = new THREE.Line(altGeo, altMat)
    this.altitudeLine.frustumCulled = false
    this.root.add(this.altitudeLine)

    this.scene.add(this.root)

    this.syncMissileModel()
    this.system.events.on('selectMissile', () => this.syncMissileModel())
    this.system.events.on('launch', (snap) => {
      this.resetTrail()
      this.syncMissileModel()
      this.appendTrailPoint(snap.simTime, snap.position.x, snap.position.y, snap.position.z)
    })
    this.system.events.on('reset', () => {
      this.resetTrail()
      this.missileGroup.visible = false
      this.trailLine.visible = false
      this.altitudeLine.visible = false
      this.seekerVisualizer.update(this.system.state, this.system.trackingSnapshot, null, this.noseOffsetMeters)
    })

    this.render(0)
  }

  render(alpha: number): void {
    this.system.updateInterpolated(alpha)
    const state = this.system.interpolatedState

    // 3D Seeker visualizer operates both BEFORE launch (attached) and AFTER launch (in-flight)
    const targetPos = this.system.extensionPorts.targeting?.getTargetPosition?.() ?? null
    this.seekerVisualizer.update(
      state,
      state.tracking ?? this.system.trackingSnapshot,
      targetPos,
      this.noseOffsetMeters
    )

    // While ATTACHED prior to launch, keep the independent flight visuals hidden;
    // upon launch, the missile separates visibly and travels through 3D world space.
    if (state.lifecycleStatus === 'ATTACHED') {
      this.missileGroup.visible = false
      this.trailLine.visible = false
      this.altitudeLine.visible = false
      return
    }

    this.missileGroup.visible = true
    this.trailLine.visible = true
    this.altitudeLine.visible = true

    this.missileGroup.position.set(state.position.x, state.position.y, state.position.z)
    this.missileGroup.quaternion.set(
      state.orientation.x,
      state.orientation.y,
      state.orientation.z,
      state.orientation.w
    )

    // Update motor exhaust plume (active only during BOOST or SUSTAIN; off during IGNITION_DELAY, COASTING, EXPIRED)
    this.currentModel?.updateVisuals?.(state.simTime, state.motorStatus)

    // Update altitude stem
    this.altitudePositions[0] = state.position.x
    this.altitudePositions[1] = state.position.y
    this.altitudePositions[2] = state.position.z
    this.altitudePositions[3] = state.position.x
    this.altitudePositions[4] = 0.4
    this.altitudePositions[5] = state.position.z
    this.altitudeLine.geometry.attributes.position.needsUpdate = true
    this.altitudeLine.computeLineDistances()

    // Update flight trail
    this.appendTrailPoint(state.simTime, state.position.x, state.position.y, state.position.z)
  }

  dispose(): void {
    this.seekerVisualizer.dispose()
    this.disposeCurrentModel()
    for (const d of this.disposables) d.dispose()
    this.scene.remove(this.root)
  }

  private syncMissileModel(): void {
    const def = this.system.selectedDefinition
    if (def.id === this.currentMissileId && this.currentModel) return

    this.disposeCurrentModel()
    this.currentMissileId = def.id
    this.currentModel = this.modelFactory(def)
    this.missileGroup.add(this.currentModel.object)

    const trailMat = this.trailLine.material as THREE.LineBasicMaterial
    trailMat.color.set(def.visualColor)
    const altMat = this.altitudeLine.material as THREE.LineDashedMaterial
    altMat.color.set(def.visualColor)

    this.labelSprite = this.makeLabelSprite(def.shortName, def.guidanceClassification, def.visualColor)
    this.labelSprite.position.set(0, 10, 0)
    this.missileGroup.add(this.labelSprite)
  }

  private disposeCurrentModel(): void {
    if (this.currentModel) {
      this.missileGroup.remove(this.currentModel.object)
      this.currentModel.dispose()
      this.currentModel = null
    }
    if (this.labelSprite) {
      this.missileGroup.remove(this.labelSprite)
      const mat = this.labelSprite.material as THREE.SpriteMaterial
      mat.map?.dispose()
      mat.dispose()
      this.labelSprite = null
    }
  }

  private appendTrailPoint(simTime: number, x: number, y: number, z: number): void {
    const arr = this.trailPositions
    if (this.trailCount === 0) {
      arr[0] = x
      arr[1] = y
      arr[2] = z
      arr[3] = x
      arr[4] = y
      arr[5] = z
      this.trailCount = 2
      this.lastTrailSimTime = simTime
    } else if (simTime - this.lastTrailSimTime >= MISSILE_TRAIL_SAMPLE_SEC) {
      if (this.trailCount < MISSILE_TRAIL_CAPACITY) {
        const idx = this.trailCount * 3
        arr[idx] = x
        arr[idx + 1] = y
        arr[idx + 2] = z
        this.trailCount++
      } else {
        arr.copyWithin(0, 3, MISSILE_TRAIL_CAPACITY * 3)
        const last = (MISSILE_TRAIL_CAPACITY - 1) * 3
        arr[last] = x
        arr[last + 1] = y
        arr[last + 2] = z
      }
      this.lastTrailSimTime = simTime
    } else {
      const last = (this.trailCount - 1) * 3
      arr[last] = x
      arr[last + 1] = y
      arr[last + 2] = z
    }

    this.trailLine.geometry.setDrawRange(0, this.trailCount)
    this.trailLine.geometry.attributes.position.needsUpdate = true
  }

  private resetTrail(): void {
    this.trailCount = 0
    this.lastTrailSimTime = -1
    this.trailLine.geometry.setDrawRange(0, 0)
  }

  private makeLabelSprite(shortName: string, guidance: string, accentColor: string): THREE.Sprite {
    const canvas = document.createElement('canvas')
    canvas.width = 300
    canvas.height = 84
    const ctx = canvas.getContext('2d')
    if (ctx) {
      ctx.fillStyle = 'rgba(7, 11, 18, 0.84)'
      ctx.strokeStyle = accentColor
      ctx.lineWidth = 3
      ctx.beginPath()
      ctx.roundRect(12, 12, 276, 60, 10)
      ctx.fill()
      ctx.stroke()

      ctx.fillStyle = accentColor
      ctx.beginPath()
      ctx.roundRect(20, 20, 7, 44, 3)
      ctx.fill()

      ctx.font = '700 24px "JetBrains Mono", ui-monospace, monospace'
      ctx.fillStyle = '#fef08a'
      ctx.textAlign = 'left'
      ctx.textBaseline = 'top'
      ctx.fillText(`MSL · ${shortName}`, 36, 19)

      ctx.font = '500 15px "JetBrains Mono", ui-monospace, monospace'
      ctx.fillStyle = '#cbd5e1'
      ctx.fillText(`UNGUIDED · ${guidance}`, 36, 47)
    }

    const tex = new THREE.CanvasTexture(canvas)
    tex.colorSpace = THREE.SRGBColorSpace
    const mat = new THREE.SpriteMaterial({
      map: tex,
      sizeAttenuation: false,
      depthTest: false,
      depthWrite: false,
      transparent: true
    })

    const sprite = new THREE.Sprite(mat)
    sprite.scale.set(0.088, 0.025, 1)
    sprite.renderOrder = 12
    sprite.name = `MissileCallsign_${shortName}`
    return sprite
  }
}

