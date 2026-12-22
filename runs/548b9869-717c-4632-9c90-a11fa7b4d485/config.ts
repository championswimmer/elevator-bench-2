// Central configuration for the elevator simulator.
// Change these constants to reshape the building.
// If you change FLOOR_COUNT, also update --floor-count in styles.css (:root).

export const FLOOR_COUNT = 10;
export const ELEVATOR_COUNT = 4;

// Visual: pixel height of one floor (mirrored by --floor-h in styles.css).
export const FLOOR_HEIGHT_PX = 64;

// Simulation physics (in simulated seconds / floors).
export const ELEVATOR_SPEED = 1.8; // floors per second
export const DOOR_MOVE_TIME = 1.0; // seconds for doors to fully open or close
export const DOOR_DWELL_TIME = 2.2; // seconds doors stay open per stop

// How many passengers spawn per hall call (1..N).
export const MAX_PASSENGERS_PER_CALL = 3;
