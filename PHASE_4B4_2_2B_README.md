# Phase 4B.4.2.2B — DOGFIGHT selection and Horizontal Rate Fight

Implemented 2026-10-28 directly in the authoritative project:

`C:\Users\Jia\Documents\War Thunder Missile Tac View - Gemini`

Scope is only scenario selection and Horizontal Rate Fight. Vertical Rate Fight, Rolling Scissors and Vertical Spiral remain unimplemented. The project root was not moved or replaced.

## UI and selection

Inside DOGFIGHT, the new **Dogfight Scenario** selector offers:

- General DOGFIGHT — the existing geometry-aware pilot behavior, retained as the compatibility default.
- Horizontal Rate Fight — implemented in this phase.
- Vertical Rate Fight — disabled, explicitly “Not implemented.”
- Rolling Scissors — disabled, explicitly “Not implemented.”
- Vertical Spiral — disabled, explicitly “Not implemented.”

Rear, Side and Front remain a separate **Target Aspect (Initial Geometry)** selection. Every implemented scenario can use every aspect. Changing the scenario reinitializes through the existing setup lifecycle and does not change the aspect. Changing aspect preserves the selected scenario. The selector is hidden outside DOGFIGHT. The existing movement readout identifies the selected scenario.

Selection is held in ScenarioConfig and preserved through initialization from supplied configuration, Apply/Reset, simulation restart, direct clock reset, speed changes and mode round trips. This is in-session simulation configuration; no disk preference or application-relaunch persistence was added. Native disabled options cannot be chosen, the controller setter rejects unsupported IDs without changing state, and configuration sanitization falls back to General for unknown/unimplemented raw values. They do not silently execute a fake future scenario.

## Architecture

ScenarioConfig now has a typed dogfightScenario field, defaulting to general. ImplementedDogfightScenario includes only general/horizontal-rate. A shared DogfightScenarios registry separates implemented definitions with executable tactical priorities from disabled future entries with no policy. This is shared by the UI, config validation and pilot; availability is not separately hardcoded in three places.

ScenarioController passes the selected ID into each DOGFIGHT spawn independently. Aspect alone continues to determine initial positions/headings/pitch/bank; selecting a policy does not alter physical initialization. AircraftSystem constructs/resets each pilot with that ID, and pilot cloning retains the ID and all tactical/energy-observer memory.

DogfightPilot remains the common geometry-aware decision/steering implementation. Scenario priorities are data rather than duplicate physics or duplicated pilot state machines. Existing pursuit, CPA-based overshoot avoidance, defense, rejoin, geometry hysteresis and ineffective-orbit responses remain available. Future tactical policies can extend this registry and control boundary while continuing to use the common integrator. The existing dynamics already provide normal-load and body-roll-rate inputs for future vertical/coupled control; this phase adds no vertical-plane, scissors or spiral controller, nor any fake placeholder commands.

## Horizontal Rate Fight policy

Horizontal mode biases selection toward rate fighting: a radius-fight opportunity requires a stronger own-radius advantage (0.65 versus General's 0.82 ratio). Defensive radius responses remain available when threat geometry demands them. Lead, pure and lag pursuit are not disabled to maintain an artificial two-circle formation.

To prioritize energy retention during continuous rate fighting, an independent observer for each aircraft measures specific mechanical energy `E = v²/2 + g*h` from its own actual physical snapshots. A one-second exponential filter estimates specific power. During rate mode, that measured power adjusts a maneuver-load budget between 2.5 and 8 G. The target specific power is `clamp(5*(195-v), -100, 100)` J/kg/s, and the budget slews according to measured surplus/deficit, bounded to -1.2/+0.6 G per second. These are documented generic controller gains, not fighter performance data or an aerodynamic model.

The budget limits the requested bank in rate mode; the unchanged dynamics and existing flight director determine actual lift, roll and acceleration. It does not clamp speed, replace velocity, correct energy or set aircraft positions. Threat, pursuit and overshoot responses retain transient maneuver authority. No propulsion or drag equations are copied into the pilot.

Horizontal mode also begins normal low-speed recovery sooner (178 m/s versus 165) and uses a wider exit threshold (205 m/s versus 190). Relative-energy and threat logic still apply. Requested relative-altitude trim is limited to ±4 m/s instead of General's ±10 m/s. This is a preference for mostly horizontal fighting, not a forced altitude plane; finite load and roll can still cause altitude changes.

General retains every prior priority value and disables the new energy-budget observer. All 15 General 120-second records, including positions, transitions and occupancy, were compared with the pre-phase 4B.4.2.2A records and match exactly. No claim is made that Horizontal is an optimal BFM solution or always outperforms General.

## Changes

- src/renderer/src/aircraft/DogfightScenarios.ts — new typed availability registry and tactical priority definitions.
- src/renderer/src/scenario/types.ts — independent config field and backward-compatible default.
- src/renderer/src/scenario/ScenarioController.ts — sanitization, guarded setter and spawn propagation.
- src/renderer/src/aircraft/AircraftSystem.ts — selected policy on spawn/reset; flight physics unchanged.
- src/renderer/src/aircraft/DogfightPilot.ts — priority consumption and per-pilot measured-energy load budget, including clone/reset memory.
- src/renderer/src/ui/Hud.ts — conditional selector, explicit unavailable options and selected-scenario readout.
- tests/verification/helpers/dogfightTrial.ts — shared long-run measurement/invariant harness for the new tests.
- tests/verification/verify_phase4b422b.ts — selection/persistence/UI/profile/compatibility and 120-second tests.
- PHASE_4B4_2_2B_README.md and verification-results/phase4b422b/ — report, measurements and preservation evidence.

The five changed existing source files are listed in preservation.json. All 11 pre-existing verification suites remain byte-identical. DogfightDynamics, clock, missile definitions/guidance/seekers/IRCCM/countermeasure systems, cameras, styles, AAM/SAM movement branches and all unrelated source files remain unchanged. No dependencies were added.

## Numerical validation

Ran Rear/Side/Front at 185/185, 220/220, 280/280, 195/200 and 280/190 m/s. Each Horizontal case runs for 120 seconds at 120 Hz and is repeated exactly. A corresponding General run provides comparison. The new suite therefore runs 45 long engagements (5,400 simulated seconds), in addition to the existing suites.

Every tick checks finite positions, speed-dependent available G/8 G cap, 120°/s roll-rate limit, 360°/s² roll-acceleration limit, velocity-aligned orientation and displacement continuity. Positions and geometry are logged every second; tactical transitions and occupancy are recorded. No missile is launched.

| Aspect | Initial A/B m/s | Horizontal final speeds A/B m/s | Final G A/B | Final separation m | Recurrence warnings General / Horizontal |
| --- | --- | --- | --- | --- | --- |
| rear | 185/185 | 233.5/195.5 | 8.00/1.98 | 1154 | 1 / 0 |
| rear | 220/220 | 258.3/207.5 | 8.00/7.89 | 701 | 0 / 0 |
| rear | 280/280 | 298.0/299.3 | 8.00/7.48 | 2748 | 0 / 0 |
| rear | 195/200 | 232.5/209.3 | 8.00/8.00 | 781 | 0 / 0 |
| rear | 280/190 | 307.0/273.2 | 8.00/5.50 | 1495 | 0 / 0 |
| side | 185/185 | 177.7/201.3 | 6.58/8.00 | 1272 | 0 / 0 |
| side | 220/220 | 232.3/233.1 | 8.00/8.00 | 2504 | 4 / 4 |
| side | 280/280 | 304.5/306.7 | 5.50/7.21 | 1343 | 1 / 2 |
| side | 195/200 | 190.1/198.8 | 8.00/8.00 | 1640 | 0 / 1 |
| side | 280/190 | 300.3/274.3 | 8.00/6.48 | 1140 | 0 / 0 |
| front | 185/185 | 201.4/202.0 | 7.99/7.96 | 1281 | 0 / 0 |
| front | 220/220 | 199.2/188.2 | 8.00/8.00 | 1618 | 0 / 0 |
| front | 280/280 | 306.1/305.7 | 6.20/6.11 | 169 | 2 / 2 |
| front | 195/200 | 204.9/186.4 | 8.00/8.00 | 1937 | 1 / 0 |
| front | 280/190 | 301.6/263.6 | 8.00/8.00 | 1929 | 0 / 0 |

The same full-revolution recurrence detector from the previous phase is used. A warning is a return to similar separation/nose/aspect after a completed revolution, not proof of a failed tactic. Across the matrix, General and Horizontal each produce nine warnings; Horizontal is not presented as universally eliminating circular stalemates. Side 220/220 retains four warnings and the faster symmetric cases retain some recurring geometry. Regression checks explicitly guard against the old Rear 185/185 and Front 220/220 orbit locks and limit the repeated Side 220/220 pattern.

Horizontal mode used recovery in 10/15 initial-condition sets and rejoin/interception in all 15. Sustained circling is therefore not the only available objective. Favorable or symmetric encounters may remain unresolved; aircraft are not tethered and no winner or firing opportunity is manufactured.

As one energy-management example, Front 185/185 m/s ends at 201.4/202.0 m/s in Horizontal versus 185.1/187.3 m/s in General. Fighter A spends 45.8 s in rate mode and 15.4 s in recovery in Horizontal, versus 39.5 s and 31.2 s in General. On one-second intervals where both endpoints are rate mode, the pooled A/B mean measured specific power changes from -288.1 to +197.1 J/kg/s, with mean G changing from 7.39 to 6.17. These are different evolving tactical trajectories, not a controlled claim of universal superiority. Other cases do not uniformly improve every metric.

measurements.json contains full Horizontal positions, separation/closure, nose/aspect, speeds/G, headings, transitions and state occupancy, plus General summaries/occupancy. Duplicate full General trajectories are omitted from this patch; they are already recorded in the previous phase and can be regenerated by the new harness.

## Specific checks

- Scenario and aspect remain independent across all three aspects.
- General and Horizontal produce identical initial physical snapshots for the same aspect/speeds.
- Scenario restart and direct clock reset restore exact initial states and selected policy; post-restart flight repeats exactly, proving observer memory resets.
- Pause, single-step and time scaling preserve the selected mode.
- Independent speed changes and AAM/SAM/free/DOGFIGHT mode round trips preserve the selection.
- Unsupported future options are rejected without resetting or changing the running state.
- Actual generated UI markup has the two enabled entries and three disabled, explicitly unavailable entries.
- An energy-loss counterfactual produces a lower rate-bank request in Horizontal while preserving lead/lag/defensive geometry responses.
- Preview sampling clones sustainable-load memory and does not mutate the live aircraft's next state.
- AAM, SAM and free-flight runs are bit-identical with either stored DOGFIGHT selection.
- Each 120-second Horizontal trial repeats bit-for-bit and differs physically from its General counterpart; policy selection is not just a label change.

## Required checks and fresh visual testing

- npm run typecheck: PASS.
- npm run verify: PASS — all **12 suites**, including all 11 unchanged original suites.
- npm run build: PASS — Electron main/preload/renderer production bundles.
- Fresh Electron checks: the built file-based renderer was opened and inspected through the computer-use skill. The menu displayed both working entries and the three “Not implemented” options. Selecting Horizontal restarted the setup while retaining Front; switching to Side and Rear retained Horizontal. Reset retained both selections. Switching to AAM hid the selector; returning to DOGFIGHT restored Horizontal and the selected aspect. Follow camera and live flight remained functional. The automation did not trigger a missile launch.
- Visual testing is a fresh smoke check, not continuous visual review of all 120-second trials. The numerical matrix and determinism evidence are separate from that smoke check. Existing long HUD readouts can truncate; the full scenario name is visible in the selector. No camera/HUD redesign was made.

## Limits and stop point

The energy budget is a reactive generic controller, not an optimal sustained-turn-rate solver. Transient pursuit or defense may deliberately spend energy; actual load can lag bank requests because roll is finite. Some recurring geometry and symmetric stalemates remain. The underlying point-mass model still lacks stall/spin and aircraft-aircraft collision resolution; very close passes in the measurements are not treated as wins or collisions.

Future scenario definitions are deliberately non-executable. Adding vertical maneuver-plane decisions, coupled pitch/roll behavior or spiral/scissors tactics requires their own controllers and validation in later work. None were implemented in this phase. This phase is complete and stops here.

The accompanying ZIP contains only changed/added files, preserving project-relative paths. It excludes dependencies, generated builds, test bundles, temporary launch tooling and source backups. The changes are already installed in the authoritative main project.

