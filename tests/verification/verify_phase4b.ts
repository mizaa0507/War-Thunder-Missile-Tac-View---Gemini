import * as fs from 'fs'
import { AircraftSystem } from '../../src/renderer/src/aircraft/AircraftSystem'
import { SimulationClock } from '../../src/renderer/src/core/SimulationClock'
import {
  findMissilesByDisplayName,
  getCategoryGroupsByPlatform,
  getMissileDefinition,
  getMissilesByCategory,
  getMissilesByCategoryGroup,
  getMissilesByGuidanceMechanism,
  MISSILE_CATEGORY_GROUPS,
  MISSILE_DEFINITIONS,
  SPREADSHEET_AVAILABILITY_REPORT,
  WORKBOOK_CATALOG_METADATA
} from '../../src/renderer/src/missile/definitions'
import {
  evaluatePropulsionAtTime,
  MissileSystem
} from '../../src/renderer/src/missile/MissileSystem'
import { parseGuidedWeaponryWorkbookBuffer } from '../../src/renderer/src/missile/workbookParser'
import { ScenarioController } from '../../src/renderer/src/scenario/ScenarioController'

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    throw new Error(`ASSERTION FAILED: ${msg}`)
  }
}

function assertApprox(actual: number | null | undefined, expected: number, tol: number, label: string): void {
  assert(
    actual !== null && actual !== undefined && Math.abs(actual - expected) <= tol,
    `${label}: expected ${expected} (±${tol}), got ${actual}`
  )
}

function runPhase4BVerification(): void {
  console.log('=============================================================')
  console.log('PHASE 4B VERIFICATION SUITE — MISSILE DATABASE & ARCHITECTURE')
  console.log('=============================================================')

  // ------------------------------------------------------------------
  // 1. Verify Authoritative Workbook File & Repeatable Parser Output
  // ------------------------------------------------------------------
  const xlsxPath = 'data/Guided Weaponry Data - Hono.xlsx'
  assert(fs.existsSync(xlsxPath), 'Authoritative workbook file must exist in data/Guided Weaponry Data - Hono.xlsx')
  const rawBuf = fs.readFileSync(xlsxPath)
  const freshReport = parseGuidedWeaponryWorkbookBuffer(new Uint8Array(rawBuf))

  assert(SPREADSHEET_AVAILABILITY_REPORT.spreadsheetFoundInWorkspace === true, 'Spreadsheet availability report must be true')
  assert(freshReport.totalMissiles === 198, `Expected 198 total missiles, got ${freshReport.totalMissiles}`)
  assert(freshReport.aamCount === 138, `Expected 138 AAM missiles, got ${freshReport.aamCount}`)
  assert(freshReport.samCount === 60, `Expected 60 SAM missiles, got ${freshReport.samCount}`)
  assert(MISSILE_DEFINITIONS.length === 198, `MISSILE_DEFINITIONS must contain all 198 workbook profiles`)

  // Verify exact per-worksheet counts
  const expectedSheetCounts: Record<string, number> = {
    'AAM (IR rear-aspect)': 33,
    'AAM (IR all-aspect)': 34,
    'AAM (SARH)': 40,
    'AAM (ARH)': 25,
    'AAM (Manual)': 6,
    'SAM (SARH)': 6,
    'SAM (ARH)': 11,
    'SAM (IR)': 16,
    'SAM (IROPTICAL)': 3,
    'SAM (LOSBR)': 7,
    'SAM (SACLOS)': 17
  }
  for (const [sheetName, expectedCount] of Object.entries(expectedSheetCounts)) {
    const actualCount = WORKBOOK_CATALOG_METADATA.countsByWorksheet[sheetName as keyof typeof WORKBOOK_CATALOG_METADATA.countsByWorksheet]
    assert(actualCount === expectedCount, `Worksheet "${sheetName}": expected ${expectedCount} missiles, got ${actualCount}`)
  }
  console.log('✓ 1. Verified repeatable workbook parser & exact counts across all 11 authoritative worksheets (138 AAM + 60 SAM = 198 total)')

  // ------------------------------------------------------------------
  // 2. Verify Globally Unique IDs & Duplicate-Name Preservation
  // ------------------------------------------------------------------
  const idSet = new Set<string>()
  for (const m of MISSILE_DEFINITIONS) {
    assert(!idSet.has(m.id), `Duplicate missile ID detected: ${m.id}`)
    idSet.add(m.id)
    assert(m.profile !== undefined, `Missile ${m.id} must have structured profile data`)
  }
  assert(idSet.size === 198, 'All 198 missile IDs must be globally unique')

  const aim7fVariants = findMissilesByDisplayName('AIM-7F Sparrow', 'aam')
  assert(aim7fVariants.length === 3, `Expected 3 distinct AIM-7F Sparrow columns (H, I, J), got ${aim7fVariants.length}`)
  assert(
    aim7fVariants[0].profile?.seekerAndGuidance.radarTransmitterReceiver?.transmitterPower === 200 &&
      aim7fVariants[1].profile?.seekerAndGuidance.radarTransmitterReceiver?.transmitterPower === 4500 &&
      aim7fVariants[2].profile?.seekerAndGuidance.radarTransmitterReceiver?.transmitterPower === 600,
    'AIM-7F Sparrow duplicate columns H, I, J must preserve their distinct transmitter power values (200, 4500, 600)'
  )

  const aim7mVariants = findMissilesByDisplayName('AIM-7M Sparrow', 'aam')
  assert(aim7mVariants.length === 5, `Expected 5 distinct AIM-7M Sparrow columns (K, L, M, N, O), got ${aim7mVariants.length}`)

  const skyflashDfVariants = findMissilesByDisplayName('Skyflash (DF)', 'aam')
  assert(skyflashDfVariants.length === 2, `Expected 2 distinct Skyflash (DF) columns (AJ, AK), got ${skyflashDfVariants.length}`)

  const super530fVariants = findMissilesByDisplayName('Super 530F', 'aam')
  assert(super530fVariants.length === 2, `Expected 2 distinct Super 530F columns (AN, AO), got ${super530fVariants.length}`)
  console.log('✓ 2. Verified 198 globally unique IDs and unmerged duplicate-name columns (AIM-7F x3, AIM-7M x5, Skyflash DF x2, Super 530F x2)')

  // ------------------------------------------------------------------
  // 3. Verify Category Architecture (Platform vs Group vs Mechanism vs Capabilities)
  // ------------------------------------------------------------------
  assert(getCategoryGroupsByPlatform('aam').length === 5, 'Must have 5 AAM category groups')
  assert(getCategoryGroupsByPlatform('sam').length === 6, 'Must have 6 SAM category groups')
  assert(getMissilesByCategory('aam').length === 138, 'getMissilesByCategory("aam") must return 138')
  assert(getMissilesByCategory('sam').length === 60, 'getMissilesByCategory("sam") must return 60')

  // Verify SACLOS, LOSBR, MCLOS, and SARH are strictly distinct
  const saclosMissiles = getMissilesByGuidanceMechanism('SACLOS')
  const losbrMissiles = getMissilesByGuidanceMechanism('LOSBR')
  const mclosMissiles = getMissilesByGuidanceMechanism('MCLOS')
  const sarhMissiles = getMissilesByGuidanceMechanism('SARH')
  const irOpticalMissiles = getMissilesByGuidanceMechanism('IR_OPTICAL')

  assert(saclosMissiles.length === 19, `Expected 19 SACLOS missiles (2 in AAM Manual + 17 in SAM SACLOS), got ${saclosMissiles.length}`)
  assert(losbrMissiles.length === 9, `Expected 9 LOSBR missiles (2 in AAM Manual + 7 in SAM LOSBR), got ${losbrMissiles.length}`)
  assert(mclosMissiles.length === 2, `Expected 2 MCLOS missiles (AA 20 Nord, RK 344 X-4 in AAM Manual), got ${mclosMissiles.length}`)
  assert(sarhMissiles.length === 46, `Expected 46 SARH missiles (40 AAM + 6 SAM), got ${sarhMissiles.length}`)
  assert(irOpticalMissiles.length === 3, `Expected 3 IR_OPTICAL missiles in SAM (IROPTICAL), got ${irOpticalMissiles.length}`)
  console.log('✓ 3. Verified separation of Launch Platform, Category Group, Guidance Mechanism (IR, IR_OPTICAL, SARH, ARH, SACLOS, LOSBR, MCLOS), and Capabilities')

  // ------------------------------------------------------------------
  // 4. Exact Spreadsheet Value Spot-Checks Across All 11 Worksheets
  // ------------------------------------------------------------------
  // 4.1 AAM (IR rear-aspect): AIM-9B Sidewinder (Col F) & AIM-4G Super Falcon (Col E, 2-stage)
  const aim9b = getMissileDefinition('aam-ir-rear-f-aim-9b-sidewinder')
  assertApprox(aim9b.initialMassKg, 74.38915, 1e-5, 'AIM-9B Mass')
  assertApprox(aim9b.propellantMassKg, 18.59729, 1e-5, 'AIM-9B Fuel mass')
  assertApprox(aim9b.aerodynamics.caliberMeters, 0.127, 1e-6, 'AIM-9B Calibre (m)')
  assertApprox(aim9b.aerodynamics.lengthMeters, 2.8321, 1e-5, 'AIM-9B Length')
  assertApprox(aim9b.stages[0].thrustNewtons, 17498.36, 1e-2, 'AIM-9B Stage 1 Force')
  assertApprox(aim9b.stages[0].burnDurationSec, 2.2, 1e-5, 'AIM-9B Stage 1 Burn time')
  assertApprox(aim9b.aerodynamics.dragCoefficientMultiplier, 3.9, 1e-5, 'AIM-9B CxK')
  assert(aim9b.irAspectCapability === 'rear-aspect', 'AIM-9B must be rear-aspect')
  assert(aim9b.profile?.seekerAndGuidance.uncagedSeekerBeforeLaunch === false, 'AIM-9B Uncaged seeker must be false')
  assert(aim9b.profile?.seekerAndGuidance.maxLockAngleBeforeLaunchDeg === null, 'AIM-9B Max lock angle before launch ("-") must be null')

  const aim4g = getMissileDefinition('aam-ir-rear-e-aim-4g-super-falcon')
  assert(aim4g.stages.length === 2, 'AIM-4G Super Falcon must have 2 stages')
  assertApprox(aim4g.stages[0].thrustNewtons, 19741.316, 1e-3, 'AIM-4G Stage 1 Force')
  assertApprox(aim4g.stages[1].thrustNewtons, 2834.1257, 1e-4, 'AIM-4G Stage 2 Force')

  // 4.2 AAM (IR all-aspect): AIM-9L (Col F), R-73 (Col AD, time-scheduled PID + TVC), SATCP Mistral (Col M, 0-burn stage 1)
  const aim9l = getMissileDefinition('aam-ir-all-f-aim-9l-sidewinder')
  assertApprox(aim9l.initialMassKg, 84.46, 1e-5, 'AIM-9L Mass')
  assertApprox(aim9l.propellantMassKg, 27.4, 1e-5, 'AIM-9L Fuel mass')
  assertApprox(aim9l.stages[0].thrustNewtons, 10800, 1e-2, 'AIM-9L Stage 1 Force')
  assertApprox(aim9l.stages[0].burnDurationSec, 5.3, 1e-5, 'AIM-9L Stage 1 Burn time')
  assert(aim9l.irAspectCapability === 'all-aspect', 'AIM-9L must be all-aspect')
  assert(aim9l.capabilities?.irccm === false, 'AIM-9L base has IRCCM: No')

  const r73 = getMissileDefinition('aam-ir-all-ad-r-73')
  assert(r73.capabilities?.irccm === true && r73.capabilities?.thrustVectoring === true, 'R-73 must have IRCCM and TVC')
  assert(r73.profile?.seekerAndGuidance.pid.isTimeScheduled === true, 'R-73 PID must be flagged as time-scheduled')
  assert((r73.profile?.seekerAndGuidance.pid.timeDependentTable.length ?? 0) >= 3, 'R-73 must preserve trailing time-dependent PID table rows')

  const mistralAam = getMissileDefinition('aam-ir-all-m-satcp-mistral')
  assertApprox(mistralAam.initialMassKg, 18.7, 1e-5, 'SATCP Mistral Mass')
  assert(mistralAam.stages.length === 2, 'SATCP Mistral must preserve 2 stages')
  assert(mistralAam.stages[0].burnDurationSec === 0 && mistralAam.stages[0].propellantMassKg === 1.6, 'Mistral Stage 1 must have 0s burn and 1.6 kg throw-off fuel')
  assert(mistralAam.stages[1].thrustNewtons === 5925 && mistralAam.stages[1].burnDurationSec === 2.2, 'Mistral Stage 2 must have 5925 N for 2.2 s')

  // 4.3 AAM (SARH): R-27ER (Col AA)
  const r27er = getMissileDefinition('aam-sarh-aa-r-27er')
  assertApprox(r27er.initialMassKg, 350, 1e-5, 'R-27ER Mass')
  assertApprox(r27er.propellantMassKg, 138.5, 1e-5, 'R-27ER Total Fuel (64 + 74.5)')
  assert(r27er.capabilities?.inertialGuidance === true && r27er.capabilities?.datalink === true && r27er.capabilities?.canDatalinkReconnect === true, 'R-27ER must have IOG + DL + reconnect')
  assert(r27er.profile?.flight.etaPropMultiplierSchedule.length === 5, 'R-27ER must preserve all 5 ETA prop multiplier schedule rows')

  // 4.4 AAM (ARH): AIM-120A (Col G), AIM-120D (Col K, GNSS + 0 drift), PL-15 (Col S, conditional stage 2)
  const aim120a = getMissileDefinition('aam-arh-g-aim-120a-amraam')
  assertApprox(aim120a.initialMassKg, 156.4894, 1e-4, 'AIM-120A Mass')
  assert(aim120a.stages.length === 2, 'AIM-120A must have 2 stages (1.4s boost + 5.3s sustain)')

  const aim120d = getMissileDefinition('aam-arh-k-aim-120d-amraam')
  assert(aim120d.capabilities?.gnss === true, 'AIM-120D must have GNSS capability')
  assert(aim120d.profile?.seekerAndGuidance.inertialGuidanceDriftSpeedMps === 0, 'AIM-120D Inertial guidance drift speed must preserve exact 0 (not null)')

  const pl15 = getMissileDefinition('aam-arh-s-pl-15')
  assert(pl15.profile?.propulsion.stage2ActivationConditions?.minTimeFromLaunchSec === 6, 'PL-15 must preserve conditional Stage 2 activation time (6s)')
  assertApprox(pl15.stages[1].startDelayAfterPrevSec, 3.0, 1e-5, 'PL-15 Stage 2 must have 3.0s inter-stage coast delay (6.0s - 3.0s)')

  // 4.5 AAM (Manual): AA 20 Nord (Col B), Starstreak (dart) (Col G)
  const aa20 = getMissileDefinition('aam-manual-b-aa-20-nord')
  assert(aa20.guidanceMechanism === 'MCLOS', 'AA 20 Nord must be MCLOS')
  const starstreakDart = getMissileDefinition('aam-manual-g-starstreak-dart')
  assert(starstreakDart.stages.length === 0 && starstreakDart.capabilities?.unpoweredDart === true, 'Starstreak (dart) must be an unpowered 0-stage dart')
  assertApprox(starstreakDart.startSpeedMps, 1189, 1e-5, 'Starstreak (dart) Start speed')

  // 4.6 SAM (SARH): V-500R / 5V55R (Col G)
  const v500r = getMissileDefinition('sam-sarh-g-v-500r-5v55r')
  assertApprox(v500r.initialMassKg, 1664, 1e-5, 'V-500R Mass')
  assert(v500r.capabilities?.orientingPhase === true, 'V-500R must have orienting phase enabled')
  assertApprox(v500r.profile?.seekerAndGuidance.orienting?.pid.proportional as number, 0.5, 1e-5, 'V-500R Orienting PID P-term (0.5) must be distinct from Guidance PID P-term (0.0051)')

  // 4.7 SAM (ARH): Aster 30 (Col E) & I-Derby ER (Col I)
  const aster30 = getMissileDefinition('sam-arh-e-aster-30')
  assertApprox(aster30.initialMassKg, 450, 1e-5, 'Aster 30 Mass')
  assert(aster30.profile?.flight.loftAngleRaw === '5 / 2.5 / 80 / 40', 'Aster 30 complex loft angle table string must be preserved')

  // 4.8 SAM (IR): IRIS-T SLM (Col K) & Python 5 (Col P)
  const iristSlm = getMissileDefinition('sam-ir-k-iris-t-slm')
  assertApprox(iristSlm.initialMassKg, 155, 1e-5, 'IRIS-T SLM Mass')
  assertApprox(iristSlm.stages[0].thrustNewtons, 12600, 1e-2, 'IRIS-T SLM Thrust')
  assertApprox(iristSlm.stages[0].burnDurationSec, 12, 1e-5, 'IRIS-T SLM Burn time')

  // 4.9 SAM (IROPTICAL): 9M37M (Col B) & Type 81C (SAM-1C) (IR) (Col C)
  for (const m of getMissilesByCategoryGroup('sam-iroptical')) {
    assert(m.guidanceMechanism === 'IR_OPTICAL', `${m.id} must have IR_OPTICAL mechanism`)
    assert(m.profile?.seekerAndGuidance.secondaryOpticalChannel !== null, `${m.id} must preserve secondary Optical/TV seeker channel`)
    assert(
      m.profile?.seekerAndGuidance.guidanceTypeRaw === 'IR' &&
        m.profile?.seekerAndGuidance.secondaryOpticalChannel?.guidanceTypeRaw === 'Optical / TV',
      `${m.id} must have primary IR and secondary Optical / TV guidance sections`
    )
  }

  // 4.10 SAM (LOSBR): MIM-146A ADATS (Col D) & BOLIDE (Col C)
  const adats = getMissileDefinition('sam-losbr-d-mim-146a-adats')
  assertApprox(adats.initialMassKg, 51, 1e-5, 'MIM-146A ADATS Mass')
  assertApprox(adats.stages[0].thrustNewtons, 14655, 1e-2, 'MIM-146A ADATS Thrust')

  // 4.11 SAM (SACLOS): 95Ya6 / 57E6 (Col G) & VT1 (Col R)
  const pantsir = getMissileDefinition('sam-saclos-g-95ya6-57e6')
  assertApprox(pantsir.initialMassKg, 72.5, 1e-5, '95Ya6 / 57E6 Mass')
  const vt1 = getMissileDefinition('sam-saclos-r-vt1')
  assertApprox(vt1.initialMassKg, 73, 1e-5, 'VT1 Mass')
  assertApprox(vt1.stages[0].thrustNewtons, 22325, 1e-2, 'VT1 Thrust')
  console.log('✓ 4. Verified exact spreadsheet values, units, PIDs, dual-channels, and schedules across all 11 worksheets')

  // ------------------------------------------------------------------
  // 5. Simulate All 198 Imported Profiles Through MissileSystem Physics
  // ------------------------------------------------------------------
  const clock = new SimulationClock({
    tickRateHz: 120,
    maxSubSteps: 16,
    maxFrameTime: 0.25,
    timeScale: 1
  })
  const aircraft = new AircraftSystem()
  const missile = new MissileSystem()
  clock.addSystem(aircraft)
  clock.addSystem(missile)
  const scenario = new ScenarioController(clock, aircraft, {}, missile)

  for (const def of MISSILE_DEFINITIONS) {
    const mode = def.category === 'sam' ? 'sam' : 'aam'
    if (scenario.config.mode !== mode) {
      scenario.setMode(mode)
    }
    scenario.resetScenario()
    scenario.selectMissile(def.id)
    assert(missile.selectedMissileId === def.id, `Failed to select missile ${def.id}`)

    const launchSnap = scenario.launchMissile()
    assert(launchSnap !== null, `Launch failed for ${def.id}`)

    // Step 1.5 seconds of 120 Hz flight (180 ticks) for every single missile
    for (let tick = 0; tick < 180; tick++) {
      clock.advance(1 / 120)
    }
    const st = missile.state
    assert(
      Number.isFinite(st.position.x) &&
        Number.isFinite(st.position.y) &&
        Number.isFinite(st.position.z) &&
        Number.isFinite(st.velocity.x) &&
        Number.isFinite(st.velocity.y) &&
        Number.isFinite(st.velocity.z) &&
        Number.isFinite(st.speed) &&
        Number.isFinite(st.mach) &&
        Number.isFinite(st.currentMassKg) &&
        Number.isFinite(st.currentThrustNewtons) &&
        Number.isFinite(st.currentDragNewtons),
      `Non-finite state encountered while simulating ${def.id} (${def.name})`
    )
    assert(st.distanceTraveledMeters > 0, `${def.id} must travel positive distance after launch`)
  }
  console.log('✓ 5. Simulated all 198 imported AAM & SAM profiles at 120 Hz with zero NaN/Infinity states')

  // ------------------------------------------------------------------
  // 6. Verify Edge-Case Propulsion Profiles (Mistral 0s Stage 1, PL-15 Inter-Stage Delay, Starstreak Dart)
  // ------------------------------------------------------------------
  // a) SATCP Mistral (Stage 0: 0s burn, 1.6 kg throw-off fuel; Stage 1: 2.2s burn, 5925 N, 5.6 kg fuel)
  const mistralEval0 = evaluatePropulsionAtTime(mistralAam, 0.0)
  assert(
    mistralEval0.lifecycleStatus === 'POWERED' &&
      mistralEval0.motorStatus === 'SUSTAIN' &&
      mistralEval0.currentThrustNewtons === 5925 &&
      Math.abs(mistralEval0.currentMassKg - (18.7 - 1.6)) < 1e-5,
    'SATCP Mistral at t=0 must immediately expend 1.6 kg throw-off stage 1 mass and ignite stage 2 (5925 N)'
  )
  const mistralEvalAfter = evaluatePropulsionAtTime(mistralAam, 2.5)
  assert(
    mistralEvalAfter.lifecycleStatus === 'COASTING' &&
      mistralEvalAfter.currentThrustNewtons === 0 &&
      Math.abs(mistralEvalAfter.currentMassKg - mistralAam.dryMassKg) < 1e-5,
    'SATCP Mistral after 2.2s burn must coast at dryMassKg (11.5 kg)'
  )

  // b) PL-15 conditional stage 2 activation gap (0..3s Stage 1 boost, 3..6s inter-stage coast, 6..8.5s Stage 2 sustain)
  const pl15Stage1 = evaluatePropulsionAtTime(pl15, 1.5)
  const pl15Gap = evaluatePropulsionAtTime(pl15, 4.5)
  const pl15Stage2 = evaluatePropulsionAtTime(pl15, 7.0)
  const pl15Coast = evaluatePropulsionAtTime(pl15, 9.0)
  assert(pl15Stage1.motorStatus === 'BOOST' && pl15Stage1.currentThrustNewtons === 34500, 'PL-15 at t=1.5s must be in BOOST (34500 N)')
  assert(pl15Gap.motorStatus === 'COASTING' && pl15Gap.currentThrustNewtons === 0 && Math.abs(pl15Gap.currentMassKg - (198 - 45)) < 1e-5, 'PL-15 at t=4.5s must be in inter-stage coast at 153 kg')
  assert(pl15Stage2.motorStatus === 'SUSTAIN' && pl15Stage2.currentThrustNewtons === 17250, 'PL-15 at t=7.0s must be in SUSTAIN (17250 N)')
  assert(pl15Coast.motorStatus === 'COASTING' && Math.abs(pl15Coast.currentMassKg - pl15.dryMassKg) < 1e-5, 'PL-15 at t=9.0s must coast at dryMassKg (138 kg)')

  // c) Starstreak (dart) unpowered projectile
  const dartEval = evaluatePropulsionAtTime(starstreakDart, 0.1)
  assert(
    dartEval.lifecycleStatus === 'COASTING' &&
      dartEval.currentThrustNewtons === 0 &&
      Math.abs(dartEval.currentMassKg - 0.9) < 1e-5,
    'Starstreak (dart) must coast unpowered at 0.9 kg from launch'
  )
  console.log('✓ 6. Verified propulsion edge cases: SATCP Mistral (0s stage 1), PL-15 (inter-stage delay), and Starstreak (dart)')

  // ------------------------------------------------------------------
  // 7. Verify Category Group Selection in ScenarioController
  // ------------------------------------------------------------------
  for (const group of MISSILE_CATEGORY_GROUPS) {
    scenario.selectMissileCategoryGroup(group.id)
    assert(
      missile.selectedDefinition.categoryGroupId === group.id,
      `selectMissileCategoryGroup("${group.id}") must select a missile in that category group`
    )
    const expectedMode = group.platform === 'sam' ? 'sam' : 'aam'
    assert(
      scenario.config.mode === expectedMode,
      `selectMissileCategoryGroup("${group.id}") must sync scenario mode to ${expectedMode}`
    )
  }
  console.log('✓ 7. Verified ScenarioController category group switching across all 11 AAM and SAM groups')

  console.log('\nALL PHASE 4B VERIFICATION CHECKS PASSED!')
}

runPhase4BVerification()
