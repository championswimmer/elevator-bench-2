import { Elevator, hallCallKey } from './Elevator.ts';
import type { HallCall, HallDirection } from './types.ts';

const EPS = 1e-6;

/**
 * SCAN / LOOK scheduler managing hall call assignment and deferred dispatch.
 *
 * Rules:
 * 1. Assign to closest elevator already travelling toward the floor in the matching direction.
 * 2. Otherwise assign to closest idle elevator.
 * 3. If all elevators are busy in conflicting directions or have already passed the floor,
 *    keep the call in the pending queue and dispatch when an elevator becomes idle or reverses.
 */
export class Scheduler {
  // All active hall calls (both assigned and unassigned/deferred), keyed by `${floor}:${direction}`
  private readonly activeCalls = new Map<string, HallCall>();
  // Ordered queue of unassigned (deferred) hall call keys for FIFO dispatch
  private readonly deferredQueue: string[] = [];

  reset(): void {
    this.activeCalls.clear();
    this.deferredQueue.length = 0;
  }

  hasActiveCall(floor: number, direction: HallDirection): boolean {
    return this.activeCalls.has(hallCallKey(floor, direction));
  }

  getCall(floor: number, direction: HallDirection): HallCall | undefined {
    return this.activeCalls.get(hallCallKey(floor, direction));
  }

  getActiveCallCount(): number {
    return this.activeCalls.size;
  }

  getDeferredCalls(): HallCall[] {
    const result: HallCall[] = [];
    for (const key of this.deferredQueue) {
      const call = this.activeCalls.get(key);
      if (call && call.assignedElevatorId === null) {
        result.push(call);
      }
    }
    return result;
  }

  /**
   * Registers a new hall call and attempts immediate assignment.
   * Returns the assigned elevator (if any), or null if deferred.
   */
  enqueueHallCall(
    floor: number,
    direction: HallDirection,
    simTimeMs: number,
    elevators: Elevator[],
  ): { call: HallCall; assignedElevator: Elevator | null } | null {
    const key = hallCallKey(floor, direction);
    if (this.activeCalls.has(key)) {
      return null;
    }

    const call: HallCall = {
      floor,
      direction,
      requestedAtMs: simTimeMs,
      assignedElevatorId: null,
    };
    this.activeCalls.set(key, call);

    const chosen = this.findBestElevator(call, elevators);
    if (chosen) {
      chosen.assignHallCall(call);
      return { call, assignedElevator: chosen };
    }

    this.deferredQueue.push(key);
    return { call, assignedElevator: null };
  }

  /**
   * Attempts to assign any deferred (unassigned) hall calls in FIFO order.
   * Returns the list of newly assigned pairs so the Building can wake idle elevators.
   */
  dispatchPendingCalls(elevators: Elevator[]): Array<{ call: HallCall; elevator: Elevator }> {
    const assigned: Array<{ call: HallCall; elevator: Elevator }> = [];
    const remaining: string[] = [];

    for (const key of this.deferredQueue) {
      const call = this.activeCalls.get(key);
      if (!call) continue; // already cleared
      if (call.assignedElevatorId !== null) continue;

      const chosen = this.findBestElevator(call, elevators);
      if (chosen) {
        chosen.assignHallCall(call);
        assigned.push({ call, elevator: chosen });
        // Update idle elevator's tentative direction immediately so subsequent deferred
        // calls in the same pass can piggyback if they lie along the same path.
        if (chosen.state === 'idle' && chosen.direction === 'idle') {
          if (call.floor > chosen.position + EPS) {
            chosen.direction = 'up';
            chosen.state = 'moving';
          } else if (call.floor < chosen.position - EPS) {
            chosen.direction = 'down';
            chosen.state = 'moving';
          } else {
            chosen.direction = call.direction;
          }
        }
      } else {
        remaining.push(key);
      }
    }

    this.deferredQueue.length = 0;
    this.deferredQueue.push(...remaining);
    return assigned;
  }

  /**
   * Removes a hall call once serviced by an elevator.
   */
  resolveHallCall(floor: number, direction: HallDirection, elevators: Elevator[]): HallCall | undefined {
    const key = hallCallKey(floor, direction);
    const call = this.activeCalls.get(key);
    if (!call) {
      return undefined;
    }
    this.activeCalls.delete(key);

    const idx = this.deferredQueue.indexOf(key);
    if (idx !== -1) {
      this.deferredQueue.splice(idx, 1);
    }

    for (const elevator of elevators) {
      elevator.removeAssignedHallCall(floor, direction);
    }

    return call;
  }

  /**
   * Finds the best elevator according to SCAN / LOOK rules:
   * 1. Closest elevator already travelling toward `call.floor` in `call.direction`.
   * 2. Otherwise, closest idle elevator.
   * 3. Otherwise, null (defer).
   */
  findBestElevator(call: HallCall, elevators: Elevator[]): Elevator | null {
    // Priority 1: Closest qualifying active elevator moving toward the floor in matching direction
    let bestMoving: Elevator | null = null;
    let bestMovingDist = Infinity;

    for (const elevator of elevators) {
      if (!this.isQualifyingActiveElevator(elevator, call.floor, call.direction)) {
        continue;
      }
      const dist = Math.abs(elevator.position - call.floor);
      if (dist < bestMovingDist - EPS || (Math.abs(dist - bestMovingDist) <= EPS && bestMoving && elevator.id < bestMoving.id)) {
        bestMoving = elevator;
        bestMovingDist = dist;
      }
    }

    if (bestMoving) {
      return bestMoving;
    }

    // Priority 2: Closest idle elevator
    let bestIdle: Elevator | null = null;
    let bestIdleDist = Infinity;

    for (const elevator of elevators) {
      if (elevator.state !== 'idle' || elevator.hasAnyStops()) {
        continue;
      }
      const dist = Math.abs(elevator.position - call.floor);
      if (dist < bestIdleDist - EPS || (Math.abs(dist - bestIdleDist) <= EPS && bestIdle && elevator.id < bestIdle.id)) {
        bestIdle = elevator;
        bestIdleDist = dist;
      }
    }

    return bestIdle;
  }

  private isQualifyingActiveElevator(
    elevator: Elevator,
    targetFloor: number,
    callDirection: HallDirection,
  ): boolean {
    if (elevator.state === 'idle') {
      return false;
    }

    // Must be committed to serving in the matching direction (not fetching an opposite call).
    if (elevator.direction !== callDirection) {
      return false;
    }
    if (elevator.getServiceDirection() !== callDirection) {
      return false;
    }

    // Must not have already passed the requested floor.
    if (elevator.state === 'moving') {
      if (callDirection === 'up') {
        return elevator.position < targetFloor - EPS;
      }
      return elevator.position > targetFloor + EPS;
    }

    // If stopped with doors active, qualify if targetFloor is strictly ahead in travel direction
    // (current-floor door-open pickups are handled separately by Building).
    if (callDirection === 'up') {
      return elevator.currentFloor < targetFloor;
    }
    return elevator.currentFloor > targetFloor;
  }
}
