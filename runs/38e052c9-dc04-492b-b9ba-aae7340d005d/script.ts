const FLOOR_COUNT: number = 10;
const ELEVATOR_COUNT: number = 4;
const FLOOR_TRAVEL_SECONDS = 1.25;
const DOOR_TRANSITION_SECONDS = 0.42;
const DOOR_DWELL_SECONDS = 2.6;

type Direction = -1 | 0 | 1;
type HallDirection = "up" | "down";
type Phase = "idle" | "moving" | "opening" | "open" | "closing";

interface HallRequest {
  id: string;
  floor: number;
  direction: HallDirection;
  requestedAt: number;
  assignedTo: number | null;
}

interface Elevator {
  id: number;
  position: number;
  target: number | null;
  direction: Direction;
  travelDirection: Direction;
  phase: Phase;
  phaseElapsed: number;
  destinations: Set<number>;
  trips: number;
  serviceTime: number;
}

interface AppState {
  elevators: Elevator[];
  hallRequests: HallRequest[];
  selectedElevator: number;
  paused: boolean;
  speed: number;
  elapsed: number;
  completedTrips: number;
  completedWaits: number[];
}

const $ = <T extends HTMLElement>(selector: string): T => {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Missing required element: ${selector}`);
  return element;
};

const elements = {
  floorLabels: $("#floor-labels"),
  shafts: $("#shaft-group"),
  carSelector: $("#car-selector"),
  floorKeypad: $("#floor-keypad"),
  queue: $("#queue-list"),
  queueBadge: $("#queue-badge"),
  selectedFloor: $("#selected-floor"),
  selectedState: $("#selected-state"),
  selectedDestination: $("#selected-destination"),
  doorText: $("#door-text"),
  doorGraphic: $("#door-graphic"),
  activeCars: $("#active-cars"),
  activeNote: $("#active-note"),
  tripCount: $("#trip-count"),
  averageWait: $("#average-wait"),
  time: $("#system-time"),
  pause: $("#pause-button"),
  pauseIcon: $("#pause-icon"),
  pauseLabel: $("#pause-label"),
  toast: $("#toast"),
};

let state = createState();
let toastTimer = 0;
let lastFrame = performance.now();
let lastQueueMarkup = "";
let carElements: HTMLElement[][] = [];
let hallButtons = new Map<string, HTMLButtonElement>();

function createState(): AppState {
  return {
    elevators: Array.from({ length: ELEVATOR_COUNT }, (_, id) => ({
      id,
      position: initialPosition(id),
      target: null,
      direction: 0,
      travelDirection: 0,
      phase: "idle",
      phaseElapsed: 0,
      destinations: new Set<number>(),
      trips: 0,
      serviceTime: 0,
    })),
    hallRequests: [],
    selectedElevator: 0,
    paused: false,
    speed: 1,
    elapsed: 0,
    completedTrips: 0,
    completedWaits: [],
  };
}

function initialPosition(id: number): number {
  if (ELEVATOR_COUNT === 1) return 0;
  return Math.round((id / (ELEVATOR_COUNT - 1)) * (FLOOR_COUNT - 1));
}

function floorName(floor: number): string {
  if (floor === 0) return "Ground";
  if (floor === FLOOR_COUNT - 1) return "Top";
  return `Level ${floor}`;
}

function phaseLabel(car: Elevator): string {
  if (state.paused) return "Paused";
  if (car.phase === "moving") return car.direction > 0 ? "Going up" : "Going down";
  if (car.phase === "opening" || car.phase === "open") return "Doors open";
  if (car.phase === "closing") return "Doors closing";
  return "Idle";
}

function isDoorOpen(car: Elevator): boolean {
  return car.phase === "opening" || car.phase === "open";
}

function notify(message: string): void {
  window.clearTimeout(toastTimer);
  elements.toast.textContent = message;
  elements.toast.classList.add("visible");
  toastTimer = window.setTimeout(() => elements.toast.classList.remove("visible"), 2400);
}

function buildInterface(): void {
  document.documentElement.style.setProperty("--floors", String(FLOOR_COUNT));
  elements.floorLabels.innerHTML = "";
  elements.shafts.innerHTML = "";
  elements.carSelector.innerHTML = "";
  elements.floorKeypad.innerHTML = "";
  hallButtons.clear();

  for (let floor = FLOOR_COUNT - 1; floor >= 0; floor--) {
    const row = document.createElement("div");
    row.className = "floor-row";
    row.style.bottom = `calc(${floor} * var(--floor-height))`;
    row.innerHTML = `<span class="floor-number">F <b>${String(floor).padStart(2, "0")}</b></span><span class="floor-level">${floorName(floor)}</span>`;
    const buttons = document.createElement("div");
    buttons.className = "hall-buttons";
    (["up", "down"] as HallDirection[]).forEach((direction) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "hall-call";
      button.textContent = direction === "up" ? "↑" : "↓";
      button.setAttribute("aria-label", `Call elevator ${direction} at floor ${floor}`);
      button.setAttribute("aria-pressed", "false");
      button.disabled = (floor === 0 && direction === "down") || (floor === FLOOR_COUNT - 1 && direction === "up");
      button.addEventListener("click", () => requestHall(floor, direction));
      buttons.append(button);
      hallButtons.set(`${floor}-${direction}`, button);
    });
    row.append(buttons);
    elements.floorLabels.append(row);
  }

  carElements = state.elevators.map((car) => {
    const shaft = document.createElement("div");
    shaft.className = "shaft";
    shaft.innerHTML = `<i class="shaft-rail"></i><i class="shaft-rail second"></i><span class="shaft-label">CAR 0${car.id}</span>`;
    const glow = document.createElement("i");
    glow.className = "shaft-glow";
    const cabin = document.createElement("div");
    cabin.className = "elevator-car";
    cabin.setAttribute("aria-label", `Elevator ${car.id} at floor ${Math.round(car.position)}`);
    cabin.innerHTML = `<span class="car-cabin"></span><span class="car-display"></span>`;
    shaft.append(glow, cabin);
    elements.shafts.append(shaft);

    const tab = document.createElement("button");
    tab.className = "car-tab";
    tab.type = "button";
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-label", `Select car 0${car.id}`);
    tab.innerHTML = `<span class="tab-dot"></span>CAR 0${car.id}`;
    tab.addEventListener("click", () => selectElevator(car.id));
    elements.carSelector.append(tab);
    return [shaft, cabin, cabin.querySelector<HTMLElement>(".car-display")!, tab, glow];
  });

  for (let floor = FLOOR_COUNT - 1; floor >= 0; floor--) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "floor-button";
    button.dataset.floor = String(floor);
    button.textContent = String(floor);
    button.setAttribute("aria-label", `Send selected elevator to floor ${floor}`);
    button.addEventListener("click", () => requestDestination(floor));
    elements.floorKeypad.append(button);
  }

  lastQueueMarkup = "";
  renderQueue();
  renderInspector();
}

function requestHall(floor: number, direction: HallDirection): void {
  const id = `${floor}-${direction}`;
  if (state.hallRequests.some((request) => request.id === id)) {
    notify(`Floor ${floor} ${direction} call is already in the queue.`);
    return;
  }
  const request: HallRequest = { id, floor, direction, requestedAt: state.elapsed, assignedTo: null };
  state.hallRequests.push(request);
  assignHallRequest(request);
  const assigned = request.assignedTo === null ? "queued" : `assigned to Car 0${request.assignedTo}`;
  notify(`Floor ${floor} ${direction} call ${assigned}.`);
  renderQueue();
}

function cancelHall(id: string): void {
  const request = state.hallRequests.find((item) => item.id === id);
  if (!request) return;
  state.hallRequests = state.hallRequests.filter((item) => item.id !== id);
  notify(`Floor ${request.floor} ${request.direction} call cancelled.`);
  renderQueue();
}

function requestDestination(floor: number): void {
  const car = state.elevators[state.selectedElevator];
  if (car.destinations.has(floor)) {
    notify(`Floor ${floor} is already queued for Car 0${car.id}.`);
    return;
  }
  if (Math.abs(car.position - floor) < 0.01 && car.phase !== "moving") {
    beginArrival(car, false);
    notify(`Car 0${car.id} is opening at floor ${floor}.`);
    return;
  }
  car.destinations.add(floor);
  notify(`Car 0${car.id}: floor ${floor} added to route.`);
  chooseNextTarget(car);
  renderInspector();
}

function selectElevator(id: number): void {
  state.selectedElevator = id;
  renderInspector();
  renderElevators();
}

function assignHallRequest(request: HallRequest): void {
  if (request.assignedTo !== null) return;
  const nearby = state.elevators.map((car) => {
    const assignedCount = state.hallRequests.filter((item) => item.assignedTo === car.id).length;
    let score = Math.abs(car.position - request.floor);
    score += (car.destinations.size + assignedCount) * 1.8;
    score += car.phase === "idle" ? 0 : car.phase === "moving" ? 0.7 : 2.2;
    if (car.phase === "moving") {
      const requestIsAhead = car.direction * (request.floor - car.position) > 0;
      if (!requestIsAhead) score += 5;
    }
    if (Math.abs(car.position - request.floor) < 0.01 && car.phase !== "moving") score -= 8;
    return { car, score };
  }).sort((a, b) => a.score - b.score);
  const selected = nearby[0]?.car;
  if (!selected) return;
  request.assignedTo = selected.id;
  if (selected.phase === "idle") chooseNextTarget(selected);
}

function rebalanceHallRequests(): void {
  for (const request of state.hallRequests) {
    if (request.assignedTo === null) assignHallRequest(request);
  }
}

function targetsFor(car: Elevator): number[] {
  const floors = new Set(car.destinations);
  state.hallRequests.forEach((request) => {
    if (request.assignedTo === car.id) floors.add(request.floor);
  });
  return [...floors];
}

function chooseNextTarget(car: Elevator): void {
  if (car.target !== null || car.phase !== "idle") return;
  const targets = targetsFor(car);
  if (!targets.length) return;
  const ahead = car.travelDirection === 0
    ? targets
    : targets.filter((floor) => car.travelDirection * (floor - car.position) > 0.001);
  const choices = ahead.length ? ahead : targets;
  const selected = choices.reduce((best, floor) =>
    Math.abs(floor - car.position) < Math.abs(best - car.position) ? floor : best,
  );
  if (Math.abs(selected - car.position) < 0.001) {
    beginArrival(car, car.destinations.has(selected));
    return;
  }
  car.target = selected;
  car.direction = selected > car.position ? 1 : -1;
  car.travelDirection = car.direction;
  car.phase = "moving";
}

function beginArrival(car: Elevator, countTrip: boolean): void {
  const floor = Math.round(car.position);
  car.position = floor;
  car.target = null;
  const hallMatches = state.hallRequests.filter((request) => request.floor === floor && (request.assignedTo === car.id || request.assignedTo === null));
  const hadDestination = car.destinations.delete(floor);
  if (hadDestination || hallMatches.length || countTrip) {
    car.trips += 1;
    state.completedTrips += 1;
  }
  hallMatches.forEach((request) => state.completedWaits.push(Math.max(0, state.elapsed - request.requestedAt)));
  state.hallRequests = state.hallRequests.filter((request) => !hallMatches.some((match) => match.id === request.id));
  car.phase = "opening";
  car.phaseElapsed = 0;
  car.direction = 0;
  car.serviceTime = state.elapsed;
  if (hallMatches.length) notify(`Car 0${car.id} arrived at floor ${floor}. Doors opening.`);
  renderQueue();
}

function updateElevator(car: Elevator, delta: number): void {
  if (car.phase === "idle") {
    chooseNextTarget(car);
    return;
  }
  if (car.phase === "moving" && car.target !== null) {
    const distance = Math.abs(car.target - car.position);
    const step = delta / FLOOR_TRAVEL_SECONDS;
    if (step >= distance) beginArrival(car, car.destinations.has(car.target));
    else car.position += car.direction * step;
    return;
  }
  car.phaseElapsed += delta;
  if (car.phase === "opening" && car.phaseElapsed >= DOOR_TRANSITION_SECONDS) {
    car.phase = "open";
    car.phaseElapsed = 0;
  } else if (car.phase === "open" && car.phaseElapsed >= DOOR_DWELL_SECONDS) {
    car.phase = "closing";
    car.phaseElapsed = 0;
  } else if (car.phase === "closing" && car.phaseElapsed >= DOOR_TRANSITION_SECONDS) {
    car.phase = "idle";
    car.phaseElapsed = 0;
    if (!targetsFor(car).length) {
      car.direction = 0;
      car.travelDirection = 0;
    }
    rebalanceHallRequests();
    chooseNextTarget(car);
  }
}

function renderElevators(): void {
  carElements.forEach(([shaft, cabin, display, tab, glow], index) => {
    const car = state.elevators[index];
    cabin.style.bottom = `calc(${car.position} * var(--floor-height) + 4px)`;
    glow.style.bottom = `calc(${car.position} * var(--floor-height))`;
    cabin.classList.toggle("doors-open", isDoorOpen(car));
    cabin.classList.toggle("selected", index === state.selectedElevator);
    cabin.setAttribute("aria-label", `Elevator ${car.id}, ${phaseLabel(car)}, near floor ${Math.round(car.position)}`);
    display.innerHTML = `<span class="car-direction">${car.direction === 1 ? "↑" : car.direction === -1 ? "↓" : "—"}</span> ${String(Math.round(car.position)).padStart(2, "0")}`;
    tab.classList.toggle("active", index === state.selectedElevator);
    tab.classList.toggle("moving", car.phase === "moving");
    tab.setAttribute("aria-selected", String(index === state.selectedElevator));
    tab.tabIndex = index === state.selectedElevator ? 0 : -1;
    shaft.classList.toggle("in-service", car.phase === "moving");
  });
}

function renderInspector(): void {
  const car = state.elevators[state.selectedElevator];
  elements.selectedFloor.textContent = String(Math.round(car.position)).padStart(2, "0");
  elements.selectedState.className = `status-pill ${car.phase === "moving" ? "moving" : isDoorOpen(car) ? "open" : ""}`;
  elements.selectedState.innerHTML = `<i></i> ${phaseLabel(car)}`;
  const targetText = car.target !== null ? `Heading to floor ${car.target}` : car.destinations.size ? `${car.destinations.size} stop${car.destinations.size === 1 ? "" : "s"} queued` : "No destination";
  elements.selectedDestination.textContent = targetText;
  elements.doorText.textContent = isDoorOpen(car) ? "DOORS OPEN" : car.phase === "closing" ? "DOORS CLOSING" : "DOORS CLOSED";
  elements.doorGraphic.classList.toggle("open", isDoorOpen(car));
  elements.floorKeypad.querySelectorAll<HTMLButtonElement>("button[data-floor]").forEach((button) => {
    const floor = Number(button.dataset.floor);
    const current = Math.round(car.position) === floor && car.phase !== "moving";
    button.classList.toggle("current", current);
    button.classList.toggle("queued", car.destinations.has(floor) || car.target === floor);
    button.setAttribute("aria-pressed", String(car.destinations.has(floor) || car.target === floor));
    button.disabled = state.paused;
  });
}

function renderQueue(): void {
  elements.queueBadge.textContent = String(state.hallRequests.length);
  hallButtons.forEach((button, id) => {
    const active = state.hallRequests.some((request) => request.id === id);
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  const summary = state.hallRequests.map((request) => `${request.id}:${request.assignedTo}:${Math.floor(state.elapsed - request.requestedAt)}`).join("|");
  if (summary === lastQueueMarkup) return;
  lastQueueMarkup = summary;
  if (!state.hallRequests.length) {
    elements.queue.innerHTML = `<div class="queue-empty"><span>✓</span><div><b>No pending calls</b><small>The dispatch system is clear.</small></div></div>`;
    return;
  }
  elements.queue.innerHTML = "";
  [...state.hallRequests].sort((a, b) => a.requestedAt - b.requestedAt).forEach((request) => {
    const item = document.createElement("div");
    item.className = "queue-item";
    const assigned = request.assignedTo === null ? "Awaiting assignment" : `Assigned to Car 0${request.assignedTo}`;
    item.innerHTML = `<span class="queue-floor">${String(request.floor).padStart(2, "0")}</span><div class="queue-detail"><b>Floor ${request.floor} · ${request.direction === "up" ? "Up ↑" : "Down ↓"}</b><small>${assigned}</small></div><span class="queue-time">${Math.floor(state.elapsed - request.requestedAt)}s</span><button type="button" class="cancel-call" aria-label="Cancel floor ${request.floor} ${request.direction} call">×</button>`;
    item.querySelector<HTMLButtonElement>("button")!.addEventListener("click", () => cancelHall(request.id));
    elements.queue.append(item);
  });
}

function renderMetrics(): void {
  const active = state.elevators.filter((car) => car.phase === "moving" || car.phase === "opening" || car.phase === "open" || car.phase === "closing").length;
  elements.activeCars.innerHTML = `${active}<span>/${ELEVATOR_COUNT}</span>`;
  elements.activeNote.textContent = active ? `${active} in service` : "Standing by";
  elements.tripCount.textContent = String(state.completedTrips);
  const wait = state.completedWaits.length ? state.completedWaits.reduce((sum, value) => sum + value, 0) / state.completedWaits.length : 0;
  elements.averageWait.innerHTML = `${wait.toFixed(1)}<span>s</span>`;
}

function updateClock(): void {
  elements.time.textContent = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).format(new Date());
}

function updateSimulation(delta: number): void {
  if (state.paused) return;
  const scaledDelta = Math.min(delta, 0.05) * state.speed;
  state.elapsed += scaledDelta;
  state.elevators.forEach((car) => updateElevator(car, scaledDelta));
}

function frame(now: number): void {
  const delta = (now - lastFrame) / 1000;
  lastFrame = now;
  updateSimulation(delta);
  renderElevators();
  renderInspector();
  renderMetrics();
  renderQueue();
  requestAnimationFrame(frame);
}

function togglePause(): void {
  state.paused = !state.paused;
  document.body.classList.toggle("simulation-paused", state.paused);
  elements.pause.classList.toggle("paused", state.paused);
  elements.pauseIcon.textContent = state.paused ? "▶" : "Ⅱ";
  elements.pauseLabel.textContent = state.paused ? "Resume simulation" : "Pause simulation";
  notify(state.paused ? "Simulation paused." : "Simulation resumed.");
  renderInspector();
}

function resetSimulation(): void {
  const speed = state.speed;
  state = createState();
  state.speed = speed;
  document.body.classList.remove("simulation-paused");
  elements.pause.classList.remove("paused");
  elements.pauseIcon.textContent = "Ⅱ";
  elements.pauseLabel.textContent = "Pause simulation";
  lastQueueMarkup = "";
  renderElevators();
  renderInspector();
  renderQueue();
  renderMetrics();
  notify("Simulation reset. All cars are ready.");
}

function bindControls(): void {
  elements.pause.addEventListener("click", togglePause);
  $("#reset-top").addEventListener("click", resetSimulation);
  document.querySelectorAll<HTMLButtonElement>("button[data-speed]").forEach((button) => {
    button.addEventListener("click", () => {
      state.speed = Number(button.dataset.speed);
      document.querySelectorAll<HTMLButtonElement>("button[data-speed]").forEach((item) => item.classList.toggle("selected", item === button));
      notify(`Simulation speed set to ${state.speed}×.`);
    });
  });
}

function start(): void {
  buildInterface();
  bindControls();
  updateClock();
  window.setInterval(updateClock, 1000);
  requestAnimationFrame(frame);
}

start();
