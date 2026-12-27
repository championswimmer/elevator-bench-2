import { MAX_STEP_MS, NUM_ELEVATORS, NUM_FLOORS } from './config';
import { Elevator, type ElevatorHost } from './Elevator';
import { Floor } from './Floor';
import { Metrics } from './Metrics';
import { Scheduler } from './Scheduler';
import type { Direction } from './types';

/** The whole simulation model. Knows nothing about the DOM or real time. */
export class Building implements ElevatorHost {
  readonly floors: readonly Floor[];
  readonly elevators: readonly Elevator[];
  readonly scheduler: Scheduler;
  readonly metrics = new Metrics();
  /** Elapsed simulation time in ms. */
  private now = 0;

  constructor(numFloors = NUM_FLOORS, numElevators = NUM_ELEVATORS) {
    this.floors = Array.from({ length: numFloors }, (_, n) => new Floor(n, numFloors - 1));
    this.elevators = Array.from({ length: numElevators }, (_, id) => new Elevator(id, this));
    this.scheduler = new Scheduler(this.elevators);
  }

  pressHallButton(floor: number, direction: Direction): void {
    const call = this.floors[floor]?.press(direction, this.now);
    if (call) this.scheduler.request(call);
  }

  pressCabinButton(elevatorId: number, floor: number): void {
    if (!this.floors[floor]) return;
    this.elevators[elevatorId]?.selectDestination(floor, this.now);
  }

  advance(dt: number): void {
    for (let remaining = dt; remaining > 0; remaining -= MAX_STEP_MS) {
      const step = Math.min(remaining, MAX_STEP_MS);
      this.now += step;
      for (const elevator of this.elevators) elevator.advance(step);
      this.scheduler.dispatch();
    }
  }

  reset(): void {
    this.now = 0;
    for (const floor of this.floors) floor.reset();
    for (const elevator of this.elevators) elevator.reset();
    this.scheduler.reset();
    this.metrics.reset();
  }

  hasHallCall(floor: number, direction: Direction): boolean {
    return this.floors[floor]?.getCall(direction) !== undefined;
  }

  serviceHallCall(floor: number, direction: Direction): void {
    const call = this.floors[floor]?.getCall(direction);
    if (!call) return;
    this.floors[floor]?.clear(direction);
    this.scheduler.withdraw(call);
    if (call.elevatorId !== null) this.elevators[call.elevatorId]?.unassign(call);
    this.metrics.record(this.now - call.requestedAt);
  }

  serviceDestination(requestedAt: number): void {
    this.metrics.record(this.now - requestedAt);
  }
}
