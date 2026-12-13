import type { Vec3 } from '../aircraft/types'
import type { SamPlatformId } from '../scenario/types'
import type {
  MissileCategory,
  MissileCategoryGroupId,
  MissileCategoryGroupMetadata,
  MissileDefinition,
  MissileGuidanceClassification,
  MissileGuidanceMechanism,
  MissileId,
  ParameterSourceKind,
  ParameterSourceMetadata,
  PropulsionStageDefinition
} from './types'
import {
  DEFAULT_MISSILE_ID_BY_GROUP,
  WORKBOOK_CATALOG_METADATA,
  WORKBOOK_MISSILE_CATALOG
} from './workbookCatalog.generated'
import { MISSILE_CATEGORY_GROUPS } from './workbookParser'

export { DEFAULT_MISSILE_ID_BY_GROUP, MISSILE_CATEGORY_GROUPS, WORKBOOK_CATALOG_METADATA }

/**
 * Authoritative report on external Guided Weaponry Spreadsheet integration (Phase 4B).
 */
export const SPREADSHEET_AVAILABILITY_REPORT = {
  spreadsheetFoundInWorkspace: true,
  workbookFileName: WORKBOOK_CATALOG_METADATA.workbookFileName,
  workbookPath: WORKBOOK_CATALOG_METADATA.workbookPath,
  workbookRevision: WORKBOOK_CATALOG_METADATA.workbookRevision,
  totalImportedMissiles: WORKBOOK_CATALOG_METADATA.totalMissiles,
  aamCount: WORKBOOK_CATALOG_METADATA.aamCount,
  samCount: WORKBOOK_CATALOG_METADATA.samCount,
  countsByWorksheet: WORKBOOK_CATALOG_METADATA.countsByWorksheet,
  duplicateDisplayNamesPreserved: WORKBOOK_CATALOG_METADATA.duplicateDisplayNamesPreserved,
  note: 'Authoritative Guided Weaponry Data - Hono.xlsx integrated. All 198 eligible AAM (138) and SAM (60) missile profiles imported across 11 worksheets.',
  supportedSpreadsheetColumns: [
    'Name:',
    'Mass: [kg]',
    'Fuel mass of first stage: [kg]',
    'Fuel mass of second stage: [kg]',
    'Calibre: [mm]',
    'Length: [m]',
    'Force of first stage: [N]',
    'Burn time of first stage: [s]',
    'First stage start delay: [s]',
    'Force of second stage: [N]',
    'Burn time of second stage: [s]',
    'Drag coefficient multiplier',
    'Guidance duration: [s]',
    'Flight range limit: [km]',
    'Start speed: [m/s]',
    'Maximum speed: [m/s]',
    'Maximum G-load: [G]'
  ]
} as const

export interface WarThunderSpreadsheetMissileRow {
  readonly id: MissileId
  readonly name: string
  readonly shortName: string
  readonly category: MissileCategory
  readonly guidanceClassification: MissileGuidanceClassification
  readonly defaultSamPlatformId?: SamPlatformId
  /** Spreadsheet: `Mass [kg]` */
  readonly massLaunchKg: number
  /** Spreadsheet: `Mass at end of booster burn [kg]` */
  readonly massEndBoosterKg: number
  /** Spreadsheet: `Mass at end of sustainer burn [kg]` (omit or equal to massEndBoosterKg for single-stage) */
  readonly massEndSustainerKg?: number
  /** Spreadsheet: `Caliber [m]` */
  readonly caliberMeters: number
  /** Spreadsheet: `Length [m]` */
  readonly lengthMeters: number
  /** Spreadsheet: `Start delay [s]` (motor ignition delay after release) */
  readonly ignitionDelaySec: number
  /** Spreadsheet: `Force exerted by booster [N]` */
  readonly boosterForceN: number
  /** Spreadsheet: `Burn time of booster [s]` */
  readonly boosterBurnTimeSec: number
  /** Spreadsheet: `Force exerted by sustainer [N]` (0 or omitted for single-stage) */
  readonly sustainerForceN?: number
  /** Spreadsheet: `Burn time of sustainer [s]` (0 or omitted for single-stage) */
  readonly sustainerBurnTimeSec?: number
  /** Spreadsheet: `Drag coefficient multiplier (CxK)` */
  readonly dragCoefficientMultiplier: number
  /** Subsonic baseline zero-lift drag coefficient Cd0 (temporary aerodynamic calibration). */
  readonly baseZeroLiftCd?: number
  /** Spreadsheet: `Guidance time [s]` / max flight time */
  readonly maxFlightTimeSec: number
  /** Spreadsheet: `Max speed [m/s]` (reference validation value, not a constant speed) */
  readonly referenceMaxSpeedMps?: number
  readonly localLaunchOffset?: Readonly<Vec3>
  readonly samLaunchElevationDeg?: number
  readonly visualColor?: string
  readonly exhaustColor?: string
  /** Set to 'imported-spreadsheet' when populated from an actual spreadsheet row. */
  readonly sourceKind?: ParameterSourceKind
}

/**
 * Builds a validated `MissileDefinition` from a spreadsheet-structured parameter row,
 * automatically deriving stage propellant masses and recording per-parameter provenance.
 */
export function createMissileDefinitionFromSpreadsheetRow(
  row: WarThunderSpreadsheetMissileRow
): MissileDefinition {
  const kind: ParameterSourceKind = row.sourceKind ?? 'temporary-simulation-assumption'
  const boosterPropellantKg = Math.max(0, row.massLaunchKg - row.massEndBoosterKg)
  const hasSustainer =
    (row.sustainerBurnTimeSec ?? 0) > 0 &&
    (row.sustainerForceN ?? 0) > 0 &&
    row.massEndSustainerKg !== undefined
  const sustainerPropellantKg = hasSustainer
    ? Math.max(0, row.massEndBoosterKg - (row.massEndSustainerKg ?? row.massEndBoosterKg))
    : 0
  const totalPropellantKg = boosterPropellantKg + sustainerPropellantKg
  const dryMassKg = Math.max(1, row.massLaunchKg - totalPropellantKg)

  const stages: PropulsionStageDefinition[] = [
    {
      stageIndex: 0,
      name: 'BOOST',
      thrustNewtons: row.boosterForceN,
      burnDurationSec: row.boosterBurnTimeSec,
      propellantMassKg: boosterPropellantKg
    }
  ]

  if (hasSustainer) {
    stages.push({
      stageIndex: 1,
      name: 'SUSTAIN',
      thrustNewtons: row.sustainerForceN!,
      burnDurationSec: row.sustainerBurnTimeSec!,
      propellantMassKg: sustainerPropellantKg
    })
  }

  const parameterSources: Record<string, ParameterSourceMetadata> = {
    initialMassKg: {
      kind,
      sourceField: 'Mass [kg]',
      note:
        kind === 'imported-spreadsheet'
          ? 'Imported from Mass [kg]'
          : 'Temporary simulation assumption (spreadsheet not present in workspace)'
    },
    propellantMassKg: {
      kind: 'derived',
      sourceField: 'Mass [kg] - Mass at end of burn [kg]',
      note: 'Derived as initialMassKg minus final burnout dryMassKg'
    },
    dryMassKg: {
      kind,
      sourceField: hasSustainer
        ? 'Mass at end of sustainer burn [kg]'
        : 'Mass at end of booster burn [kg]',
      note:
        kind === 'imported-spreadsheet'
          ? 'Imported burnout mass'
          : 'Temporary simulation assumption for burnout mass'
    },
    ignitionDelaySec: {
      kind,
      sourceField: 'Start delay [s]',
      note: 'Time between rail/canister separation and booster ignition'
    },
    stages: {
      kind,
      sourceField: 'Force exerted by booster/sustainer [N], Burn time [s]',
      note: hasSustainer
        ? 'Two-stage boost + sustain propulsion profile'
        : 'Single-stage boost propulsion profile'
    },
    aerodynamics: {
      kind: 'temporary-simulation-assumption',
      sourceField: 'Caliber [m], Drag coefficient multiplier (CxK)',
      note: 'Reference area derived from caliber; baseZeroLiftCd * CxK * MachWaveProfile(M) used as configurable aerodynamic drag approximation'
    },
    maxFlightTimeSec: {
      kind,
      sourceField: 'Guidance time [s]',
      note: 'Maximum permitted flight time before MISSILE_EXPIRED'
    }
  }

  return {
    id: row.id,
    name: row.name,
    shortName: row.shortName,
    category: row.category,
    guidanceClassification: row.guidanceClassification,
    defaultSamPlatformId: row.defaultSamPlatformId,
    initialMassKg: row.massLaunchKg,
    propellantMassKg: totalPropellantKg,
    dryMassKg,
    ignitionDelaySec: row.ignitionDelaySec,
    stages,
    aerodynamics: {
      caliberMeters: row.caliberMeters,
      lengthMeters: row.lengthMeters,
      dragCoefficientMultiplier: row.dragCoefficientMultiplier,
      baseZeroLiftCd: row.baseZeroLiftCd ?? 0.34,
      enforceListedMaxSpeedCap: false
    },
    maxFlightTimeSec: row.maxFlightTimeSec,
    referenceMaxSpeedMps: row.referenceMaxSpeedMps,
    localLaunchOffset:
      row.localLaunchOffset ??
      (row.category === 'aam' ? { x: 2.3, y: -0.85, z: -0.4 } : { x: 0, y: 4.2, z: -2.2 }),
    samLaunchElevationDeg: row.samLaunchElevationDeg,
    visualColor: row.visualColor ?? (row.category === 'aam' ? '#fbbf24' : '#38bdf8'),
    exhaustColor: row.exhaustColor ?? '#ff922b',
    provenanceSummary:
      kind === 'imported-spreadsheet'
        ? 'Imported from Guided Weaponry Spreadsheet (aerodynamic Cd0 calibrated)'
        : 'Temporary Simulation Profile (ready for spreadsheet import)',
    parameterSources
  }
}

/**
 * Legacy Phase 4A test profiles retained by ID so existing Phase 4A unit tests continue passing unchanged.
 */
export const LEGACY_PHASE4A_TEST_DEFINITIONS: readonly MissileDefinition[] = [
  createMissileDefinitionFromSpreadsheetRow({
    id: 'aim-9l-test',
    name: 'AIM-9L Sidewinder (Test Profile)',
    shortName: 'AIM-9L (IR)',
    category: 'aam',
    guidanceClassification: 'IR',
    massLaunchKg: 85.3,
    massEndBoosterKg: 58.0,
    caliberMeters: 0.127,
    lengthMeters: 2.87,
    ignitionDelaySec: 0.25,
    boosterForceN: 17_200,
    boosterBurnTimeSec: 2.3,
    dragCoefficientMultiplier: 1.55,
    baseZeroLiftCd: 0.36,
    maxFlightTimeSec: 26.0,
    referenceMaxSpeedMps: 850,
    localLaunchOffset: { x: 2.3, y: -0.8, z: -0.4 },
    visualColor: '#fbbf24',
    exhaustColor: '#ff922b',
    sourceKind: 'temporary-simulation-assumption'
  }),
  createMissileDefinitionFromSpreadsheetRow({
    id: 'aim-7m-test',
    name: 'AIM-7M Sparrow (Test Profile)',
    shortName: 'AIM-7M (SARH)',
    category: 'aam',
    guidanceClassification: 'SARH',
    massLaunchKg: 231.0,
    massEndBoosterKg: 192.0,
    massEndSustainerKg: 168.0,
    caliberMeters: 0.203,
    lengthMeters: 3.66,
    ignitionDelaySec: 0.35,
    boosterForceN: 26_500,
    boosterBurnTimeSec: 2.8,
    sustainerForceN: 4_600,
    sustainerBurnTimeSec: 11.0,
    dragCoefficientMultiplier: 1.35,
    baseZeroLiftCd: 0.32,
    maxFlightTimeSec: 38.0,
    referenceMaxSpeedMps: 1_250,
    localLaunchOffset: { x: -1.8, y: -1.0, z: -0.2 },
    visualColor: '#f59e0b',
    exhaustColor: '#ff7b00',
    sourceKind: 'temporary-simulation-assumption'
  }),
  createMissileDefinitionFromSpreadsheetRow({
    id: 'aim-120b-test',
    name: 'AIM-120B AMRAAM (Test Profile)',
    shortName: 'AIM-120B (ARH)',
    category: 'aam',
    guidanceClassification: 'ARH',
    massLaunchKg: 157.0,
    massEndBoosterKg: 125.0,
    massEndSustainerKg: 107.0,
    caliberMeters: 0.178,
    lengthMeters: 3.66,
    ignitionDelaySec: 0.3,
    boosterForceN: 23_000,
    boosterBurnTimeSec: 3.2,
    sustainerForceN: 6_400,
    sustainerBurnTimeSec: 4.8,
    dragCoefficientMultiplier: 1.25,
    baseZeroLiftCd: 0.3,
    maxFlightTimeSec: 40.0,
    referenceMaxSpeedMps: 1_360,
    localLaunchOffset: { x: 2.3, y: -0.85, z: -0.3 },
    visualColor: '#fde047',
    exhaustColor: '#ffa94d',
    sourceKind: 'temporary-simulation-assumption'
  }),
  createMissileDefinitionFromSpreadsheetRow({
    id: 'python-5-sam-test',
    name: 'Python-5 SR-SAM (SPYDER Missile · Test Profile)',
    shortName: 'Python-5 (IR)',
    category: 'sam',
    guidanceClassification: 'IOG+IR',
    defaultSamPlatformId: 'spyder',
    massLaunchKg: 105.0,
    massEndBoosterKg: 80.0,
    massEndSustainerKg: 65.5,
    caliberMeters: 0.16,
    lengthMeters: 3.1,
    ignitionDelaySec: 0.15,
    boosterForceN: 25_500,
    boosterBurnTimeSec: 3.0,
    sustainerForceN: 7_600,
    sustainerBurnTimeSec: 4.5,
    dragCoefficientMultiplier: 1.4,
    baseZeroLiftCd: 0.33,
    maxFlightTimeSec: 30.0,
    referenceMaxSpeedMps: 1_150,
    localLaunchOffset: { x: 0, y: 4.2, z: -2.0 },
    samLaunchElevationDeg: 38,
    visualColor: '#38bdf8',
    exhaustColor: '#ff922b',
    sourceKind: 'temporary-simulation-assumption'
  }),
  createMissileDefinitionFromSpreadsheetRow({
    id: 'fb-10a-missile-test',
    name: 'FB-10A Intercept Missile (FB-10 · Test Profile)',
    shortName: 'FB-10A (IR)',
    category: 'sam',
    guidanceClassification: 'IOG+IR',
    defaultSamPlatformId: 'fb-10',
    massLaunchKg: 82.0,
    massEndBoosterKg: 53.0,
    caliberMeters: 0.15,
    lengthMeters: 2.75,
    ignitionDelaySec: 0.15,
    boosterForceN: 20_500,
    boosterBurnTimeSec: 3.6,
    dragCoefficientMultiplier: 1.45,
    baseZeroLiftCd: 0.34,
    maxFlightTimeSec: 24.0,
    referenceMaxSpeedMps: 980,
    localLaunchOffset: { x: 0, y: 4.1, z: -2.0 },
    samLaunchElevationDeg: 32,
    visualColor: '#60a5fa',
    exhaustColor: '#ff922b',
    sourceKind: 'temporary-simulation-assumption'
  }),
  createMissileDefinitionFromSpreadsheetRow({
    id: 'iris-t-sl-test',
    name: 'IRIS-T SL Missile (IRIS-T SLM · Test Profile)',
    shortName: 'IRIS-T SL (IR)',
    category: 'sam',
    guidanceClassification: 'IOG+IR',
    defaultSamPlatformId: 'iris-t-slm',
    massLaunchKg: 240.0,
    massEndBoosterKg: 188.0,
    massEndSustainerKg: 155.0,
    caliberMeters: 0.152,
    lengthMeters: 3.0,
    ignitionDelaySec: 0.2,
    boosterForceN: 32_500,
    boosterBurnTimeSec: 3.6,
    sustainerForceN: 9_600,
    sustainerBurnTimeSec: 6.4,
    dragCoefficientMultiplier: 1.28,
    baseZeroLiftCd: 0.31,
    maxFlightTimeSec: 36.0,
    referenceMaxSpeedMps: 1_050,
    localLaunchOffset: { x: 0, y: 4.6, z: -1.8 },
    samLaunchElevationDeg: 52,
    visualColor: '#22d3ee',
    exhaustColor: '#ffa94d',
    sourceKind: 'temporary-simulation-assumption'
  }),
  createMissileDefinitionFromSpreadsheetRow({
    id: 'amraam-sl-test',
    name: 'AIM-120B Surface-Launched (NASAMS · Test Profile)',
    shortName: 'AIM-120B-SL (ARH)',
    category: 'sam',
    guidanceClassification: 'IOG+ARH',
    defaultSamPlatformId: 'nasams',
    massLaunchKg: 157.0,
    massEndBoosterKg: 125.0,
    massEndSustainerKg: 107.0,
    caliberMeters: 0.178,
    lengthMeters: 3.66,
    ignitionDelaySec: 0.2,
    boosterForceN: 23_000,
    boosterBurnTimeSec: 3.2,
    sustainerForceN: 6_400,
    sustainerBurnTimeSec: 4.8,
    dragCoefficientMultiplier: 1.25,
    baseZeroLiftCd: 0.3,
    maxFlightTimeSec: 35.0,
    referenceMaxSpeedMps: 1_120,
    localLaunchOffset: { x: 0, y: 4.0, z: -2.2 },
    samLaunchElevationDeg: 30,
    visualColor: '#93c5fd',
    exhaustColor: '#ffa94d',
    sourceKind: 'temporary-simulation-assumption'
  })
] as const

/**
 * Authoritative 198-missile catalog imported from `Guided Weaponry Data - Hono.xlsx`
 * (138 AAM profiles across 5 worksheets + 60 SAM profiles across 6 worksheets).
 */
export const MISSILE_DEFINITIONS: readonly MissileDefinition[] = WORKBOOK_MISSILE_CATALOG

export const DEFAULT_AAM_MISSILE_ID: MissileId = DEFAULT_MISSILE_ID_BY_GROUP['aam-ir-all']
export const DEFAULT_SAM_MISSILE_ID: MissileId = DEFAULT_MISSILE_ID_BY_GROUP['sam-ir']

const DEFINITION_BY_ID = new Map<MissileId, MissileDefinition>()
for (const m of MISSILE_DEFINITIONS) {
  DEFINITION_BY_ID.set(m.id, m)
}
for (const legacy of LEGACY_PHASE4A_TEST_DEFINITIONS) {
  DEFINITION_BY_ID.set(legacy.id, legacy)
}

export function getMissileDefinition(id: MissileId): MissileDefinition {
  const found = DEFINITION_BY_ID.get(id)
  if (!found) throw new Error(`Unknown missile definition: ${id}`)
  return found
}

export function getMissilesByCategory(category: MissileCategory): MissileDefinition[] {
  return MISSILE_DEFINITIONS.filter((m) => m.category === category)
}

export function getCategoryGroupsByPlatform(
  platform: MissileCategory
): MissileCategoryGroupMetadata[] {
  return MISSILE_CATEGORY_GROUPS.filter((g) => g.platform === platform)
}

export function getMissileCategoryGroupMetadata(
  groupId: MissileCategoryGroupId
): MissileCategoryGroupMetadata {
  const found = MISSILE_CATEGORY_GROUPS.find((g) => g.id === groupId)
  if (!found) throw new Error(`Unknown missile category group: ${groupId}`)
  return found
}

export function getMissilesByCategoryGroup(groupId: MissileCategoryGroupId): MissileDefinition[] {
  return MISSILE_DEFINITIONS.filter((m) => m.categoryGroupId === groupId)
}

export function getMissilesByGuidanceMechanism(
  mechanism: MissileGuidanceMechanism,
  platform?: MissileCategory
): MissileDefinition[] {
  return MISSILE_DEFINITIONS.filter(
    (m) =>
      m.guidanceMechanism === mechanism && (platform === undefined || m.category === platform)
  )
}

export function findMissilesByDisplayName(
  displayName: string,
  platform?: MissileCategory
): MissileDefinition[] {
  const target = displayName.trim().toLowerCase()
  return MISSILE_DEFINITIONS.filter(
    (m) =>
      m.name.trim().toLowerCase() === target &&
      (platform === undefined || m.category === platform)
  )
}

const DEFAULT_SAM_BY_PLATFORM: Readonly<Record<SamPlatformId, MissileId>> = {
  spyder: 'sam-ir-p-python-5',
  'fb-10': 'sam-ir-g-fb-10a',
  'iris-t-slm': 'sam-ir-k-iris-t-slm',
  nasams: 'sam-arh-c-aim-120c-7-slamraam'
}

export function getDefaultMissileForSamPlatform(platformId: SamPlatformId): MissileDefinition {
  const targetId = DEFAULT_SAM_BY_PLATFORM[platformId]
  const exact = targetId ? DEFINITION_BY_ID.get(targetId) : undefined
  if (exact) return exact
  return (
    MISSILE_DEFINITIONS.find(
      (m) => m.category === 'sam' && m.defaultSamPlatformId === platformId
    ) ?? MISSILE_DEFINITIONS.find((m) => m.category === 'sam')!
  )
}
