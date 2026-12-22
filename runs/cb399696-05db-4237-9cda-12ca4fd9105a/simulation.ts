import { ELEVATOR_COUNT, FLOOR_COUNT, MAX_EVENT_LOG, PHYSICS } from './config';
import { computeNextTarget, getStoppingDistance, selectBestElevator } from './scheduler';
import type {
  CallDirection,
  ElevatorState,
  EventLogEntry,
  EventLogType,
  HallCall,
  SimulationMetrics,
} from './types';

export class ElevatorSimulation {
  public elevators: ElevatorState[] = [];
  public hallCalls: Map<string, HallCall> = new Map();
  public eventLog: EventLogEntry[] = [];

  public simTime = 0;
  public paused = false;
  public speedMultiplier = 1;

  private nextEventId = 1;
  private totalWaitTime = 0;
  private maxWaitTime = 0;
  private servedHallCalls = 0;

  constructor() {
    this.reset();
  }

  public reset(): void {
    this.elevators = [];
    for (let i = 0; i < ELEVATOR_COUNT; i++) {
      this.elevators.push({
        id: i,
        currentFloor: 0,
        velocity: 0,
        targetFloor: null,
        direction: 'IDLE',
        doorState: 'CLOSED',
        doorProgress: 0,
        dwellRemaining: 0,
        carRequests: new Set<number>(),
        assignedHallCalls: new Set<string>(),
        tripsCompleted: 0,
        floorsTraveled: 0,
        arrivalFlashTimer: 0,
      });
    }
    this.hallCalls.clear();
    this.eventLog = [];
    this.simTime = 0;
    this.totalWaitTime = 0;
    this.maxWaitTime = 0;
    this.servedHallCalls = 0;
    this.addLog(
      'system',
      `Initialized ${FLOOR_COUNT} floors (0–${FLOOR_COUNT - 1}) & ${ELEVATOR_COUNT} elevators.`
    );
  }

  public addLog(type: EventLogType, message: string): void {
    this.eventLog.unshift({
      id: this.nextEventId++,
      simTime: this.simTime,
      type,
      message,
    });
    if (this.eventLog.length > MAX_EVENT_LOG) {
      this.eventLog.length = MAX_EVENT_LOG;
    }
  }

  /**
   * Call an elevator from a floor landing (Hall Call).
   */
  public requestHallCall(floor: number, direction: CallDirection): void {
    if (floor < 0 || floor >= FLOOR_COUNT) return;
    if (floor === 0 && direction === 'DOWN') return;
    if (floor === FLOOR_COUNT - 1 && direction === 'UP') return;

    const key = `${floor}:${direction}`;
    if (this.hallCalls.has(key)) return;

    // Check if an elevator is already stopped at this floor and available
    const immediate = this.elevators.find(
      (e) =>
        Math.abs(e.currentFloor - floor) < 0.04 &&
        Math.abs(e.velocity) < 0.05 &&
        (e.direction === 'IDLE' || e.direction === direction)
    );

    if (immediate) {
      immediate.currentFloor = floor;
      immediate.velocity = 0;
      immediate.arrivalFlashTimer = PHYSICS.ARRIVAL_FLASH_DURATION;
      if (immediate.doorState === 'CLOSED' || immediate.doorState === 'CLOSING') {
        immediate.doorState = 'OPENING';
      } else if (immediate.doorState === 'OPEN') {
        immediate.dwellRemaining = PHYSICS.DOOR_DWELL_DURATION;
      }
      this.servedHallCalls++;
      this.addLog(
        'arrival',
        `F${floor} ${direction === 'UP' ? '▲' : '▼'} served immediately by ELV ${immediate.id}`
      );
      return;
    }

    const call: HallCall = {
      key,
      floor,
      direction,
      createdAt: this.simTime,
      assignedElevatorId: null,
    };
    this.hallCalls.set(key, call);

    const chosen = selectBestElevator(this.elevators, floor, direction, this.hallCalls);
    call.assignedElevatorId = chosen.id;
    chosen.assignedHallCalls.add(key);

    this.addLog(
      'dispatch',
      `F${floor} ${direction === 'UP' ? '▲' : '▼'} called → ELV ${chosen.id} dispatched`
    );

    if (chosen.doorState === 'CLOSED') {
      this.updateElevatorTarget(chosen);
    }
  }

  /**
   * Press a destination floor button inside a specific elevator car.
   */
  public requestCarFloor(elevatorId: number, floor: number): void {
    const elevator = this.elevators[elevatorId];
    if (!elevator || floor < 0 || floor >= FLOOR_COUNT) return;

    // Already stopped at this exact floor
    if (Math.abs(elevator.currentFloor - floor) < 0.04 && Math.abs(elevator.velocity) < 0.05) {
      elevator.currentFloor = floor;
      if (elevator.doorState === 'CLOSED' || elevator.doorState === 'CLOSING') {
        elevator.doorState = 'OPENING';
      } else if (elevator.doorState === 'OPEN') {
        elevator.dwellRemaining = PHYSICS.DOOR_DWELL_DURATION;
      }
      return;
    }

    if (elevator.carRequests.has(floor)) return;
    elevator.carRequests.add(floor);
    this.addLog('cabin', `ELV ${elevatorId} cabin button F${floor} pressed`);

    if (elevator.doorState === 'CLOSED') {
      this.updateElevatorTarget(elevator);
    }
  }

  /**
   * Press the Door Open (<|>) button inside an elevator.
   */
  public holdDoorOpen(elevatorId: number): void {
    const elevator = this.elevators[elevatorId];
    if (!elevator) return;
    // Only works when stationary at a floor
    if (Math.abs(elevator.velocity) > 0.05) return;

    if (elevator.doorState === 'CLOSED' || elevator.doorState === 'CLOSING') {
      elevator.doorState = 'OPENING';
    } else if (elevator.doorState === 'OPEN') {
      elevator.dwellRemaining = PHYSICS.DOOR_DWELL_DURATION;
    }
  }

  /**
   * Press the Door Close (>|<) button inside an elevator.
   */
  public closeDoorNow(elevatorId: number): void {
    const elevator = this.elevators[elevatorId];
    if (!elevator) return;
    if (elevator.doorState === 'OPEN') {
      elevator.dwellRemaining = 0;
      elevator.doorState = 'CLOSING';
    }
  }

  /**
   * Trigger a single random hall call for quick testing/demo.
   */
  public triggerRandomCall(): void {
    const floor = Math.floor(Math.random() * FLOOR_COUNT);
    let dir: CallDirection;
    if (floor === 0) {
      dir = 'UP';
    } else if (floor === FLOOR_COUNT - 1) {
      dir = 'DOWN';
    } else {
      dir = Math.random() < 0.5 ? 'UP' : 'DOWN';
    }
    this.requestHallCall(floor, dir);
  }

  /**
   * Trigger a realistic burst of hall calls and cabin destinations.
   */
  public triggerRushHour(): void {
    const burstCount = Math.min(6, Math.max(4, Math.floor(FLOOR_COUNT * 0.6)));
    for (let i = 0; i < burstCount; i++) {
      this.triggerRandomCall();
    }
    // Also send 2 elevators on cabin trips
    for (let i = 0; i < Math.min(2, ELEVATOR_COUNT); i++) {
      const elvId = Math.floor(Math.random() * ELEVATOR_COUNT);
      const dest = Math.floor(Math.random() * FLOOR_COUNT);
      this.requestCarFloor(elvId, dest);
    }
    this.addLog('system', 'Rush hour traffic burst injected');
  }

  /**
   * Advance the simulation by dtSeconds (real elapsed frame time).
   */
  public step(dtSeconds: number): void {
    if (this.paused) return;

    const clampedDt = Math.min(dtSeconds, 0.1) * this.speedMultiplier;
    if (clampedDt <= 0) return;

    this.simTime += clampedDt;

    for (const elevator of this.elevators) {
      this.stepElevator(elevator, clampedDt);
    }
  }

  private stepElevator(elevator: ElevatorState, dt: number): void {
    if (elevator.arrivalFlashTimer > 0) {
      elevator.arrivalFlashTimer = Math.max(0, elevator.arrivalFlashTimer - dt);
    }

    // 1. Handle door cycle when stopped
    if (elevator.doorState !== 'CLOSED') {
      elevator.velocity = 0;

      if (elevator.doorState === 'OPENING') {
        elevator.doorProgress += dt / PHYSICS.DOOR_OPEN_DURATION;
        if (elevator.doorProgress >= 1) {
          elevator.doorProgress = 1;
          elevator.doorState = 'OPEN';
          elevator.dwellRemaining = PHYSICS.DOOR_DWELL_DURATION;
        }
      } else if (elevator.doorState === 'OPEN') {
        elevator.dwellRemaining -= dt;
        if (elevator.dwellRemaining <= 0) {
          elevator.dwellRemaining = 0;
          elevator.doorState = 'CLOSING';
        }
      } else if (elevator.doorState === 'CLOSING') {
        elevator.doorProgress -= dt / PHYSICS.DOOR_CLOSE_DURATION;
        if (elevator.doorProgress <= 0) {
          elevator.doorProgress = 0;
          elevator.doorState = 'CLOSED';
          this.updateElevatorTarget(elevator);
        }
      }
      return;
    }

    // 2. Doors are closed: ensure we have a valid target
    this.updateElevatorTarget(elevator);

    if (elevator.targetFloor === null) {
      elevator.velocity = 0;
      elevator.direction = 'IDLE';
      return;
    }

    const target = elevator.targetFloor;
    const delta = target - elevator.currentFloor;
    const absDelta = Math.abs(delta);

    // Already at target floor
    if (absDelta < 0.015 && Math.abs(elevator.velocity) < 0.3) {
      this.arriveAtFloor(elevator, target);
      return;
    }

    // 3. Smooth acceleration / cruise / deceleration kinematics
    const desiredSign = Math.sign(delta);
    const stoppingDist = getStoppingDistance(elevator.velocity);

    let accel = 0;
    if (Math.sign(elevator.velocity) !== desiredSign && Math.abs(elevator.velocity) > 0.01) {
      // Decelerate to reverse direction
      accel = desiredSign * PHYSICS.ACCELERATION;
    } else if (absDelta <= stoppingDist + 0.02) {
      // Decelerate smoothly into target floor
      accel = -desiredSign * PHYSICS.ACCELERATION;
    } else {
      // Accelerate toward max speed
      accel = desiredSign * PHYSICS.ACCELERATION;
    }

    let nextVelocity = elevator.velocity + accel * dt;
    if (Math.abs(nextVelocity) > PHYSICS.MAX_SPEED) {
      nextVelocity = Math.sign(nextVelocity) * PHYSICS.MAX_SPEED;
    }

    // Prevent tiny oscillation or stalling right before arrival
    if (absDelta < 0.08 && Math.abs(nextVelocity) < 0.25) {
      nextVelocity = desiredSign * 0.25;
    }

    const prevFloor = elevator.currentFloor;
    const avgVelocity = (elevator.velocity + nextVelocity) * 0.5;
    let nextFloor = prevFloor + avgVelocity * dt;

    // Clamp to building bounds
    nextFloor = Math.max(0, Math.min(FLOOR_COUNT - 1, nextFloor));

    // Check if we reached or crossed the target floor this frame
    const crossedTarget =
      (prevFloor <= target && nextFloor >= target) ||
      (prevFloor >= target && nextFloor <= target);

    if (crossedTarget) {
      elevator.floorsTraveled += Math.abs(target - prevFloor);
      this.arriveAtFloor(elevator, target);
    } else {
      elevator.floorsTraveled += Math.abs(nextFloor - prevFloor);
      elevator.currentFloor = nextFloor;
      elevator.velocity = nextVelocity;
      elevator.direction = nextFloor > prevFloor ? 'UP' : 'DOWN';
    }
  }

  private arriveAtFloor(elevator: ElevatorState, floor: number): void {
    elevator.currentFloor = floor;
    elevator.velocity = 0;
    elevator.targetFloor = null;
    elevator.doorState = 'OPENING';
    elevator.doorProgress = 0;
    elevator.arrivalFlashTimer = PHYSICS.ARRIVAL_FLASH_DURATION;
    elevator.tripsCompleted++;

    const clearedReasons: string[] = [];

    // Clear car request for this floor
    if (elevator.carRequests.delete(floor)) {
      clearedReasons.push('cabin');
    }

    // Clear assigned hall calls at this floor
    // Prefer clearing the hall call matching our direction; if none further in that direction, clear the opposite too
    const upKey = `${floor}:UP`;
    const downKey = `${floor}:DOWN`;
    const hasUp = elevator.assignedHallCalls.has(upKey);
    const hasDown = elevator.assignedHallCalls.has(downKey);

    if (hasUp && (elevator.direction === 'UP' || !hasDown || !this.hasStopsBeyond(elevator, floor, 'DOWN'))) {
      this.completeHallCall(elevator, upKey);
      clearedReasons.push('▲');
    }
    if (hasDown && (elevator.direction === 'DOWN' || !hasUp || !this.hasStopsBeyond(elevator, floor, 'UP'))) {
      this.completeHallCall(elevator, downKey);
      clearedReasons.push('▼');
    }

    // Also clear any hall call at this floor if it was somehow assigned to another elevator but we just stopped here in the right direction?
    // Keeping ownership strict per assignedElevatorId avoids double-clearing or confusion.

    // Re-evaluate logical direction while doors are open (so UI arrow shows next direction accurately)
    const nextPlan = computeNextTarget(elevator, this.hallCalls);
    elevator.direction = nextPlan.direction;

    const tag = clearedReasons.length > 0 ? ` (${clearedReasons.join(', ')})` : '';
    this.addLog('arrival', `ELV ${elevator.id} arrived at F${floor}${tag}`);
  }

  private hasStopsBeyond(elevator: ElevatorState, floor: number, dir: CallDirection): boolean {
    for (const f of elevator.carRequests) {
      if (dir === 'UP' && f > floor) return true;
      if (dir === 'DOWN' && f < floor) return true;
    }
    for (const key of elevator.assignedHallCalls) {
      const call = this.hallCalls.get(key);
      if (!call) continue;
      if (dir === 'UP' && call.floor > floor) return true;
      if (dir === 'DOWN' && call.floor < floor) return true;
    }
    return false;
  }

  private completeHallCall(elevator: ElevatorState, key: string): void {
    elevator.assignedHallCalls.delete(key);
    const call = this.hallCalls.get(key);
    if (call) {
      const wait = Math.max(0, this.simTime - call.createdAt);
      this.totalWaitTime += wait;
      if (wait > this.maxWaitTime) {
        this.maxWaitTime = wait;
      }
      this.servedHallCalls++;
      this.hallCalls.delete(key);
    }
  }

  private updateElevatorTarget(elevator: ElevatorState): void {
    const plan = computeNextTarget(elevator, this.hallCalls);
    elevator.targetFloor = plan.targetFloor;
    elevator.direction = plan.direction;
  }

  public getMetrics(): SimulationMetrics {
    let tripsCompleted = 0;
    let activeCarRequests = 0;
    let totalFloorsTraveled = 0;

    for (const e of this.elevators) {
      tripsCompleted += e.tripsCompleted;
      activeCarRequests += e.carRequests.size;
      totalFloorsTraveled += e.floorsTraveled;
    }

    return {
      simTime: this.simTime,
      tripsCompleted,
      activeHallCalls: this.hallCalls.size,
      activeCarRequests,
      avgWaitTime: this.servedHallCalls > 0 ? this.totalWaitTime / this.servedHallCalls : 0,
      maxWaitTime: this.maxWaitTime,
      servedHallCalls: this.servedHallCalls,
      totalFloorsTraveled,
    };
  }
}
