/** Building size. Change these two constants to resize the whole simulator. */
export const FLOOR_COUNT = 10;
export const ELEVATOR_COUNT = 4;

export interface SimConfig {
  floorCount: number;
  elevatorCount: number;
  /** Maximum riders per car; a full car skips hall calls. */
  capacity: number;
  /** Floors per second. */
  maxSpeed: number;
  /** Floors per second squared (used for both speeding up and braking). */
  acceleration: number;
  doorOpenSeconds: number;
  doorCloseSeconds: number;
  /** How long doors stay open after the last passenger movement. */
  doorDwellSeconds: number;
  /** Time for one passenger to step in or out. */
  transferSeconds: number;
}

export const DEFAULT_CONFIG: SimConfig = {
  floorCount: FLOOR_COUNT,
  elevatorCount: ELEVATOR_COUNT,
  capacity: 8,
  maxSpeed: 1.6,
  acceleration: 1.2,
  doorOpenSeconds: 0.7,
  doorCloseSeconds: 0.8,
  doorDwellSeconds: 2.4,
  transferSeconds: 0.35,
};
