/** Building configuration. Change these two and everything else adapts. */
export const FLOOR_COUNT = 10;
export const ELEVATOR_COUNT = 4;

/** Car mechanics. Distances are in floors, times in simulated seconds. */
export const MAX_SPEED = 1.6;
export const ACCELERATION = 1.1;
export const CAR_CAPACITY = 8;

/** Door timing. */
export const DOOR_TRAVEL_TIME = 0.9;
export const DOOR_DWELL = 2.6;
/** Minimum time doors stay open after the last person steps through. */
export const DOOR_DWELL_AFTER_TRANSFER = 1.1;
export const TRANSFER_TIME = 0.45;

/** Idle cars return to their evenly spread home floors after this long. */
export const PARK_AFTER = 15;

/** Dispatcher: how often waiting calls are reconsidered, and the gain needed to switch car. */
export const REDISPATCH_INTERVAL = 0.5;
export const REDISPATCH_GAIN = 2.5;

/** Seconds of history kept for the travel diagram. */
export const HISTORY_SECONDS = 90;
export const HISTORY_STEP = 0.2;

/** One colour per car; cars beyond the list reuse colours and rely on their number. */
export const CAR_COLORS = [
  "#2563d9", "#c2620a", "#0f8a6a", "#a8327e",
  "#5a6470", "#7b3fb5", "#8a6d00", "#0e7490",
];
