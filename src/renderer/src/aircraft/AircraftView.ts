import * as THREE from 'three'
import type { Interpolated } from '../App'
import type { AircraftSystem } from './AircraftSystem'
import {
  type AircraftModelFactory,
  type AircraftVisualModel,
  createProceduralFighterMesh
} from './FighterMesh'
import type { AircraftDefinition, AircraftId } from './types'

const TRAIL_CAPACITY = 260
const TRAIL_SAMPLE_INTERVAL = 0.06 // seconds of simTime between trail vertices

interface AircraftRenderNode {
  readonly id: AircraftId
  readonly def: AircraftDefinition
  readonly group: THREE.Group
  readonly model: AircraftVisualModel
  readonly selectionRing: THREE.LineLoop
  readonly labelSprite: THREE.Sprite
  readonly orbitLine: THREE.Line
  readonly altitudeLine: THREE.Line
  readonly altitudeLinePositions: Float32Array
  readonly groundMarker: THREE.LineLoop
  readonly trailLine: THREE.Line
  readonly trailPositions: Float32Array
  trailCount: number
  lastTrailSimTime: number
}

/**
 * Scene view layer that syncs 3D aircraft meshes, tactical trails, altitude stems,
 * and selection indicators from the deterministic {@link AircraftSystem}.
 */
export class AircraftView implements Interpolated {
  readonly root = new THREE.Group()
  private readonly nodes = new Map<AircraftId, AircraftRenderNode>()
  private readonly disposables: { dispose(): void }[] = []
  private readonly raycaster = new THREE.Raycaster()
  private readonly ndc = new THREE.Vector2()
  private isSeekerCamActive = false
  private camera: THREE.Camera | null = null

  constructor(
    private readonly scene: THREE.Scene,
    private readonly system: AircraftSystem,
    private readonly modelFactory: AircraftModelFactory = createProceduralFighterMesh
  ) {
    this.root.name = 'AircraftLayer'

    for (const def of system.allDefinitions()) {
      const node = this.createNode(def)
      this.nodes.set(def.id, node)
      this.root.add(node.group)
    }

    this.scene.add(this.root)

    this.system.events.on('reset', () => this.resetTrails())
    this.system.events.on('scenarioChanged', () => this.syncOrbitPreviews())
    this.render(0)
  }

  /** Provide camera reference for distance-aware marker presentation. */
  setCamera(camera: THREE.Camera): void {
    this.camera = camera
  }

  get seekerCamActive(): boolean {
    return this.isSeekerCamActive
  }

  /**
   * When Seeker Cam is active, hide Fighter B's 3D callsign sprite above the aircraft
   * to eliminate tactical view clutter while looking through the missile seeker.
   */
  setSeekerCamActive(active: boolean): void {
    this.isSeekerCamActive = active
    const nodeB = this.nodes.get('fighter-b')
    if (nodeB) {
      nodeB.labelSprite.visible = !active
    }
  }

  /** Inspect callsign sprite visibility for verification testing. */
  isCallsignLabelVisible(id: AircraftId): boolean {
    const node = this.nodes.get(id)
    return node ? node.labelSprite.visible : false
  }

  /** Interpolate and apply transforms for the current frame. */
  render(alpha: number): void {
    this.system.updateInterpolated(alpha)
    const selectedId = this.system.selectedId

    for (const node of this.nodes.values()) {
      const active = this.system.isAircraftActive(node.id)
      node.group.visible = active
      node.orbitLine.visible = active
      node.altitudeLine.visible = active
      node.groundMarker.visible = active
      node.trailLine.visible = active
      node.labelSprite.visible = !(this.isSeekerCamActive && node.id === 'fighter-b')

      if (!active) continue

      const state = this.system.getInterpolatedState(node.id)
      const isSelected = node.id === selectedId

      // 1. Aircraft 3D pose (independent transform per aircraft)
      node.group.position.set(state.position.x, state.position.y, state.position.z)
      node.group.quaternion.set(
        state.orientation.x,
        state.orientation.y,
        state.orientation.z,
        state.orientation.w
      )

      node.selectionRing.visible = isSelected
      if (isSelected) {
        node.selectionRing.rotation.z = state.simTime * 0.8
      }

      node.model.updateVisuals?.(state.simTime, isSelected)

      // Distance-aware marker presentation:
      // At close range (<=150m), scale down to a compact tactical symbol so it never obstructs aircraft models.
      // At long range (>=1500m), scale up smoothly for clear tactical identification across kilometers.
      let scaleX = 0.08
      let scaleY = 0.0206
      if (this.camera) {
        const camDist = this.camera.position.distanceTo(node.group.position)
        const t = Math.min(1, Math.max(0, (camDist - 150) / (1500 - 150)))
        scaleX = 0.048 + t * (0.095 - 0.048)
        scaleY = 0.0124 + t * (0.0245 - 0.0124)
      }
      node.labelSprite.scale.set(scaleX, scaleY, 1)

      // 2. Tactical altitude stem (aircraft down to y = 0 ground plane)
      const altPos = node.altitudeLinePositions
      altPos[0] = state.position.x
      altPos[1] = state.position.y
      altPos[2] = state.position.z
      altPos[3] = state.position.x
      altPos[4] = 0.4
      altPos[5] = state.position.z
      node.altitudeLine.geometry.attributes.position.needsUpdate = true
      node.altitudeLine.computeLineDistances()

      node.groundMarker.position.set(state.position.x, 0.4, state.position.z)

      // 3. Dynamic flight wake trail (driven by simulation time)
      this.updateTrail(node, state.simTime, state.position.x, state.position.y, state.position.z)
    }
  }

  /** Raycast against aircraft in the 3D scene for click-to-select. */
  pickAircraft(clientX: number, clientY: number, dom: HTMLElement, camera: THREE.Camera): AircraftId | null {
    const rect = dom.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return null
    this.ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1
    this.ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1
    this.raycaster.setFromCamera(this.ndc, camera)

    let bestId: AircraftId | null = null
    let bestScreenDist = 42 // pixel pick radius fallback for tactical usability

    for (const node of this.nodes.values()) {
      if (!this.system.isAircraftActive(node.id)) continue
      const hits = this.raycaster.intersectObject(node.model.object, true)
      if (hits.length > 0) {
        return node.id
      }
      // Screen-space proximity pick so clicking the aircraft icon/label at long range also works
      const projected = node.group.position.clone().project(camera)
      if (projected.z >= -1 && projected.z <= 1) {
        const sx = (projected.x * 0.5 + 0.5) * rect.width + rect.left
        const sy = (-projected.y * 0.5 + 0.5) * rect.height + rect.top
        const dist = Math.hypot(clientX - sx, clientY - sy)
        if (dist < bestScreenDist) {
          bestScreenDist = dist
          bestId = node.id
        }
      }
    }

    return bestId
  }

  dispose(): void {
    for (const node of this.nodes.values()) {
      node.model.dispose()
    }
    for (const d of this.disposables) d.dispose()
    this.scene.remove(this.root)
  }

  // ---------------------------------------------------------------- internals

  private createNode(def: AircraftDefinition): AircraftRenderNode {
    const group = new THREE.Group()
    group.name = `Aircraft_${def.id}`
    group.userData = { aircraftId: def.id, name: def.name, team: def.team }

    const model = this.modelFactory(def)
    group.add(model.object)

    // Selection ring around the aircraft in local horizontal plane
    const ringPts: THREE.Vector3[] = []
    const segs = 48
    const ringRadius = 24
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2
      ringPts.push(new THREE.Vector3(Math.cos(a) * ringRadius, Math.sin(a) * ringRadius, 0))
    }
    const ringGeo = new THREE.BufferGeometry().setFromPoints(ringPts)
    ringGeo.rotateX(Math.PI / 2)
    const ringMat = new THREE.LineBasicMaterial({
      color: def.accentColor,
      transparent: true,
      opacity: 0.85,
      depthWrite: false
    })
    this.disposables.push(ringGeo, ringMat)
    const selectionRing = new THREE.LineLoop(ringGeo, ringMat)
    selectionRing.name = `SelectionRing_${def.id}`
    group.add(selectionRing)

    // Tactical callsign label sprite above the aircraft (screen-space scaled badge)
    const labelSprite = this.makeCallsignSprite(
      def.name,
      def.callsign,
      def.primaryColor,
      def.accentColor,
      def.team
    )
    labelSprite.position.set(0, 14, 0)
    group.add(labelSprite)

    // Faint full-circuit reference path in world space
    const previewPts = this.system.getOrbitPreview(def.id).map((p) => new THREE.Vector3(p.x, p.y, p.z))
    const orbitGeo = new THREE.BufferGeometry().setFromPoints(previewPts)
    const orbitMat = new THREE.LineDashedMaterial({
      color: def.primaryColor,
      transparent: true,
      opacity: 0.22,
      dashSize: 45,
      gapSize: 35,
      depthWrite: false
    })
    this.disposables.push(orbitGeo, orbitMat)
    const orbitLine = new THREE.Line(orbitGeo, orbitMat)
    orbitLine.computeLineDistances()
    orbitLine.name = `FlightPathPreview_${def.id}`
    this.root.add(orbitLine)

    // Tactical altitude drop-line (world space)
    const altitudeLinePositions = new Float32Array(6)
    const altGeo = new THREE.BufferGeometry()
    altGeo.setAttribute('position', new THREE.BufferAttribute(altitudeLinePositions, 3))
    const altMat = new THREE.LineDashedMaterial({
      color: def.primaryColor,
      transparent: true,
      opacity: 0.38,
      dashSize: 16,
      gapSize: 12,
      depthWrite: false
    })
    this.disposables.push(altGeo, altMat)
    const altitudeLine = new THREE.Line(altGeo, altMat)
    altitudeLine.frustumCulled = false
    this.root.add(altitudeLine)

    // Ground projection disc marker
    const gndPts: THREE.Vector3[] = []
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2
      gndPts.push(new THREE.Vector3(Math.cos(a) * 18, 0, Math.sin(a) * 18))
    }
    const gndGeo = new THREE.BufferGeometry().setFromPoints(gndPts)
    const gndMat = new THREE.LineBasicMaterial({
      color: def.primaryColor,
      transparent: true,
      opacity: 0.5,
      depthWrite: false
    })
    this.disposables.push(gndGeo, gndMat)
    const groundMarker = new THREE.LineLoop(gndGeo, gndMat)
    this.root.add(groundMarker)

    // Dynamic ribbon wake trail behind aircraft (world space)
    const trailPositions = new Float32Array(TRAIL_CAPACITY * 3)
    const trailGeo = new THREE.BufferGeometry()
    trailGeo.setAttribute('position', new THREE.BufferAttribute(trailPositions, 3))
    trailGeo.setDrawRange(0, 0)
    const trailMat = new THREE.LineBasicMaterial({
      color: def.accentColor,
      transparent: true,
      opacity: 0.78,
      depthWrite: false
    })
    this.disposables.push(trailGeo, trailMat)
    const trailLine = new THREE.Line(trailGeo, trailMat)
    trailLine.frustumCulled = false
    trailLine.name = `WakeTrail_${def.id}`
    this.root.add(trailLine)

    return {
      id: def.id,
      def,
      group,
      model,
      selectionRing,
      labelSprite,
      orbitLine,
      altitudeLine,
      altitudeLinePositions,
      groundMarker,
      trailLine,
      trailPositions,
      trailCount: 0,
      lastTrailSimTime: -1
    }
  }

  private syncOrbitPreviews(): void {
    for (const node of this.nodes.values()) {
      const pts = this.system.getOrbitPreview(node.id).map((p) => new THREE.Vector3(p.x, p.y, p.z))
      node.orbitLine.geometry.setFromPoints(pts)
      if (pts.length >= 2) {
        node.orbitLine.computeLineDistances()
      }
    }
  }

  private updateTrail(node: AircraftRenderNode, simTime: number, x: number, y: number, z: number): void {
    const arr = node.trailPositions
    if (node.trailCount === 0) {
      arr[0] = x
      arr[1] = y
      arr[2] = z
      arr[3] = x
      arr[4] = y
      arr[5] = z
      node.trailCount = 2
      node.lastTrailSimTime = simTime
    } else if (simTime - node.lastTrailSimTime >= TRAIL_SAMPLE_INTERVAL) {
      if (node.trailCount < TRAIL_CAPACITY) {
        const idx = node.trailCount * 3
        arr[idx] = x
        arr[idx + 1] = y
        arr[idx + 2] = z
        node.trailCount++
      } else {
        arr.copyWithin(0, 3, TRAIL_CAPACITY * 3)
        const last = (TRAIL_CAPACITY - 1) * 3
        arr[last] = x
        arr[last + 1] = y
        arr[last + 2] = z
      }
      node.lastTrailSimTime = simTime
    } else {
      // Keep the leading tip attached to the current interpolated aircraft position
      const last = (node.trailCount - 1) * 3
      arr[last] = x
      arr[last + 1] = y
      arr[last + 2] = z
    }

    node.trailLine.geometry.setDrawRange(0, node.trailCount)
    node.trailLine.geometry.attributes.position.needsUpdate = true
  }

  private resetTrails(): void {
    for (const node of this.nodes.values()) {
      node.trailCount = 0
      node.lastTrailSimTime = -1
      node.trailLine.geometry.setDrawRange(0, 0)
    }
  }

  private makeCallsignSprite(
    name: string,
    callsign: string,
    primaryColor: string,
    accentColor: string,
    team = 'blue'
  ): THREE.Sprite {
    const canvas = document.createElement('canvas')
    canvas.width = 280
    canvas.height = 72
    const ctx = canvas.getContext('2d')
    if (ctx && typeof ctx.beginPath === 'function') {
      try {
        // High-contrast compact tactical pill background
        ctx.fillStyle = 'rgba(6, 12, 20, 0.88)'
        ctx.strokeStyle = primaryColor
        ctx.lineWidth = 2
        ctx.beginPath()
        if (typeof ctx.roundRect === 'function') {
          ctx.roundRect(6, 4, 268, 52, 8)
        } else {
          ctx.rect(6, 4, 268, 52)
        }
        ctx.fill()
        ctx.stroke()

        // Downward anchor pointer chevron at bottom center
        ctx.fillStyle = primaryColor
        ctx.beginPath()
        ctx.moveTo(134, 56)
        ctx.lineTo(140, 66)
        ctx.lineTo(146, 56)
        ctx.closePath()
        ctx.fill()

        // Compact tactical military diamond ◆ with unit letter
        ctx.beginPath()
        ctx.moveTo(28, 19)
        ctx.lineTo(40, 31)
        ctx.lineTo(28, 43)
        ctx.lineTo(16, 31)
        ctx.closePath()
        ctx.fillStyle = team === 'red' ? 'rgba(239, 68, 68, 0.35)' : 'rgba(56, 189, 248, 0.35)'
        ctx.fill()
        ctx.strokeStyle = primaryColor
        ctx.lineWidth = 1.8
        ctx.stroke()

        // Center unit letter (A or B) inside the tactical diamond
        ctx.font = '800 13px "JetBrains Mono", ui-monospace, monospace'
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillStyle = '#ffffff'
        ctx.fillText(name.toUpperCase().includes('A') ? 'A' : 'B', 28, 31)

        // Primary aircraft name
        ctx.font = '700 16px "JetBrains Mono", ui-monospace, monospace'
        ctx.textAlign = 'left'
        ctx.textBaseline = 'alphabetic'
        ctx.fillStyle = '#f8fafc'
        ctx.fillText(name.toUpperCase(), 50, 26)

        // Sub-callsign & team
        ctx.font = '600 11px "JetBrains Mono", ui-monospace, monospace'
        ctx.fillStyle = accentColor
        ctx.fillText(`${callsign} [${team.toUpperCase()}]`, 50, 46)
      } catch {
        // Safe fallback in minimal mock environments
      }
    }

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
    this.disposables.push(tex, mat)

    const sprite = new THREE.Sprite(mat)
    // Baseline scale (distance-aware scaling dynamically adapts this in render())
    sprite.scale.set(0.08, 0.0206, 1)
    sprite.center.set(0.5, -0.22)
    sprite.renderOrder = 10
    sprite.name = `Callsign_${name}`
    return sprite
  }
}

