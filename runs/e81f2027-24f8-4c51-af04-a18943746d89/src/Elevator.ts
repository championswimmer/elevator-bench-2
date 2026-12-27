import {
  DOOR_CLOSE_TIME_MS,
  DOOR_DWELL_TIME_MS,
  DOOR_OPEN_TIME_MS,
  FLOOR_TRAVEL_TIME_MS,
} from './config';
import {
  DOWN,
  UP,
  opposite,
  type Direction,
  type DoorState,
  type ElevatorState,
  type HallCall,
  type PlannedStop,
} from './types';

/** What an elevator needs from the building it runs in. */
export interface ElevatorHost {
  hasHallCall(floor: number, direction: Direction): boolean;
  /** The elevator is at the floor and is taking on this call: clear it and record its wait. */
  serviceHallCall(floor: number, direction: Direction): void;
  /** The elevator reached a destination that was selected in its cabin. */
  serviceDestination(requestedAt: number): void;
}

/**
 * One car: a state machine (idle -> moving -> doors) that sweeps its own requests in LOOK order.
 *
 * `direction` is the direction of the current sweep. It survives door cycles, and is null only
 * when the car has nothing left to do.
 */
export class Elevator {
  private _floor = 0;
  private _state: ElevatorState = 'idle';
  private _direction: Direction | null = null;
  private _door: DoorState = 'closed';

  /** Time spent travelling from `floor` towards the next one. */
  private legMs = 0;
  /** Time spent in the current door phase. */
  private doorMs = 0;

  /** Selected destination floor -> time it was selected. */
  private readonly destinations = new Map<number, number>();
  private hallCalls: HallCall[] = [];

  constructor(
    readonly id: number,
    private readonly host: ElevatorHost,
  ) {}

  /** Floor the car is at, or the last one it passed while moving. */
  get floor(): number {
    return this._floor;
  }

  get state(): ElevatorState {
    return this._state;
  }

  get direction(): Direction | null {
    return this._direction;
  }

  get door(): DoorState {
    return this._door;
  }

  /** Continuous position in floors, for animation and distances. */
  get position(): number {
    if (this._state !== 'moving' || this._direction === null) return this._floor;
    return this._floor + this._direction * (this.legMs / FLOOR_TRAVEL_TIME_MS);
  }

  /** 0 = fully closed, 1 = fully open. */
  get doorOpenness(): number {
    switch (this._door) {
      case 'closed':
        return 0;
      case 'opening':
        return this.doorMs / DOOR_OPEN_TIME_MS;
      case 'open':
        return 1;
      case 'closing':
        return 1 - this.doorMs / DOOR_CLOSE_TIME_MS;
    }
  }

  hasDestination(floor: number): boolean {
    return this.destinations.has(floor);
  }

  /** A cabin button was pressed. */
  selectDestination(floor: number, now: number): void {
    if (this._state !== 'moving' && floor === this._floor) {
      if (this._state === 'doors') {
        this.holdDoors();
      } else {
        this.host.serviceDestination(now);
        this.openDoors();
      }
      return;
    }
    if (this.destinations.has(floor)) return;
    this.destinations.set(floor, now);
    this.headTowards(floor);
  }

  /** Whether this car can take the call on its current sweep, without reversing first. */
  canServeOnSweep({ floor, direction }: HallCall): boolean {
    const standingHere = this._state === 'doors' && floor === this._floor;
    if (this._direction === null) return standingHere;
    return this._direction === direction && (standingHere || this.isAhead(floor, direction));
  }

  assign(call: HallCall): void {
    call.elevatorId = this.id;
    if (this._state !== 'moving' && call.floor === this._floor) {
      this._direction = call.direction;
      this.host.serviceHallCall(call.floor, call.direction);
      if (this._state === 'doors') this.holdDoors();
      else this.openDoors();
      return;
    }
    this.hallCalls.push(call);
    this.headTowards(call.floor);
  }

  /** The call was serviced, possibly by another car that happened to stop there. */
  unassign(call: HallCall): void {
    this.hallCalls = this.hallCalls.filter((other) => other !== call);
  }

  /** Runs the car for `dt` ms, carrying time left over from one phase into the next. */
  advance(dt: number): void {
    let remaining = dt;
    while (remaining > 0 && this._state !== 'idle') {
      remaining = this._state === 'moving' ? this.advanceTravel(remaining) : this.advanceDoors(remaining);
    }
  }

  /** Remaining stops in the order the car will make them if nothing else is requested. */
  plannedStops(): PlannedStop[] {
    const first = this._direction;
    if (first === null) return [];
    const back = opposite(first);

    const destinations = [...this.destinations.keys()];
    const callsIn = (d: Direction) => this.hallCalls.filter((c) => c.direction === d).map((c) => c.floor);
    const ahead = (f: number) => this.isAhead(f, first);
    const behind = (f: number) => !ahead(f);
    const inOrder = (floors: number[], d: Direction) => [...new Set(floors)].sort((a, b) => (a - b) * d);

    const sweeps: Array<[Direction, number[]]> = [
      [first, inOrder([...destinations.filter(ahead), ...callsIn(first).filter(ahead)], first)],
      [back, inOrder([...destinations.filter(behind), ...callsIn(back)], back)],
      [first, inOrder(callsIn(first).filter(behind), first)],
    ];

    const stops: PlannedStop[] = [];
    for (const [direction, floors] of sweeps) {
      for (const floor of floors) {
        const picksUp = this.hasCallAt(floor, direction);
        const last = stops[stops.length - 1];
        // A car turning round at a floor makes one stop there, unless it is loading for the old direction.
        if (last && last.floor === floor && last.calls.length === 0) {
          if (picksUp) last.calls.push(direction);
        } else {
          stops.push({ floor, calls: picksUp ? [direction] : [] });
        }
      }
    }
    return stops;
  }

  reset(): void {
    this._floor = 0;
    this._state = 'idle';
    this._direction = null;
    this._door = 'closed';
    this.legMs = 0;
    this.doorMs = 0;
    this.destinations.clear();
    this.hallCalls = [];
  }

  private advanceTravel(dt: number): number {
    const needed = FLOOR_TRAVEL_TIME_MS - this.legMs;
    if (dt < needed) {
      this.legMs += dt;
      return 0;
    }
    this.legMs = 0;
    this._floor += this._direction ?? 0;
    this.arrive();
    return dt - needed;
  }

  private advanceDoors(dt: number): number {
    const duration = {
      opening: DOOR_OPEN_TIME_MS,
      open: DOOR_DWELL_TIME_MS,
      closing: DOOR_CLOSE_TIME_MS,
      closed: 0,
    }[this._door];
    const needed = duration - this.doorMs;
    if (dt < needed) {
      this.doorMs += dt;
      return 0;
    }
    this.doorMs = 0;
    if (this._door === 'opening') {
      this._door = 'open';
    } else if (this._door === 'open') {
      this._door = 'closing';
    } else {
      this._door = 'closed';
      this.leave();
    }
    return dt - needed;
  }

  /** Reached a floor while travelling: stop here, carry on, or finish the sweep. */
  private arrive(): void {
    const direction = this._direction;
    if (direction === null) return;
    const shouldStop =
      this.destinations.has(this._floor) ||
      this.hasCallAt(this._floor, direction) ||
      (!this.hasWork(direction) && this.hasCallAt(this._floor, opposite(direction)));
    if (shouldStop) this.stopHere(direction);
    else this.leave();
  }

  /** Services everything this stop covers and starts the door cycle. */
  private stopHere(direction: Direction): void {
    const floor = this._floor;
    const back = opposite(direction);

    const requestedAt = this.destinations.get(floor);
    if (requestedAt !== undefined) {
      this.destinations.delete(floor);
      this.host.serviceDestination(requestedAt);
    }

    if (this.host.hasHallCall(floor, direction)) {
      // Keep the direction through the door cycle so the new riders can pick a floor that way.
      this.host.serviceHallCall(floor, direction);
    } else if (!this.hasWork(direction)) {
      if (this.host.hasHallCall(floor, back)) {
        this.host.serviceHallCall(floor, back);
        this._direction = back;
      } else {
        this._direction = this.hasWork(back) ? back : null;
      }
    }
    this.openDoors();
  }

  /** Doors are closed (or the car is passing a floor): continue, turn round, or go idle. */
  private leave(): void {
    const direction = this._direction;
    if (direction !== null && this.hasWork(direction)) {
      this._state = 'moving';
      return;
    }
    if (direction !== null) {
      const back = opposite(direction);
      if (this.hasCallAt(this._floor, back)) {
        this._direction = back;
        this.stopHere(back);
        return;
      }
      if (this.hasWork(back)) {
        this._direction = back;
        this._state = 'moving';
        return;
      }
    }
    this._direction = null;
    this._state = 'idle';
  }

  private openDoors(): void {
    this._state = 'doors';
    this._door = 'opening';
    this.doorMs = 0;
  }

  /** Reopens closing doors from wherever they are, or restarts the dwell of open ones. */
  private holdDoors(): void {
    if (this._door === 'closing') {
      this.doorMs = this.doorOpenness * DOOR_OPEN_TIME_MS;
      this._door = 'opening';
    } else if (this._door === 'open') {
      this.doorMs = 0;
    }
  }

  /** Gives a car without a direction one, and sets it off if its doors are closed. */
  private headTowards(floor: number): void {
    this._direction ??= floor > this._floor ? UP : DOWN;
    if (this._state === 'idle') this._state = 'moving';
  }

  private isAhead(floor: number, direction: Direction): boolean {
    return (floor - this._floor) * direction > 0;
  }

  private hasCallAt(floor: number, direction: Direction): boolean {
    return this.hallCalls.some((c) => c.floor === floor && c.direction === direction);
  }

  /** Whether any request lies beyond the current floor in the given direction. */
  private hasWork(direction: Direction): boolean {
    for (const floor of this.destinations.keys()) {
      if (this.isAhead(floor, direction)) return true;
    }
    return this.hallCalls.some((c) => this.isAhead(c.floor, direction));
  }
}
