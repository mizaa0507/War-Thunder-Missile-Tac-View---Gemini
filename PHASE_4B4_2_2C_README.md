# Phase 4B.4.2.2C — Vertical Rate Fight

Implemented 2026-10-28 directly in the authoritative project:

`C:\Users\Jia\Documents\War Thunder Missile Tac View - Gemini`

## Result and UI

Vertical Rate Fight is enabled in the existing DOGFIGHT scenario selector, alongside General DOGFIGHT and Horizontal Rate Fight. Rear/Side/Front remain independent initial geometry choices. Selection, independent speed settings, pause/step/time scaling and scenario/direct-clock resets retain the existing lifecycle. Rolling Scissors and Vertical Spiral remain disabled and explicitly Not implemented. No separate project, dependencies, UI redesign or advanced scenario was introduced.

Read the previous phase report, handoff roadmap and actual scenario/pilot/dynamics/control architecture before editing. No handoff files were copied into the main application. Prior user changes are preserved by a pre-change source/test hash inventory.

## Architecture

- DogfightScenarios adds vertical-rate to implemented IDs and supplies the existing shared sustainable-rate priorities. The existing registry automatically enables the native UI option and config/controller validation; no duplicate availability list is added.
- DogfightPilot still selects pursuit, defense, lag/overshoot avoidance, rate/radius, rejoin, recovery and ineffective-orbit responses from actual geometry. Only vertical-rate delegates its intent to the new VerticalDogfightDirector. General and Horizontal execute their previous command path unchanged.
- VerticalDogfightDirector owns independent climb/descend/recover/horizontal state per aircraft. It uses relative height and vertical velocity, specific mechanical energy and its relative difference, 3D nose/flight-path alignment, opponent position/velocity, available load and ground pull-out reserve. It retains the common pilot's horizontal turn/pursuit response and couples it with vertical acceleration requests.
- DogfightIntent exposes optional normalLoadG and rollRateRadPerSec. AircraftSystem forwards these to the existing dynamics when supplied; the old bank/climb-rate conversion remains the fallback. No integrator or physical state setter is added. Existing dynamics constrain load, load slew, body roll rate and roll acceleration.
- Pilot clone/reset includes all vertical commitment/energy/geometry memory, plus the pre-existing rate-energy observer. Preview probes cannot mutate live history.

## Generic tactical and control approximations

These are controller thresholds and gains, not aircraft performance tables. The validated force model, propulsion, drag, gravity, 8 G commanded/9 G speed envelope and roll dynamics remain byte-identical.

A zoom requires speed above 215 m/s, more than 3 G available and useful relative vertical or angular geometry. A threatened aircraft needs more than 230 m/s to commit. An altitude budget spends 55% of kinetic excess above 185 m/s, bounded to a 180–900 m altitude objective. This objective is feedback guidance, never a prescribed position or path. Climb requests are capped at 0.85 rad (~49°); actual load is limited to 3–6 G according to remaining speed. The aircraft can abandon the climb for low speed, achieved altitude, an unhelpful relative-height trend, pull-out risk or separation above 3500 m. The latter ends a tactical commitment, without a position boundary or tether.

A descent is selected for a lower opponent or low kinetic energy when height permits it. Entry is below 235 m/s and exit above 240 m/s, preventing immediate high-speed re-entry; high-speed downward pursuit remains possible through the horizontal/3D pursuit fallback. Descent pitch preference is approximately -11° to -32°, limited to 4 G. Recovery requests level flight or a shallow energy-recovery descent, typically limited to 2.5 G, with full propulsion. Pull-out risk overrides that unloading preference. The pull-out reserve is 300 m plus downward-speed stopping height using available acceleration; it changes commands and never clamps altitude.

Commitment exits record actual energy and relative geometry. A subsequent zoom needs at least 1000 J/kg regained and a meaningful relative nose/aspect/range change or vertical displacement. Threshold hysteresis, finite physical response, geometry-triggered exits and shared ineffective-orbit/reposition logic replace timed reversals or loop scripts. No requirement exists that either aircraft enter a vertical maneuver at the same time, remain close, fire or win.

The director forms a desired acceleration normal to velocity from the common heading-rate demand and a flight-path-angle feedback term with gain 1.2/s. It subtracts the normal component of gravity to obtain the required lift vector. The signed angle around the actual forward axis between quaternion-derived dorsal direction and requested lift sets body-roll-rate feedback (3/s, bounded to 120°/s). Load demand is the lift magnitude divided by g, bounded by tactical/available limits and multiplied by max(0,cos(roll error)) to unload during large lift-plane changes. This requests forces through the existing integrator; it does not assign orientation, pitch, velocity, speed or altitude. Gravity still trades kinetic and potential energy, while only the existing thrust/drag change total mechanical energy.

## Validation and measured output

All cases below run 120 simulated seconds at 120 Hz and repeat exactly. There are 21 aspect/speed/altitude matrix cases plus three custom relative-altitude/energy cases, each with an exact repeat (48 vertical runs). Fifteen General and fifteen Horizontal 120-second runs are compared with their complete earlier recorded rows, transitions, occupancy and summary (30 additional regression runs). This new suite alone runs 9360 simulated seconds, in addition to the other suites and lifecycle checks.

Every matrix tick checks finite state, displacement continuity, quaternion nose/velocity alignment, available/commanded G caps, 120°/s body roll and 360°/s² roll acceleration. Every case has substantial altitude change; both aircraft return through the near-horizontal pitch band. No sampled path completes continuous vertical loops: measured pitch stays within ±85°, with actual observed extrema far inside that guard. This is evidence for this matrix, not proof against every possible tactical recurrence. Independent tactical labels/physical states occur, and unit counterfactuals verify altitude, vertical motion/flight path and low-energy sensitivity.

Ranges below are sampled at 1 Hz, A / B. Altitude is m, speed m/s, pitch degrees. Final separation is m. Initial altitude is the scenario altitude setting; existing aspect spawn offsets are retained.

| Aspect | Initial speed A/B | Alt setting | Altitude ranges A/B | Speed ranges A/B | Pitch ranges A/B | Final separation |
| --- | --- | --- | --- | --- | --- | --- |
| rear | 185/185 | 2000 | 1830–9523 / 1811–9738 | 185–248.4 / 185–256.6 | -6.7…40 / -10.2…39.6 | 889 |
| rear | 220/220 | 2000 | 1975–5844 / 1997–5834 | 220–304.9 / 218.9–292.7 | -3.6…41.4 / -1.1…32.4 | 4492 |
| rear | 280/280 | 2000 | 1975–10336 / 2000–10364 | 242.8–292.8 / 236.9–285.2 | -2.2…43 / -9.1…44.2 | 1608 |
| rear | 195/200 | 2000 | 1975–4201 / 1972–4216 | 195–327 / 185.3–314.8 | -10.9…31.6 / -9.7…27.8 | 2196 |
| rear | 280/190 | 2000 | 1975–3814 / 1926–3803 | 280–313.8 / 185.4–311.8 | -11.2…27.8 / -10…32.2 | 3158 |
| rear | 190/280 | 2000 | 1975–9439 / 2000–9545 | 190–290.7 / 263.4–305.6 | -1.8…42 / -9.5…39.8 | 2048 |
| rear | 220/220 | 600 | 575–4444 / 597–4434 | 220–304.9 / 218.9–292.7 | -3.6…41.4 / -1.1…32.4 | 4492 |
| side | 185/185 | 2000 | 1820–8504 / 1866–8439 | 185–284.8 / 185–289.9 | -10.2…42.1 / -12.7…43.5 | 1459 |
| side | 220/220 | 2000 | 2000–5462 / 2014–5462 | 220–305.7 / 220–305.9 | -0.9…32.9 / -1.2…32.8 | 5567 |
| side | 280/280 | 2000 | 2000–5378 / 2015–5378 | 277–333.5 / 277.6–333.7 | -0.6…29.9 / -0.8…29.9 | 3248 |
| side | 195/200 | 2000 | 1824–3427 / 1849–3310 | 185.2–271.8 / 188.7–265.7 | -12.4…38 / -10…25.6 | 223 |
| side | 280/190 | 2000 | 2000–9467 / 2014–9368 | 276.1–313.2 / 184.6–275.4 | -10.3…35.8 / -9.9…41.1 | 1538 |
| side | 190/280 | 2000 | 2000–8369 / 2015–8531 | 185.7–290.7 / 273.5–315.1 | -9.4…39.3 / -9.8…41.7 | 810 |
| side | 220/220 | 600 | 600–4062 / 614–4062 | 220–305.7 / 220–305.9 | -0.9…32.9 / -1.2…32.8 | 5567 |
| front | 185/185 | 2000 | 1800–4669 / 1800–4669 | 185–300.3 / 185–300.2 | -10.4…32 / -10.5…32 | 5518 |
| front | 220/220 | 2000 | 2000–5661 / 2015–5661 | 220–307.4 / 220–307.2 | -1…33.8 / -1…33.9 | 126 |
| front | 280/280 | 2000 | 2000–5525 / 2015–5525 | 273.3–332.1 / 274.3–332 | -0.9…30.5 / -0.7…30.3 | 3983 |
| front | 195/200 | 2000 | 1796–8419 / 1674–8400 | 185.1–276.5 / 185.3–271.5 | -14.1…41 / -11.1…39.1 | 1554 |
| front | 280/190 | 2000 | 2000–5938 / 2015–5817 | 279.7–325.8 / 185.7–308 | -5.9…43.2 / -9.5…43.9 | 4016 |
| front | 190/280 | 2000 | 2000–5818 / 2015–5933 | 185.6–309.7 / 279.5–325.6 | -9.7…43.1 / -6.1…42.6 | 4043 |
| front | 220/220 | 600 | 600–4261 / 615–4261 | 220–307.4 / 220–307.2 | -1…33.8 / -1…33.9 | 126 |

Actual G reaches the existing 8 G ceiling transiently. Bank spans oblique and inverted lift-plane transitions, sometimes approaching ±180°; body roll still obeys its finite limits. summary.json records per-aircraft bank/G extrema, pitch/altitude/speed ranges, near-horizontal returns, completed sampled climb/recovery segments, separation, relative vertical velocity and specific-energy ranges. measurements.json includes full 1 Hz matrix measurements and every tactical-label transition/state occupancy. telemetry.csv provides the principal quantities in a flat format.

The three additional 120-second cases start at A/B altitude/speed pairs 1500/2500 m and 280/220 m/s; 2500/1500 m and 220/280 m/s; and 2000/2200 m and 170/260 m/s. They use the same common pilots and unchanged dynamics directly. Their full physical snapshots are recorded. Assertions find actual climb intervals with decreasing airspeed and descent intervals with increasing airspeed. At every tick, total specific-energy change is compared with work from the existing axial thrust/drag formula; the largest measured residual is 2.438e-5 J/kg per step (midpoint/discrete evaluation error). Thus energy gains are accounted for by the unchanged propulsion model rather than a controller energy injection.

Additional checks cover all-aspect exact restart after 30 seconds of pilot history, direct clock reset, pause/single-step/time scaling, speed settings, scenario/mode round trips, rejected future IDs, generated UI availability, deep preview/clone isolation and identical AAM/SAM/free motion under all three stored DOGFIGHT selections.

## Required checks and fresh visual testing

- npm run typecheck: PASS.
- npm run verify: PASS, all 13 suites, including missile/seeker/guidance, AAM/SAM, lifecycle, physics and camera regressions.
- npm run build: PASS, production Electron main/preload/renderer.
- Fresh Electron inspection through the computer-use skill: the file-based built renderer runs, Vertical is selectable, General/Horizontal remain available and Rolling Scissors/Vertical Spiral are disabled. Live 3D paths and changing aircraft telemetry were observed. Switching to Side retained Vertical, and Reset retained Vertical. The final renderer was reloaded after the final production build; Vertical with Front and the Follow camera were observed running. The automation did not launch a missile. The user also interacted during inspection, so further automated resets/aspect changes were stopped.
- Visual scope is a fresh smoke test, not visual review of all numerical runs or a missile flight comparison. No archived screenshot is presented as fresh evidence. No new video was recorded.

## Preserved files and changed files

Existing changed source: AircraftSystem.ts (optional control forwarding), DogfightPilot.ts (isolated delegation/clone), DogfightScenarios.ts (availability/profile). Added source: VerticalDogfightDirector.ts. Existing test helper now accepts the shared scenario type, optional altitude and vertical-only measurements; previous General/Horizontal output shapes remain identical. verify_phase4b422b.ts changes only its two obsolete availability assertions for Vertical, preserving every previous flight assertion. Added verify_phase4b422c.ts. This report and phase4b422c evidence are added.

DogfightDynamics, all missile sources/definitions/data, camera sources, clock, non-DOGFIGHT branches, HUD source/styles, scenario spawn geometry/config lifecycle and the other eleven pre-existing suites remain unchanged. preservation.json inventories hashes and changed/unchanged files. The ZIP contains only the five changed existing code/test files, two added code/test files, this report and evidence; no dependencies, generated build bundles, backups or temporary tools.

## Limitations and stop point

This is a generic tactical director, not an optimal BFM solver or a complete aerodynamic fighter model. Vertical commitment does not force a full loop or a decisive outcome. Symmetric conditions can produce similar decisions and repeated climbs; some runs rise above 10 km within 120 seconds because the preserved generic thrust/drag model has no altitude-dependent atmosphere/engine model. No height cap or artificial energy loss was introduced to disguise that limit. A stronger long-horizon vertical-position optimizer remains future work. Some encounters extend to several kilometres; no proximity tether is used. Close passes remain possible because existing aircraft collision resolution is absent. Pull-out reserve is a generic precaution, not a guarantee for every arbitrary initial state.

The implemented mode demonstrates continuous vertical pursuit, climbing/descending turns, energy exchange, recovery and horizontal fallback. It does not establish that every recurring tactical stalemate is avoidable, or that every zoom improves position. Rolling Scissors and Vertical Spiral remain unimplemented. Phase 4B.4.2.2C stops here.
