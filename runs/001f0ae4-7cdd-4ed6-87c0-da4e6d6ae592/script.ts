const FLOOR_COUNT = 10;
const ELEVATOR_COUNT = 4;

const FLOOR_HEIGHT = 62;
const CAR_SPEED = 1.65;
const DOOR_SECONDS = 0.55;
const DWELL_SECONDS = 1.8;
const CAPACITY = 8;
const TOP_FLOOR = FLOOR_COUNT - 1;
const CAR_COLORS = ["#f1a84b", "#65d3b5", "#8da6ff", "#c69bea", "#ef8f8f", "#77cbea"];

type Direction = -1 | 0 | 1;
type Phase = "idle" | "moving" | "opening" | "dwell" | "closing";

interface HallCall {
  id: number;
  floor: number;
  direction: Exclude<Direction, 0>;
  createdAt: number;
  assignedTo: number;
  destinations: number[];
}

interface Elevator {
  id: number;
  position: number;
  direction: Direction;
  lastDirection: Exclude<Direction, 0>;
  phase: Phase;
  stops: Set<number>;
  passengers: number[];
  doorProgress: number;
  timer: number;
  nextTarget: number | null;
}

interface Activity {
  id: number;
  message: string;
  symbol: string;
  color: string;
  time: number;
}

function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
}

function floorLabel(floor: number): string {
  return floor === 0 ? "G" : floor.toString().padStart(2, "0");
}

function formatSeconds(seconds: number): string {
  return `${Math.max(0, Math.round(seconds))}`;
}

function formatEventTime(seconds: number): string {
  const minutes = Math.floor(seconds / 60).toString().padStart(2, "0");
  const remainder = Math.floor(seconds % 60).toString().padStart(2, "0");
  return `${minutes}:${remainder}`;
}

const root = document.documentElement;
root.style.setProperty("--floor-count", FLOOR_COUNT.toString());
root.style.setProperty("--elevator-count", ELEVATOR_COUNT.toString());
root.style.setProperty("--floor-height", `${FLOOR_HEIGHT}px`);
byId("building-summary").textContent = `${FLOOR_COUNT} FLOORS · ${ELEVATOR_COUNT} CARS`;

const floorColumn = byId("floor-column");
const hallColumn = byId("hall-column");
const shafts = byId("shafts");
const shaftTabs = byId("shaft-tabs");
const carSelector = byId("car-selector");
const destinationGrid = byId("destination-grid");
const activityList = byId("activity-list");
const occupancyBars = byId("occupancy-bars");
const hallButtons = new Map<string, HTMLButtonElement>();
const floorRows = new Map<number, HTMLElement>();
const carElements: HTMLButtonElement[] = [];
const shaftTabElements: HTMLButtonElement[] = [];
const carSelectElements: HTMLButtonElement[] = [];
const destinationElements: HTMLButtonElement[] = [];

function floorName(floor: number): string {
  if (floor === 0) return "Lobby";
  if (floor === TOP_FLOOR) return "Sky lounge";
  return `Level ${floorLabel(floor)}`;
}

function buildInterface(): void {
  const upIcon = '<svg viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="m3 7 3-3 3 3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const downIcon = '<svg viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="m3 5 3 3 3-3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  for (let floor = TOP_FLOOR; floor >= 0; floor -= 1) {
    const floorRow = document.createElement("div");
    floorRow.className = "floor-row";
    const number = document.createElement("span");
    number.className = "floor-number";
    number.textContent = floorLabel(floor);
    const name = document.createElement("span");
    name.className = "floor-name";
    name.textContent = floorName(floor);
    floorRow.append(number, name);
    floorColumn.append(floorRow);
    floorRows.set(floor, floorRow);

    const hallCell = document.createElement("div");
    hallCell.className = "hall-cell";
    const directions: Exclude<Direction, 0>[] = [1, -1];
    for (const direction of directions) {
      const button = document.createElement("button");
      button.className = "hall-button";
      button.innerHTML = direction === 1 ? upIcon : downIcon;
      button.disabled = (floor === TOP_FLOOR && direction === 1) || (floor === 0 && direction === -1);
      button.setAttribute("aria-label", `Call elevator at floor ${floorLabel(floor)} going ${direction === 1 ? "up" : "down"}`);
      button.addEventListener("click", () => createHallCall(floor, direction));
      hallButtons.set(`${floor}:${direction}`, button);
      hallCell.append(button);
    }
    hallColumn.append(hallCell);
  }

  for (let id = 0; id < ELEVATOR_COUNT; id += 1) {
    const color = CAR_COLORS[id % CAR_COLORS.length];
    const tab = document.createElement("button");
    tab.className = "shaft-tab";
    tab.style.setProperty("--car-color", color);
    tab.innerHTML = `<i></i><span>CAR ${(id + 1).toString().padStart(2, "0")}</span>`;
    tab.addEventListener("click", () => selectCar(id));
    shaftTabs.append(tab);
    shaftTabElements.push(tab);

    const shaft = document.createElement("div");
    shaft.className = "shaft";
    const car = document.createElement("button");
    car.className = "elevator-car";
    car.style.setProperty("--car-color", color);
    car.setAttribute("aria-label", `Select elevator car ${id + 1}`);
    car.innerHTML = '<span class="car-roof"><span class="car-number"></span><span class="car-motion">↕</span></span><span class="car-interior"></span><span class="car-door left"></span><span class="car-door right"></span>';
    car.addEventListener("click", () => selectCar(id));
    shaft.append(car);
    shafts.append(shaft);
    carElements.push(car);

    const selector = document.createElement("button");
    selector.className = "car-select-button";
    selector.style.setProperty("--car-color", color);
    selector.textContent = `CAR ${(id + 1).toString().padStart(2, "0")}`;
    selector.setAttribute("role", "tab");
    selector.addEventListener("click", () => selectCar(id));
    carSelector.append(selector);
    carSelectElements.push(selector);
  }

  for (let floor = TOP_FLOOR; floor >= 0; floor -= 1) {
    const button = document.createElement("button");
    button.className = "destination-button";
    button.textContent = floorLabel(floor);
    button.setAttribute("aria-label", `Send selected car to floor ${floorLabel(floor)}`);
    button.addEventListener("click", () => requestDestination(selectedCar, floor));
    destinationGrid.append(button);
    destinationElements[floor] = button;
  }

  for (let index = 0; index < CAPACITY; index += 1) {
    occupancyBars.append(document.createElement("i"));
  }
}

let elevators: Elevator[] = [];
let hallCalls: HallCall[] = [];
let activities: Activity[] = [];
let selectedCar = 0;
let nextCallId = 1;
let nextActivityId = 1;
let simulationTime = 0;
let totalStops = 0;
let servedCalls = 0;
let totalWait = 0;
let speed = 1;
let paused = false;

function makeElevator(id: number): Elevator {
  const initialFloor = ELEVATOR_COUNT === 1 ? 0 : Math.round((id * TOP_FLOOR) / (ELEVATOR_COUNT - 1));
  return {
    id,
    position: initialFloor,
    direction: 0,
    lastDirection: 1,
    phase: "idle",
    stops: new Set<number>(),
    passengers: [],
    doorProgress: 0,
    timer: 0,
    nextTarget: null,
  };
}

function carColor(id: number): string {
  return CAR_COLORS[id % CAR_COLORS.length];
}

function addActivity(message: string, symbol = "↗", color = "#83909b"): void {
  activities.unshift({ id: nextActivityId++, message, symbol, color, time: simulationTime });
  activities = activities.slice(0, 5);
  renderActivity();
}

function renderActivity(): void {
  activityList.replaceChildren();
  if (activities.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-activity";
    empty.textContent = "Building activity will appear here.";
    activityList.append(empty);
    return;
  }
  for (const activity of activities) {
    const item = document.createElement("div");
    item.className = "activity-item";
    item.style.setProperty("--event-color", activity.color);
    const symbol = document.createElement("span");
    symbol.className = "activity-symbol";
    symbol.textContent = activity.symbol;
    const message = document.createElement("span");
    message.className = "activity-message";
    message.textContent = activity.message;
    const time = document.createElement("time");
    time.className = "activity-time";
    time.textContent = formatEventTime(activity.time);
    item.append(symbol, message, time);
    activityList.append(item);
  }
}

function dispatchCost(car: Elevator, call: HallCall): number {
  const distance = Math.abs(car.position - call.floor);
  if (car.phase !== "moving" && car.phase !== "idle") {
    return distance + car.stops.size * 1.4 + (car.position === call.floor ? -2 : 0);
  }
  if (car.phase === "idle") return distance + car.stops.size * 1.4;
  const callAhead = (call.floor - car.position) * car.direction >= 0;
  if (callAhead && car.direction === call.direction) {
    return distance + car.stops.size * 1.1;
  }
  return distance + FLOOR_COUNT * 0.8 + car.stops.size * 1.6;
}

function chooseCar(call: HallCall, excludedId = -1): Elevator {
  return elevators
    .filter((car) => car.id !== excludedId)
    .sort((a, b) => dispatchCost(a, call) - dispatchCost(b, call) || a.id - b.id)[0] ?? elevators[0];
}

function createHallCall(floor: number, direction: Exclude<Direction, 0>, announce = true): void {
  const existing = hallCalls.find((call) => call.floor === floor && call.direction === direction);
  if (existing) {
    if (announce) addActivity(`Call at ${floorLabel(floor)} is already registered`, "•", "#f1a84b");
    return;
  }

  const destinations: number[] = [];
  const passengerCount = 1 + Math.floor(Math.random() * 3);
  for (let index = 0; index < passengerCount; index += 1) {
    const range = direction === 1 ? TOP_FLOOR - floor : floor;
    const destination = direction === 1
      ? floor + 1 + Math.floor(Math.random() * range)
      : Math.floor(Math.random() * range);
    destinations.push(destination);
  }

  const call: HallCall = {
    id: nextCallId++, floor, direction, destinations,
    createdAt: simulationTime, assignedTo: -1,
  };
  const car = chooseCar(call);
  call.assignedTo = car.id;
  hallCalls.push(call);
  car.stops.add(floor);
  if (announce) {
    addActivity(`Floor ${floorLabel(floor)} ${direction === 1 ? "up" : "down"} → Car ${(car.id + 1).toString().padStart(2, "0")} assigned`, direction === 1 ? "↑" : "↓", "#f1a84b");
  }
}

function requestDestination(carId: number, floor: number, announce = true): void {
  const car = elevators[carId];
  if (!car) return;
  const atFloor = Math.abs(car.position - floor) < 0.001 && car.phase !== "moving";
  if (atFloor) {
    openDoors(car);
    if (announce) addActivity(`Car ${(car.id + 1).toString().padStart(2, "0")} doors requested at ${floorLabel(floor)}`, "↔", carColor(car.id));
    return;
  }
  if (car.passengers.length >= CAPACITY && !car.stops.has(floor)) {
    if (announce) addActivity(`Car ${(car.id + 1).toString().padStart(2, "0")} is at capacity`, "!", "#ef8f8f");
    return;
  }
  if (!car.stops.has(floor)) {
    car.passengers.push(floor);
    car.stops.add(floor);
    if (announce) addActivity(`Car ${(car.id + 1).toString().padStart(2, "0")} → Floor ${floorLabel(floor)}`, "↗", carColor(car.id));
  }
}

function openDoors(car: Elevator): void {
  if (car.phase === "moving") return;
  if (car.phase === "dwell" || car.phase === "opening") {
    car.timer = 0;
    return;
  }
  car.phase = "opening";
  car.timer = (1 - car.doorProgress) * DOOR_SECONDS;
  car.nextTarget = null;
}

function nextStop(car: Elevator): number | null {
  if (car.stops.size === 0) return null;
  const stoppedFloor = Math.round(car.position);
  if (car.phase !== "moving" && Math.abs(car.position - stoppedFloor) < 0.001 && car.stops.has(stoppedFloor)) {
    return stoppedFloor;
  }
  const preferredDirection = car.direction || car.lastDirection;
  const ahead = [...car.stops]
    .filter((floor) => (floor - car.position) * preferredDirection > 0)
    .sort((a, b) => Math.abs(a - car.position) - Math.abs(b - car.position));
  if (ahead.length > 0) return ahead[0];
  return [...car.stops].sort((a, b) => Math.abs(a - car.position) - Math.abs(b - car.position))[0];
}

function boardPassengers(car: Elevator, floor: number): void {
  const calls = hallCalls.filter((call) => call.floor === floor && call.assignedTo === car.id);
  for (const call of calls) {
    const available = Math.max(0, CAPACITY - car.passengers.length);
    const boarding = call.destinations.slice(0, available);
    car.passengers.push(...boarding);
    call.destinations = call.destinations.slice(available);
    if (boarding.length > 0) {
      servedCalls += 1;
      totalWait += simulationTime - call.createdAt;
      addActivity(`${boarding.length} passenger${boarding.length === 1 ? "" : "s"} boarded Car ${(car.id + 1).toString().padStart(2, "0")}`, "+", carColor(car.id));
    }
    if (call.destinations.length === 0) {
      hallCalls = hallCalls.filter((item) => item.id !== call.id);
    } else {
      const nextCar = chooseCar(call, car.id);
      call.assignedTo = nextCar.id;
      nextCar.stops.add(floor);
    }
  }
}

function arriveAt(car: Elevator, floor: number): void {
  car.position = floor;
  car.direction = 0;
  car.nextTarget = null;
  car.stops.delete(floor);
  car.phase = "opening";
  car.timer = 0;
  car.doorProgress = 0;
  totalStops += 1;

  const previousPassengerCount = car.passengers.length;
  car.passengers = car.passengers.filter((destination) => destination !== floor);
  const leaving = previousPassengerCount - car.passengers.length;
  addActivity(`Car ${(car.id + 1).toString().padStart(2, "0")} arrived at Floor ${floorLabel(floor)}${leaving ? ` · ${leaving} exited` : ""}`, "◆", carColor(car.id));
  boardPassengers(car, floor);
}

function updateElevator(car: Elevator, delta: number): void {
  if (car.phase === "opening") {
    car.timer += delta;
    car.doorProgress = Math.min(1, car.timer / DOOR_SECONDS);
    if (car.doorProgress === 1) {
      car.phase = "dwell";
      car.timer = 0;
    }
    return;
  }
  if (car.phase === "dwell") {
    car.timer += delta;
    if (car.timer >= DWELL_SECONDS) {
      car.phase = "closing";
      car.timer = 0;
    }
    return;
  }
  if (car.phase === "closing") {
    car.timer += delta;
    car.doorProgress = Math.max(0, 1 - car.timer / DOOR_SECONDS);
    if (car.doorProgress === 0) {
      car.phase = "idle";
      car.timer = 0;
    }
    return;
  }
  if (car.phase === "idle") {
    const target = nextStop(car);
    if (target === null) return;
    if (Math.abs(target - car.position) < 0.001) {
      arriveAt(car, Math.round(car.position));
      return;
    }
    car.direction = target > car.position ? 1 : -1;
    car.lastDirection = car.direction;
    car.nextTarget = target;
    car.phase = "moving";
  }

  const direction = car.direction;
  if (direction === 0) return;
  const approaching = [...car.stops]
    .filter((floor) => (floor - car.position) * direction > 0)
    .sort((a, b) => Math.abs(a - car.position) - Math.abs(b - car.position))[0];
  const target = approaching ?? car.nextTarget;
  if (target === null) {
    car.phase = "idle";
    car.direction = 0;
    return;
  }
  car.nextTarget = target;
  const nextPosition = car.position + direction * CAR_SPEED * delta;
  const arrived = direction === 1 ? nextPosition >= target : nextPosition <= target;
  if (arrived) arriveAt(car, target);
  else car.position = Math.max(0, Math.min(TOP_FLOOR, nextPosition));
}

function selectCar(id: number): void {
  selectedCar = id;
  render();
}

function phaseLabel(car: Elevator): string {
  if (car.phase === "moving") return car.direction === 1 ? "Moving up" : "Moving down";
  if (car.phase === "opening") return "Doors opening";
  if (car.phase === "dwell") return "Doors open";
  if (car.phase === "closing") return "Doors closing";
  return "At floor · idle";
}

function updatePauseInterface(): void {
  document.body.classList.toggle("paused", paused);
  byId("pause-label").textContent = paused ? "Resume" : "Pause";
  byId("pause-icon").innerHTML = paused
    ? '<path d="m7 5 8 5-8 5V5Z" fill="currentColor"/>'
    : '<path d="M7 5v10M13 5v10" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>';
  byId("live-label").textContent = paused ? "Simulation paused" : "Live simulation";
  const status = document.querySelector<HTMLElement>(".system-status");
  if (status) status.innerHTML = `<span class="status-dot"></span>${paused ? "Simulation paused" : "All systems normal"}`;
}

function updateSpeedInterface(): void {
  document.querySelectorAll<HTMLButtonElement>("[data-speed]").forEach((button) => {
    const active = Number(button.dataset.speed) === speed;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", active.toString());
  });
}

function render(): void {
  for (const car of elevators) {
    const node = carElements[car.id];
    const color = carColor(car.id);
    node.style.transform = `translateY(${-car.position * FLOOR_HEIGHT}px)`;
    node.style.setProperty("--car-color", color);
    node.classList.toggle("selected", car.id === selectedCar);
    node.classList.toggle("moving", car.phase === "moving");
    const carNumber = node.querySelector<HTMLElement>(".car-number");
    const carMotion = node.querySelector<HTMLElement>(".car-motion");
    const interior = node.querySelector<HTMLElement>(".car-interior");
    if (carNumber) carNumber.textContent = `C${(car.id + 1).toString().padStart(2, "0")}`;
    if (carMotion) carMotion.textContent = car.phase === "moving" ? (car.direction === 1 ? "↑" : "↓") : "↕";
    if (interior) interior.textContent = floorLabel(Math.round(car.position));
    const leftDoor = node.querySelector<HTMLElement>(".car-door.left");
    const rightDoor = node.querySelector<HTMLElement>(".car-door.right");
    if (leftDoor) leftDoor.style.transform = `translateX(${-car.doorProgress * 88}%)`;
    if (rightDoor) rightDoor.style.transform = `translateX(${car.doorProgress * 88}%)`;
  }

  for (const [key, button] of hallButtons) {
    const [floor, direction] = key.split(":").map(Number);
    const active = hallCalls.some((call) => call.floor === floor && call.direction === direction);
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", active.toString());
  }
  for (const [floor, row] of floorRows) {
    row.classList.toggle("called", hallCalls.some((call) => call.floor === floor));
  }

  const selected = elevators[selectedCar];
  if (!selected) return;
  const color = carColor(selectedCar);
  const carPanel = document.querySelector<HTMLElement>(".car-panel");
  carPanel?.style.setProperty("--selected-color", color);
  shaftTabElements.forEach((button, id) => button.classList.toggle("selected", id === selectedCar));
  carSelectElements.forEach((button, id) => {
    button.classList.toggle("selected", id === selectedCar);
    button.setAttribute("aria-selected", (id === selectedCar).toString());
  });

  byId("selected-floor").textContent = floorLabel(Math.round(selected.position));
  byId("selected-state").textContent = phaseLabel(selected);
  const directionIndicator = byId("direction-indicator");
  directionIndicator.textContent = selected.phase === "moving" ? (selected.direction === 1 ? "↑" : "↓") : selected.phase === "dwell" ? "↔" : "↕";
  directionIndicator.classList.toggle("travelling", selected.phase === "moving");
  const upcoming = selected.phase === "moving" ? selected.nextTarget : nextStop(selected);
  byId("next-stop").textContent = upcoming === null ? "—" : floorLabel(upcoming);
  byId("queued-stops").textContent = selected.stops.size.toString();
  byId("selected-car-label").textContent = `CAR ${(selectedCar + 1).toString().padStart(2, "0")}`;
  byId("passenger-count").textContent = selected.passengers.length.toString();
  [...occupancyBars.children].forEach((bar, index) => bar.classList.toggle("filled", index < selected.passengers.length));

  destinationElements.forEach((button, floor) => {
    button.classList.toggle("queued", selected.stops.has(floor));
    button.classList.toggle("current", Math.abs(selected.position - floor) < 0.5 && selected.phase !== "moving");
    button.setAttribute("aria-pressed", selected.stops.has(floor).toString());
  });

  const doorsButton = byId<HTMLButtonElement>("doors-button");
  doorsButton.disabled = selected.phase === "moving";
  const doorsLabel = doorsButton.querySelector<HTMLSpanElement>("span");
  if (doorsLabel) {
    doorsLabel.textContent = selected.phase === "dwell" ? "Close doors" : selected.phase === "closing" ? "Re-open doors" : selected.phase === "opening" ? "Hold doors" : "Open doors";
  }

  byId("metric-calls").textContent = hallCalls.length.toString();
  byId("metric-moving").textContent = elevators.filter((car) => car.phase === "moving").length.toString();
  byId("metric-stops").textContent = totalStops.toString();
  byId("metric-wait").innerHTML = `${servedCalls ? formatSeconds(totalWait / servedCalls) : "0"}<span>s</span>`;
  byId("moving-note").textContent = `of ${ELEVATOR_COUNT} cars active`;
  const oldestCall = hallCalls.reduce((oldest, call) => Math.min(oldest, call.createdAt), simulationTime);
  byId("calls-note").textContent = hallCalls.length ? `Oldest wait ${formatSeconds(simulationTime - oldestCall)}s` : "No waiting passengers";
}

function resetSimulation(): void {
  elevators = Array.from({ length: ELEVATOR_COUNT }, (_, id) => makeElevator(id));
  hallCalls = [];
  activities = [];
  selectedCar = 0;
  nextCallId = 1;
  nextActivityId = 1;
  simulationTime = 0;
  totalStops = 0;
  servedCalls = 0;
  totalWait = 0;
  paused = false;
  speed = 1;
  addActivity("Dispatch system initialized", "⌁", "#65d3b5");
  if (FLOOR_COUNT > 2) {
    createHallCall(1, 1, false);
    createHallCall(TOP_FLOOR - 1, -1, false);
    addActivity("Morning service schedule started", "↗", "#8da6ff");
  }
  updatePauseInterface();
  updateSpeedInterface();
  render();
}

buildInterface();

byId("pause-button").addEventListener("click", () => {
  paused = !paused;
  updatePauseInterface();
});
byId("reset-button").addEventListener("click", resetSimulation);
byId("random-button").addEventListener("click", () => {
  const floor = Math.floor(Math.random() * FLOOR_COUNT);
  let direction: Exclude<Direction, 0> = Math.random() > 0.5 ? 1 : -1;
  if (floor === TOP_FLOOR) direction = -1;
  if (floor === 0) direction = 1;
  createHallCall(floor, direction);
});
document.querySelectorAll<HTMLButtonElement>("[data-speed]").forEach((button) => {
  button.addEventListener("click", () => {
    speed = Number(button.dataset.speed);
    updateSpeedInterface();
  });
});
byId("doors-button").addEventListener("click", () => {
  const car = elevators[selectedCar];
  if (car.phase === "dwell") {
    car.phase = "closing";
    car.timer = 0;
  } else openDoors(car);
  render();
});
document.addEventListener("keydown", (event) => {
  if (event.code === "Space" && event.target === document.body) {
    event.preventDefault();
    paused = !paused;
    updatePauseInterface();
  }
});

resetSimulation();

let previousFrame = performance.now();
let previousClock = "";
function frame(now: number): void {
  const elapsed = Math.min(0.05, (now - previousFrame) / 1000);
  previousFrame = now;
  if (!paused) {
    const delta = elapsed * speed;
    simulationTime += delta;
    for (const car of elevators) updateElevator(car, delta);
  }
  render();
  const time = new Date().toLocaleTimeString("en-GB", { hour12: false });
  if (time !== previousClock) {
    byId("clock").textContent = time;
    previousClock = time;
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
