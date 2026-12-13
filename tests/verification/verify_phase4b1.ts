import { AircraftSystem } from '../../src/renderer/src/aircraft/AircraftSystem'
import type { Vec3 } from '../../src/renderer/src/aircraft/types'
import { SimulationClock } from '../../src/renderer/src/core/SimulationClock'
import {
  findMissilesByDisplayName,
  getMissileDefinition,
  MISSILE_DEFINITIONS
} from '../../src/renderer/src/missile/definitions'
import { MissileSystem } from '../../src/renderer/src/missile/MissileSystem'
import {
  computeTargetRelativeKinematics,
  extractMissileTrackingAdapter,
  GEOMETRIC_TRACKER_MODEL_ID,
  GeometricSeekerTracker
} from '../../src/renderer/src/missile/TrackingFoundation'
import type {
  MissileSeeker,
  MissileStateSnapshot,
  MissileTargeting,
  MissileTrackingSnapshot
} from '../../src/renderer/src/missile/types'
import { ScenarioController } from '../../src/renderer/src/scenario/ScenarioController'

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    throw new Error(`ASSERTION FAILED: ${msg}`)
  }
}

function assertApprox(
  actual: number | null | undefined,
  expected: number,
  tol: number,
  label: string
): void {
  assert(
    actual !== null && actual !== undefined && Math.abs(actual - expected) <= tol,
    `${label}: expected ${expected} (±${tol}), got ${actual}`
  )
}

function runPhase4B1Verification(): void {
  console.log('==================================================================')
  console.log('PHASE 4B.1 VERIFICATION SUITE — MISSILE TRACKING FOUNDATION')
  console.log('==================================================================')

  // ------------------------------------------------------------------
  // 1. Verify Typed Tracking Profile Adapter Across All 198 Missiles
  // ------------------------------------------------------------------
  const seenAdapterIds = new Set<string>()
  for (const def of MISSILE_DEFINITIONS) {
    const adapter = extractMissileTrackingAdapter(def)
    assert(adapter.missileId === def.id, `Adapter ID must match definition ID (${def.id})`)
    assert(!seenAdapterIds.has(adapter.missileId), `Duplicate adapter ID: ${adapter.missileId}`)
    seenAdapterIds.add(adapter.missileId)

    // Verify source values are never altered or invented
    const sg = def.profile!.seekerAndGuidance
    assert(
      adapter.guidanceStartDelaySec === sg.guidanceStartDelaySec,
      `${def.id}: guidanceStartDelaySec must match source`
    )
    assert(
      adapter.seekerWarmUpTimeSec === sg.seekerWarmUpTimeSec,
      `${def.id}: seekerWarmUpTimeSec must match source`
    )
    assert(
      adapter.seekerSearchDurationSec === sg.seekerSearchDurationSec,
      `${def.id}: seekerSearchDurationSec must match source`
    )
    assert(
      adapter.fieldOfViewDeg === sg.fieldOfViewDeg,
      `${def.id}: fieldOfViewDeg must match source`
    )
    assert(
      adapter.gimbalLimitDeg === sg.gimbalLimitDeg,
      `${def.id}: gimbalLimitDeg must match source`
    )
    assert(
      adapter.trackRateDegPerSec === sg.trackRateDegPerSec,
      `${def.id}: trackRateDegPerSec must match source`
    )
    assert(
      adapter.baselineLockRangeRearAspectKm === sg.baselineLockRangeRearAspectKm &&
        adapter.baselineLockRangeAllAspectKm === sg.baselineLockRangeAllAspectKm &&
        adapter.maxLockRangeHardLimitKm === sg.maxLockRangeHardLimitKm,
      `${def.id}: lock ranges must match source`
    )
    assert(
      adapter.gimbalMemorySec === sg.gimbalMemorySec &&
        adapter.maxBreakLockTimeSec === sg.maxBreakLockTimeSec &&
        adapter.proportionalNavigationMultiplier === sg.proportionalNavigationMultiplier,
      `${def.id}: memory, break-lock, and PN multiplier must match source`
    )
    assert(
      adapter.availableFields.length + adapter.missingFields.length === 20,
      `${def.id}: audited field count must equal 20`
    )
  }

  // Spot-check duplicate-name AIM-7M Sparrow columns (K, L, M, N, O) through adapter
  const aim7mDefs = findMissilesByDisplayName('AIM-7M Sparrow', 'aam')
  assert(aim7mDefs.length === 5, 'Must have 5 AIM-7M Sparrow definitions')
  const aim7mAdapters = aim7mDefs.map(extractMissileTrackingAdapter)
  assert(
    new Set(aim7mAdapters.map((a) => a.missileId)).size === 5 &&
      new Set(aim7mAdapters.map((a) => a.disambiguatedName)).size === 5,
    'Duplicate AIM-7M Sparrow columns must retain distinct IDs and disambiguated names in adapter'
  )
  // On AIM-7M (AAM SARH), `Guidance start delay: [s]` and `Field of view: [degrees]` are `-` in workbook -> must be null!
  for (const a of aim7mAdapters) {
    assert(
      a.guidanceStartDelaySec === null && a.fieldOfViewDeg === null,
      `AIM-7M (${a.columnLetter}) missing source fields must remain null in adapter`
    )
    assert(
      a.gimbalLimitDeg === 60 && a.trackRateDegPerSec === 20 && a.maxBreakLockTimeSec === 20,
      `AIM-7M (${a.columnLetter}) present source fields must match workbook (60°, 20°/s, 20s)`
    )
  }
  console.log(
    '✓ 1. Verified typed MissileTrackingProfileAdapter across all 198 profiles (unchanged source values, null missing fields, unique duplicate-name IDs)'
  )

  // ------------------------------------------------------------------
  // 2. Verify Target-Relative Kinematics Math (3D Position, Range, Velocity, Closing Speed, LOS & LOS Angular Rate)
  // ------------------------------------------------------------------
  // Analytical test case:
  // Missile at (0, 1000, 0) moving North (0, 0, -300 m/s), nose pointing North (0, 0, -1).
  // Target at (0, 1000, -2000) (2000 m due North) moving East (+200 m/s) and South (+100 m/s): v_t = (200, 0, 100).
  // Then:
  //   r = (0, 0, -2000), ||r|| = 2000 m, u_LOS = (0, 0, -1), boresightOffAxisDeg = 0°
  //   v_rel = v_t - v_m = (200, 0, 400) m/s
  //   closingSpeed = -(u_LOS · v_rel) = -((0,0,-1) · (200,0,400)) = +400 m/s
  //   omega_LOS = (r x v_rel) / ||r||^2:
  //     r x v_rel = (0, 0, -2000) x (200, 0, 400) = (0, -400000, 0)
  //     omega_LOS = (0, -400000 / 4000000, 0) = (0, -0.1, 0) rad/s -> ||omega_LOS|| = 0.1 rad/s = 5.72957795°/s
  const mockMissileState = {
    position: { x: 0, y: 1000, z: 0 },
    velocity: { x: 0, y: 0, z: -300 },
    orientation: { x: 0, y: 0, z: 0, w: 1 }
  }
  const kin = computeTargetRelativeKinematics(
    mockMissileState,
    { x: 0, y: 1000, z: -2000 },
    { x: 200, y: 0, z: 100 },
    'fighter-b'
  )
  assertApprox(kin.rangeMeters, 2000, 1e-9, 'Analytical rangeMeters')
  assertApprox(kin.closingSpeedMps, 400, 1e-9, 'Analytical closingSpeedMps')
  assertApprox(kin.losUnitVector.z, -1, 1e-9, 'Analytical losUnitVector.z')
  assertApprox(kin.boresightOffAxisDeg, 0, 1e-9, 'Analytical boresightOffAxisDeg')
  assertApprox(kin.losAngularRateRadPerSec, 0.1, 1e-9, 'Analytical losAngularRateRadPerSec')
  assertApprox(
    kin.losAngularRateDegPerSec,
    0.1 * (180 / Math.PI),
    1e-7,
    'Analytical losAngularRateDegPerSec'
  )
  console.log(
    '✓ 2. Verified 3D target-relative kinematics (relative position, range, relative velocity, closing speed, LOS direction, and LOS angular rate)'
  )

  // ------------------------------------------------------------------
  // 3. Verify Initial Target Acquisition (SEARCHING -> ACQUIRING -> TRACKING)
  // ------------------------------------------------------------------
  const clock = new SimulationClock({
    tickRateHz: 120,
    maxSubSteps: 16,
    maxFrameTime: 0.25,
    timeScale: 1
  })
  const aircraft = new AircraftSystem()
  const missile = new MissileSystem('aam-ir-all-f-aim-9l-sidewinder')
  clock.addSystem(aircraft)
  clock.addSystem(missile)
  const scenario = new ScenarioController(
    clock,
    aircraft,
    {
      mode: 'aam',
      aspect: 'rear',
      maneuverPreset: 'gentle',
      distanceMeters: 4000,
      targetAltitude: 2500
    },
    missile
  )

  // At t = 0 (before any 120 Hz step), tracker starts in SEARCHING
  assert(
    missile.trackingSnapshot?.trackingState === 'SEARCHING',
    `Expected SEARCHING at t=0, got ${missile.trackingSnapshot?.trackingState}`
  )
  assert(
    missile.trackingSnapshot?.trackerModelId === GEOMETRIC_TRACKER_MODEL_ID,
    'Tracker must identify as geometric-los-foundation'
  )

  // Step 1 tick (1/120 s): target is inside AIM-9L's 40° pre-launch lock angle & 11 km range -> transitions to ACQUIRING
  clock.advance(1 / 120)
  assert(
    missile.trackingSnapshot?.trackingState === 'ACQUIRING',
    `Expected ACQUIRING after 1 tick, got ${missile.trackingSnapshot?.trackingState}`
  )
  assert(
    missile.trackingSnapshot!.acquisitionProgress01 > 0 &&
      missile.trackingSnapshot!.acquisitionProgress01 < 1,
    'acquisitionProgress01 must be between 0 and 1 during ACQUIRING'
  )

  // Step another 36 ticks (seeker slews at 22°/s onto target LOS + 0.15s acquisition dwell): transitions to TRACKING
  for (let i = 0; i < 36; i++) {
    clock.advance(1 / 120)
  }
  assert(
    missile.trackingSnapshot?.trackingState === 'TRACKING' &&
      missile.trackingSnapshot?.isLocked === true,
    `Expected TRACKING after acquisition dwell, got ${missile.trackingSnapshot?.trackingState}`
  )
  console.log('✓ 3. Verified initial target acquisition (SEARCHING -> ACQUIRING -> TRACKING)')

  // ------------------------------------------------------------------
  // 4. Verify Tracking Continuity During Aircraft Maneuvers
  // ------------------------------------------------------------------
  scenario.applyConfig({
    mode: 'aam',
    aspect: 'rear',
    maneuverPreset: 'evasive',
    distanceMeters: 4500,
    targetAltitude: 3000
  })
  scenario.selectMissile('aam-ir-all-f-aim-9l-sidewinder') // Gimbal 45°, Track rate 22°/s, FOV 3.6°

  // Advance 0.3s pre-launch to acquire lock, then launch and track through 4.0s of evasive target weave
  for (let i = 0; i < 36; i++) clock.advance(1 / 120)
  assert(missile.trackingSnapshot?.trackingState === 'TRACKING', 'Must be TRACKING before launch')

  scenario.launchMissile()
  let maxObservedLosRate = 0
  for (let i = 0; i < 480; i++) {
    clock.advance(1 / 120)
    const trk = missile.trackingSnapshot!
    assert(
      trk.trackingState === 'TRACKING',
      `Expected continuous TRACKING during evasive maneuver at t=${clock.simTime.toFixed(2)}s, got ${trk.trackingState} (${trk.stateTransitionReason})`
    )
    if (trk.kinematics && trk.kinematics.losAngularRateDegPerSec > maxObservedLosRate) {
      maxObservedLosRate = trk.kinematics.losAngularRateDegPerSec
    }
  }
  assert(
    maxObservedLosRate > 0.05,
    `Target maneuvers must produce non-zero LOS angular rate (observed max=${maxObservedLosRate.toFixed(3)}°/s)`
  )
  console.log(
    `✓ 4. Verified tracking continuity during evasive aircraft maneuvers (max LOS rate=${maxObservedLosRate.toFixed(2)}°/s)`
  )

  // ------------------------------------------------------------------
  // 5. Verify Genuine Track Loss, Gimbal Memory, Reacquisition, and Break-Lock Timeout
  //    (TRACKING -> TRACK_LOST -> REACQUIRING -> TRACKING & TRACK_LOST -> SEARCHING)
  // ------------------------------------------------------------------
  // Use controlled target trajectory with AIM-9B Sidewinder (Gimbal limit = 25°, Track rate = 11°/s, Memory = 1s, Max break lock = 3s)
  const aim9bDef = getMissileDefinition('aam-ir-rear-f-aim-9b-sidewinder')
  const controlledTracker = new GeometricSeekerTracker(aim9bDef)
  let mockTargetPos: Vec3 = { x: 0, y: 2000, z: -3000 } // Directly ahead on boresight (0° off-axis, 3 km range)
  let mockTargetVel: Vec3 = { x: 0, y: 0, z: -220 }
  const controlledTargeting: MissileTargeting = {
    getTargetId: () => 'fighter-b',
    getTargetPosition: () => mockTargetPos,
    getTargetVelocity: () => mockTargetVel
  }
  const fixedMissilePose: MissileStateSnapshot = {
    ...missile.state,
    missileId: aim9bDef.id,
    missileName: aim9bDef.name,
    lifecycleStatus: 'COASTING',
    motorStatus: 'COASTING',
    position: { x: 0, y: 2000, z: 0 },
    velocity: { x: 0, y: 0, z: -250 },
    orientation: { x: 0, y: 0, z: 0, w: 1 },
    elapsedFlightTimeSec: 1.0
  }

  // Step 0.25s (30 ticks at 120 Hz) -> SEARCHING -> ACQUIRING -> TRACKING
  let snap: MissileTrackingSnapshot = controlledTracker.getSnapshot()
  for (let i = 1; i <= 30; i++) {
    snap = controlledTracker.updateSeeker(
      { ...fixedMissilePose, simTime: i / 120, elapsedFlightTimeSec: 1 + i / 120 },
      1 / 120,
      controlledTargeting
    )
  }
  assert(snap.trackingState === 'TRACKING', 'AIM-9B must reach TRACKING on boresight target')

  // Now move target outside AIM-9B's 25° gimbal limit (e.g., 40° off-boresight: x = 2520 m, z = -3000 m)
  mockTargetPos = { x: 2520, y: 2000, z: -3000 }
  snap = controlledTracker.updateSeeker(
    { ...fixedMissilePose, simTime: 31 / 120, elapsedFlightTimeSec: 1 + 31 / 120 },
    1 / 120,
    controlledTargeting
  )
  assert(
    snap.trackingState === 'TRACK_LOST',
    `Expected TRACK_LOST when target exceeds 25° gimbal limit (boresight=${snap.kinematics?.boresightOffAxisDeg.toFixed(1)}°), got ${snap.trackingState}`
  )
  assert(
    snap.inGimbalMemoryWindow === true,
    'Tracker must be within its 1.0s gimbal memory window immediately after losing track'
  )

  // Advance 0.5s while lost (still within 1.0s gimbal memory and 3.0s break-lock time)
  for (let i = 0; i < 60; i++) {
    snap = controlledTracker.updateSeeker(
      { ...fixedMissilePose, simTime: (32 + i) / 120, elapsedFlightTimeSec: 1 + (32 + i) / 120 },
      1 / 120,
      controlledTargeting
    )
  }
  assert(
    snap.trackingState === 'TRACK_LOST' && snap.inGimbalMemoryWindow === true,
    'Must remain in TRACK_LOST inside gimbal memory window at 0.5s'
  )

  // Bring target back inside gimbal envelope (e.g., 10° off-boresight: x = 520 m, z = -3000 m) before 3.0s break-lock expires
  mockTargetPos = { x: 520, y: 2000, z: -3000 }
  snap = controlledTracker.updateSeeker(
    { ...fixedMissilePose, simTime: 93 / 120, elapsedFlightTimeSec: 1 + 93 / 120 },
    1 / 120,
    controlledTargeting
  )
  assert(
    snap.trackingState === 'REACQUIRING',
    `Expected REACQUIRING when target re-enters gimbal envelope within break-lock window, got ${snap.trackingState}`
  )

  // Step until seeker slews back onto target and completes 0.10s reacquisition dwell -> TRACKING
  for (let i = 0; i < 180; i++) {
    snap = controlledTracker.updateSeeker(
      { ...fixedMissilePose, simTime: (94 + i) / 120, elapsedFlightTimeSec: 1 + (94 + i) / 120 },
      1 / 120,
      controlledTargeting
    )
    if (snap.trackingState === 'TRACKING') break
  }
  assert(
    snap.trackingState === 'TRACKING',
    `Expected REACQUIRING -> TRACKING after seeker re-centers on target, got ${snap.trackingState}`
  )

  // Now force track loss again and wait past the 3.0s maxBreakLockTimeSec -> must revert to SEARCHING
  mockTargetPos = { x: 3500, y: 2000, z: -1000 } // > 70° off-boresight
  for (let i = 0; i < 400; i++) {
    snap = controlledTracker.updateSeeker(
      { ...fixedMissilePose, simTime: (300 + i) / 120, elapsedFlightTimeSec: 3 + i / 120 },
      1 / 120,
      controlledTargeting
    )
  }
  assert(
    snap.trackingState === 'SEARCHING',
    `Expected TRACK_LOST -> SEARCHING after 3.0s break-lock timeout expires, got ${snap.trackingState}`
  )
  console.log(
    '✓ 5. Verified genuine track loss, gimbal memory, reacquisition (TRACKING -> TRACK_LOST -> REACQUIRING -> TRACKING), and break-lock timeout (TRACK_LOST -> SEARCHING)'
  )

  // ------------------------------------------------------------------
  // 6. Verify Strict Separation of Warm-Up, Acquisition, Guidance Delay, and Control Response
  // ------------------------------------------------------------------
  const aim9lDef = getMissileDefinition('aam-ir-all-f-aim-9l-sidewinder') // Warm-up: 1.0s, Guidance start delay: 0.4s, Guidance duration: 60s
  const coldTracker = new GeometricSeekerTracker(aim9lDef, { startWarmedUp: false })
  mockTargetPos = { x: 0, y: 2000, z: -2500 }
  mockTargetVel = { x: 0, y: 0, z: -220 }

  // At t = 0.5s (warming up, attached): seekerWarmUpStatus = WARMING_UP, trackingState = SEARCHING, guidanceActivationStatus = PRE_LAUNCH
  let coldSnap = coldTracker.getSnapshot()
  for (let i = 1; i <= 60; i++) {
    coldSnap = coldTracker.updateSeeker(
      { ...fixedMissilePose, lifecycleStatus: 'ATTACHED', simTime: i / 120, elapsedFlightTimeSec: 0 },
      1 / 120,
      controlledTargeting
    )
  }
  assert(
    coldSnap.seekerWarmUpStatus === 'WARMING_UP' &&
      coldSnap.trackingState === 'SEARCHING' &&
      coldSnap.guidanceActivationStatus === 'PRE_LAUNCH',
    'During cold warm-up (0.5s < 1.0s), seeker must be WARMING_UP and SEARCHING'
  )

  // Advance another 0.8s (total 1.3s > 1.0s warm-up + 0.15s acquisition): seekerWarmUpStatus = WARM_READY, trackingState = TRACKING, guidanceActivationStatus = PRE_LAUNCH
  for (let i = 61; i <= 156; i++) {
    coldSnap = coldTracker.updateSeeker(
      { ...fixedMissilePose, lifecycleStatus: 'ATTACHED', simTime: i / 120, elapsedFlightTimeSec: 0 },
      1 / 120,
      controlledTargeting
    )
  }
  assert(
    coldSnap.seekerWarmUpStatus === 'WARM_READY' &&
      coldSnap.trackingState === 'TRACKING' &&
      coldSnap.guidanceActivationStatus === 'PRE_LAUNCH' &&
      coldSnap.isGuidanceWindowOpen === false,
    'Pre-launch lock must be TRACKING while guidanceActivationStatus remains PRE_LAUNCH'
  )

  // Now launch at elapsedFlightTimeSec = 0.2s (< 0.4s guidance start delay):
  // Seeker is ALREADY warm and TRACKING, but guidanceActivationStatus is GUIDANCE_START_DELAY and controlResponseStatus is UNGUIDED_PHASE_4B1_NO_STEERING!
  coldSnap = coldTracker.updateSeeker(
    { ...fixedMissilePose, lifecycleStatus: 'POWERED', simTime: 1.5, elapsedFlightTimeSec: 0.2 },
    1 / 120,
    controlledTargeting
  )
  assert(
    coldSnap.seekerWarmUpStatus === 'WARM_READY' &&
      coldSnap.trackingState === 'TRACKING' &&
      coldSnap.guidanceActivationStatus === 'GUIDANCE_START_DELAY' &&
      coldSnap.isGuidanceWindowOpen === false &&
      coldSnap.controlResponseStatus === 'UNGUIDED_PHASE_4B1_NO_STEERING' &&
      coldSnap.steeringActive === false,
    'Post-launch at t=0.2s (< 0.4s delay): seeker stays WARM_READY & TRACKING while guidance is in GUIDANCE_START_DELAY and steering is OFF'
  )

  // At elapsedFlightTimeSec = 0.5s (>= 0.4s guidance start delay): guidanceActivationStatus becomes GUIDANCE_WINDOW_ACTIVE while steering remains OFF in Phase 4B.1
  coldSnap = coldTracker.updateSeeker(
    { ...fixedMissilePose, lifecycleStatus: 'POWERED', simTime: 1.8, elapsedFlightTimeSec: 0.5 },
    1 / 120,
    controlledTargeting
  )
  assert(
    coldSnap.guidanceActivationStatus === 'GUIDANCE_WINDOW_ACTIVE' &&
      coldSnap.isGuidanceWindowOpen === true &&
      coldSnap.steeringActive === false,
    'At t=0.5s (>= 0.4s delay): guidance window opens while Phase 4B.1 control response stays unguided'
  )
  console.log(
    '✓ 6. Verified strict separation of seeker warm-up, target acquisition, guidance activation delay, and missile control response'
  )

  // ------------------------------------------------------------------
  // 7. Verify Missing Source Parameters & Replaceable Seeker Interface
  // ------------------------------------------------------------------
  // Test AA 20 Nord (MCLOS: missing warm-up, FOV, gimbal limit, track rate, gimbal memory, break-lock time)
  const aa20Def = getMissileDefinition('aam-manual-b-aa-20-nord')
  const aa20Adapter = extractMissileTrackingAdapter(aa20Def)
  assert(
    aa20Adapter.seekerWarmUpTimeSec === null &&
      aa20Adapter.fieldOfViewDeg === null &&
      aa20Adapter.gimbalLimitDeg === null &&
      aa20Adapter.trackRateDegPerSec === null &&
      aa20Adapter.gimbalMemorySec === null &&
      aa20Adapter.maxBreakLockTimeSec === null,
    'AA 20 Nord missing source parameters must remain null in adapter'
  )
  const aa20Tracker = new GeometricSeekerTracker(aa20Def)
  const aa20Snap = aa20Tracker.updateSeeker(
    { ...fixedMissilePose, missileId: aa20Def.id, missileName: aa20Def.name },
    1 / 120,
    controlledTargeting
  )
  assert(
    aa20Snap.seekerWarmUpStatus === 'NOT_APPLICABLE' &&
      aa20Snap.activeAssumptions.length >= 4 &&
      Number.isFinite(aa20Snap.effectiveGimbalLimitDeg) &&
      Number.isFinite(aa20Snap.effectiveTrackRateDegPerSec),
    'AA 20 Nord tracker must record explicit fallback assumptions and evaluate without NaN'
  )

  // Test replacing the seeker implementation via MissileSystem.setExtensionPorts
  let customSeekerCalls = 0
  const customSeeker: MissileSeeker = {
    id: 'custom-mock-seeker',
    modelLabel: 'Custom Mock Seeker',
    locked: true,
    updateSeeker: (state) => {
      customSeekerCalls++
      return {
        ...aa20Snap,
        trackerModelId: 'custom-mock-seeker',
        simTime: state.simTime,
        trackingState: 'TRACKING',
        isLocked: true
      }
    },
    getSnapshot: () => aa20Snap,
    reset: () => {}
  }
  const modMissile = new MissileSystem('aam-ir-all-f-aim-9l-sidewinder', customSeeker)
  modMissile.fixedUpdate(1 / 120, 1 / 120, 1)
  assert(
    customSeekerCalls > 0 && modMissile.trackingSnapshot?.trackerModelId === 'custom-mock-seeker',
    'MissileSystem must support replacing GeometricSeekerTracker via the MissileSeeker interface'
  )
  console.log(
    '✓ 7. Verified missing source parameter handling (null adapter fields + explicit geometric assumptions) and replaceable MissileSeeker interface'
  )

  // ------------------------------------------------------------------
  // 8. Verify Pause/Resume/Single-Step/Restart Determinism & 30 FPS vs 120 FPS Independence
  // ------------------------------------------------------------------
  function runSimulationAtFps(renderFps: number): {
    finalMissile: MissileStateSnapshot
    finalTracking: MissileTrackingSnapshot
  } {
    const simClock = new SimulationClock({
      tickRateHz: 120,
      maxSubSteps: 16,
      maxFrameTime: 0.25,
      timeScale: 1
    })
    const simAc = new AircraftSystem()
    const simMsl = new MissileSystem('aam-sarh-k-aim-7m-sparrow')
    simClock.addSystem(simAc)
    simClock.addSystem(simMsl)
    const simScen = new ScenarioController(
      simClock,
      simAc,
      {
        mode: 'aam',
        aspect: 'front',
        maneuverPreset: 'evasive',
        distanceMeters: 6000,
        targetAltitude: 3000
      },
      simMsl
    )
    simScen.selectMissile('aam-sarh-k-aim-7m-sparrow')

    const frameDt = 1 / renderFps
    const preLaunchFrames = Math.round(0.5 * renderFps)
    for (let f = 0; f < preLaunchFrames; f++) {
      const { alpha } = simClock.advance(frameDt)
      simScen.update()
      simAc.updateInterpolated(alpha)
      simMsl.updateInterpolated(alpha)
    }

    simScen.launchMissile()

    const flightFrames = Math.round(3.0 * renderFps)
    for (let f = 0; f < flightFrames; f++) {
      const { alpha } = simClock.advance(frameDt)
      simScen.update()
      simAc.updateInterpolated(alpha)
      simMsl.updateInterpolated(alpha)
    }

    return {
      finalMissile: simMsl.state,
      finalTracking: simMsl.trackingSnapshot!
    }
  }

  const run30 = runSimulationAtFps(30)
  const run120 = runSimulationAtFps(120)

  assert(
    run30.finalMissile.position.x === run120.finalMissile.position.x &&
      run30.finalMissile.position.y === run120.finalMissile.position.y &&
      run30.finalMissile.position.z === run120.finalMissile.position.z &&
      run30.finalTracking.trackingState === run120.finalTracking.trackingState &&
      run30.finalTracking.kinematics!.rangeMeters ===
        run120.finalTracking.kinematics!.rangeMeters &&
      run30.finalTracking.kinematics!.closingSpeedMps ===
        run120.finalTracking.kinematics!.closingSpeedMps &&
      run30.finalTracking.kinematics!.losAngularRateDegPerSec ===
        run120.finalTracking.kinematics!.losAngularRateDegPerSec &&
      run30.finalTracking.seekerAxisUnit.x === run120.finalTracking.seekerAxisUnit.x,
    '30 FPS and 120 FPS runs must produce bit-identical missile flight and tracking states'
  )

  // Verify pause, single-step, and restart determinism
  scenario.resetScenario()
  assert(
    missile.trackingSnapshot?.trackingState === 'SEARCHING' && clock.simTime === 0,
    'Scenario reset must restore t=0 SEARCHING state'
  )
  clock.pause()
  const pausedTrkBefore = JSON.stringify(missile.trackingSnapshot)
  clock.advance(0.5) // Advancing while paused must do nothing
  assert(
    JSON.stringify(missile.trackingSnapshot) === pausedTrkBefore,
    'Pausing must freeze tracking state and target kinematics completely'
  )
  // SimulationClock.step(n) only QUEUES n fixed steps; they are executed by the next
  // advance() call (App.ts's frame loop calls advance() every frame, even while paused).
  // advance(0) therefore drains exactly the queued step without adding real time.
  const tickBeforeStep = clock.tick
  clock.step(1) // Queue 1 tick (1/120 s)
  assert(
    clock.tick === tickBeforeStep &&
      missile.trackingSnapshot?.trackingState === 'SEARCHING',
    'step(1) must only queue a step; no fixed update runs until advance()'
  )
  const { steps: drainedSteps } = clock.advance(0)
  assert(
    drainedSteps === 1 && clock.tick === tickBeforeStep + 1 && clock.paused,
    `advance(0) after step(1) must run exactly 1 fixed step and stay paused (ran ${drainedSteps})`
  )
  assert(
    missile.trackingSnapshot?.trackingState === 'ACQUIRING',
    `Single-step from t=0 while paused must advance tracker by 1 tick into ACQUIRING, got ${missile.trackingSnapshot?.trackingState}`
  )
  const singleStepSnapshot = JSON.stringify(missile.trackingSnapshot)
  clock.advance(0.5) // Further paused frames with no queued steps must not advance
  assert(
    JSON.stringify(missile.trackingSnapshot) === singleStepSnapshot,
    'Paused frames after a single step must not advance tracking further'
  )

  // Restart determinism: reset -> single step must reproduce the identical tracking snapshot
  scenario.resetScenario()
  clock.pause()
  assert(
    missile.trackingSnapshot?.trackingState === 'SEARCHING' && clock.simTime === 0,
    'Second scenario reset must restore t=0 SEARCHING state'
  )
  clock.step(1)
  clock.advance(0)
  assert(
    JSON.stringify(missile.trackingSnapshot) === singleStepSnapshot,
    'Restart + single-step must reproduce a bit-identical tracking snapshot'
  )
  console.log(
    '✓ 8. Verified pause/single-step/restart determinism and bit-exact 30 FPS vs 120 FPS render independence'
  )

  // ------------------------------------------------------------------
  // 9. Verify guidance remains deliberately inactive: tracking has ZERO effect on flight
  //    (a locked GeometricSeekerTracker vs. a seeker that never acquires must fly bit-identically)
  // ------------------------------------------------------------------
  function runFlight(seekerOverride?: MissileSeeker): {
    positions: string
    sawTracking: boolean
    sawGuidanceWindow: boolean
    anySteering: boolean
  } {
    const c = new SimulationClock({ tickRateHz: 120, maxSubSteps: 16, maxFrameTime: 0.25, timeScale: 1 })
    const ac = new AircraftSystem()
    const msl = new MissileSystem('aam-ir-all-f-aim-9l-sidewinder', seekerOverride)
    c.addSystem(ac)
    c.addSystem(msl)
    const sc = new ScenarioController(
      c,
      ac,
      { mode: 'aam', aspect: 'side', maneuverPreset: 'evasive', distanceMeters: 3000, targetAltitude: 3000 },
      msl
    )
    sc.selectMissile('aam-ir-all-f-aim-9l-sidewinder')
    for (let i = 0; i < 60; i++) c.advance(1 / 120)
    sc.launchMissile()
    const samples: number[] = []
    let sawTracking = false
    let sawGuidanceWindow = false
    let anySteering = false
    for (let i = 0; i < 480; i++) {
      c.advance(1 / 120)
      const s = msl.state
      samples.push(s.position.x, s.position.y, s.position.z, s.velocity.x, s.velocity.y, s.velocity.z)
      const trk = msl.trackingSnapshot
      if (trk?.trackingState === 'TRACKING') sawTracking = true
      if (trk?.guidanceActivationStatus === 'GUIDANCE_WINDOW_ACTIVE') sawGuidanceWindow = true
      if (trk?.steeringActive) anySteering = true
    }
    return { positions: JSON.stringify(samples), sawTracking, sawGuidanceWindow, anySteering }
  }
  const neverAcquiringSeeker: MissileSeeker = {
    id: 'never-acquiring-seeker',
    modelLabel: 'Never-acquiring control seeker',
    locked: false,
    updateSeeker: (state) => ({ ...aa20Snap, simTime: state.simTime, trackingState: 'SEARCHING', isLocked: false }),
    getSnapshot: () => aa20Snap,
    reset: () => {}
  }
  const trackedFlight = runFlight()
  const blindFlight = runFlight(neverAcquiringSeeker)
  assert(
    trackedFlight.sawTracking && trackedFlight.sawGuidanceWindow,
    'Control run must actually reach TRACKING with the guidance window open (otherwise the comparison is vacuous)'
  )
  assert(!trackedFlight.anySteering, 'steeringActive must remain false throughout Phase 4B.1 flight')
  assert(
    trackedFlight.positions === blindFlight.positions,
    'Locked vs. never-acquiring seeker must produce bit-identical missile trajectories (no guidance coupling)'
  )
  console.log(
    '✓ 9. Verified guidance is inactive: TRACKING + open guidance window produce a trajectory bit-identical to a blind seeker'
  )

  console.log('\nALL PHASE 4B.1 VERIFICATION CHECKS PASSED!')
}

runPhase4B1Verification()
