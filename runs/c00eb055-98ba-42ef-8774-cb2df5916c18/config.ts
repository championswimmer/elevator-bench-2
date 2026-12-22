/**
 * Tunable constants. Change NUM_FLOORS / NUM_ELEVATORS and the whole
 * simulator (simulation, dispatcher and UI) adapts automatically.
 */
export const NUM_FLOORS = 10; // floors 0 .. NUM_FLOORS-1 (0 = ground)
export const NUM_ELEVATORS = 4; // cars 0 .. NUM_ELEVATORS-1

export const CONFIG = {
  /** Cruise speed in floors / second (at 1x simulation speed). */
  maxSpeed: 1.7,
  /** Acceleration / deceleration in floors / second². */
  accel: 1.1,
  /** Seconds for doors to fully open (or close). */
  doorTime: 0.9,
  /** Minimum seconds doors stay open once fully open. */
  dwellTime: 2.6,
  /** Seconds between each passenger stepping in / out. */
  transferTime: 0.45,
  /** Passengers per car. */
  capacity: 8,
  /** Max passengers waiting on one floor (extra arrivals walk away). */
  maxWaitingPerFloor: 14,
  /** Idle seconds before a free car drifts to its "home" floor. */
  parkDelay: 10,
  /** Dispatch: extra cost (s) per stop already queued on a car. */
  loadPenalty: 2.2,
  /** Dispatch: a call is only moved to another car if it saves this many seconds. */
  reassignMargin: 4,
  /** How often (sim seconds) the dispatcher re-evaluates open calls. */
  dispatchInterval: 0.5,
  /** Max entries in the event log. */
  logSize: 60,
} as const;

export const floorLabel = (f: number): string => String(f);
