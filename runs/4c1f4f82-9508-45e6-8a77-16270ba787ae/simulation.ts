// Change these two constants to resize the simulated building.
export const FLOOR_COUNT = 10;
export const ELEVATOR_COUNT = 4;

const FLOORS_PER_SECOND = 1.5;
const DOOR_SECONDS = 0.45;
const DWELL_SECONDS = 1.6;

type Direction = -1 | 1;
export type CarState = 'idle' | 'moving' | 'opening' | 'open' | 'closing';

export interface HallCall {
  floor: number;
  direction: Direction;
  requestedAt: number;
  carId: number;
}

export interface Elevator {
  id: number;
  position: number;
  direction: Direction | 0;
  target: number | null;
  state: CarState;
  doorProgress: number;
  dwell: number;
  destinations: Set<number>;
  calls: Set<HallCall>;
}

function pendingFloors(car: Elevator): number[] {
  return [...new Set([...car.destinations, ...Array.from(car.calls, call => call.floor)])];
}

function callKey(floor: number, direction: Direction): string {
  return `${floor}:${direction}`;
}

function hasWorkAhead(car: Elevator): boolean {
  return car.direction !== 0 && pendingFloors(car).some(floor =>
    (floor - car.position) * car.direction > 0,
  );
}

// LOOK serves requested stops in the current direction, then reverses at the
// last requested floor. Opposite-direction hall calls are picked up on the
// return sweep (or at the turnaround floor itself).
function selectTarget(car: Elevator): number | null {
  const floors = pendingFloors(car);
  if (floors.length === 0) return null;

  if (car.direction === 0) {
    const nearest = floors.reduce((best, floor) =>
      Math.abs(floor - car.position) < Math.abs(best - car.position) ? floor : best,
    );
    car.direction = Math.sign(nearest - car.position) as Direction | 0;
    if (car.direction === 0) return nearest;
  }

  const inDirection = (direction: Direction): number | null => {
    const ahead = floors.filter(floor => (floor - car.position) * direction >= 0)
      .sort((a, b) => (a - b) * direction);
    if (!ahead.length) return null;
    const compatible = ahead.find(floor => car.destinations.has(floor) ||
      [...car.calls].some(call => call.floor === floor && call.direction === direction));
    return compatible ?? ahead[ahead.length - 1];
  };

  let target = inDirection(car.direction);
  if (target === null) {
    car.direction = -car.direction as Direction;
    target = inDirection(car.direction);
  }
  return target;
}

export class Simulator {
  cars: Elevator[] = [];
  hallCalls = new Map<string, HallCall>();
  elapsed = 0;
  stops = 0;
  pickups = 0;
  totalWait = 0;

  constructor() { this.reset(); }

  reset(): void {
    this.cars = Array.from({ length: ELEVATOR_COUNT }, (_, id) => ({
      id,
      position: Math.round(id * (FLOOR_COUNT - 1) / Math.max(1, ELEVATOR_COUNT - 1)),
      direction: 0,
      target: null,
      state: 'idle',
      doorProgress: 0,
      dwell: 0,
      destinations: new Set<number>(),
      calls: new Set<HallCall>(),
    }));
    this.hallCalls.clear();
    this.elapsed = 0;
    this.stops = 0;
    this.pickups = 0;
    this.totalWait = 0;
  }

  requestHall(floor: number, direction: Direction): void {
    if (floor < 0 || floor >= FLOOR_COUNT || floor + direction < 0 || floor + direction >= FLOOR_COUNT) return;
    const key = callKey(floor, direction);
    if (this.hallCalls.has(key)) return;

    const car = this.cars.reduce((best, candidate) =>
      this.estimatePickup(candidate, floor, direction) < this.estimatePickup(best, floor, direction) ? candidate : best,
    );
    const call: HallCall = { floor, direction, requestedAt: this.elapsed, carId: car.id };
    this.hallCalls.set(key, call);
    car.calls.add(call);
  }

  requestDestination(carId: number, floor: number): void {
    const car = this.cars[carId];
    if (!car || floor < 0 || floor >= FLOOR_COUNT) return;
    car.destinations.add(floor);
  }

  private estimatePickup(car: Elevator, floor: number, direction: Direction): number {
    const floors = pendingFloors(car);
    const distance = Math.abs(floor - car.position);
    if (distance === 0 && car.state !== 'moving' && (car.direction === 0 || car.direction === direction || !hasWorkAhead(car))) return 0;
    let travel = distance;
    if (car.direction !== 0 && floors.length) {
      const ahead = (floor - car.position) * car.direction >= 0;
      if (!ahead || car.direction !== direction) {
        const turnaround = car.direction === 1 ? Math.max(car.position, ...floors) : Math.min(car.position, ...floors);
        travel = Math.abs(turnaround - car.position) + Math.abs(turnaround - floor);
      }
    }
    const intermediateStops = floors.filter(stop => stop !== floor &&
      Math.abs(stop - car.position) <= travel).length;
    const doorDelay = car.state === 'idle' || car.state === 'moving' ? 0 : DWELL_SECONDS;
    return travel / FLOORS_PER_SECOND + intermediateStops * (DOOR_SECONDS * 2 + DWELL_SECONDS) + doorDelay;
  }

  private serveFloor(car: Elevator): boolean {
    const floor = car.position;
    const turning = !hasWorkAhead(car);
    let served = car.destinations.delete(floor);
    for (const call of car.calls) {
      if (call.floor !== floor) continue;
      if (car.direction !== 0 && call.direction !== car.direction && !turning) continue;
      car.calls.delete(call);
      this.hallCalls.delete(callKey(call.floor, call.direction));
      this.pickups++;
      this.totalWait += this.elapsed - call.requestedAt;
      served = true;
    }
    return served;
  }

  private arrive(car: Elevator): void {
    this.serveFloor(car);
    car.target = null;
    car.state = 'opening';
    car.dwell = DWELL_SECONDS;
    this.stops++;
  }

  tick(seconds: number): void {
    this.elapsed += seconds;
    for (const car of this.cars) {
      // New requests for the current landing can extend the dwell or reopen
      // closing doors without counting as a separate arrival.
      if (car.state === 'opening' || car.state === 'open' || car.state === 'closing') {
        if (this.serveFloor(car)) {
          car.dwell = DWELL_SECONDS;
          if (car.state === 'closing') car.state = 'opening';
        }
      }

      switch (car.state) {
        case 'idle':
        case 'moving': {
          car.target = selectTarget(car);
          if (car.target === null) {
            car.state = 'idle';
            car.direction = 0;
            break;
          }
          const distance = car.target - car.position;
          const travel = FLOORS_PER_SECOND * seconds;
          if (Math.abs(distance) <= travel) {
            car.position = car.target;
            this.arrive(car);
          } else {
            car.state = 'moving';
            car.position += Math.sign(distance) * travel;
          }
          break;
        }
        case 'opening':
          car.doorProgress = Math.min(1, car.doorProgress + seconds / DOOR_SECONDS);
          if (car.doorProgress === 1) car.state = 'open';
          break;
        case 'open':
          car.dwell -= seconds;
          if (car.dwell <= 0) car.state = 'closing';
          break;
        case 'closing':
          car.doorProgress = Math.max(0, car.doorProgress - seconds / DOOR_SECONDS);
          if (car.doorProgress === 0) {
            car.state = 'idle';
            if (pendingFloors(car).length === 0) car.direction = 0;
          }
          break;
      }
    }
  }
}
