import {
  CAR_SPEED_FLOORS_PER_SECOND,
  DOOR_CLOSE_DURATION,
  DOOR_DWELL_DURATION,
  DOOR_OPEN_DURATION,
  ELEVATOR_COUNT,
  FLOOR_COUNT,
} from "./config";
import type { Direction, Elevator, HallCall, SimulationEvent, SimulationSnapshot } from "./types";

type Listener = () => void;

const clampFloor = (floor: number) => Math.max(0, Math.min(FLOOR_COUNT - 1, Math.round(floor)));

export class ElevatorEngine {
  private elevators: Elevator[] = [];
  private hallCalls: HallCall[] = [];
  private events: SimulationEvent[] = [];
  private listeners = new Set<Listener>();
  private lastTime = performance.now();
  private nextCallId = 1;
  private nextEventId = 1;
  private completedTrips = 0;
  private totalWait = 0;
  private elapsed = 0;
  paused = false;
  speed = 1;

  constructor() {
    this.reset();
  }

  reset() {
    const starts = Array.from({ length: ELEVATOR_COUNT }, (_, index) =>
      Math.round((index * (FLOOR_COUNT - 1)) / Math.max(1, ELEVATOR_COUNT - 1)),
    );
    this.elevators = starts.map((floor, id) => ({
      id,
      position: floor,
      target: null,
      direction: null,
      phase: "idle",
      stops: new Set(),
      destinations: new Set(),
      hallCalls: new Set(),
      phaseElapsed: 0,
      trips: 0,
    }));
    this.hallCalls = [];
    this.events = [];
    this.nextCallId = 1;
    this.nextEventId = 1;
    this.completedTrips = 0;
    this.totalWait = 0;
    this.elapsed = 0;
    this.paused = false;
    this.speed = 1;
    this.lastTime = performance.now();
    this.addEvent(null, "Simulation reset — all systems ready");
    this.emit();
  }

  subscribe(listener: Listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit() {
    this.listeners.forEach((listener) => listener());
  }

  private addEvent(car: number | null, message: string) {
    this.events.unshift({ id: this.nextEventId++, time: this.elapsed, car, message });
    this.events = this.events.slice(0, 12);
  }

  requestHall(floor: number, direction: Direction) {
    floor = clampFloor(floor);
    if (direction === "up" && floor === FLOOR_COUNT - 1) return;
    if (direction === "down" && floor === 0) return;
    if (this.hallCalls.some((call) => call.floor === floor && call.direction === direction)) return;

    this.hallCalls.push({
      id: this.nextCallId++,
      floor,
      direction,
      createdAt: this.elapsed,
      assignedCar: null,
    });
    this.addEvent(null, `Hall call placed at floor ${floor} ${direction === "up" ? "↑" : "↓"}`);
    this.dispatch();
    this.emit();
  }

  requestDestination(carId: number, floor: number) {
    floor = clampFloor(floor);
    const car = this.elevators[carId];
    if (!car || car.destinations.has(floor)) return;
    if (car.phase !== "moving" && Math.round(car.position) === floor) {
      this.beginOpening(car);
    } else {
      car.destinations.add(floor);
      car.stops.add(floor);
    }
    this.addEvent(carId, `Floor ${floor} selected inside car ${carId}`);
    this.chooseTarget(car);
    this.emit();
  }

  togglePause() {
    this.paused = !this.paused;
    this.lastTime = performance.now();
    this.addEvent(null, this.paused ? "Simulation paused" : "Simulation resumed");
    this.emit();
  }

  setSpeed(speed: number) {
    this.speed = Math.max(0.5, Math.min(3, speed));
    this.emit();
  }

  tick(now = performance.now()) {
    const realDelta = Math.min((now - this.lastTime) / 1000, 0.08);
    this.lastTime = now;
    if (this.paused) return;

    const delta = realDelta * this.speed;
    this.elapsed += delta;
    this.elevators.forEach((car) => this.updateCar(car, delta));
    this.dispatch();
    this.emit();
  }

  private dispatch() {
    const pending = this.hallCalls.filter((call) => call.assignedCar === null);
    for (const call of pending) {
      const car = this.selectCar(call);
      if (!car) continue;
      call.assignedCar = car.id;
      car.hallCalls.add(call.id);
      car.stops.add(call.floor);
      this.chooseTarget(car);
      this.addEvent(car.id, `Car ${car.id} assigned to floor ${call.floor}`);
    }
  }

  private selectCar(call: HallCall) {
    return [...this.elevators]
      .map((car) => {
        const distance = Math.abs(car.position - call.floor);
        const atRestBonus = car.phase === "idle" ? -1.5 : 0;
        const movingToward = car.direction === "up" ? call.floor >= car.position : call.floor <= car.position;
        const directionPenalty = car.phase === "moving" && !movingToward ? FLOOR_COUNT * 0.75 : 0;
        const loadPenalty = car.stops.size * 0.5;
        return { car, score: distance + atRestBonus + directionPenalty + loadPenalty };
      })
      .sort((a, b) => a.score - b.score)[0]?.car;
  }

  private chooseTarget(car: Elevator) {
    if (car.phase !== "idle" || car.stops.size === 0) return;
    const stops = [...car.stops];
    if (car.direction) {
      const ahead = car.direction === "up"
        ? stops.filter((floor) => floor >= car.position)
        : stops.filter((floor) => floor <= car.position);
      car.target = this.extreme(
        ahead.length ? ahead : stops,
        car.direction,
      );
    } else {
      car.target = stops.reduce((nearest, floor) =>
        Math.abs(floor - car.position) < Math.abs(nearest - car.position) ? floor : nearest,
      );
    }
    if (Math.abs(car.position - car.target) < 0.001) {
      this.beginOpening(car);
    } else {
      car.direction = car.target > car.position ? "up" : "down";
      car.phase = "moving";
    }
  }

  private extreme(stops: number[], direction: Direction) {
    return direction === "up" ? Math.min(...stops) : Math.max(...stops);
  }

  private updateCar(car: Elevator, delta: number) {
    if (car.phase === "idle") {
      this.chooseTarget(car);
      return;
    }
    if (car.phase === "moving" && car.target !== null) {
      const step = CAR_SPEED_FLOORS_PER_SECOND * delta;
      const distance = car.target - car.position;
      if (Math.abs(distance) <= step) {
        car.position = car.target;
        this.beginOpening(car);
      } else {
        car.position += Math.sign(distance) * step;
        if (car.stops.size) {
          const floor = car.direction === "up"
            ? Math.floor(car.position)
            : Math.ceil(car.position);
          if (
            car.stops.has(floor) &&
            (car.direction === "up" ? floor >= car.position - step : floor <= car.position + step)
          ) {
            car.target = floor;
          }
        }
      }
      return;
    }

    car.phaseElapsed += delta * 1000;
    if (car.phase === "opening" && car.phaseElapsed >= DOOR_OPEN_DURATION) {
      car.phase = "dwelling";
      car.phaseElapsed = 0;
    } else if (car.phase === "dwelling" && car.phaseElapsed >= DOOR_DWELL_DURATION) {
      car.phase = "closing";
      car.phaseElapsed = 0;
    } else if (car.phase === "closing" && car.phaseElapsed >= DOOR_CLOSE_DURATION) {
      car.phase = "idle";
      car.phaseElapsed = 0;
      this.chooseTarget(car);
    }
  }

  private beginOpening(car: Elevator) {
    const floor = Math.round(car.position);
    car.position = floor;
    car.target = null;
    car.phase = "opening";
    car.phaseElapsed = 0;
    car.stops.delete(floor);
    car.destinations.delete(floor);

    const calls = this.hallCalls.filter(
      (call) => call.assignedCar === car.id && call.floor === floor,
    );
    for (const call of calls) {
      this.totalWait += this.elapsed - call.createdAt;
      this.completedTrips++;
      car.trips++;
      car.hallCalls.delete(call.id);
    }
    if (calls.length) this.hallCalls = this.hallCalls.filter((call) => !calls.includes(call));
    this.addEvent(car.id, `Doors opening at floor ${floor}`);

    if (car.stops.size === 0) car.direction = null;
  }

  getSnapshot(): SimulationSnapshot {
    return {
      elevators: this.elevators.map((car) => ({
        ...car,
        stops: new Set(car.stops),
        destinations: new Set(car.destinations),
        hallCalls: new Set(car.hallCalls),
      })),
      hallCalls: this.hallCalls.map((call) => ({ ...call })),
      completedTrips: this.completedTrips,
      averageWait: this.completedTrips ? this.totalWait / this.completedTrips : 0,
      events: this.events.map((event) => ({ ...event })),
      elapsed: this.elapsed,
      paused: this.paused,
      speed: this.speed,
    };
  }
}
