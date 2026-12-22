/** One car: its motion and its door state machine. */
import type { SimConfig } from "../config";
import { planNext } from "./planner";
import type { DoorState, Heading, Passenger, Stops } from "./types";

/** What a car needs from the building around it. */
export interface CarHost {
  stopsFor(car: Elevator): Stops;
  /** Called when a car has halted at a requested floor, before the doors open. */
  arrive(car: Elevator, direction: Heading): void;
  /** Move one passenger in or out. Returns false when nobody is left to move. */
  transfer(car: Elevator): boolean;
}

const LEVEL_TOLERANCE = 1e-4;
/** Minimum open time left after someone steps through the doors. */
const DWELL_AFTER_TRANSFER = 1;

export class Elevator {
  position = 0;
  /** Signed, floors per second. */
  velocity = 0;
  direction: Heading = 0;
  door: DoorState = "closed";
  /** 0 = shut, 1 = fully open. */
  doorOpenness = 0;
  dwellLeft = 0;
  transferLeft = 0;
  inService = true;
  floorsTravelled = 0;
  readonly carCalls = new Set<number>();
  riders: Passenger[] = [];

  constructor(
    readonly id: number,
    private readonly config: SimConfig,
  ) {}

  get floor(): number {
    return Math.round(this.position);
  }

  get isMoving(): boolean {
    return this.velocity !== 0;
  }

  get isFull(): boolean {
    return this.riders.length >= this.config.capacity;
  }

  get brakeDistance(): number {
    return (this.velocity * this.velocity) / (2 * this.config.acceleration);
  }

  isStoppedAt(floor: number): boolean {
    return !this.isMoving && Math.abs(this.position - floor) < LEVEL_TOLERANCE;
  }

  openDoors(): boolean {
    if (!this.isStoppedAt(this.floor)) return false;
    if (this.door === "open") this.dwellLeft = this.config.doorDwellSeconds;
    else this.door = "opening";
    return true;
  }

  closeDoors(): void {
    if (this.door === "open") this.dwellLeft = 0;
  }

  /** Seconds until the doors will be shut, ignoring passengers still to move. */
  get doorDelay(): number {
    const { doorOpenSeconds, doorCloseSeconds, doorDwellSeconds } = this.config;
    switch (this.door) {
      case "closed":
        return 0;
      case "opening":
        return (1 - this.doorOpenness) * doorOpenSeconds + doorDwellSeconds + doorCloseSeconds;
      case "open":
        return Math.max(0, this.dwellLeft) + doorCloseSeconds;
      case "closing":
        return this.doorOpenness * doorCloseSeconds;
    }
  }

  update(dt: number, host: CarHost): void {
    if (this.door === "closed") this.drive(dt, host);
    else this.updateDoors(dt, host);
  }

  private updateDoors(dt: number, host: CarHost): void {
    switch (this.door) {
      case "opening":
        this.doorOpenness = Math.min(1, this.doorOpenness + dt / this.config.doorOpenSeconds);
        if (this.doorOpenness === 1) {
          this.door = "open";
          this.dwellLeft = this.config.doorDwellSeconds;
          this.transferLeft = 0;
        }
        break;
      case "open":
        this.transferLeft -= dt;
        if (this.transferLeft <= 0 && host.transfer(this)) {
          this.transferLeft = this.config.transferSeconds;
          this.dwellLeft = Math.max(this.dwellLeft, DWELL_AFTER_TRANSFER);
          break;
        }
        this.dwellLeft -= dt;
        if (this.dwellLeft <= 0) this.door = "closing";
        break;
      case "closing":
        this.doorOpenness = Math.max(0, this.doorOpenness - dt / this.config.doorCloseSeconds);
        if (this.doorOpenness === 0) this.door = "closed";
        break;
    }
  }

  private drive(dt: number, host: CarHost): void {
    const moving = this.isMoving;
    const heading: Heading = moving ? (this.velocity > 0 ? 1 : -1) : this.direction;
    const step = planNext(this.position, this.brakeDistance, heading, host.stopsFor(this));

    let target: number;
    if (step) {
      target = step.floor;
    } else {
      // Nothing to do: settle level with a floor without opening the doors.
      if (!moving) this.direction = 0;
      if (!moving) target = this.floor;
      else if (heading > 0) target = Math.ceil(this.position + this.brakeDistance - LEVEL_TOLERANCE);
      else target = Math.floor(this.position - this.brakeDistance + LEVEL_TOLERANCE);
    }

    const distance = Math.abs(target - this.position);
    if (distance < LEVEL_TOLERANCE) {
      this.halt(target);
      if (step) host.arrive(this, step.direction);
      return;
    }

    const sign = target > this.position ? 1 : -1;
    const { acceleration, maxSpeed } = this.config;
    // Fastest speed that can still brake in the distance left *after* this step,
    // so the planner never sees the car's own target as out of reach.
    const slowdown = acceleration * dt;
    const brakingLimit = Math.sqrt(slowdown * slowdown + 2 * acceleration * distance) - slowdown;
    const speed = Math.min(Math.abs(this.velocity) + slowdown, maxSpeed, brakingLimit);
    this.direction = sign;

    if (speed * dt >= distance - LEVEL_TOLERANCE) {
      this.floorsTravelled += distance;
      this.halt(target);
      if (step) host.arrive(this, step.direction);
      else this.direction = 0;
      return;
    }
    this.position += sign * speed * dt;
    this.velocity = sign * speed;
    this.floorsTravelled += speed * dt;
  }

  private halt(floor: number): void {
    this.position = floor;
    this.velocity = 0;
  }
}
