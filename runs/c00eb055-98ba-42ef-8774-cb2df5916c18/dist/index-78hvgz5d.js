// config.ts
var NUM_FLOORS = 10;
var NUM_ELEVATORS = 4;
var CONFIG = {
  maxSpeed: 1.7,
  accel: 1.1,
  doorTime: 0.9,
  dwellTime: 2.6,
  transferTime: 0.45,
  capacity: 8,
  maxWaitingPerFloor: 14,
  parkDelay: 10,
  loadPenalty: 2.2,
  reassignMargin: 4,
  dispatchInterval: 0.5,
  logSize: 60
};
var floorLabel = (f) => String(f);

// sim.ts
var clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
var callKey = (floor, dir) => `${floor}:${dir}`;
var TOP = NUM_FLOORS - 1;

class Elevator {
  id;
  pos = 0;
  vel = 0;
  dir = 0;
  state = "idle";
  door = 0;
  dwell = 0;
  xfer = 0;
  idleFor = 0;
  park = null;
  target = null;
  closeReq = false;
  carCalls = new Array(NUM_FLOORS).fill(false);
  riders = [];
  stats = { stops: 0, distance: 0, busyTime: 0, delivered: 0 };
  constructor(id) {
    this.id = id;
  }
  get floor() {
    return Math.round(this.pos);
  }
  get stationary() {
    return Math.abs(this.vel) < 0.000001 && Math.abs(this.pos - Math.round(this.pos)) < 0.001;
  }
  get shownDir() {
    if (this.dir !== 0)
      return this.dir;
    return Math.abs(this.vel) > 0.001 ? Math.sign(this.vel) : 0;
  }
}

class Simulation {
  time = 0;
  elevators = [];
  hallCalls = new Map;
  waiting = [];
  stats = {
    spawned: 0,
    delivered: 0,
    callsServed: 0,
    turnedAway: 0,
    waitSamples: [],
    tripSamples: [],
    deliveries: [],
    maxWait: 0
  };
  history = [];
  onLog = () => {};
  nextPid = 1;
  dispatchTimer = 0;
  sampleTimer = 0;
  constructor() {
    for (let i = 0;i < NUM_ELEVATORS; i++) {
      const e = new Elevator(i);
      e.pos = this.homeFloor(i);
      this.elevators.push(e);
    }
    for (let f = 0;f < NUM_FLOORS; f++)
      this.waiting.push([]);
  }
  update(dt) {
    this.time += dt;
    for (const e of this.elevators) {
      this.stepElevator(e, dt);
      if (e.state !== "idle")
        e.stats.busyTime += dt;
    }
    this.dispatchTimer += dt;
    if (this.dispatchTimer >= CONFIG.dispatchInterval) {
      this.dispatchTimer = 0;
      this.ensureCalls();
      this.dispatch();
    }
    this.sampleTimer += dt;
    if (this.sampleTimer >= 1) {
      this.sampleTimer -= 1;
      this.history.push(this.queuedCount());
      if (this.history.length > 90)
        this.history.shift();
    }
  }
  pressHall(floor, dir) {
    if (floor === TOP && dir === 1 || floor === 0 && dir === -1)
      return;
    const key = callKey(floor, dir);
    if (this.hallCalls.has(key))
      return;
    if (this.catchOpenCar(floor, dir))
      return;
    this.hallCalls.set(key, { floor, dir, since: this.time, assigned: null });
    this.dispatch();
    const c = this.hallCalls.get(key);
    this.log(`Call ${dir > 0 ? "▲" : "▼"} at floor ${floor} → Car ${c?.assigned ?? "?"}`, "call");
  }
  pressCar(carId, floor) {
    const e = this.elevators[carId];
    if (!e || floor < 0 || floor > TOP)
      return;
    if (e.stationary && e.floor === floor) {
      if (e.state === "open")
        e.dwell = Math.max(e.dwell, CONFIG.dwellTime * 0.6);
      else if (e.state === "opening")
        return;
      else if (e.state === "closing")
        e.state = "opening";
      else
        e.carCalls[floor] = true;
      return;
    }
    if (!e.carCalls[floor])
      this.log(`Car ${carId} ← button ${floor}`, "car");
    e.carCalls[floor] = true;
  }
  pressDoor(carId, action) {
    const e = this.elevators[carId];
    if (!e || !e.stationary)
      return;
    if (action === "open") {
      if (e.state === "open")
        e.dwell = Math.min(e.dwell + 3, 12);
      else if (e.state === "closing")
        e.state = "opening";
      else if (e.state === "idle") {
        e.state = "opening";
        e.xfer = 0.15;
        e.dwell = CONFIG.dwellTime;
      }
    } else if (e.state === "open") {
      e.closeReq = true;
    }
  }
  spawnPassenger(origin, dest) {
    if (origin === dest)
      return;
    if (this.waiting[origin].length >= CONFIG.maxWaitingPerFloor) {
      this.stats.turnedAway++;
      return;
    }
    const dir = dest > origin ? 1 : -1;
    this.waiting[origin].push({ id: this.nextPid++, origin, dest, dir, spawnedAt: this.time });
    this.stats.spawned++;
    this.pressHall(origin, dir);
  }
  homeFloor(id) {
    return NUM_ELEVATORS > 1 ? Math.round(id * TOP / (NUM_ELEVATORS - 1)) : 0;
  }
  queuedCount() {
    let n = 0;
    for (const q of this.waiting)
      n += q.length;
    return n;
  }
  stepElevator(e, dt) {
    switch (e.state) {
      case "opening":
        e.door = Math.min(1, e.door + dt / CONFIG.doorTime);
        if (e.door >= 1) {
          e.state = "open";
          e.dwell = Math.max(e.dwell, CONFIG.dwellTime);
        }
        break;
      case "open":
        this.stepOpen(e, dt);
        break;
      case "closing":
        e.door = Math.max(0, e.door - dt / CONFIG.doorTime);
        if (e.door <= 0)
          e.state = "idle";
        break;
      default:
        this.stepDriving(e, dt);
    }
  }
  stepOpen(e, dt) {
    const f = e.floor;
    if (e.carCalls[f]) {
      e.carCalls[f] = false;
      e.dwell = Math.max(e.dwell, 1.5);
    }
    if (e.dir !== 0 && e.riders.length < CONFIG.capacity && this.hallCalls.has(callKey(f, e.dir))) {
      this.clearCall(f, e.dir);
      e.dwell = Math.max(e.dwell, 1.5);
    }
    e.xfer -= dt;
    let busy = false;
    const alight = e.riders.findIndex((p) => p.dest === f);
    if (alight >= 0) {
      busy = true;
      if (e.xfer <= 0) {
        const [p] = e.riders.splice(alight, 1);
        this.stats.delivered++;
        this.stats.deliveries.push(this.time);
        this.stats.tripSamples.push(this.time - p.spawnedAt);
        if (this.stats.tripSamples.length > 40)
          this.stats.tripSamples.shift();
        e.stats.delivered++;
        e.xfer = CONFIG.transferTime;
        e.dwell = Math.max(e.dwell, 1.2);
      }
    } else if (this.canBoard(e)) {
      busy = true;
      if (e.xfer <= 0) {
        this.boardOne(e);
        e.xfer = CONFIG.transferTime;
        e.dwell = Math.max(e.dwell, 1.2);
      }
    }
    if (busy)
      e.dwell = Math.max(e.dwell, 0.8);
    if (e.closeReq) {
      e.closeReq = false;
      if (!busy)
        e.dwell = 0;
    }
    e.dwell -= dt;
    if (e.dwell <= 0 && !busy)
      e.state = "closing";
  }
  canBoard(e) {
    if (e.riders.length >= CONFIG.capacity)
      return false;
    return this.waiting[e.floor].some((p) => e.dir === 0 || p.dir === e.dir);
  }
  boardOne(e) {
    const f = e.floor;
    const q = this.waiting[f];
    const i = q.findIndex((p) => e.dir === 0 || p.dir === e.dir);
    if (i < 0)
      return;
    const [p] = q.splice(i, 1);
    if (e.dir === 0)
      e.dir = p.dir;
    e.riders.push(p);
    e.carCalls[p.dest] = true;
    if (!q.some((x) => x.dir === p.dir))
      this.clearCall(f, p.dir);
  }
  clearCall(floor, dir) {
    const key = callKey(floor, dir);
    const c = this.hallCalls.get(key);
    if (!c)
      return;
    this.hallCalls.delete(key);
    const wait = this.time - c.since;
    this.stats.callsServed++;
    this.stats.waitSamples.push(wait);
    if (this.stats.waitSamples.length > 40)
      this.stats.waitSamples.shift();
    this.stats.maxWait = Math.max(this.stats.maxWait, wait);
  }
  stopsOf(e, exclude) {
    const s = [];
    for (let f = 0;f < NUM_FLOORS; f++)
      if (e.carCalls[f])
        s.push({ floor: f, hdir: 0 });
    for (const c of this.hallCalls.values()) {
      if (c.assigned === e.id && c !== exclude)
        s.push({ floor: c.floor, hdir: c.dir });
    }
    return s;
  }
  catchOpenCar(floor, dir) {
    for (const e of this.elevators) {
      if (!e.stationary || e.floor !== floor)
        continue;
      if (e.riders.length >= CONFIG.capacity)
        continue;
      if (e.state !== "open" && e.state !== "opening" && e.state !== "closing")
        continue;
      if (e.dir !== 0 && e.dir !== dir)
        continue;
      if (e.dir === 0)
        e.dir = dir;
      if (e.state === "closing")
        e.state = "opening";
      e.dwell = Math.max(e.dwell, 1.5);
      return true;
    }
    return false;
  }
  tryServe(e) {
    const f = e.floor;
    const up = this.hallCalls.get(callKey(f, 1));
    const down = this.hallCalls.get(callKey(f, -1));
    const mineUp = up && up.assigned === e.id ? up : undefined;
    const mineDown = down && down.assigned === e.id ? down : undefined;
    const car = e.carCalls[f];
    if (!car && !mineUp && !mineDown)
      return false;
    const stops = this.stopsOf(e);
    const ahead = (d) => d !== 0 && stops.some((s) => d * (s.floor - f) > 0);
    const mine = (d) => d === 1 ? mineUp : d === -1 ? mineDown : undefined;
    let served;
    if (e.dir !== 0 && mine(e.dir)) {
      served = mine(e.dir);
    } else if ((mineUp || mineDown) && (e.dir === 0 || !ahead(e.dir))) {
      let d;
      if (mineUp && mineDown) {
        d = ahead(1) && !ahead(-1) ? 1 : ahead(-1) && !ahead(1) ? -1 : mineUp.since <= mineDown.since ? 1 : -1;
      } else
        d = mineUp ? 1 : -1;
      e.dir = d;
      served = mine(d);
    } else if (!car) {
      return false;
    }
    if (car)
      e.carCalls[f] = false;
    if (served)
      this.clearCall(served.floor, served.dir);
    if (!served && !ahead(e.dir))
      e.dir = 0;
    e.state = "opening";
    e.xfer = 0.15;
    e.dwell = CONFIG.dwellTime;
    e.closeReq = false;
    e.stats.stops++;
    this.log(`Car ${e.id} stops at ${f}`, "arrive");
    return true;
  }
  brakeFloor(e, dir) {
    const brake = e.vel * e.vel / (2 * CONFIG.accel);
    return dir > 0 ? Math.min(TOP, Math.ceil(e.pos + brake - 0.0001)) : Math.max(0, Math.floor(e.pos - brake + 0.0001));
  }
  stepDriving(e, dt) {
    const moving = Math.abs(e.vel) > 0.000001;
    if (!moving) {
      e.pos = Math.round(e.pos);
      if (this.tryServe(e))
        return;
    }
    const stops = this.stopsOf(e);
    let target = null;
    if (stops.length > 0) {
      e.idleFor = 0;
      e.park = null;
      if (!moving) {
        const ahead = (d) => d !== 0 && stops.some((s) => d * (s.floor - e.pos) > 0.001);
        if (e.dir === 0 || !ahead(e.dir)) {
          if (e.dir !== 0 && ahead(-e.dir))
            e.dir = -e.dir;
          else if (e.dir === 0 && (ahead(1) || ahead(-1))) {
            let best = Infinity;
            for (const s of stops) {
              const d = Math.abs(s.floor - e.pos);
              if (d > 0.001 && d < best) {
                best = d;
                e.dir = s.floor > e.pos ? 1 : -1;
              }
            }
          } else if (!ahead(1) && !ahead(-1)) {
            e.dir = 0;
            this.tryServe(e);
            return;
          }
        }
      }
      const dir = moving ? Math.sign(e.vel) : e.dir;
      if (dir !== 0) {
        e.dir = dir;
        const brake = moving ? e.vel * e.vel / (2 * CONFIG.accel) : 0;
        const ahead = stops.filter((s) => dir * (s.floor - e.pos) > 0.001);
        if (ahead.length === 0) {
          target = this.brakeFloor(e, dir);
        } else {
          let far = -Infinity;
          for (const s of ahead)
            far = Math.max(far, dir * s.floor);
          let best = Infinity;
          for (const s of ahead) {
            const servable = s.hdir === 0 || s.hdir === dir || dir * s.floor === far;
            const dist = dir * (s.floor - e.pos);
            if (servable && dist >= brake - 0.03 && dist < best) {
              best = dist;
              target = s.floor;
            }
          }
          if (target === null)
            target = this.brakeFloor(e, dir);
        }
      }
    } else if (moving) {
      target = this.brakeFloor(e, Math.sign(e.vel));
    } else {
      e.dir = 0;
      e.idleFor += dt;
      if (e.park === null && e.idleFor > CONFIG.parkDelay) {
        const h = this.homeFloor(e.id);
        if (e.floor !== h)
          e.park = h;
      }
      if (e.park !== null) {
        if (e.floor === e.park)
          e.park = null;
        else
          target = e.park;
      }
    }
    if (target === null) {
      e.vel = 0;
      e.state = "idle";
      e.target = null;
      return;
    }
    const d = target - e.pos;
    const sgn = d >= 0 ? 1 : -1;
    const dist = Math.abs(d);
    const vdes = sgn * Math.min(CONFIG.maxSpeed, Math.sqrt(2 * CONFIG.accel * 0.9 * dist));
    const maxdv = CONFIG.accel * dt;
    e.vel += clamp(vdes - e.vel, -maxdv, maxdv);
    const np = e.pos + e.vel * dt;
    if ((target - np) * sgn <= 0.0004 || dist < 0.01 && Math.abs(e.vel) < 0.1) {
      e.stats.distance += dist;
      e.pos = target;
      e.vel = 0;
    } else {
      e.stats.distance += Math.abs(np - e.pos);
      e.pos = np;
    }
    e.target = target;
    e.state = Math.abs(e.vel) > 0.000001 ? "moving" : "idle";
  }
  ensureCalls() {
    for (let f = 0;f < NUM_FLOORS; f++) {
      const q = this.waiting[f];
      if (q.length === 0)
        continue;
      for (const d of [1, -1]) {
        if (this.hallCalls.has(callKey(f, d)) || !q.some((p) => p.dir === d))
          continue;
        this.pressHall(f, d);
      }
    }
  }
  dispatch() {
    const calls = [...this.hallCalls.values()].sort((a, b) => a.since - b.since);
    for (const call of calls) {
      let best = -1;
      let bestCost = Infinity;
      const costs = [];
      for (const e of this.elevators) {
        const c = this.cost(e, call);
        costs[e.id] = c;
        if (c < bestCost - 1e-9) {
          bestCost = c;
          best = e.id;
        }
      }
      if (call.assigned === null) {
        call.assigned = best;
        continue;
      }
      const cur = this.elevators[call.assigned];
      if (cur.target === call.floor && Math.abs(cur.vel) > 0.001)
        continue;
      if (best !== call.assigned && bestCost < costs[call.assigned] - CONFIG.reassignMargin)
        call.assigned = best;
    }
  }
  cost(e, call) {
    const stops = this.stopsOf(e, call);
    const probe = { floor: call.floor, hdir: call.dir };
    let c = this.eta(e, [...stops, probe], probe);
    c += stops.length * CONFIG.loadPenalty;
    c += e.riders.length >= CONFIG.capacity ? 25 : e.riders.length * 0.4;
    return c;
  }
  travelTime(d) {
    const v = CONFIG.maxSpeed;
    const a = CONFIG.accel;
    return d <= v * v / a ? 2 * Math.sqrt(d / a) : d / v + v / a;
  }
  eta(e, stops, probe) {
    const stopTime = CONFIG.doorTime * 2 + CONFIG.dwellTime * 0.8;
    let pos = e.pos;
    let t = 0;
    let dir = e.dir;
    if (Math.abs(e.vel) > 0.001) {
      const s = Math.sign(e.vel);
      pos = this.brakeFloor(e, s);
      t += Math.abs(e.vel) / CONFIG.accel;
      dir = s;
    } else if (e.state === "open")
      t += Math.max(0, e.dwell) + CONFIG.doorTime;
    else if (e.state === "opening")
      t += (1 - e.door) * CONFIG.doorTime + e.dwell + CONFIG.doorTime;
    else if (e.state === "closing")
      t += e.door * CONFIG.doorTime;
    let remaining = stops.slice();
    if (dir === 0) {
      let bd = Infinity;
      for (const s of remaining) {
        const d = Math.abs(s.floor - pos);
        if (d < bd) {
          bd = d;
          dir = s.floor >= pos ? 1 : -1;
        }
      }
    }
    for (let guard = 0;guard < 80 && remaining.length > 0; guard++) {
      const ahead = remaining.filter((s) => dir * (s.floor - pos) >= -0.000001);
      if (ahead.length === 0) {
        dir = -dir;
        continue;
      }
      let far = -Infinity;
      for (const s of ahead)
        far = Math.max(far, dir * s.floor);
      let pick = null;
      let pickDist = Infinity;
      for (const s of ahead) {
        const servable = s.hdir === 0 || s.hdir === dir || dir * s.floor === far;
        const dist = dir * (s.floor - pos);
        if (servable && dist < pickDist) {
          pick = s;
          pickDist = dist;
        }
      }
      if (!pick)
        break;
      t += this.travelTime(pickDist);
      pos = pick.floor;
      const turnaround = pick.hdir === -dir;
      const served = (s) => s.floor === pos && (s.hdir === 0 || s.hdir === dir || turnaround);
      if (served(probe))
        return t;
      remaining = remaining.filter((s) => !served(s));
      if (turnaround)
        dir = -dir;
      t += stopTime;
    }
    return t + 1000;
  }
  log(msg, kind) {
    this.onLog(this.time, msg, kind);
  }
}

// traffic.ts
class Traffic {
  pattern = "mixed";
  perMinute = 8;
  timer = 0;
  constructor() {
    this.timer = this.nextGap();
  }
  get rate() {
    return this.perMinute;
  }
  setRate(perMinute) {
    this.perMinute = perMinute;
    this.timer = this.nextGap();
  }
  update(sim, dt) {
    if (this.perMinute <= 0)
      return;
    this.timer -= dt;
    let guard = 0;
    while (this.timer <= 0 && guard++ < 20) {
      this.spawn(sim);
      this.timer += this.nextGap();
    }
  }
  spawn(sim) {
    const top = NUM_FLOORS - 1;
    const other = (not) => {
      let f = Math.floor(Math.random() * NUM_FLOORS);
      if (f === not)
        f = (f + 1 + Math.floor(Math.random() * (NUM_FLOORS - 1))) % NUM_FLOORS;
      return f;
    };
    const above0 = () => 1 + Math.floor(Math.random() * top);
    let origin;
    let dest;
    const r = Math.random();
    switch (this.pattern) {
      case "upPeak":
        if (r < 0.8) {
          origin = 0;
          dest = above0();
        } else {
          origin = other(-1);
          dest = other(origin);
        }
        break;
      case "downPeak":
        if (r < 0.8) {
          origin = above0();
          dest = 0;
        } else {
          origin = other(-1);
          dest = other(origin);
        }
        break;
      case "interfloor":
        origin = 1 + Math.floor(Math.random() * Math.max(1, top));
        dest = 1 + Math.floor(Math.random() * Math.max(1, top));
        if (origin === dest)
          dest = dest === top ? 1 : dest + 1;
        break;
      default:
        if (r < 0.4) {
          origin = 0;
          dest = above0();
        } else if (r < 0.7) {
          origin = above0();
          dest = 0;
        } else {
          origin = other(-1);
          dest = other(origin);
        }
    }
    sim.spawnPassenger(origin, dest);
  }
  nextGap() {
    if (this.perMinute <= 0)
      return 1;
    return -Math.log(1 - Math.random()) / (this.perMinute / 60);
  }
}

// ui.ts
function el(tag, cls = "", text) {
  const n = document.createElement(tag);
  if (cls)
    n.className = cls;
  if (text !== undefined)
    n.textContent = text;
  return n;
}
var ARROW = { 1: "▲", [-1]: "▼", 0: "" };
function setText(n, v) {
  if (n.textContent !== v)
    n.textContent = v;
}
function setStyle(n, key, v) {
  if (n.style[key] !== v)
    n.style[key] = v;
}

class View {
  buildingEl;
  carsEl;
  metricsEl;
  logEl;
  handlers;
  cars = [];
  floors = [];
  metricsEls = {};
  spark;
  lastMetrics = 0;
  lastHistoryLen = -1;
  constructor(buildingEl, carsEl, metricsEl, logEl, handlers) {
    this.buildingEl = buildingEl;
    this.carsEl = carsEl;
    this.metricsEl = metricsEl;
    this.logEl = logEl;
    this.handlers = handlers;
    this.buildBuilding();
    this.buildCarPanels();
    this.buildMetrics();
  }
  resetLog() {
    this.logEl.textContent = "";
    this.lastHistoryLen = -1;
    this.lastMetrics = 0;
  }
  addLog(time, msg, kind) {
    const li = el("li", `log-${kind}`);
    const t = el("time", "", fmtClock(time));
    li.append(t, document.createTextNode(msg));
    this.logEl.prepend(li);
    while (this.logEl.childElementCount > CONFIG.logSize)
      this.logEl.lastElementChild?.remove();
  }
  buildBuilding() {
    const root = this.buildingEl;
    root.textContent = "";
    root.style.setProperty("--floors", String(NUM_FLOORS));
    root.style.setProperty("--cars", String(NUM_ELEVATORS));
    const head = el("div", "b-row b-head");
    head.append(el("div", "b-corner", "Floor calls"));
    const heads = el("div", "shaft-grid");
    for (let i = 0;i < NUM_ELEVATORS; i++) {
      const h = el("div", "car-head");
      const name = el("span", "car-name", `Car ${i}`);
      const lcd = el("span", "lcd mini");
      const arrow = el("i", "arrow");
      const fl = el("b", "", "0");
      lcd.append(arrow, fl);
      h.append(name, lcd);
      heads.append(h);
      this.cars[i] = {
        headFloor: fl,
        headArrow: arrow
      };
    }
    head.append(heads);
    root.append(head);
    const body = el("div", "b-row b-body");
    const floorsCol = el("div", "floors-col");
    for (let f = NUM_FLOORS - 1;f >= 0; f--) {
      const row = el("div", "floor-row");
      const lab = el("div", "floor-label");
      lab.append(el("b", "", floorLabel(f)), el("small", "", f === 0 ? "lobby" : f === NUM_FLOORS - 1 ? "top" : ""));
      const btns = el("div", "hall-btns");
      const fv = { queue: el("div", "queue"), queueKey: "" };
      if (f < NUM_FLOORS - 1) {
        const b = el("button", "hall-btn up");
        b.type = "button";
        b.title = `Call an elevator up from floor ${f}`;
        b.setAttribute("aria-label", `Call up from floor ${f}`);
        const tag = el("span", "tag");
        b.append(el("span", "glyph", "▲"), tag);
        b.addEventListener("click", () => this.handlers.onHall(f, 1));
        fv.up = b;
        fv.upTag = tag;
        btns.append(b);
      } else
        btns.append(el("span", "hall-spacer"));
      if (f > 0) {
        const b = el("button", "hall-btn down");
        b.type = "button";
        b.title = `Call an elevator down from floor ${f}`;
        b.setAttribute("aria-label", `Call down from floor ${f}`);
        const tag = el("span", "tag");
        b.append(el("span", "glyph", "▼"), tag);
        b.addEventListener("click", () => this.handlers.onHall(f, -1));
        fv.down = b;
        fv.downTag = tag;
        btns.append(b);
      } else
        btns.append(el("span", "hall-spacer"));
      row.append(lab, btns, fv.queue);
      floorsCol.append(row);
      this.floors[f] = fv;
    }
    const shafts = el("div", "shaft-grid shafts");
    for (let i = 0;i < NUM_ELEVATORS; i++) {
      const shaft = el("div", "shaft");
      const markers = [];
      for (let f = 0;f < NUM_FLOORS; f++) {
        const m = el("i", "marker");
        m.style.bottom = `calc(${f} * var(--floor-h) + var(--floor-h) / 2 - 3px)`;
        shaft.append(m);
        markers[f] = m;
      }
      const cab = el("div", "cab");
      const frame = el("div", "cab-body");
      const cabArrow = el("div", "cab-arrow");
      const riders = el("div", "cab-riders");
      const doorL = el("div", "door l");
      const doorR = el("div", "door r");
      frame.append(riders, doorL, doorR, cabArrow);
      cab.append(frame);
      shaft.append(cab);
      shafts.append(shaft);
      Object.assign(this.cars[i], { cab, doorL, doorR, riders, cabArrow, markers, riderCount: -1 });
    }
    body.append(floorsCol, shafts);
    root.append(body);
  }
  buildCarPanels() {
    this.carsEl.textContent = "";
    for (let i = 0;i < NUM_ELEVATORS; i++) {
      const panel = el("div", "car-panel");
      const top = el("div", "cp-top");
      const title = el("div", "cp-title", `Car ${i}`);
      const lcd = el("div", "lcd");
      const arrow = el("i", "arrow");
      const fl = el("b", "", "0");
      lcd.append(arrow, fl);
      top.append(title, lcd);
      const status = el("div", "cp-status", "Idle");
      const loadWrap = el("div", "cp-load");
      const load = el("span", "", `0/${CONFIG.capacity}`);
      const bar = el("div", "bar");
      const fill = el("i");
      bar.append(fill);
      const util = el("span", "util", "0%");
      loadWrap.append(el("span", "dim", "load"), bar, load, el("span", "dim", "busy"), util);
      const keys = el("div", "keypad");
      const kb = [];
      for (let f = 0;f < NUM_FLOORS; f++) {
        const b = el("button", "key", floorLabel(f));
        b.type = "button";
        b.title = `Car ${i}: go to floor ${f}`;
        b.setAttribute("aria-label", `Car ${i} go to floor ${f}`);
        b.addEventListener("click", () => this.handlers.onCar(i, f));
        keys.append(b);
        kb[f] = b;
      }
      const doors = el("div", "door-btns");
      const open = el("button", "btn small", "◀ ▶ Open");
      open.type = "button";
      open.addEventListener("click", () => this.handlers.onDoor(i, "open"));
      const close = el("button", "btn small", "▶ ◀ Close");
      close.type = "button";
      close.addEventListener("click", () => this.handlers.onDoor(i, "close"));
      doors.append(open, close);
      panel.append(top, status, loadWrap, keys, doors);
      this.carsEl.append(panel);
      Object.assign(this.cars[i], {
        panel,
        lcdFloor: fl,
        lcdArrow: arrow,
        status,
        load,
        loadBar: fill,
        util,
        keys: kb
      });
    }
  }
  buildMetrics() {
    const m = this.metricsEl;
    m.textContent = "";
    const grid = el("div", "metric-grid");
    const defs = [
      ["time", "Sim time"],
      ["waiting", "Waiting now"],
      ["calls", "Open calls"],
      ["avgWait", "Avg wait"],
      ["longest", "Longest wait now"],
      ["avgTrip", "Avg trip"],
      ["delivered", "Delivered"],
      ["thru", "Per minute"]
    ];
    for (const [key, label] of defs) {
      const c = el("div", "metric");
      const v = el("b", "", "–");
      c.append(el("span", "", label), v);
      grid.append(c);
      this.metricsEls[key] = v;
    }
    this.spark = el("canvas", "spark");
    this.spark.width = 400;
    this.spark.height = 70;
    const cap = el("div", "spark-cap", "People waiting in lobbies (last 90 s)");
    m.append(grid, cap, this.spark);
  }
  render(sim) {
    for (const e of sim.elevators)
      this.renderCar(sim, e);
    this.renderFloors(sim);
    const now = performance.now();
    if (now - this.lastMetrics > 250) {
      this.lastMetrics = now;
      this.renderMetrics(sim);
    }
  }
  renderCar(sim, e) {
    const v = this.cars[e.id];
    setStyle(v.cab, "transform", `translateY(${(-e.pos * 100).toFixed(3)}%)`);
    setStyle(v.doorL, "transform", `translateX(${(-e.door * 100).toFixed(2)}%)`);
    setStyle(v.doorR, "transform", `translateX(${(e.door * 100).toFixed(2)}%)`);
    const dir = e.shownDir;
    const floor = String(Math.round(e.pos));
    setText(v.headFloor, floor);
    setText(v.lcdFloor, floor);
    setText(v.headArrow, ARROW[dir]);
    setText(v.lcdArrow, ARROW[dir]);
    setText(v.cabArrow, ARROW[dir]);
    const cls = `cab state-${e.state}${e.riders.length ? " loaded" : ""}${e.riders.length >= CONFIG.capacity ? " full" : ""}`;
    if (v.cab.className !== cls)
      v.cab.className = cls;
    if (v.riderCount !== e.riders.length) {
      v.riderCount = e.riders.length;
      v.riders.textContent = "";
      for (const p of e.riders) {
        const d = el("i", p.dir > 0 ? "p up" : "p down");
        v.riders.append(d);
      }
    }
    let status;
    switch (e.state) {
      case "opening":
        status = `Doors opening · floor ${e.floor}`;
        break;
      case "open":
        status = `Doors open · floor ${e.floor}`;
        break;
      case "closing":
        status = `Doors closing · floor ${e.floor}`;
        break;
      case "moving":
        status = `${ARROW[dir]} Heading to ${e.target ?? "?"}${e.park !== null && e.target === e.park ? " (parking)" : ""}`;
        break;
      default:
        status = e.idleFor > 0.5 ? `Idle at ${e.floor}` : `Ready at ${e.floor}`;
    }
    setText(v.status, status);
    const pcls = `car-panel state-${e.state}`;
    if (v.panel.className !== pcls)
      v.panel.className = pcls;
    setText(v.load, `${e.riders.length}/${CONFIG.capacity}`);
    setStyle(v.loadBar, "width", `${100 * e.riders.length / CONFIG.capacity}%`);
    setText(v.util, `${sim.time > 1 ? Math.round(100 * e.stats.busyTime / sim.time) : 0}%`);
    for (let f = 0;f < NUM_FLOORS; f++) {
      const lit = e.carCalls[f];
      const here = e.stationary && e.floor === f && e.state !== "idle";
      const k = v.keys[f];
      const kc = `key${lit ? " lit" : ""}${here ? " here" : ""}`;
      if (k.className !== kc)
        k.className = kc;
      let mc = "marker";
      if (lit)
        mc += " car";
      else if (this.assignedStop(sim, e.id, f))
        mc += " hall";
      const m = v.markers[f];
      if (m.className !== mc)
        m.className = mc;
    }
  }
  assignedStop(sim, id, f) {
    const u = sim.hallCalls.get(callKey(f, 1));
    const d = sim.hallCalls.get(callKey(f, -1));
    return u?.assigned === id || d?.assigned === id;
  }
  renderFloors(sim) {
    for (let f = 0;f < NUM_FLOORS; f++) {
      const fv = this.floors[f];
      const up = sim.hallCalls.get(callKey(f, 1));
      const down = sim.hallCalls.get(callKey(f, -1));
      if (fv.up && fv.upTag)
        this.paintHall(fv.up, fv.upTag, up?.assigned, up !== undefined);
      if (fv.down && fv.downTag)
        this.paintHall(fv.down, fv.downTag, down?.assigned, down !== undefined);
      const q = sim.waiting[f];
      let ups = 0;
      for (const p of q)
        if (p.dir > 0)
          ups++;
      const key = `${ups}/${q.length - ups}`;
      if (key !== fv.queueKey) {
        fv.queueKey = key;
        fv.queue.textContent = "";
        const downs = q.length - ups;
        const dots = (n, cls) => {
          for (let i = 0;i < Math.min(n, 6); i++)
            fv.queue.append(el("i", `p ${cls}`));
          if (n > 6)
            fv.queue.append(el("small", "", `+${n - 6}`));
        };
        dots(ups, "up");
        dots(downs, "down");
      }
    }
  }
  paintHall(btn, tag, assigned, lit) {
    const cls = `hall-btn ${btn.classList.contains("up") ? "up" : "down"}${lit ? " lit" : ""}`;
    if (btn.className !== cls)
      btn.className = cls;
    setText(tag, lit && assigned !== null && assigned !== undefined ? String(assigned) : "");
  }
  renderMetrics(sim) {
    const s = sim.stats;
    const avg = (a) => a.length ? `${(a.reduce((x, y) => x + y, 0) / a.length).toFixed(1)} s` : "–";
    let longest = 0;
    for (const c of sim.hallCalls.values())
      longest = Math.max(longest, sim.time - c.since);
    const recent = s.deliveries.filter((t) => sim.time - t <= 60).length;
    while (s.deliveries.length > 0 && sim.time - s.deliveries[0] > 60)
      s.deliveries.shift();
    const scale = Math.max(0.15, Math.min(60, sim.time) / 60);
    const m = this.metricsEls;
    setText(m.time, fmtClock(sim.time));
    setText(m.waiting, String(sim.queuedCount()));
    setText(m.calls, String(sim.hallCalls.size));
    setText(m.avgWait, avg(s.waitSamples));
    setText(m.longest, longest > 0 ? `${longest.toFixed(0)} s` : "–");
    setText(m.avgTrip, avg(s.tripSamples));
    setText(m.delivered, `${s.delivered}${s.turnedAway ? ` (+${s.turnedAway} left)` : ""}`);
    setText(m.thru, (recent / scale).toFixed(0));
    if (sim.history.length !== this.lastHistoryLen) {
      this.lastHistoryLen = sim.history.length;
      this.drawSpark(sim.history);
    }
  }
  drawSpark(h) {
    const c = this.spark;
    const ctx = c.getContext("2d");
    if (!ctx)
      return;
    const w = c.width;
    const hgt = c.height;
    ctx.clearRect(0, 0, w, hgt);
    const max = Math.max(6, ...h);
    ctx.strokeStyle = "rgba(138,151,194,0.25)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 1;i < 3; i++) {
      const y = Math.round(hgt * i / 3) + 0.5;
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
    }
    ctx.stroke();
    if (h.length < 2)
      return;
    const step = w / 89;
    const x0 = w - (h.length - 1) * step;
    const pts = h.map((v, i) => [x0 + i * step, hgt - 4 - v / max * (hgt - 10)]);
    ctx.beginPath();
    ctx.moveTo(pts[0][0], hgt);
    for (const [x, y] of pts)
      ctx.lineTo(x, y);
    ctx.lineTo(pts[pts.length - 1][0], hgt);
    ctx.closePath();
    ctx.fillStyle = "rgba(53,224,192,0.18)";
    ctx.fill();
    ctx.beginPath();
    pts.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
    ctx.strokeStyle = "#35e0c0";
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = "#8a97c2";
    ctx.font = "11px ui-monospace, monospace";
    ctx.fillText(`peak ${max}`, 6, 12);
  }
}
function fmtClock(t) {
  const s = Math.floor(t);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

// script.ts
var $ = (id) => {
  const n = document.getElementById(id);
  if (!n)
    throw new Error(`Missing #${id}`);
  return n;
};
var traffic = new Traffic;
var sim = new Simulation;
var speed = 1;
var paused = false;
var view = new View($("building"), $("cars"), $("metrics"), $("log"), {
  onHall: (floor, dir) => sim.pressHall(floor, dir),
  onCar: (car, floor) => sim.pressCar(car, floor),
  onDoor: (car, action) => sim.pressDoor(car, action)
});
function attach(s) {
  s.onLog = (t, msg, kind) => view.addLog(t, msg, kind);
  s.onLog(0, `Simulation ready: ${NUM_FLOORS} floors, ${NUM_ELEVATORS} cars`, "info");
}
attach(sim);
$("subtitle").textContent = `${NUM_FLOORS} floors (0–${NUM_FLOORS - 1}) · ${NUM_ELEVATORS} elevators · LOOK sweep with ETA-based dispatch`;
var pauseBtn = $("btn-pause");
function setPaused(p) {
  paused = p;
  pauseBtn.textContent = p ? "▶ Resume" : "⏸ Pause";
  pauseBtn.classList.toggle("active", p);
  document.body.classList.toggle("paused", p);
}
pauseBtn.addEventListener("click", () => setPaused(!paused));
var speedBtns = Array.from(document.querySelectorAll("#speed-seg button"));
function setSpeed(v) {
  speed = v;
  for (const b of speedBtns)
    b.classList.toggle("active", Number(b.dataset.speed) === v);
}
for (const b of speedBtns)
  b.addEventListener("click", () => setSpeed(Number(b.dataset.speed)));
setSpeed(1);
$("btn-reset").addEventListener("click", () => {
  sim = new Simulation;
  view.resetLog();
  attach(sim);
  traffic.setRate(traffic.rate);
});
var rate = $("traffic-rate");
var rateOut = $("traffic-rate-out");
function applyRate() {
  const v = Number(rate.value);
  traffic.setRate(v);
  rateOut.textContent = v === 0 ? "off" : `${v}/min`;
}
rate.addEventListener("input", applyRate);
rate.value = String(traffic.rate);
applyRate();
var pattern = $("traffic-pattern");
pattern.addEventListener("change", () => {
  traffic.pattern = pattern.value;
});
$("btn-burst").addEventListener("click", () => {
  for (let i = 0;i < 6; i++)
    traffic.spawn(sim);
});
window.addEventListener("keydown", (ev) => {
  const t = ev.target;
  if (ev.code === "Space" && t && !["BUTTON", "INPUT", "SELECT"].includes(t.tagName)) {
    ev.preventDefault();
    setPaused(!paused);
  }
});
var STEP = 1 / 60;
var last = performance.now();
var acc = 0;
function frame(now) {
  const real = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (!paused) {
    acc += real * speed;
    let guard = 0;
    while (acc >= STEP && guard++ < 60) {
      traffic.update(sim, STEP);
      sim.update(STEP);
      acc -= STEP;
    }
    if (guard >= 60)
      acc = 0;
  }
  view.render(sim);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
