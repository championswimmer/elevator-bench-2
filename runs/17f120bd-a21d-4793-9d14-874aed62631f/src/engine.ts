import { SIM_CONFIG } from './config';
import {
  computeNextTargetFloor,
  dispatchHallCalls,
  getAssignedHallCalls,
  hallCallKey,
} from './scheduler';
import type {
  CallDirection,
  Direction,
  DispatchEvent,
  DispatchEventType,
  ElevatorState,
  HallCall,
  TelemetrySnapshot,
  TrafficMode,
  VirtualPassenger,
} from './types';

function createInitialElevator(id: number): ElevatorState {
  return {
    id,
    position: 0,
    velocity: 0,
    currentFloor: 0,
    phase: 'IDLE',
    direction: 'IDLE',
    doorProgress: 0,
    dwellTimer: 0,
    carCalls: new Set<number>(),
    targetFloor: null,
    tripsCompleted: 0,
    floorsTraveled: 0,
    lastArrivalSimTime: -10,
    arrivalDirection: 'IDLE',
  };
}

export class ElevatorSimulation {
  readonly floorCount: number;
  readonly elevatorCount: number;

  elevators: ElevatorState[] = [];
  hallCalls: Map<string, HallCall> = new Map();
  passengers: VirtualPassenger[] = [];
  logs: DispatchEvent[] = [];

  paused = false;
  speed = 1;
  trafficMode: TrafficMode = 'OFF';
  simTime = 0;

  onArrival?: (elevatorId: number, floor: number, direction: Direction) => void;

  private nextLogId = 1;
  private nextPassengerId = 1;
  private trafficSpawnTimer = 0;
  private totalWaitTime = 0;
  private servedHallCalls = 0;
  private maxWaitTime = 0;

  constructor(
    floorCount: number = SIM_CONFIG.FLOOR_COUNT,
    elevatorCount: number = SIM_CONFIG.ELEVATOR_COUNT,
  ) {
    this.floorCount = Math.max(2, floorCount);
    this.elevatorCount = Math.max(1, elevatorCount);
    this.initElevators();
    this.logEvent('SYSTEM', `Initialized ${this.floorCount} floors, ${this.elevatorCount} cars (LOOK)`);
  }

  private initElevators(): void {
    this.elevators = [];
    for (let i = 0; i < this.elevatorCount; i++) {
      this.elevators.push(createInitialElevator(i));
    }
  }

  reset(): void {
    this.hallCalls.clear();
    this.passengers = [];
    this.logs = [];
    this.simTime = 0;
    this.totalWaitTime = 0;
    this.servedHallCalls = 0;
    this.maxWaitTime = 0;
    this.trafficSpawnTimer = this.trafficMode === 'RUSH' ? 0.6 : 1.5;
    this.paused = false;
    this.initElevators();
    this.logEvent('SYSTEM', 'Simulation reset to ground floor');
  }

  setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    this.logEvent('SYSTEM', paused ? 'Simulation paused' : 'Simulation resumed');
  }

  setSpeed(speed: number): void {
    const clamped = Math.max(0.25, Math.min(8, speed));
    if (this.speed === clamped) return;
    this.speed = clamped;
    this.logEvent('SYSTEM', `Speed set to ${clamped}×`);
  }

  setTrafficMode(mode: TrafficMode): void {
    if (this.trafficMode === mode) return;
    this.trafficMode = mode;
    if (mode === 'LIGHT') {
      this.trafficSpawnTimer = 0.8;
      this.logEvent('SYSTEM', 'Traffic generator: Light');
    } else if (mode === 'RUSH') {
      this.trafficSpawnTimer = 0.35;
      this.logEvent('SYSTEM', 'Traffic generator: Rush Hour');
    } else {
      this.logEvent('SYSTEM', 'Traffic generator: Manual');
    }
  }

  /**
   * Registers a hall call from a landing floor in the specified direction.
   */
  requestHallCall(floor: number, direction: CallDirection): boolean {
    if (floor < 0 || floor >= this.floorCount) return false;
    if (floor === 0 && direction === 'DOWN') return false;
    if (floor === this.floorCount - 1 && direction === 'UP') return false;

    const dirGlyph = direction === 'UP' ? '▲' : '▼';

    // Check if an elevator is already stopped at this floor and can serve immediately.
    for (const elevator of this.elevators) {
      if (elevator.phase === 'MOVING' || elevator.currentFloor !== floor) continue;

      const hasOpposingCalls =
        elevator.direction !== 'IDLE' && elevator.direction !== direction;
      const hasOtherStops =
        elevator.carCalls.size > 0 ||
        getAssignedHallCalls(elevator.id, this.hallCalls).length > 0;

      if (!hasOpposingCalls || !hasOtherStops) {
        if (elevator.phase === 'OPEN' || elevator.phase === 'OPENING') {
          elevator.dwellTimer = SIM_CONFIG.DOOR_DWELL_DURATION;
          if (elevator.direction === 'IDLE' || !hasOtherStops) {
            elevator.direction = direction;
          }
          this.logEvent(
            'DOOR',
            `Car ${elevator.id} held open at F${floor} (${dirGlyph})`,
            elevator.id,
            floor,
          );
          return true;
        }
        if (elevator.phase === 'CLOSING' || elevator.phase === 'IDLE') {
          elevator.phase = 'OPENING';
          elevator.direction = direction;
          elevator.lastArrivalSimTime = this.simTime;
          elevator.arrivalDirection = direction;
          this.logEvent(
            'DOOR',
            `Car ${elevator.id} reopened at F${floor} (${dirGlyph})`,
            elevator.id,
            floor,
          );
          this.boardWaitingPassengersAtFloor(elevator, floor);
          return true;
        }
      }
    }

    const key = hallCallKey(floor, direction);
    if (this.hallCalls.has(key)) {
      return false;
    }

    const call: HallCall = {
      key,
      floor,
      direction,
      createdAt: this.simTime,
      assignedElevatorId: null,
    };
    this.hallCalls.set(key, call);
    this.logEvent('HALL', `Hall call F${floor} ${dirGlyph}`, undefined, floor);
    this.dispatchAll();
    this.refreshTargets(true);
    return true;
  }

  /**
   * Registers an interior cabin destination request.
   */
  requestCarCall(elevatorId: number, floor: number): boolean {
    const elevator = this.elevators[elevatorId];
    if (!elevator || floor < 0 || floor >= this.floorCount) return false;

    if (elevator.phase !== 'MOVING' && elevator.currentFloor === floor) {
      if (elevator.phase === 'IDLE' || elevator.phase === 'CLOSING') {
        elevator.phase = 'OPENING';
        elevator.lastArrivalSimTime = this.simTime;
        this.logEvent('DOOR', `Car ${elevatorId} reopened at F${floor}`, elevatorId, floor);
      } else if (elevator.phase === 'OPEN') {
        elevator.dwellTimer = SIM_CONFIG.DOOR_DWELL_DURATION;
        this.logEvent('DOOR', `Car ${elevatorId} dwell extended at F${floor}`, elevatorId, floor);
      }
      return true;
    }

    if (elevator.carCalls.has(floor)) return false;

    elevator.carCalls.add(floor);
    this.logEvent('CAR', `Car ${elevatorId} → F${floor}`, elevatorId, floor);

    const next = computeNextTargetFloor(elevator, this.hallCalls);
    elevator.targetFloor = next.targetFloor;
    if (elevator.phase === 'IDLE' && next.targetFloor !== null && next.targetFloor !== elevator.currentFloor) {
      elevator.direction = next.direction;
      elevator.phase = 'MOVING';
    }

    // Re-evaluate hall call assignments since this car's committed route just changed.
    this.dispatchAll();
    this.refreshTargets(false);
    return true;
  }

  openDoors(elevatorId: number): void {
    const elevator = this.elevators[elevatorId];
    if (!elevator || elevator.phase === 'MOVING') return;

    if (elevator.phase === 'CLOSING' || elevator.phase === 'IDLE') {
      elevator.phase = 'OPENING';
      this.logEvent('DOOR', `Car ${elevatorId} doors opening (F${elevator.currentFloor})`, elevatorId, elevator.currentFloor);
    } else if (elevator.phase === 'OPEN') {
      elevator.dwellTimer = SIM_CONFIG.DOOR_DWELL_DURATION;
      this.logEvent('DOOR', `Car ${elevatorId} dwell reset (F${elevator.currentFloor})`, elevatorId, elevator.currentFloor);
    }
  }

  closeDoors(elevatorId: number): void {
    const elevator = this.elevators[elevatorId];
    if (!elevator || elevator.phase !== 'OPEN') return;

    elevator.dwellTimer = 0;
    elevator.phase = 'CLOSING';
    this.logEvent('DOOR', `Car ${elevatorId} doors closing (F${elevator.currentFloor})`, elevatorId, elevator.currentFloor);
  }

  /**
   * Advances simulation state by `realDeltaSec` seconds, scaled by `this.speed`.
   */
  step(realDeltaSec: number): void {
    if (this.paused || realDeltaSec <= 0) return;

    const clampedReal = Math.min(realDeltaSec, 0.05);
    let remaining = clampedReal * this.speed;

    while (remaining > 1e-6) {
      const dt = Math.min(remaining, SIM_CONFIG.MAX_SUBSTEP_SEC);
      remaining -= dt;

      this.simTime += dt;

      if (this.trafficMode !== 'OFF') {
        this.trafficSpawnTimer -= dt;
        if (this.trafficSpawnTimer <= 0) {
          this.spawnTrafficPassenger();
          this.trafficSpawnTimer = this.nextTrafficInterval();
        }
      }

      for (const elevator of this.elevators) {
        this.stepElevator(elevator, dt);
      }
    }
  }

  getTelemetry(): TelemetrySnapshot {
    let tripsCompleted = 0;
    let totalFloorsTraveled = 0;
    let activeCarCalls = 0;

    for (const elevator of this.elevators) {
      tripsCompleted += elevator.tripsCompleted;
      totalFloorsTraveled += elevator.floorsTraveled;
      activeCarCalls += elevator.carCalls.size;
    }

    return {
      simTime: this.simTime,
      tripsCompleted,
      activeHallCalls: this.hallCalls.size,
      activeCarCalls,
      avgWaitTime: this.servedHallCalls > 0 ? this.totalWaitTime / this.servedHallCalls : 0,
      maxWaitTime: this.maxWaitTime,
      totalFloorsTraveled,
      servedHallCalls: this.servedHallCalls,
    };
  }

  getPassengerCounts(): { waitingByFloor: number[]; ridingByCar: number[] } {
    const waitingByFloor = new Array<number>(this.floorCount).fill(0);
    const ridingByCar = new Array<number>(this.elevatorCount).fill(0);

    for (const p of this.passengers) {
      if (p.boardedElevatorId === null) {
        if (p.originFloor >= 0 && p.originFloor < this.floorCount) {
          waitingByFloor[p.originFloor]++;
        }
      } else if (p.boardedElevatorId >= 0 && p.boardedElevatorId < this.elevatorCount) {
        ridingByCar[p.boardedElevatorId]++;
      }
    }

    return { waitingByFloor, ridingByCar };
  }

  private dispatchAll(): void {
    const decisions = dispatchHallCalls(this.elevators, this.hallCalls);
    for (const d of decisions) {
      const dirGlyph = d.call.direction === 'UP' ? '▲' : '▼';
      const verb = d.reassigned ? 'reassigned' : 'assigned';
      this.logEvent(
        'DISPATCH',
        `F${d.call.floor} ${dirGlyph} ${verb} → Car ${d.elevatorId}`,
        d.elevatorId,
        d.call.floor,
      );
    }
  }

  private refreshTargets(startIdleCars: boolean): void {
    for (const elevator of this.elevators) {
      const next = computeNextTargetFloor(elevator, this.hallCalls);
      elevator.targetFloor = next.targetFloor;

      if (startIdleCars && elevator.phase === 'IDLE' && next.targetFloor !== null) {
        if (next.targetFloor === elevator.currentFloor) {
          this.handleArrival(elevator);
        } else {
          elevator.direction = next.direction;
          elevator.phase = 'MOVING';
        }
      }
    }
  }

  private stepElevator(elevator: ElevatorState, dt: number): void {
    switch (elevator.phase) {
      case 'IDLE': {
        const next = computeNextTargetFloor(elevator, this.hallCalls);
        elevator.targetFloor = next.targetFloor;
        if (next.targetFloor === null) {
          elevator.direction = 'IDLE';
          elevator.velocity = 0;
          break;
        }
        if (next.targetFloor === elevator.currentFloor) {
          elevator.position = elevator.currentFloor;
          elevator.velocity = 0;
          elevator.direction = next.direction;
          this.handleArrival(elevator);
          break;
        }
        elevator.direction = next.direction;
        elevator.phase = 'MOVING';
        break;
      }

      case 'MOVING': {
        const next = computeNextTargetFloor(elevator, this.hallCalls);
        elevator.targetFloor = next.targetFloor;

        if (next.targetFloor === null) {
          // Smoothly decelerate to the nearest reachable floor in current direction if
          // our only assigned hall call was opportunistically served by another car.
          const settleFloor =
            elevator.velocity > 0.05
              ? Math.min(this.floorCount - 1, Math.ceil(elevator.position))
              : elevator.velocity < -0.05
                ? Math.max(0, Math.floor(elevator.position))
                : Math.round(elevator.position);

          const settleDist = settleFloor - elevator.position;
          if (Math.abs(settleDist) <= 0.02 || Math.abs(elevator.velocity) <= 0.05) {
            elevator.position = Math.max(0, Math.min(this.floorCount - 1, Math.round(elevator.position)));
            elevator.currentFloor = Math.round(elevator.position);
            elevator.velocity = 0;
            elevator.direction = 'IDLE';
            elevator.phase = 'IDLE';
            break;
          }

          const sign = Math.sign(settleDist);
          const vBrake = Math.sqrt(2 * SIM_CONFIG.ACCEL_FLOORS_PER_SEC2 * Math.abs(settleDist));
          const vDesired = sign * Math.min(SIM_CONFIG.MAX_SPEED_FLOORS_PER_SEC, vBrake);
          const dv = vDesired - elevator.velocity;
          const maxDv = SIM_CONFIG.ACCEL_FLOORS_PER_SEC2 * 1.25 * dt;
          elevator.velocity += Math.sign(dv) * Math.min(Math.abs(dv), maxDv);
          const prevPos = elevator.position;
          elevator.position = Math.max(
            0,
            Math.min(this.floorCount - 1, elevator.position + elevator.velocity * dt),
          );
          elevator.floorsTraveled += Math.abs(elevator.position - prevPos);
          elevator.currentFloor = Math.round(elevator.position);
          break;
        }

        elevator.direction = next.direction;
        const target = next.targetFloor;
        const dist = target - elevator.position;
        const absDist = Math.abs(dist);
        const sign = Math.sign(dist);

        const vBrake = Math.sqrt(2 * SIM_CONFIG.ACCEL_FLOORS_PER_SEC2 * absDist);
        const vDesired = sign * Math.min(SIM_CONFIG.MAX_SPEED_FLOORS_PER_SEC, vBrake);

        const isSlowing = Math.abs(vDesired) < Math.abs(elevator.velocity) || Math.sign(vDesired) !== Math.sign(elevator.velocity);
        const maxAccel = isSlowing
          ? SIM_CONFIG.ACCEL_FLOORS_PER_SEC2 * 1.25
          : SIM_CONFIG.ACCEL_FLOORS_PER_SEC2;
        const dv = vDesired - elevator.velocity;
        const maxDv = maxAccel * dt;
        if (Math.abs(dv) <= maxDv) {
          elevator.velocity = vDesired;
        } else {
          elevator.velocity += Math.sign(dv) * maxDv;
        }

        const prevPos = elevator.position;
        const nextPos = prevPos + elevator.velocity * dt;
        const crossedTarget = (prevPos - target) * (nextPos - target) <= 0;

        if (Math.abs(target - nextPos) <= 0.015 || crossedTarget) {
          elevator.floorsTraveled += Math.abs(target - prevPos);
          elevator.position = target;
          elevator.velocity = 0;
          elevator.currentFloor = target;
          this.handleArrival(elevator);
        } else {
          elevator.position = Math.max(0, Math.min(this.floorCount - 1, nextPos));
          elevator.floorsTraveled += Math.abs(elevator.position - prevPos);
          elevator.currentFloor = Math.round(elevator.position);
        }
        break;
      }

      case 'OPENING': {
        elevator.doorProgress = Math.min(
          1,
          elevator.doorProgress + dt / SIM_CONFIG.DOOR_OPEN_DURATION,
        );
        if (elevator.doorProgress >= 1) {
          elevator.doorProgress = 1;
          elevator.phase = 'OPEN';
          elevator.dwellTimer = SIM_CONFIG.DOOR_DWELL_DURATION;
        }
        break;
      }

      case 'OPEN': {
        elevator.dwellTimer -= dt;
        if (elevator.dwellTimer <= 0) {
          elevator.dwellTimer = 0;
          elevator.phase = 'CLOSING';
        }
        break;
      }

      case 'CLOSING': {
        elevator.doorProgress = Math.max(
          0,
          elevator.doorProgress - dt / SIM_CONFIG.DOOR_CLOSE_DURATION,
        );
        if (elevator.doorProgress <= 0) {
          elevator.doorProgress = 0;
          const next = computeNextTargetFloor(elevator, this.hallCalls);
          elevator.targetFloor = next.targetFloor;

          if (next.targetFloor === elevator.currentFloor) {
            this.handleArrival(elevator);
          } else if (next.targetFloor !== null) {
            elevator.direction = next.direction;
            elevator.phase = 'MOVING';
          } else {
            elevator.direction = 'IDLE';
            elevator.phase = 'IDLE';
            this.dispatchAll();
          }
        }
        break;
      }
    }
  }

  private handleArrival(elevator: ElevatorState): void {
    const floor = elevator.currentFloor;
    elevator.carCalls.delete(floor);

    const assignedAfterCarClear = getAssignedHallCalls(elevator.id, this.hallCalls);
    const hasBeyondUp =
      Array.from(elevator.carCalls).some((f) => f > floor) ||
      assignedAfterCarClear.some((c) => c.floor > floor);
    const hasBeyondDown =
      Array.from(elevator.carCalls).some((f) => f < floor) ||
      assignedAfterCarClear.some((c) => c.floor < floor);

    const hasStopsBeyond =
      elevator.direction === 'UP'
        ? hasBeyondUp
        : elevator.direction === 'DOWN'
          ? hasBeyondDown
          : false;

    const upCall = this.hallCalls.get(hallCallKey(floor, 'UP'));
    const downCall = this.hallCalls.get(hallCallKey(floor, 'DOWN'));

    // Determine direction at turnaround or idle arrival.
    if (!hasStopsBeyond) {
      if (elevator.direction === 'UP') {
        if (!upCall && downCall && downCall.assignedElevatorId === elevator.id) {
          elevator.direction = 'DOWN';
        } else if (!upCall && downCall && !hasBeyondDown) {
          elevator.direction = 'DOWN';
        } else if (!upCall && hasBeyondDown) {
          elevator.direction = 'DOWN';
        } else if (!upCall && !downCall && !hasBeyondDown) {
          elevator.direction = 'IDLE';
        }
      } else if (elevator.direction === 'DOWN') {
        if (!downCall && upCall && upCall.assignedElevatorId === elevator.id) {
          elevator.direction = 'UP';
        } else if (!downCall && upCall && !hasBeyondUp) {
          elevator.direction = 'UP';
        } else if (!downCall && hasBeyondUp) {
          elevator.direction = 'UP';
        } else if (!downCall && !upCall && !hasBeyondUp) {
          elevator.direction = 'IDLE';
        }
      } else {
        // IDLE arrival: adopt the direction of an assigned call at this floor if present.
        if (upCall && upCall.assignedElevatorId === elevator.id) {
          elevator.direction = 'UP';
        } else if (downCall && downCall.assignedElevatorId === elevator.id) {
          elevator.direction = 'DOWN';
        } else if (upCall) {
          elevator.direction = 'UP';
        } else if (downCall) {
          elevator.direction = 'DOWN';
        }
      }
    }

    // Clear hall call(s) served on this arrival.
    const callsToClear: HallCall[] = [];
    if (elevator.direction === 'UP' && upCall) {
      callsToClear.push(upCall);
    } else if (elevator.direction === 'DOWN' && downCall) {
      callsToClear.push(downCall);
    } else if (!hasStopsBeyond) {
      if (upCall && upCall.assignedElevatorId === elevator.id) {
        callsToClear.push(upCall);
        elevator.direction = 'UP';
      } else if (downCall && downCall.assignedElevatorId === elevator.id) {
        callsToClear.push(downCall);
        elevator.direction = 'DOWN';
      }
    }

    for (const call of callsToClear) {
      this.hallCalls.delete(call.key);
      const wait = Math.max(0, this.simTime - call.createdAt);
      this.totalWaitTime += wait;
      this.servedHallCalls += 1;
      if (wait > this.maxWaitTime) {
        this.maxWaitTime = wait;
      }
    }

    // Alight riding virtual passengers whose destination is this floor.
    if (this.passengers.length > 0) {
      this.passengers = this.passengers.filter(
        (p) => !(p.boardedElevatorId === elevator.id && p.destinationFloor === floor),
      );
      this.boardWaitingPassengersAtFloor(elevator, floor);
    }

    elevator.tripsCompleted += 1;
    elevator.lastArrivalSimTime = this.simTime;
    elevator.arrivalDirection = elevator.direction;
    elevator.phase = 'OPENING';

    const dirSuffix =
      elevator.direction === 'UP'
        ? ' ▲'
        : elevator.direction === 'DOWN'
          ? ' ▼'
          : '';
    this.logEvent(
      'ARRIVE',
      `Car ${elevator.id} arrived at F${floor}${dirSuffix}`,
      elevator.id,
      floor,
    );

    this.onArrival?.(elevator.id, floor, elevator.direction);

    // Re-dispatch in case another car's hall call was opportunistically served.
    this.dispatchAll();
    this.refreshTargets(false);
  }

  private boardWaitingPassengersAtFloor(elevator: ElevatorState, floor: number): void {
    const hasOtherStops =
      elevator.carCalls.size > 0 ||
      getAssignedHallCalls(elevator.id, this.hallCalls).length > 0;

    for (const p of this.passengers) {
      if (p.boardedElevatorId !== null || p.originFloor !== floor) continue;

      if (
        elevator.direction === 'IDLE' ||
        elevator.direction === p.direction ||
        (!hasOtherStops && elevator.carCalls.size === 0)
      ) {
        p.boardedElevatorId = elevator.id;
        if (elevator.direction === 'IDLE' || !hasOtherStops) {
          elevator.direction = p.direction;
        }
        elevator.carCalls.add(p.destinationFloor);
      }
    }
  }

  private spawnTrafficPassenger(): void {
    // Prevent unbounded growth under sustained high-speed rush hour.
    if (this.passengers.length >= 40) return;

    let origin = 0;
    let destination = 1;

    if (this.trafficMode === 'RUSH' && Math.random() < 0.65) {
      origin = 0;
      destination = 1 + Math.floor(Math.random() * (this.floorCount - 1));
    } else {
      origin = Math.floor(Math.random() * this.floorCount);
      destination = Math.floor(Math.random() * (this.floorCount - 1));
      if (destination >= origin) {
        destination += 1;
      }
    }

    const direction: CallDirection = destination > origin ? 'UP' : 'DOWN';

    this.passengers.push({
      id: this.nextPassengerId++,
      originFloor: origin,
      destinationFloor: destination,
      direction,
      spawnedAt: this.simTime,
      boardedElevatorId: null,
    });

    const servedImmediately = this.requestHallCall(origin, direction);
    if (servedImmediately) {
      // If a car was already open/reopening at `origin`, ensure this newly spawned passenger boards it.
      for (const elevator of this.elevators) {
        if (
          elevator.phase !== 'MOVING' &&
          elevator.currentFloor === origin &&
          (elevator.phase === 'OPENING' || elevator.phase === 'OPEN') &&
          (elevator.direction === 'IDLE' || elevator.direction === direction)
        ) {
          this.boardWaitingPassengersAtFloor(elevator, origin);
          break;
        }
      }
    }
  }

  private nextTrafficInterval(): number {
    if (this.trafficMode === 'RUSH') {
      return 1.2 + Math.random() * 1.4;
    }
    return 3.4 + Math.random() * 2.8;
  }

  private logEvent(
    type: DispatchEventType,
    message: string,
    elevatorId?: number,
    floor?: number,
  ): void {
    this.logs.unshift({
      id: this.nextLogId++,
      simTime: this.simTime,
      type,
      message,
      elevatorId,
      floor,
    });
    if (this.logs.length > SIM_CONFIG.MAX_LOG_ENTRIES) {
      this.logs.length = SIM_CONFIG.MAX_LOG_ENTRIES;
    }
  }
}
