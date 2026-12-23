import { NUM_ELEVATORS, NUM_FLOORS } from "./constants";
import { Elevator } from "./Elevator";
import { directionTo, nextDirection, orderedStops, selectElevator, servesAt } from "./Scheduler";
import type { HallCall, HallDirection, StopRequest } from "./types";

export function hallKey(floor: number, direction: HallDirection): string {
  return `${floor}:${direction}`;
}

export class Building {
  elevators: Elevator[] = [];
  readonly hallCalls = new Map<string, HallCall>();
  elapsedMs = 0;
  completedTrips = 0;
  totalWaitMs = 0;

  constructor() {
    this.reset();
  }

  get averageWaitSeconds(): number {
    return this.completedTrips ? this.totalWaitMs / this.completedTrips / 1000 : 0;
  }

  get deferredCalls(): number {
    return [...this.hallCalls.values()].filter((call) => call.assignedTo === null).length;
  }

  reset(): void {
    this.elevators = Array.from({ length: NUM_ELEVATORS }, (_, id) => new Elevator(id));
    this.hallCalls.clear();
    this.elapsedMs = 0;
    this.completedTrips = 0;
    this.totalWaitMs = 0;
  }

  callHall(floor: number, direction: HallDirection): void {
    if (!Number.isInteger(floor) || floor < 0 || floor >= NUM_FLOORS ||
        (direction !== 1 && direction !== -1) ||
        (floor === 0 && direction === -1) || (floor === NUM_FLOORS - 1 && direction === 1)) return;

    const key = hallKey(floor, direction);
    if (this.hallCalls.has(key)) return;

    this.hallCalls.set(key, { floor, direction, requestedAt: this.elapsedMs, assignedTo: null });
    this.reconcile();
  }

  selectDestination(id: number, floor: number): void {
    const car = this.elevators[id];
    if (!car || !Number.isInteger(floor) || floor < 0 || floor >= NUM_FLOORS) return;

    if (car.state === "doors" && car.floor === floor) {
      car.openDoors();
      return;
    }

    if (car.destinations.has(floor)) return;
    car.destinations.set(floor, { floor, direction: 0, requestedAt: this.elapsedMs });
    this.reconcile();
  }

  private callsFor(car: Elevator): HallCall[] {
    return [...this.hallCalls.values()].filter((call) => call.assignedTo === car.id);
  }

  private requestsFor(car: Elevator): StopRequest[] {
    return [...car.destinations.values(), ...this.callsFor(car)];
  }

  stopsFor(car: Elevator): number[] {
    return orderedStops(car, this.requestsFor(car));
  }

  private dispatchPending(): void {
    for (const call of this.hallCalls.values()) {
      if (call.assignedTo !== null) continue;
      const car = selectElevator(call, this.elevators);
      if (!car) continue;

      call.assignedTo = car.id;
      if (car.state === "idle") {
        car.state = "moving";
        car.direction = directionTo(car.floor, call.floor) || call.direction;
      }
    }
  }

  private complete(request: StopRequest): void {
    this.completedTrips++;
    this.totalWaitMs += this.elapsedMs - request.requestedAt;
  }

  private serviceFloor(car: Elevator): boolean {
    let serviced = false;
    const destination = car.destinations.get(car.floor);
    if (destination) {
      this.complete(destination);
      car.destinations.delete(car.floor);
      serviced = true;
    }

    for (const call of this.callsFor(car)) {
      if (servesAt(call, car.floor, car.direction)) {
        this.complete(call);
        this.hallCalls.delete(hallKey(call.floor, call.direction));
        serviced = true;
      }
    }

    if (serviced) car.openDoors();
    return serviced;
  }

  private reconcile(): void {
    // First assign callers to currently available cars, then reconsider dispatch
    // after any waiting car becomes idle or changes direction at a landing.
    this.dispatchPending();

    for (const car of this.elevators) {
      if (!car.ready) continue;
      const requests = this.requestsFor(car);
      if (!requests.length) {
        car.setIdle();
        continue;
      }
      car.state = "moving";
      car.direction = nextDirection(car.floor, car.direction, requests);
    }

    this.dispatchPending();

    for (const car of this.elevators) {
      if (car.state === "doors") {
        this.serviceFloor(car);
      } else if (car.state === "moving" && car.ready) {
        if (!this.serviceFloor(car)) car.move(car.direction);
      }
    }
  }

  advance(ms: number): void {
    // Advance all cars together to each next event so waits and assignments are
    // independent of animation frame rate, including at high simulation speeds.
    while (ms > 0) {
      const active = this.elevators.filter((car) => car.remainingMs > 0);
      if (!active.length) {
        this.elapsedMs += ms;
        return;
      }

      const step = Math.min(ms, ...active.map((car) => car.remainingMs));
      for (const car of active) car.advance(step);
      this.elapsedMs += step;
      ms -= step;

      const finished = active.filter((car) => car.remainingMs === 0);
      if (finished.length) {
        for (const car of finished) car.finishPhase();
        this.reconcile();
      }
    }
  }
}
