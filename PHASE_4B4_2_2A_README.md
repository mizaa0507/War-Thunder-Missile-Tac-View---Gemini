# Phase 4B.4.2.2A — Geometry-aware DOGFIGHT tactical AI

Implemented and verified 2026-10-27 in the existing authoritative application:

`C:\Users\Jia\Documents\War Thunder Missile Tac View - Gemini`

The requested former PROJ subfolder does not exist. This is the live project root; no replacement project or separate runnable copy was created. Phase 4B.4.2.2B has not started.

## Original cause, investigated before changes

The old controller retained spawn.turnBiasSign in rate mode and requested maximum coordinated bank indefinitely. Relative geometry could change informational labels, but changed the turn objective only after a narrow favorable offense gate. There was no intercept/rejoin policy, no lead/pure/lag selection, no practical CPA-based overshoot anticipation, and no energy-recovery objective. Its one-second “overshoot recovery” changed a label while continuing the same circle. Similar speeds converged toward similar drag/lift equilibria and persistent turn rates, making repeated circles stable. This was not insufficient G capability.

The pre-implementation findings are preserved in verification-results/phase4b422a/CAUSE.md. Before any code change, 15 distinct 120-second cases and exact repeats were captured. At Rear 185/185 m/s, both pilots returned to approximately the same relative geometry over five successive revolutions; late separation remained around 349–457 m. The narrow pursuit switch did not give the defender a meaningful alternative.

## What changed

A new independent DogfightPilot owns each aircraft's tactical memory. It consumes self/opponent physical snapshots only: no initial aspect preset, aircraft ID preference, weapon selection, missile performance or random input affects decisions.

Each evaluation calculates 3D relative position/velocity, separation and closure, horizontal LOS bearing/rate, nose angles, relative heading and target-tail aspect, current speed-dependent available G, approximate attainable rate/radius, specific energy difference including altitude, and constant-velocity closest-approach time/range.

Objectives include rate fight, radius fight/defense, lead/pure/lag pursuit, rejoin/intercept, energy recovery and repositioning after an ineffective orbit. They are tactical **intents**, not guaranteed one-circle/two-circle formations or scenario scripts. Geometry selects the steering direction; aft-LOS ambiguity uses current turn-direction hysteresis rather than a permanent spawn bias. Lead and lag use the opponent's actual velocity to form an aim point. Pure pursuit includes LOS-rate feed-forward.

Overshoot avoidance requires pursuit-like aspect/heading, positive closure and a close predicted approach within a maneuver-response horizon. It requests lag steering and reduced throttle; head-on merges are explicitly excluded from that pursuit-overshoot test. Defensive and initially offensive aircraft see different geometry and therefore different objectives. Excess separation or an escaping opponent produces intercept intent, not position correction.

Energy recovery unloads toward a 2 G bank demand at full available propulsion, with speed-band hysteresis: normally enter below 165 m/s and recover toward 190 m/s, also recognizing a substantial relative-energy deficit below 185 m/s. Threat geometry can override recovery. These are generic controller thresholds around the inherited 185 m/s corner approximation, not named-aircraft performance data.

After a measured full own revolution, the pilot compares separation, nose and aspect with the orbit's starting geometry. A return to an unhelpful configuration can request repositioning: a lower-load lag intercept, with throttle reduced when excess speed would make the turn inefficient. Rejoin takes over once actual unloading or changed range/geometry justifies it. This is driven by completed angular travel and relative geometry; no timer commands a reversal and no periodic maneuver sequence exists. Favorable or unresolved circling is allowed.

All actual acceleration, load limiting, roll dynamics, gravity, propulsion and drag remain in the validated, unchanged DogfightDynamics. AircraftSystem forwards the pilot's throttle into that existing control port and continues converting modest altitude intent into lift demand. Vertical tracking remains shallow (±10 m/s requested climb), not advanced vertical BFM. No tether, separation clamp, teleport, scripted path, automatic launch or winner logic was added.

## Files changed/added

- src/renderer/src/aircraft/AircraftSystem.ts — replace the old DOGFIGHT tactical branch; own/reset/clone an independent pilot; forward throttle. Non-DOGFIGHT movement branches are unchanged.
- src/renderer/src/aircraft/DogfightPilot.ts — new geometry-aware controller.
- tests/verification/verify_phase4b4.ts — retain physical, lifecycle, camera, HUD, initialization and missile checks; accept the new defensive-radius objective and replace the superseded “≥60% fixed two-circle state” expectation with observed tactical responsiveness. This former policy golden assertion was incompatible with the requested behavior; it was not a physics test. Physical numerical limits remain unchanged.
- tests/verification/verify_phase4b422a.ts — new 120-second multi-aspect regression plus geometry counterfactuals and measured response assertions.
- PHASE_4B4_2_2A_README.md — this report.
- verification-results/phase4b422a/ — pre-change findings, before/after measurements, transition/state-time CSVs, objective-response data and preservation hashes.

All 40 pre-existing source files other than AircraftSystem remain byte-identical to the validated pre-phase snapshot, including DogfightDynamics, missile definitions/physics/guidance/seekers/countermeasures, cameras, HUD and scenario setup. The only other source addition is DogfightPilot. No dependencies, global timing or UI selection controls changed.

## Before/after measurement design

For Rear, Side and Front, run 185/185, 220/220, 280/280, 195/200 and 280/190 m/s, each for **120 simulated seconds at 120 Hz**, both before and after. Repeat each case exactly. Total: 15 initial-condition sets × two implementations × two runs = 60 runs and 7,200 simulated seconds. Initial separation is the existing approximately 800 m setup; altitude input is 2,000 m. No missiles are launched.

Record position, speed, G, heading, pitch/bank, separation, closure, heading difference, nose/target-tail angles every simulated second, plus every tactical transition at its tick. State occupancy accumulates at 120 Hz. Every tick checks finite positions, speed-dependent G cap, roll rate/acceleration, quaternion-nose/velocity alignment and displacement continuity. All repeated runs match exactly.

The comparison detector flags a **recurring-geometry warning** when, after at least one full own revolution beyond t=30 s, separation returns within 12% (200 m denominator floor), and nose/aspect return within 15°. It is an observation, not proof that a tactic is invalid. Totals are per-aircraft events, not independent engagements. Identical criteria are applied before and after; the pilot's own orbit detector uses separate runtime geometry thresholds.

## Measured before/after results

| Aspect | Entry A/B m/s | Recurring warnings before → after | Separation at 120 s before → after, m | After maximum separation m | After closest nose A/B, 90–120 s, ° |
| --- | --- | --- | --- | --- | --- |
| rear | 185/185 | 10 → 1 | 420 → 353 | 2262 | 31.9/6.0 |
| rear | 220/220 | 2 → 0 | 877 → 912 | 2302 | 74.0/15.8 |
| rear | 280/280 | 3 → 0 | 1746 → 2810 | 3464 | 35.6/71.5 |
| rear | 195/200 | 8 → 0 | 494 → 789 | 2173 | 34.2/93.2 |
| rear | 280/190 | 6 → 0 | 1173 → 833 | 3041 | 93.3/0.9 |
| side | 185/185 | 2 → 0 | 621 → 1337 | 2647 | 1.7/2.5 |
| side | 220/220 | 8 → 4 | 730 → 2445 | 2816 | 2.1/5.2 |
| side | 280/280 | 4 → 1 | 874 → 946 | 4856 | 7.3/2.4 |
| side | 195/200 | 3 → 0 | 789 → 2009 | 2251 | 24.8/27.9 |
| side | 280/190 | 0 → 0 | 1560 → 1236 | 2954 | 80.0/0.2 |
| front | 185/185 | 2 → 0 | 573 → 1699 | 2018 | 48.4/52.5 |
| front | 220/220 | 8 → 0 | 621 → 177 | 2551 | 2.9/1.4 |
| front | 280/280 | 4 → 2 | 842 → 61 | 4784 | 3.2/2.0 |
| front | 195/200 | 3 → 1 | 742 → 603 | 2170 | 0.2/4.4 |
| front | 280/190 | 0 → 0 | 1288 → 1256 | 3004 | 82.0/0.6 |

Recurring-geometry warnings decrease from **63 to 9**. This is supporting evidence rather than the sole success criterion. Some final separations grow, and maximum separation can reach 4.86 km: the pilot responds through achievable flight commands rather than guaranteeing proximity. A close final pass is not a win or guaranteed missile opportunity.

The raw before.json and after.json include all measured states, full transitions and exact time in every objective for each aircraft. samples.csv, transitions.csv and state-times.csv expose the same evidence for inspection.

## Do the decisions have physical effects?

Counterfactual tests hold own physical state fixed and change target geometry, checking offensive/defensive recognition, lead/pure/lag pursuit, CPA risk, interception of escape, radius advantage and low-energy unloading. A full revolution with unchanged unhelpful geometry triggers repositioning; pilot cloning preserves state without sharing mutable memory. The head-on case must not be classified as a pursuit overshoot.

In the actual 120-second runs, evaluate objective episodes lasting at least one second with at least two logged samples:

- 145 of 191 intercept episodes entered with opening range and subsequently achieved positive closure (75.9%). The test asserts that a majority produce this physical response.
- 49 of 60 recovery episodes regained over 10 m/s while reaching below 3 G (81.7%). Remaining episodes can be interrupted by geometry/threat or regain less speed; no universal success is claimed.
- Runtime assertions check actual geometry recurrence in the old Rear 185/185, Side 220/220 and Front 220/220 regression cases. They do not merely count state changes.
- Rear attacker and defender begin with different objectives; equal-speed symmetric cases can still remain unresolved. No identifier-dependent asymmetry or scripted outcome was introduced.

responses.json records the episode entry geometry, actual best closure/nose angle, speed change and minimum G. Episodes can legitimately sacrifice immediate nose position or separation to regain energy. Switching labels alone is not counted as recovery success.

## Remaining circles: tactical behavior versus stagnation

Intentional sustained rate fighting is still present when nose alignment and available curvature justify it. It is no longer the sole fallback with a fixed turn sign.

Side 220/220 retains four recurring warnings (two per aircraft) between about 30 and 70 s. Over those revolutions, separation changes from roughly 2,766 to 2,395 m and nose angles improve by about 27°; the later 90–120 s samples include approximately 94 m separation and near-forward nose angles. Those warnings describe slowly evolving relative geometry, not a permanent fixed co-orbit. Front 280/280 retains two warnings near the latter part of the run, but subsequent relative motion changes substantially and the 120 s sample is a close pass. Rear 185/185 retains one defender warning rather than five per pilot.

These measurements establish an escape from the demonstrated fixed-policy patterns in the tested cases; they do not prove that every possible initial state is free of future stagnation. A perfectly symmetric or physically disadvantaged engagement can remain a genuine tactical stalemate. There is no attempt to manufacture a winner to make a run appear successful.

## Verification and fresh visual checks

- npm run typecheck: PASS.
- npm run verify: PASS, all **11 suites**, including original missile and physics coverage and the new tactical suite.
- npm run build: PASS, Electron main/preload/renderer production bundles.
- 15 × 120 s before and after, each repeated exactly: PASS.
- Source preservation hashes: PASS (see preservation.json).
- Fresh Electron visual smoke testing was performed with the computer-use skill against the running Missile TacView window after refreshing the current renderer. Rear/Side/Front selection, initial geometry, live pursuit/rejoin/energy labels, aircraft trails/banking, Orbit/Follow views and simulation-speed controls were observed. The UI showed velocity/G changes and new tactical labels; no missile was launched. Pause and single-step were also freshly checked: the paused tick advanced from 21,753 to 21,754, with simulation time 181.275 to 181.283 s. The fresh visual-side-paused.jpg shows Side 195/200 m/s at the UI altitude setting of 1,500 m; this is a separate smoke run from the 2,000 m numerical matrix. These are fresh observations, not archived screenshot fixtures.
- Visual checks are a smoke test, not a continuous recorded review of every numerical trial or an assessment of optimal BFM. Long tactical labels can clip in the existing HUD layout; that layout was not redesigned. Full 120-second repeatability/physics evidence is numerical.

## Known limitations and stop point

This is a generic heuristic tactical foundation, not an expert BFM solver. Constant-velocity aim/CPA prediction does not predict all future opponent turns. One-circle and two-circle are requested objectives; their exact formation is not guaranteed. Tactical thresholds can cause additional transitions near geometry boundaries despite hysteresis. Some repeated geometry and symmetric unresolved encounters remain. No new stall/collision/terrain model was introduced; close aircraft passes are not resolved as airframe collisions. There is no claim that an optimal fighter would always choose these decisions.

No advanced vertical BFM, rolling scissors, vertical spirals, missile replay, missile tuning or Phase 4B.4.2.2B was implemented. Stop here for user review.

## Patch package

Changes are already applied to the authoritative project. The small ZIP contains only the changed/added source, tests, report and measurement evidence, preserving project-relative paths. It excludes node_modules, generated builds/test bundles, original backups and temporary tooling. Do not extract it over the main project merely to apply changes a second time.


