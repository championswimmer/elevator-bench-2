import type {
  CabinRequest,
  Direction,
  DoorState,
  ElevatorSnapshot,
  ElevatorState,
  HallCall,
  HallDirection,
  SimulationConfig,
} from './types.ts';

const EPS = 1e-6;

export interface ElevatorStepCallbacks {
  onArriveAtFloor: (elevator: Elevator, floor: number, arrivalTimeMs: number) => void;
  onDispatchReady: (elevator: Elevator, timeMs: number) => void;
}

export function hallCallKey(floor: number, direction: HallDirection): string {
  return `${floor}:${direction}`;
}

export function oppositeDirection(direction: HallDirection): HallDirection {
  return direction === 'up' ? 'down' : 'up';
}

/**
 * Represents a single elevator car with continuous vertical motion,
 * door state machine, interior cabin stop queue, and LOOK direction persistence.
 */
export class Elevator {
  readonly id: number;
  private readonly config: SimulationConfig;

  state: ElevatorState = 'idle';
  direction: Direction = 'idle';
  doorState: DoorState = 'closed';
  doorProgress = 0; // 0 = closed, 1 = open
  doorDwellElapsedMs = 0;

  position = 0; // continuous floor coordinate in [0, numFloors - 1]
  currentFloor = 0; // integer floor readout

  readonly cabinStops = new Map<number, CabinRequest>();
  readonly assignedHallCalls = new Map<string, HallCall>();

  constructor(id: number, config: SimulationConfig) {
    this.id = id;
    this.config = config;
  }

  reset(): void {
    this.state = 'idle';
    this.direction = 'idle';
    this.doorState = 'closed';
    this.doorProgress = 0;
    this.doorDwellElapsedMs = 0;
    this.position = 0;
    this.currentFloor = 0;
    this.cabinStops.clear();
    this.assignedHallCalls.clear();
  }

  hasAnyStops(): boolean {
    return this.cabinStops.size > 0 || this.assignedHallCalls.size > 0;
  }

  isStoppedAtFloor(floor: number): boolean {
    return this.state !== 'moving' && Math.abs(this.position - floor) <= EPS;
  }

  /**
   * Returns the elevator's effective service direction for matching incoming hall calls.
   * Distinguishes normal travel in a direction from an empty fetch trip for an opposite-direction hall call.
   */
  getServiceDirection(): Direction {
    if (this.state === 'idle' || this.direction === 'idle') {
      return 'idle';
    }
    if (this.direction === 'up') {
      const hasRegularUp = this.hasRegularStopsInDirection('up', false);
      if (hasRegularUp) {
        return 'up';
      }
      const hasDownAbove = this.hasOppositeHallCallInDirection('up');
      if (hasDownAbove) {
        return 'down';
      }
      return 'up';
    } else {
      const hasRegularDown = this.hasRegularStopsInDirection('down', false);
      if (hasRegularDown) {
        return 'down';
      }
      const hasUpBelow = this.hasOppositeHallCallInDirection('down');
      if (hasUpBelow) {
        return 'up';
      }
      return 'down';
    }
  }

  /**
   * Checks whether this elevator has any unfulfilled stops strictly ahead in `dir`.
   */
  hasStopsAheadInDirection(dir: HallDirection, fromFloor?: number): boolean {
    const ref = fromFloor !== undefined ? fromFloor : this.position;
    for (const floor of this.cabinStops.keys()) {
      if (dir === 'up' ? floor > ref + EPS : floor < ref - EPS) {
        return true;
      }
    }
    for (const call of this.assignedHallCalls.values()) {
      if (dir === 'up' ? call.floor > ref + EPS : call.floor < ref - EPS) {
        return true;
      }
    }
    return false;
  }

  private hasRegularStopsInDirection(dir: HallDirection, includeCurrent: boolean): boolean {
    const ref = this.position;
    const cmp = (floor: number): boolean => {
      if (dir === 'up') {
        return includeCurrent ? floor >= ref - EPS : floor > ref + EPS;
      }
      return includeCurrent ? floor <= ref + EPS : floor < ref - EPS;
    };

    for (const floor of this.cabinStops.keys()) {
      if (cmp(floor)) return true;
    }
    for (const call of this.assignedHallCalls.values()) {
      if (call.direction === dir && cmp(call.floor)) return true;
    }
    return false;
  }

  private hasOppositeHallCallInDirection(travelDir: HallDirection): boolean {
    const opp = oppositeDirection(travelDir);
    const ref = this.position;
    for (const call of this.assignedHallCalls.values()) {
      if (call.direction !== opp) continue;
      if (travelDir === 'up' ? call.floor > ref + EPS : call.floor < ref - EPS) {
        return true;
      }
    }
    return false;
  }

  /**
   * Adds an interior cabin destination.
   * Returns 'reopened' if doors were extended/reopened at the current floor,
   * 'duplicate' if already queued, 'queued' if newly added.
   */
  addCabinDestination(floor: number, simTimeMs: number): 'reopened' | 'duplicate' | 'queued' | 'invalid' {
    if (floor < 0 || floor >= this.config.numFloors) {
      return 'invalid';
    }

    // Pressing current floor while doors are opening, open, or closing keeps/reopens doors and resets dwell timer.
    if (
      this.state === 'doors' &&
      this.isStoppedAtFloor(floor) &&
      (this.doorState === 'opening' || this.doorState === 'open' || this.doorState === 'closing')
    ) {
      this.keepOrReopenDoors();
      return 'reopened';
    }

    if (this.cabinStops.has(floor)) {
      return 'duplicate';
    }

    this.cabinStops.set(floor, { floor, requestedAtMs: simTimeMs });

    // If doors are open with no committed direction yet, hint upcoming direction immediately.
    if (this.state === 'doors' && this.direction === 'idle') {
      if (floor > this.currentFloor) {
        this.direction = 'up';
      } else if (floor < this.currentFloor) {
        this.direction = 'down';
      }
    }

    return 'queued';
  }

  assignHallCall(call: HallCall): void {
    call.assignedElevatorId = this.id;
    this.assignedHallCalls.set(hallCallKey(call.floor, call.direction), call);
  }

  removeAssignedHallCall(floor: number, direction: HallDirection): HallCall | undefined {
    const key = hallCallKey(floor, direction);
    const call = this.assignedHallCalls.get(key);
    if (call) {
      this.assignedHallCalls.delete(key);
    }
    return call;
  }

  keepOrReopenDoors(): void {
    if (this.doorState === 'closing') {
      this.doorState = 'opening';
      this.doorDwellElapsedMs = 0;
    } else if (this.doorState === 'open') {
      this.doorDwellElapsedMs = 0;
    } else if (this.doorState === 'opening') {
      this.doorDwellElapsedMs = 0;
    }
  }

  startDoorCycle(): void {
    this.state = 'doors';
    this.doorState = 'opening';
    this.doorProgress = 0;
    this.doorDwellElapsedMs = 0;
  }

  /**
   * Determines the next floor to stop at in the current direction (LOOK algorithm),
   * or null if no stops remain in `dir`.
   */
  getNextTargetInDirection(dir: HallDirection): number | null {
    const ref = this.position;
    const isMoving = this.state === 'moving';

    let bestRegular: number | null = null;
    for (const floor of this.cabinStops.keys()) {
      const ahead =
        dir === 'up'
          ? isMoving
            ? floor > ref + EPS
            : floor >= ref - EPS
          : isMoving
            ? floor < ref - EPS
            : floor <= ref + EPS;
      if (!ahead) continue;
      if (bestRegular === null || (dir === 'up' ? floor < bestRegular : floor > bestRegular)) {
        bestRegular = floor;
      }
    }

    for (const call of this.assignedHallCalls.values()) {
      if (call.direction !== dir) continue;
      const ahead =
        dir === 'up'
          ? isMoving
            ? call.floor > ref + EPS
            : call.floor >= ref - EPS
          : isMoving
            ? call.floor < ref - EPS
            : call.floor <= ref + EPS;
      if (!ahead) continue;
      if (bestRegular === null || (dir === 'up' ? call.floor < bestRegular : call.floor > bestRegular)) {
        bestRegular = call.floor;
      }
    }

    if (bestRegular !== null) {
      return bestRegular;
    }

    // No regular stops in `dir`; check if we need to travel to the furthest opposite-direction hall call ahead.
    const opp = oppositeDirection(dir);
    let furthestOpposite: number | null = null;
    for (const call of this.assignedHallCalls.values()) {
      if (call.direction !== opp) continue;
      const ahead =
        dir === 'up'
          ? isMoving
            ? call.floor > ref + EPS
            : call.floor >= ref - EPS
          : isMoving
            ? call.floor < ref - EPS
            : call.floor <= ref + EPS;
      if (!ahead) continue;
      if (
        furthestOpposite === null ||
        (dir === 'up' ? call.floor > furthestOpposite : call.floor < furthestOpposite)
      ) {
        furthestOpposite = call.floor;
      }
    }

    return furthestOpposite;
  }

  /**
   * Computes the ordered list of upcoming floors this elevator will visit according to LOOK.
   */
  getOrderedPendingStops(): number[] {
    if (!this.hasAnyStops()) {
      return [];
    }

    const ref = this.position;
    const isMoving = this.state === 'moving';
    const cabin = Array.from(this.cabinStops.keys());
    const upCalls = Array.from(this.assignedHallCalls.values())
      .filter((c) => c.direction === 'up')
      .map((c) => c.floor);
    const downCalls = Array.from(this.assignedHallCalls.values())
      .filter((c) => c.direction === 'down')
      .map((c) => c.floor);

    let activeDir: HallDirection;
    if (this.direction === 'up' || this.direction === 'down') {
      activeDir = this.direction;
    } else {
      // Pick direction of closest stop
      const allFloors = [...cabin, ...upCalls, ...downCalls];
      allFloors.sort((a, b) => Math.abs(a - ref) - Math.abs(b - ref));
      activeDir = allFloors[0] >= ref ? 'up' : 'down';
    }

    const ordered: number[] = [];
    const seen = new Set<number>();
    const pushUnique = (floors: number[]): void => {
      for (const f of floors) {
        if (!seen.has(f)) {
          seen.add(f);
          ordered.push(f);
        }
      }
    };

    if (activeDir === 'up') {
      const aheadUp = [...cabin, ...upCalls]
        .filter((f) => (isMoving ? f > ref + EPS : f >= ref - EPS))
        .sort((a, b) => a - b);
      pushUnique(aheadUp);

      const reverseDown = [...cabin, ...downCalls]
        .filter((f) => !seen.has(f))
        .sort((a, b) => b - a);
      pushUnique(reverseDown);

      const remainingUp = upCalls.filter((f) => !seen.has(f)).sort((a, b) => a - b);
      pushUnique(remainingUp);
    } else {
      const aheadDown = [...cabin, ...downCalls]
        .filter((f) => (isMoving ? f < ref - EPS : f <= ref + EPS))
        .sort((a, b) => b - a);
      pushUnique(aheadDown);

      const reverseUp = [...cabin, ...upCalls]
        .filter((f) => !seen.has(f))
        .sort((a, b) => a - b);
      pushUnique(reverseUp);

      const remainingDown = downCalls.filter((f) => !seen.has(f)).sort((a, b) => b - a);
      pushUnique(remainingDown);
    }

    return ordered;
  }

  /**
   * Decides the next action when elevator is idle or just finished closing its doors.
   * Returns true if the elevator immediately arrived at its current floor.
   */
  decideNextAction(simTimeMs: number, callbacks: ElevatorStepCallbacks): void {
    if (!this.hasAnyStops()) {
      const wasActive = this.state !== 'idle' || this.direction !== 'idle';
      this.state = 'idle';
      this.direction = 'idle';
      this.doorState = 'closed';
      this.doorProgress = 0;
      if (wasActive) {
        callbacks.onDispatchReady(this, simTimeMs);
      }
      return;
    }

    // If there is a stop at our exact current floor, service it immediately.
    const floor = this.currentFloor;
    const hasStopHere =
      this.cabinStops.has(floor) ||
      this.assignedHallCalls.has(hallCallKey(floor, 'up')) ||
      this.assignedHallCalls.has(hallCallKey(floor, 'down'));

    if (hasStopHere && Math.abs(this.position - floor) <= EPS) {
      callbacks.onArriveAtFloor(this, floor, simTimeMs);
      return;
    }

    // Direction persistence: continue in current direction if unfulfilled stops remain ahead
    // and we are not blocked by a building boundary.
    if (this.direction === 'up' && floor < this.config.numFloors - 1) {
      const nextUp = this.getNextTargetInDirection('up');
      if (nextUp !== null && nextUp > this.position + EPS) {
        this.state = 'moving';
        return;
      }
    } else if (this.direction === 'down' && floor > 0) {
      const nextDown = this.getNextTargetInDirection('down');
      if (nextDown !== null && nextDown < this.position - EPS) {
        this.state = 'moving';
        return;
      }
    }

    // Otherwise reverse or pick initial direction toward closest pending stop.
    const prevDir = this.direction;
    if (this.direction === 'up' && this.hasStopsAheadInDirection('down')) {
      this.direction = 'down';
    } else if (this.direction === 'down' && this.hasStopsAheadInDirection('up')) {
      this.direction = 'up';
    } else {
      const allFloors: number[] = [
        ...this.cabinStops.keys(),
        ...Array.from(this.assignedHallCalls.values()).map((c) => c.floor),
      ];
      allFloors.sort((a, b) => Math.abs(a - this.position) - Math.abs(b - this.position));
      const nearest = allFloors[0];
      if (nearest > this.position + EPS) {
        this.direction = 'up';
      } else if (nearest < this.position - EPS) {
        this.direction = 'down';
      } else {
        callbacks.onArriveAtFloor(this, Math.round(nearest), simTimeMs);
        return;
      }
    }

    this.state = 'moving';

    // If direction reversed, let scheduler attach any deferred calls along the new direction.
    if (prevDir !== this.direction) {
      callbacks.onDispatchReady(this, simTimeMs);
    }
  }

  /**
   * Advances this elevator by `dtMs` of simulated time starting at `simTimeStartMs`.
   */
  step(dtMs: number, simTimeStartMs: number, callbacks: ElevatorStepCallbacks): void {
    let remainingMs = dtMs;
    let currentTimeMs = simTimeStartMs;
    let guard = 0;

    while (remainingMs > EPS && guard < 16) {
      guard++;

      if (this.state === 'idle') {
        if (this.hasAnyStops()) {
          this.decideNextAction(currentTimeMs, callbacks);
          if (this.state === 'idle') break;
          continue;
        }
        break;
      }

      if (this.state === 'doors') {
        const consumed = this.stepDoors(remainingMs);
        remainingMs -= consumed;
        currentTimeMs += consumed;

        if (this.doorState === 'closed') {
          this.decideNextAction(currentTimeMs, callbacks);
        }
        continue;
      }

      if (this.state === 'moving') {
        if (this.direction === 'idle') {
          this.decideNextAction(currentTimeMs, callbacks);
          continue;
        }

        const target = this.getNextTargetInDirection(this.direction);
        if (target === null) {
          // No stops left in current direction; re-evaluate.
          this.decideNextAction(currentTimeMs, callbacks);
          continue;
        }

        const distance = Math.abs(target - this.position);
        const speedFloorsPerMs = 1 / this.config.floorTravelTimeMs;
        const maxTravel = remainingMs * speedFloorsPerMs;

        if (maxTravel >= distance - EPS) {
          const usedMs = distance / speedFloorsPerMs;
          this.position = target;
          this.currentFloor = target;
          remainingMs = Math.max(0, remainingMs - usedMs);
          currentTimeMs += usedMs;

          callbacks.onArriveAtFloor(this, target, currentTimeMs);
        } else {
          const delta = (this.direction === 'up' ? 1 : -1) * maxTravel;
          this.position = Math.max(
            0,
            Math.min(this.config.numFloors - 1, this.position + delta),
          );
          this.currentFloor = Math.round(this.position);
          currentTimeMs += remainingMs;
          remainingMs = 0;
        }
      }
    }
  }

  /**
   * Advances the door state machine by up to `dtMs`, returning the amount of time consumed
   * (stops early if doors reach 'closed' so remaining time can be used for movement).
   */
  private stepDoors(dtMs: number): number {
    let remaining = dtMs;
    let consumed = 0;

    while (remaining > EPS && this.state === 'doors') {
      if (this.doorState === 'opening') {
        const openDuration = this.config.doorOpenTimeMs;
        const needed = Math.max(0, (1 - this.doorProgress) * openDuration);
        if (remaining >= needed - EPS) {
          this.doorProgress = 1;
          this.doorState = 'open';
          this.doorDwellElapsedMs = 0;
          remaining = Math.max(0, remaining - needed);
          consumed += needed;
        } else {
          this.doorProgress = Math.min(1, this.doorProgress + remaining / openDuration);
          consumed += remaining;
          remaining = 0;
        }
      } else if (this.doorState === 'open') {
        const dwellDuration = this.config.doorDwellTimeMs;
        const needed = Math.max(0, dwellDuration - this.doorDwellElapsedMs);
        if (remaining >= needed - EPS) {
          this.doorDwellElapsedMs = dwellDuration;
          this.doorState = 'closing';
          remaining = Math.max(0, remaining - needed);
          consumed += needed;
        } else {
          this.doorDwellElapsedMs += remaining;
          consumed += remaining;
          remaining = 0;
        }
      } else if (this.doorState === 'closing') {
        const closeDuration = this.config.doorCloseTimeMs;
        const needed = Math.max(0, this.doorProgress * closeDuration);
        if (remaining >= needed - EPS) {
          this.doorProgress = 0;
          this.doorState = 'closed';
          remaining = Math.max(0, remaining - needed);
          consumed += needed;
          break;
        } else {
          this.doorProgress = Math.max(0, this.doorProgress - remaining / closeDuration);
          consumed += remaining;
          remaining = 0;
        }
      } else {
        break;
      }
    }

    return consumed;
  }

  getSnapshot(): ElevatorSnapshot {
    return {
      id: this.id,
      state: this.state,
      direction: this.direction,
      doorState: this.doorState,
      doorProgress: this.doorProgress,
      position: this.position,
      currentFloor: this.currentFloor,
      cabinDestinations: Array.from(this.cabinStops.keys()).sort((a, b) => a - b),
      pendingStops: this.getOrderedPendingStops(),
    };
  }
}
