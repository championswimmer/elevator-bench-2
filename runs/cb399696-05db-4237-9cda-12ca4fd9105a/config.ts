/**
 * Configurable constants for the Elevator Simulator.
 * Change FLOOR_COUNT or ELEVATOR_COUNT to scale the building automatically.
 */
export const FLOOR_COUNT = 10; // Floors 0 (ground) through FLOOR_COUNT - 1 (top)
export const ELEVATOR_COUNT = 4; // Elevators 0 through ELEVATOR_COUNT - 1

export const PHYSICS = {
  /** Maximum travel speed in floors per second */
  MAX_SPEED: 2.1,
  /** Acceleration / deceleration rate in floors per second^2 */
  ACCELERATION: 3.4,
  /** Duration for doors to slide fully open (seconds) */
  DOOR_OPEN_DURATION: 0.75,
  /** Duration doors remain fully open before closing (seconds) */
  DOOR_DWELL_DURATION: 2.2,
  /** Duration for doors to slide fully closed (seconds) */
  DOOR_CLOSE_DURATION: 0.75,
  /** Duration to highlight an arrival chime indicator (seconds) */
  ARRIVAL_FLASH_DURATION: 1.4,
} as const;

export const SPEED_OPTIONS = [0.5, 1, 2, 4] as const;

export const MAX_EVENT_LOG = 60;
