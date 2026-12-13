# Phase 4B.4.2.1 — True 3D DOGFIGHT flight dynamics

Implemented 2026-10-27 in the authoritative `PROJ` application. This is the flight dynamics foundation only. Stop here for user review; the four tactical BFM controllers and missile A/B replay are not implemented.

## Inspection and preservation

Read the handoff WORK_HANDOFF.md and PHASE_4B4_1_README.md before editing. A SHA-256 comparison found every file shared with the handoff identical, including aircraft, scenario, missile, UI, verification and configuration files. Only WORK_HANDOFF.md was handoff-only. No Git checkout was present in PROJ, so comparison used file hashes rather than Git history. The main project's extra dependencies, scratch work, archived ZIP and generated output were retained. No source files were copied from the handoff.

Inspected AircraftSystem, FlightPath and state types, ScenarioController, AircraftView, camera/HUD consumers, missile launch inheritance, clock and regression runner. World coordinates are +X east, +Y up, -Z north. Aircraft local -Z is nose, +Y dorsal/lift and +X right wing. Positive bank is right wing down. Missile release inherits world aircraft velocity and quaternion-derived launch geometry; those systems are unchanged.

The baseline passed typecheck, all nine pre-existing suites and production build before modification.

## Files changed or added

- `src/renderer/src/aircraft/AircraftSystem.ts` — route DOGFIGHT into isolated dynamics; convert existing pilot intent to bounded lift demand; reset and clone the physical state for restart and previews. AAM/SAM integration remains on its existing branch. Remove the sinusoidal solo DOGFIGHT fallback in favor of neutral flight intent.
- `src/renderer/src/aircraft/DogfightDynamics.ts` — new quaternion, lift, gravity, energy and roll integrator, plus measured diagnostics and a control port for future pilots.
- `src/renderer/src/aircraft/types.ts` — additive optional diagnostics on fixed-step snapshots: 3D flight-path rate/radius, specific energy and body roll rate. Existing horizontal yaw/radius fields retain their meanings.
- `tests/verification/verify_phase4b421.ts` — new focused dynamics, energy, continuity, lifecycle, repeatability and launch compatibility suite.
- `verification-results/phase4b421-measurements.json` — measured output from the final verification run, with duplicate deterministic runs removed.
- `PHASE_4B4_2_1_README.md` — this implementation/validation report.

No package, missile data, seeker, guidance, camera, HUD, scenario selector, launch control or timing files changed. All nine existing verification files remain byte-identical to the baseline. No new dependencies.

## Model and approximations

This is a generic coordinated point mass, not a validated aircraft-specific six-degree-of-freedom aerodynamic model. Body nose follows velocity (zero angle of attack/sideslip approximation). The dorsal body axis supplies positive normal lift perpendicular to velocity. The integration is:

`a = n*g*liftDirection + (0,-g,0) + axialAcceleration*velocityDirection`

`g = 9.80665 m/s²`; available load is `min(9, 9*(v/185)²)` G. The 185 m/s corner and 9 G structural ceiling are inherited generic assumptions. The pilot command remains capped at 8 G. Unlike the old model, there is no fictitious minimum 1.05 G lift at very low speed. Load commands slew at 12 G/s, with immediate enforcement of the aerodynamic ceiling as speed falls. Negative lift and stalled-airframe rotation are outside this phase.

Roll commands are limited to 120°/s, retaining the prior roll limit, with a new generic 360°/s² roll acceleration cap to make reversals smooth. Bank hold requests a rate proportional to signed bank error. Future pilots can command body roll rate directly through the same rate and acceleration limits. Attitude is parallel-transported using the actual change of velocity direction, then normalized; Euler heading/pitch are outputs, never integrated steering inputs. This supports inverted, vertical, oblique and changing maneuver planes without an Euler pitch clamp. Body lift always follows the bank actually achieved, never the requested bank.

Generic axial acceleration (m/s²):

`8*throttle - 2*(v/200)² - 0.12*n²*(200/max(v,40))²`

The constants 8, 2, 0.12 and the 40 m/s regularization are explicit simulation choices, not measured thrust or drag values for a fighter. They provide bounded propulsion, quadratic parasitic drag and lift-dependent induced drag. No altitude density, Mach, mass/fuel burn or engine thrust curves are modeled. The low-speed denominator regularization prevents divergent induced drag; the lift ceiling still decreases with v². High-G flight costs more energy than low-G flight at the same conditions, though propulsion can cover the cost in parts of this generic envelope. This is not a claim that every 8 G maneuver must decelerate.

Specific mechanical energy is `E = v²/2 + g*h`, in J/kg. Lift does no work in the continuous equations. Gravity exchanges kinetic/potential energy; propulsion and drag change total energy. Explicit midpoint force evaluation and trapezoidal position integration introduce small finite-step numerical error. The idle 8 G 10-second trial loses 15,039.65 J/kg; independent work quadrature gives -15,027.68 J/kg (11.97 J/kg difference, about 0.08%). The 1 G trial differs by under 0.001 J/kg. These are integration/quadrature errors, not artificial energy corrections.

The global 120 Hz clock is unchanged. Coarse trajectory preview steps are internally subdivided to at most 1/120 s. Previews clone physical state and cannot mutate the live aircraft; solo preview commands do not predict reciprocal AI behavior.

The existing pilot's requested climb rate is converted to vertical acceleration error feedback (gain 1.8/s) and then to normal load using current bank/pitch. This is a simple flight director, not a prescribed climb velocity. Saturated lift can cause altitude loss. The director remains suitable primarily for the inherited near-level pilot; future tactical pilots should use the body load/roll control port for full vertical tactics. The existing AI still requests mostly horizontal rate fighting and can still settle into repetitive circles. This phase does not claim to solve that tactical behavior.

Both speed controls remain scenario initialization inputs. Their existing setters deliberately restart setup; per-tick DOGFIGHT integration never restores the selected speed. In combat the current pilot uses full available generic propulsion. No position corrections, boundaries, tethers, separation forcing, random decisions, automatic launches or outcome guarantees were added. Existing preset AAM/SAM and free-flight motion is preserved.

General equation references, not coefficient calibration: [NASA lift equation](https://www1.grc.nasa.gov/beginners-guide-to-aeronautics/lift-equation/) supports the v² lift relationship; [NASA drag coefficient](https://www1.grc.nasa.gov/beginners-guide-to-aeronautics/drag-coefficient/) describes parasitic and lift-squared induced drag. The normalization and numerical constants above are our documented generic approximations.

## Measured maneuver results

Values below are samples from actual fixed-step simulation, not theoretical performance predictions. Rates/radii here describe **3D flight-path curvature**; existing snapshot yaw rate and turn radius remain horizontal metrics.

The three turn trials begin at 220 m/s, 4,000 m altitude, 60° bank, throttle 0.35, and run 12 seconds. The climb/descent controller requests ±20 m/s vertical speed. Values are at the final tick:

| Trial | Speed m/s | Actual G | Path rate °/s | Radius m | Bank ° | Pitch ° | Altitude m | ΔE J/kg |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Level turn | 219.82 | 2.000 | 4.427 | 2,844.9 | 60.00 | 0.00 | 3,999.89 | -40.21 |
| Climbing turn | 208.08 | 2.012 | 4.709 | 2,531.6 | 60.10 | 5.52 | 4,222.36 | -370.96 |
| Descending turn | 229.13 | 1.999 | 4.243 | 3,094.1 | 59.92 | -5.01 | 3,782.28 | -85.11 |

The 35-second body-control trials start at 300 m/s and 5,000 m, request 6 G and full propulsion. Vertical flight reaches pitch +89.96°/-89.98° and a 7,476.12 m peak altitude. Final speed is 350.04 m/s, 6 G, path rate 8.257°/s, radius 2,428.9 m, bank 0°, pitch 31.19°, altitude 4,761.24 m. Descending from the loop's apex returns potential energy to speed.

The oblique trial rolls at 40°/s during its first second, then holds body roll rate zero. It reaches pitch ±43.19° and peak altitude 6,860.51 m; final speed 352.26 m/s, 6 G, path rate 8.502°/s, radius 2,373.9 m, bank 42.42°, pitch 16.22°, altitude 4,724.25 m.

The changing-plane trial commands 35°/s body roll between 6 and 8 seconds. It reaches +70.23°/-70.94° pitch; final speed 354.82 m/s, 6 G, path rate 8.266°/s, radius 2,459.4 m, bank 19.84°, pitch 33.19°, altitude 4,461.11 m. These are load/roll inputs, never scripted position paths.

The idle-power comparison starts at 220 m/s and 6,000 m and runs 10 seconds: 1 G ends at 197.19 m/s and loses 4,758.01 J/kg; an 8 G command ends at 125.08 m/s and loses 15,039.65 J/kg, with available G reducing as speed falls.

## Measured continuous DOGFIGHT results

Each pair runs for 60 seconds at 120 Hz, twice, from the existing front geometry at 2,000 m target altitude. Both final snapshots are bit-for-bit identical between repeat runs. Peak load across each engagement is 8.0 G. Separation extrema are observations, never enforced bounds.

| Entry speeds A/B m/s | Final speeds A/B m/s | Final A rate °/s | Final A radius m | Final A bank/pitch ° | Final A altitude m | ΔE A J/kg | Min/max separation m |
|---|---:|---:|---:|---:|---:|---:|---:|
| 195/200 | 145.44/145.73 | 21.138 | 394.2 | 79.63/-0.14 | 1,986.48 | -8,568.99 | 94.8/2,254.2 |
| 220/220 | 184.29/178.22 | 24.194 | 436.4 | 82.82/-0.04 | 1,995.01 | -7,266.70 | 48.1/2,771.5 |
| 185/185 | 145.14/145.17 | 21.093 | 394.3 | 79.59/-0.11 | 1,987.61 | -6,700.91 | 93.8/1,987.3 |
| 280/190 | 310.24/145.21 | 14.375 | 1,236.5 | 82.82/-0.07 | 1,987.11 | +8,796.59 | 90.8/2,990.1 |

The JSON contains both aircraft's actual final G, rate, radius, bank, pitch, altitude and energy changes; final/min/max separation; final and closest 3D opponent-tail aspect. Aspect is the angle between A→B line of sight and B velocity: 0° is tail-on, 180° head-on. The closest measured aspects for the four pairs are 0.040°, 0.179°, 0.021° and 0.040°. Equal selected speeds do not enforce equal subsequent states: initial headings, altitude, bank and pilot geometry are independent.

## Verification and limitations

- `npm run typecheck`: PASS (node and renderer).
- `npm run verify`: PASS — all 10 suites, including all nine unmodified existing suites.
- `npm run build`: PASS — Electron main, preload and renderer production output.
- New checks cover level/climbing/descending turns; full vertical/oblique/changing planes; speeds 40/100/185/500 m/s for lift and roll limits; independent equal/asymmetric speed settings; mechanical energy/work; trajectory-derived G and curvature; finite normalized quaternions; position/orientation continuity; pause/resume/single step/time scaling; exact restart; deterministic repeats; preview isolation; mode transitions; real steep-flight missile launch inheritance.
- Missile performance definitions and all missile systems are byte-identical to the baseline. Existing missile regression suites pass. No automatic launch or missile superiority behavior was added.
- No fresh Electron GUI/visual testing was performed. Existing fixture-based screenshot checks are archived evidence only, not fresh visual approval. Keyboard interaction, rendered camera transitions through a vertical loop and appearance of trails/HUD need a live review. There are no new screenshots or runtime video claims.
- Euler bank/heading are convention-dependent near vertical flight; quaternion pose stays continuous. Existing HUD/camera Euler consumers were preserved and were not visually assessed at the poles. New diagnostics are authoritative fixed-step fields; existing interpolation does not expose the added optional diagnostics.
- No aircraft-specific aerodynamics, stall/spin dynamics, angle-of-attack model, negative-G envelope, terrain collision response or atmosphere/thrust tables. No floor clipping or aircraft repositioning was added; sufficiently aggressive commands can reach terrain. The existing near-level AI remains the main tactical limitation.

## Update package

The accompanying small ZIP contains only the six paths listed above, preserving project-relative paths. It excludes node_modules, build output, temporary tooling, original source backups and test bundles. Changes are already applied to the main PROJ directory; no extraction is needed there. Keep the ZIP for transfer/review. Only this phase is completed; wait for approval before starting 4B.4.2.2.
