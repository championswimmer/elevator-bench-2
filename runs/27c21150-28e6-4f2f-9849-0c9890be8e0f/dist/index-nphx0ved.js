// config.ts
var FLOOR_COUNT = 10;
var ELEVATOR_COUNT = 4;
var MAX_SPEED = 1.6;
var ACCELERATION = 1.1;
var CAR_CAPACITY = 8;
var DOOR_TRAVEL_TIME = 0.9;
var DOOR_DWELL = 2.6;
var DOOR_DWELL_AFTER_TRANSFER = 1.1;
var TRANSFER_TIME = 0.45;
var PARK_AFTER = 15;
var REDISPATCH_INTERVAL = 0.5;
var REDISPATCH_GAIN = 2.5;
var HISTORY_SECONDS = 90;
var HISTORY_STEP = 0.2;
var CAR_COLORS = [
  "#2563d9",
  "#c2620a",
  "#0f8a6a",
  "#a8327e",
  "#5a6470",
  "#7b3fb5",
  "#8a6d00",
  "#0e7490"
];

// route.ts
var hallSet = (calls, dir) => dir > 0 ? calls.up : calls.down;
function nextStop(calls, pos, dir, minDistance) {
  if (dir === 0)
    return null;
  const distance = (f) => (f - pos) * dir;
  let near = null;
  for (const set of [calls.car, hallSet(calls, dir)]) {
    for (const f of set) {
      if (distance(f) >= minDistance && (near === null || distance(f) < distance(near)))
        near = f;
    }
  }
  if (near !== null)
    return near;
  let far = null;
  for (const f of hallSet(calls, -dir)) {
    if (distance(f) >= minDistance && (far === null || distance(f) > distance(far)))
      far = f;
  }
  return far;
}
var STOP_COST = 2 * DOOR_TRAVEL_TIME + DOOR_DWELL + MAX_SPEED / ACCELERATION;
function estimateArrival(calls, pos, dir, brake, floor, callDir) {
  hallSet(calls, callDir).add(floor);
  let heading = dir || (Math.sign(floor - pos) || callDir);
  let reach = brake;
  let time = 0;
  let flips = 0;
  while (flips < 4) {
    const stop = nextStop(calls, pos, heading, reach);
    if (stop === null) {
      heading = -heading;
      reach = 0;
      flips++;
      continue;
    }
    time += Math.abs(stop - pos) / MAX_SPEED;
    pos = stop;
    reach = 0;
    calls.car.delete(stop);
    const goesOn = nextStop(calls, pos, heading, 0.000001) !== null;
    if (!goesOn && !hallSet(calls, heading).has(stop))
      heading = -heading;
    if (stop === floor && heading === callDir)
      return time;
    hallSet(calls, heading).delete(stop);
    time += STOP_COST;
  }
  return time + 60;
}

// simulation.ts
var EPS = 0.000001;
var TOP = FLOOR_COUNT - 1;
var LEAVE_TIME = 2.2;
var callKey = (floor, dir) => `${floor}:${dir}`;
var randomFloor = () => Math.floor(Math.random() * FLOOR_COUNT);

class Simulation {
  time = 0;
  traffic = "light";
  cars = [];
  passengers = [];
  hallCalls = new Map;
  history = [];
  delivered = 0;
  floorsTravelled = 0;
  waits = [];
  rides = [];
  responses = [];
  nextId = 1;
  nextArrival = 1;
  redispatchIn = 0;
  sampleIn = 0;
  constructor() {
    this.reset();
  }
  reset() {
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
    this.cars = Array.from({ length: ELEVATOR_COUNT }, (_, id) => {
      const home = Math.round(id * TOP / Math.max(1, ELEVATOR_COUNT));
      return {
        id,
        home,
        pos: home,
        target: home,
        speed: 0,
        dir: 0,
        phase: "idle",
        door: 0,
        parking: false,
        carCalls: new Set,
        riders: [],
        dwell: 0,
        transfer: 0,
        idleFor: 0
      };
    });
  }
  pressHall(floor, dir) {
    if (dir === 0 || floor + dir < 0 || floor + dir > TOP)
      return;
    if (this.hallCalls.has(callKey(floor, dir)))
      return;
    const present = this.cars.find((c) => c.phase !== "moving" && c.phase !== "idle" && this.floorOf(c) === floor && (c.dir === dir || c.dir === 0) && c.riders.length < CAR_CAPACITY);
    if (present) {
      present.dir = dir;
      this.holdDoors(present);
      this.responses.push(0);
      return;
    }
    const call = { floor, dir, car: -1, since: this.time };
    this.hallCalls.set(callKey(floor, dir), call);
    this.assign(call);
  }
  pressCar(car, floor) {
    if (car.phase !== "moving" && this.floorOf(car) === floor) {
      this.holdDoors(car);
      return;
    }
    car.carCalls.add(floor);
  }
  openDoors(car) {
    if (car.phase !== "moving")
      this.holdDoors(car);
  }
  closeDoors(car) {
    if (car.phase === "open")
      car.dwell = 0;
  }
  addPassenger(from, to = randomFloor()) {
    while (to === from)
      to = randomFloor();
    const dir = to > from ? 1 : -1;
    this.passengers.push({
      id: this.nextId++,
      from,
      to,
      dir,
      state: "waiting",
      car: -1,
      createdAt: this.time,
      boardedAt: 0,
      leftAt: 0
    });
    this.pressHall(from, dir);
  }
  floorOf(car) {
    return Math.min(TOP, Math.max(0, Math.round(car.pos)));
  }
  waitingAt(floor) {
    return this.passengers.filter((p) => p.state === "waiting" && p.from === floor);
  }
  callsFor(car) {
    const calls = { car: car.carCalls, up: new Set, down: new Set };
    if (car.riders.length >= CAR_CAPACITY)
      return calls;
    for (const h of this.hallCalls.values()) {
      if (h.car === car.id)
        hallSet(calls, h.dir).add(h.floor);
    }
    return calls;
  }
  step(dt) {
    this.time += dt;
    this.generateTraffic(dt);
    this.redispatchIn -= dt;
    if (this.redispatchIn <= 0) {
      this.redispatchIn = REDISPATCH_INTERVAL;
      for (const call of this.hallCalls.values())
        this.assign(call);
    }
    for (const car of this.cars)
      this.stepCar(car, dt);
    this.passengers = this.passengers.filter((p) => p.state !== "leaving" || this.time - p.leftAt < LEAVE_TIME);
    this.sampleIn -= dt;
    if (this.sampleIn <= 0) {
      this.sampleIn += HISTORY_STEP;
      this.history.push({
        time: this.time,
        pos: this.cars.map((c) => c.pos),
        open: this.cars.map((c) => c.door > 0)
      });
      while (this.history[0].time < this.time - HISTORY_SECONDS)
        this.history.shift();
    }
  }
  generateTraffic(dt) {
    if (this.traffic === "off")
      return;
    this.nextArrival -= dt;
    if (this.nextArrival > 0)
      return;
    const meanGap = this.traffic === "light" ? 5 : this.traffic === "busy" ? 2 : 2.8;
    this.nextArrival = -Math.log(1 - Math.random()) * meanGap;
    const peak = Math.random() < 0.85;
    const upper = 1 + Math.floor(Math.random() * TOP);
    if (this.traffic === "morning" && peak)
      this.addPassenger(0, upper);
    else if (this.traffic === "evening" && peak)
      this.addPassenger(upper, 0);
    else
      this.addPassenger(randomFloor());
  }
  assign(call) {
    let best = -1;
    let bestCost = Infinity;
    let currentCost = Infinity;
    for (const car of this.cars) {
      const cost = this.costOf(car, call);
      if (cost < bestCost) {
        best = car.id;
        bestCost = cost;
      }
      if (car.id === call.car)
        currentCost = cost;
    }
    const needed = REDISPATCH_GAIN + (this.time - call.since) * 0.2;
    if (call.car < 0 || currentCost - bestCost > needed)
      call.car = best;
  }
  costOf(car, call) {
    const own = this.callsFor(car);
    const calls = { car: new Set(own.car), up: new Set(own.up), down: new Set(own.down) };
    hallSet(calls, call.dir).delete(call.floor);
    let cost = car.riders.length * 0.6;
    if (car.riders.length >= CAR_CAPACITY)
      cost += 25;
    if (car.phase === "opening")
      cost += DOOR_TRAVEL_TIME * 2 + DOOR_DWELL;
    if (car.phase === "open")
      cost += DOOR_TRAVEL_TIME + Math.max(0, car.dwell);
    if (car.phase === "closing")
      cost += DOOR_TRAVEL_TIME * car.door;
    const dir = car.parking ? 0 : car.dir;
    return cost + estimateArrival(calls, car.pos, dir, this.brakeDistance(car), call.floor, call.dir);
  }
  brakeDistance(car) {
    const brake = car.speed * car.speed / (2 * ACCELERATION);
    return car.phase === "moving" ? Math.min(brake, Math.abs(car.target - car.pos)) : brake;
  }
  stepCar(car, dt) {
    switch (car.phase) {
      case "idle":
        car.idleFor += dt;
        this.decide(car);
        break;
      case "moving":
        this.move(car, dt);
        break;
      case "opening":
        car.door = Math.min(1, car.door + dt / DOOR_TRAVEL_TIME);
        if (car.door === 1)
          car.phase = "open";
        break;
      case "open":
        this.exchange(car, dt);
        break;
      case "closing":
        car.door = Math.max(0, car.door - dt / DOOR_TRAVEL_TIME);
        if (car.door === 0) {
          car.phase = "idle";
          car.idleFor = 0;
          for (const p of this.waitingAt(this.floorOf(car)))
            this.pressHall(p.from, p.dir);
          this.decide(car);
        }
        break;
    }
  }
  shouldServe(car, calls, floor) {
    if (calls.car.has(floor))
      return true;
    if (car.dir === 0)
      return calls.up.has(floor) || calls.down.has(floor);
    if (hallSet(calls, car.dir).has(floor))
      return true;
    return hallSet(calls, -car.dir).has(floor) && nextStop(calls, car.pos, car.dir, EPS) === null;
  }
  decide(car) {
    const calls = this.callsFor(car);
    const here = this.floorOf(car);
    if (this.shouldServe(car, calls, here)) {
      this.arrive(car, calls);
      return;
    }
    const up = nextStop(calls, car.pos, 1, EPS);
    const down = nextStop(calls, car.pos, -1, EPS);
    let dir = 0;
    if (car.dir > 0 && up !== null)
      dir = 1;
    else if (car.dir < 0 && down !== null)
      dir = -1;
    else if (up !== null && down !== null)
      dir = up - car.pos <= car.pos - down ? 1 : -1;
    else if (up !== null)
      dir = 1;
    else if (down !== null)
      dir = -1;
    car.dir = dir;
    if (dir !== 0) {
      this.depart(car, dir > 0 ? up : down, false);
    } else if (car.idleFor > PARK_AFTER && here !== car.home) {
      car.dir = car.home > here ? 1 : -1;
      this.depart(car, car.home, true);
    } else {
      car.phase = "idle";
    }
  }
  depart(car, target, parking) {
    car.target = target;
    car.parking = parking;
    car.phase = "moving";
    car.idleFor = 0;
  }
  move(car, dt) {
    this.retarget(car);
    const remaining = Math.abs(car.target - car.pos);
    car.speed = Math.min(MAX_SPEED, car.speed + ACCELERATION * dt, Math.sqrt(2 * ACCELERATION * remaining));
    const travel = Math.min(remaining, car.speed * dt);
    car.pos += travel * car.dir;
    this.floorsTravelled += travel;
    if (remaining - travel > 0.002)
      return;
    car.pos = car.target;
    car.speed = 0;
    car.parking = false;
    this.decide(car);
  }
  retarget(car) {
    const calls = this.callsFor(car);
    if (calls.car.size + calls.up.size + calls.down.size > 0)
      car.parking = false;
    if (car.parking)
      return;
    const brake = Math.max(EPS, this.brakeDistance(car));
    const candidate = nextStop(calls, car.pos, car.dir, brake);
    const onTheWay = calls.car.has(car.target) || hallSet(calls, car.dir).has(car.target);
    if (candidate !== null) {
      const closer = (candidate - car.target) * car.dir < 0;
      if (!onTheWay || closer)
        car.target = candidate;
      return;
    }
    if (onTheWay || hallSet(calls, -car.dir).has(car.target))
      return;
    const reach = car.pos + brake * car.dir;
    const floor = car.dir > 0 ? Math.ceil(reach - EPS) : Math.floor(reach + EPS);
    if ((floor - car.target) * car.dir < 0)
      car.target = floor;
  }
  arrive(car, calls) {
    const here = this.floorOf(car);
    if (car.dir === 0) {
      car.dir = calls.up.has(here) ? 1 : calls.down.has(here) ? -1 : 0;
    } else if (!hallSet(calls, car.dir).has(here) && nextStop(calls, car.pos, car.dir, EPS) === null) {
      const back = -car.dir;
      const turns = hallSet(calls, back).has(here) || nextStop(calls, car.pos, back, EPS) !== null;
      car.dir = turns ? back : 0;
    }
    car.carCalls.delete(here);
    this.answerHall(here, car.dir);
    car.phase = "opening";
    car.dwell = DOOR_DWELL;
    car.transfer = 0;
  }
  answerHall(floor, dir) {
    const call = this.hallCalls.get(callKey(floor, dir));
    if (!call)
      return;
    this.responses.push(this.time - call.since);
    this.hallCalls.delete(callKey(floor, dir));
  }
  holdDoors(car) {
    car.dwell = DOOR_DWELL;
    if (car.phase === "closing" || car.phase === "idle")
      car.phase = "opening";
  }
  exchange(car, dt) {
    const here = this.floorOf(car);
    car.dwell -= dt;
    car.transfer -= dt;
    if (car.transfer > 0)
      return;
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
    const boarding = car.riders.length < CAR_CAPACITY ? this.waitingAt(here).find((p) => car.dir === 0 || p.dir === car.dir) : undefined;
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
    if (car.dwell > 0)
      return;
    const calls = this.callsFor(car);
    const back = -car.dir;
    if (car.dir !== 0 && hallSet(calls, back).has(here) && nextStop(calls, car.pos, car.dir, EPS) === null) {
      car.dir = back;
      this.answerHall(here, back);
      car.dwell = DOOR_DWELL;
      return;
    }
    car.phase = "closing";
  }
  transferred(car) {
    car.transfer = TRANSFER_TIME;
    car.dwell = Math.max(car.dwell, DOOR_DWELL_AFTER_TRANSFER);
  }
}

// diagram.ts
class Diagram {
  sim;
  root = document.createElement("div");
  canvas = document.createElement("canvas");
  tip = document.createElement("div");
  hoverX = null;
  width = 0;
  height = 0;
  constructor(sim) {
    this.sim = sim;
    this.root.className = "diagram";
    this.tip.className = "tip";
    this.tip.hidden = true;
    this.canvas.setAttribute("role", "img");
    this.canvas.setAttribute("aria-label", "Travel diagram: position of every car over the last 90 seconds");
    this.root.append(this.canvas, this.tip);
    this.root.addEventListener("pointermove", (e) => {
      this.hoverX = e.clientX - this.canvas.getBoundingClientRect().left;
    });
    this.root.addEventListener("pointerleave", () => this.hoverX = null);
  }
  resize() {
    this.width = this.root.clientWidth;
    this.height = this.root.clientHeight;
    const ratio = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(this.width * ratio);
    this.canvas.height = Math.round(this.height * ratio);
    this.canvas.getContext("2d")?.setTransform(ratio, 0, 0, ratio, 0, 0);
  }
  draw() {
    const ctx = this.canvas.getContext("2d");
    if (!ctx || this.width < 60)
      return;
    const { width, height, sim } = this;
    const row = height / FLOOR_COUNT;
    const nowX = 24;
    const scale = (width - nowX) / HISTORY_SECONDS;
    const x = (time) => nowX + (sim.time - time) * scale;
    const y = (pos) => height - (pos + 0.5) * row;
    ctx.clearRect(0, 0, width, height);
    ctx.font = '12px "Helvetica Neue", Arial, sans-serif';
    ctx.textBaseline = "top";
    ctx.lineWidth = 1;
    for (let s = 15;s < HISTORY_SECONDS; s += 15) {
      const gx = Math.round(nowX + s * scale) + 0.5;
      ctx.strokeStyle = "#e3e9ec";
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, height);
      ctx.stroke();
      if (s % 30 === 0 || scale > 4) {
        ctx.fillStyle = "#566470";
        ctx.fillText(`${s} s ago`, gx + 5, 5);
      }
    }
    ctx.lineJoin = "round";
    sim.cars.forEach((car, i) => {
      const color = CAR_COLORS[i % CAR_COLORS.length];
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(nowX, y(car.pos));
      for (let k = sim.history.length - 1;k >= 0; k--) {
        ctx.lineTo(x(sim.history[k].time), y(sim.history[k].pos[i]));
      }
      ctx.stroke();
      ctx.lineWidth = 6;
      ctx.beginPath();
      for (let k = 1;k < sim.history.length; k++) {
        const a = sim.history[k - 1];
        const b = sim.history[k];
        if (!a.open[i] || !b.open[i])
          continue;
        ctx.moveTo(x(a.time), y(a.pos[i]));
        ctx.lineTo(x(b.time), y(b.pos[i]));
      }
      ctx.stroke();
    });
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const placed = [];
    sim.cars.forEach((car, i) => {
      const at = { x: 12, y: y(car.pos) };
      while (placed.some((p) => Math.abs(p.x - at.x) < 17 && Math.abs(p.y - at.y) < 17))
        at.x += 18;
      placed.push(at);
      ctx.fillStyle = CAR_COLORS[i % CAR_COLORS.length];
      ctx.strokeStyle = "#f7f9fa";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(at.x, at.y, 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#fff";
      ctx.font = 'bold 12px "Helvetica Neue", Arial, sans-serif';
      ctx.fillText(String(i), at.x, at.y + 0.5);
    });
    ctx.textAlign = "left";
    this.drawTip(ctx, nowX, scale);
  }
  drawTip(ctx, nowX, scale) {
    const { sim } = this;
    const age = this.hoverX === null ? -1 : (this.hoverX - nowX) / scale;
    const oldest = sim.history[0];
    if (this.hoverX === null || age < 0 || !oldest || sim.time - age < oldest.time) {
      this.tip.hidden = true;
      return;
    }
    const sample = sim.history.find((s) => s.time >= sim.time - age) ?? oldest;
    ctx.strokeStyle = "#1d2730";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(this.hoverX, 0);
    ctx.lineTo(this.hoverX, this.height);
    ctx.stroke();
    this.tip.hidden = false;
    this.tip.innerHTML = `${age.toFixed(0)} s ago` + sample.pos.map((p, i) => `<span style="--car:${CAR_COLORS[i % CAR_COLORS.length]}"><i></i>Car ${i}: floor ${Math.round(p)}${sample.open[i] ? ", doors open" : ""}</span>`).join("");
    const flip = this.hoverX > this.width - 190;
    this.tip.style.left = flip ? "" : `${this.hoverX + 12}px`;
    this.tip.style.right = flip ? `${this.width - this.hoverX + 12}px` : "";
  }
}

// view.ts
var ARROW = '<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M7 2 13 11H1z"/></svg>';
var ARROW_DOWN = '<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M7 12 1 3h12z"/></svg>';
var COATS = ["#33414d", "#4b3a4f", "#2f4a47", "#5a4636", "#3b4470"];
var WALK_SPEED = 260;
function make(tag, className = "", html = "") {
  const el = document.createElement(tag);
  if (className)
    el.className = className;
  if (html)
    el.innerHTML = html;
  return el;
}
function button(className, label, html, onClick) {
  const el = make("button", className, html);
  el.type = "button";
  if (label)
    el.setAttribute("aria-label", label);
  el.addEventListener("click", onClick);
  return el;
}
function setText(el, text) {
  if (el.textContent !== text)
    el.textContent = text;
}
var mean = (list) => list.length ? list.reduce((a, b) => a + b, 0) / list.length : null;
var seconds = (value) => value === null ? "–" : `${value.toFixed(1)} s`;

class View {
  sim;
  building;
  panelRoot;
  metricRoot;
  diagram;
  hallButtons = [];
  overflow = [];
  bodies = [];
  doors = [];
  marks = [];
  panels = [];
  people = new Map;
  metrics = new Map;
  rowHeight = 0;
  lobbyLeft = 0;
  lobbyWidth = 0;
  shaftLeft = 0;
  shaftWidth = 0;
  constructor(sim, building, panelRoot, metricRoot) {
    this.sim = sim;
    this.building = building;
    this.panelRoot = panelRoot;
    this.metricRoot = metricRoot;
    document.documentElement.style.setProperty("--floors", String(FLOOR_COUNT));
    document.documentElement.style.setProperty("--cars", String(ELEVATOR_COUNT));
    this.diagram = new Diagram(sim);
    this.buildFloors();
    this.buildShafts();
    building.append(this.diagram.root);
    this.buildPanels();
    for (const name of ["Delivered", "Waiting now", "Average wait", "Average ride", "Call response"]) {
      const value = make("dd");
      const group = make("div");
      const term = make("dt");
      term.textContent = name;
      group.append(term, value);
      this.metricRoot.append(group);
      this.metrics.set(name, value);
    }
    new ResizeObserver(() => this.measure()).observe(building);
    this.measure();
  }
  buildFloors() {
    for (let floor = FLOOR_COUNT - 1;floor >= 0; floor--) {
      const row = make("div", "floor");
      const label = make("div", "floor-label");
      label.textContent = String(floor);
      const hall = make("div", "hall");
      for (const dir of [1, -1]) {
        const name = dir > 0 ? "up" : "down";
        const el = button("", `Call elevator going ${name} from floor ${floor}`, dir > 0 ? ARROW : ARROW_DOWN, () => this.sim.pressHall(floor, dir));
        if (floor + dir < 0 || floor + dir >= FLOOR_COUNT)
          el.classList.add("blank");
        else
          this.hallButtons.push({ el, floor, dir });
        hall.append(el);
      }
      const lobby = button("lobby", `Add a passenger on floor ${floor}`, "<span>+ passenger</span>", () => this.sim.addPassenger(floor));
      const more = make("span", "more");
      lobby.append(more);
      this.overflow[floor] = more;
      row.append(label, hall, lobby, make("div"), make("div", "exit"));
      this.building.append(row);
    }
  }
  buildShafts() {
    const back = make("div", "shafts back");
    const front = make("div", "shafts front");
    for (const car of this.sim.cars) {
      const color = CAR_COLORS[car.id % CAR_COLORS.length];
      const shaft = make("div", "shaft");
      shaft.style.setProperty("--car", color);
      this.marks.push(Array.from({ length: FLOOR_COUNT }, (_, floor) => {
        const mark = make("div", "stop-mark");
        mark.style.bottom = `${(floor + 0.5) / FLOOR_COUNT * 100}%`;
        shaft.append(mark);
        return mark;
      }));
      const body = make("div", "car car-body");
      shaft.append(body);
      const cover = make("div", "shaft");
      cover.style.setProperty("--car", color);
      const doors = make("div", "car car-doors", `<i></i><i></i><span class="car-no">${car.id}</span>`);
      cover.append(doors);
      back.append(shaft);
      front.append(cover);
      this.bodies.push(body);
      this.doors.push(doors);
    }
    this.building.append(back, front);
  }
  buildPanels() {
    for (const { id } of this.sim.cars) {
      const root = make("article", "panel");
      root.style.setProperty("--car", CAR_COLORS[id % CAR_COLORS.length]);
      const head = make("div", "panel-head");
      const screen = make("div", "screen", ARROW);
      const floor = make("span");
      screen.append(floor);
      const info = make("div", "", `<h2>Car ${id}</h2>`);
      const status = make("p");
      info.append(status);
      const doorButtons = make("div", "door-buttons");
      doorButtons.append(button("", `Open doors of car ${id}`, "Open", () => this.sim.openDoors(this.sim.cars[id])), button("", `Close doors of car ${id}`, "Close", () => this.sim.closeDoors(this.sim.cars[id])));
      head.append(screen, info, doorButtons);
      const grid = make("div", "keys");
      const keys = Array.from({ length: FLOOR_COUNT }, (_, f) => button("", `Send car ${id} to floor ${f}`, String(f), () => this.sim.pressCar(this.sim.cars[id], f)));
      grid.append(...keys);
      root.append(head, grid);
      this.panelRoot.append(root);
      this.panels.push({ root, screen, floor, status, keys });
    }
  }
  measure() {
    const box = this.building.getBoundingClientRect();
    const lobby = this.building.querySelector(".lobby").getBoundingClientRect();
    const shaft = this.building.querySelector(".shaft").getBoundingClientRect();
    this.rowHeight = this.building.querySelector(".floor").getBoundingClientRect().height;
    this.lobbyLeft = lobby.left - box.left;
    this.lobbyWidth = lobby.width;
    this.shaftLeft = shaft.left - box.left;
    this.shaftWidth = shaft.width;
    this.diagram.resize();
  }
  render(dt) {
    for (const { el, floor, dir } of this.hallButtons) {
      const call = this.sim.hallCalls.get(`${floor}:${dir}`);
      el.classList.toggle("lit", !!call);
      el.setAttribute("aria-pressed", String(!!call));
      if (call)
        el.style.setProperty("--car", CAR_COLORS[call.car % CAR_COLORS.length]);
    }
    this.sim.cars.forEach((car, i) => this.renderCar(car, i));
    this.renderPeople(dt);
    this.renderMetrics();
    this.diagram.draw();
  }
  renderCar(car, i) {
    const shift = `translateY(${-car.pos * this.rowHeight}px)`;
    this.bodies[i].style.transform = shift;
    const doors = this.doors[i];
    doors.style.transform = shift;
    const eased = car.door * car.door * (3 - 2 * car.door);
    const leaf = `scaleX(${1 - eased * 0.9})`;
    doors.children[0].style.transform = leaf;
    doors.children[1].style.transform = leaf;
    const calls = this.sim.callsFor(car);
    const here = this.sim.floorOf(car);
    const panel = this.panels[i];
    for (let f = 0;f < FLOOR_COUNT; f++) {
      const inside = car.carCalls.has(f);
      const mark = this.marks[i][f];
      mark.classList.toggle("car-call", inside);
      mark.classList.toggle("hall-call", !inside && (calls.up.has(f) || calls.down.has(f)));
      const key = panel.keys[f];
      key.classList.toggle("lit", inside);
      key.classList.toggle("here", f === here);
      key.setAttribute("aria-pressed", String(inside));
    }
    panel.screen.classList.toggle("up", car.dir > 0);
    panel.screen.classList.toggle("down", car.dir < 0);
    setText(panel.floor, String(here));
    setText(panel.status, `${this.describe(car)}
${car.riders.length}/${CAR_CAPACITY} aboard`);
  }
  describe(car) {
    if (car.phase === "moving")
      return car.parking ? "Parking" : `To floor ${car.target}`;
    return { idle: "Idle", opening: "Opening", open: "Doors open", closing: "Closing" }[car.phase];
  }
  renderPeople(dt) {
    const queues = new Map;
    const seen = new Set;
    const slots = Math.max(1, Math.floor((this.lobbyWidth - 8) / 16));
    for (const p of this.sim.passengers) {
      seen.add(p.id);
      let x;
      let height = p.from;
      let lift = 1;
      let hidden = false;
      if (p.state === "waiting") {
        const place = queues.get(p.from) ?? 0;
        queues.set(p.from, place + 1);
        x = this.lobbyLeft + this.lobbyWidth - 12 - Math.min(place, slots - 1) * 16;
        hidden = place >= slots;
      } else if (p.state === "riding") {
        const car = this.sim.cars[p.car];
        const slot = car.riders.indexOf(p);
        const perRow = CAR_CAPACITY / 2;
        const spacing = (this.shaftWidth - 28) / Math.max(1, perRow - 1);
        x = this.shaftLeft + (p.car + 0.5) * this.shaftWidth + (slot % perRow - (perRow - 1) / 2) * spacing;
        height = car.pos;
        lift = slot >= perRow ? 7 : 4;
      } else {
        x = this.shaftLeft + ELEVATOR_COUNT * this.shaftWidth + 24;
        height = p.to;
      }
      const view = this.people.get(p.id) ?? this.addPerson(p);
      const distance = x - view.x;
      const stride = WALK_SPEED * dt;
      view.x = Math.abs(distance) <= stride ? x : view.x + Math.sign(distance) * stride;
      if (p.state === "riding" && Math.abs(x - view.x) < 3)
        view.inside = true;
      if (p.state === "leaving") {
        view.inside = false;
        hidden = view.x === x;
      }
      view.el.classList.toggle("inside", view.inside);
      view.el.classList.toggle("gone", hidden);
      view.el.style.transform = `translate(${view.x}px, ${-height * this.rowHeight - lift}px)`;
    }
    for (const [id, view] of this.people) {
      if (seen.has(id))
        continue;
      view.el.remove();
      this.people.delete(id);
    }
    this.overflow.forEach((el, floor) => {
      const extra = (queues.get(floor) ?? 0) - slots;
      setText(el, extra > 0 ? `+${extra}` : "");
    });
  }
  addPerson(p) {
    const el = make("div", "person", `<b>${p.to}</b>`);
    el.style.setProperty("--coat", COATS[p.id % COATS.length]);
    this.building.append(el);
    const view = { el, x: this.lobbyLeft + 8, inside: false };
    this.people.set(p.id, view);
    return view;
  }
  renderMetrics() {
    const { sim } = this;
    const waiting = sim.passengers.filter((p) => p.state === "waiting").length;
    const values = {
      "Delivered": String(sim.delivered),
      "Waiting now": String(waiting),
      "Average wait": seconds(mean(sim.waits)),
      "Average ride": seconds(mean(sim.rides)),
      "Call response": seconds(mean(sim.responses))
    };
    for (const [name, el] of this.metrics)
      setText(el, values[name]);
  }
}

// script.ts
var STEP = 1 / 60;
var SPEEDS = [1, 2, 4];
function byId(id) {
  const el = document.getElementById(id);
  if (!el)
    throw new Error(`Missing element #${id}`);
  return el;
}
var sim = new Simulation;
var view = new View(sim, byId("building"), byId("panels"), byId("metrics"));
var speed = 1;
var paused = false;
var speedGroup = byId("speed");
var speedButtons = SPEEDS.map((value) => {
  const el = document.createElement("button");
  el.type = "button";
  el.textContent = `${value}×`;
  el.addEventListener("click", () => setSpeed(value));
  speedGroup.append(el);
  return el;
});
function setSpeed(value) {
  speed = value;
  speedButtons.forEach((el, i) => el.setAttribute("aria-pressed", String(SPEEDS[i] === value)));
}
setSpeed(1);
var pauseButton = byId("pause");
pauseButton.addEventListener("click", () => {
  paused = !paused;
  pauseButton.textContent = paused ? "Resume" : "Pause";
});
byId("reset").addEventListener("click", () => sim.reset());
var traffic = byId("traffic");
var applyTraffic = () => sim.traffic = traffic.value;
traffic.addEventListener("change", applyTraffic);
applyTraffic();
var last = performance.now();
var backlog = 0;
function frame(now) {
  const elapsed = Math.min(0.1, Math.max(0, (now - last) / 1000));
  last = now;
  let simulated = 0;
  if (!paused) {
    backlog += elapsed * speed;
    while (backlog >= STEP) {
      sim.step(STEP);
      backlog -= STEP;
      simulated += STEP;
    }
  }
  view.render(simulated);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
