export type Direction = 1 | -1;
/** A direction, or 0 when a car has no commitment either way. */
export type Heading = Direction | 0;

export type DoorState = "closed" | "opening" | "open" | "closing";

export type TrafficPattern = "mixed" | "up-peak" | "down-peak";

export interface Passenger {
  id: number;
  origin: number;
  destination: number;
  spawnedAt: number;
}

export interface HallCall {
  floor: number;
  direction: Direction;
  createdAt: number;
  /** Car currently responsible for the call, or null if none can take it. */
  carId: number | null;
}

/** Everything one car has been asked to stop for. */
export interface Stops {
  car: Set<number>;
  up: Set<number>;
  down: Set<number>;
}
