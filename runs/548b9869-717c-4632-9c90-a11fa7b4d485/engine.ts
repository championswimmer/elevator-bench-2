import {
  DOOR_DWELL_TIME,
  DOOR_MOVE_TIME,
  ELEVATOR_SPEED,
  FLOOR_COUNT,
  ELEVATOR_COUNT,
  MAX_PASSENGERS_PER_CALL,
} from './config';

export type Direction = -1 | 0 | 1;
export type ElevatorState = 'idle' | 'moving' | 'opening' | 'dwell' | 'closing';

export interface Passenger {
  dest: number;
}

export interface HallCall {
  floor: number;
  direction: 1 | -1;
  assignedTo: number;
  createdAt: number;
}

export interface Elevator {
  id: number;
  pos: number; // continuous position in floor units (0 = ground)
  dir: Direction; // current travel direction, 0 when stationary
  lastDir: 1 | -1; // last non-zero direction (used for boarding decisions)
  state: ElevatorState;
  stops: Set<number>; // floors this car must stop at (car calls + assigned hall calls)
  passengers: Passenger[];
  doorProgress: number; // 0 = closed, 1 = fully open
  dwellLeft: number; // remaining dwell time while doors are open
}

export interface Metrics {
  tripsCompleted: number;
  waitSum: number;
  waitCount: number;
  distance: number; // floors travelled, summed over all cars
}

export class ElevatorSim {
  elevators: Elevator[] = [];
  hallCalls: HallCall[] = [];
  time = 0; // simulated seconds since reset
  metrics: Metrics = { tripsCompleted: 0, waitSum: 0, waitCount: 0, distance: 0 };

  constructor() {
    this.reset();
  }

  reset(): void {
    this.elevators = [];
    for (let i = 0; i < ELEVATOR_COUNT; i++) {
      this.elevators.push({
        id: i,
        pos: 0,
        dir: 0,
        lastDir: 1,
        state: 'idle',
        stops: new Set(),
        passengers: [],
        doorProgress: 0,
        dwellLeft: 0,
      });
    }
    this.hallCalls = [];
    this.time = 0;
    this.metrics = { tripsCompleted: 0, waitSum: 0, waitCount: 0, distance: 0 };
  }

  hasCall(floor: number, direction: 1 | -1): boolean {
    return this.hallCalls.some((c) => c.floor === floor && c.direction === direction);
  }

  waitingCount(floor: number): number {
    return this.hallCalls.filter((c) => c.floor === floor).length;
  }

  requestHallCall(floor: number, direction: 1 | -1): void {
    if (floor < 0 || floor >= FLOOR_COUNT) return;
    if (floor === 0 && direction === -1) return;
    if (floor === FLOOR_COUNT - 1 && direction === 1) return;
    if (this.hasCall(floor, direction)) return;
    const car = this.pickElevator(floor, direction);
    this.hallCalls.push({ floor, direction, assignedTo: car.id, createdAt: this.time });
    car.stops.add(floor);
    this.wake(car);
  }

  requestCarCall(elevatorId: number, floor: number): void {
    const car = this.elevators[elevatorId];
    if (!car || floor < 0 || floor >= FLOOR_COUNT) return;
    car.stops.add(floor);
    this.wake(car);
  }

  requestDoorOpen(elevatorId: number): void {
    const car = this.elevators[elevatorId];
    if (!car) return;
    if (car.state === 'dwell') {
      car.dwellLeft = DOOR_DWELL_TIME; // extend dwell
    } else if (car.state === 'closing') {
      car.state = 'dwell';
      car.dwellLeft = DOOR_DWELL_TIME; // re-open
    } else if (car.state === 'idle' && car.doorProgress === 0) {
      car.state = 'opening';
    }
  }

  requestDoorClose(elevatorId: number): void {
    const car = this.elevators[elevatorId];
    if (!car) return;
    if (car.state === 'dwell' || car.state === 'opening') {
      car.state = 'closing';
    }
  }

  tick(dt: number): void {
    if (dt <= 0) return;
    this.time += dt;
    for (const car of this.elevators) this.tickElevator(car, dt);
  }

  private wake(car: Elevator): void {
    if (car.state === 'idle') car.state = 'moving';
  }

  // Nearest-car dispatch with a direction bonus for cars already heading
  // past the call floor in the requested direction.
  private pickElevator(floor: number, direction: 1 | -1): Elevator {
    let best: Elevator | null = null;
    let bestCost = Infinity;
    for (const car of this.elevators) {
      const dist = Math.abs(car.pos - floor);
      let cost: number;
      if (car.state === 'idle') {
        cost = dist + 1;
      } else if (
        (car.state === 'opening' || car.state === 'dwell' || car.state === 'closing') &&
        dist < 0.01
      ) {
        cost = 0.5; // sitting at this floor with doors active
      } else if (car.dir !== 0 && car.dir === direction && (floor - car.pos) * direction > 0) {
        cost = dist + 1; // en route, will pass the floor anyway
      } else {
        cost = dist + FLOOR_COUNT * 2 + 1; // moving away or opposite direction
      }
      if (cost < bestCost) {
        bestCost = cost;
        best = car;
      }
    }
    return best!;
  }

  private tickElevator(car: Elevator, dt: number): void {
    switch (car.state) {
      case 'idle': {
        if (car.stops.size > 0) car.state = 'moving';
        break;
      }
      case 'moving': {
        if (car.stops.size === 0) {
          car.state = 'idle';
          car.dir = 0;
          break;
        }
        const target = this.nextTarget(car);
        if (target === null) {
          car.state = 'idle';
          car.dir = 0;
          break;
        }
        const diff = target - car.pos;
        car.dir = diff > 0 ? 1 : -1;
        const step = ELEVATOR_SPEED * dt;
        if (Math.abs(diff) <= step) {
          this.metrics.distance += Math.abs(diff);
          car.pos = target;
          this.arrive(car, target);
        } else {
          car.pos += Math.sign(diff) * step;
          this.metrics.distance += step;
        }
        break;
      }
      case 'opening': {
        car.doorProgress = Math.min(1, car.doorProgress + dt / DOOR_MOVE_TIME);
        if (car.doorProgress >= 1) {
          car.state = 'dwell';
          car.dwellLeft = DOOR_DWELL_TIME;
        }
        break;
      }
      case 'dwell': {
        car.dwellLeft -= dt;
        if (car.dwellLeft <= 0) car.state = 'closing';
        break;
      }
      case 'closing': {
        car.doorProgress = Math.max(0, car.doorProgress - dt / DOOR_MOVE_TIME);
        if (car.doorProgress <= 0) {
          if (car.stops.size > 0) {
            car.state = 'moving';
          } else {
            car.state = 'idle';
            car.dir = 0;
          }
        }
        break;
      }
    }
  }

  // SCAN-style target selection: serve stops ahead in the current direction
  // first; reverse only when nothing remains ahead.
  private nextTarget(car: Elevator): number | null {
    if (car.stops.size === 0) return null;
    let best: number | null = null;
    let bestDist = Infinity;
    if (car.dir === 0) {
      for (const s of car.stops) {
        const d = Math.abs(s - car.pos);
        if (d < bestDist) {
          bestDist = d;
          best = s;
        }
      }
      return best;
    }
    for (const s of car.stops) {
      const ahead = (s - car.pos) * car.dir;
      if (ahead >= 0 && ahead < bestDist) {
        bestDist = ahead;
        best = s;
      }
    }
    if (best !== null) return best;
    for (const s of car.stops) {
      const d = Math.abs(s - car.pos);
      if (d < bestDist) {
        bestDist = d;
        best = s;
      }
    }
    return best;
  }

  private arrive(car: Elevator, floor: number): void {
    if (car.dir !== 0) car.lastDir = car.dir as 1 | -1;
    car.stops.delete(floor);

    // Disembark passengers whose destination is this floor.
    car.passengers = car.passengers.filter((p) => {
      if (p.dest === floor) {
        this.metrics.tripsCompleted++;
        return false;
      }
      return true;
    });

    // Board any assigned hall calls waiting at this floor and turn their
    // passengers into car calls with random destinations.
    const remaining: HallCall[] = [];
    for (const call of this.hallCalls) {
      if (call.floor === floor && call.assignedTo === car.id) {
        this.metrics.waitSum += this.time - call.createdAt;
        this.metrics.waitCount++;
        const group = 1 + Math.floor(Math.random() * MAX_PASSENGERS_PER_CALL);
        for (let i = 0; i < group; i++) {
          let dest = floor;
          while (dest === floor) dest = Math.floor(Math.random() * FLOOR_COUNT);
          car.passengers.push({ dest });
          car.stops.add(dest);
        }
      } else {
        remaining.push(call);
      }
    }
    this.hallCalls = remaining;

    car.state = 'opening';
  }
}
