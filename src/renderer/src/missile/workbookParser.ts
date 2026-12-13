import { unzipSync, strFromU8 } from 'fflate'
import type { SamPlatformId } from '../scenario/types'
import type {
  IrAspectCapability,
  MissileCapabilities,
  MissileCategory,
  MissileCategoryGroupId,
  MissileCategoryGroupMetadata,
  MissileDefinition,
  MissileFlightProperties,
  MissileFuzeWarheadProperties,
  MissileGuidanceClassification,
  MissileGuidanceMechanism,
  MissileIdentityProperties,
  MissilePhysicalProperties,
  MissilePropulsionProperties,
  MissileSeekerGuidanceProperties,
  MissileStructuredProfile,
  OpticalSeekerChannelProperties,
  OrientingPhaseProperties,
  ParameterSourceMetadata,
  PidTermsSpec,
  PropulsionStageDefinition,
  RadarSeekerParameters
} from './types'

/**
 * Authoritative metadata for the 11 AAM and SAM worksheets in `Guided Weaponry Data - Hono.xlsx`.
 */
export const MISSILE_CATEGORY_GROUPS: readonly MissileCategoryGroupMetadata[] = [
  // ------------------------------ AAM (5 groups) ------------------------------
  {
    id: 'aam-ir-rear',
    platform: 'aam',
    launchPlatform: 'air',
    worksheetName: 'AAM (IR rear-aspect)',
    label: 'IR Rear-Aspect',
    shortLabel: 'IR Rear',
    defaultGuidanceMechanism: 'IR',
    description: 'Rear-aspect infrared homing air-to-air missiles'
  },
  {
    id: 'aam-ir-all',
    platform: 'aam',
    launchPlatform: 'air',
    worksheetName: 'AAM (IR all-aspect)',
    label: 'IR All-Aspect',
    shortLabel: 'IR All',
    defaultGuidanceMechanism: 'IR',
    description: 'All-aspect infrared homing air-to-air missiles (with optional IRCCM)'
  },
  {
    id: 'aam-sarh',
    platform: 'aam',
    launchPlatform: 'air',
    worksheetName: 'AAM (SARH)',
    label: 'Semi-Active Radar (SARH)',
    shortLabel: 'SARH',
    defaultGuidanceMechanism: 'SARH',
    description: 'Semi-active radar homing air-to-air missiles (CW / Pulse / Pulse-Doppler)'
  },
  {
    id: 'aam-arh',
    platform: 'aam',
    launchPlatform: 'air',
    worksheetName: 'AAM (ARH)',
    label: 'Active Radar (ARH)',
    shortLabel: 'ARH',
    defaultGuidanceMechanism: 'ARH',
    description: 'Active radar homing air-to-air missiles with IOG and datalink'
  },
  {
    id: 'aam-manual',
    platform: 'aam',
    launchPlatform: 'air',
    worksheetName: 'AAM (Manual)',
    label: 'Manual / Command / Beam (MCLOS·SACLOS·LOSBR)',
    shortLabel: 'Manual',
    defaultGuidanceMechanism: 'MCLOS',
    description: 'Air-launched manual command (MCLOS), SACLOS, and beam-riding (LOSBR) missiles'
  },

  // ------------------------------ SAM (6 groups) ------------------------------
  {
    id: 'sam-ir',
    platform: 'sam',
    launchPlatform: 'surface',
    worksheetName: 'SAM (IR)',
    label: 'Infrared Homing (IR)',
    shortLabel: 'IR',
    defaultGuidanceMechanism: 'IR',
    description: 'Surface-to-air infrared homing missiles (MANPADS & SHORAD/MR-SAM)'
  },
  {
    id: 'sam-iroptical',
    platform: 'sam',
    launchPlatform: 'surface',
    worksheetName: 'SAM (IROPTICAL)',
    label: 'Dual IR / Optical Photocontrast',
    shortLabel: 'IR/Opt',
    defaultGuidanceMechanism: 'IR_OPTICAL',
    description: 'Dual-mode infrared + optical/TV photocontrast surface-to-air missiles'
  },
  {
    id: 'sam-sarh',
    platform: 'sam',
    launchPlatform: 'surface',
    worksheetName: 'SAM (SARH)',
    label: 'Semi-Active Radar (SARH)',
    shortLabel: 'SARH',
    defaultGuidanceMechanism: 'SARH',
    description: 'Medium/long-range semi-active radar homing surface-to-air missiles'
  },
  {
    id: 'sam-arh',
    platform: 'sam',
    launchPlatform: 'surface',
    worksheetName: 'SAM (ARH)',
    label: 'Active Radar (ARH)',
    shortLabel: 'ARH',
    defaultGuidanceMechanism: 'ARH',
    description: 'Active radar homing surface-to-air missiles with IOG and datalink'
  },
  {
    id: 'sam-losbr',
    platform: 'sam',
    launchPlatform: 'surface',
    worksheetName: 'SAM (LOSBR)',
    label: 'Line-of-Sight Beam Riding (LOSBR)',
    shortLabel: 'LOSBR',
    defaultGuidanceMechanism: 'LOSBR',
    description: 'Laser / radar line-of-sight beam-riding surface-to-air missiles'
  },
  {
    id: 'sam-saclos',
    platform: 'sam',
    launchPlatform: 'surface',
    worksheetName: 'SAM (SACLOS)',
    label: 'Semi-Automatic Command (SACLOS)',
    shortLabel: 'SACLOS',
    defaultGuidanceMechanism: 'SACLOS',
    description: 'Semi-automatic command to line-of-sight surface-to-air missiles'
  }
] as const

export interface WorkbookParseReport {
  readonly workbookRevision: string
  readonly totalMissiles: number
  readonly aamCount: number
  readonly samCount: number
  readonly countsByWorksheet: Readonly<Record<string, number>>
  readonly countsByCategoryGroup: Readonly<Record<MissileCategoryGroupId, number>>
  readonly duplicateDisplayNamesPreserved: readonly {
    readonly worksheetName: string
    readonly displayName: string
    readonly columnLetters: readonly string[]
    readonly ids: readonly string[]
  }[]
  readonly aamLaunchLimitCount: number
  readonly profiles: readonly MissileDefinition[]
}

// ============================================================================
// Low-level XLSX XML extraction via fflate
// ============================================================================

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function colLetterToIndex(col: string): number {
  let n = 0
  for (let i = 0; i < col.length; i++) {
    n = n * 26 + (col.charCodeAt(i) - 64)
  }
  return n
}

function parseSharedStrings(xml: string): string[] {
  const strings: string[] = []
  const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/g
  let m: RegExpExecArray | null
  while ((m = siRegex.exec(xml)) !== null) {
    const tRegex = /<t(?:\s+[^>]*)?>([\s\S]*?)<\/t>/g
    let text = ''
    let tm: RegExpExecArray | null
    while ((tm = tRegex.exec(m[1])) !== null) {
      text += decodeXmlEntities(tm[1])
    }
    strings.push(text)
  }
  return strings
}

interface ParsedSheetRow {
  readonly rowNumber: number
  readonly cells: Map<string, string>
}

function parseWorksheetRows(xml: string, sharedStrings: readonly string[]): ParsedSheetRow[] {
  const rows: ParsedSheetRow[] = []
  const rowRegex = /<row\b([^>]*)>([\s\S]*?)<\/row>/g
  let rm: RegExpExecArray | null
  while ((rm = rowRegex.exec(xml)) !== null) {
    const rAttr = rm[1].match(/\br="(\d+)"/)
    const rowNumber = rAttr ? parseInt(rAttr[1], 10) : rows.length + 1
    const cells = new Map<string, string>()

    const cellRegex = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g
    let cm: RegExpExecArray | null
    while ((cm = cellRegex.exec(rm[2])) !== null) {
      const attrs = cm[1]
      const body = cm[2] || ''
      const refMatch = attrs.match(/\br="([A-Z]+)\d+"/)
      if (!refMatch) continue
      const col = refMatch[1]
      const typeMatch = attrs.match(/\bt="([^"]+)"/)
      const type = typeMatch ? typeMatch[1] : 'n'

      const vMatch = body.match(/<v>([\s\S]*?)<\/v>/)
      const isMatch = body.match(/<is>[\s\S]*?<t(?:\s+[^>]*)?>([\s\S]*?)<\/t>[\s\S]*?<\/is>/)

      let val = ''
      if (type === 's' && vMatch) {
        const idx = parseInt(vMatch[1], 10)
        val = sharedStrings[idx] ?? ''
      } else if (type === 'inlineStr' && isMatch) {
        val = decodeXmlEntities(isMatch[1])
      } else if (vMatch) {
        val = decodeXmlEntities(vMatch[1])
      }
      if (val !== '') {
        cells.set(col, val)
      }
    }
    rows.push({ rowNumber, cells })
  }
  return rows
}

// ============================================================================
// Cell Value Normalization Helpers
// ============================================================================

function cleanDisplayText(raw: string | undefined): string {
  if (!raw) return ''
  return raw.replace(/\r\n/g, '\n').replace(/\s*\n\s*/g, ' ').trim()
}

function isMissingCell(raw: string | undefined): boolean {
  if (raw === undefined) return true
  const trimmed = raw.trim()
  return trimmed === '' || trimmed === '-' || trimmed === '–' || trimmed === '—'
}

/**
 * Parses a numeric cell value, returning `null` if the cell is `-` or blank,
 * or if the cell contains non-numeric text. Preserves exact `0`.
 */
export function parseNumericCell(raw: string | undefined): number | null {
  if (isMissingCell(raw)) return null
  const normalized = raw!.trim().replace(',', '.')
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(normalized)) {
    return null
  }
  const num = Number(normalized)
  return Number.isFinite(num) ? num : null
}

/**
 * Parses a cell that may be either a number or a structured string (e.g. `"10 / 10 / 35 / 60"` or `"Complicated, see below"`).
 */
export function parseNumberOrStringCell(raw: string | undefined): number | string | null {
  if (isMissingCell(raw)) return null
  const num = parseNumericCell(raw)
  if (num !== null) return num
  return raw!.trim()
}

/**
 * Parses a boolean `Yes` / `No` cell into `true | false | null`.
 */
export function parseBooleanCell(raw: string | undefined): boolean | null {
  if (isMissingCell(raw)) return null
  const lower = raw!.trim().toLowerCase()
  if (lower === 'yes' || lower === 'true') return true
  if (lower === 'no' || lower === 'false') return false
  return null
}

function parseStringCell(raw: string | undefined): string | null {
  if (isMissingCell(raw)) return null
  return raw!.trim()
}

function slugifyMissileName(name: string): string {
  return name
    .toLowerCase()
    .replace(/["'()[\]/\\,+]/g, ' ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

function makeShortName(displayName: string): string {
  const cleaned = cleanDisplayText(displayName)
  // Keep concise designation (e.g., "AIM-9L Sidewinder" -> "AIM-9L", "9M39V Igla-V" -> "9M39V")
  const parts = cleaned.split(/\s+/)
  if (parts.length <= 2) return cleaned
  if (/^(AIM|FIM|MIM|RIM|AGM|R|PL|RB|Flz|Type|9M|95Ya|V|SAM|Starstreak|Skyflash|Super)/i.test(parts[0])) {
    return parts.slice(0, 2).join(' ')
  }
  return cleaned.length > 18 ? cleaned.slice(0, 18) : cleaned
}

function buildDisambiguatedName(
  displayName: string,
  colLetter: string,
  isDuplicate: boolean,
  additionalNotes: string | null,
  transmitterPower: number | null
): string {
  const cleanName = cleanDisplayText(displayName)
  if (!isDuplicate) return cleanName

  if (additionalNotes) {
    // Extract concise platform/variant summary from Additional Notes
    const cleanedNote = additionalNotes
      .replace(/Image found under artist Atamonica/gi, '')
      .replace(/\r?\n/g, ' ')
      .trim()
    const usedByMatch = cleanedNote.match(/(Default variant|Variant)\s+used by\s+(.+)/i)
    if (usedByMatch) {
      const prefix = usedByMatch[1].toLowerCase().startsWith('default') ? 'Default · ' : ''
      const aircraftList = usedByMatch[2]
        .split(',')
        .map((s) => s.trim())
        .slice(0, 2)
        .join(', ')
      return `${cleanName} (${prefix}${aircraftList} · Col ${colLetter})`
    }
    if (/default variant/i.test(cleanedNote)) {
      return `${cleanName} (Default · Col ${colLetter})`
    }
    if (cleanedNote.length > 0 && cleanedNote.length <= 42) {
      return `${cleanName} (${cleanedNote} · Col ${colLetter})`
    }
  }
  if (transmitterPower !== null) {
    return `${cleanName} (${transmitterPower}W · Col ${colLetter})`
  }
  return `${cleanName} (Variant · Col ${colLetter})`
}

// ============================================================================
// Guidance & Capability Classification
// ============================================================================

function classifyGuidanceMechanism(
  group: MissileCategoryGroupMetadata,
  rawGuidanceType: string | null
): MissileGuidanceMechanism {
  if (group.id === 'sam-iroptical') return 'IR_OPTICAL'
  if (!rawGuidanceType) return group.defaultGuidanceMechanism

  const upper = rawGuidanceType.toUpperCase()
  if (upper.includes('LOSBR')) return 'LOSBR'
  if (upper.includes('SACLOS')) return 'SACLOS'
  if (upper.includes('MCLOS')) return 'MCLOS'
  if (upper.includes('SARH')) return 'SARH'
  if (upper.includes('ARH')) return 'ARH'
  if (upper.includes('IR')) return 'IR'
  return group.defaultGuidanceMechanism
}

function classifyLegacyGuidanceBadge(
  mechanism: MissileGuidanceMechanism,
  hasIog: boolean
): MissileGuidanceClassification {
  if (mechanism === 'IR_OPTICAL') return 'IR+OPTICAL'
  if (mechanism === 'IR') return hasIog ? 'IOG+IR' : 'IR'
  if (mechanism === 'SARH') return hasIog ? 'IOG+SARH' : 'SARH'
  if (mechanism === 'ARH') return hasIog ? 'IOG+ARH' : 'ARH'
  if (mechanism === 'SACLOS') return 'SACLOS'
  if (mechanism === 'LOSBR') return 'LOSBR'
  if (mechanism === 'MCLOS') return 'MCLOS'
  return 'IR'
}

function classifyIrAspect(
  group: MissileCategoryGroupMetadata,
  mechanism: MissileGuidanceMechanism,
  allAspectRangeKm: number | null
): IrAspectCapability {
  if (mechanism !== 'IR' && mechanism !== 'IR_OPTICAL') return null
  if (group.id === 'aam-ir-rear') return 'rear-aspect'
  if (group.id === 'aam-ir-all' || group.id === 'sam-ir' || group.id === 'sam-iroptical') {
    return allAspectRangeKm !== null && allAspectRangeKm > 0 ? 'all-aspect' : 'rear-aspect'
  }
  return null
}

function inferDefaultSamPlatform(displayName: string, groupId: MissileCategoryGroupId): SamPlatformId | undefined {
  const n = displayName.toLowerCase()
  if (n.includes('python 5') || n.includes('i-derby')) return 'spyder'
  if (n.includes('fb-10')) return 'fb-10'
  if (n.includes('iris-t') || n.includes('rb 98')) return 'iris-t-slm'
  if (n.includes('aim-120') || n.includes('amraam')) return 'nasams'
  if (groupId === 'sam-arh' || groupId === 'sam-sarh') return 'nasams'
  if (groupId === 'sam-ir' || groupId === 'sam-iroptical') return 'spyder'
  return 'fb-10'
}

function pickVisualColors(
  category: MissileCategory,
  mechanism: MissileGuidanceMechanism
): { visualColor: string; exhaustColor: string } {
  if (category === 'sam') {
    switch (mechanism) {
      case 'ARH':
        return { visualColor: '#93c5fd', exhaustColor: '#ffa94d' }
      case 'SARH':
        return { visualColor: '#60a5fa', exhaustColor: '#ff7b00' }
      case 'IR_OPTICAL':
        return { visualColor: '#2dd4bf', exhaustColor: '#ff922b' }
      case 'LOSBR':
        return { visualColor: '#a78bfa', exhaustColor: '#f97316' }
      case 'SACLOS':
        return { visualColor: '#34d399', exhaustColor: '#fb923c' }
      default:
        return { visualColor: '#38bdf8', exhaustColor: '#ff922b' }
    }
  }
  switch (mechanism) {
    case 'ARH':
      return { visualColor: '#fde047', exhaustColor: '#ffa94d' }
    case 'SARH':
      return { visualColor: '#f59e0b', exhaustColor: '#ff7b00' }
    case 'MCLOS':
    case 'SACLOS':
    case 'LOSBR':
      return { visualColor: '#fb7185', exhaustColor: '#f97316' }
    default:
      return { visualColor: '#fbbf24', exhaustColor: '#ff922b' }
  }
}

// ============================================================================
// Section-Contextual Worksheet Parser
// ============================================================================

type ActiveSheetSection =
  | 'header'
  | 'physical'
  | 'engine'
  | 'fuze'
  | 'guidance1'
  | 'guidance2'
  | 'orienting'
  | 'flight'
  | 'notes'

interface ColumnAccumulator {
  readonly colLetter: string
  readonly colIndex: number
  readonly rawName: string
  readonly physical: Map<string, string>
  readonly engine: Map<string, string>
  readonly fuze: Map<string, string>
  readonly guidance1: Map<string, string>
  readonly guidance2: Map<string, string>
  readonly orienting: Map<string, string>
  readonly flight: Map<string, string>
  readonly pullLimitSchedule: string[]
  readonly etaPropMultiplierSchedule: string[]
  additionalNotes: string | null
  readonly trailingNoteLines: string[]
}

function parseAamLaunchLimitsSheet(rows: readonly ParsedSheetRow[]): Map<string, number> {
  const limitsByMissileName = new Map<string, number>()
  for (const row of rows) {
    if (row.rowNumber === 1) continue
    const aamName = cleanDisplayText(row.cells.get('C'))
    const limitVal = parseNumericCell(row.cells.get('D'))
    if (aamName && limitVal !== null) {
      const existing = limitsByMissileName.get(aamName)
      if (existing === undefined || limitVal > existing) {
        limitsByMissileName.set(aamName, limitVal)
      }
    }
  }
  return limitsByMissileName
}

function parseTargetWorksheet(
  group: MissileCategoryGroupMetadata,
  rows: readonly ParsedSheetRow[],
  launchLimits: ReadonlyMap<string, number>
): {
  definitions: MissileDefinition[]
  duplicates: {
    worksheetName: string
    displayName: string
    columnLetters: string[]
    ids: string[]
  }[]
} {
  const nameRow = rows.find((r) => cleanDisplayText(r.cells.get('A')).startsWith('Name:'))
  if (!nameRow) {
    throw new Error(`Worksheet "${group.worksheetName}" is missing a "Name:" header row.`)
  }

  // Gather missile columns sorted by Excel column index (B, C, D, ...)
  const colEntries: { colLetter: string; colIndex: number; rawName: string }[] = []
  for (const [col, val] of nameRow.cells.entries()) {
    if (col === 'A') continue
    const trimmed = val.trim()
    if (!trimmed) continue
    colEntries.push({
      colLetter: col,
      colIndex: colLetterToIndex(col),
      rawName: trimmed
    })
  }
  colEntries.sort((a, b) => a.colIndex - b.colIndex)

  const accumulators = new Map<string, ColumnAccumulator>()
  const nameCounts = new Map<string, number>()

  for (const entry of colEntries) {
    const cleanName = cleanDisplayText(entry.rawName)
    nameCounts.set(cleanName, (nameCounts.get(cleanName) ?? 0) + 1)
    accumulators.set(entry.colLetter, {
      colLetter: entry.colLetter,
      colIndex: entry.colIndex,
      rawName: entry.rawName,
      physical: new Map(),
      engine: new Map(),
      fuze: new Map(),
      guidance1: new Map(),
      guidance2: new Map(),
      orienting: new Map(),
      flight: new Map(),
      pullLimitSchedule: [],
      etaPropMultiplierSchedule: [],
      additionalNotes: null,
      trailingNoteLines: []
    })
  }

  let section: ActiveSheetSection = 'header'
  let guidanceSectionCount = 0

  for (const row of rows) {
    if (row.rowNumber <= nameRow.rowNumber) continue

    const rawLabel = row.cells.get('A') ?? ''
    const label = rawLabel.trim()
    const lowerLabel = label.toLowerCase()

    // Check section header transitions
    if (lowerLabel === 'physical properties') {
      section = 'physical'
      continue
    }
    if (lowerLabel === 'engine properties') {
      section = 'engine'
      continue
    }
    if (lowerLabel === 'fuze and warhead properties') {
      section = 'fuze'
      continue
    }
    if (lowerLabel === 'guidance properties') {
      guidanceSectionCount++
      section = guidanceSectionCount === 1 ? 'guidance1' : 'guidance2'
      continue
    }
    if (lowerLabel === 'orienting properties') {
      section = 'orienting'
      continue
    }
    if (lowerLabel === 'flight characteristics') {
      section = 'flight'
      continue
    }
    if (lowerLabel.startsWith('additional notes:')) {
      section = 'notes'
      for (const [col, acc] of accumulators.entries()) {
        const v = parseStringCell(row.cells.get(col))
        if (v) acc.additionalNotes = v
      }
      continue
    }

    if (section === 'notes') {
      for (const [col, acc] of accumulators.entries()) {
        const v = parseStringCell(row.cells.get(col))
        if (v) acc.trailingNoteLines.push(v)
      }
      continue
    }

    if (!label) continue

    for (const [col, acc] of accumulators.entries()) {
      const cellVal = row.cells.get(col)
      if (cellVal === undefined) continue

      if (section === 'flight' && lowerLabel.startsWith('flight time when pull limit reaches')) {
        if (!isMissingCell(cellVal)) {
          acc.pullLimitSchedule.push(cellVal.trim())
        }
        continue
      }
      if (section === 'flight' && lowerLabel.startsWith('eta to impact when prop multiplier reaches')) {
        if (!isMissingCell(cellVal)) {
          acc.etaPropMultiplierSchedule.push(cellVal.trim())
        }
        continue
      }

      switch (section) {
        case 'physical':
          acc.physical.set(label, cellVal)
          break
        case 'engine':
          acc.engine.set(label, cellVal)
          break
        case 'fuze':
          acc.fuze.set(label, cellVal)
          break
        case 'guidance1':
          acc.guidance1.set(label, cellVal)
          break
        case 'guidance2':
          acc.guidance2.set(label, cellVal)
          break
        case 'orienting':
          acc.orienting.set(label, cellVal)
          break
        case 'flight':
          acc.flight.set(label, cellVal)
          break
      }
    }
  }

  const definitions: MissileDefinition[] = []
  const duplicateGroups = new Map<
    string,
    { worksheetName: string; displayName: string; columnLetters: string[]; ids: string[] }
  >()

  for (const entry of colEntries) {
    const acc = accumulators.get(entry.colLetter)!
    const displayName = cleanDisplayText(acc.rawName)
    const isDuplicate = (nameCounts.get(displayName) ?? 0) > 1
    const slug = slugifyMissileName(displayName)
    const id = `${group.id}-${acc.colLetter.toLowerCase()}-${slug}`

    if (isDuplicate) {
      let dg = duplicateGroups.get(displayName)
      if (!dg) {
        dg = {
          worksheetName: group.worksheetName,
          displayName,
          columnLetters: [],
          ids: []
        }
        duplicateGroups.set(displayName, dg)
      }
      dg.columnLetters.push(acc.colLetter)
      dg.ids.push(id)
    }

    const def = buildMissileDefinitionFromColumn(id, displayName, isDuplicate, group, acc, launchLimits)
    definitions.push(def)
  }

  return {
    definitions,
    duplicates: Array.from(duplicateGroups.values())
  }
}

function getFromMapPrefix(map: ReadonlyMap<string, string>, prefix: string): string | undefined {
  const lowerPrefix = prefix.toLowerCase()
  for (const [k, v] of map.entries()) {
    if (k.toLowerCase().startsWith(lowerPrefix)) return v
  }
  return undefined
}

function buildPidSpec(
  map: ReadonlyMap<string, string>,
  trailingNoteLines: readonly string[]
): PidTermsSpec {
  const proportional = parseNumberOrStringCell(getFromMapPrefix(map, 'PID proportional term:'))
  const integral = parseNumberOrStringCell(getFromMapPrefix(map, 'PID integral term:'))
  const integralLimit = parseNumberOrStringCell(getFromMapPrefix(map, 'PID integral term limit:'))
  const derivative = parseNumberOrStringCell(getFromMapPrefix(map, 'PID derivative term:'))

  const isTimeScheduled =
    typeof proportional === 'string' && proportional.toLowerCase().includes('complicated')

  const timeDependentTable = trailingNoteLines.filter(
    (line) =>
      /pid values depend on time/i.test(line) ||
      /^\d+([.,]\d+)?\s*sec:/i.test(line.trim())
  )

  return {
    proportional,
    integral,
    integralLimit,
    derivative,
    isTimeScheduled,
    timeDependentTable
  }
}

function buildMissileDefinitionFromColumn(
  id: string,
  displayName: string,
  isDuplicate: boolean,
  group: MissileCategoryGroupMetadata,
  acc: ColumnAccumulator,
  launchLimits: ReadonlyMap<string, number>
): MissileDefinition {
  // 1. Physical properties
  const launchMassKg = parseNumericCell(getFromMapPrefix(acc.physical, 'Mass:')) ?? 10
  const stage1FuelMassKg = parseNumericCell(
    getFromMapPrefix(acc.physical, 'Fuel mass of first stage:')
  )
  const stage2FuelMassKg = parseNumericCell(
    getFromMapPrefix(acc.physical, 'Fuel mass of second stage:')
  )
  const totalFuelMassKg = Number(
    ((stage1FuelMassKg ?? 0) + (stage2FuelMassKg ?? 0)).toFixed(6)
  )
  const dryMassKg = Math.max(0.1, Number((launchMassKg - totalFuelMassKg).toFixed(6)))
  const calibreMm = parseNumericCell(getFromMapPrefix(acc.physical, 'Calibre:')) ?? 127
  const caliberMeters = Number((calibreMm / 1000).toFixed(6))
  const lengthMeters = parseNumericCell(getFromMapPrefix(acc.physical, 'Length:')) ?? 2.5
  const comToStabilisersMeters = parseNumericCell(
    getFromMapPrefix(acc.physical, 'Distance between centre of mass and stabilisers:')
  )

  const physical: MissilePhysicalProperties = {
    launchMassKg,
    stage1FuelMassKg,
    stage2FuelMassKg,
    totalFuelMassKg,
    dryMassKg,
    calibreMm,
    caliberMeters,
    lengthMeters,
    comToStabilisersMeters
  }

  // 2. Engine / Propulsion properties
  const ignitionDelaySec =
    parseNumericCell(getFromMapPrefix(acc.engine, 'First stage start delay:')) ?? 0
  const stage1ForceN = parseNumericCell(getFromMapPrefix(acc.engine, 'Force of first stage:'))
  const stage1BurnTimeSec = parseNumericCell(
    getFromMapPrefix(acc.engine, 'Burn time of first stage:')
  )
  const stage1RawAccelMps2 = parseNumericCell(
    getFromMapPrefix(acc.engine, 'Raw acceleration at ignition:')
  )
  const stage1IspSec = parseNumericCell(
    getFromMapPrefix(acc.engine, 'Specific impulse of first stage:')
  )
  const stage1DeltaVMps = parseNumericCell(getFromMapPrefix(acc.engine, 'ΔV of first stage:'))

  const stage2ForceN = parseNumericCell(getFromMapPrefix(acc.engine, 'Force of second stage:'))
  const stage2BurnTimeSec = parseNumericCell(
    getFromMapPrefix(acc.engine, 'Burn time of second stage:')
  )
  const stage2IspSec = parseNumericCell(
    getFromMapPrefix(acc.engine, 'Specific impulse of second stage:')
  )
  const stage2DeltaVMps = parseNumericCell(getFromMapPrefix(acc.engine, 'ΔV of second stage:'))
  const totalDeltaVMps = parseNumericCell(getFromMapPrefix(acc.engine, 'Total ΔV:'))

  const minTimeFromLaunchSec = parseNumericCell(
    getFromMapPrefix(acc.engine, 'Time from launch above which second stage starts:')
  )
  const maxEtaToImpactSec = parseNumericCell(
    getFromMapPrefix(acc.engine, 'ETA to impact below which second stage starts:')
  )
  const minSpeedMps = parseNumericCell(
    getFromMapPrefix(acc.engine, 'Minimum speed below which second stage starts:')
  )
  const minClosureRateMps = parseNumericCell(
    getFromMapPrefix(acc.engine, 'Minimum closure rate below which second stage starts:')
  )

  const hasStage2Conditions =
    minTimeFromLaunchSec !== null ||
    maxEtaToImpactSec !== null ||
    minSpeedMps !== null ||
    minClosureRateMps !== null

  const propulsion: MissilePropulsionProperties = {
    ignitionDelaySec,
    stage1ForceN,
    stage1BurnTimeSec,
    stage1RawAccelMps2,
    stage1IspSec,
    stage1DeltaVMps,
    stage2ForceN,
    stage2BurnTimeSec,
    stage2IspSec,
    stage2DeltaVMps,
    totalDeltaVMps,
    stage2ActivationConditions: hasStage2Conditions
      ? {
          minTimeFromLaunchSec,
          maxEtaToImpactSec,
          minSpeedMps,
          minClosureRateMps
        }
      : null
  }

  // Build ordered propulsion stages for MissileSystem
  const stages: PropulsionStageDefinition[] = []
  if (stage1ForceN !== null && stage1BurnTimeSec !== null) {
    stages.push({
      stageIndex: 0,
      name: 'BOOST',
      thrustNewtons: stage1ForceN,
      burnDurationSec: stage1BurnTimeSec,
      propellantMassKg: stage1FuelMassKg ?? 0,
      startDelayAfterPrevSec: 0
    })
  }
  if (stage2ForceN !== null && stage2BurnTimeSec !== null) {
    const stage1EndSec = ignitionDelaySec + (stage1BurnTimeSec ?? 0)
    const interStageDelaySec =
      minTimeFromLaunchSec !== null ? Math.max(0, minTimeFromLaunchSec - stage1EndSec) : 0
    stages.push({
      stageIndex: stages.length,
      name: 'SUSTAIN',
      thrustNewtons: stage2ForceN,
      burnDurationSec: stage2BurnTimeSec,
      propellantMassKg: stage2FuelMassKg ?? 0,
      startDelayAfterPrevSec: interStageDelaySec
    })
  }

  // 3. Fuze and Warhead properties
  const explosiveMassKgTnt = parseNumericCell(
    getFromMapPrefix(acc.fuze, 'Explosive mass:')
  )
  const warheadType = parseStringCell(getFromMapPrefix(acc.fuze, 'Warhead:'))
  const penetrationMm = parseNumberOrStringCell(getFromMapPrefix(acc.fuze, 'Penetration:'))
  const penetrationTable = acc.trailingNoteLines.filter((line) =>
    /mm\s*\/\s*\d+\s*m/i.test(line)
  )
  const hasProximityFuze = parseBooleanCell(getFromMapPrefix(acc.fuze, 'Proximity fuze:')) ?? false
  const proximityFuzeRangeMeters = parseNumericCell(
    getFromMapPrefix(acc.fuze, 'Proximity fuze range:')
  )
  const proximityFuzeArmingDistanceMeters = parseNumericCell(
    getFromMapPrefix(acc.fuze, 'Proximity fuze arming distance: [m]')
  )
  const proximityFuzeArmingDistanceFromTargetMeters = parseNumericCell(
    getFromMapPrefix(acc.fuze, 'Proximity fuze arming distance from target:')
  )
  const proximityFuzeMinAltitudeMeters = parseNumericCell(
    getFromMapPrefix(acc.fuze, 'Proximity fuze minimum altitude:')
  )
  const proximityFuzeDelaySec = parseNumericCell(
    getFromMapPrefix(acc.fuze, 'Proximity fuze delay:')
  )
  const impactFuzeSensitivityMm = parseNumericCell(
    getFromMapPrefix(acc.fuze, 'Impact fuze sensitivity:')
  )
  const impactFuzeDelayMeters = parseNumericCell(
    getFromMapPrefix(acc.fuze, 'Impact fuze delay:')
  )

  const fuzeAndWarhead: MissileFuzeWarheadProperties = {
    explosiveMassKgTnt,
    warheadType,
    penetrationMm,
    penetrationTable,
    hasProximityFuze,
    proximityFuzeRangeMeters,
    proximityFuzeArmingDistanceMeters,
    proximityFuzeArmingDistanceFromTargetMeters,
    proximityFuzeMinAltitudeMeters,
    proximityFuzeDelaySec,
    impactFuzeSensitivityMm,
    impactFuzeDelayMeters
  }

  // 4. Guidance & Seeker properties (Primary + Optional Dual-Channel Optical/TV + Orienting)
  const guidanceTypeRaw = parseStringCell(getFromMapPrefix(acc.guidance1, 'Guidance type:'))
  const guidanceStartDelaySec = parseNumericCell(
    getFromMapPrefix(acc.guidance1, 'Guidance start delay:')
  )
  const guidanceDurationSec = parseNumericCell(
    getFromMapPrefix(acc.guidance1, 'Guidance duration:')
  )
  const guidanceRangeKm = parseNumericCell(getFromMapPrefix(acc.guidance1, 'Guidance range:'))
  const guidanceLaunchSectorDeg = parseNumericCell(
    getFromMapPrefix(acc.guidance1, 'Guidance launch sector:')
  )
  const guidanceFovDeg = parseNumericCell(
    getFromMapPrefix(acc.guidance1, 'Guidance field of view:')
  )
  const guidanceMaxLeadDeg = parseNumericCell(
    getFromMapPrefix(acc.guidance1, 'Guidance max lead:')
  )
  const aimTrackingSensitivity = parseNumericCell(
    getFromMapPrefix(acc.guidance1, 'Aim tracking sensitivity:')
  )
  const seekerWarmUpTimeSec = parseNumericCell(
    getFromMapPrefix(acc.guidance1, 'Seeker warm up time:')
  )
  const seekerSearchDurationSec = parseNumericCell(
    getFromMapPrefix(acc.guidance1, 'Seeker search duration:')
  )
  const fieldOfViewDeg = parseNumericCell(getFromMapPrefix(acc.guidance1, 'Field of view:'))
  const gimbalLimitDeg = parseNumericCell(getFromMapPrefix(acc.guidance1, 'Gimbal limit:'))
  const trackRateDegPerSec = parseNumericCell(getFromMapPrefix(acc.guidance1, 'Track rate:'))
  const uncagedSeekerBeforeLaunch = parseBooleanCell(
    getFromMapPrefix(acc.guidance1, 'Uncaged seeker before launch:')
  )
  const maxLockAngleBeforeLaunchDeg = parseNumericCell(
    getFromMapPrefix(acc.guidance1, 'Maximum lock angle before launch:')
  )
  const minSunIncidenceAngleDeg = parseNumericCell(
    getFromMapPrefix(acc.guidance1, 'Minimum angle of incidence of the seeker to the Sun')
  )
  const baselineLockRangeRearAspectKm = parseNumericCell(
    getFromMapPrefix(acc.guidance1, 'Baseline lock range from rear-aspect:')
  )
  const baselineLockRangeAllAspectKm = parseNumericCell(
    getFromMapPrefix(acc.guidance1, 'Baseline lock range from all-aspect:')
  )
  const combinedFlareIrcm = parseNumericCell(
    getFromMapPrefix(acc.guidance1, 'Baseline flare and baseline IRCM detection range:')
  )
  const baselineFlareDetectionRangeKm =
    parseNumericCell(getFromMapPrefix(acc.guidance1, 'Baseline flare detection range:')) ??
    combinedFlareIrcm
  const baselineIrcmDetectionRangeKm =
    parseNumericCell(getFromMapPrefix(acc.guidance1, 'Baseline IRCM detection range:')) ??
    combinedFlareIrcm
  const baselineDircmDetectionRangeKm = parseNumericCell(
    getFromMapPrefix(acc.guidance1, 'Baseline DIRCM detection range:')
  )
  const baselineLdircmDetectionRangeKm = parseNumericCell(
    getFromMapPrefix(acc.guidance1, 'Baseline LDIRCM detection range:')
  )
  const baselineHeadOnAfterburnerLockRangeKm = parseNumericCell(
    getFromMapPrefix(acc.guidance1, 'Baseline head-on lock range against afterburning target:')
  )
  const seekerTurnOnRangeToTargetKm = parseNumericCell(
    getFromMapPrefix(acc.guidance1, 'Range to target at which the seeker is turned on:')
  )
  const maxLockRangeHardLimitKm = parseNumericCell(
    getFromMapPrefix(acc.guidance1, 'Maximum lock range (hard limit):')
  )
  const irccm = parseBooleanCell(getFromMapPrefix(acc.guidance1, 'IRCCM:'))
  const irccmType = parseStringCell(getFromMapPrefix(acc.guidance1, 'IRCCM type:'))
  const irccmFieldOfViewDeg = parseNumericCell(
    getFromMapPrefix(acc.guidance1, 'IRCCM field of view:')
  )
  const irccmRejectionThreshold = parseNumericCell(
    getFromMapPrefix(acc.guidance1, 'IRCCM rejection treshold:')
  )
  const irccmReactionTimeSec = parseNumericCell(
    getFromMapPrefix(acc.guidance1, 'IRCCM reaction time:')
  )
  const gimbalMemorySec = parseNumericCell(getFromMapPrefix(acc.guidance1, 'Gimbal memory:'))
  const maxBreakLockTimeSec = parseNumericCell(
    getFromMapPrefix(acc.guidance1, 'Maximum break lock time:')
  )
  const canBeSlavedToRadar = parseBooleanCell(
    getFromMapPrefix(acc.guidance1, 'Can be slaved to radar:')
  )
  const canLockAfterLaunch = parseBooleanCell(
    getFromMapPrefix(acc.guidance1, 'Can lock after launch:')
  )
  const band = parseStringCell(getFromMapPrefix(acc.guidance1, 'Band:'))
  const signalType = parseStringCell(getFromMapPrefix(acc.guidance1, 'Signal:'))
  const angularSpeedRejectionThresholdDegPerSec = parseNumericCell(
    getFromMapPrefix(acc.guidance1, 'Angular speed rejection threshold:')
  )
  const accelerationRejectionThresholdRangeRaw = parseStringCell(
    getFromMapPrefix(acc.guidance1, 'Acceleration rejection threshold range:')
  )
  const inertialGuidanceDriftSpeedMps = parseNumericCell(
    getFromMapPrefix(acc.guidance1, 'Inertial guidance drift speed:')
  )
  const maxIogGnssGuidanceErrorMeters = parseNumericCell(
    getFromMapPrefix(acc.guidance1, 'Maximum IOG / GNSS guidance error:')
  )
  const datalink = parseBooleanCell(getFromMapPrefix(acc.guidance1, 'Datalink:'))
  const canDatalinkReconnect = parseBooleanCell(
    getFromMapPrefix(acc.guidance1, 'Can datalink reconnect:')
  )

  const transmitterPower = parseNumericCell(
    getFromMapPrefix(acc.guidance1, 'Transmitter power:')
  )
  const sidelobeAttenuationDb = parseNumericCell(
    getFromMapPrefix(acc.guidance1, 'Sidelobe attenuation:')
  )

  const radarTransmitterReceiver: RadarSeekerParameters | null =
    transmitterPower !== null || sidelobeAttenuationDb !== null
      ? {
          sidelobeAttenuationDb,
          transmitterPower,
          transmitterHalfSensitivityAngleDeg: parseNumericCell(
            getFromMapPrefix(acc.guidance1, 'Transmitter angle of half sensitivity:')
          ),
          transmitterSidelobeSensitivityDb: parseNumericCell(
            getFromMapPrefix(acc.guidance1, 'Transmitter sidelobe sensitivity:')
          ),
          receiverHalfSensitivityAngleDeg: parseNumericCell(
            getFromMapPrefix(acc.guidance1, 'Receiver angle of half sensitivity:')
          ),
          receiverSidelobeSensitivityDb: parseNumericCell(
            getFromMapPrefix(acc.guidance1, 'Receiver sidelobe sensitivity:')
          ),
          distanceMinValueMeters: parseNumericCell(
            getFromMapPrefix(acc.guidance1, 'Distance minimum value:')
          ),
          distanceMaxValueRaw: parseNumericCell(
            getFromMapPrefix(acc.guidance1, 'Distance maximum value:')
          ),
          distanceWidthMeters: parseNumericCell(
            getFromMapPrefix(acc.guidance1, 'Distance width:')
          ),
          distanceMinSignalGateMeters: parseNumericCell(
            getFromMapPrefix(acc.guidance1, 'Distance minimum signal gate:')
          ),
          distanceRefWidthMeters:
            parseNumericCell(getFromMapPrefix(acc.guidance1, 'Distance refWidth:')) ??
            parseNumericCell(getFromMapPrefix(acc.guidance1, 'Distance ref width:')),
          distanceGateSearchRangeMeters: parseNumericCell(
            getFromMapPrefix(acc.guidance1, 'Distance gate search range:')
          ),
          distanceGateAlphaFilter: parseNumericCell(
            getFromMapPrefix(acc.guidance1, 'Distance gate alpha filter:')
          ),
          distanceGateBetaFilter: parseNumericCell(
            getFromMapPrefix(acc.guidance1, 'Distance gate beta filter:')
          ),
          dopplerSpeedMinMps: parseNumericCell(
            getFromMapPrefix(acc.guidance1, 'Doppler speed minimum value:')
          ),
          dopplerSpeedMaxMps: parseNumericCell(
            getFromMapPrefix(acc.guidance1, 'Doppler speed maximum value:')
          ),
          dopplerSpeedWidthMps: parseNumericCell(
            getFromMapPrefix(acc.guidance1, 'Doppler speed width:')
          ),
          dopplerSpeedRefWidthMps: parseNumericCell(
            getFromMapPrefix(acc.guidance1, 'Doppler speed ref width:')
          ),
          dopplerSpeedMinSignalGateMps: parseNumericCell(
            getFromMapPrefix(acc.guidance1, 'Doppler speed minimum signal gate:')
          ),
          dopplerSpeedGateSearchRangeMps: parseNumericCell(
            getFromMapPrefix(acc.guidance1, 'Doppler speed gate search range:')
          ),
          dopplerSpeedGateAlphaFilter: parseNumericCell(
            getFromMapPrefix(acc.guidance1, 'Doppler speed gate alpha filter:')
          ),
          dopplerSpeedGateBetaFilter: parseNumericCell(
            getFromMapPrefix(acc.guidance1, 'Doppler speed gate beta filter:')
          )
        }
      : null

  const proportionalNavigationMultiplier = parseNumericCell(
    getFromMapPrefix(acc.guidance1, 'Proportional navigation multiplier:')
  )
  const baseIndicatedAirSpeedMps = parseNumericCell(
    getFromMapPrefix(acc.guidance1, 'Base indicated air speed:')
  )
  const pid = buildPidSpec(acc.guidance1, acc.trailingNoteLines)

  // Secondary Optical/TV channel for SAM (IROPTICAL)
  let secondaryOpticalChannel: OpticalSeekerChannelProperties | null = null
  if (acc.guidance2.size > 0) {
    secondaryOpticalChannel = {
      guidanceTypeRaw: parseStringCell(getFromMapPrefix(acc.guidance2, 'Guidance type:')),
      guidanceStartDelaySec: parseNumericCell(
        getFromMapPrefix(acc.guidance2, 'Guidance start delay:')
      ),
      guidanceDurationSec: parseNumericCell(
        getFromMapPrefix(acc.guidance2, 'Guidance duration:')
      ),
      seekerWarmUpTimeSec: parseNumericCell(
        getFromMapPrefix(acc.guidance2, 'Seeker warm up time:')
      ),
      seekerSearchDurationSec: parseNumericCell(
        getFromMapPrefix(acc.guidance2, 'Seeker search duration:')
      ),
      fieldOfViewDeg: parseNumericCell(getFromMapPrefix(acc.guidance2, 'Field of view:')),
      gimbalLimitDeg: parseNumericCell(getFromMapPrefix(acc.guidance2, 'Gimbal limit:')),
      trackRateDegPerSec: parseNumericCell(getFromMapPrefix(acc.guidance2, 'Track rate:')),
      uncagedSeekerBeforeLaunch: parseBooleanCell(
        getFromMapPrefix(acc.guidance2, 'Uncaged seeker before launch:')
      ),
      maxLockAngleBeforeLaunchDeg: parseNumericCell(
        getFromMapPrefix(acc.guidance2, 'Maximum lock angle before launch:')
      ),
      minSunIncidenceAngleDeg: parseNumericCell(
        getFromMapPrefix(acc.guidance2, 'Minimum angle of incidence of the seeker to the Sun')
      ),
      baselineLockRangeAllAspectKm: parseNumericCell(
        getFromMapPrefix(acc.guidance2, 'Baseline lock range from all-aspect:')
      ),
      baselineFlareDetectionRangeKm: parseNumericCell(
        getFromMapPrefix(acc.guidance2, 'Baseline flare detection range:')
      ),
      maxLockRangeHardLimitKm: parseNumericCell(
        getFromMapPrefix(acc.guidance2, 'Maximum lock range (hard limit):')
      ),
      irccm: parseBooleanCell(getFromMapPrefix(acc.guidance2, 'IRCCM:')),
      irccmType: parseStringCell(getFromMapPrefix(acc.guidance2, 'IRCCM type:')),
      irccmFieldOfViewDeg: parseNumericCell(
        getFromMapPrefix(acc.guidance2, 'IRCCM field of view:')
      ),
      gimbalMemorySec: parseNumericCell(getFromMapPrefix(acc.guidance2, 'Gimbal memory:')),
      maxBreakLockTimeSec: parseNumericCell(
        getFromMapPrefix(acc.guidance2, 'Maximum break lock time:')
      ),
      canBeSlavedToRadar: parseBooleanCell(
        getFromMapPrefix(acc.guidance2, 'Can be slaved to radar:')
      ),
      canLockAfterLaunch: parseBooleanCell(
        getFromMapPrefix(acc.guidance2, 'Can lock after launch:')
      ),
      proportionalNavigationMultiplier: parseNumericCell(
        getFromMapPrefix(acc.guidance2, 'Proportional navigation multiplier:')
      ),
      baseIndicatedAirSpeedMps: parseNumericCell(
        getFromMapPrefix(acc.guidance2, 'Base indicated air speed:')
      ),
      pid: buildPidSpec(acc.guidance2, acc.trailingNoteLines)
    }
  }

  // Orienting phase properties
  let orienting: OrientingPhaseProperties | null = null
  if (acc.orienting.size > 0) {
    const orientingEnabled =
      parseBooleanCell(getFromMapPrefix(acc.orienting, 'Orienting phase:')) ?? false
    orienting = {
      enabled: orientingEnabled,
      startDelaySec: parseNumericCell(getFromMapPrefix(acc.orienting, 'Orienting start delay:')),
      controlTimeSec: parseNumericCell(
        getFromMapPrefix(acc.orienting, 'Orienting control time:')
      ),
      elevationAdditionMeters: parseNumericCell(
        getFromMapPrefix(acc.orienting, 'Orienting elevation addition:')
      ),
      pid: buildPidSpec(acc.orienting, [])
    }
  }

  const seekerAndGuidance: MissileSeekerGuidanceProperties = {
    guidanceImplementedInSim: false,
    guidanceTypeRaw,
    guidanceStartDelaySec,
    guidanceDurationSec,
    guidanceRangeKm,
    guidanceLaunchSectorDeg,
    guidanceFovDeg,
    guidanceMaxLeadDeg,
    aimTrackingSensitivity,
    seekerWarmUpTimeSec,
    seekerSearchDurationSec,
    fieldOfViewDeg,
    gimbalLimitDeg,
    trackRateDegPerSec,
    uncagedSeekerBeforeLaunch,
    maxLockAngleBeforeLaunchDeg,
    minSunIncidenceAngleDeg,
    baselineLockRangeRearAspectKm,
    baselineLockRangeAllAspectKm,
    baselineFlareDetectionRangeKm,
    baselineIrcmDetectionRangeKm,
    baselineDircmDetectionRangeKm,
    baselineLdircmDetectionRangeKm,
    baselineHeadOnAfterburnerLockRangeKm,
    seekerTurnOnRangeToTargetKm,
    maxLockRangeHardLimitKm,
    irccm,
    irccmType,
    irccmFieldOfViewDeg,
    irccmRejectionThreshold,
    irccmReactionTimeSec,
    gimbalMemorySec,
    maxBreakLockTimeSec,
    canBeSlavedToRadar,
    canLockAfterLaunch,
    band,
    signalType,
    angularSpeedRejectionThresholdDegPerSec,
    accelerationRejectionThresholdRangeRaw,
    inertialGuidanceDriftSpeedMps,
    maxIogGnssGuidanceErrorMeters,
    datalink,
    canDatalinkReconnect,
    radarTransmitterReceiver,
    proportionalNavigationMultiplier,
    baseIndicatedAirSpeedMps,
    pid,
    secondaryOpticalChannel,
    orienting
  }

  // 5. Flight characteristics
  const dragCoefficientMultiplier =
    parseNumericCell(getFromMapPrefix(acc.flight, 'Drag coefficient multiplier')) ?? 1.5
  const simplifiedBallisticCoefficient = parseNumericCell(
    getFromMapPrefix(acc.flight, 'Simplified ballistic coefficient:')
  )
  const maxLaunchAngleRaw = parseNumberOrStringCell(
    getFromMapPrefix(acc.flight, 'Maximum launch angle')
  )
  const maxAxisValues = parseNumericCell(getFromMapPrefix(acc.flight, 'Maximum axis values:'))
  const maxFinAoaDeg = parseNumberOrStringCell(
    getFromMapPrefix(acc.flight, 'Maximum fin angle of attack:')
  )
  const maxFinLateralAccelG = parseNumericCell(
    getFromMapPrefix(acc.flight, 'Maximum fin lateral acceleration:')
  )
  const maxLateralAccelG =
    parseNumericCell(getFromMapPrefix(acc.flight, 'Maximum lateral acceleration:')) ??
    parseNumericCell(getFromMapPrefix(acc.flight, 'Max lateral acceleration:'))
  const maxAoaDeg = parseNumericCell(
    getFromMapPrefix(acc.flight, 'Maximum angle of attack:')
  )
  const wingAreaMultiplier = parseNumericCell(
    getFromMapPrefix(acc.flight, 'Wing area multiplier:')
  )
  const startSpeedMps = parseNumericCell(getFromMapPrefix(acc.flight, 'Start speed:'))
  const maxSpeedMps = parseNumericCell(getFromMapPrefix(acc.flight, 'Maximum speed:'))
  const statcardMaxSpeedRaw = parseNumberOrStringCell(
    getFromMapPrefix(acc.flight, 'Maximum statcard (useless) speed:')
  )
  const statcardLaunchRangeKm = parseNumericCell(
    getFromMapPrefix(acc.flight, 'Maximum statcard (useless) launch range:')
  )
  const statcardGuaranteedRangeKm = parseNumericCell(
    getFromMapPrefix(acc.flight, 'Statcard (useless) guaranteed range:')
  )
  const minRangeMeters = parseNumericCell(getFromMapPrefix(acc.flight, 'Minimum range:'))
  const flightRangeLimitKm = parseNumericCell(
    getFromMapPrefix(acc.flight, 'Flight range limit:')
  )
  const flightRangeLimitMeters =
    flightRangeLimitKm !== null ? Math.round(flightRangeLimitKm * 1000) : null
  const maxGLoad = parseNumericCell(getFromMapPrefix(acc.flight, 'Maximum G-load:'))
  const statcardMaxGLoad = parseNumericCell(
    getFromMapPrefix(acc.flight, 'Maximum statcard (useless) G-load:')
  )
  const thrustVectoring =
    parseBooleanCell(getFromMapPrefix(acc.flight, 'Thrust vectoring:')) ?? false
  const thrustVectoringAngleDeg = parseNumericCell(
    getFromMapPrefix(acc.flight, 'Thrust vectoring angle:')
  )
  const thrustVectoringAngleStage1Deg = parseNumericCell(
    getFromMapPrefix(acc.flight, 'Thrust vectoring angles (first stage):')
  )
  const thrustVectoringAngleStage2Deg = parseNumericCell(
    getFromMapPrefix(acc.flight, 'Thrust vectoring angles (second stage):')
  )
  const loft = parseBooleanCell(getFromMapPrefix(acc.flight, 'Loft:')) ?? false
  const loftAngleRaw = parseNumberOrStringCell(getFromMapPrefix(acc.flight, 'Loft angle:'))
  const loftTargetElevationDeg = parseNumericCell(
    getFromMapPrefix(acc.flight, 'Target elevation:')
  )
  const loftMaxTargetAngularChangeDegPerSec = parseNumericCell(
    getFromMapPrefix(acc.flight, 'Maximum target angular change:')
  )
  const hasTailTracer = parseBooleanCell(
    getFromMapPrefix(acc.flight, 'Has a tracer in its tail:')
  )

  const flight: MissileFlightProperties = {
    dragCoefficientMultiplier,
    simplifiedBallisticCoefficient,
    maxLaunchAngleRaw,
    maxAxisValues,
    maxFinAoaDeg,
    maxFinLateralAccelG,
    maxLateralAccelG,
    maxAoaDeg,
    wingAreaMultiplier,
    startSpeedMps,
    maxSpeedMps,
    statcardMaxSpeedRaw,
    statcardLaunchRangeKm,
    statcardGuaranteedRangeKm,
    minRangeMeters,
    flightRangeLimitKm,
    flightRangeLimitMeters,
    maxGLoad,
    statcardMaxGLoad,
    pullLimitSchedule: acc.pullLimitSchedule,
    etaPropMultiplierSchedule: acc.etaPropMultiplierSchedule,
    thrustVectoring,
    thrustVectoringAngleDeg,
    thrustVectoringAngleStage1Deg,
    thrustVectoringAngleStage2Deg,
    loft,
    loftAngleRaw,
    loftTargetElevationDeg,
    loftMaxTargetAngularChangeDegPerSec,
    hasTailTracer
  }

  // 6. Identity & Capability Classification
  const guidanceMechanism = classifyGuidanceMechanism(group, guidanceTypeRaw)
  const rawUpper = (guidanceTypeRaw ?? '').toUpperCase()
  const hasIog = rawUpper.includes('IOG') || inertialGuidanceDriftSpeedMps !== null
  const hasGnss = rawUpper.includes('GNSS')
  const hasDl = rawUpper.includes('DL') || datalink === true
  const guidanceClassification = classifyLegacyGuidanceBadge(guidanceMechanism, hasIog)
  const irAspectCapability = classifyIrAspect(
    group,
    guidanceMechanism,
    baselineLockRangeAllAspectKm
  )

  const capabilities: MissileCapabilities = {
    inertialGuidance: hasIog,
    gnss: hasGnss,
    datalink: hasDl,
    canDatalinkReconnect: canDatalinkReconnect === true,
    irccm: irccm === true,
    dualModeSeeker: secondaryOpticalChannel !== null,
    radarSlaving: canBeSlavedToRadar === true,
    lockAfterLaunch: canLockAfterLaunch === true,
    orientingPhase: orienting?.enabled === true,
    thrustVectoring,
    loft,
    tailTracer: hasTailTracer === true,
    unpoweredDart: stages.length === 0
  }

  const disambiguatedName = buildDisambiguatedName(
    displayName,
    acc.colLetter,
    isDuplicate,
    acc.additionalNotes,
    transmitterPower
  )
  const shortName = makeShortName(displayName)

  // Match optional AAM launch G-limit from `AAM launch limits`
  let launchLoadoutLimitG: number | null = null
  if (group.platform === 'aam') {
    launchLoadoutLimitG =
      launchLimits.get(displayName) ?? launchLimits.get(shortName) ?? null
  }

  const identity: MissileIdentityProperties = {
    id,
    displayName,
    disambiguatedName,
    shortName,
    worksheetName: group.worksheetName,
    columnLetter: acc.colLetter,
    columnIndex: acc.colIndex,
    category: group.platform,
    launchPlatform: group.launchPlatform,
    categoryGroupId: group.id,
    guidanceMechanism,
    guidanceClassification,
    rawGuidanceType: guidanceTypeRaw,
    irAspectCapability,
    capabilities,
    additionalNotes: acc.additionalNotes,
    launchLoadoutLimitG
  }

  const profile: MissileStructuredProfile = {
    identity,
    physical,
    propulsion,
    flight,
    seekerAndGuidance,
    fuzeAndWarhead
  }

  const totalBurnSec = stages.reduce(
    (sum, s) => sum + (s.startDelayAfterPrevSec ?? 0) + s.burnDurationSec,
    0
  )
  const maxFlightTimeSec =
    guidanceDurationSec !== null && guidanceDurationSec > 0
      ? guidanceDurationSec
      : Math.max(15, ignitionDelaySec + totalBurnSec + 15)

  const { visualColor, exhaustColor } = pickVisualColors(group.platform, guidanceMechanism)

  const parameterSources: Record<string, ParameterSourceMetadata> = {
    initialMassKg: {
      kind: 'imported-spreadsheet',
      sourceField: `${group.worksheetName}!${acc.colLetter} · Mass: [kg]`,
      note: 'Imported launch mass from Guided Weaponry Data - Hono.xlsx'
    },
    propellantMassKg: {
      kind: 'derived',
      sourceField: `${group.worksheetName}!${acc.colLetter} · Fuel mass of first/second stage: [kg]`,
      note: 'Derived as sum of stage 1 and stage 2 fuel masses'
    },
    dryMassKg: {
      kind: 'derived',
      sourceField: `${group.worksheetName}!${acc.colLetter} · Mass - Fuel mass`,
      note: 'Derived burnout dry mass after all stage propellant is consumed'
    },
    ignitionDelaySec: {
      kind: 'imported-spreadsheet',
      sourceField: `${group.worksheetName}!${acc.colLetter} · First stage start delay: [s]`,
      note: 'Imported motor ignition delay after release'
    },
    stages: {
      kind: 'imported-spreadsheet',
      sourceField: `${group.worksheetName}!${acc.colLetter} · Force/Burn time of first & second stage`,
      note:
        stages.length === 0
          ? 'Unpowered sub-munition dart (coasts from Start speed [m/s])'
          : stages.length === 2
            ? 'Two-stage propulsion profile imported from workbook'
            : 'Single-stage propulsion profile imported from workbook'
    },
    aerodynamics: {
      kind: 'imported-spreadsheet',
      sourceField: `${group.worksheetName}!${acc.colLetter} · Calibre [mm], Length [m], Drag coefficient multiplier`,
      note: 'Calibre (converted mm -> m), Length, and CxK drag multiplier imported from workbook; subsonic Cd0 = 0.34 baseline'
    },
    maxFlightTimeSec: {
      kind: 'imported-spreadsheet',
      sourceField: `${group.worksheetName}!${acc.colLetter} · Guidance duration: [s]`,
      note: 'Imported guidance duration / flight lifetime window'
    }
  }

  return {
    id,
    name: displayName,
    disambiguatedName,
    shortName,
    category: group.platform,
    launchPlatform: group.launchPlatform,
    categoryGroupId: group.id,
    guidanceMechanism,
    guidanceClassification,
    irAspectCapability,
    capabilities,
    defaultSamPlatformId:
      group.platform === 'sam' ? inferDefaultSamPlatform(displayName, group.id) : undefined,
    initialMassKg: launchMassKg,
    propellantMassKg: totalFuelMassKg,
    dryMassKg,
    ignitionDelaySec,
    stages,
    aerodynamics: {
      caliberMeters,
      lengthMeters,
      dragCoefficientMultiplier,
      baseZeroLiftCd: 0.34,
      enforceListedMaxSpeedCap: false
    },
    maxFlightTimeSec,
    flightRangeLimitMeters: flightRangeLimitMeters ?? undefined,
    startSpeedMps: startSpeedMps ?? undefined,
    referenceMaxSpeedMps: maxSpeedMps ?? undefined,
    localLaunchOffset:
      group.platform === 'aam' ? { x: 2.3, y: -0.85, z: -0.4 } : { x: 0, y: 4.2, z: -2.0 },
    samLaunchElevationDeg: group.platform === 'sam' ? 35 : undefined,
    visualColor,
    exhaustColor,
    provenanceSummary: `Workbook · ${group.worksheetName} [${acc.colLetter}]`,
    parameterSources,
    profile
  }
}

/**
 * Parses the raw `.xlsx` binary buffer of `Guided Weaponry Data - Hono.xlsx` into
 * the complete validated catalog of 198 AAM and SAM missile profiles.
 */
export function parseGuidedWeaponryWorkbookBuffer(xlsxBuffer: Uint8Array): WorkbookParseReport {
  const unzipped = unzipSync(xlsxBuffer)

  const wbXml = strFromU8(unzipped['xl/workbook.xml'])
  const relsXml = strFromU8(unzipped['xl/_rels/workbook.xml.rels'])
  const sharedStrings = unzipped['xl/sharedStrings.xml']
    ? parseSharedStrings(strFromU8(unzipped['xl/sharedStrings.xml']))
    : []

  const relMap = new Map<string, string>()
  const relRegex = /<Relationship\b[^>]*?\bId="([^"]+)"[^>]*?\bTarget="([^"]+)"/g
  let rm: RegExpExecArray | null
  while ((rm = relRegex.exec(relsXml)) !== null) {
    relMap.set(rm[1], rm[2])
  }

  const sheetTargetByName = new Map<string, string>()
  const sheetRegex = /<sheet\b[^>]*?\bname="([^"]+)"[^>]*?\br:id="([^"]+)"/g
  let sm: RegExpExecArray | null
  while ((sm = sheetRegex.exec(wbXml)) !== null) {
    const name = decodeXmlEntities(sm[1])
    const rid = sm[2]
    const target = relMap.get(rid)
    if (target) {
      sheetTargetByName.set(name, `xl/${target.replace(/^\/+/, '')}`)
    }
  }

  // Extract revision from Title page if present
  let workbookRevision = '2.59.0.16'
  const titlePath = sheetTargetByName.get('Title page')
  if (titlePath && unzipped[titlePath]) {
    const titleRows = parseWorksheetRows(strFromU8(unzipped[titlePath]), sharedStrings)
    for (const r of titleRows) {
      const a = r.cells.get('A') ?? ''
      const revMatch = a.match(/Last change in stats was in\s+([\d.]+)/i)
      if (revMatch) {
        workbookRevision = revMatch[1]
        break
      }
    }
  }

  // Parse supporting AAM launch limits
  let launchLimits = new Map<string, number>()
  const limitsPath = sheetTargetByName.get('AAM launch limits')
  if (limitsPath && unzipped[limitsPath]) {
    const limitRows = parseWorksheetRows(strFromU8(unzipped[limitsPath]), sharedStrings)
    launchLimits = parseAamLaunchLimitsSheet(limitRows)
  }

  const allProfiles: MissileDefinition[] = []
  const countsByWorksheet: Record<string, number> = {}
  const countsByCategoryGroup = {} as Record<MissileCategoryGroupId, number>
  const duplicateDisplayNamesPreserved: {
    worksheetName: string
    displayName: string
    columnLetters: readonly string[]
    ids: readonly string[]
  }[] = []

  for (const group of MISSILE_CATEGORY_GROUPS) {
    const xmlPath = sheetTargetByName.get(group.worksheetName)
    if (!xmlPath || !unzipped[xmlPath]) {
      throw new Error(
        `Required authoritative worksheet "${group.worksheetName}" was not found in workbook.`
      )
    }
    const rows = parseWorksheetRows(strFromU8(unzipped[xmlPath]), sharedStrings)
    const { definitions, duplicates } = parseTargetWorksheet(group, rows, launchLimits)

    countsByWorksheet[group.worksheetName] = definitions.length
    countsByCategoryGroup[group.id] = definitions.length
    allProfiles.push(...definitions)
    duplicateDisplayNamesPreserved.push(...duplicates)
  }

  const aamCount = allProfiles.filter((p) => p.category === 'aam').length
  const samCount = allProfiles.filter((p) => p.category === 'sam').length

  return {
    workbookRevision,
    totalMissiles: allProfiles.length,
    aamCount,
    samCount,
    countsByWorksheet,
    countsByCategoryGroup,
    duplicateDisplayNamesPreserved,
    aamLaunchLimitCount: launchLimits.size,
    profiles: allProfiles
  }
}
