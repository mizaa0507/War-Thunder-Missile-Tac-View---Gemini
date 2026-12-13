import * as THREE from 'three'
import type { AircraftDefinition } from './types'

/**
 * Modular interface for an aircraft 3D visual representation.
 * A future GLTFLoader-backed factory can return this exact shape
 * without touching simulation, scene management, or camera code.
 */
export interface AircraftVisualModel {
  readonly object: THREE.Group
  /** Optional hook called every rendered frame (e.g. for afterburner pulse). */
  updateVisuals?(simTime: number, selected: boolean): void
  dispose(): void
}

export type AircraftModelFactory = (def: AircraftDefinition) => AircraftVisualModel

/**
 * Procedural Three.js fighter jet builder.
 *
 * Local coordinate convention:
 *   -Z = Nose forward
 *   +Y = Dorsal up
 *   +X = Starboard (right) wing
 *
 * Components included:
 *   1. Fuselage (radome nose cone, forebody, central spine, side intakes, twin engine nacelles, bubble canopy, exhaust nozzles)
 *   2. Main wings (swept trapezoidal planform + wingtip rails)
 *   3. Horizontal stabilizers / elevators (swept aft tailplanes)
 *   4. Vertical tails (twin canted swept vertical fins with team-colored rudder tips)
 */
export const createProceduralFighterMesh: AircraftModelFactory = (def: AircraftDefinition): AircraftVisualModel => {
  const root = new THREE.Group()
  root.name = `FighterModel_${def.id}`

  // Scale factor: 1.8x real-world (~32 m length) so the airframe has strong presence in both close chase and tactical views.
  const airframe = new THREE.Group()
  airframe.scale.setScalar(1.8)
  root.add(airframe)

  const disposables: { dispose(): void }[] = []
  const track = <T extends { dispose(): void }>(item: T): T => {
    disposables.push(item)
    return item
  }

  const primary = new THREE.Color(def.primaryColor)
  const accent = new THREE.Color(def.accentColor)
  const darkHull = primary.clone().multiplyScalar(0.42).lerp(new THREE.Color('#16202e'), 0.45)

  const bodyMat = track(
    new THREE.MeshStandardMaterial({
      color: primary,
      emissive: primary,
      emissiveIntensity: 0.18,
      roughness: 0.38,
      metalness: 0.45
    })
  )

  const trimMat = track(
    new THREE.MeshStandardMaterial({
      color: accent,
      emissive: accent,
      emissiveIntensity: 0.35,
      roughness: 0.3,
      metalness: 0.5
    })
  )

  const underbellyMat = track(
    new THREE.MeshStandardMaterial({
      color: darkHull,
      emissive: primary,
      emissiveIntensity: 0.08,
      roughness: 0.5,
      metalness: 0.4
    })
  )

  const radomeMat = track(
    new THREE.MeshStandardMaterial({
      color: '#1b2432',
      roughness: 0.35,
      metalness: 0.6
    })
  )

  const canopyMat = track(
    new THREE.MeshStandardMaterial({
      color: '#bfe6ff',
      emissive: accent,
      emissiveIntensity: 0.25,
      roughness: 0.12,
      metalness: 0.85,
      transparent: true,
      opacity: 0.82
    })
  )

  const nozzleMat = track(
    new THREE.MeshStandardMaterial({
      color: '#1c2026',
      roughness: 0.4,
      metalness: 0.85
    })
  )

  const burnerMat = track(
    new THREE.MeshBasicMaterial({
      color: def.team === 'blue' ? '#6be8ff' : '#ff9f43'
    })
  )

  // ---------------------------------------------------------------- 1. Fuselage
  const fuselageGroup = new THREE.Group()
  fuselageGroup.name = 'Fuselage'

  // Pointed nose cone (radome) from z = -9.5 to z = -5.5
  const noseGeo = track(new THREE.ConeGeometry(0.72, 4.0, 20))
  noseGeo.rotateX(-Math.PI / 2) // tip points toward -Z
  const noseMesh = new THREE.Mesh(noseGeo, radomeMat)
  noseMesh.position.set(0, -0.05, -7.5)
  fuselageGroup.add(noseMesh)

  // Fore-fuselage tapered section from z = -5.5 to z = -1.0
  const foreGeo = track(new THREE.CylinderGeometry(0.72, 1.15, 4.5, 20))
  foreGeo.rotateX(-Math.PI / 2)
  foreGeo.scale(1.15, 0.78, 1)
  const foreMesh = new THREE.Mesh(foreGeo, bodyMat)
  foreMesh.position.set(0, 0, -3.25)
  fuselageGroup.add(foreMesh)

  // Main center fuselage spine from z = -1.5 to z = +6.5
  const spineGeo = track(new THREE.BoxGeometry(2.4, 1.1, 8.0))
  const spineMesh = new THREE.Mesh(spineGeo, bodyMat)
  spineMesh.position.set(0, 0.05, 2.5)
  fuselageGroup.add(spineMesh)

  // Dorsal spine ridge
  const dorsalGeo = track(new THREE.CylinderGeometry(0.35, 0.65, 7.2, 12))
  dorsalGeo.rotateX(-Math.PI / 2)
  dorsalGeo.scale(1.1, 0.75, 1)
  const dorsalMesh = new THREE.Mesh(dorsalGeo, trimMat)
  dorsalMesh.position.set(0, 0.58, 1.8)
  fuselageGroup.add(dorsalMesh)

  // Bubble cockpit canopy
  const canopyGeo = track(new THREE.SphereGeometry(0.78, 20, 14))
  canopyGeo.scale(0.82, 0.68, 2.5)
  const canopyMesh = new THREE.Mesh(canopyGeo, canopyMat)
  canopyMesh.position.set(0, 0.62, -2.6)
  fuselageGroup.add(canopyMesh)

  // Side air intakes + twin engine nacelles (left & right)
  const intakeGeo = track(new THREE.BoxGeometry(0.85, 0.82, 6.2))
  const nacelleGeo = track(new THREE.CylinderGeometry(0.58, 0.66, 7.2, 16))
  nacelleGeo.rotateX(-Math.PI / 2)
  const nozzleGeo = track(new THREE.CylinderGeometry(0.46, 0.58, 1.2, 16))
  nozzleGeo.rotateX(-Math.PI / 2)
  const burnerGeo = track(new THREE.ConeGeometry(0.42, 2.2, 16))
  burnerGeo.rotateX(Math.PI / 2) // plume points aft (+Z)

  const burnerMeshes: THREE.Mesh[] = []
  for (const side of [-1, 1] as const) {
    const intake = new THREE.Mesh(intakeGeo, underbellyMat)
    intake.position.set(side * 1.35, -0.18, 1.2)
    fuselageGroup.add(intake)

    const nacelle = new THREE.Mesh(nacelleGeo, bodyMat)
    nacelle.position.set(side * 0.72, 0.0, 3.4)
    fuselageGroup.add(nacelle)

    const nozzle = new THREE.Mesh(nozzleGeo, nozzleMat)
    nozzle.position.set(side * 0.72, 0.0, 7.4)
    fuselageGroup.add(nozzle)

    const burner = new THREE.Mesh(burnerGeo, burnerMat)
    burner.position.set(side * 0.72, 0.0, 8.7)
    burnerMeshes.push(burner)
    fuselageGroup.add(burner)
  }

  airframe.add(fuselageGroup)

  // ---------------------------------------------------------------- 2. Main Wings
  const wingsGroup = new THREE.Group()
  wingsGroup.name = 'Wings'

  const wingShape = new THREE.Shape()
  // Right wing planform in (x = span, y = -z forward/aft)
  wingShape.moveTo(1.1, 1.8) // leading edge root (z = -1.8)
  wingShape.lineTo(7.4, -3.2) // swept leading edge to wingtip (z = +3.2)
  wingShape.lineTo(7.4, -4.8) // wingtip chord (z = +4.8)
  wingShape.lineTo(1.1, -4.4) // trailing edge root (z = +4.4)
  wingShape.closePath()

  const wingExtrude: THREE.ExtrudeGeometryOptions = {
    depth: 0.16,
    bevelEnabled: true,
    bevelThickness: 0.04,
    bevelSize: 0.06,
    bevelSegments: 2
  }

  const rightWingGeo = track(new THREE.ExtrudeGeometry(wingShape, wingExtrude))
  rightWingGeo.rotateX(-Math.PI / 2)
  const rightWing = new THREE.Mesh(rightWingGeo, bodyMat)
  rightWing.position.y = -0.06
  wingsGroup.add(rightWing)

  const leftWingGeo = rightWingGeo.clone()
  track(leftWingGeo)
  leftWingGeo.scale(-1, 1, 1)
  computeFlippedNormals(leftWingGeo)
  const leftWing = new THREE.Mesh(leftWingGeo, bodyMat)
  leftWing.position.y = -0.06
  wingsGroup.add(leftWing)

  // Wingtip rails (accent trim)
  const railGeo = track(new THREE.CylinderGeometry(0.09, 0.09, 2.6, 10))
  railGeo.rotateX(-Math.PI / 2)
  for (const side of [-1, 1] as const) {
    const rail = new THREE.Mesh(railGeo, trimMat)
    rail.position.set(side * 7.45, 0.02, 3.9)
    wingsGroup.add(rail)
  }

  airframe.add(wingsGroup)

  // ---------------------------------------------------------------- 3. Horizontal Stabilizers
  const stabilizersGroup = new THREE.Group()
  stabilizersGroup.name = 'Stabilizers'

  const stabShape = new THREE.Shape()
  stabShape.moveTo(1.0, -4.8) // root leading edge (z = +4.8)
  stabShape.lineTo(4.2, -6.8) // tip leading edge (z = +6.8)
  stabShape.lineTo(4.2, -7.8) // tip trailing edge (z = +7.8)
  stabShape.lineTo(1.0, -7.3) // root trailing edge (z = +7.3)
  stabShape.closePath()

  const stabExtrude: THREE.ExtrudeGeometryOptions = {
    depth: 0.12,
    bevelEnabled: true,
    bevelThickness: 0.03,
    bevelSize: 0.04,
    bevelSegments: 2
  }

  const rightStabGeo = track(new THREE.ExtrudeGeometry(stabShape, stabExtrude))
  rightStabGeo.rotateX(-Math.PI / 2)
  const rightStab = new THREE.Mesh(rightStabGeo, underbellyMat)
  rightStab.position.y = -0.08
  stabilizersGroup.add(rightStab)

  const leftStabGeo = rightStabGeo.clone()
  track(leftStabGeo)
  leftStabGeo.scale(-1, 1, 1)
  computeFlippedNormals(leftStabGeo)
  const leftStab = new THREE.Mesh(leftStabGeo, underbellyMat)
  leftStab.position.y = -0.08
  stabilizersGroup.add(leftStab)

  airframe.add(stabilizersGroup)

  // ---------------------------------------------------------------- 4. Vertical Tails (Twin Fins)
  const tailsGroup = new THREE.Group()
  tailsGroup.name = 'VerticalTails'

  // Profile in (x = z aft, y = height) then rotated into YZ plane
  const tailShape = new THREE.Shape()
  tailShape.moveTo(3.6, 0.3) // base leading edge
  tailShape.lineTo(6.3, 3.1) // swept fin leading edge up to tip
  tailShape.lineTo(7.5, 3.1) // fin tip chord
  tailShape.lineTo(7.2, 0.3) // rudder trailing edge
  tailShape.closePath()

  const tailGeo = track(
    new THREE.ExtrudeGeometry(tailShape, {
      depth: 0.12,
      bevelEnabled: true,
      bevelThickness: 0.03,
      bevelSize: 0.03,
      bevelSegments: 2
    })
  )
  // Rotate so shape X maps to +Z and shape Y maps to +Y
  tailGeo.rotateY(-Math.PI / 2)

  // Accent fin cap at the top of each vertical tail
  const capGeo = track(new THREE.BoxGeometry(0.18, 0.32, 1.25))

  for (const side of [-1, 1] as const) {
    const finPivot = new THREE.Group()
    finPivot.position.set(side * 0.95, 0.1, 0)
    finPivot.rotation.z = -side * 0.22 // outward cant (~12.6 deg)

    const finMesh = new THREE.Mesh(tailGeo, bodyMat)
    finPivot.add(finMesh)

    const capMesh = new THREE.Mesh(capGeo, trimMat)
    capMesh.position.set(0.06, 3.05, 6.9)
    finPivot.add(capMesh)

    tailsGroup.add(finPivot)
  }

  airframe.add(tailsGroup)

  return {
    object: root,
    updateVisuals(simTime: number, selected: boolean): void {
      bodyMat.emissiveIntensity = selected ? 0.32 : 0.16
      const pulse = 0.92 + 0.14 * Math.sin(simTime * 28)
      for (const b of burnerMeshes) {
        b.scale.set(1, 1, pulse)
      }
    },
    dispose(): void {
      for (const d of disposables) d.dispose()
    }
  }
}

/** Fix winding order after mirroring a BufferGeometry along one axis. */
function computeFlippedNormals(geo: THREE.BufferGeometry): void {
  const pos = geo.getAttribute('position')
  if (geo.index) {
    const idx = geo.index.array
    for (let i = 0; i < idx.length; i += 3) {
      const tmp = idx[i]
      idx[i] = idx[i + 2]
      idx[i + 2] = tmp
    }
    geo.index.needsUpdate = true
  } else if (pos) {
    for (let i = 0; i < pos.count; i += 3) {
      for (let c = 0; c < 3; c++) {
        const a = pos.array[i * 3 + c]
        pos.array[i * 3 + c] = pos.array[(i + 2) * 3 + c]
        pos.array[(i + 2) * 3 + c] = a
      }
    }
    pos.needsUpdate = true
  }
  geo.computeVertexNormals()
}

