# Phase 4B.4.1 — Focused Dogfight BFM update

This small update contains **three changed files** from the uploaded War Thunder Missile Tac View project. It is a focused refinement of the existing dogfight implementation, not a redesign of the simulator.

## Apply to the Windows project

1. Close the running Electron app.
2. Back up the three corresponding source/test files listed below.
3. Extract the update ZIP **into the existing project folder**, preserving its `src/` and `tests/` paths. Overwrite only these matching files.
4. From the project folder, run `npm run typecheck`, `npm run verify`, then `npm run build`.
5. Start DOGFIGHT and test `Front`, `Rear`, and `Side`, preferably at the new default 195/200 m/s and then with your own independent speed settings.

## Changed files

- `src/renderer/src/aircraft/AircraftSystem.ts`: persistent rate-fight turn direction; 8G coherent coordinated-turn cap; roll-rate protection; hysteresis before switching to lead pursuit; real overshoot recovery; minimal geometry-dependent vertical trim rather than autonomous yo-yos, scissors, dives, and heading reversals every tick. Rear-aspect attackers keep an already favorable offensive perch.
- `src/renderer/src/scenario/ScenarioController.ts`: default focused dogfight entry speeds of 195/200 m/s (only where no explicit speeds were supplied or the original 250/260 defaults were untouched when switching modes); opposing but slightly asymmetric headings; existing tight entry separation and independent controls preserved.
- `tests/verification/verify_phase4b4.ts`: validates speed presets, initial merge, rear-aspect attack, sustained rate fraction, roll reversals, altitude stability, G, turn rate/radius, aspects, separation, continuity, and deterministic behavior.

## Physics and AI approximations

The aircraft *do not have specific aerodynamic performance tables*. As already represented by the project: structural limit 9G, commanded sustained rate-fight limit 8G, approximate 185 m/s corner speed, approximate 120 deg/s roll-rate limit, coordinated horizontal turn law `turn rate = g × tan(bank) / horizontal speed`, `radius = horizontal speed² / lateral acceleration`. Below corner speed, maximum available G varies with speed squared. The requested G-limited model is maintained; no multiplication of arbitrary heading increments, artificial tethers, position snaps, or teleportation are used.

Important remaining approximation: the simulation currently maintains each selected airspeed without realistic induced-drag/engine energy modeling. Thus 8G can be sustained indefinitely; do not read the rate values as aircraft-specific performance claims. This update deliberately does not extend into a full flight/energy model.

## Representative 25-second 120 Hz simulation results

| Speeds A/B | Peak turn rate A/B | Tightest radius A/B | Peak load | Maximum separation | Bank reversals A/B |
| --- | --- | --- | --- | --- | --- |
| 195 / 200 m/s | 22.9 / 22.3 deg/s | 489 / 514 m | 8.0 G | 1,952 m | 0 / 0 |
| 220 / 220 m/s | 20.3 / 20.3 deg/s | 622 / 622 m | 8.0 G | 2,436 m | 0 / 0 |
| 185 / 185 m/s | 24.1 / 24.1 deg/s | 440 / 440 m | 8.0 G | 1,708 m | 0 / 0 |
| 280 / 190 m/s | 15.9 / 23.5 deg/s | 1,007 / 464 m | 8.0 G peak | 2,705 m | 1 / 0 |

These are **simulation results**, not real aircraft capability numbers. Turn radius naturally grows with speed; the AI does not constrain maximum separation. The source test emits further data: average rate and G, minimum and mean separation, opponent tail-aspect, altitude excursion, and per-tick position continuity.

## Verification and limits

- `npm run typecheck`: passed.
- `npm run build`: passed.
- `npm run verify`: all 9 verification suites passed after extracting the original workbook and archived Electron test fixtures from the supplied ZIP.
- Electron runtime: **not freshly visually tested** in this Linux environment. The `verify_phase4b1_1` suite reads existing Electron JSON/screenshot fixtures provided in your ZIP, so its pass does **not** mean we replayed the app's UI live after this patch.
- No missile steering, seeker, proximity fuze, physics, camera, or unrelated scenario changes were made in this update.

## What to look for visually

In Front DOGFIGHT at 195/200 m/s, the aircraft should merge at ~800 m separation, bank into sustained turns without constantly rolling across the horizon, and stay mostly level. It is normal for the separation to grow during a two-circle rate fight: at 8G, each aircraft's turn radius is roughly half a kilometer. For a dramatically tighter fight at the *same* G limit, select speeds closer to 185 m/s using both speed controls.
