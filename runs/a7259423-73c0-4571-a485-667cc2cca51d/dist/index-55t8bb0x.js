// constants.ts
var NUM_FLOORS = 10;
var NUM_ELEVATORS = 4;
var FLOOR_TRAVEL_TIME_MS = 1000;
var DOOR_OPEN_TIME_MS = 500;
var DOOR_DWELL_TIME_MS = 2000;
var DOOR_CLOSE_TIME_MS = 500;

// Elevator.ts
class Elevator {
  id;
  destinations = new Map;
  state = "idle";
  direction = 0;
  floor = 0;
  position = 0;
  targetFloor = 0;
  doorState = "closed";
  doorOpenness = 0;
  remainingMs = 0;
  constructor(id) {
    this.id = id;
  }
  get ready() {
    return this.remainingMs === 0 && this.doorState === "closed";
  }
  setIdle() {
    this.state = "idle";
    this.direction = 0;
  }
  move(direction) {
    this.state = "moving";
    this.direction = direction;
    this.targetFloor = this.floor + direction;
    this.remainingMs = FLOOR_TRAVEL_TIME_MS;
  }
  openDoors() {
    this.state = "doors";
    if (this.doorOpenness === 1) {
      this.doorState = "open";
      this.remainingMs = DOOR_DWELL_TIME_MS;
      return;
    }
    if (this.doorState !== "opening") {
      this.doorState = "opening";
      this.remainingMs = (1 - this.doorOpenness) * DOOR_OPEN_TIME_MS;
    }
  }
  advance(ms) {
    if (this.state === "idle" || this.remainingMs === 0)
      return;
    this.remainingMs = Math.max(0, this.remainingMs - ms);
    if (this.state === "moving") {
      this.position = this.targetFloor - this.direction * this.remainingMs / FLOOR_TRAVEL_TIME_MS;
    } else if (this.doorState === "opening") {
      this.doorOpenness = 1 - this.remainingMs / DOOR_OPEN_TIME_MS;
    } else if (this.doorState === "closing") {
      this.doorOpenness = this.remainingMs / DOOR_CLOSE_TIME_MS;
    }
  }
  finishPhase() {
    if (this.state === "moving") {
      this.floor = this.targetFloor;
      this.position = this.floor;
    } else if (this.doorState === "opening") {
      this.doorOpenness = 1;
      this.doorState = "open";
      this.remainingMs = DOOR_DWELL_TIME_MS;
    } else if (this.doorState === "open") {
      this.doorState = "closing";
      this.remainingMs = DOOR_CLOSE_TIME_MS;
    } else if (this.doorState === "closing") {
      this.doorOpenness = 0;
      this.doorState = "closed";
    }
  }
}

// Scheduler.ts
function selectElevator(call, elevators) {
  const matching = elevators.filter((car) => {
    if (car.state === "idle" || car.direction !== call.direction)
      return false;
    const distanceAhead = (call.floor - car.position) * call.direction;
    return distanceAhead > 0 || distanceAhead === 0 && (car.ready || car.state === "doors");
  });
  const candidates = matching.length ? matching : elevators.filter((car) => car.state === "idle");
  return candidates.sort((a, b) => Math.abs(a.position - call.floor) - Math.abs(b.position - call.floor) || a.id - b.id)[0];
}
function directionTo(from, to) {
  return to > from ? 1 : to < from ? -1 : 0;
}
function nextDirection(floor, direction, requests) {
  if (requests.length === 0)
    return 0;
  const here = requests.filter((request) => request.floor === floor);
  if (direction === 0) {
    const localHall = here.find((request) => request.direction !== 0);
    if (localHall)
      return localHall.direction;
    const nearest = requests.filter((request) => request.floor !== floor).sort((a, b) => Math.abs(a.floor - floor) - Math.abs(b.floor - floor) || a.requestedAt - b.requestedAt || a.floor - b.floor)[0];
    return nearest ? directionTo(floor, nearest.floor) : 0;
  }
  const ahead = requests.some((request) => (request.floor - floor) * direction > 0);
  const matchingHall = here.some((request) => request.direction === direction);
  const cabinHere = here.some((request) => request.direction === 0);
  const oppositeHall = here.some((request) => request.direction === -direction);
  if (ahead || matchingHall || cabinHere && !oppositeHall)
    return direction;
  return direction === 1 ? -1 : 1;
}
function servesAt(request, floor, direction) {
  return request.floor === floor && (request.direction === 0 || request.direction === direction);
}
function orderedStops(car, requests) {
  let remaining = requests.slice();
  let floor = car.state === "moving" && !car.ready ? car.targetFloor : car.floor;
  let direction = car.direction;
  const stops = [];
  while (remaining.length > 0) {
    direction = nextDirection(floor, direction, remaining);
    const afterStop = remaining.filter((request) => !servesAt(request, floor, direction));
    if (afterStop.length < remaining.length) {
      stops.push(floor);
      remaining = afterStop;
    } else {
      floor += direction;
    }
  }
  return stops;
}

// Building.ts
function hallKey(floor, direction) {
  return `${floor}:${direction}`;
}

class Building {
  elevators = [];
  hallCalls = new Map;
  elapsedMs = 0;
  completedTrips = 0;
  totalWaitMs = 0;
  constructor() {
    this.reset();
  }
  get averageWaitSeconds() {
    return this.completedTrips ? this.totalWaitMs / this.completedTrips / 1000 : 0;
  }
  get deferredCalls() {
    return [...this.hallCalls.values()].filter((call) => call.assignedTo === null).length;
  }
  reset() {
    this.elevators = Array.from({ length: NUM_ELEVATORS }, (_, id) => new Elevator(id));
    this.hallCalls.clear();
    this.elapsedMs = 0;
    this.completedTrips = 0;
    this.totalWaitMs = 0;
  }
  callHall(floor, direction) {
    if (!Number.isInteger(floor) || floor < 0 || floor >= NUM_FLOORS || direction !== 1 && direction !== -1 || floor === 0 && direction === -1 || floor === NUM_FLOORS - 1 && direction === 1)
      return;
    const key = hallKey(floor, direction);
    if (this.hallCalls.has(key))
      return;
    this.hallCalls.set(key, { floor, direction, requestedAt: this.elapsedMs, assignedTo: null });
    this.reconcile();
  }
  selectDestination(id, floor) {
    const car = this.elevators[id];
    if (!car || !Number.isInteger(floor) || floor < 0 || floor >= NUM_FLOORS)
      return;
    if (car.state === "doors" && car.floor === floor) {
      car.openDoors();
      return;
    }
    if (car.destinations.has(floor))
      return;
    car.destinations.set(floor, { floor, direction: 0, requestedAt: this.elapsedMs });
    this.reconcile();
  }
  callsFor(car) {
    return [...this.hallCalls.values()].filter((call) => call.assignedTo === car.id);
  }
  requestsFor(car) {
    return [...car.destinations.values(), ...this.callsFor(car)];
  }
  stopsFor(car) {
    return orderedStops(car, this.requestsFor(car));
  }
  dispatchPending() {
    for (const call of this.hallCalls.values()) {
      if (call.assignedTo !== null)
        continue;
      const car = selectElevator(call, this.elevators);
      if (!car)
        continue;
      call.assignedTo = car.id;
      if (car.state === "idle") {
        car.state = "moving";
        car.direction = directionTo(car.floor, call.floor) || call.direction;
      }
    }
  }
  complete(request) {
    this.completedTrips++;
    this.totalWaitMs += this.elapsedMs - request.requestedAt;
  }
  serviceFloor(car) {
    let serviced = false;
    const destination = car.destinations.get(car.floor);
    if (destination) {
      this.complete(destination);
      car.destinations.delete(car.floor);
      serviced = true;
    }
    for (const call of this.callsFor(car)) {
      if (servesAt(call, car.floor, car.direction)) {
        this.complete(call);
        this.hallCalls.delete(hallKey(call.floor, call.direction));
        serviced = true;
      }
    }
    if (serviced)
      car.openDoors();
    return serviced;
  }
  reconcile() {
    this.dispatchPending();
    for (const car of this.elevators) {
      if (!car.ready)
        continue;
      const requests = this.requestsFor(car);
      if (!requests.length) {
        car.setIdle();
        continue;
      }
      car.state = "moving";
      car.direction = nextDirection(car.floor, car.direction, requests);
    }
    this.dispatchPending();
    for (const car of this.elevators) {
      if (car.state === "doors") {
        this.serviceFloor(car);
      } else if (car.state === "moving" && car.ready) {
        if (!this.serviceFloor(car))
          car.move(car.direction);
      }
    }
  }
  advance(ms) {
    while (ms > 0) {
      const active = this.elevators.filter((car) => car.remainingMs > 0);
      if (!active.length) {
        this.elapsedMs += ms;
        return;
      }
      const step = Math.min(ms, ...active.map((car) => car.remainingMs));
      for (const car of active)
        car.advance(step);
      this.elapsedMs += step;
      ms -= step;
      const finished = active.filter((car) => car.remainingMs === 0);
      if (finished.length) {
        for (const car of finished)
          car.finishPhase();
        this.reconcile();
      }
    }
  }
}

// View.ts
var arrows = { "-1": "▼", 0: "—", 1: "▲" };
function element(tag, className = "", content = "") {
  const node = document.createElement(tag);
  if (className)
    node.className = className;
  if (content)
    node.textContent = content;
  return node;
}
function byId(id) {
  return document.getElementById(id);
}
function setText(node, content) {
  if (node.textContent !== content)
    node.textContent = content;
}
function setPressed(button, pressed) {
  const value = String(pressed);
  if (button.getAttribute("aria-pressed") !== value)
    button.setAttribute("aria-pressed", value);
}

class View {
  halls = new Map;
  displays = [];
  trips = byId("completed-trips");
  wait = byId("average-wait");
  pending = byId("pending-calls");
  deferred = byId("deferred-calls");
  clock = byId("simulation-time");
  constructor(onHall, onDestination) {
    byId("building-description").textContent = `${NUM_FLOORS} floors · ${NUM_ELEVATORS} elevators`;
    const board = byId("building-board");
    board.style.setProperty("--floor-count", String(NUM_FLOORS));
    board.style.setProperty("--elevator-count", String(NUM_ELEVATORS));
    const heading = byId("board-heading");
    const body = byId("board-body");
    const callHeading = element("div", "landing-heading");
    callHeading.append(element("span", "", "Floor"), element("span", "", "Hall calls"));
    heading.append(callHeading);
    const landings = element("div", "landings");
    for (let floor = NUM_FLOORS - 1;floor >= 0; floor--) {
      const row = element("div", "landing");
      const floorLabel = element("div", "floor-label");
      floorLabel.append(element("strong", "", String(floor)));
      if (floor === 0)
        floorLabel.append(element("small", "", "G"));
      row.append(floorLabel);
      const calls = element("div", "hall-buttons");
      for (const direction of [1, -1]) {
        if (floor === 0 && direction === -1 || floor === NUM_FLOORS - 1 && direction === 1)
          continue;
        const button = element("button", "hall-button", arrows[direction]);
        button.type = "button";
        button.dataset.floor = String(floor);
        button.dataset.direction = direction === 1 ? "up" : "down";
        button.setAttribute("aria-label", `Call ${direction === 1 ? "up" : "down"} from floor ${floor}`);
        button.title = button.getAttribute("aria-label");
        setPressed(button, false);
        button.addEventListener("click", () => onHall(floor, direction));
        this.halls.set(hallKey(floor, direction), button);
        calls.append(button);
      }
      row.append(calls);
      landings.append(row);
    }
    body.append(landings);
    for (let id = 0;id < NUM_ELEVATORS; id++) {
      const shaftHeading = element("div", "shaft-heading");
      shaftHeading.append(element("span", "shaft-id", `E${id}`), element("span", "shaft-name", `Elevator ${id}`));
      heading.append(shaftHeading);
      const shaft = element("div", "shaft");
      shaft.setAttribute("aria-label", `Elevator ${id} shaft`);
      const levels = element("div", "shaft-levels");
      for (let floor = NUM_FLOORS - 1;floor >= 0; floor--)
        levels.append(element("div", "shaft-level"));
      shaft.append(levels);
      const car = element("div", "car");
      car.dataset.elevator = String(id);
      const carReadout = element("div", "car-readout");
      const carFrame = element("div", "car-frame");
      const cabin = element("div", "car-interior");
      const leftDoor = element("div", "car-door left-door");
      const rightDoor = element("div", "car-door right-door");
      carFrame.append(cabin, leftDoor, rightDoor);
      car.append(carReadout, carFrame);
      shaft.append(car);
      body.append(shaft);
      const card = element("article", "elevator-card");
      card.dataset.elevator = String(id);
      card.setAttribute("aria-label", `Elevator ${id} controls`);
      const cardHeader = element("header", "card-header");
      const cardTitle = element("h3", "", `Elevator ${id}`);
      const state = element("span", "state-badge", "idle");
      cardHeader.append(cardTitle, state);
      const readout = element("div", "cabin-readout");
      const floorBlock = element("div", "readout-floor");
      const floor = element("strong", "current-floor", "0");
      floorBlock.append(element("span", "readout-label", "Current floor"), floor);
      const directionBlock = element("div", "readout-direction");
      const direction = element("strong", "direction-arrow", "—");
      directionBlock.append(element("span", "readout-label", "Direction"), direction);
      const doorBlock = element("div", "readout-doors");
      const doors = element("strong", "door-state", "closed");
      doorBlock.append(element("span", "readout-label", "Doors"), doors);
      readout.append(floorBlock, directionBlock, doorBlock);
      const destinationLabel = element("div", "card-label", "Destination");
      const keypad = element("div", "keypad");
      const buttons = [];
      for (let target = NUM_FLOORS - 1;target >= 0; target--) {
        const button = element("button", "destination-button", String(target));
        button.type = "button";
        button.dataset.floor = String(target);
        button.setAttribute("aria-label", `Elevator ${id}, select floor ${target}`);
        button.title = button.getAttribute("aria-label");
        setPressed(button, false);
        button.addEventListener("click", () => onDestination(id, target));
        buttons[target] = button;
        keypad.append(button);
      }
      const queueRow = element("div", "queue-row");
      const queue = element("div", "stop-queue", "No stops");
      queueRow.append(element("span", "card-label", "Pending stops"), queue);
      card.append(cardHeader, readout, destinationLabel, keypad, queueRow);
      byId("elevator-cards").append(card);
      this.displays.push({ car, carReadout, leftDoor, rightDoor, card, state, floor, direction, doors, queue, buttons });
    }
  }
  render(building) {
    for (const [key, button] of this.halls) {
      const call = building.hallCalls.get(key);
      setPressed(button, Boolean(call));
      button.dataset.assignment = call ? call.assignedTo === null ? "Waiting for assignment" : `Assigned to elevator ${call.assignedTo}` : "";
      button.title = [button.getAttribute("aria-label"), button.dataset.assignment].filter(Boolean).join(" · ");
    }
    for (const car of building.elevators) {
      const display = this.displays[car.id];
      display.car.style.setProperty("--position", String(car.position));
      display.car.dataset.door = car.doorState;
      display.car.dataset.state = car.state;
      display.leftDoor.style.transform = `translateX(${-car.doorOpenness * 100}%)`;
      display.rightDoor.style.transform = `translateX(${car.doorOpenness * 100}%)`;
      setText(display.carReadout, `${arrows[car.direction]}  ${car.floor}`);
      display.card.dataset.state = car.state;
      setText(display.state, car.state);
      setText(display.floor, String(car.floor));
      setText(display.direction, arrows[car.direction]);
      setText(display.doors, car.doorState);
      display.doors.dataset.door = car.doorState;
      for (let floor = 0;floor < NUM_FLOORS; floor++) {
        setPressed(display.buttons[floor], car.destinations.has(floor));
      }
      const stops = building.stopsFor(car);
      const queueKey = stops.join(",");
      if (display.queue.dataset.stops !== queueKey) {
        display.queue.dataset.stops = queueKey;
        display.queue.replaceChildren();
        if (stops.length) {
          stops.forEach((floor, index) => {
            if (index)
              display.queue.append(element("span", "queue-arrow", "›"));
            display.queue.append(element("span", "stop-chip", String(floor)));
          });
        } else {
          display.queue.append(element("span", "empty-queue", "No stops"));
        }
      }
    }
    setText(this.trips, String(building.completedTrips));
    setText(this.wait, building.averageWaitSeconds.toFixed(1));
    setText(this.pending, String(building.hallCalls.size));
    setText(this.deferred, String(building.deferredCalls));
    const seconds = Math.floor(building.elapsedMs / 1000);
    setText(this.clock, `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`);
  }
}

// script.ts
var building = new Building;
var speed = 1;
var paused = false;
var lastTime = performance.now();
function advanceTo(now) {
  const nextTime = Math.max(lastTime, now);
  if (!paused)
    building.advance((nextTime - lastTime) * speed);
  lastTime = nextTime;
}
var view = new View((floor, direction) => {
  advanceTo(performance.now());
  building.callHall(floor, direction);
  view.render(building);
}, (id, floor) => {
  advanceTo(performance.now());
  building.selectDestination(id, floor);
  view.render(building);
});
var pauseButton = document.getElementById("pause");
var pauseLabel = document.getElementById("pause-label");
var pauseIcon = document.getElementById("pause-icon");
var runStatus = document.getElementById("run-status");
var runLabel = document.getElementById("run-label");
var speedSelector = document.getElementById("speed");
speedSelector.value = "1";
pauseButton.addEventListener("click", () => {
  advanceTo(performance.now());
  paused = !paused;
  pauseLabel.textContent = paused ? "Resume" : "Pause";
  pauseIcon.className = paused ? "play-icon" : "pause-icon";
  runStatus.classList.toggle("paused", paused);
  runLabel.textContent = paused ? "Paused" : "Running";
  view.render(building);
});
document.getElementById("reset").addEventListener("click", () => {
  building.reset();
  lastTime = performance.now();
  view.render(building);
});
speedSelector.addEventListener("change", () => {
  advanceTo(performance.now());
  speed = Number(speedSelector.value);
  view.render(building);
});
function frame(now) {
  advanceTo(now);
  view.render(building);
  requestAnimationFrame(frame);
}
view.render(building);
requestAnimationFrame(frame);
