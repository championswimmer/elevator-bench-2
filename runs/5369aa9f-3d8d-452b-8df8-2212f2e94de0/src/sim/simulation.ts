/** The building: cars, hall calls, passengers and statistics. No DOM access. */
import type { SimConfig } from "../config";
import { dispatch, eta, stopsFor } from "./dispatcher";
import { type CarHost, Elevator } from "./elevator";
import { serviceDirection } from "./planner";
import { TrafficGenerator } from "./traffic";
import type { Direction, HallCall, Heading, Passenger, Stops } from "./types";

const REBALANCE_SECONDS = 0.5;
const LOG_LIMIT = 40;
const HISTORY_LIMIT = 40;

export interface LogEntry {
  id: number;
  time: number;
  message: string;
}

export interface Stats {
  callsAnswered: number;
  totalResponse: number;
  longestResponse: number;
  recentResponses: number[];
  boarded: number;
  totalWait: number;
  delivered: number;
  totalJourney: number;
}

const emptyStats = (): Stats => ({
  callsAnswered: 0,
  totalResponse: 0,
  longestResponse: 0,
  recentResponses: [],
  boarded: 0,
  totalWait: 0,
  delivered: 0,
  totalJourney: 0,
});

export const floorName = (floor: number) => (floor === 0 ? "G" : String(floor));
export const arrow = (heading: Heading) => (heading === 1 ? "▲" : heading === -1 ? "▼" : "");

const callKey = (floor: number, direction: Direction) => `${floor}:${direction}`;
const directionOf = (p: Passenger): Direction => (p.destination > p.origin ? 1 : -1);

export class Simulation implements CarHost {
  time = 0;
  cars: Elevator[] = [];
  /** Passengers waiting on each floor, indexed by floor number. */
  waiting: Passenger[][] = [];
  readonly hallCalls = new Map<string, HallCall>();
  readonly traffic = new TrafficGenerator();
  log: LogEntry[] = [];
  stats: Stats = emptyStats();
  private nextId = 1;
  private rebalanceIn = 0;

  constructor(readonly config: SimConfig) {
    if (config.floorCount < 2 || config.elevatorCount < 1) {
      throw new Error("The building needs at least 2 floors and 1 elevator.");
    }
    this.reset();
  }

  /** Empty the building and park every car at ground. Traffic settings persist. */
  reset(): void {
    const { floorCount, elevatorCount } = this.config;
    this.time = 0;
    this.cars = Array.from({ length: elevatorCount }, (_, id) => new Elevator(id, this.config));
    this.waiting = Array.from({ length: floorCount }, () => []);
    this.hallCalls.clear();
    this.log = [];
    this.stats = emptyStats();
    this.rebalanceIn = 0;
    this.record(`Ready: ${elevatorCount} cars, ${floorCount} floors`);
  }

  step(dt: number): void {
    this.time += dt;
    this.traffic.step(dt, this.config.floorCount, (trip) => this.addPassenger(trip.origin, trip.destination));
    this.recallForWaiting();

    this.rebalanceIn -= dt;
    if (this.rebalanceIn <= 0) {
      this.rebalanceIn = REBALANCE_SECONDS;
      this.rebalance();
    }
    for (const car of this.cars) car.update(dt, this);
  }

  // ---- Requests -----------------------------------------------------------

  pressHall(floor: number, direction: Direction): void {
    const top = this.config.floorCount - 1;
    if (floor < 0 || floor > top || (floor === 0 && direction === -1) || (floor === top && direction === 1)) return;
    const key = callKey(floor, direction);
    if (this.hallCalls.has(key)) return;

    // A car already standing here and going the right way just (re)opens.
    const here = this.cars.find(
      (c) =>
        c.inService &&
        !c.isFull &&
        c.door !== "closed" &&
        c.isStoppedAt(floor) &&
        (c.direction === direction || c.direction === 0),
    );
    if (here) {
      here.direction = direction;
      here.openDoors();
      return;
    }

    const call: HallCall = { floor, direction, createdAt: this.time, carId: null };
    this.hallCalls.set(key, call);
    dispatch(call, this.cars, this.hallCalls, this.config);
    const who = call.carId === null ? "no car in service" : `car ${call.carId}`;
    this.record(`Hall ${floorName(floor)} ${arrow(direction)} → ${who}`);
  }

  pressCar(carId: number, floor: number): void {
    const car = this.cars[carId];
    if (!car || floor < 0 || floor >= this.config.floorCount) return;
    if (car.isStoppedAt(floor)) {
      car.openDoors();
    } else if (!car.carCalls.has(floor)) {
      car.carCalls.add(floor);
      this.record(`Car ${carId}: floor ${floorName(floor)} selected`);
    }
  }

  openDoor(carId: number): void {
    this.cars[carId]?.openDoors();
  }

  closeDoor(carId: number): void {
    this.cars[carId]?.closeDoors();
  }

  /** An out-of-service car drops off its riders but takes no hall calls. */
  setInService(carId: number, inService: boolean): void {
    const car = this.cars[carId];
    if (!car || car.inService === inService) return;
    car.inService = inService;
    this.record(`Car ${carId} ${inService ? "back in service" : "out of service"}`);
    this.rebalance();
  }

  addPassenger(origin: number, destination: number): void {
    if (origin === destination) return;
    this.waiting[origin].push({ id: this.nextId++, origin, destination, spawnedAt: this.time });
  }

  get waitingCount(): number {
    return this.waiting.reduce((sum, list) => sum + list.length, 0);
  }

  /** Estimated seconds until the assigned car answers, or null if unassigned. */
  callEta(call: HallCall): number | null {
    if (call.carId === null) return null;
    return eta(this.cars[call.carId], call, this.hallCalls.values(), this.config);
  }

  // ---- CarHost ------------------------------------------------------------

  stopsFor(car: Elevator): Stops {
    return stopsFor(car, this.hallCalls.values());
  }

  arrive(car: Elevator, arriving: Heading): void {
    const floor = car.floor;
    const stops = this.stopsFor(car);
    car.carCalls.delete(floor);
    stops.car.delete(floor);
    car.direction = serviceDirection(floor, arriving, stops);

    const leaving = car.riders.filter((p) => p.destination === floor).length;
    const hasRoom = car.riders.length - leaving < this.config.capacity;
    if (car.inService && hasRoom && car.direction !== 0) {
      // Clears the call even if another car held it: this one got here first.
      this.answer(floor, car.direction);
    }
    this.record(`Car ${car.id} arrived at ${floorName(floor)} ${arrow(car.direction)}`.trimEnd());
    car.openDoors();
  }

  transfer(car: Elevator): boolean {
    const floor = car.floor;
    const exiting = car.riders.findIndex((p) => p.destination === floor);
    if (exiting >= 0) {
      const [rider] = car.riders.splice(exiting, 1);
      this.stats.delivered++;
      this.stats.totalJourney += this.time - rider.spawnedAt;
      return true;
    }

    if (!car.inService || car.isFull) return false;
    const queue = this.waiting[floor];
    const next = queue.findIndex((p) => car.direction === 0 || directionOf(p) === car.direction);
    if (next < 0) return false;

    const [passenger] = queue.splice(next, 1);
    car.direction = directionOf(passenger);
    car.riders.push(passenger);
    car.carCalls.add(passenger.destination);
    this.stats.boarded++;
    this.stats.totalWait += this.time - passenger.spawnedAt;
    this.answer(floor, car.direction);
    return true;
  }

  // ---- Internals ----------------------------------------------------------

  /** Clear a hall call, if one is pending, and record how long it took. */
  private answer(floor: number, direction: Direction): void {
    const key = callKey(floor, direction);
    const call = this.hallCalls.get(key);
    if (!call) return;
    this.hallCalls.delete(key);
    const response = this.time - call.createdAt;
    const stats = this.stats;
    stats.callsAnswered++;
    stats.totalResponse += response;
    stats.longestResponse = Math.max(stats.longestResponse, response);
    stats.recentResponses.push(response);
    if (stats.recentResponses.length > HISTORY_LIMIT) stats.recentResponses.shift();
  }

  /** Passengers left behind (full car, doors shut) press the button again. */
  private recallForWaiting(): void {
    this.waiting.forEach((queue, floor) => {
      for (const passenger of queue) {
        const direction = directionOf(passenger);
        if (this.hallCalls.has(callKey(floor, direction))) continue;
        const boarding = this.cars.some(
          (c) =>
            c.inService &&
            !c.isFull &&
            (c.door === "open" || c.door === "opening") &&
            c.isStoppedAt(floor) &&
            c.direction === direction,
        );
        if (!boarding) this.pressHall(floor, direction);
      }
    });
  }

  private rebalance(): void {
    for (const call of this.hallCalls.values()) {
      const before = call.carId;
      if (dispatch(call, this.cars, this.hallCalls, this.config) && before !== null && call.carId !== null) {
        this.record(`Hall ${floorName(call.floor)} ${arrow(call.direction)} moved: car ${before} → ${call.carId}`);
      }
    }
  }

  private record(message: string): void {
    this.log.unshift({ id: this.nextId++, time: this.time, message });
    if (this.log.length > LOG_LIMIT) this.log.pop();
  }
}
