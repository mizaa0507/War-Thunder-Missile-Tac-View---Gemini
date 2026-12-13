# Verification suites

Durable, deterministic regression suites for each completed phase. They import the real
production modules from `src/renderer/src/` (no mocks of physics, clock or database).

```powershell
npm run verify                              # typecheck tests + run every suite
node scripts/run-verification.mjs phase4b1  # run a single suite (name filter)
```

Run from the project root (`verify_phase4b` reads `data/Guided Weaponry Data - Hono.xlsx`).
Bundled output goes to `tests/.build/` (git-ignored).

| Suite | Covers |
| --- | --- |
| `verify_phase2.ts` | Aircraft meshes, pause/step/resume/restart, determinism, cameras |
| `verify_phase3.ts` | AAM/SAM engagement geometry, maneuver presets, scenario lifecycle |
| `verify_phase4a.ts` | Missile launch, propulsion stages, drag/gravity, 30 vs 120 FPS equivalence |
| `verify_phase4b.ts` | 198-missile workbook import, unique IDs, guidance categories |
| `verify_phase4b1.ts` | Tracking adapter, target kinematics, 5-state geometric tracker, guidance inactive |

Note: `SimulationClock.step(n)` only queues steps; call `clock.advance(0)` to execute them
(the app's frame loop does this every frame, even while paused).

