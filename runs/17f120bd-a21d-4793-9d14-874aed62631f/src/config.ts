/**
 * Top-level configurable building dimensions.
 * Change these constants to resize the entire simulation and UI layout.
 */
export const FLOOR_COUNT = 10;
export const ELEVATOR_COUNT = 4;

/**
 * Simulation physics, door timing, and scheduler tuning constants.
 */
export const SIM_CONFIG = {
  FLOOR_COUNT,
  ELEVATOR_COUNT,

  /** Maximum cabin travel speed (floors per second). */
  MAX_SPEED_FLOORS_PER_SEC: 1.8,

  /** Cabin acceleration magnitude (floors per second squared). */
  ACCEL_FLOORS_PER_SEC2: 2.2,

  /** Door transition durations (seconds). */
  DOOR_OPEN_DURATION: 0.75,
  DOOR_DWELL_DURATION: 2.4,
  DOOR_CLOSE_DURATION: 0.75,

  /** Scheduler heuristic weights (in floor-distance equivalents). */
  STOP_PENALTY_FLOORS: 2.5,
  OPPOSITE_DIR_PENALTY: 6.0,
  REASSIGN_HYSTERESIS: 2.0,

  /** Fixed integration substep ceiling for deterministic physics (seconds). */
  MAX_SUBSTEP_SEC: 0.025,

  /** Available simulation speed multipliers. */
  SPEED_OPTIONS: [0.5, 1, 2, 4] as const,

  /** Maximum number of dispatch feed log entries kept in memory. */
  MAX_LOG_ENTRIES: 40,
} as const;
