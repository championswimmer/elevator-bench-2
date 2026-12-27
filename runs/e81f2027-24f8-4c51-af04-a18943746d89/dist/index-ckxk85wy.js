// src/config.ts
var NUM_FLOORS = 10;
var NUM_ELEVATORS = 4;
var FLOOR_TRAVEL_TIME_MS = 1000;
var DOOR_OPEN_TIME_MS = 500;
var DOOR_DWELL_TIME_MS = 2000;
var DOOR_CLOSE_TIME_MS = 500;
var SPEED_OPTIONS = [0.5, 1, 2, 4];
var DEFAULT_SPEED = 1;
var MAX_STEP_MS = 10;
var MAX_FRAME_MS = 250;

// src/types.ts
var UP = 1;
var DOWN = -1;
var opposite = (direction) => direction === UP ? DOWN : UP;
var arrow = (direction) => direction === null ? "—" : direction === UP ? "▲" : "▼";

// src/Elevator.ts
class Elevator {
  id;
  host;
  _floor = 0;
  _state = "idle";
  _direction = null;
  _door = "closed";
  legMs = 0;
  doorMs = 0;
  destinations = new Map;
  hallCalls = [];
  constructor(id, host) {
    this.id = id;
    this.host = host;
  }
  get floor() {
    return this._floor;
  }
  get state() {
    return this._state;
  }
  get direction() {
    return this._direction;
  }
  get door() {
    return this._door;
  }
  get position() {
    if (this._state !== "moving" || this._direction === null)
      return this._floor;
    return this._floor + this._direction * (this.legMs / FLOOR_TRAVEL_TIME_MS);
  }
  get doorOpenness() {
    switch (this._door) {
      case "closed":
        return 0;
      case "opening":
        return this.doorMs / DOOR_OPEN_TIME_MS;
      case "open":
        return 1;
      case "closing":
        return 1 - this.doorMs / DOOR_CLOSE_TIME_MS;
    }
  }
  hasDestination(floor) {
    return this.destinations.has(floor);
  }
  selectDestination(floor, now) {
    if (this._state !== "moving" && floor === this._floor) {
      if (this._state === "doors") {
        this.holdDoors();
      } else {
        this.host.serviceDestination(now);
        this.openDoors();
      }
      return;
    }
    if (this.destinations.has(floor))
      return;
    this.destinations.set(floor, now);
    this.headTowards(floor);
  }
  canServeOnSweep({ floor, direction }) {
    const standingHere = this._state === "doors" && floor === this._floor;
    if (this._direction === null)
      return standingHere;
    return this._direction === direction && (standingHere || this.isAhead(floor, direction));
  }
  assign(call) {
    call.elevatorId = this.id;
    if (this._state !== "moving" && call.floor === this._floor) {
      this._direction = call.direction;
      this.host.serviceHallCall(call.floor, call.direction);
      if (this._state === "doors")
        this.holdDoors();
      else
        this.openDoors();
      return;
    }
    this.hallCalls.push(call);
    this.headTowards(call.floor);
  }
  unassign(call) {
    this.hallCalls = this.hallCalls.filter((other) => other !== call);
  }
  advance(dt) {
    let remaining = dt;
    while (remaining > 0 && this._state !== "idle") {
      remaining = this._state === "moving" ? this.advanceTravel(remaining) : this.advanceDoors(remaining);
    }
  }
  plannedStops() {
    const first = this._direction;
    if (first === null)
      return [];
    const back = opposite(first);
    const destinations = [...this.destinations.keys()];
    const callsIn = (d) => this.hallCalls.filter((c) => c.direction === d).map((c) => c.floor);
    const ahead = (f) => this.isAhead(f, first);
    const behind = (f) => !ahead(f);
    const inOrder = (floors, d) => [...new Set(floors)].sort((a, b) => (a - b) * d);
    const sweeps = [
      [first, inOrder([...destinations.filter(ahead), ...callsIn(first).filter(ahead)], first)],
      [back, inOrder([...destinations.filter(behind), ...callsIn(back)], back)],
      [first, inOrder(callsIn(first).filter(behind), first)]
    ];
    const stops = [];
    for (const [direction, floors] of sweeps) {
      for (const floor of floors) {
        const picksUp = this.hasCallAt(floor, direction);
        const last = stops[stops.length - 1];
        if (last && last.floor === floor && last.calls.length === 0) {
          if (picksUp)
            last.calls.push(direction);
        } else {
          stops.push({ floor, calls: picksUp ? [direction] : [] });
        }
      }
    }
    return stops;
  }
  reset() {
    this._floor = 0;
    this._state = "idle";
    this._direction = null;
    this._door = "closed";
    this.legMs = 0;
    this.doorMs = 0;
    this.destinations.clear();
    this.hallCalls = [];
  }
  advanceTravel(dt) {
    const needed = FLOOR_TRAVEL_TIME_MS - this.legMs;
    if (dt < needed) {
      this.legMs += dt;
      return 0;
    }
    this.legMs = 0;
    this._floor += this._direction ?? 0;
    this.arrive();
    return dt - needed;
  }
  advanceDoors(dt) {
    const duration = {
      opening: DOOR_OPEN_TIME_MS,
      open: DOOR_DWELL_TIME_MS,
      closing: DOOR_CLOSE_TIME_MS,
      closed: 0
    }[this._door];
    const needed = duration - this.doorMs;
    if (dt < needed) {
      this.doorMs += dt;
      return 0;
    }
    this.doorMs = 0;
    if (this._door === "opening") {
      this._door = "open";
    } else if (this._door === "open") {
      this._door = "closing";
    } else {
      this._door = "closed";
      this.leave();
    }
    return dt - needed;
  }
  arrive() {
    const direction = this._direction;
    if (direction === null)
      return;
    const shouldStop = this.destinations.has(this._floor) || this.hasCallAt(this._floor, direction) || !this.hasWork(direction) && this.hasCallAt(this._floor, opposite(direction));
    if (shouldStop)
      this.stopHere(direction);
    else
      this.leave();
  }
  stopHere(direction) {
    const floor = this._floor;
    const back = opposite(direction);
    const requestedAt = this.destinations.get(floor);
    if (requestedAt !== undefined) {
      this.destinations.delete(floor);
      this.host.serviceDestination(requestedAt);
    }
    if (this.host.hasHallCall(floor, direction)) {
      this.host.serviceHallCall(floor, direction);
    } else if (!this.hasWork(direction)) {
      if (this.host.hasHallCall(floor, back)) {
        this.host.serviceHallCall(floor, back);
        this._direction = back;
      } else {
        this._direction = this.hasWork(back) ? back : null;
      }
    }
    this.openDoors();
  }
  leave() {
    const direction = this._direction;
    if (direction !== null && this.hasWork(direction)) {
      this._state = "moving";
      return;
    }
    if (direction !== null) {
      const back = opposite(direction);
      if (this.hasCallAt(this._floor, back)) {
        this._direction = back;
        this.stopHere(back);
        return;
      }
      if (this.hasWork(back)) {
        this._direction = back;
        this._state = "moving";
        return;
      }
    }
    this._direction = null;
    this._state = "idle";
  }
  openDoors() {
    this._state = "doors";
    this._door = "opening";
    this.doorMs = 0;
  }
  holdDoors() {
    if (this._door === "closing") {
      this.doorMs = this.doorOpenness * DOOR_OPEN_TIME_MS;
      this._door = "opening";
    } else if (this._door === "open") {
      this.doorMs = 0;
    }
  }
  headTowards(floor) {
    this._direction ??= floor > this._floor ? UP : DOWN;
    if (this._state === "idle")
      this._state = "moving";
  }
  isAhead(floor, direction) {
    return (floor - this._floor) * direction > 0;
  }
  hasCallAt(floor, direction) {
    return this.hallCalls.some((c) => c.floor === floor && c.direction === direction);
  }
  hasWork(direction) {
    for (const floor of this.destinations.keys()) {
      if (this.isAhead(floor, direction))
        return true;
    }
    return this.hallCalls.some((c) => this.isAhead(c.floor, direction));
  }
}

// src/Floor.ts
class Floor {
  number;
  topFloor;
  calls = new Map;
  constructor(number, topFloor) {
    this.number = number;
    this.topFloor = topFloor;
  }
  hasButton(direction) {
    return direction === UP ? this.number < this.topFloor : this.number > 0;
  }
  press(direction, now) {
    if (!this.hasButton(direction) || this.calls.has(direction))
      return null;
    const call = { floor: this.number, direction, requestedAt: now, elevatorId: null };
    this.calls.set(direction, call);
    return call;
  }
  getCall(direction) {
    return this.calls.get(direction);
  }
  clear(direction) {
    this.calls.delete(direction);
  }
  pendingDirections() {
    return [UP, DOWN].filter((d) => this.calls.has(d));
  }
  reset() {
    this.calls.clear();
  }
}

// src/Metrics.ts
class Metrics {
  completed = 0;
  totalWaitMs = 0;
  record(waitMs) {
    this.completed += 1;
    this.totalWaitMs += waitMs;
  }
  get completedTrips() {
    return this.completed;
  }
  get averageWaitSeconds() {
    return this.completed === 0 ? 0 : this.totalWaitMs / this.completed / 1000;
  }
  reset() {
    this.completed = 0;
    this.totalWaitMs = 0;
  }
}

// src/Scheduler.ts
class Scheduler {
  elevators;
  deferred = [];
  constructor(elevators) {
    this.elevators = elevators;
  }
  request(call) {
    this.deferred.push(call);
    this.dispatch();
  }
  dispatch() {
    if (this.deferred.length === 0)
      return;
    this.deferred = this.deferred.filter((call) => {
      const elevator = this.choose(call);
      elevator?.assign(call);
      return elevator === undefined;
    });
  }
  withdraw(call) {
    this.deferred = this.deferred.filter((other) => other !== call);
  }
  get deferredCalls() {
    return this.deferred;
  }
  reset() {
    this.deferred = [];
  }
  choose(call) {
    return closest(this.elevators.filter((e) => e.canServeOnSweep(call)), call.floor) ?? closest(this.elevators.filter((e) => e.state === "idle"), call.floor);
  }
}
function closest(elevators, floor) {
  let best;
  for (const elevator of elevators) {
    if (!best || Math.abs(elevator.position - floor) < Math.abs(best.position - floor))
      best = elevator;
  }
  return best;
}

// src/Building.ts
class Building {
  floors;
  elevators;
  scheduler;
  metrics = new Metrics;
  now = 0;
  constructor(numFloors = NUM_FLOORS, numElevators = NUM_ELEVATORS) {
    this.floors = Array.from({ length: numFloors }, (_, n) => new Floor(n, numFloors - 1));
    this.elevators = Array.from({ length: numElevators }, (_, id) => new Elevator(id, this));
    this.scheduler = new Scheduler(this.elevators);
  }
  pressHallButton(floor, direction) {
    const call = this.floors[floor]?.press(direction, this.now);
    if (call)
      this.scheduler.request(call);
  }
  pressCabinButton(elevatorId, floor) {
    if (!this.floors[floor])
      return;
    this.elevators[elevatorId]?.selectDestination(floor, this.now);
  }
  advance(dt) {
    for (let remaining = dt;remaining > 0; remaining -= MAX_STEP_MS) {
      const step = Math.min(remaining, MAX_STEP_MS);
      this.now += step;
      for (const elevator of this.elevators)
        elevator.advance(step);
      this.scheduler.dispatch();
    }
  }
  reset() {
    this.now = 0;
    for (const floor of this.floors)
      floor.reset();
    for (const elevator of this.elevators)
      elevator.reset();
    this.scheduler.reset();
    this.metrics.reset();
  }
  hasHallCall(floor, direction) {
    return this.floors[floor]?.getCall(direction) !== undefined;
  }
  serviceHallCall(floor, direction) {
    const call = this.floors[floor]?.getCall(direction);
    if (!call)
      return;
    this.floors[floor]?.clear(direction);
    this.scheduler.withdraw(call);
    if (call.elevatorId !== null)
      this.elevators[call.elevatorId]?.unassign(call);
    this.metrics.record(this.now - call.requestedAt);
  }
  serviceDestination(requestedAt) {
    this.metrics.record(this.now - requestedAt);
  }
}

// src/SimulationLoop.ts
class SimulationLoop {
  building;
  speed = DEFAULT_SPEED;
  paused = false;
  lastFrame = null;
  constructor(building) {
    this.building = building;
  }
  start(onFrame) {
    const frame = (time) => {
      const elapsed = Math.min(time - (this.lastFrame ?? time), MAX_FRAME_MS);
      this.lastFrame = time;
      if (!this.paused)
        this.building.advance(elapsed * this.speed);
      onFrame();
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }
}

// src/ui/dom.ts
function byId(id) {
  const element = document.getElementById(id);
  if (!element)
    throw new Error(`Missing #${id} in index.html`);
  return element;
}
function el(tag, className = "", ...children) {
  const element = document.createElement(tag);
  if (className)
    element.className = className;
  element.append(...children);
  return element;
}
function button(className, text, label, onClick) {
  const element = el("button", className, text);
  element.type = "button";
  element.setAttribute("aria-label", label);
  element.addEventListener("click", onClick);
  return element;
}
function setText(element, text) {
  if (element.textContent !== text)
    element.textContent = text;
}
function setAttr(element, name, value) {
  if (element.getAttribute(name) !== value)
    element.setAttribute(name, value);
}
function setVar(element, name, value) {
  if (element.style.getPropertyValue(name) !== value)
    element.style.setProperty(name, value);
}

// src/ui/BuildingView.ts
class BuildingView {
  building;
  callButtons = [];
  shafts;
  constructor(building) {
    this.building = building;
    const root = byId("building");
    setVar(root, "--floors", String(building.floors.length));
    setVar(root, "--elevators", String(building.elevators.length));
    const landings = el("div", "landings");
    for (const floor of [...building.floors].reverse()) {
      const calls = el("div", "calls");
      for (const direction of [UP, DOWN]) {
        if (!floor.hasButton(direction))
          continue;
        const element = button(`call ${direction === UP ? "call-up" : "call-down"}`, arrow(direction), `Call elevator going ${direction === UP ? "up" : "down"} from floor ${floor.number}`, () => building.pressHallButton(floor.number, direction));
        calls.append(element);
        this.callButtons.push({ floor: floor.number, direction, element });
      }
      landings.append(el("div", "landing", el("span", "floor-number", String(floor.number)), calls));
    }
    root.append(el("div", "shaft-head landings-head", "Floor"), landings);
    this.shafts = building.elevators.map((elevator, index) => {
      const indicator = el("span", "indicator");
      const head = el("div", "shaft-head", el("span", "shaft-name", `E${elevator.id}`), indicator);
      const car = el("div", "car", el("div", "door door-left"), el("div", "door door-right"));
      const shaft = el("div", "shaft", car);
      head.style.gridColumn = shaft.style.gridColumn = String(index + 2);
      root.append(head, shaft);
      return { indicator, car };
    });
  }
  render() {
    for (const { floor, direction, element } of this.callButtons) {
      setAttr(element, "aria-pressed", String(this.building.hasHallCall(floor, direction)));
    }
    this.building.elevators.forEach((elevator, i) => {
      const shaft = this.shafts[i];
      if (!shaft)
        return;
      setText(shaft.indicator, `${elevator.floor} ${arrow(elevator.direction)}`);
      setVar(shaft.car, "--position", elevator.position.toFixed(4));
      setVar(shaft.car, "--openness", elevator.doorOpenness.toFixed(4));
    });
  }
}

// src/ui/CabinPanels.ts
class CabinPanels {
  building;
  cabins;
  constructor(building) {
    this.building = building;
    const root = byId("cabins");
    this.cabins = building.elevators.map((elevator) => {
      const indicator = el("span", "indicator");
      const doors = el("span", "cabin-doors");
      const buttons = building.floors.map((floor) => button("destination", String(floor.number), `Elevator ${elevator.id}: go to floor ${floor.number}`, () => building.pressCabinButton(elevator.id, floor.number)));
      const panel = el("div", "cabin", el("div", "cabin-head", el("h3", "", `Elevator ${elevator.id}`), doors, indicator), el("div", "keypad", ...buttons));
      panel.setAttribute("role", "group");
      panel.setAttribute("aria-label", `Elevator ${elevator.id} cabin`);
      root.append(panel);
      return { indicator, doors, buttons };
    });
  }
  render() {
    this.building.elevators.forEach((elevator, i) => {
      const cabin = this.cabins[i];
      if (!cabin)
        return;
      setText(cabin.indicator, `${elevator.floor} ${arrow(elevator.direction)}`);
      setText(cabin.doors, `Doors ${elevator.door}`);
      cabin.buttons.forEach((element, floor) => {
        setAttr(element, "aria-pressed", String(elevator.hasDestination(floor)));
      });
    });
  }
}

// src/ui/Controls.ts
class Controls {
  loop;
  pause = byId("pause");
  speeds;
  constructor(building, loop) {
    this.loop = loop;
    this.pause.addEventListener("click", () => {
      loop.paused = !loop.paused;
    });
    byId("reset").addEventListener("click", () => {
      building.reset();
      loop.paused = false;
    });
    this.speeds = SPEED_OPTIONS.map((speed) => ({
      speed,
      element: button("speed", `${speed}x`, `${speed}x speed`, () => {
        loop.speed = speed;
      })
    }));
    byId("speeds").append(...this.speeds.map((s) => s.element));
  }
  render() {
    setText(this.pause, this.loop.paused ? "Resume" : "Pause");
    if (document.body.classList.contains("paused") !== this.loop.paused) {
      document.body.classList.toggle("paused", this.loop.paused);
    }
    for (const { speed, element } of this.speeds) {
      setAttr(element, "aria-pressed", String(speed === this.loop.speed));
    }
  }
}

// src/ui/StatusPanel.ts
var COLUMNS = [
  (e) => e.state,
  (e) => String(e.floor),
  (e) => arrow(e.direction),
  (e) => e.door,
  (e) => e.plannedStops().map((stop) => stop.floor + stop.calls.map(arrow).join("")).join(", ") || "None"
];

class StatusPanel {
  building;
  completed = byId("completed");
  averageWait = byId("average-wait");
  deferred = byId("deferred");
  rows;
  constructor(building) {
    this.building = building;
    const body = byId("status-rows");
    this.rows = building.elevators.map((elevator) => {
      const name = el("th", "", String(elevator.id));
      name.scope = "row";
      const cells = COLUMNS.map(() => el("td"));
      body.append(el("tr", "", name, ...cells));
      return cells;
    });
  }
  render() {
    const { elevators, metrics, scheduler } = this.building;
    elevators.forEach((elevator, i) => {
      COLUMNS.forEach((format, column) => {
        const cell = this.rows[i]?.[column];
        if (cell)
          setText(cell, format(elevator));
      });
    });
    setText(this.completed, String(metrics.completedTrips));
    setText(this.averageWait, `${metrics.averageWaitSeconds.toFixed(1)} s`);
    setText(this.deferred, scheduler.deferredCalls.map((c) => c.floor + arrow(c.direction)).join(", ") || "None");
  }
}

// script.ts
var building = new Building;
var loop = new SimulationLoop(building);
var views = [
  new BuildingView(building),
  new CabinPanels(building),
  new StatusPanel(building),
  new Controls(building, loop)
];
loop.start(() => {
  for (const view of views)
    view.render();
});
