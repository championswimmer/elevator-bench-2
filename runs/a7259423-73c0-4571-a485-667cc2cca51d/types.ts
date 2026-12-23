export type Direction = -1 | 0 | 1;
export type HallDirection = Exclude<Direction, 0>;
export type DoorState = "closed" | "opening" | "open" | "closing";
export type ElevatorState = "idle" | "moving" | "doors";

export interface StopRequest {
  floor: number;
  requestedAt: number;
  direction: Direction; // Zero denotes a cabin destination.
}

export interface HallCall extends StopRequest {
  direction: HallDirection;
  assignedTo: number | null;
}
