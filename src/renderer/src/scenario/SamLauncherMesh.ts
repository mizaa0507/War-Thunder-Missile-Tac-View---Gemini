import * as THREE from 'three'
import type { SamPlatformDefinition } from './types'

/**
 * Modular interface for a ground-based SAM launcher 3D visual representation.
 * Detailed GLTF models can replace the procedural placeholder later via {@link SamLauncherModelFactory}.
 */
export interface SamLauncherVisualModel {
  readonly object: THREE.Group
  /** Optional per-frame visual update (e.g. rotating radar dish or aiming turret azimuth). */
  updateVisuals?(simTime: number, targetAzimuthRad: number): void
  dispose(): void
}

export type SamLauncherModelFactory = (platform: SamPlatformDefinition) => SamLauncherVisualModel

/**
 * Procedural 3D ground-based SAM launcher placeholder builder.
 *
 * Local coordinate convention:
 *   Origin (0, 0, 0) rests on the ground plane (y = 0)
 *   -Z = Front of vehicle / default launch direction (North)
 *   +Y = Up
 *   +X = Right
 */
export const createProceduralSamLauncherMesh: SamLauncherModelFactory = (
  platform: SamPlatformDefinition
): SamLauncherVisualModel => {
  const root = new THREE.Group()
  root.name = `SamLauncherModel_${platform.id}`

  // Scale for clear visibility in tactical and close-up views
  const vehicle = new THREE.Group()
  vehicle.scale.setScalar(2.2)
  root.add(vehicle)

  const disposables: { dispose(): void }[] = []
  const track = <T extends { dispose(): void }>(item: T): T => {
    disposables.push(item)
    return item
  }

  const primary = new THREE.Color(platform.primaryColor)
  const accent = new THREE.Color(platform.accentColor)
  const chassisColor = new THREE.Color('#1c2838').lerp(primary, 0.22)

  const hullMat = track(
    new THREE.MeshStandardMaterial({
      color: chassisColor,
      emissive: primary,
      emissiveIntensity: 0.14,
      roughness: 0.55,
      metalness: 0.4
    })
  )

  const canisterMat = track(
    new THREE.MeshStandardMaterial({
      color: primary,
      emissive: primary,
      emissiveIntensity: 0.22,
      roughness: 0.38,
      metalness: 0.48
    })
  )

  const accentMat = track(
    new THREE.MeshStandardMaterial({
      color: accent,
      emissive: accent,
      emissiveIntensity: 0.4,
      roughness: 0.28,
      metalness: 0.6
    })
  )

  const darkMat = track(
    new THREE.MeshStandardMaterial({
      color: '#11161f',
      roughness: 0.75,
      metalness: 0.3
    })
  )

  // 1. Tactical emplacement pad on the ground
  const padGeo = track(new THREE.CylinderGeometry(8.5, 9.2, 0.35, 32))
  const padMesh = new THREE.Mesh(padGeo, darkMat)
  padMesh.position.y = 0.18
  vehicle.add(padMesh)

  // 2. 8x8 TEL truck flatbed & armored cab (aligned along Z, cab toward -Z)
  const chassisGroup = new THREE.Group()
  chassisGroup.name = 'Chassis'

  const bedGeo = track(new THREE.BoxGeometry(3.2, 0.9, 11.6))
  const bedMesh = new THREE.Mesh(bedGeo, hullMat)
  bedMesh.position.set(0, 1.35, 0.4)
  chassisGroup.add(bedMesh)

  const cabGeo = track(new THREE.BoxGeometry(3.1, 2.2, 3.0))
  const cabMesh = new THREE.Mesh(cabGeo, hullMat)
  cabMesh.position.set(0, 2.4, -3.8)
  chassisGroup.add(cabMesh)

  const windshieldGeo = track(new THREE.BoxGeometry(2.6, 0.75, 0.18))
  const windshieldMesh = new THREE.Mesh(windshieldGeo, accentMat)
  windshieldMesh.position.set(0, 2.85, -5.28)
  chassisGroup.add(windshieldMesh)

  // 4 axles (8 wheels) + 4 deployed stabilizer outrigger jacks
  const wheelGeo = track(new THREE.CylinderGeometry(0.68, 0.68, 0.55, 18))
  wheelGeo.rotateZ(Math.PI / 2)
  const axleZ = [-4.0, -1.8, 1.8, 4.2]
  for (const z of axleZ) {
    for (const side of [-1, 1] as const) {
      const wheel = new THREE.Mesh(wheelGeo, darkMat)
      wheel.position.set(side * 1.75, 0.85, z)
      chassisGroup.add(wheel)
    }
  }

  const outriggerGeo = track(new THREE.BoxGeometry(2.2, 0.3, 0.45))
  const footGeo = track(new THREE.CylinderGeometry(0.45, 0.55, 0.5, 12))
  for (const z of [-2.6, 4.6]) {
    for (const side of [-1, 1] as const) {
      const arm = new THREE.Mesh(outriggerGeo, hullMat)
      arm.position.set(side * 2.4, 0.65, z)
      chassisGroup.add(arm)

      const foot = new THREE.Mesh(footGeo, accentMat)
      foot.position.set(side * 3.3, 0.42, z)
      chassisGroup.add(foot)
    }
  }

  vehicle.add(chassisGroup)

  // 3. Turret pedestal & elevated missile canister pack
  const turretPivot = new THREE.Group()
  turretPivot.name = 'TurretAzimuth'
  turretPivot.position.set(0, 1.8, 2.1)
  vehicle.add(turretPivot)

  const baseRingGeo = track(new THREE.CylinderGeometry(1.45, 1.6, 0.7, 24))
  const baseRing = new THREE.Mesh(baseRingGeo, darkMat)
  baseRing.position.y = 0.35
  turretPivot.add(baseRing)

  const elevationPivot = new THREE.Group()
  elevationPivot.name = 'CanisterRack'
  elevationPivot.position.set(0, 1.1, 0)
  // Elevate canister tubes upward toward -Z (forward)
  elevationPivot.rotation.x = THREE.MathUtils.degToRad(platform.elevationDeg)
  turretPivot.add(elevationPivot)

  const cols = platform.canisterCount >= 6 ? Math.ceil(platform.canisterCount / 2) : 2
  const rows = platform.canisterCount >= 4 ? 2 : 1
  const tubeLength = 5.4
  const tubeGeo = track(new THREE.BoxGeometry(0.68, 0.68, tubeLength))
  const capGeo = track(new THREE.BoxGeometry(0.72, 0.72, 0.22))

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = (c - (cols - 1) * 0.5) * 0.82
      const y = r * 0.82 + 0.45
      const tube = new THREE.Mesh(tubeGeo, canisterMat)
      tube.position.set(x, y, -1.2)
      elevationPivot.add(tube)

      const frontCap = new THREE.Mesh(capGeo, accentMat)
      frontCap.position.set(x, y, -1.2 - tubeLength * 0.5)
      elevationPivot.add(frontCap)
    }
  }

  // 4. Mast-mounted acquisition radar dish (rotates with simulation time)
  const radarMast = new THREE.Group()
  radarMast.position.set(0, 3.5, -2.5)
  vehicle.add(radarMast)

  const mastPostGeo = track(new THREE.CylinderGeometry(0.18, 0.22, 1.8, 12))
  const mastPost = new THREE.Mesh(mastPostGeo, darkMat)
  mastPost.position.y = 0.9
  radarMast.add(mastPost)

  const radarDish = new THREE.Group()
  radarDish.position.y = 1.9
  const dishGeo = track(new THREE.BoxGeometry(1.9, 0.75, 0.28))
  const dishMesh = new THREE.Mesh(dishGeo, accentMat)
  radarDish.add(dishMesh)
  radarMast.add(radarDish)

  return {
    object: root,
    updateVisuals(simTime: number, targetAzimuthRad: number): void {
      turretPivot.rotation.y = -targetAzimuthRad
      radarDish.rotation.y = -simTime * 3.2
    },
    dispose(): void {
      for (const d of disposables) d.dispose()
    }
  }
}

