import * as THREE from 'three'
import type { AircraftSystem } from '../aircraft/AircraftSystem'
import type { Interpolated } from '../App'
import {
  createProceduralSamLauncherMesh,
  type SamLauncherModelFactory,
  type SamLauncherVisualModel
} from './SamLauncherMesh'
import type { ScenarioController } from './ScenarioController'
import { getSamPlatformDefinition, type SamPlatformId } from './types'

/**
 * Scene view layer for the stationary ground-based SAM launcher at (0, 0, 0)
 * and the tactical launcher-to-target line-of-sight (LOS) indicator.
 */
export class SamLauncherView implements Interpolated {
  readonly root = new THREE.Group()
  private readonly launcherGroup = new THREE.Group()
  private currentPlatformId: SamPlatformId | null = null
  private currentModel: SamLauncherVisualModel | null = null
  private labelSprite: THREE.Sprite | null = null
  private readonly selectionRing: THREE.LineLoop
  private readonly losLine: THREE.Line
  private readonly losPositions = new Float32Array(6)
  private readonly disposables: { dispose(): void }[] = []

  constructor(
    private readonly scene: THREE.Scene,
    private readonly scenario: ScenarioController,
    private readonly aircraft: AircraftSystem,
    private readonly modelFactory: SamLauncherModelFactory = createProceduralSamLauncherMesh
  ) {
    this.root.name = 'SamScenarioLayer'
    this.launcherGroup.name = 'SamLauncherRoot'
    this.root.add(this.launcherGroup)

    // Selection ring around the ground launcher pad
    const ringPts: THREE.Vector3[] = []
    const segs = 48
    const ringRadius = 26
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2
      ringPts.push(new THREE.Vector3(Math.cos(a) * ringRadius, 0.5, Math.sin(a) * ringRadius))
    }
    const ringGeo = new THREE.BufferGeometry().setFromPoints(ringPts)
    const ringMat = new THREE.LineBasicMaterial({
      color: '#7dd3fc',
      transparent: true,
      opacity: 0.85,
      depthWrite: false
    })
    this.disposables.push(ringGeo, ringMat)
    this.selectionRing = new THREE.LineLoop(ringGeo, ringMat)
    this.launcherGroup.add(this.selectionRing)

    // Tactical Line-of-Sight (LOS) line between Launcher and Target in AAM / SAM modes
    const losGeo = new THREE.BufferGeometry()
    losGeo.setAttribute('position', new THREE.BufferAttribute(this.losPositions, 3))
    const losMat = new THREE.LineDashedMaterial({
      color: '#3fd0c9',
      transparent: true,
      opacity: 0.42,
      dashSize: 32,
      gapSize: 24,
      depthWrite: false
    })
    this.disposables.push(losGeo, losMat)
    this.losLine = new THREE.Line(losGeo, losMat)
    this.losLine.frustumCulled = false
    this.losLine.name = 'EngagementLosLine'
    this.root.add(this.losLine)

    this.scene.add(this.root)

    this.syncPlatformModel()
    this.scenario.events.on('change', () => this.syncPlatformModel())
    this.render(0)
  }

  render(_alpha: number): void {
    const cfg = this.scenario.config
    const samState = this.scenario.samLauncher

    // 1. Update SAM launcher visibility and stationary pose at (0, 0, 0)
    this.launcherGroup.visible = samState.active
    if (samState.active) {
      this.launcherGroup.position.set(samState.position.x, samState.position.y, samState.position.z)
      const target = this.aircraft.getInterpolatedState('fighter-b')
      const dx = target.position.x - samState.position.x
      const dz = target.position.z - samState.position.z
      const targetAzimuth = Math.atan2(dx, -dz)
      this.currentModel?.updateVisuals?.(target.simTime, targetAzimuth)
      this.selectionRing.visible = this.scenario.samCameraFocus === 'launcher'
    }

    // 2. Update tactical Launcher-to-Target LOS vector in AAM and SAM modes
    if (cfg.mode === 'free') {
      this.losLine.visible = false
      return
    }

    this.losLine.visible = true
    const targetPos = this.aircraft.getInterpolatedState('fighter-b').position
    const launcherPos =
      cfg.mode === 'aam'
        ? this.aircraft.getInterpolatedState('fighter-a').position
        : samState.position

    this.losPositions[0] = launcherPos.x
    this.losPositions[1] = launcherPos.y
    this.losPositions[2] = launcherPos.z
    this.losPositions[3] = targetPos.x
    this.losPositions[4] = targetPos.y
    this.losPositions[5] = targetPos.z
    this.losLine.geometry.attributes.position.needsUpdate = true
    this.losLine.computeLineDistances()
  }

  dispose(): void {
    this.disposeCurrentModel()
    for (const d of this.disposables) d.dispose()
    this.scene.remove(this.root)
  }

  private syncPlatformModel(): void {
    const platformId = this.scenario.config.samPlatform
    if (platformId === this.currentPlatformId && this.currentModel) return

    this.disposeCurrentModel()
    const def = getSamPlatformDefinition(platformId)
    this.currentPlatformId = platformId
    this.currentModel = this.modelFactory(def)
    this.launcherGroup.add(this.currentModel.object)

    this.labelSprite = this.makeCallsignSprite(def.name, def.fullName, def.primaryColor, def.accentColor)
    this.labelSprite.position.set(0, 18, 0)
    this.launcherGroup.add(this.labelSprite)
  }

  private disposeCurrentModel(): void {
    if (this.currentModel) {
      this.launcherGroup.remove(this.currentModel.object)
      this.currentModel.dispose()
      this.currentModel = null
    }
    if (this.labelSprite) {
      this.launcherGroup.remove(this.labelSprite)
      const mat = this.labelSprite.material as THREE.SpriteMaterial
      mat.map?.dispose()
      mat.dispose()
      this.labelSprite = null
    }
  }

  private makeCallsignSprite(
    name: string,
    subtitle: string,
    primaryColor: string,
    accentColor: string
  ): THREE.Sprite {
    const canvas = document.createElement('canvas')
    canvas.width = 360
    canvas.height = 96
    const ctx = canvas.getContext('2d')!

    ctx.fillStyle = 'rgba(7, 11, 18, 0.82)'
    ctx.strokeStyle = primaryColor
    ctx.lineWidth = 3
    ctx.beginPath()
    ctx.roundRect(12, 14, 336, 68, 12)
    ctx.fill()
    ctx.stroke()

    ctx.fillStyle = primaryColor
    ctx.beginPath()
    ctx.roundRect(20, 24, 8, 48, 4)
    ctx.fill()

    ctx.font = '700 26px "JetBrains Mono", ui-monospace, monospace'
    ctx.fillStyle = '#f0f7ff'
    ctx.textAlign = 'left'
    ctx.textBaseline = 'top'
    ctx.fillText(`SAM · ${name}`, 40, 22)

    ctx.font = '500 16px "JetBrains Mono", ui-monospace, monospace'
    ctx.fillStyle = accentColor
    ctx.fillText(subtitle, 40, 54)

    const tex = new THREE.CanvasTexture(canvas)
    tex.colorSpace = THREE.SRGBColorSpace
    tex.anisotropy = 4
    const mat = new THREE.SpriteMaterial({
      map: tex,
      sizeAttenuation: false,
      depthTest: false,
      depthWrite: false,
      transparent: true
    })

    const sprite = new THREE.Sprite(mat)
    sprite.scale.set(0.105, 0.028, 1)
    sprite.renderOrder = 10
    sprite.name = `SamCallsign_${name}`
    return sprite
  }
}

