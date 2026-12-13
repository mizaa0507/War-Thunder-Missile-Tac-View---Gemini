/**
 * Central tunables. World units are SI: metres, seconds, radians.
 */
export const CONFIG = {
  sim: {
    /** Fixed simulation rate. Physics/guidance will integrate at exactly this step. */
    tickRateHz: 120,
    /** Max fixed steps per rendered frame before excess time is dropped (spiral-of-death guard). */
    maxSubSteps: 16,
    /** Real frame time is clamped to this (s) – e.g. after the window was hidden. */
    maxFrameTime: 0.25,
    /** Selectable time-scale presets. */
    timeScales: [0.05, 0.1, 0.25, 0.5, 1, 2, 4, 8, 16] as const,
    defaultTimeScale: 1
  },
  camera: {
    fov: 60,
    near: 0.5,
    far: 400_000,
    home: { position: [-1800, 900, 2400] as const, target: [0, 0, 0] as const },
    orbit: { minDistance: 5, maxDistance: 150_000 },
    free: { baseSpeed: 250, minSpeed: 5, maxSpeed: 20_000, boost: 5, slow: 0.2, lookSensitivity: 0.0022 },
    follow: {
      defaultDistance: 140,
      minDistance: 25,
      maxDistance: 3_500,
      defaultElevationRad: 0.28,
      lookSensitivity: 0.0045
    },
    chase: {
      defaultDistance: 85,
      minDistance: 25,
      maxDistance: 500,
      heightOffset: 18,
      lookAheadDistance: 45,
      bankCoupling: 0.28
    },
    transitionDuration: 0.45
  },
  world: {
    groundSize: 400_000,
    fogNear: 3_000,
    fogFar: 55_000,
    rangeRingsKm: [1, 5, 10, 20, 40] as const
  },
  hud: {
    /** DOM refresh rate for HUD readouts (Hz) – keeps layout work off the hot path. */
    refreshHz: 15
  }
} as const
