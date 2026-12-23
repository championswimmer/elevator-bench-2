import {
  DOOR_CLOSE_TIME_MS,
  DOOR_DWELL_TIME_MS,
  DOOR_OPEN_TIME_MS,
  FLOOR_TRAVEL_TIME_MS,
} from "./constants";
import type { Direction, DoorState, ElevatorState, StopRequest } from "./types";

export class Elevator {
  readonly destinations = new Map<number, StopRequest>();
  state: ElevatorState = "idle";
  direction: Direction = 0;
  floor = 0;
  position = 0;
  targetFloor = 0;
  doorState: DoorState = "closed";
  doorOpenness = 0;
  remainingMs = 0;

  constructor(readonly id: number) {}

  get ready(): boolean {
    return this.remainingMs === 0 && this.doorState === "closed";
  }

  setIdle(): void {
    this.state = "idle";
    this.direction = 0;
  }

  move(direction: Direction): void {
    this.state = "moving";
    this.direction = direction;
    this.targetFloor = this.floor + direction;
    this.remainingMs = FLOOR_TRAVEL_TIME_MS;
  }

  openDoors(): void {
    this.state = "doors";

    if (this.doorOpenness === 1) {
      this.doorState = "open";
      this.remainingMs = DOOR_DWELL_TIME_MS;
      return;
    }

    if (this.doorState !== "opening") {
      this.doorState = "opening";
      this.remainingMs = (1 - this.doorOpenness) * DOOR_OPEN_TIME_MS;
    }
  }

  advance(ms: number): void {
    if (this.state === "idle" || this.remainingMs === 0) return;
    this.remainingMs = Math.max(0, this.remainingMs - ms);

    if (this.state === "moving") {
      this.position = this.targetFloor - this.direction * this.remainingMs / FLOOR_TRAVEL_TIME_MS;
    } else if (this.doorState === "opening") {
      this.doorOpenness = 1 - this.remainingMs / DOOR_OPEN_TIME_MS;
    } else if (this.doorState === "closing") {
      this.doorOpenness = this.remainingMs / DOOR_CLOSE_TIME_MS;
    }
  }

  finishPhase(): void {
    if (this.state === "moving") {
      this.floor = this.targetFloor;
      this.position = this.floor;
    } else if (this.doorState === "opening") {
      this.doorOpenness = 1;
      this.doorState = "open";
      this.remainingMs = DOOR_DWELL_TIME_MS;
    } else if (this.doorState === "open") {
      this.doorState = "closing";
      this.remainingMs = DOOR_CLOSE_TIME_MS;
    } else if (this.doorState === "closing") {
      this.doorOpenness = 0;
      this.doorState = "closed";
    }
  }
}
