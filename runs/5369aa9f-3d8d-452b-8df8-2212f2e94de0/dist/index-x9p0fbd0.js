// src/config.ts
var FLOOR_COUNT = 10;
var ELEVATOR_COUNT = 4;
var DEFAULT_CONFIG = {
  floorCount: FLOOR_COUNT,
  elevatorCount: ELEVATOR_COUNT,
  capacity: 8,
  maxSpeed: 1.6,
  acceleration: 1.2,
  doorOpenSeconds: 0.7,
  doorCloseSeconds: 0.8,
  doorDwellSeconds: 2.4,
  transferSeconds: 0.35
};

// src/sim/planner.ts
var EPSILON = 0.000001;
function hallStops(stops, direction) {
  return direction === 1 ? stops.up : stops.down;
}
function allStops(stops) {
  return [...stops.car, ...stops.up, ...stops.down];
}
function hasStopBeyond(floor, direction, stops) {
  return allStops(stops).some((f) => (f - floor) * direction > 0);
}
function planNext(position, brakeDistance, heading, stops) {
  if (heading === 0) {
    let nearest = null;
    for (const f of allStops(stops)) {
      if (nearest === null || Math.abs(f - position) < Math.abs(nearest - position))
        nearest = f;
    }
    if (nearest === null)
      return null;
    if (Math.abs(nearest - position) < EPSILON) {
      return { floor: nearest, direction: stops.up.has(nearest) ? 1 : stops.down.has(nearest) ? -1 : 0 };
    }
    return planNext(position, brakeDistance, nearest > position ? 1 : -1, stops);
  }
  const reversed = heading === 1 ? -1 : 1;
  const directions = brakeDistance > 0 ? [heading] : [heading, reversed];
  for (const direction of directions) {
    const opposite = direction === 1 ? -1 : 1;
    const reach = (f) => (f - position) * direction;
    const ahead = (f) => reach(f) >= brakeDistance - EPSILON;
    const along = [...stops.car, ...hallStops(stops, direction)].filter(ahead);
    if (along.length > 0) {
      const floor = along.reduce((a, b) => reach(b) < reach(a) ? b : a);
      return { floor, direction };
    }
    const against = [...hallStops(stops, opposite)].filter(ahead);
    if (against.length > 0) {
      const floor = against.reduce((a, b) => reach(b) > reach(a) ? b : a);
      return { floor, direction: opposite };
    }
  }
  return null;
}
function serviceDirection(floor, arriving, stops) {
  if (arriving !== 0) {
    const reversed = arriving === 1 ? -1 : 1;
    if (hallStops(stops, arriving).has(floor) || hasStopBeyond(floor, arriving, stops))
      return arriving;
    if (hallStops(stops, reversed).has(floor) || hasStopBeyond(floor, reversed, stops))
      return reversed;
  }
  if (stops.up.has(floor))
    return 1;
  if (stops.down.has(floor))
    return -1;
  return 0;
}
function travelTime(distance, speed, config) {
  const { maxSpeed, acceleration } = config;
  const fromRest = distance + speed * speed / (2 * acceleration);
  const time = fromRest >= maxSpeed * maxSpeed / acceleration ? fromRest / maxSpeed + maxSpeed / acceleration : 2 * Math.sqrt(fromRest / acceleration);
  return Math.max(0, time - speed / acceleration);
}
function estimateArrival(snapshot, floor, direction, config) {
  const stops = {
    car: new Set(snapshot.stops.car),
    up: new Set(snapshot.stops.up),
    down: new Set(snapshot.stops.down)
  };
  hallStops(stops, direction).add(floor);
  const stopCost = config.doorOpenSeconds + config.doorDwellSeconds + config.doorCloseSeconds;
  let { position, speed, heading } = snapshot;
  let elapsed = snapshot.doorDelay;
  for (let i = 0;i < config.floorCount * 4; i++) {
    const brake = speed * speed / (2 * config.acceleration);
    const step = planNext(position, brake, heading, stops);
    if (!step) {
      if (speed === 0 || heading === 0)
        break;
      elapsed += speed / config.acceleration;
      position += brake * heading;
      speed = 0;
      continue;
    }
    elapsed += travelTime(Math.abs(step.floor - position), speed, config);
    position = step.floor;
    speed = 0;
    stops.car.delete(position);
    heading = serviceDirection(position, step.direction, stops);
    if (position === floor && heading === direction)
      return elapsed;
    if (heading !== 0)
      hallStops(stops, heading).delete(position);
    elapsed += stopCost;
  }
  return Number.POSITIVE_INFINITY;
}

// src/sim/dispatcher.ts
var FULL_CAR_PENALTY = 30;
var LOAD_PENALTY = 3;
var REASSIGN_MARGIN = 2;
function stopsFor(car, calls, ignore) {
  const stops = { car: new Set(car.carCalls), up: new Set, down: new Set };
  if (car.isFull)
    return stops;
  for (const call of calls) {
    if (call.carId !== car.id || call === ignore)
      continue;
    (call.direction === 1 ? stops.up : stops.down).add(call.floor);
  }
  return stops;
}
function eta(car, call, calls, config) {
  return estimateArrival({
    position: car.position,
    speed: Math.abs(car.velocity),
    heading: car.direction,
    doorDelay: car.doorDelay,
    stops: stopsFor(car, calls, call)
  }, call.floor, call.direction, config);
}
function cost(car, call, calls, config) {
  if (!car.inService)
    return Number.POSITIVE_INFINITY;
  const load = car.riders.length / config.capacity * LOAD_PENALTY;
  return eta(car, call, calls.values(), config) + load + (car.isFull ? FULL_CAR_PENALTY : 0);
}
function isCommitted(car, call) {
  if (!car.inService || car.isFull)
    return false;
  if (car.isStoppedAt(call.floor))
    return car.direction === call.direction;
  const gap = (call.floor - car.position) * Math.sign(car.velocity);
  return car.isMoving && gap > 0 && gap <= car.brakeDistance + 0.75;
}
function dispatch(call, cars, calls, config) {
  const current = call.carId === null ? undefined : cars[call.carId];
  if (current && isCommitted(current, call))
    return false;
  let best = null;
  let bestCost = Number.POSITIVE_INFINITY;
  for (const car of cars) {
    const c = cost(car, call, calls, config);
    if (c < bestCost) {
      best = car;
      bestCost = c;
    }
  }
  if (current && current.inService && best !== current) {
    if (bestCost > cost(current, call, calls, config) - REASSIGN_MARGIN)
      return false;
  }
  const next = best ? best.id : null;
  if (next === call.carId)
    return false;
  call.carId = next;
  return true;
}

// src/sim/elevator.ts
var LEVEL_TOLERANCE = 0.0001;
var DWELL_AFTER_TRANSFER = 1;

class Elevator {
  id;
  config;
  position = 0;
  velocity = 0;
  direction = 0;
  door = "closed";
  doorOpenness = 0;
  dwellLeft = 0;
  transferLeft = 0;
  inService = true;
  floorsTravelled = 0;
  carCalls = new Set;
  riders = [];
  constructor(id, config) {
    this.id = id;
    this.config = config;
  }
  get floor() {
    return Math.round(this.position);
  }
  get isMoving() {
    return this.velocity !== 0;
  }
  get isFull() {
    return this.riders.length >= this.config.capacity;
  }
  get brakeDistance() {
    return this.velocity * this.velocity / (2 * this.config.acceleration);
  }
  isStoppedAt(floor) {
    return !this.isMoving && Math.abs(this.position - floor) < LEVEL_TOLERANCE;
  }
  openDoors() {
    if (!this.isStoppedAt(this.floor))
      return false;
    if (this.door === "open")
      this.dwellLeft = this.config.doorDwellSeconds;
    else
      this.door = "opening";
    return true;
  }
  closeDoors() {
    if (this.door === "open")
      this.dwellLeft = 0;
  }
  get doorDelay() {
    const { doorOpenSeconds, doorCloseSeconds, doorDwellSeconds } = this.config;
    switch (this.door) {
      case "closed":
        return 0;
      case "opening":
        return (1 - this.doorOpenness) * doorOpenSeconds + doorDwellSeconds + doorCloseSeconds;
      case "open":
        return Math.max(0, this.dwellLeft) + doorCloseSeconds;
      case "closing":
        return this.doorOpenness * doorCloseSeconds;
    }
  }
  update(dt, host) {
    if (this.door === "closed")
      this.drive(dt, host);
    else
      this.updateDoors(dt, host);
  }
  updateDoors(dt, host) {
    switch (this.door) {
      case "opening":
        this.doorOpenness = Math.min(1, this.doorOpenness + dt / this.config.doorOpenSeconds);
        if (this.doorOpenness === 1) {
          this.door = "open";
          this.dwellLeft = this.config.doorDwellSeconds;
          this.transferLeft = 0;
        }
        break;
      case "open":
        this.transferLeft -= dt;
        if (this.transferLeft <= 0 && host.transfer(this)) {
          this.transferLeft = this.config.transferSeconds;
          this.dwellLeft = Math.max(this.dwellLeft, DWELL_AFTER_TRANSFER);
          break;
        }
        this.dwellLeft -= dt;
        if (this.dwellLeft <= 0)
          this.door = "closing";
        break;
      case "closing":
        this.doorOpenness = Math.max(0, this.doorOpenness - dt / this.config.doorCloseSeconds);
        if (this.doorOpenness === 0)
          this.door = "closed";
        break;
    }
  }
  drive(dt, host) {
    const moving = this.isMoving;
    const heading = moving ? this.velocity > 0 ? 1 : -1 : this.direction;
    const step = planNext(this.position, this.brakeDistance, heading, host.stopsFor(this));
    let target;
    if (step) {
      target = step.floor;
    } else {
      if (!moving)
        this.direction = 0;
      if (!moving)
        target = this.floor;
      else if (heading > 0)
        target = Math.ceil(this.position + this.brakeDistance - LEVEL_TOLERANCE);
      else
        target = Math.floor(this.position - this.brakeDistance + LEVEL_TOLERANCE);
    }
    const distance = Math.abs(target - this.position);
    if (distance < LEVEL_TOLERANCE) {
      this.halt(target);
      if (step)
        host.arrive(this, step.direction);
      return;
    }
    const sign = target > this.position ? 1 : -1;
    const { acceleration, maxSpeed } = this.config;
    const slowdown = acceleration * dt;
    const brakingLimit = Math.sqrt(slowdown * slowdown + 2 * acceleration * distance) - slowdown;
    const speed = Math.min(Math.abs(this.velocity) + slowdown, maxSpeed, brakingLimit);
    this.direction = sign;
    if (speed * dt >= distance - LEVEL_TOLERANCE) {
      this.floorsTravelled += distance;
      this.halt(target);
      if (step)
        host.arrive(this, step.direction);
      else
        this.direction = 0;
      return;
    }
    this.position += sign * speed * dt;
    this.velocity = sign * speed;
    this.floorsTravelled += speed * dt;
  }
  halt(floor) {
    this.position = floor;
    this.velocity = 0;
  }
}

// src/sim/traffic.ts
var PEAK_SHARE = 0.85;
var LOBBY_SHARE = 0.35;
var randomInt = (min, max) => min + Math.floor(Math.random() * (max - min + 1));
function randomTrip(pattern, floorCount) {
  const top = floorCount - 1;
  if (pattern === "up-peak" && Math.random() < PEAK_SHARE) {
    return { origin: 0, destination: randomInt(1, top) };
  }
  if (pattern === "down-peak" && Math.random() < PEAK_SHARE) {
    return { origin: randomInt(1, top), destination: 0 };
  }
  const origin = Math.random() < LOBBY_SHARE ? 0 : randomInt(0, top);
  let destination = randomInt(0, top - 1);
  if (destination >= origin)
    destination++;
  return { origin, destination };
}

class TrafficGenerator {
  enabled = false;
  pattern = "mixed";
  perMinute = 20;
  countdown = 0.2;
  step(dt, floorCount, spawn) {
    if (!this.enabled)
      return;
    this.countdown -= dt * this.perMinute / 60;
    while (this.countdown <= 0) {
      this.countdown += -Math.log(1 - Math.random());
      spawn(randomTrip(this.pattern, floorCount));
    }
  }
}

// src/sim/simulation.ts
var REBALANCE_SECONDS = 0.5;
var LOG_LIMIT = 40;
var HISTORY_LIMIT = 40;
var emptyStats = () => ({
  callsAnswered: 0,
  totalResponse: 0,
  longestResponse: 0,
  recentResponses: [],
  boarded: 0,
  totalWait: 0,
  delivered: 0,
  totalJourney: 0
});
var floorName = (floor) => floor === 0 ? "G" : String(floor);
var arrow = (heading) => heading === 1 ? "▲" : heading === -1 ? "▼" : "";
var callKey = (floor, direction) => `${floor}:${direction}`;
var directionOf = (p) => p.destination > p.origin ? 1 : -1;

class Simulation {
  config;
  time = 0;
  cars = [];
  waiting = [];
  hallCalls = new Map;
  traffic = new TrafficGenerator;
  log = [];
  stats = emptyStats();
  nextId = 1;
  rebalanceIn = 0;
  constructor(config) {
    this.config = config;
    if (config.floorCount < 2 || config.elevatorCount < 1) {
      throw new Error("The building needs at least 2 floors and 1 elevator.");
    }
    this.reset();
  }
  reset() {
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
  step(dt) {
    this.time += dt;
    this.traffic.step(dt, this.config.floorCount, (trip) => this.addPassenger(trip.origin, trip.destination));
    this.recallForWaiting();
    this.rebalanceIn -= dt;
    if (this.rebalanceIn <= 0) {
      this.rebalanceIn = REBALANCE_SECONDS;
      this.rebalance();
    }
    for (const car of this.cars)
      car.update(dt, this);
  }
  pressHall(floor, direction) {
    const top = this.config.floorCount - 1;
    if (floor < 0 || floor > top || floor === 0 && direction === -1 || floor === top && direction === 1)
      return;
    const key = callKey(floor, direction);
    if (this.hallCalls.has(key))
      return;
    const here = this.cars.find((c) => c.inService && !c.isFull && c.door !== "closed" && c.isStoppedAt(floor) && (c.direction === direction || c.direction === 0));
    if (here) {
      here.direction = direction;
      here.openDoors();
      return;
    }
    const call = { floor, direction, createdAt: this.time, carId: null };
    this.hallCalls.set(key, call);
    dispatch(call, this.cars, this.hallCalls, this.config);
    const who = call.carId === null ? "no car in service" : `car ${call.carId}`;
    this.record(`Hall ${floorName(floor)} ${arrow(direction)} → ${who}`);
  }
  pressCar(carId, floor) {
    const car = this.cars[carId];
    if (!car || floor < 0 || floor >= this.config.floorCount)
      return;
    if (car.isStoppedAt(floor)) {
      car.openDoors();
    } else if (!car.carCalls.has(floor)) {
      car.carCalls.add(floor);
      this.record(`Car ${carId}: floor ${floorName(floor)} selected`);
    }
  }
  openDoor(carId) {
    this.cars[carId]?.openDoors();
  }
  closeDoor(carId) {
    this.cars[carId]?.closeDoors();
  }
  setInService(carId, inService) {
    const car = this.cars[carId];
    if (!car || car.inService === inService)
      return;
    car.inService = inService;
    this.record(`Car ${carId} ${inService ? "back in service" : "out of service"}`);
    this.rebalance();
  }
  addPassenger(origin, destination) {
    if (origin === destination)
      return;
    this.waiting[origin].push({ id: this.nextId++, origin, destination, spawnedAt: this.time });
  }
  get waitingCount() {
    return this.waiting.reduce((sum, list) => sum + list.length, 0);
  }
  callEta(call) {
    if (call.carId === null)
      return null;
    return eta(this.cars[call.carId], call, this.hallCalls.values(), this.config);
  }
  stopsFor(car) {
    return stopsFor(car, this.hallCalls.values());
  }
  arrive(car, arriving) {
    const floor = car.floor;
    const stops = this.stopsFor(car);
    car.carCalls.delete(floor);
    stops.car.delete(floor);
    car.direction = serviceDirection(floor, arriving, stops);
    const leaving = car.riders.filter((p) => p.destination === floor).length;
    const hasRoom = car.riders.length - leaving < this.config.capacity;
    if (car.inService && hasRoom && car.direction !== 0) {
      this.answer(floor, car.direction);
    }
    this.record(`Car ${car.id} arrived at ${floorName(floor)} ${arrow(car.direction)}`.trimEnd());
    car.openDoors();
  }
  transfer(car) {
    const floor = car.floor;
    const exiting = car.riders.findIndex((p) => p.destination === floor);
    if (exiting >= 0) {
      const [rider] = car.riders.splice(exiting, 1);
      this.stats.delivered++;
      this.stats.totalJourney += this.time - rider.spawnedAt;
      return true;
    }
    if (!car.inService || car.isFull)
      return false;
    const queue = this.waiting[floor];
    const next = queue.findIndex((p) => car.direction === 0 || directionOf(p) === car.direction);
    if (next < 0)
      return false;
    const [passenger] = queue.splice(next, 1);
    car.direction = directionOf(passenger);
    car.riders.push(passenger);
    car.carCalls.add(passenger.destination);
    this.stats.boarded++;
    this.stats.totalWait += this.time - passenger.spawnedAt;
    this.answer(floor, car.direction);
    return true;
  }
  answer(floor, direction) {
    const key = callKey(floor, direction);
    const call = this.hallCalls.get(key);
    if (!call)
      return;
    this.hallCalls.delete(key);
    const response = this.time - call.createdAt;
    const stats = this.stats;
    stats.callsAnswered++;
    stats.totalResponse += response;
    stats.longestResponse = Math.max(stats.longestResponse, response);
    stats.recentResponses.push(response);
    if (stats.recentResponses.length > HISTORY_LIMIT)
      stats.recentResponses.shift();
  }
  recallForWaiting() {
    this.waiting.forEach((queue, floor) => {
      for (const passenger of queue) {
        const direction = directionOf(passenger);
        if (this.hallCalls.has(callKey(floor, direction)))
          continue;
        const boarding = this.cars.some((c) => c.inService && !c.isFull && (c.door === "open" || c.door === "opening") && c.isStoppedAt(floor) && c.direction === direction);
        if (!boarding)
          this.pressHall(floor, direction);
      }
    });
  }
  rebalance() {
    for (const call of this.hallCalls.values()) {
      const before = call.carId;
      if (dispatch(call, this.cars, this.hallCalls, this.config) && before !== null && call.carId !== null) {
        this.record(`Hall ${floorName(call.floor)} ${arrow(call.direction)} moved: car ${before} → ${call.carId}`);
      }
    }
  }
  record(message) {
    this.log.unshift({ id: this.nextId++, time: this.time, message });
    if (this.log.length > LOG_LIMIT)
      this.log.pop();
  }
}

// src/ui/dom.ts
function el(tag, className = "", text = "") {
  const node = document.createElement(tag);
  if (className)
    node.className = className;
  if (text)
    node.textContent = text;
  return node;
}
function button(className, text, label, onClick) {
  const node = el("button", className, text);
  node.type = "button";
  node.setAttribute("aria-label", label);
  node.title = label;
  node.addEventListener("click", onClick);
  return node;
}
function byId(id) {
  const node = document.getElementById(id);
  if (!node)
    throw new Error(`Missing element #${id}`);
  return node;
}
function setText(node, text) {
  if (node.textContent !== text)
    node.textContent = text;
}
function toggle(node, className, on) {
  if (node.classList.contains(className) !== on)
    node.classList.toggle(className, on);
}
function setData(node, key, value) {
  if (node.dataset[key] !== value)
    node.dataset[key] = value;
}
var carHue = (id) => (188 + id * 79) % 360;

// src/ui/building.ts
var VISIBLE_QUEUE = 6;
var VISIBLE_RIDERS = 8;

class BuildingView {
  sim;
  landings = [];
  shafts = [];
  queueKeys = [];
  constructor(root, sim, onSelectCar) {
    this.sim = sim;
    const { floorCount, elevatorCount } = sim.config;
    root.style.setProperty("--floors", String(floorCount));
    root.style.setProperty("--cars", String(elevatorCount));
    const header = el("div", "tower-row tower-head");
    header.append(el("div"), el("div", "head-label", "Call"), el("div", "head-label", "Waiting"));
    const heads = el("div", "shaft-row");
    const body = el("div", "tower-row tower-body");
    const numbers = el("div", "column");
    const calls = el("div", "column");
    const queues = el("div", "column");
    const shaftRow = el("div", "shaft-row");
    for (let floor = floorCount - 1;floor >= 0; floor--) {
      const name = floorName(floor);
      const call = (direction, exists) => {
        if (!exists)
          return null;
        const word = direction === 1 ? "up" : "down";
        return button(`hall-button ${word}`, arrow(direction), `Call ${word} from floor ${name}`, () => sim.pressHall(floor, direction));
      };
      const up = call(1, floor < floorCount - 1);
      const down = call(-1, floor > 0);
      const buttons = el("div", "cell hall-buttons");
      buttons.append(up ?? el("span", "hall-spacer"), down ?? el("span", "hall-spacer"));
      const queue = el("div", "cell queue");
      numbers.append(el("div", "cell floor-number", name));
      calls.append(buttons);
      queues.append(queue);
      this.landings[floor] = { floor, up, down, queue };
    }
    for (let id = 0;id < elevatorCount; id++) {
      const head = button("shaft-head", "", `Show controls for car ${id}`, () => onSelectCar(id));
      head.style.setProperty("--hue", String(carHue(id)));
      const headFloor = el("strong", "head-floor");
      const headArrow = el("span", "head-arrow");
      const readout = el("span", "head-readout");
      readout.append(headArrow, headFloor);
      head.append(el("span", "head-name", `Car ${id}`), readout);
      heads.append(head);
      const shaft = el("div", "shaft");
      shaft.style.setProperty("--hue", String(carHue(id)));
      const markers = [];
      for (let floor = 0;floor < floorCount; floor++) {
        const marker = el("i", "marker");
        marker.style.setProperty("--level", String(floor));
        markers.push(marker);
        shaft.append(marker);
      }
      const slot = el("div", "car-slot");
      const car = el("div", "car");
      const riders = el("div", "riders");
      const doorLeft = el("div", "door left");
      const doorRight = el("div", "door right");
      car.append(riders, doorLeft, doorRight);
      car.addEventListener("click", () => onSelectCar(id));
      slot.append(car);
      shaft.append(slot);
      shaftRow.append(shaft);
      this.shafts.push({ head, headFloor, headArrow, slot, car, riders, doorLeft, doorRight, markers, riderKey: "" });
    }
    header.append(heads);
    body.append(numbers, calls, queues, shaftRow);
    root.replaceChildren(header, body);
  }
  invalidate() {
    this.queueKeys = [];
    for (const shaft of this.shafts)
      shaft.riderKey = "";
  }
  render(selectedCar) {
    const { sim } = this;
    for (const { floor, up, down, queue } of this.landings) {
      for (const [node, direction] of [[up, 1], [down, -1]]) {
        if (!node)
          continue;
        const call = sim.hallCalls.get(`${floor}:${direction}`);
        const assigned = call && call.carId !== null ? call.carId : null;
        toggle(node, "lit", call !== undefined);
        setData(node, "car", assigned === null ? "" : String(assigned));
        const hue = assigned === null ? "" : String(carHue(assigned));
        if (node.style.getPropertyValue("--hue") !== hue)
          node.style.setProperty("--hue", hue);
      }
      this.renderQueue(floor, queue);
    }
    sim.cars.forEach((car, id) => {
      const shaft = this.shafts[id];
      shaft.slot.style.transform = `translate3d(0, ${-car.position * 100}%, 0)`;
      const shift = car.doorOpenness * 92;
      shaft.doorLeft.style.transform = `translateX(${-shift}%)`;
      shaft.doorRight.style.transform = `translateX(${shift}%)`;
      setText(shaft.headFloor, floorName(car.floor));
      setText(shaft.headArrow, arrow(car.direction));
      toggle(shaft.head, "selected", id === selectedCar);
      toggle(shaft.head, "off", !car.inService);
      toggle(shaft.car, "off", !car.inService);
      toggle(shaft.car, "selected", id === selectedCar);
      toggle(shaft.car, "open", car.door !== "closed");
      const riderKey = car.riders.map((p) => p.destination).join(",");
      if (riderKey !== shaft.riderKey) {
        shaft.riderKey = riderKey;
        shaft.riders.replaceChildren(...car.riders.slice(0, VISIBLE_RIDERS).map(() => el("i", "rider")));
      }
      const stops = sim.stopsFor(car);
      shaft.markers.forEach((marker, floor) => {
        toggle(marker, "car-call", stops.car.has(floor));
        toggle(marker, "hall-call", stops.up.has(floor) || stops.down.has(floor));
      });
    });
  }
  renderQueue(floor, node) {
    const waiting = this.sim.waiting[floor];
    const key = waiting.map((p) => p.destination).join(",");
    if (key === this.queueKeys[floor])
      return;
    this.queueKeys[floor] = key;
    const people = waiting.slice(0, VISIBLE_QUEUE).map((p) => {
      const person = el("span", `person ${p.destination > floor ? "up" : "down"}`, floorName(p.destination));
      person.title = `Going to floor ${floorName(p.destination)}`;
      return person;
    });
    if (waiting.length > VISIBLE_QUEUE)
      people.push(el("span", "overflow", `+${waiting.length - VISIBLE_QUEUE}`));
    node.replaceChildren(...people);
  }
}

// src/ui/dashboard.ts
var seconds = (value) => `${value.toFixed(1)}s`;
var average = (total, count) => count ? seconds(total / count) : "—";
var clock = (time) => {
  const whole = Math.floor(time);
  return `${String(Math.floor(whole / 60)).padStart(2, "0")}:${String(whole % 60).padStart(2, "0")}`;
};

class Dashboard {
  sim;
  clock = byId("clock");
  metrics = byId("metrics");
  spark = byId("spark");
  queue = byId("call-queue");
  log = byId("event-log");
  values = [];
  logHead = -1;
  sparkKey = "";
  definitions = [
    ["Calls answered", (s) => String(s.stats.callsAnswered)],
    ["Avg response", (s) => average(s.stats.totalResponse, s.stats.callsAnswered)],
    ["Worst response", (s) => s.stats.callsAnswered ? seconds(s.stats.longestResponse) : "—"],
    ["Waiting now", (s) => String(s.waitingCount)],
    ["Trips completed", (s) => String(s.stats.delivered)],
    ["Avg wait", (s) => average(s.stats.totalWait, s.stats.boarded)],
    ["Avg journey", (s) => average(s.stats.totalJourney, s.stats.delivered)],
    ["Floors travelled", (s) => String(Math.round(s.cars.reduce((sum, c) => sum + c.floorsTravelled, 0)))]
  ];
  constructor(sim) {
    this.sim = sim;
    for (const [label] of this.definitions) {
      const tile = el("div", "metric");
      const value = el("strong");
      tile.append(value, el("span", "", label));
      this.metrics.append(tile);
      this.values.push(value);
    }
  }
  invalidate() {
    this.logHead = -1;
    this.sparkKey = "";
  }
  render() {
    const { sim } = this;
    setText(this.clock, clock(sim.time));
    this.definitions.forEach(([, read], i) => setText(this.values[i], read(sim)));
    this.renderSpark();
    this.renderQueue();
    this.renderLog();
  }
  renderSpark() {
    const { recentResponses, callsAnswered } = this.sim.stats;
    const key = `${callsAnswered}`;
    if (key === this.sparkKey)
      return;
    this.sparkKey = key;
    const peak = Math.max(10, ...recentResponses);
    this.spark.replaceChildren(...recentResponses.map((value) => {
      const bar = el("i");
      bar.style.height = `${Math.max(4, value / peak * 100)}%`;
      bar.title = seconds(value);
      return bar;
    }));
    if (recentResponses.length === 0)
      this.spark.append(el("span", "empty", "No calls answered yet"));
  }
  renderQueue() {
    const calls = [...this.sim.hallCalls.values()].sort((a, b) => a.createdAt - b.createdAt);
    if (calls.length === 0) {
      if (!this.queue.querySelector(".empty"))
        this.queue.replaceChildren(el("li", "empty", "No pending hall calls"));
      return;
    }
    const rows = calls.map((call) => {
      const row = el("li");
      const car = el("span", "chip", call.carId === null ? "unassigned" : `Car ${call.carId}`);
      if (call.carId !== null)
        car.style.setProperty("--hue", String(carHue(call.carId)));
      const eta = this.sim.callEta(call);
      row.append(el("strong", "", `${floorName(call.floor)} ${arrow(call.direction)}`), car, el("span", "", `waited ${seconds(this.sim.time - call.createdAt)}`), el("span", "eta", eta === null || !Number.isFinite(eta) ? "—" : `ETA ${Math.ceil(eta)}s`));
      return row;
    });
    this.queue.replaceChildren(...rows);
  }
  renderLog() {
    const head = this.sim.log[0]?.id ?? 0;
    if (head === this.logHead)
      return;
    this.logHead = head;
    this.log.replaceChildren(...this.sim.log.map((entry) => {
      const row = el("li");
      row.append(el("time", "", clock(entry.time)), el("span", "", entry.message));
      return row;
    }));
  }
}

// src/ui/panels.ts
function describe(car) {
  if (car.door === "opening")
    return "Doors opening";
  if (car.door === "closing")
    return "Doors closing";
  if (car.door === "open")
    return "Doors open";
  if (car.isMoving)
    return car.velocity > 0 ? "Going up" : "Going down";
  return car.inService ? "Idle" : "Out of service";
}

class CarPanels {
  sim;
  panels = [];
  constructor(root, sim, onSelectCar) {
    this.sim = sim;
    const { floorCount, elevatorCount } = sim.config;
    root.replaceChildren();
    for (let id = 0;id < elevatorCount; id++) {
      const panel = el("article", "panel");
      panel.style.setProperty("--hue", String(carHue(id)));
      panel.addEventListener("pointerdown", () => onSelectCar(id));
      const floor = el("strong", "display-floor");
      const direction = el("span", "display-arrow");
      const status = el("span", "display-status");
      const display = el("div", "display");
      display.append(floor, direction, status);
      const load = el("span", "load-text");
      const loadFill = el("i");
      const loadBar = el("div", "load-bar");
      loadBar.append(loadFill);
      const loadRow = el("div", "load");
      loadRow.append(loadBar, load);
      const pad = el("div", "keypad");
      const keys = [];
      for (let f = 0;f < floorCount; f++) {
        const key = button("key", floorName(f), `Car ${id}: go to floor ${floorName(f)}`, () => sim.pressCar(id, f));
        keys.push(key);
        pad.append(key);
      }
      const open = button("door-key", "◀ ▶", `Car ${id}: open doors`, () => sim.openDoor(id));
      const close = button("door-key", "▶ ◀", `Car ${id}: close doors`, () => sim.closeDoor(id));
      const doors = el("div", "door-keys");
      doors.append(open, close);
      const service = el("input");
      service.type = "checkbox";
      service.addEventListener("change", () => sim.setInService(id, service.checked));
      const serviceLabel = el("label", "service");
      serviceLabel.append(service, "In service");
      const title = el("header");
      title.append(el("h3", "", `Car ${id}`), serviceLabel);
      panel.append(title, display, loadRow, pad, doors);
      root.append(panel);
      this.panels.push({ root: panel, floor, arrow: direction, status, load, loadFill, keys, open, close, service });
    }
  }
  reveal(id) {
    this.panels[id]?.root.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
  render(selectedCar) {
    const { capacity } = this.sim.config;
    this.sim.cars.forEach((car, id) => {
      const panel = this.panels[id];
      setText(panel.floor, floorName(car.floor));
      setText(panel.arrow, arrow(car.direction));
      setText(panel.status, describe(car));
      setText(panel.load, `${car.riders.length}/${capacity}`);
      const width = `${car.riders.length / capacity * 100}%`;
      if (panel.loadFill.style.width !== width)
        panel.loadFill.style.width = width;
      panel.keys.forEach((key, floor) => {
        toggle(key, "lit", car.carCalls.has(floor));
        toggle(key, "here", car.floor === floor);
      });
      panel.open.disabled = !car.isStoppedAt(car.floor);
      panel.close.disabled = car.door !== "open";
      if (panel.service.checked !== car.inService)
        panel.service.checked = car.inService;
      toggle(panel.root, "selected", id === selectedCar);
      toggle(panel.root, "off", !car.inService);
    });
  }
}

// script.ts
var STEP = 1 / 60;
var MAX_FRAME = 0.1;
var DASHBOARD_INTERVAL_MS = 150;
var BURST_SIZE = 8;
var sim = new Simulation(DEFAULT_CONFIG);
var paused = false;
var speed = 1;
var selectedCar = 0;
var dashboardDue = 0;
function selectCar(id) {
  selectedCar = id;
}
var building = new BuildingView(byId("building"), sim, (id) => {
  selectCar(id);
  panels.reveal(id);
});
var panels = new CarPanels(byId("panels"), sim, selectCar);
var dashboard = new Dashboard(sim);
byId("summary").textContent = `${sim.config.floorCount} floors · ${sim.config.elevatorCount} cars`;
var pauseButton = byId("pause");
function setPaused(value) {
  paused = value;
  setText(pauseButton, paused ? "Resume" : "Pause");
  pauseButton.setAttribute("aria-pressed", String(paused));
  toggle(document.body, "paused", paused);
}
pauseButton.addEventListener("click", () => setPaused(!paused));
var speedButtons = [...document.querySelectorAll("[data-speed]")];
function setSpeed(value) {
  speed = value;
  for (const b of speedButtons)
    b.setAttribute("aria-pressed", String(Number(b.dataset.speed) === speed));
}
for (const b of speedButtons)
  b.addEventListener("click", () => setSpeed(Number(b.dataset.speed)));
setSpeed(1);
function reset() {
  sim.reset();
  building.invalidate();
  dashboard.invalidate();
  dashboardDue = 0;
  setPaused(false);
}
byId("reset").addEventListener("click", reset);
var trafficToggle = byId("traffic-on");
var patternSelect = byId("traffic-pattern");
var rateSlider = byId("traffic-rate");
var rateLabel = byId("traffic-rate-label");
function syncTraffic() {
  sim.traffic.enabled = trafficToggle.checked;
  sim.traffic.pattern = patternSelect.value;
  sim.traffic.perMinute = Number(rateSlider.value);
  setText(rateLabel, `${rateSlider.value} / min`);
}
for (const control of [trafficToggle, patternSelect, rateSlider])
  control.addEventListener("input", syncTraffic);
syncTraffic();
byId("burst").addEventListener("click", () => {
  for (let i = 0;i < BURST_SIZE; i++) {
    const { origin, destination } = randomTrip(sim.traffic.pattern, sim.config.floorCount);
    sim.addPassenger(origin, destination);
  }
});
document.addEventListener("keydown", (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey || event.repeat)
    return;
  if (event.target instanceof Element && event.target.closest("button, input, select"))
    return;
  if (event.code === "Space") {
    event.preventDefault();
    setPaused(!paused);
  } else if (event.key === "r") {
    reset();
  } else if (event.key === "t") {
    trafficToggle.checked = !trafficToggle.checked;
    syncTraffic();
  }
});
var previous = performance.now();
var backlog = 0;
function frame(now) {
  const elapsed = Math.max(0, Math.min((now - previous) / 1000, MAX_FRAME));
  previous = now;
  if (!paused)
    backlog += elapsed * speed;
  while (backlog >= STEP) {
    sim.step(STEP);
    backlog -= STEP;
  }
  building.render(selectedCar);
  panels.render(selectedCar);
  if (now >= dashboardDue) {
    dashboard.render();
    dashboardDue = now + DASHBOARD_INTERVAL_MS;
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
