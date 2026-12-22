import * as cfg from "./config";
import { type Calls, type Dir, estimateArrival, hallSet, nextStop } from "./route";

export type Phase = "idle" | "moving" | "opening" | "open" | "closing";
export type Traffic = "off" | "light" | "busy" | "morning" | "evening";

export interface Passenger {
  id: number;
  from: number;
  to: number;
  dir: Dir;
  state: "waiting" | "riding" | "leaving";
  car: number;
  createdAt: number;
  boardedAt: number;
  leftAt: number;
}

export interface HallCall {
  floor: number;
  dir: Dir;
  car: number;
  since: number;
}

export interface Car {
  id: number;
  pos: number;
  speed: number;
  /** Direction of travel, or the direction being served while stopped. */
  dir: Dir;
  phase: Phase;
  /** 0 is shut, 1 is fully open. */
  door: number;
  target: number;
  parking: boolean;
  home: number;
  carCalls: Set<number>;
  riders: Passenger[];
  dwell: number;
  transfer: number;
  idleFor: number;
}

export interface Sample {
  time: number;
  pos: number[];
  open: boolean[];
}

const EPS = 1e-6;
const TOP = cfg.FLOOR_COUNT - 1;
const LEAVE_TIME = 2.2;

const callKey = (floor: number, dir: Dir) => `${floor}:${dir}`;
const randomFloor = () => Math.floor(Math.random() * cfg.FLOOR_COUNT);

export class Simulation {
  time = 0;
  traffic: Traffic = "light";
  cars: Car[] = [];
  passengers: Passenger[] = [];
  hallCalls = new Map<string, HallCall>();
  history: Sample[] = [];
  delivered = 0;
  floorsTravelled = 0;
  waits: number[] = [];
  rides: number[] = [];
  responses: number[] = [];

  private nextId = 1;
  private nextArrival = 1;
  private redispatchIn = 0;
  private sampleIn = 0;

  constructor() {
    this.reset();
  }

  reset(): void {
    this.time = 0;
    this.passengers = [];
    this.hallCalls.clear();
    this.history = [];
    this.delivered = 0;
    this.floorsTravelled = 0;
    this.waits = [];
    this.rides = [];
    this.responses = [];
    this.nextArrival = 1;
    this.redispatchIn = 0;
    this.sampleIn = 0;
    this.cars = Array.from({ length: cfg.ELEVATOR_COUNT }, (_, id) => {
      const home = Math.round((id * TOP) / Math.max(1, cfg.ELEVATOR_COUNT));
      return {
        id, home, pos: home, target: home, speed: 0, dir: 0, phase: "idle", door: 0,
        parking: false, carCalls: new Set<number>(), riders: [], dwell: 0, transfer: 0, idleFor: 0,
      };
    });
  }

  // ---- Inputs ----------------------------------------------------------------

  pressHall(floor: number, dir: Dir): void {
    if (dir === 0 || floor + dir < 0 || floor + dir > TOP) return;
    if (this.hallCalls.has(callKey(floor, dir))) return;
    const present = this.cars.find(
      (c) => c.phase !== "moving" && c.phase !== "idle" && this.floorOf(c) === floor &&
        (c.dir === dir || c.dir === 0) && c.riders.length < cfg.CAR_CAPACITY,
    );
    if (present) {
      present.dir = dir;
      this.holdDoors(present);
      this.responses.push(0);
      return;
    }
    const call: HallCall = { floor, dir, car: -1, since: this.time };
    this.hallCalls.set(callKey(floor, dir), call);
    this.assign(call);
  }

  pressCar(car: Car, floor: number): void {
    if (car.phase !== "moving" && this.floorOf(car) === floor) {
      this.holdDoors(car);
      return;
    }
    car.carCalls.add(floor);
  }

  openDoors(car: Car): void {
    if (car.phase !== "moving") this.holdDoors(car);
  }

  closeDoors(car: Car): void {
    if (car.phase === "open") car.dwell = 0;
  }

  addPassenger(from: number, to = randomFloor()): void {
    while (to === from) to = randomFloor();
    const dir: Dir = to > from ? 1 : -1;
    this.passengers.push({
      id: this.nextId++, from, to, dir, state: "waiting", car: -1,
      createdAt: this.time, boardedAt: 0, leftAt: 0,
    });
    this.pressHall(from, dir);
  }

  // ---- Queries ---------------------------------------------------------------

  floorOf(car: Car): number {
    return Math.min(TOP, Math.max(0, Math.round(car.pos)));
  }

  waitingAt(floor: number): Passenger[] {
    return this.passengers.filter((p) => p.state === "waiting" && p.from === floor);
  }

  /** Calls this car should act on. A full car only listens to its riders. */
  callsFor(car: Car): Calls {
    const calls: Calls = { car: car.carCalls, up: new Set(), down: new Set() };
    if (car.riders.length >= cfg.CAR_CAPACITY) return calls;
    for (const h of this.hallCalls.values()) {
      if (h.car === car.id) hallSet(calls, h.dir).add(h.floor);
    }
    return calls;
  }

  // ---- Clock -----------------------------------------------------------------

  step(dt: number): void {
    this.time += dt;
    this.generateTraffic(dt);

    this.redispatchIn -= dt;
    if (this.redispatchIn <= 0) {
      this.redispatchIn = cfg.REDISPATCH_INTERVAL;
      for (const call of this.hallCalls.values()) this.assign(call);
    }

    for (const car of this.cars) this.stepCar(car, dt);

    this.passengers = this.passengers.filter(
      (p) => p.state !== "leaving" || this.time - p.leftAt < LEAVE_TIME,
    );

    this.sampleIn -= dt;
    if (this.sampleIn <= 0) {
      this.sampleIn += cfg.HISTORY_STEP;
      this.history.push({
        time: this.time,
        pos: this.cars.map((c) => c.pos),
        open: this.cars.map((c) => c.door > 0),
      });
      while (this.history[0]!.time < this.time - cfg.HISTORY_SECONDS) this.history.shift();
    }
  }

  private generateTraffic(dt: number): void {
    if (this.traffic === "off") return;
    this.nextArrival -= dt;
    if (this.nextArrival > 0) return;
    const meanGap = this.traffic === "light" ? 5 : this.traffic === "busy" ? 2 : 2.8;
    this.nextArrival = -Math.log(1 - Math.random()) * meanGap;
    const peak = Math.random() < 0.85;
    const upper = 1 + Math.floor(Math.random() * TOP);
    if (this.traffic === "morning" && peak) this.addPassenger(0, upper);
    else if (this.traffic === "evening" && peak) this.addPassenger(upper, 0);
    else this.addPassenger(randomFloor());
  }

  // ---- Dispatch --------------------------------------------------------------

  /** Give the call to the car that would get there first, unless the gain is trivial. */
  private assign(call: HallCall): void {
    let best = -1;
    let bestCost = Infinity;
    let currentCost = Infinity;
    for (const car of this.cars) {
      const cost = this.costOf(car, call);
      if (cost < bestCost) {
        best = car.id;
        bestCost = cost;
      }
      if (car.id === call.car) currentCost = cost;
    }
    // The older the call, the more a switch must gain, so nobody is passed around forever.
    const needed = cfg.REDISPATCH_GAIN + (this.time - call.since) * 0.2;
    if (call.car < 0 || currentCost - bestCost > needed) call.car = best;
  }

  private costOf(car: Car, call: HallCall): number {
    const own = this.callsFor(car);
    const calls: Calls = { car: new Set(own.car), up: new Set(own.up), down: new Set(own.down) };
    hallSet(calls, call.dir).delete(call.floor);
    let cost = car.riders.length * 0.6;
    if (car.riders.length >= cfg.CAR_CAPACITY) cost += 25;
    if (car.phase === "opening") cost += cfg.DOOR_TRAVEL_TIME * 2 + cfg.DOOR_DWELL;
    if (car.phase === "open") cost += cfg.DOOR_TRAVEL_TIME + Math.max(0, car.dwell);
    if (car.phase === "closing") cost += cfg.DOOR_TRAVEL_TIME * car.door;
    const dir = car.parking ? 0 : car.dir;
    return cost + estimateArrival(calls, car.pos, dir, this.brakeDistance(car), call.floor, call.dir);
  }

  // ---- Car state machine -----------------------------------------------------

  /** Shortest stopping distance. The committed target is always reachable, even mid-brake. */
  private brakeDistance(car: Car): number {
    const brake = (car.speed * car.speed) / (2 * cfg.ACCELERATION);
    return car.phase === "moving" ? Math.min(brake, Math.abs(car.target - car.pos)) : brake;
  }

  private stepCar(car: Car, dt: number): void {
    switch (car.phase) {
      case "idle":
        car.idleFor += dt;
        this.decide(car);
        break;
      case "moving":
        this.move(car, dt);
        break;
      case "opening":
        car.door = Math.min(1, car.door + dt / cfg.DOOR_TRAVEL_TIME);
        if (car.door === 1) car.phase = "open";
        break;
      case "open":
        this.exchange(car, dt);
        break;
      case "closing":
        car.door = Math.max(0, car.door - dt / cfg.DOOR_TRAVEL_TIME);
        if (car.door === 0) {
          car.phase = "idle";
          car.idleFor = 0;
          // Anyone left on the landing presses the button again.
          for (const p of this.waitingAt(this.floorOf(car))) this.pressHall(p.from, p.dir);
          this.decide(car);
        }
        break;
    }
  }

  /** True if opening here would answer something, given the direction being served. */
  private shouldServe(car: Car, calls: Calls, floor: number): boolean {
    if (calls.car.has(floor)) return true;
    if (car.dir === 0) return calls.up.has(floor) || calls.down.has(floor);
    if (hallSet(calls, car.dir).has(floor)) return true;
    return hallSet(calls, -car.dir as Dir).has(floor) &&
      nextStop(calls, car.pos, car.dir, EPS) === null;
  }

  /** Stationary with doors shut: open, set off, park or rest. */
  private decide(car: Car): void {
    const calls = this.callsFor(car);
    const here = this.floorOf(car);
    if (this.shouldServe(car, calls, here)) {
      this.arrive(car, calls);
      return;
    }
    const up = nextStop(calls, car.pos, 1, EPS);
    const down = nextStop(calls, car.pos, -1, EPS);
    let dir: Dir = 0;
    if (car.dir > 0 && up !== null) dir = 1;
    else if (car.dir < 0 && down !== null) dir = -1;
    else if (up !== null && down !== null) dir = up - car.pos <= car.pos - down ? 1 : -1;
    else if (up !== null) dir = 1;
    else if (down !== null) dir = -1;

    car.dir = dir;
    if (dir !== 0) {
      this.depart(car, dir > 0 ? up! : down!, false);
    } else if (car.idleFor > cfg.PARK_AFTER && here !== car.home) {
      car.dir = car.home > here ? 1 : -1;
      this.depart(car, car.home, true);
    } else {
      car.phase = "idle";
    }
  }

  private depart(car: Car, target: number, parking: boolean): void {
    car.target = target;
    car.parking = parking;
    car.phase = "moving";
    car.idleFor = 0;
  }

  private move(car: Car, dt: number): void {
    this.retarget(car);
    const remaining = Math.abs(car.target - car.pos);
    car.speed = Math.min(
      cfg.MAX_SPEED,
      car.speed + cfg.ACCELERATION * dt,
      Math.sqrt(2 * cfg.ACCELERATION * remaining),
    );
    const travel = Math.min(remaining, car.speed * dt);
    car.pos += travel * car.dir;
    this.floorsTravelled += travel;
    if (remaining - travel > 0.002) return;

    car.pos = car.target;
    car.speed = 0;
    car.parking = false;
    this.decide(car);
  }

  /** Calls change mid-flight, so re-pick the stop without ever braking harder than allowed. */
  private retarget(car: Car): void {
    const calls = this.callsFor(car);
    if (calls.car.size + calls.up.size + calls.down.size > 0) car.parking = false;
    if (car.parking) return;

    const brake = Math.max(EPS, this.brakeDistance(car));
    const candidate = nextStop(calls, car.pos, car.dir, brake);
    const onTheWay = calls.car.has(car.target) || hallSet(calls, car.dir).has(car.target);
    if (candidate !== null) {
      const closer = (candidate - car.target) * car.dir < 0;
      if (!onTheWay || closer) car.target = candidate;
      return;
    }
    if (onTheWay || hallSet(calls, -car.dir as Dir).has(car.target)) return;
    // The reason for this trip is gone: stop at the first floor we can reach.
    const reach = car.pos + brake * car.dir;
    const floor = car.dir > 0 ? Math.ceil(reach - EPS) : Math.floor(reach + EPS);
    if ((floor - car.target) * car.dir < 0) car.target = floor;
  }

  /** Open the doors, settle which direction is being served and clear the calls answered. */
  private arrive(car: Car, calls: Calls): void {
    const here = this.floorOf(car);
    if (car.dir === 0) {
      car.dir = calls.up.has(here) ? 1 : calls.down.has(here) ? -1 : 0;
    } else if (!hallSet(calls, car.dir).has(here) && nextStop(calls, car.pos, car.dir, EPS) === null) {
      const back = -car.dir as Dir;
      const turns = hallSet(calls, back).has(here) || nextStop(calls, car.pos, back, EPS) !== null;
      car.dir = turns ? back : 0;
    }
    car.carCalls.delete(here);
    this.answerHall(here, car.dir);
    car.phase = "opening";
    car.dwell = cfg.DOOR_DWELL;
    car.transfer = 0;
  }

  private answerHall(floor: number, dir: Dir): void {
    const call = this.hallCalls.get(callKey(floor, dir));
    if (!call) return;
    this.responses.push(this.time - call.since);
    this.hallCalls.delete(callKey(floor, dir));
  }

  private holdDoors(car: Car): void {
    car.dwell = cfg.DOOR_DWELL;
    if (car.phase === "closing" || car.phase === "idle") car.phase = "opening";
  }

  /** Doors open: riders step out first, then waiting people step in, one at a time. */
  private exchange(car: Car, dt: number): void {
    const here = this.floorOf(car);
    car.dwell -= dt;
    car.transfer -= dt;
    if (car.transfer > 0) return;

    const leaving = car.riders.find((p) => p.to === here);
    if (leaving) {
      car.riders.splice(car.riders.indexOf(leaving), 1);
      leaving.state = "leaving";
      leaving.leftAt = this.time;
      this.delivered++;
      this.rides.push(this.time - leaving.boardedAt);
      this.transferred(car);
      return;
    }

    const boarding = car.riders.length < cfg.CAR_CAPACITY
      ? this.waitingAt(here).find((p) => car.dir === 0 || p.dir === car.dir)
      : undefined;
    if (boarding) {
      car.dir = boarding.dir;
      this.answerHall(here, car.dir);
      boarding.state = "riding";
      boarding.car = car.id;
      boarding.boardedAt = this.time;
      this.waits.push(this.time - boarding.createdAt);
      car.riders.push(boarding);
      car.carCalls.add(boarding.to);
      this.transferred(car);
      return;
    }

    if (car.dwell > 0) return;

    // Nothing further this way, but someone here wants to go back: turn round with doors open.
    const calls = this.callsFor(car);
    const back = -car.dir as Dir;
    if (car.dir !== 0 && hallSet(calls, back).has(here) && nextStop(calls, car.pos, car.dir, EPS) === null) {
      car.dir = back;
      this.answerHall(here, back);
      car.dwell = cfg.DOOR_DWELL;
      return;
    }
    car.phase = "closing";
  }

  private transferred(car: Car): void {
    car.transfer = cfg.TRANSFER_TIME;
    car.dwell = Math.max(car.dwell, cfg.DOOR_DWELL_AFTER_TRANSFER);
  }
}
