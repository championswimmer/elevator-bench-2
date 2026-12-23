// src/config.ts
var FLOOR_COUNT = 10;
var ELEVATOR_COUNT = 4;
var DEFAULT_CONFIG = {
  floorCount: FLOOR_COUNT,
  elevatorCount: ELEVATOR_COUNT,
  capacity: 10,
  doorTime: 0.95,
  dwellTime: 2.2
};
function resolveConfig() {
  const cfg = { ...DEFAULT_CONFIG };
  if (typeof window !== "undefined") {
    const params = new URLSearchParams(window.location.search);
    const floors = Number(params.get("floors"));
    const cars = Number(params.get("cars"));
    if (Number.isInteger(floors) && floors >= 2 && floors <= 30)
      cfg.floorCount = floors;
    if (Number.isInteger(cars) && cars >= 1 && cars <= 12)
      cfg.elevatorCount = cars;
  }
  return cfg;
}
var CAR_COLORS = [
  "#38bdf8",
  "#fbbf24",
  "#34d399",
  "#c084fc",
  "#fb7185",
  "#f97316",
  "#2dd4bf",
  "#a3e635",
  "#818cf8",
  "#f472b6",
  "#22d3ee",
  "#eab308"
];
function carColor(id) {
  return CAR_COLORS[id % CAR_COLORS.length];
}

// src/dispatch.ts
function getCandidateStops(car, hallCalls) {
  const stops = new Set(car.carCalls);
  for (const p of car.passengers)
    stops.add(p.dest);
  for (const call of hallCalls) {
    if (call.assignedCar === car.id)
      stops.add(call.floor);
  }
  return Array.from(stops);
}
function pickNextFrom(stops, pos, sweepDir) {
  if (stops.length === 0)
    return null;
  for (const f of stops) {
    if (Math.abs(f - pos) < 0.02)
      return { floor: f, sweepDir };
  }
  if (sweepDir === 0) {
    let best = stops[0];
    for (const f of stops) {
      const d = Math.abs(f - pos);
      const bestD = Math.abs(best - pos);
      if (d < bestD - 0.000001 || Math.abs(d - bestD) <= 0.000001 && f > best)
        best = f;
    }
    return { floor: best, sweepDir: best >= pos ? 1 : -1 };
  }
  const ahead = stops.filter((f) => sweepDir > 0 ? f - pos > 0.02 : pos - f > 0.02);
  if (ahead.length > 0) {
    const floor = sweepDir > 0 ? Math.min(...ahead) : Math.max(...ahead);
    return { floor, sweepDir };
  }
  const rev = -sweepDir;
  const floor = rev > 0 ? Math.min(...stops) : Math.max(...stops);
  return { floor, sweepDir: rev };
}
function selectNextStop(car, hallCalls) {
  const stops = getCandidateStops(car, hallCalls).filter((f) => Math.abs(f - car.position) >= 0.02);
  return pickNextFrom(stops, car.position, car.sweepDir);
}
function segmentDuration(dist) {
  return 0.38 + dist * 0.38;
}
function estimateArrival(car, hallCalls, targetFloor, cfg) {
  if ((car.state === "DWELLING" || car.state === "OPENING") && Math.round(car.position) === targetFloor) {
    return 0.3;
  }
  const simStops = new Set(getCandidateStops(car, hallCalls));
  simStops.add(targetFloor);
  let simPos = car.position;
  let simSweep = car.sweepDir || car.direction;
  let t = 0;
  if (car.state === "MOVING") {
    simStops.add(car.segTarget);
  } else if (car.state === "OPENING") {
    t += (1 - car.doorOpen) * cfg.doorTime + cfg.dwellTime;
    simStops.delete(Math.round(car.position));
  } else if (car.state === "DWELLING") {
    t += Math.max(0, car.dwellDuration - car.stateTimer) + cfg.doorTime;
    simStops.delete(Math.round(car.position));
  } else if (car.state === "CLOSING") {
    t += (1 - car.doorOpen) * cfg.doorTime;
  }
  const stopCost = cfg.doorTime * 2 + cfg.dwellTime;
  let guard = 0;
  while (simStops.size > 0 && guard < cfg.floorCount * 4 + 40) {
    const pick = pickNextFrom(Array.from(simStops), simPos, simSweep);
    if (!pick)
      break;
    const dist = Math.abs(pick.floor - simPos);
    t += segmentDuration(dist);
    if (pick.floor === targetFloor)
      return t + cfg.doorTime;
    t += stopCost;
    simStops.delete(pick.floor);
    simPos = pick.floor;
    simSweep = pick.sweepDir;
    guard++;
  }
  return Math.abs(car.position - targetFloor) * 0.4 + cfg.doorTime;
}
function chooseBestCar(cars, hallCalls, floor, cfg, excludeCarId) {
  let bestId = null;
  let bestScore = Infinity;
  for (const car of cars) {
    if (car.id === excludeCarId)
      continue;
    const full = car.passengers.length >= cfg.capacity;
    const eta = estimateArrival(car, hallCalls, floor, cfg);
    const assignedCount = hallCalls.reduce((acc, h) => acc + (h.assignedCar === car.id ? 1 : 0), 0);
    const score = eta + car.passengers.length * 0.25 + assignedCount * 0.4 + (full ? 80 : 0);
    if (score < bestScore) {
      bestScore = score;
      bestId = car.id;
    }
  }
  return bestId;
}

// src/engine.ts
class Simulation {
  cfg;
  time = 0;
  running = true;
  speed = 1;
  autoTraffic = false;
  trafficRate = "normal";
  elevators = [];
  hallCalls = [];
  events = [];
  metrics = this.emptyMetrics();
  onEvent;
  onChime;
  passengerSeq = 0;
  eventSeq = 0;
  trafficTimer = 1.5;
  constructor(cfg) {
    this.cfg = cfg;
    this.reset();
  }
  emptyMetrics() {
    return {
      ridesCompleted: 0,
      totalWaitTime: 0,
      waitSamples: 0,
      totalRideTime: 0,
      rideSamples: 0,
      totalDistance: 0
    };
  }
  reset() {
    this.time = 0;
    this.hallCalls = [];
    this.events = [];
    this.metrics = this.emptyMetrics();
    this.passengerSeq = 0;
    this.eventSeq = 0;
    this.trafficTimer = 1.2;
    this.elevators = Array.from({ length: this.cfg.elevatorCount }, (_, i) => {
      const pos = this.cfg.elevatorCount === 1 ? 0 : Math.round(i * (this.cfg.floorCount - 1) / (this.cfg.elevatorCount - 1));
      return {
        id: i,
        position: pos,
        state: "IDLE",
        direction: 0,
        sweepDir: 0,
        stateTimer: 0,
        dwellDuration: this.cfg.dwellTime,
        doorOpen: 0,
        segStart: pos,
        segTarget: pos,
        segElapsed: 0,
        segDuration: 1,
        carCalls: new Set,
        passengers: [],
        tripsServed: 0,
        distance: 0
      };
    });
    this.emit("system", `Ready · ${this.cfg.floorCount} floors, ${this.cfg.elevatorCount} cars. Use ▲/▼ hall buttons or cabin keypads.`);
  }
  emit(kind, message, carId) {
    const ev = {
      id: ++this.eventSeq,
      time: this.time,
      kind,
      message,
      carId
    };
    this.events.push(ev);
    if (this.events.length > 250)
      this.events.shift();
    this.onEvent?.(ev);
  }
  randInt(min, max) {
    return Math.floor(Math.random() * (max - min + 1)) + min;
  }
  makePassenger(from, dest) {
    const dir = dest >= from ? 1 : -1;
    return {
      id: ++this.passengerSeq,
      from,
      dest,
      dir,
      createdAt: this.time,
      boardTime: -1
    };
  }
  randomDestFor(from, dir) {
    const F = this.cfg.floorCount;
    if (dir > 0 && from + 1 <= F - 1)
      return this.randInt(from + 1, F - 1);
    if (dir < 0 && from - 1 >= 0)
      return this.randInt(0, from - 1);
    const fallback = from === 0 ? 1 : 0;
    return Math.min(F - 1, fallback);
  }
  pressHall(floor, dir) {
    if (!Number.isInteger(floor) || floor < 0 || floor >= this.cfg.floorCount)
      return;
    if (dir > 0 && floor >= this.cfg.floorCount - 1)
      return;
    if (dir < 0 && floor <= 0)
      return;
    const count = Math.random() < 0.4 ? 2 : 1;
    this.addCallPassengers(floor, dir, count, "user");
  }
  addCallPassengers(floor, dir, count, source) {
    if (!Number.isInteger(floor) || floor < 0 || floor >= this.cfg.floorCount)
      return;
    if (dir > 0 && floor >= this.cfg.floorCount - 1)
      return;
    if (dir < 0 && floor <= 0)
      return;
    const label = dir > 0 ? "▲" : "▼";
    let call = this.hallCalls.find((h) => h.floor === floor && h.dir === dir);
    const isNew = !call;
    if (call) {
      const room = Math.max(0, 14 - call.passengers.length);
      const add = Math.min(count, room);
      for (let i = 0;i < add; i++) {
        call.passengers.push(this.makePassenger(floor, this.randomDestFor(floor, dir)));
      }
      if (source === "user" && add > 0) {
        this.emit("call", `Floor ${floor} ${label} call reinforced · ${call.passengers.length} waiting`);
      }
    } else {
      const passengers = [];
      for (let i = 0;i < count; i++) {
        passengers.push(this.makePassenger(floor, this.randomDestFor(floor, dir)));
      }
      call = {
        floor,
        dir,
        passengers,
        createdAt: this.time,
        assignedCar: null
      };
      this.hallCalls.push(call);
    }
    if (isNew) {
      this.assignCall(call, undefined, true, source);
    }
    this.keepDoorOpenForNewCall(floor, call.assignedCar);
  }
  assignCall(call, excludeCarId, log, source) {
    call.assignedCar = null;
    let best = chooseBestCar(this.elevators, this.hallCalls, call.floor, this.cfg, excludeCarId);
    if (best === null && this.elevators.length > 0) {
      best = chooseBestCar(this.elevators, this.hallCalls, call.floor, this.cfg);
    }
    call.assignedCar = best;
    if (!log || best === null)
      return;
    const label = call.dir > 0 ? "▲" : "▼";
    if (source === "user" || source === "scenario") {
      this.emit("call", `Floor ${call.floor} ${label} call (${call.passengers.length} ${call.passengers.length === 1 ? "rider" : "riders"}) → Car ${best}`, best);
    } else {
      this.emit("call", `Auto: floor ${call.floor} ${label} → Car ${best}`, best);
    }
  }
  keepDoorOpenForNewCall(floor, carId) {
    if (carId === null)
      return;
    const car = this.elevators[carId];
    if (!car || Math.abs(car.position - floor) > 0.03)
      return;
    if (car.state === "DWELLING") {
      car.dwellDuration = Math.max(car.dwellDuration, car.stateTimer + this.cfg.dwellTime * 0.8);
    }
  }
  addPassengerTrip(from, dest) {
    const F = this.cfg.floorCount;
    if (!Number.isInteger(from) || !Number.isInteger(dest))
      return;
    if (from < 0 || from >= F || dest < 0 || dest >= F || from === dest)
      return;
    const dir = dest > from ? 1 : -1;
    let call = this.hallCalls.find((h) => h.floor === from && h.dir === dir);
    if (!call) {
      call = {
        floor: from,
        dir,
        passengers: [],
        createdAt: this.time,
        assignedCar: null
      };
      this.hallCalls.push(call);
      call.passengers.push(this.makePassenger(from, dest));
      this.assignCall(call, undefined, false, "scenario");
    } else {
      call.passengers.push(this.makePassenger(from, dest));
    }
    this.keepDoorOpenForNewCall(from, call.assignedCar);
  }
  pressCar(carId, floor) {
    const car = this.elevators[carId];
    if (!car || !Number.isInteger(floor) || floor < 0 || floor >= this.cfg.floorCount)
      return;
    const curFloor = Math.round(car.position);
    if (Math.abs(car.position - floor) < 0.03) {
      if (car.state === "IDLE") {
        this.beginOpen(car);
        this.emit("door", `Car ${car.id} doors opening at floor ${floor}`, car.id);
        return;
      }
      if (car.state === "CLOSING") {
        car.state = "OPENING";
        car.stateTimer = car.doorOpen * this.cfg.doorTime;
        this.emit("door", `Car ${car.id} doors reopened at floor ${floor}`, car.id);
        return;
      }
      if (car.state === "DWELLING" || car.state === "OPENING") {
        car.dwellDuration = Math.max(car.dwellDuration, car.stateTimer + this.cfg.dwellTime);
        return;
      }
    }
    if (car.carCalls.has(floor)) {
      if (car.passengers.some((p) => p.dest === floor)) {
        return;
      }
      car.carCalls.delete(floor);
      this.emit("door", `Car ${car.id}: cancelled destination ${floor}`, car.id);
    } else {
      car.carCalls.add(floor);
      this.emit("call", `Car ${car.id} cabin button ${floor} selected`, car.id);
    }
  }
  sendCarTo(carId, floor) {
    const car = this.elevators[carId];
    if (!car || !Number.isInteger(floor) || floor < 0 || floor >= this.cfg.floorCount)
      return;
    if (Math.abs(car.position - floor) < 0.03) {
      if (car.state === "IDLE")
        this.beginOpen(car);
      else if (car.state === "CLOSING") {
        car.state = "OPENING";
        car.stateTimer = car.doorOpen * this.cfg.doorTime;
      } else if (car.state === "DWELLING") {
        car.dwellDuration = Math.max(car.dwellDuration, car.stateTimer + this.cfg.dwellTime);
      }
      return;
    }
    car.carCalls.add(floor);
    this.emit("call", `Car ${car.id} dispatched directly to floor ${floor}`, car.id);
  }
  holdDoors(carId) {
    const car = this.elevators[carId];
    if (!car)
      return;
    const floor = Math.round(car.position);
    if (car.state === "CLOSING") {
      car.state = "OPENING";
      car.stateTimer = car.doorOpen * this.cfg.doorTime;
      this.emit("door", `Car ${car.id} doors reopened at ${floor}`, car.id);
    } else if (car.state === "DWELLING") {
      car.dwellDuration = Math.max(car.dwellDuration, car.stateTimer + this.cfg.dwellTime);
      this.emit("door", `Car ${car.id} holding doors at ${floor}`, car.id);
    } else if (car.state === "IDLE") {
      this.beginOpen(car);
      this.emit("door", `Car ${car.id} opening doors at ${floor}`, car.id);
    }
  }
  runScenario(name) {
    const F = this.cfg.floorCount;
    const top = F - 1;
    let count = 0;
    if (name === "burst") {
      for (let i = 0;i < 10; i++)
        this.spawnRandomCall();
      this.emit("system", "Traffic burst: 10 random hall calls dispatched");
      return;
    }
    const addMany = (trips) => {
      for (const [from, dest] of trips) {
        if (from !== dest) {
          this.addPassengerTrip(from, dest);
          count++;
        }
      }
    };
    if (name === "morning") {
      const trips = [];
      for (let i = 0;i < 14; i++) {
        const dest = this.randInt(Math.max(1, Math.floor(F * 0.4)), top);
        trips.push([0, dest]);
      }
      for (let i = 0;i < 4; i++) {
        const from = this.randInt(1, Math.min(top, Math.max(1, Math.floor(F * 0.35))));
        if (from + 1 <= top)
          trips.push([from, this.randInt(from + 1, top)]);
      }
      addMany(trips);
      this.emit("system", `Morning rush: ${count} upward riders from lobby & lower floors`);
    } else if (name === "evening") {
      const trips = [];
      const minUpper = Math.min(top, Math.max(1, Math.floor(F * 0.55)));
      for (let i = 0;i < 14; i++) {
        const from = this.randInt(minUpper, top);
        trips.push([from, 0]);
      }
      for (let i = 0;i < 4; i++) {
        const from = this.randInt(Math.min(top, Math.max(1, Math.floor(F * 0.5))), top);
        if (from >= 2)
          trips.push([from, this.randInt(0, from - 2)]);
        else
          trips.push([from, 0]);
      }
      addMany(trips);
      this.emit("system", `Evening exit: ${count} downward riders heading to the lobby`);
    } else if (name === "lunch") {
      const trips = [];
      for (let i = 0;i < 18; i++) {
        const a = this.randInt(0, top);
        let b = this.randInt(0, top);
        if (b === a)
          b = (a + 1) % F;
        trips.push([a, b]);
      }
      addMany(trips);
      this.emit("system", `Lunch shuffle: ${count} multi-floor riders added`);
    }
  }
  spawnRandomCall() {
    const top = this.cfg.floorCount - 1;
    let floor;
    let dir;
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
    this.addCallPassengers(floor, dir, Math.random() < 0.3 ? 2 : 1, "auto");
  }
  update(dtReal) {
    if (!this.running)
      return;
    let remaining = Math.min(Math.max(dtReal, 0), 0.25) * this.speed;
    while (remaining > 1e-7) {
      const step = Math.min(remaining, 0.05);
      this.step(step);
      remaining -= step;
    }
  }
  step(dt) {
    this.time += dt;
    if (this.autoTraffic) {
      this.trafficTimer -= dt;
      if (this.trafficTimer <= 0) {
        this.spawnRandomCall();
        if (this.trafficRate === "rush" && Math.random() < 0.35) {
          this.spawnRandomCall();
        }
        const base = this.trafficRate === "calm" ? 4.2 : this.trafficRate === "normal" ? 2.3 : 1.05;
        this.trafficTimer = base * (0.6 + Math.random() * 0.8);
      }
    }
    for (const h of this.hallCalls) {
      if (h.assignedCar === null && h.passengers.length > 0) {
        const best = chooseBestCar(this.elevators, this.hallCalls, h.floor, this.cfg);
        h.assignedCar = best;
        if (best !== null) {
          this.emit("assign", `Floor ${h.floor} ${h.dir > 0 ? "▲" : "▼"} call → Car ${best}`, best);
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
  beginOpen(car) {
    car.state = "OPENING";
    car.stateTimer = 0;
    car.doorOpen = 0;
  }
  startSegment(car, target) {
    car.state = "MOVING";
    car.direction = target > car.position ? 1 : -1;
    car.sweepDir = car.direction;
    car.segStart = car.position;
    car.segTarget = target;
    car.segElapsed = 0;
    car.segDuration = segmentDuration(Math.abs(target - car.position));
  }
  shouldServeHere(car) {
    if (Math.abs(car.position - Math.round(car.position)) >= 0.02)
      return false;
    const floor = Math.round(car.position);
    if (car.carCalls.has(floor))
      return true;
    for (const h of this.hallCalls) {
      if (h.floor === floor && h.assignedCar === car.id && h.passengers.length > 0 && car.passengers.length < this.cfg.capacity) {
        return true;
      }
    }
    return false;
  }
  updateDoorDirection(car) {
    const pick = selectNextStop(car, this.hallCalls);
    if (pick) {
      if (pick.floor > car.position + 0.02)
        car.direction = 1;
      else if (pick.floor < car.position - 0.02)
        car.direction = -1;
    } else {
      car.direction = car.sweepDir;
    }
  }
  serviceFloor(car, isInitial) {
    const floor = Math.round(car.position);
    car.position = floor;
    car.carCalls.delete(floor);
    let alighted = 0;
    const staying = [];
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
    const hereCalls = this.hallCalls.filter((h) => h.floor === floor).sort((a, b) => Number(b.assignedCar === car.id) - Number(a.assignedCar === car.id));
    const overflowCalls = [];
    for (const call of hereCalls) {
      const remaining = [];
      for (const p of call.passengers) {
        const eligible = call.assignedCar === car.id || p.dir === car.sweepDir;
        if (eligible && car.passengers.length < this.cfg.capacity) {
          p.boardTime = this.time;
          car.passengers.push(p);
          if (p.dest !== floor)
            car.carCalls.add(p.dest);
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
        if (idx >= 0)
          this.hallCalls.splice(idx, 1);
      } else if (call.assignedCar === car.id) {
        overflowCalls.push(call);
      }
    }
    for (const call of overflowCalls) {
      const prevCar = call.assignedCar;
      this.assignCall(call, car.id, false, "scenario");
      if (call.assignedCar !== prevCar && call.assignedCar !== null) {
        this.emit("assign", `Floor ${floor} overflow (${call.passengers.length} riders) → Car ${call.assignedCar}`, call.assignedCar);
      }
    }
    if (isInitial) {
      car.dwellDuration = this.cfg.dwellTime + Math.min(1.8, (boarded + alighted) * 0.12);
      if (boarded > 0 || alighted > 0) {
        const parts = [];
        if (boarded > 0)
          parts.push(`${boarded} aboard`);
        if (alighted > 0)
          parts.push(`${alighted} off`);
        this.emit("service", `Car ${car.id} · floor ${floor}: ${parts.join(" · ")}`, car.id);
      } else {
        this.emit("arrive", `Car ${car.id} stopped at floor ${floor}`, car.id);
      }
    } else if (boarded > 0) {
      car.dwellDuration = Math.max(car.dwellDuration, car.stateTimer + this.cfg.dwellTime * 0.7);
      this.emit("service", `Car ${car.id} · floor ${floor}: late pickup +${boarded}`, car.id);
    }
    const next = selectNextStop(car, this.hallCalls);
    if (next && car.sweepDir === 0)
      car.sweepDir = next.sweepDir;
  }
  stepCar(car, dt) {
    const cfg = this.cfg;
    switch (car.state) {
      case "IDLE": {
        car.doorOpen = 0;
        car.direction = 0;
        car.sweepDir = 0;
        if (this.shouldServeHere(car)) {
          this.beginOpen(car);
          return;
        }
        const pick = selectNextStop(car, this.hallCalls);
        if (!pick)
          return;
        this.startSegment(car, pick.floor);
        return;
      }
      case "MOVING": {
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
      case "OPENING": {
        car.stateTimer += dt;
        car.doorOpen = Math.min(1, car.stateTimer / cfg.doorTime);
        this.updateDoorDirection(car);
        if (car.doorOpen >= 1) {
          car.state = "DWELLING";
          car.stateTimer = 0;
          this.serviceFloor(car, true);
        }
        return;
      }
      case "DWELLING": {
        car.stateTimer += dt;
        car.doorOpen = 1;
        this.serviceFloor(car, false);
        this.updateDoorDirection(car);
        if (car.stateTimer >= car.dwellDuration) {
          car.state = "CLOSING";
          car.stateTimer = 0;
        }
        return;
      }
      case "CLOSING": {
        if (this.shouldServeHere(car)) {
          car.state = "OPENING";
          car.stateTimer = car.doorOpen * cfg.doorTime;
          this.emit("door", `Car ${car.id} doors reopened at floor ${Math.round(car.position)}`, car.id);
          return;
        }
        car.stateTimer += dt;
        car.doorOpen = Math.max(0, 1 - car.stateTimer / cfg.doorTime);
        this.updateDoorDirection(car);
        if (car.stateTimer >= cfg.doorTime || car.doorOpen <= 0) {
          car.doorOpen = 0;
          const pick = selectNextStop(car, this.hallCalls);
          if (!pick) {
            car.state = "IDLE";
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

// src/sound.ts
class ChimePlayer {
  enabled = false;
  ctx = null;
  ensureContext() {
    if (typeof window === "undefined")
      return null;
    try {
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx)
          return null;
        this.ctx = new AudioCtx;
      }
      if (this.ctx.state === "suspended") {
        this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    } catch {
      return null;
    }
  }
  unlock() {
    if (this.enabled)
      this.ensureContext();
  }
  chime(carId) {
    if (!this.enabled)
      return;
    const ctx = this.ensureContext();
    if (!ctx || ctx.state !== "running")
      return;
    try {
      const base = 523.25 + carId % 4 * 32;
      const notes = [base, base * 1.25];
      notes.forEach((freq, i) => {
        const start = ctx.currentTime + i * 0.14;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, start);
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(0.06, start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.45);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        osc.stop(start + 0.5);
      });
    } catch {}
  }
}

// src/ui.ts
var ARROW_UP = '<svg viewBox="0 0 12 12" fill="currentColor"><path d="M6 2 11 9H1z"/></svg>';
var ARROW_DOWN = '<svg viewBox="0 0 12 12" fill="currentColor"><path d="M6 10 1 3h10z"/></svg>';
function dirIcon(dir) {
  if (dir > 0)
    return ARROW_UP;
  if (dir < 0)
    return ARROW_DOWN;
  return '<svg viewBox="0 0 12 12" fill="currentColor"><rect x="2" y="5" width="8" height="2" rx="1"/></svg>';
}
function stateLabel(car) {
  switch (car.state) {
    case "IDLE":
      return "Idle";
    case "MOVING":
      return `To ${car.segTarget} ${car.direction > 0 ? "↑" : "↓"}`;
    case "OPENING":
      return "Opening";
    case "DWELLING":
      return "Boarding";
    case "CLOSING":
      return "Closing";
  }
}
function formatClock(t, tenths = true) {
  const total = Math.max(0, t);
  const m = Math.floor(total / 60);
  const s = Math.floor(total % 60);
  const d = Math.floor(total * 10 % 10);
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  return tenths ? `${mm}:${ss}.${d}` : `${mm}:${ss}`;
}
function required(id) {
  const el = document.getElementById(id);
  if (!el)
    throw new Error(`Missing element #${id}`);
  return el;
}

class SimulatorUI {
  sim;
  chime;
  selectedCar = 0;
  cars = [];
  cabins = [];
  fleet = [];
  upBtns = [];
  downBtns = [];
  floorLabels = [];
  waitPills = [];
  lastHallSig = "";
  lastClock = "";
  slowTimer = 0;
  lastSampleTime = 0;
  lastSampleRides = 0;
  history = [];
  logList = required("log-list");
  canvas = required("throughput-canvas");
  constructor(sim, chime) {
    this.sim = sim;
    this.chime = chime;
    this.buildBuilding();
    this.buildCabins();
    this.buildFleet();
    this.bindControls();
    this.sim.onEvent = (ev) => this.appendLog(ev);
    this.sim.onChime = (id) => this.chime.chime(id);
    this.renderFullLog();
    this.applySelection();
    this.render();
    this.slowRender();
  }
  buildBuilding() {
    const F = this.sim.cfg.floorCount;
    const N = this.sim.cfg.elevatorCount;
    const building = required("building");
    const stack = required("building-stack");
    stack.style.setProperty("--cars", String(N));
    stack.style.setProperty("--band-h", `${100 / F}%`);
    building.style.setProperty("--cars", String(N));
    const flCorner = document.createElement("div");
    flCorner.className = "corner-cell labels";
    flCorner.textContent = "FLR";
    building.appendChild(flCorner);
    const hallCorner = document.createElement("div");
    hallCorner.className = "corner-cell halls";
    hallCorner.textContent = "HALL";
    building.appendChild(hallCorner);
    const floorLabelsEl = document.createElement("div");
    floorLabelsEl.className = "floor-labels";
    const hallCol = document.createElement("div");
    hallCol.className = "hall-col";
    this.upBtns = new Array(F);
    this.downBtns = new Array(F);
    this.floorLabels = new Array(F);
    this.waitPills = new Array(F);
    for (let f = F - 1;f >= 0; f--) {
      const label = document.createElement("div");
      label.className = "floor-label";
      label.title = `Send selected car to floor ${f}`;
      const pip = document.createElement("span");
      pip.className = "call-pip";
      const num = document.createElement("span");
      num.className = "fl-num";
      num.textContent = String(f);
      label.append(pip, num);
      if (f === 0) {
        const nm = document.createElement("span");
        nm.className = "fl-name";
        nm.textContent = "Lobby";
        label.appendChild(nm);
      }
      label.addEventListener("click", () => {
        this.sim.sendCarTo(this.selectedCar, f);
      });
      floorLabelsEl.appendChild(label);
      this.floorLabels[f] = label;
      const row = document.createElement("div");
      row.className = "hall-row";
      const upBtn = document.createElement("button");
      upBtn.className = "hall-btn up";
      upBtn.innerHTML = ARROW_UP;
      upBtn.dataset.floor = String(f);
      upBtn.dataset.dir = "1";
      upBtn.setAttribute("aria-label", `Hall call up at floor ${f}`);
      if (f >= F - 1) {
        upBtn.classList.add("hidden-dir");
        upBtn.tabIndex = -1;
      } else {
        upBtn.addEventListener("click", () => this.sim.pressHall(f, 1));
      }
      const downBtn = document.createElement("button");
      downBtn.className = "hall-btn down";
      downBtn.innerHTML = ARROW_DOWN;
      downBtn.dataset.floor = String(f);
      downBtn.dataset.dir = "-1";
      downBtn.setAttribute("aria-label", `Hall call down at floor ${f}`);
      if (f <= 0) {
        downBtn.classList.add("hidden-dir");
        downBtn.tabIndex = -1;
      } else {
        downBtn.addEventListener("click", () => this.sim.pressHall(f, -1));
      }
      const pill = document.createElement("span");
      pill.className = "wait-pill";
      pill.textContent = "0";
      row.append(upBtn, downBtn, pill);
      hallCol.appendChild(row);
      this.upBtns[f] = upBtn;
      this.downBtns[f] = downBtn;
      this.waitPills[f] = pill;
    }
    building.append(floorLabelsEl, hallCol);
    for (let i = 0;i < N; i++) {
      const accent = carColor(i);
      const head = document.createElement("button");
      head.className = "shaft-head";
      head.style.gridColumn = String(i + 3);
      head.style.setProperty("--accent", accent);
      const headTop = document.createElement("div");
      headTop.className = "shaft-head-top";
      headTop.innerHTML = `<span class="car-color-dot"></span><span>CAR ${i}</span>`;
      const headState = document.createElement("div");
      headState.className = "shaft-head-state";
      headState.textContent = "Idle";
      head.append(headTop, headState);
      head.addEventListener("click", () => this.selectCar(i));
      building.appendChild(head);
      const shaft = document.createElement("div");
      shaft.className = "shaft";
      shaft.style.gridColumn = String(i + 3);
      shaft.style.setProperty("--accent", accent);
      shaft.style.setProperty("--band-h", `${100 / F}%`);
      shaft.dataset.shaft = String(i);
      const markers = document.createElement("div");
      shaft.appendChild(markers);
      const root = document.createElement("div");
      root.className = "car";
      root.dataset.car = String(i);
      root.title = `Car ${i} — click to select`;
      const cable = document.createElement("div");
      cable.className = "car-cable";
      const box = document.createElement("div");
      box.className = "car-box";
      const top = document.createElement("div");
      top.className = "car-top";
      const led = document.createElement("span");
      led.className = "car-led";
      const topRight = document.createElement("div");
      topRight.className = "car-top-right";
      const load = document.createElement("span");
      load.className = "car-load";
      const dirEl = document.createElement("span");
      dirEl.className = "car-dir";
      topRight.append(load, dirEl);
      top.append(led, topRight);
      const cabin = document.createElement("div");
      cabin.className = "car-cabin";
      const paxEl = document.createElement("div");
      paxEl.className = "cabin-pax";
      const doorL = document.createElement("div");
      doorL.className = "door door-left";
      const doorR = document.createElement("div");
      doorR.className = "door door-right";
      cabin.append(paxEl, doorL, doorR);
      const sill = document.createElement("div");
      sill.className = "car-sill";
      box.append(top, cabin, sill);
      root.append(cable, box);
      root.addEventListener("click", (e) => {
        e.stopPropagation();
        this.selectCar(i);
      });
      shaft.appendChild(root);
      shaft.addEventListener("click", (e) => {
        const rect = shaft.getBoundingClientRect();
        if (rect.height <= 0)
          return;
        const ratio = (e.clientY - rect.top) / rect.height;
        const floor = Math.max(0, Math.min(F - 1, F - 1 - Math.floor(ratio * F)));
        this.sim.sendCarTo(this.selectedCar, floor);
      });
      building.appendChild(shaft);
      this.cars.push({
        root,
        box,
        led,
        load,
        dirEl,
        doorL,
        doorR,
        paxEl,
        head,
        headState,
        shaft,
        markers,
        lastBottom: "",
        lastHeight: "",
        lastDoor: -1,
        lastLed: "",
        lastDir: null,
        lastLoad: "",
        lastHeadState: "",
        markerKey: ""
      });
    }
  }
  buildCabins() {
    const F = this.sim.cfg.floorCount;
    const wrap = required("cabin-panels");
    wrap.style.setProperty("--cars", String(this.sim.cfg.elevatorCount));
    const keyCols = Math.max(2, Math.min(5, F));
    const hint = document.createElement("div");
    hint.className = "cabin-hint";
    hint.innerHTML = "<strong>Cabin keypads</strong><span>Press inside a car to select its destination. Lit buttons are queued stops; press again to cancel.</span>";
    wrap.appendChild(hint);
    for (let i = 0;i < this.sim.cfg.elevatorCount; i++) {
      const accent = carColor(i);
      const card = document.createElement("div");
      card.className = "cabin-card";
      card.style.setProperty("--accent", accent);
      card.dataset.cabin = String(i);
      const head = document.createElement("button");
      head.className = "cabin-head";
      head.innerHTML = `<span class="car-color-dot"></span><span>CAR ${i}</span>`;
      const pos = document.createElement("span");
      pos.className = "cabin-pos";
      head.appendChild(pos);
      head.addEventListener("click", () => this.selectCar(i));
      const status = document.createElement("div");
      status.className = "cabin-status";
      const state = document.createElement("span");
      state.className = "cabin-state";
      const load = document.createElement("span");
      load.className = "cabin-load";
      status.append(state, load);
      const keypad = document.createElement("div");
      keypad.className = "keypad";
      keypad.style.setProperty("--key-cols", String(keyCols));
      const keyBtns = new Map;
      for (let f = F - 1;f >= 0; f--) {
        const btn = document.createElement("button");
        btn.className = "key-btn";
        btn.textContent = String(f);
        btn.dataset.car = String(i);
        btn.dataset.floor = String(f);
        btn.setAttribute("aria-label", `Car ${i} destination ${f}`);
        btn.addEventListener("click", () => {
          this.selectCar(i);
          this.sim.pressCar(i, f);
        });
        keypad.appendChild(btn);
        keyBtns.set(f, btn);
      }
      const doorsBtn = document.createElement("button");
      doorsBtn.className = "cabin-doors-btn";
      doorsBtn.textContent = "Open / hold doors";
      doorsBtn.addEventListener("click", () => this.sim.holdDoors(i));
      card.append(head, status, keypad, doorsBtn);
      wrap.appendChild(card);
      this.cabins.push({
        card,
        pos,
        state,
        load,
        keyBtns,
        lastSig: ""
      });
    }
  }
  buildFleet() {
    const list = required("fleet-list");
    for (let i = 0;i < this.sim.cfg.elevatorCount; i++) {
      const accent = carColor(i);
      const row = document.createElement("div");
      row.className = "fleet-row";
      row.style.setProperty("--accent", accent);
      row.dataset.fleet = String(i);
      const dot = document.createElement("span");
      dot.className = "car-color-dot";
      const idEl = document.createElement("span");
      idEl.className = "fleet-id";
      idEl.textContent = `Car ${i}`;
      const bar = document.createElement("div");
      bar.className = "fleet-posbar";
      const posDot = document.createElement("div");
      posDot.className = "fleet-posdot";
      bar.appendChild(posDot);
      const info = document.createElement("span");
      info.className = "fleet-info";
      row.append(dot, idEl, bar, info);
      row.addEventListener("click", () => this.selectCar(i));
      list.appendChild(row);
      this.fleet.push({ row, dotEl: dot, posDot, info });
    }
  }
  bindControls() {
    const pauseBtn = required("btn-pause");
    const togglePause = () => {
      this.sim.running = !this.sim.running;
      this.syncPauseUI();
    };
    pauseBtn.addEventListener("click", togglePause);
    document.querySelectorAll(".speed-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const s = Number(btn.dataset.speed);
        if (Number.isFinite(s) && s > 0)
          this.sim.speed = s;
        document.querySelectorAll(".speed-btn").forEach((b) => {
          b.classList.toggle("active", b === btn);
        });
      });
    });
    const soundBtn = required("btn-sound");
    soundBtn.addEventListener("click", () => {
      this.chime.enabled = !this.chime.enabled;
      soundBtn.classList.toggle("active", this.chime.enabled);
      if (this.chime.enabled)
        this.chime.unlock();
    });
    required("btn-reset").addEventListener("click", () => {
      this.sim.reset();
      this.history = [];
      this.lastSampleTime = 0;
      this.lastSampleRides = 0;
      this.lastHallSig = "__force__";
      this.cars.forEach((c) => {
        c.lastBottom = "";
        c.markerKey = "__force__";
      });
      this.cabins.forEach((c) => c.lastSig = "__force__");
      this.renderFullLog();
      this.syncPauseUI();
      this.drawChart();
      this.render();
      this.slowRender();
    });
    const autoChk = required("chk-auto");
    autoChk.addEventListener("change", () => {
      this.sim.autoTraffic = autoChk.checked;
    });
    document.querySelectorAll("#rate-group .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const rate = btn.dataset.rate;
        if (rate === "calm" || rate === "normal" || rate === "rush") {
          this.sim.trafficRate = rate;
          document.querySelectorAll("#rate-group .seg-btn").forEach((b) => {
            b.classList.toggle("active", b === btn);
          });
        }
      });
    });
    required("btn-random").addEventListener("click", () => this.sim.spawnRandomCall());
    required("btn-burst").addEventListener("click", () => this.sim.runScenario("burst"));
    document.querySelectorAll("[data-scenario]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const name = btn.dataset.scenario;
        this.sim.runScenario(name);
      });
    });
    required("btn-clear-log").addEventListener("click", () => {
      this.logList.innerHTML = "";
    });
    window.addEventListener("pointerdown", () => this.chime.unlock());
    window.addEventListener("keydown", (e) => {
      const target = e.target;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA"))
        return;
      if (e.code === "Space") {
        e.preventDefault();
        togglePause();
      } else if (/^[0-9]$/.test(e.key)) {
        const f = Number(e.key);
        if (f < this.sim.cfg.floorCount)
          this.sim.pressCar(this.selectedCar, f);
      }
    });
    this.chime.enabled = true;
    this.syncPauseUI();
  }
  syncPauseUI() {
    const pauseBtn = required("btn-pause");
    const dot = required("status-dot");
    const pill = required("run-state");
    pauseBtn.textContent = this.sim.running ? "Pause" : "Resume";
    dot.classList.toggle("running", this.sim.running);
    pill.textContent = this.sim.running ? "RUNNING" : "PAUSED";
    pill.classList.toggle("paused", !this.sim.running);
  }
  selectCar(id) {
    if (id < 0 || id >= this.sim.cfg.elevatorCount)
      return;
    this.selectedCar = id;
    this.applySelection();
  }
  applySelection() {
    const accent = carColor(this.selectedCar);
    required("selected-chip").textContent = `Selected: Car ${this.selectedCar}`;
    required("selected-chip").style.color = accent;
    this.cars.forEach((c, i) => {
      c.root.classList.toggle("selected", i === this.selectedCar);
      c.head.classList.toggle("selected", i === this.selectedCar);
      c.shaft.classList.toggle("selected-shaft", i === this.selectedCar);
    });
    this.cabins.forEach((c, i) => c.card.classList.toggle("selected", i === this.selectedCar));
    this.fleet.forEach((f, i) => f.row.classList.toggle("selected", i === this.selectedCar));
  }
  appendLog(ev) {
    const empty = this.logList.querySelector(".log-empty");
    if (empty)
      empty.remove();
    const row = document.createElement("div");
    row.className = "log-entry";
    const colors = {
      call: "#fbbf24",
      assign: "#38bdf8",
      arrive: "#38bdf8",
      service: "#34d399",
      door: "#94a3b8",
      system: "#c084fc"
    };
    row.style.setProperty("--ev-color", colors[ev.kind]);
    const t = document.createElement("span");
    t.className = "log-time";
    t.textContent = formatClock(ev.time, false);
    const msg = document.createElement("span");
    msg.className = "log-msg";
    msg.textContent = ev.message;
    row.append(t, msg);
    const nearBottom = this.logList.scrollHeight - this.logList.scrollTop - this.logList.clientHeight < 60;
    this.logList.appendChild(row);
    while (this.logList.children.length > 140 && this.logList.firstChild) {
      this.logList.removeChild(this.logList.firstChild);
    }
    if (nearBottom)
      this.logList.scrollTop = this.logList.scrollHeight;
  }
  renderFullLog() {
    this.logList.innerHTML = "";
    for (const ev of this.sim.events)
      this.appendLog(ev);
    this.logList.scrollTop = this.logList.scrollHeight;
  }
  render() {
    const F = this.sim.cfg.floorCount;
    const sim = this.sim;
    const clock = formatClock(sim.time);
    if (clock !== this.lastClock) {
      required("sim-clock").textContent = clock;
      this.lastClock = clock;
    }
    for (let i = 0;i < sim.elevators.length; i++) {
      const car = sim.elevators[i];
      const dom = this.cars[i];
      const bottom = `${(car.position / F * 100 + 0.07 / F * 100).toFixed(4)}%`;
      const height = `${(0.89 / F * 100).toFixed(4)}%`;
      if (bottom !== dom.lastBottom) {
        dom.root.style.bottom = bottom;
        dom.lastBottom = bottom;
      }
      if (height !== dom.lastHeight) {
        dom.root.style.height = height;
        dom.lastHeight = height;
      }
      const doorKey = Math.round(car.doorOpen * 200);
      if (doorKey !== dom.lastDoor) {
        const open = doorKey / 200;
        dom.doorL.style.transform = `translate3d(${(-open * 98).toFixed(2)}%, 0, 0)`;
        dom.doorR.style.transform = `translate3d(${(open * 98).toFixed(2)}%, 0, 0)`;
        dom.lastDoor = doorKey;
      }
      const ledText = String(Math.round(car.position));
      if (ledText !== dom.lastLed) {
        dom.led.textContent = ledText;
        dom.lastLed = ledText;
      }
      if (car.direction !== dom.lastDir) {
        dom.dirEl.innerHTML = dirIcon(car.direction);
        dom.lastDir = car.direction;
      }
      const loadText = String(car.passengers.length);
      if (loadText !== dom.lastLoad) {
        dom.load.textContent = loadText;
        dom.lastLoad = loadText;
        dom.paxEl.innerHTML = "";
        const shown = Math.min(car.passengers.length, 10);
        for (let k = 0;k < shown; k++) {
          const fig = document.createElement("span");
          fig.className = "pax-fig";
          dom.paxEl.appendChild(fig);
        }
      }
      const hs = stateLabel(car);
      if (hs !== dom.lastHeadState) {
        dom.headState.textContent = hs;
        dom.lastHeadState = hs;
      }
      const stops = getCandidateStops(car, sim.hallCalls).sort((a, b) => a - b);
      const mKey = stops.join(",");
      if (mKey !== dom.markerKey) {
        dom.markers.innerHTML = "";
        for (const f of stops) {
          const m = document.createElement("div");
          m.className = "target-marker";
          m.style.bottom = `${f / F * 100}%`;
          m.style.height = `${100 / F}%`;
          dom.markers.appendChild(m);
        }
        dom.markerKey = mKey;
      }
    }
    const hallSig = sim.hallCalls.map((h) => `${h.floor}:${h.dir}:${h.passengers.length}:${h.assignedCar}`).join("|");
    if (hallSig !== this.lastHallSig) {
      const activeUp = new Map;
      const activeDown = new Map;
      const countAt = new Array(F).fill(0);
      for (const h of sim.hallCalls) {
        if (h.dir > 0)
          activeUp.set(h.floor, h);
        else
          activeDown.set(h.floor, h);
        countAt[h.floor] += h.passengers.length;
      }
      for (let f = 0;f < F; f++) {
        const u = activeUp.get(f);
        const d = activeDown.get(f);
        const ub = this.upBtns[f];
        const db = this.downBtns[f];
        ub.classList.toggle("active", Boolean(u));
        db.classList.toggle("active", Boolean(d));
        if (u) {
          ub.style.setProperty("--assign-color", u.assignedCar !== null ? carColor(u.assignedCar) : "#fbbf24");
          ub.title = `UP call · ${u.passengers.length} waiting · Car ${u.assignedCar ?? "?"}`;
        } else {
          ub.title = `Call elevator UP at floor ${f}`;
        }
        if (d) {
          db.style.setProperty("--assign-color", d.assignedCar !== null ? carColor(d.assignedCar) : "#fbbf24");
          db.title = `DOWN call · ${d.passengers.length} waiting · Car ${d.assignedCar ?? "?"}`;
        } else {
          db.title = `Call elevator DOWN at floor ${f}`;
        }
        const pill = this.waitPills[f];
        pill.textContent = String(countAt[f]);
        pill.classList.toggle("visible", countAt[f] > 0);
        this.floorLabels[f].classList.toggle("has-call", countAt[f] > 0);
      }
      this.lastHallSig = hallSig;
    }
    for (let i = 0;i < sim.elevators.length; i++) {
      const car = sim.elevators[i];
      const dom = this.cabins[i];
      const callsKey = Array.from(car.carCalls).sort((a, b) => a - b).join(",");
      const sig = `${car.state}|${car.direction}|${Math.round(car.position)}|${car.passengers.length}|${callsKey}`;
      if (sig !== dom.lastSig) {
        dom.pos.textContent = `F${Math.round(car.position)}`;
        dom.state.textContent = stateLabel(car);
        dom.load.textContent = `${car.passengers.length}/${sim.cfg.capacity}`;
        dom.keyBtns.forEach((btn, f) => {
          btn.classList.toggle("lit", car.carCalls.has(f));
        });
        dom.lastSig = sig;
      }
    }
  }
  tick(dtReal) {
    this.render();
    this.slowTimer += dtReal;
    if (this.slowTimer >= 0.2) {
      this.slowTimer = 0;
      this.slowRender();
    }
  }
  slowRender() {
    const sim = this.sim;
    const m = sim.metrics;
    required("m-rides").textContent = String(m.ridesCompleted);
    required("m-wait").textContent = m.waitSamples > 0 ? `${(m.totalWaitTime / m.waitSamples).toFixed(1)}s` : "0.0s";
    required("m-ride").textContent = m.rideSamples > 0 ? `${(m.totalRideTime / m.rideSamples).toFixed(1)}s` : "0.0s";
    required("m-active").textContent = String(sim.hallCalls.length);
    const riding = sim.elevators.reduce((acc, c) => acc + c.passengers.length, 0);
    required("m-pax").textContent = String(riding);
    required("m-dist").textContent = String(Math.round(m.totalDistance));
    const idleCount = sim.elevators.filter((c) => c.state === "IDLE").length;
    required("fleet-summary").textContent = `${idleCount} idle`;
    for (let i = 0;i < sim.elevators.length; i++) {
      const car = sim.elevators[i];
      const dom = this.fleet[i];
      const frac = this.sim.cfg.floorCount > 1 ? car.position / (this.sim.cfg.floorCount - 1) : 0;
      dom.posDot.style.left = `${(frac * 100).toFixed(2)}%`;
      const arrow = car.direction > 0 ? "↑" : car.direction < 0 ? "↓" : "·";
      dom.info.textContent = `${arrow}${Math.round(car.position)} · ${car.passengers.length}p`;
    }
    if (sim.time < this.lastSampleTime) {
      this.lastSampleTime = sim.time;
      this.lastSampleRides = m.ridesCompleted;
      this.history = [];
    }
    if (sim.time - this.lastSampleTime >= 1) {
      this.history.push(m.ridesCompleted - this.lastSampleRides);
      if (this.history.length > 60)
        this.history.shift();
      this.lastSampleTime = sim.time;
      this.lastSampleRides = m.ridesCompleted;
      this.drawChart();
    }
  }
  drawChart() {
    const canvas = this.canvas;
    const ctx = canvas.getContext("2d");
    if (!ctx)
      return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(10, Math.floor(canvas.clientWidth * dpr));
    const h = Math.max(10, Math.floor(canvas.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    ctx.clearRect(0, 0, w, h);
    ctx.strokeStyle = "rgba(148, 163, 184, 0.12)";
    ctx.lineWidth = 1;
    for (const yFrac of [0.3, 0.95]) {
      ctx.beginPath();
      ctx.moveTo(0, h * yFrac);
      ctx.lineTo(w, h * yFrac);
      ctx.stroke();
    }
    const data = this.history;
    if (data.length === 0)
      return;
    const max = Math.max(4, ...data);
    const stepX = data.length > 1 ? w / (Math.min(60, Math.max(30, data.length)) - 1) : w;
    const startX = data.length > 1 ? w - (data.length - 1) * stepX : 0;
    ctx.beginPath();
    data.forEach((v, idx) => {
      const x = startX + idx * stepX;
      const y = h * 0.92 - v / max * h * 0.78;
      if (idx === 0)
        ctx.moveTo(x, y);
      else
        ctx.lineTo(x, y);
    });
    ctx.strokeStyle = "#38bdf8";
    ctx.lineWidth = 1.8 * dpr;
    ctx.lineJoin = "round";
    ctx.stroke();
    ctx.lineTo(startX + (data.length - 1) * stepX, h);
    ctx.lineTo(startX, h);
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, "rgba(56, 189, 248, 0.3)");
    grad.addColorStop(1, "rgba(56, 189, 248, 0.0)");
    ctx.fillStyle = grad;
    ctx.fill();
  }
}

// script.ts
var cfg = resolveConfig();
var sim = new Simulation(cfg);
var chime = new ChimePlayer;
var ui = new SimulatorUI(sim, chime);
window.__elevatorSim = sim;
var last = performance.now();
function frame(now) {
  const dt = (now - last) / 1000;
  last = now;
  sim.update(dt);
  ui.tick(dt);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
