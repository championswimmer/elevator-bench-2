import type { SimConfig } from './config';
import {
  chooseBestCar,
  selectNextStop,
  segmentDuration,
} from './dispatch';
import type {
  Direction,
  Elevator,
  EventKind,
  HallCall,
  Metrics,
  Passenger,
  ScenarioName,
  SimEvent,
  TrafficRate,
} from './types';

export class Simulation {
  cfg: SimConfig;
  time = 0;
  running = true;
  speed = 1;
  autoTraffic = false;
  trafficRate: TrafficRate = 'normal';
  elevators: Elevator[] = [];
  hallCalls: HallCall[] = [];
  events: SimEvent[] = [];
  metrics: Metrics = this.emptyMetrics();

  onEvent?: (ev: SimEvent) => void;
  onChime?: (carId: number) => void;

  private passengerSeq = 0;
  private eventSeq = 0;
  private trafficTimer = 1.5;

  constructor(cfg: SimConfig) {
    this.cfg = cfg;
    this.reset();
  }

  private emptyMetrics(): Metrics {
    return {
      ridesCompleted: 0,
      totalWaitTime: 0,
      waitSamples: 0,
      totalRideTime: 0,
      rideSamples: 0,
      totalDistance: 0,
    };
  }

  reset(): void {
    this.time = 0;
    this.hallCalls = [];
    this.events = [];
    this.metrics = this.emptyMetrics();
    this.passengerSeq = 0;
    this.eventSeq = 0;
    this.trafficTimer = 1.2;
    this.elevators = Array.from({ length: this.cfg.elevatorCount }, (_, i) => {
      const pos =
        this.cfg.elevatorCount === 1
          ? 0
          : Math.round((i * (this.cfg.floorCount - 1)) / (this.cfg.elevatorCount - 1));
      return {
        id: i,
        position: pos,
        state: 'IDLE',
        direction: 0,
        sweepDir: 0,
        stateTimer: 0,
        dwellDuration: this.cfg.dwellTime,
        doorOpen: 0,
        segStart: pos,
        segTarget: pos,
        segElapsed: 0,
        segDuration: 1,
        carCalls: new Set<number>(),
        passengers: [],
        tripsServed: 0,
        distance: 0,
      };
    });
    this.emit(
      'system',
      `Ready · ${this.cfg.floorCount} floors, ${this.cfg.elevatorCount} cars. Use ▲/▼ hall buttons or cabin keypads.`,
    );
  }

  private emit(kind: EventKind, message: string, carId?: number): void {
    const ev: SimEvent = {
      id: ++this.eventSeq,
      time: this.time,
      kind,
      message,
      carId,
    };
    this.events.push(ev);
    if (this.events.length > 250) this.events.shift();
    this.onEvent?.(ev);
  }

  private randInt(min: number, max: number): number {
    return Math.floor(Math.random() * (max - min + 1)) + min;
  }

  private makePassenger(from: number, dest: number): Passenger {
    const dir: 1 | -1 = dest >= from ? 1 : -1;
    return {
      id: ++this.passengerSeq,
      from,
      dest,
      dir,
      createdAt: this.time,
      boardTime: -1,
    };
  }

  private randomDestFor(from: number, dir: 1 | -1): number {
    const F = this.cfg.floorCount;
    if (dir > 0 && from + 1 <= F - 1) return this.randInt(from + 1, F - 1);
    if (dir < 0 && from - 1 >= 0) return this.randInt(0, from - 1);
    const fallback = from === 0 ? 1 : 0;
    return Math.min(F - 1, fallback);
  }

  pressHall(floor: number, dir: 1 | -1): void {
    if (!Number.isInteger(floor) || floor < 0 || floor >= this.cfg.floorCount) return;
    if (dir > 0 && floor >= this.cfg.floorCount - 1) return;
    if (dir < 0 && floor <= 0) return;
    const count = Math.random() < 0.4 ? 2 : 1;
    this.addCallPassengers(floor, dir, count, 'user');
  }

  private addCallPassengers(
    floor: number,
    dir: 1 | -1,
    count: number,
    source: 'user' | 'auto' | 'scenario',
  ): void {
    if (!Number.isInteger(floor) || floor < 0 || floor >= this.cfg.floorCount) return;
    if (dir > 0 && floor >= this.cfg.floorCount - 1) return;
    if (dir < 0 && floor <= 0) return;

    const label = dir > 0 ? '▲' : '▼';
    let call = this.hallCalls.find((h) => h.floor === floor && h.dir === dir);
    const isNew = !call;

    if (call) {
      const room = Math.max(0, 14 - call.passengers.length);
      const add = Math.min(count, room);
      for (let i = 0; i < add; i++) {
        call.passengers.push(
          this.makePassenger(floor, this.randomDestFor(floor, dir)),
        );
      }
      if (source === 'user' && add > 0) {
        this.emit(
          'call',
          `Floor ${floor} ${label} call reinforced · ${call.passengers.length} waiting`,
        );
      }
    } else {
      const passengers: Passenger[] = [];
      for (let i = 0; i < count; i++) {
        passengers.push(this.makePassenger(floor, this.randomDestFor(floor, dir)));
      }
      call = {
        floor,
        dir,
        passengers,
        createdAt: this.time,
        assignedCar: null,
      };
      this.hallCalls.push(call);
    }

    if (isNew) {
      this.assignCall(call, undefined, true, source);
    }

    this.keepDoorOpenForNewCall(floor, call.assignedCar);
  }

  private assignCall(
    call: HallCall,
    excludeCarId: number | undefined,
    log: boolean,
    source: 'user' | 'auto' | 'scenario',
  ): void {
    call.assignedCar = null;
    let best = chooseBestCar(
      this.elevators,
      this.hallCalls,
      call.floor,
      this.cfg,
      excludeCarId,
    );
    if (best === null && this.elevators.length > 0) {
      best = chooseBestCar(
        this.elevators,
        this.hallCalls,
        call.floor,
        this.cfg,
      );
    }
    call.assignedCar = best;
    if (!log || best === null) return;
    const label = call.dir > 0 ? '▲' : '▼';
    if (source === 'user' || source === 'scenario') {
      this.emit(
        'call',
        `Floor ${call.floor} ${label} call (${call.passengers.length} ${call.passengers.length === 1 ? 'rider' : 'riders'}) → Car ${best}`,
        best,
      );
    } else {
      this.emit(
        'call',
        `Auto: floor ${call.floor} ${label} → Car ${best}`,
        best,
      );
    }
  }

  private keepDoorOpenForNewCall(floor: number, carId: number | null): void {
    if (carId === null) return;
    const car = this.elevators[carId];
    if (!car || Math.abs(car.position - floor) > 0.03) return;
    if (car.state === 'DWELLING') {
      car.dwellDuration = Math.max(
        car.dwellDuration,
        car.stateTimer + this.cfg.dwellTime * 0.8,
      );
    }
  }

  addPassengerTrip(from: number, dest: number): void {
    const F = this.cfg.floorCount;
    if (!Number.isInteger(from) || !Number.isInteger(dest)) return;
    if (from < 0 || from >= F || dest < 0 || dest >= F || from === dest) return;
    const dir: 1 | -1 = dest > from ? 1 : -1;
    let call = this.hallCalls.find((h) => h.floor === from && h.dir === dir);
    if (!call) {
      call = {
        floor: from,
        dir,
        passengers: [],
        createdAt: this.time,
        assignedCar: null,
      };
      this.hallCalls.push(call);
      call.passengers.push(this.makePassenger(from, dest));
      this.assignCall(call, undefined, false, 'scenario');
    } else {
      call.passengers.push(this.makePassenger(from, dest));
    }
    this.keepDoorOpenForNewCall(from, call.assignedCar);
  }

  pressCar(carId: number, floor: number): void {
    const car = this.elevators[carId];
    if (!car || !Number.isInteger(floor) || floor < 0 || floor >= this.cfg.floorCount) return;
    const curFloor = Math.round(car.position);

    if (Math.abs(car.position - floor) < 0.03) {
      if (car.state === 'IDLE') {
        this.beginOpen(car);
        this.emit('door', `Car ${car.id} doors opening at floor ${floor}`, car.id);
        return;
      }
      if (car.state === 'CLOSING') {
        car.state = 'OPENING';
        car.stateTimer = car.doorOpen * this.cfg.doorTime;
        this.emit('door', `Car ${car.id} doors reopened at floor ${floor}`, car.id);
        return;
      }
      if (car.state === 'DWELLING' || car.state === 'OPENING') {
        car.dwellDuration = Math.max(
          car.dwellDuration,
          car.stateTimer + this.cfg.dwellTime,
        );
        return;
      }
    }

    if (car.carCalls.has(floor)) {
      if (car.passengers.some((p) => p.dest === floor)) {
        return;
      }
      car.carCalls.delete(floor);
      this.emit('door', `Car ${car.id}: cancelled destination ${floor}`, car.id);
    } else {
      car.carCalls.add(floor);
      this.emit('call', `Car ${car.id} cabin button ${floor} selected`, car.id);
    }
  }

  sendCarTo(carId: number, floor: number): void {
    const car = this.elevators[carId];
    if (!car || !Number.isInteger(floor) || floor < 0 || floor >= this.cfg.floorCount) return;
    if (Math.abs(car.position - floor) < 0.03) {
      if (car.state === 'IDLE') this.beginOpen(car);
      else if (car.state === 'CLOSING') {
        car.state = 'OPENING';
        car.stateTimer = car.doorOpen * this.cfg.doorTime;
      } else if (car.state === 'DWELLING') {
        car.dwellDuration = Math.max(car.dwellDuration, car.stateTimer + this.cfg.dwellTime);
      }
      return;
    }
    car.carCalls.add(floor);
    this.emit('call', `Car ${car.id} dispatched directly to floor ${floor}`, car.id);
  }

  holdDoors(carId: number): void {
    const car = this.elevators[carId];
    if (!car) return;
    const floor = Math.round(car.position);
    if (car.state === 'CLOSING') {
      car.state = 'OPENING';
      car.stateTimer = car.doorOpen * this.cfg.doorTime;
      this.emit('door', `Car ${car.id} doors reopened at ${floor}`, car.id);
    } else if (car.state === 'DWELLING') {
      car.dwellDuration = Math.max(
        car.dwellDuration,
        car.stateTimer + this.cfg.dwellTime,
      );
      this.emit('door', `Car ${car.id} holding doors at ${floor}`, car.id);
    } else if (car.state === 'IDLE') {
      this.beginOpen(car);
      this.emit('door', `Car ${car.id} opening doors at ${floor}`, car.id);
    }
  }

  runScenario(name: ScenarioName): void {
    const F = this.cfg.floorCount;
    const top = F - 1;
    let count = 0;

    if (name === 'burst') {
      for (let i = 0; i < 10; i++) this.spawnRandomCall();
      this.emit('system', 'Traffic burst: 10 random hall calls dispatched');
      return;
    }

    const addMany = (trips: Array<[number, number]>) => {
      for (const [from, dest] of trips) {
        if (from !== dest) {
          this.addPassengerTrip(from, dest);
          count++;
        }
      }
    };

    if (name === 'morning') {
      const trips: Array<[number, number]> = [];
      for (let i = 0; i < 14; i++) {
        const dest = this.randInt(Math.max(1, Math.floor(F * 0.4)), top);
        trips.push([0, dest]);
      }
      for (let i = 0; i < 4; i++) {
        const from = this.randInt(1, Math.min(top, Math.max(1, Math.floor(F * 0.35))));
        if (from + 1 <= top) trips.push([from, this.randInt(from + 1, top)]);
      }
      addMany(trips);
      this.emit('system', `Morning rush: ${count} upward riders from lobby & lower floors`);
    } else if (name === 'evening') {
      const trips: Array<[number, number]> = [];
      const minUpper = Math.min(top, Math.max(1, Math.floor(F * 0.55)));
      for (let i = 0; i < 14; i++) {
        const from = this.randInt(minUpper, top);
        trips.push([from, 0]);
      }
      for (let i = 0; i < 4; i++) {
        const from = this.randInt(Math.min(top, Math.max(1, Math.floor(F * 0.5))), top);
        if (from >= 2) trips.push([from, this.randInt(0, from - 2)]);
        else trips.push([from, 0]);
      }
      addMany(trips);
      this.emit('system', `Evening exit: ${count} downward riders heading to the lobby`);
    } else if (name === 'lunch') {
      const trips: Array<[number, number]> = [];
      for (let i = 0; i < 18; i++) {
        const a = this.randInt(0, top);
        let b = this.randInt(0, top);
        if (b === a) b = (a + 1) % F;
        trips.push([a, b]);
      }
      addMany(trips);
      this.emit('system', `Lunch shuffle: ${count} multi-floor riders added`);
    }
  }

  spawnRandomCall(): void {
    const top = this.cfg.floorCount - 1;
    let floor: number;
    let dir: 1 | -1;
    const r = Math.random();
    if (r < 0.26) {
      floor = 0;
      dir = 1;
    } else if (r < 0.38) {
      floor = top;
      dir = -1;
    } else {
      floor = this.randInt(0, top);
      dir = floor === 0 ? 1 : floor === top ? -1 : Math.random() < 0.5 ? -1 : 1;
    }
    this.addCallPassengers(floor, dir, Math.random() < 0.3 ? 2 : 1, 'auto');
  }

  update(dtReal: number): void {
    if (!this.running) return;
    let remaining = Math.min(Math.max(dtReal, 0), 0.25) * this.speed;
    while (remaining > 1e-7) {
      const step = Math.min(remaining, 0.05);
      this.step(step);
      remaining -= step;
    }
  }

  private step(dt: number): void {
    this.time += dt;

    if (this.autoTraffic) {
      this.trafficTimer -= dt;
      if (this.trafficTimer <= 0) {
        this.spawnRandomCall();
        if (this.trafficRate === 'rush' && Math.random() < 0.35) {
          this.spawnRandomCall();
        }
        const base =
          this.trafficRate === 'calm'
            ? 4.2
            : this.trafficRate === 'normal'
              ? 2.3
              : 1.05;
        this.trafficTimer = base * (0.6 + Math.random() * 0.8);
      }
    }

    for (const h of this.hallCalls) {
      if (h.assignedCar === null && h.passengers.length > 0) {
        const best = chooseBestCar(this.elevators, this.hallCalls, h.floor, this.cfg);
        h.assignedCar = best;
        if (best !== null) {
          this.emit('assign', `Floor ${h.floor} ${h.dir > 0 ? '▲' : '▼'} call → Car ${best}`, best);
          this.keepDoorOpenForNewCall(h.floor, best);
        }
      }
    }

    for (const car of this.elevators) {
      const prev = car.position;
      this.stepCar(car, dt);
      const moved = Math.abs(car.position - prev);
      car.distance += moved;
      this.metrics.totalDistance += moved;
    }
  }

  private beginOpen(car: Elevator): void {
    car.state = 'OPENING';
    car.stateTimer = 0;
    car.doorOpen = 0;
  }

  private startSegment(car: Elevator, target: number): void {
    car.state = 'MOVING';
    car.direction = target > car.position ? 1 : -1;
    car.sweepDir = car.direction;
    car.segStart = car.position;
    car.segTarget = target;
    car.segElapsed = 0;
    car.segDuration = segmentDuration(Math.abs(target - car.position));
  }

  private shouldServeHere(car: Elevator): boolean {
    if (Math.abs(car.position - Math.round(car.position)) >= 0.02) return false;
    const floor = Math.round(car.position);
    if (car.carCalls.has(floor)) return true;
    for (const h of this.hallCalls) {
      if (
        h.floor === floor &&
        h.assignedCar === car.id &&
        h.passengers.length > 0 &&
        car.passengers.length < this.cfg.capacity
      ) {
        return true;
      }
    }
    return false;
  }

  private updateDoorDirection(car: Elevator): void {
    const pick = selectNextStop(car, this.hallCalls);
    if (pick) {
      if (pick.floor > car.position + 0.02) car.direction = 1;
      else if (pick.floor < car.position - 0.02) car.direction = -1;
    } else {
      car.direction = car.sweepDir;
    }
  }

  private serviceFloor(car: Elevator, isInitial: boolean): void {
    const floor = Math.round(car.position);
    car.position = floor;
    car.carCalls.delete(floor);

    let alighted = 0;
    const staying: Passenger[] = [];
    for (const p of car.passengers) {
      if (p.dest === floor) {
        alighted++;
        this.metrics.ridesCompleted++;
        car.tripsServed++;
        this.metrics.totalRideTime += Math.max(0, this.time - p.boardTime);
        this.metrics.rideSamples++;
      } else {
        staying.push(p);
      }
    }
    car.passengers = staying;

    let boarded = 0;
    const hereCalls = this.hallCalls
      .filter((h) => h.floor === floor)
      .sort(
        (a, b) =>
          Number(b.assignedCar === car.id) - Number(a.assignedCar === car.id),
      );

    const overflowCalls: HallCall[] = [];

    for (const call of hereCalls) {
      const remaining: Passenger[] = [];
      for (const p of call.passengers) {
        const eligible =
          call.assignedCar === car.id || p.dir === car.sweepDir;
        if (eligible && car.passengers.length < this.cfg.capacity) {
          p.boardTime = this.time;
          car.passengers.push(p);
          if (p.dest !== floor) car.carCalls.add(p.dest);
          this.metrics.totalWaitTime += Math.max(0, this.time - p.createdAt);
          this.metrics.waitSamples++;
          boarded++;
        } else {
          remaining.push(p);
        }
      }
      call.passengers = remaining;
      if (call.passengers.length === 0) {
        const idx = this.hallCalls.indexOf(call);
        if (idx >= 0) this.hallCalls.splice(idx, 1);
      } else if (call.assignedCar === car.id) {
        overflowCalls.push(call);
      }
    }

    for (const call of overflowCalls) {
      const prevCar = call.assignedCar;
      this.assignCall(call, car.id, false, 'scenario');
      if (call.assignedCar !== prevCar && call.assignedCar !== null) {
        this.emit(
          'assign',
          `Floor ${floor} overflow (${call.passengers.length} riders) → Car ${call.assignedCar}`,
          call.assignedCar,
        );
      }
    }

    if (isInitial) {
      car.dwellDuration =
        this.cfg.dwellTime + Math.min(1.8, (boarded + alighted) * 0.12);
      if (boarded > 0 || alighted > 0) {
        const parts: string[] = [];
        if (boarded > 0) parts.push(`${boarded} aboard`);
        if (alighted > 0) parts.push(`${alighted} off`);
        this.emit(
          'service',
          `Car ${car.id} · floor ${floor}: ${parts.join(' · ')}`,
          car.id,
        );
      } else {
        this.emit(
          'arrive',
          `Car ${car.id} stopped at floor ${floor}`,
          car.id,
        );
      }
    } else if (boarded > 0) {
      car.dwellDuration = Math.max(
        car.dwellDuration,
        car.stateTimer + this.cfg.dwellTime * 0.7,
      );
      this.emit(
        'service',
        `Car ${car.id} · floor ${floor}: late pickup +${boarded}`,
        car.id,
      );
    }

    const next = selectNextStop(car, this.hallCalls);
    if (next && car.sweepDir === 0) car.sweepDir = next.sweepDir;
  }

  private stepCar(car: Elevator, dt: number): void {
    const cfg = this.cfg;

    switch (car.state) {
      case 'IDLE': {
        car.doorOpen = 0;
        car.direction = 0;
        car.sweepDir = 0;
        if (this.shouldServeHere(car)) {
          this.beginOpen(car);
          return;
        }
        const pick = selectNextStop(car, this.hallCalls);
        if (!pick) return;
        this.startSegment(car, pick.floor);
        return;
      }

      case 'MOVING': {
        car.segElapsed += dt;
        const t = Math.min(1, car.segElapsed / car.segDuration);
        const ease = t * t * t * (t * (t * 6 - 15) + 10);
        car.position = car.segStart + (car.segTarget - car.segStart) * ease;
        car.direction = car.segTarget > car.segStart ? 1 : -1;
        if (t >= 1) {
          car.position = car.segTarget;
          this.beginOpen(car);
          this.onChime?.(car.id);
        }
        return;
      }

      case 'OPENING': {
        car.stateTimer += dt;
        car.doorOpen = Math.min(1, car.stateTimer / cfg.doorTime);
        this.updateDoorDirection(car);
        if (car.doorOpen >= 1) {
          car.state = 'DWELLING';
          car.stateTimer = 0;
          this.serviceFloor(car, true);
        }
        return;
      }

      case 'DWELLING': {
        car.stateTimer += dt;
        car.doorOpen = 1;
        this.serviceFloor(car, false);
        this.updateDoorDirection(car);
        if (car.stateTimer >= car.dwellDuration) {
          car.state = 'CLOSING';
          car.stateTimer = 0;
        }
        return;
      }

      case 'CLOSING': {
        if (this.shouldServeHere(car)) {
          car.state = 'OPENING';
          car.stateTimer = car.doorOpen * cfg.doorTime;
          this.emit(
            'door',
            `Car ${car.id} doors reopened at floor ${Math.round(car.position)}`,
            car.id,
          );
          return;
        }
        car.stateTimer += dt;
        car.doorOpen = Math.max(0, 1 - car.stateTimer / cfg.doorTime);
        this.updateDoorDirection(car);
        if (car.stateTimer >= cfg.doorTime || car.doorOpen <= 0) {
          car.doorOpen = 0;
          const pick = selectNextStop(car, this.hallCalls);
          if (!pick) {
            car.state = 'IDLE';
            car.direction = 0;
            car.sweepDir = 0;
            car.stateTimer = 0;
          } else {
            this.startSegment(car, pick.floor);
          }
        }
        return;
      }
    }
  }
}
