import {
  DEFAULT_SPEED,
  DOOR_CLOSE_TIME_MS,
  DOOR_DWELL_TIME_MS,
  DOOR_OPEN_TIME_MS,
  FLOOR_TRAVEL_TIME_MS,
  NUM_ELEVATORS,
  NUM_FLOORS,
  SPEED_OPTIONS,
  type SpeedMultiplier,
} from './constants.ts';
import { Elevator, hallCallKey, oppositeDirection, type ElevatorStepCallbacks } from './Elevator.ts';
import { Floor } from './Floor.ts';
import { Scheduler } from './Scheduler.ts';
import type {
  BuildingSnapshot,
  HallDirection,
  ServicedRequestEvent,
  SimulationConfig,
} from './types.ts';

const EPS = 1e-6;

/**
 * Top-level simulation controller coordinating floors, elevators, SCAN/LOOK scheduler,
 * simulation clock (pause/resume/speed), and live metrics.
 */
export class Building {
  readonly config: SimulationConfig;
  readonly floors: Floor[];
  readonly elevators: Elevator[];
  readonly scheduler: Scheduler;

  private paused = false;
  private speed: SpeedMultiplier = DEFAULT_SPEED;
  private simTimeMs = 0;

  private completedTrips = 0;
  private totalWaitTimeMs = 0;
  private readonly stepCallbacks: ElevatorStepCallbacks;

  onRequestServiced?: (event: ServicedRequestEvent) => void;

  constructor(overrides?: Partial<SimulationConfig>) {
    this.config = {
      numFloors: overrides?.numFloors ?? NUM_FLOORS,
      numElevators: overrides?.numElevators ?? NUM_ELEVATORS,
      floorTravelTimeMs: overrides?.floorTravelTimeMs ?? FLOOR_TRAVEL_TIME_MS,
      doorOpenTimeMs: overrides?.doorOpenTimeMs ?? DOOR_OPEN_TIME_MS,
      doorDwellTimeMs: overrides?.doorDwellTimeMs ?? DOOR_DWELL_TIME_MS,
      doorCloseTimeMs: overrides?.doorCloseTimeMs ?? DOOR_CLOSE_TIME_MS,
    };

    this.floors = Array.from(
      { length: this.config.numFloors },
      (_, floorNum) => new Floor(floorNum, this.config.numFloors),
    );

    this.elevators = Array.from(
      { length: this.config.numElevators },
      (_, id) => new Elevator(id, this.config),
    );

    this.scheduler = new Scheduler();

    this.stepCallbacks = {
      onArriveAtFloor: (elevator, floor, arrivalTimeMs) => {
        this.handleElevatorArrival(elevator, floor, arrivalTimeMs);
      },
      onDispatchReady: (_elevator, timeMs) => {
        this.dispatchDeferredCalls(timeMs);
      },
    };
  }

  isPaused(): boolean {
    return this.paused;
  }

  getSpeed(): SpeedMultiplier {
    return this.speed;
  }

  getSimTimeMs(): number {
    return this.simTimeMs;
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
  }

  togglePause(): boolean {
    this.paused = !this.paused;
    return this.paused;
  }

  setSpeed(speed: SpeedMultiplier): void {
    if (SPEED_OPTIONS.includes(speed)) {
      this.speed = speed;
    }
  }

  /**
   * Immediately stops all active states, returns all elevators to floor 0 with doors closed,
   * clears all hall calls and cabin selections, and resets all metrics to zero.
   */
  reset(): void {
    this.paused = false;
    this.simTimeMs = 0;
    this.completedTrips = 0;
    this.totalWaitTimeMs = 0;

    for (const floor of this.floors) {
      floor.reset();
    }
    for (const elevator of this.elevators) {
      elevator.reset();
    }
    this.scheduler.reset();
  }

  /**
   * Handles a floor hall call button press (Up or Down).
   * Deduplicates already-active hall calls.
   */
  requestHallCall(floorNumber: number, direction: HallDirection): boolean {
    const floor = this.floors[floorNumber];
    if (!floor || !floor.canCall(direction)) {
      return false;
    }
    if (floor.isActive(direction) || this.scheduler.hasActiveCall(floorNumber, direction)) {
      return false; // Deduplicated
    }

    // If an elevator is already stopped at this floor with doors active and can service this direction,
    // keep/reopen its doors and service immediately (unless paused, in which case queue it).
    if (!this.paused) {
      const doorsElevatorHere = this.findDoorsElevatorAtFloorForDirection(floorNumber, direction);
      if (doorsElevatorHere) {
        if (
          doorsElevatorHere.direction === 'idle' ||
          !doorsElevatorHere.hasStopsAheadInDirection(doorsElevatorHere.direction, floorNumber)
        ) {
          doorsElevatorHere.direction = direction;
        }
        doorsElevatorHere.keepOrReopenDoors();
        this.recordServicedRequest({
          elevatorId: doorsElevatorHere.id,
          floor: floorNumber,
          requestedAtMs: this.simTimeMs,
          arrivedAtMs: this.simTimeMs,
          kind: 'hall',
          hallDirection: direction,
        });
        return true;
      }
    }

    floor.press(direction);
    const result = this.scheduler.enqueueHallCall(
      floorNumber,
      direction,
      this.simTimeMs,
      this.elevators,
    );

    if (result && result.assignedElevator) {
      const elevator = result.assignedElevator;
      if (!this.paused && elevator.state === 'idle') {
        elevator.decideNextAction(this.simTimeMs, this.stepCallbacks);
      }
    }

    return true;
  }

  /**
   * Handles an interior elevator cabin floor button press.
   * Deduplicates already-selected destinations, and keeps/reopens doors if pressed for current floor
   * while doors are opening, open, or closing.
   */
  pressCabinButton(elevatorId: number, targetFloor: number): boolean {
    const elevator = this.elevators[elevatorId];
    if (!elevator || targetFloor < 0 || targetFloor >= this.config.numFloors) {
      return false;
    }

    // While paused, allow queuing new stops without animating doors/movement;
    // when running, pressing current floor during door cycle reopens/resets dwell immediately.
    if (
      this.paused &&
      elevator.state === 'doors' &&
      elevator.isStoppedAtFloor(targetFloor) &&
      (elevator.doorState === 'opening' ||
        elevator.doorState === 'open' ||
        elevator.doorState === 'closing')
    ) {
      elevator.keepOrReopenDoors();
      return true;
    }

    const outcome = elevator.addCabinDestination(targetFloor, this.simTimeMs);
    if (outcome === 'duplicate' || outcome === 'invalid') {
      return false;
    }
    if (outcome === 'reopened') {
      return true;
    }

    if (!this.paused && elevator.state === 'idle') {
      elevator.decideNextAction(this.simTimeMs, this.stepCallbacks);
    }

    return true;
  }

  /**
   * Advances simulation by `deltaRealMs` of wall-clock milliseconds, scaled by speed multiplier.
   * Does nothing when paused.
   */
  tick(deltaRealMs: number): void {
    if (this.paused || deltaRealMs <= 0) {
      return;
    }

    const simDtMs = deltaRealMs * this.speed;
    const startSimTime = this.simTimeMs;
    this.simTimeMs += simDtMs;

    // Ensure any pending calls queued while paused are dispatched when resumed.
    this.dispatchDeferredCalls(startSimTime);

    for (const elevator of this.elevators) {
      elevator.step(simDtMs, startSimTime, this.stepCallbacks);
    }

    // Catch any deferred calls freed by elevators that finished moving or became idle.
    this.dispatchDeferredCalls(this.simTimeMs);
  }

  /**
   * Advances simulation by an exact amount of simulated milliseconds (ignoring speed multiplier),
   * useful for deterministic testing. Respects pause state.
   */
  stepSimulationMs(simDtMs: number): void {
    if (this.paused || simDtMs <= 0) {
      return;
    }
    const startSimTime = this.simTimeMs;
    this.simTimeMs += simDtMs;

    this.dispatchDeferredCalls(startSimTime);

    for (const elevator of this.elevators) {
      elevator.step(simDtMs, startSimTime, this.stepCallbacks);
    }

    this.dispatchDeferredCalls(this.simTimeMs);
  }

  private dispatchDeferredCalls(timeMs: number): void {
    const assignments = this.scheduler.dispatchPendingCalls(this.elevators);
    for (const { elevator } of assignments) {
      if (elevator.state === 'idle' || (elevator.state === 'moving' && elevator.isStoppedAtFloor(elevator.currentFloor))) {
        elevator.decideNextAction(timeMs, this.stepCallbacks);
      }
    }
  }

  private findDoorsElevatorAtFloorForDirection(
    floorNumber: number,
    direction: HallDirection,
  ): Elevator | null {
    for (const elevator of this.elevators) {
      if (elevator.state !== 'doors') continue;
      if (!elevator.isStoppedAtFloor(floorNumber)) continue;
      if (
        elevator.doorState !== 'opening' &&
        elevator.doorState !== 'open' &&
        elevator.doorState !== 'closing'
      ) {
        continue;
      }

      if (elevator.direction === direction || elevator.direction === 'idle') {
        return elevator;
      }
      // If elevator has reached its turnaround point with no stops ahead, it can service the opposite direction.
      if (!elevator.hasStopsAheadInDirection(elevator.direction, floorNumber)) {
        return elevator;
      }
    }
    return null;
  }

  private handleElevatorArrival(elevator: Elevator, floorNumber: number, arrivalTimeMs: number): void {
    elevator.position = floorNumber;
    elevator.currentFloor = floorNumber;

    // 1. Service interior cabin stop at this floor if present.
    const cabinReq = elevator.cabinStops.get(floorNumber);
    if (cabinReq) {
      elevator.cabinStops.delete(floorNumber);
      this.recordServicedRequest({
        elevatorId: elevator.id,
        floor: floorNumber,
        requestedAtMs: cabinReq.requestedAtMs,
        arrivedAtMs: arrivalTimeMs,
        kind: 'cabin',
      });
    }

    // 2. Determine which hall call (if any) is serviced at this floor.
    const prevDirection = elevator.direction;
    const hasStopsAhead =
      prevDirection !== 'idle' && elevator.hasStopsAheadInDirection(prevDirection, floorNumber);

    let servicedHallDir: HallDirection | null = null;

    if (prevDirection !== 'idle' && hasStopsAhead) {
      // Continuing in prevDirection: only service hall calls matching prevDirection.
      const matchingCall = this.scheduler.getCall(floorNumber, prevDirection);
      if (
        matchingCall &&
        (matchingCall.assignedElevatorId === elevator.id || matchingCall.assignedElevatorId === null)
      ) {
        servicedHallDir = prevDirection;
      }
    } else if (prevDirection !== 'idle') {
      // No stops ahead in prevDirection (turnaround or final stop).
      const sameDirCall = this.scheduler.getCall(floorNumber, prevDirection);
      const oppDir = oppositeDirection(prevDirection);
      const oppDirCall = this.scheduler.getCall(floorNumber, oppDir);

      if (sameDirCall && sameDirCall.assignedElevatorId === elevator.id) {
        servicedHallDir = prevDirection;
      } else if (oppDirCall && oppDirCall.assignedElevatorId === elevator.id) {
        servicedHallDir = oppDir;
      } else if (sameDirCall && sameDirCall.assignedElevatorId === null) {
        servicedHallDir = prevDirection;
      } else if (oppDirCall && oppDirCall.assignedElevatorId === null) {
        servicedHallDir = oppDir;
      }
    } else {
      // Idle elevator servicing a hall call at its current floor.
      const upCall = this.scheduler.getCall(floorNumber, 'up');
      const downCall = this.scheduler.getCall(floorNumber, 'down');

      if (upCall && upCall.assignedElevatorId === elevator.id) {
        servicedHallDir = 'up';
      } else if (downCall && downCall.assignedElevatorId === elevator.id) {
        servicedHallDir = 'down';
      } else if (upCall && upCall.assignedElevatorId === null) {
        servicedHallDir = 'up';
      } else if (downCall && downCall.assignedElevatorId === null) {
        servicedHallDir = 'down';
      }
    }

    if (servicedHallDir !== null) {
      const resolved = this.scheduler.resolveHallCall(floorNumber, servicedHallDir, this.elevators);
      this.floors[floorNumber].clear(servicedHallDir);
      if (resolved) {
        this.recordServicedRequest({
          elevatorId: elevator.id,
          floor: floorNumber,
          requestedAtMs: resolved.requestedAtMs,
          arrivedAtMs: arrivalTimeMs,
          kind: 'hall',
          hallDirection: servicedHallDir,
        });
      }
      // Adopt the hall call's direction (handles fetch-and-reverse cleanly, e.g. 0 -> 6▼ sets direction = 'down').
      elevator.direction = servicedHallDir;
    } else if (!hasStopsAhead) {
      // No hall call serviced and no stops ahead: flip to opposite direction if stops exist there, else idle.
      if (prevDirection !== 'idle') {
        const oppDir = oppositeDirection(prevDirection);
        if (elevator.hasStopsAheadInDirection(oppDir, floorNumber)) {
          elevator.direction = oppDir;
        } else {
          elevator.direction = 'idle';
        }
      }
    }

    // Enforce building boundary direction constraints.
    if (floorNumber === 0 && elevator.direction === 'down') {
      elevator.direction = elevator.hasStopsAheadInDirection('up', 0) ? 'up' : 'idle';
    } else if (floorNumber === this.config.numFloors - 1 && elevator.direction === 'up') {
      elevator.direction = elevator.hasStopsAheadInDirection('down', floorNumber) ? 'down' : 'idle';
    }

    // Start full door cycle: opening -> open -> closing
    elevator.startDoorCycle();

    // If elevator reversed direction (e.g., after fetching a turnaround hall call),
    // immediately allow deferred calls along its new direction to attach.
    if (elevator.direction !== prevDirection && elevator.direction !== 'idle') {
      this.dispatchDeferredCalls(arrivalTimeMs);
    }
  }

  private recordServicedRequest(event: ServicedRequestEvent): void {
    const waitMs = Math.max(0, event.arrivedAtMs - event.requestedAtMs);
    this.completedTrips += 1;
    this.totalWaitTimeMs += waitMs;
    this.onRequestServiced?.(event);
  }

  getSnapshot(): BuildingSnapshot {
    const averageWaitTimeSec =
      this.completedTrips > 0 ? this.totalWaitTimeMs / this.completedTrips / 1000 : 0;

    return {
      config: { ...this.config },
      paused: this.paused,
      speed: this.speed,
      floors: this.floors.map((f) => f.getSnapshot()),
      elevators: this.elevators.map((e) => e.getSnapshot()),
      metrics: {
        completedTrips: this.completedTrips,
        totalWaitTimeMs: this.totalWaitTimeMs,
        averageWaitTimeSec,
        simTimeMs: this.simTimeMs,
        pendingHallCallCount: this.scheduler.getActiveCallCount(),
      },
    };
  }
}

export { hallCallKey };
