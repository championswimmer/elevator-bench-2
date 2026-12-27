/**
 * Configurable default constants for the Elevator Simulator.
 * Adjust these values to customize building size, fleet count, and timing.
 */

export const NUM_FLOORS = 10; // Floors numbered 0 (ground) to NUM_FLOORS - 1 (top)
export const NUM_ELEVATORS = 4; // Elevators numbered 0 to NUM_ELEVATORS - 1

export const FLOOR_TRAVEL_TIME_MS = 1000; // Time to travel between two adjacent floors at 1x speed
export const DOOR_OPEN_TIME_MS = 500; // Door opening animation duration at 1x speed
export const DOOR_DWELL_TIME_MS = 2000; // Duration doors remain fully open at 1x speed
export const DOOR_CLOSE_TIME_MS = 500; // Door closing animation duration at 1x speed

export const SPEED_OPTIONS = [0.5, 1, 2, 4] as const;
export const DEFAULT_SPEED: SpeedMultiplier = 1;

export type SpeedMultiplier = (typeof SPEED_OPTIONS)[number];
