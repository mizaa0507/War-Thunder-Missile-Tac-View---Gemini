import * as THREE from 'three'
import type { MissileDefinition, MissileMotorStatus } from './types'

export interface MissileVisualModel {
  readonly object: THREE.Group
  /** Distance (meters) from missile mesh origin to the rendered nose apex along forward axis (-Z). */
  readonly noseOffsetMeters: number
  updateVisuals?(simTime: number, motorStatus: MissileMotorStatus): void
  dispose(): void
}

export type MissileModelFactory = (def: MissileDefinition) => MissileVisualModel

/** Tactical visual scale so the missile is clearly readable at km engagement ranges. */
export const MISSILE_VISUAL_SCALE = 2.6

/**
 * Computes the distance (in world meters at render scale) along the missile's
 * local forward axis (-Z) from the mesh origin to the visible nose cone apex.
 *
 * Geometry layout in createProceduralMissileMesh:
 *  - bodyLength = Math.max(2.6, def.aerodynamics.lengthMeters)
 *  - Nose cone apex is at -bodyLength * 0.5 in bodyMesh local space.
 *  - Scaled by MISSILE_VISUAL_SCALE (2.6), apex distance is bodyLength * 0.5 * MISSILE_VISUAL_SCALE.
 */
export function computeMissileNoseOffset(def: MissileDefinition): number {
  const bodyLength = Math.max(2.6, def.aerodynamics.lengthMeters)
  return bodyLength * 0.5 * MISSILE_VISUAL_SCALE
}

/**
 * Modular procedural 3D missile mesh factory.
 *
 * Local coordinate convention (matching aircraft):
 *  - Nose points along -Z
 *  - Dorsal up is +Y
 *  - Right fin is +X
 *  - Exhaust nozzle is at +Z
 *
 * Includes a multi-layered motor exhaust plume that is visible ONLY while
 * `motorStatus === 'BOOST'` or `motorStatus === 'SUSTAIN'` and extinguishes
 * immediately upon burnout (`COASTING` / `EXPIRED`).
 */
export function createProceduralMissileMesh(def: MissileDefinition): MissileVisualModel {
  const root = new THREE.Group()
  root.name = `MissileMesh_${def.id}`

  // Tactical visual scale so the missile is clearly readable at km engagement ranges
  const visualScale = MISSILE_VISUAL_SCALE
  const noseOffsetMeters = computeMissileNoseOffset(def)
  const bodyMesh = new THREE.Group()
  bodyMesh.scale.setScalar(visualScale)
  root.add(bodyMesh)

  const disposables: { dispose(): void }[] = []

  const bodyLength = Math.max(2.6, def.aerodynamics.lengthMeters)
  const bodyRadius = Math.max(0.11, def.aerodynamics.caliberMeters * 0.9)
  const noseLength = bodyLength * 0.24
  const cylLength = bodyLength * 0.76

  const bodyMat = new THREE.MeshStandardMaterial({
    color: '#e2e8f0',
    roughness: 0.35,
    metalness: 0.45
  })
  const accentMat = new THREE.MeshStandardMaterial({
    color: def.visualColor,
    emissive: def.visualColor,
    emissiveIntensity: 0.28,
    roughness: 0.3,
    metalness: 0.5
  })
  const finMat = new THREE.MeshStandardMaterial({
    color: '#334155',
    roughness: 0.45,
    metalness: 0.6
  })
  const plumeOuterMat = new THREE.MeshBasicMaterial({
    color: def.exhaustColor,
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
    blending: THREE.AdditiveBlending
  })
  const plumeCoreMat = new THREE.MeshBasicMaterial({
    color: '#fff7ed',
    transparent: true,
    opacity: 0.95,
    depthWrite: false,
    blending: THREE.AdditiveBlending
  })

  disposables.push(bodyMat, accentMat, finMat, plumeOuterMat, plumeCoreMat)

  // 1. Cylindrical fuselage centered along Z
  const cylGeo = new THREE.CylinderGeometry(bodyRadius, bodyRadius, cylLength, 16)
  cylGeo.rotateX(Math.PI / 2)
  cylGeo.translate(0, 0, noseLength * 0.5)
  disposables.push(cylGeo)
  bodyMesh.add(new THREE.Mesh(cylGeo, bodyMat))

  // 2. Nose cone pointing forward (-Z)
  const noseGeo = new THREE.ConeGeometry(bodyRadius, noseLength, 16)
  noseGeo.rotateX(-Math.PI / 2)
  noseGeo.translate(0, 0, -(cylLength * 0.5))
  disposables.push(noseGeo)
  bodyMesh.add(new THREE.Mesh(noseGeo, accentMat))

  // 3. Tactical identification band around mid-body
  const bandGeo = new THREE.CylinderGeometry(bodyRadius * 1.03, bodyRadius * 1.03, bodyLength * 0.1, 16)
  bandGeo.rotateX(Math.PI / 2)
  bandGeo.translate(0, 0, -bodyLength * 0.08)
  disposables.push(bandGeo)
  bodyMesh.add(new THREE.Mesh(bandGeo, accentMat))

  // 4. Cruciform forward control fins & rear stabilizer fins
  const fwdFinSpan = bodyRadius * 4.4
  const fwdFinChord = bodyLength * 0.14
  const fwdFinGeo = new THREE.BoxGeometry(fwdFinSpan, bodyRadius * 0.18, fwdFinChord)
  disposables.push(fwdFinGeo)

  const fwdFinH = new THREE.Mesh(fwdFinGeo, finMat)
  fwdFinH.position.set(0, 0, -bodyLength * 0.16)
  const fwdFinV = new THREE.Mesh(fwdFinGeo, finMat)
  fwdFinV.rotation.z = Math.PI / 2
  fwdFinV.position.set(0, 0, -bodyLength * 0.16)
  bodyMesh.add(fwdFinH, fwdFinV)

  const rearFinSpan = bodyRadius * 6.0
  const rearFinChord = bodyLength * 0.22
  const rearFinGeo = new THREE.BoxGeometry(rearFinSpan, bodyRadius * 0.2, rearFinChord)
  disposables.push(rearFinGeo)

  const rearZ = cylLength * 0.5 + noseLength * 0.5 - rearFinChord * 0.55
  const rearFinH = new THREE.Mesh(rearFinGeo, finMat)
  rearFinH.position.set(0, 0, rearZ)
  const rearFinV = new THREE.Mesh(rearFinGeo, finMat)
  rearFinV.rotation.z = Math.PI / 2
  rearFinV.position.set(0, 0, rearZ)
  bodyMesh.add(rearFinH, rearFinV)

  // 5. Motor exhaust plume group at tail (+Z)
  const nozzleZ = cylLength * 0.5 + noseLength * 0.5
  const exhaustGroup = new THREE.Group()
  exhaustGroup.name = 'MissileExhaustPlume'
  exhaustGroup.position.set(0, 0, nozzleZ)
  exhaustGroup.visible = false
  bodyMesh.add(exhaustGroup)

  const outerPlumeLen = bodyLength * 1.45
  const outerPlumeGeo = new THREE.ConeGeometry(bodyRadius * 2.1, outerPlumeLen, 14)
  outerPlumeGeo.rotateX(Math.PI / 2)
  outerPlumeGeo.translate(0, 0, outerPlumeLen * 0.5)
  disposables.push(outerPlumeGeo)
  const outerPlumeMesh = new THREE.Mesh(outerPlumeGeo, plumeOuterMat)
  exhaustGroup.add(outerPlumeMesh)

  const corePlumeLen = bodyLength * 0.85
  const corePlumeGeo = new THREE.ConeGeometry(bodyRadius * 1.15, corePlumeLen, 12)
  corePlumeGeo.rotateX(Math.PI / 2)
  corePlumeGeo.translate(0, 0, corePlumeLen * 0.45)
  disposables.push(corePlumeGeo)
  const corePlumeMesh = new THREE.Mesh(corePlumeGeo, plumeCoreMat)
  exhaustGroup.add(corePlumeMesh)

  return {
    object: root,
    noseOffsetMeters,
    updateVisuals(simTime: number, motorStatus: MissileMotorStatus): void {
      const isPowered = motorStatus === 'BOOST' || motorStatus === 'SUSTAIN'
      exhaustGroup.visible = isPowered
      if (!isPowered) return

      const baseScale = motorStatus === 'BOOST' ? 1.18 : 0.72
      const flicker = 1.0 + 0.09 * Math.sin(simTime * 58.0) + 0.05 * Math.cos(simTime * 93.0)
      exhaustGroup.scale.set(
        baseScale * (0.94 + 0.06 * flicker),
        baseScale * (0.94 + 0.06 * flicker),
        baseScale * flicker
      )
      plumeOuterMat.opacity = motorStatus === 'BOOST' ? 0.88 : 0.65
    },
    dispose(): void {
      for (const d of disposables) d.dispose()
    }
  }
}

