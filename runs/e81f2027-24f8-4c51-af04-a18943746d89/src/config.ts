/** Building layout. Floors are numbered 0..N-1, elevators 0..M-1. */
export const NUM_FLOORS = 10;
export const NUM_ELEVATORS = 4;

/** Durations in simulation milliseconds, i.e. real milliseconds at 1x speed. */
export const FLOOR_TRAVEL_TIME_MS = 1000;
export const DOOR_OPEN_TIME_MS = 500;
export const DOOR_DWELL_TIME_MS = 2000;
export const DOOR_CLOSE_TIME_MS = 500;

export const SPEED_OPTIONS = [0.5, 1, 2, 4] as const;
export const DEFAULT_SPEED = 1;

/** Longest slice of simulation time processed at once, so elevators stay in step with each other. */
export const MAX_STEP_MS = 10;
/** Longest real frame gap that is simulated; a hidden tab resumes instead of jumping ahead. */
export const MAX_FRAME_MS = 250;
