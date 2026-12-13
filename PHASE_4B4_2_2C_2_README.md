# Phase 4B.4.2.2C.2 – Vertical Rate Fight Correction

Status: **complete**. This corrects the Phase 4B.4.2.2C Vertical Rate Fight. Claude Opus 5.5 started the correction and was cut off by a usage limit; this phase finishes it. Earlier evidence in `verification-results/phase4b422c/` is unchanged. New evidence is in `verification-results/phase4b422c2/`.

## 1. Original problem
The Phase 4B.4.2.2C controller behaved like a horizontal two-circle rate fight that also climbed:
* It turned the horizontal bank request (~83°, ~8 G) into turn acceleration, but capped climb pitch at 0.85 rad (~49°) and 3D pursuit pitch at ±0.45 rad. Most of the lift vector stayed horizontal (load-weighted maneuver-plane verticality was 0.20–0.63).
* It left the climb as soon as airspeed fell below ~185 m/s (corner speed). The aircraft never traded kinetic energy for altitude: minimum speed was ≥ 184 m/s and time above 60° pitch was 0 s.
* `verify_phase4b422c.ts` asserted `|pitch| < 85°`, so steep vertical flight would have failed the test.

## 2. What Claude completed before the interruption
* Rewrote `VerticalDogfightDirector.ts` as a director with five phases: `Vertical Engage`, `Zoom Climb`, `Over the Top`, `Energy Dive` and `Pull-Out`. Each phase only picks a desired 3D flight-path direction and a load ceiling.
* Added a shared lift solver: desired normal acceleration plus gravity compensation. It outputs roll rate and normal load to the unchanged `DogfightDynamics`.
* Pitch-over planning uses the measured, filtered airspeed rate. The aircraft pitches over when its predicted speed after the rotation would fall below `LIFT_MARGIN` (the speed where only 2 G is available, ≈ 87 m/s). This is a lift-authority margin, not a stall model.
* Added an altitude-aware `pullOutReserve` / `maxSafeDescent` command limit. There is no position clamp.
* Added the measurement harness `tests/verification/helpers/verticalTrial.ts`, the scratch scripts `vertical_measure.ts` and `vertical_rows.mjs`, and recorded `before.json` and `after.json`. Claude's `after.json` is preserved as `claude_after.json`.

## 3. Unfinished or incorrect parts of Claude's work
1. **`energyAdvantage` ignored relative altitude.** An aircraft 600 m *above* a slower opponent still entered an 85° zoom climb away from it. A target above and a target below produced identical commands, which broke the relative-altitude test. Fix: added the guard `dy > -150`.
2. **`targetAboveClimbing` needed the target to be climbing** (`dy > 150 && targetVy > 20`). An opponent far above in level flight did not trigger vertical pursuit. Fix: `dy > 200 || (dy > 120 && targetVy > 15)`.
3. **`aboveAndSeparating` aborted zoom climbs at high speed** (175–235 m/s), before any real energy exchange. Fix: the abort now requires `speed < 120`.
4. **The load command was wrong while rolling.** Normal load was `lift · dorsal`, which goes to zero or negative while the aircraft rolls toward the lift vector. This saturated controls, so a level target and a falling target produced identical commands (that test failed). Fix: `normalLoadG = clamp(|lift|/G, 0, cap) · max(0, cos(rollError))`. Load builds continuously as the lift vector aligns.
5. **Unused variable** `nAvail` broke `npm run typecheck`. Removed.
6. **`verify_phase4b422c.ts` had not been updated.** It still expected the old labels (`Vertical Climb`, `Recovery`) and the `|pitch| < 85°` ban.

No backup files were overwritten. Claude's exact files are checkpointed in the agent scratch directory (`claude_checkpoint/`).

## 4. Updated verification (`tests/verification/verify_phase4b422c.ts`)
Removed only the obsolete assertion that banned steep flight. All physical invariants were kept and new ones were added:
* Labels: a target 600 m above → `Zoom Climb`; a target 600 m below → no zoom. At 160 m/s (below corner speed) the aircraft refuses to zoom. At 105 m/s it chooses `Energy Dive`.
* The 21-case matrix (Rear/Side/Front × 185/185, 220/220, 280/280, 195/200, 280/190, 190/280 at 2 km, plus 220/220 at 600 m) runs through `verticalTrial`, which checks every 120 Hz tick for:
  * available-G cap, roll-rate ≤ 120°/s, roll acceleration ≤ 360°/s²
  * no teleport, orientation aligned with velocity, finite state
* Per-aircraft checks:
  * max pitch > 80°, min pitch < −45°, more than 20 s above 60°
  * load-weighted vertical-plane fraction > 0.85
  * at least 2 steep climbs and at least 1 subsequent dive recovering more than 40 m/s
  * at least 3 tactical phases and at least 2 horizon crossings
  * altitude excursion > 1.5 km, minimum altitude > 0
* Low-speed apex: every aircraft goes below 140 m/s, and in every case at least one aircraft goes below 110 m/s for more than 3 s.
* Comparison against `before.json`: in every case, pitch rises by more than 30°, minimum speed falls by more than 70 m/s, and the vertical-plane fraction rises by more than 0.25.
* Bit-exact 120 s repeatability, restart/reset, pause/step, preview cloning, and aircraft independence are unchanged.
* The energy-accounting trial is unchanged: residual < 1 J/kg against the unchanged propulsion and drag terms; climbs trade speed for height and dives recover speed.
* General and Horizontal trajectories are still bit-identical to the Phase 4B.4.2.2A/B evidence. The AAM/SAM/free modes are unaffected by the scenario selection.

## 5. Measured flight behavior (120 s, 120 Hz, all 21 cases)
Full table: `verification-results/phase4b422c2/before_after_table.md`.

| Metric | Before (4B.4.2.2C) | After (this phase) |
|---|---|---|
| Max pitch | 26°–45° | 88°–90° |
| Min pitch | −1° to −14° | −55° to −90° |
| Time above 60° pitch | 0.0 s | 43–80 s |
| Min airspeed | 184–280 m/s | 90–138 m/s (most 91–105) |
| Vertical-plane load fraction | 0.20–0.63 | 0.94–0.99 |
| Steep climbs per aircraft | 0 | 2–5, with 1–4 energy recoveries |
| Phase sequence | 3D Pursuit / Climb / Descent | Engage → Zoom → Over the Top → Energy Dive → Engage/Zoom (state-driven) |

A typical cycle (side 190/280, Fighter A):
1. 8 G pull to 65° pitch.
2. Speed bleeds 199 → 110 m/s while climbing to 85°.
3. The measured deceleration predicts lift loss, so the aircraft goes `Over the Top` at about 2.5–2.9 G (the lift-limited envelope). Pitch falls continuously 70° → −6°.
4. `Energy Dive` at 3 G down to −82° recovers 98 → 188 m/s.
5. The aircraft re-engages at about 200 m/s with an 8 G pull-up.

The two aircraft decide on their own: their phase sequences and timings differ in every case.

## 6. Results
* `npm run typecheck` – PASS
* `npm run verify` – PASS, all 13 suites (phase2 … phase4b422c)
* `npm run build` – PASS
* **Electron visual test – not completed.** The script `scratch/test_electron_vertical_rate.cjs` (agent scratch) is ready. It selects DOGFIGHT → Vertical Rate Fight, runs Rear/Side/Front without launching missiles, reads the HUD and saves screenshots. In the sandbox Electron gave no output. Two attempts outside the sandbox were cancelled by tool-server restarts. Run it manually with `node_modules\electron\dist\electron.exe <script>` after `npm run build`.

## 7. Known limitations
* **No stall or high-AoA model.** The low-speed apex comes only from the generic lift envelope (`availableDogfightG ∝ v²`). A proper stall needs an AoA state, CL-max/CL(α) curves, a post-stall drag rise, departure/spin dynamics and possibly yaw/sideslip. That is a separate physics extension and was not faked here.
* **No altitude effects in `DogfightDynamics`.** Thrust and drag do not depend on air density, so zoom climbs reach 9–15 km and near-vertical climbs can last 20+ s at T/W ≈ 0.8. This is consistent with the current model, but not realistic for real aircraft. Correcting it needs an atmosphere/thrust-lapse extension, which is outside this phase.
* **Lift-limited pitch-over.** At the margin speed (~87 m/s, 2 G available) the over-the-top rotation is driven by gravity and limited lift. Pitch-over planning uses the measured deceleration, so it can be conservative: a few cases bottom out at 114–138 m/s.
* Vertical Spiral and Rolling Scissors were not implemented (as required). Missiles, seekers, IRCCM, countermeasures, cameras, General DOGFIGHT, Horizontal Rate Fight and AAM/SAM were not modified.

## 8. Changed files
* `src/renderer/src/aircraft/VerticalDogfightDirector.ts` (Claude rewrite + 4 corrections)
* `tests/verification/verify_phase4b422c.ts` (updated assertions)
* `tests/verification/helpers/verticalTrial.ts` (new, by Claude)
* `scratch/vertical_measure.ts`, `scratch/vertical_rows.mjs` (Claude), `scratch/vertical_compare.mjs` (new)
* `verification-results/phase4b422c2/` (`before.json`, `claude_after.json`, `after.json`, `measurements.json`, `before_after_table.md`)
* `PHASE_4B4_2_2C_2_README.md`
