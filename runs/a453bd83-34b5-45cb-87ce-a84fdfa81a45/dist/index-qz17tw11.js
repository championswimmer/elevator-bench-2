// src/config.ts
var FLOOR_COUNT = 10;
var ELEVATOR_COUNT = 4;
var FLOOR_HEIGHT = 64;
var CAR_SPEED_FLOORS_PER_SECOND = 1.05;
var DOOR_OPEN_DURATION = 700;
var DOOR_DWELL_DURATION = 1700;
var DOOR_CLOSE_DURATION = 650;

// src/engine.ts
var clampFloor = (floor) => Math.max(0, Math.min(FLOOR_COUNT - 1, Math.round(floor)));

class ElevatorEngine {
  elevators = [];
  hallCalls = [];
  events = [];
  listeners = new Set;
  lastTime = performance.now();
  nextCallId = 1;
  nextEventId = 1;
  completedTrips = 0;
  totalWait = 0;
  elapsed = 0;
  paused = false;
  speed = 1;
  constructor() {
    this.reset();
  }
  reset() {
    const starts = Array.from({ length: ELEVATOR_COUNT }, (_, index) => Math.round(index * (FLOOR_COUNT - 1) / Math.max(1, ELEVATOR_COUNT - 1)));
    this.elevators = starts.map((floor, id) => ({
      id,
      position: floor,
      target: null,
      direction: null,
      phase: "idle",
      stops: new Set,
      destinations: new Set,
      hallCalls: new Set,
      phaseElapsed: 0,
      trips: 0
    }));
    this.hallCalls = [];
    this.events = [];
    this.nextCallId = 1;
    this.nextEventId = 1;
    this.completedTrips = 0;
    this.totalWait = 0;
    this.elapsed = 0;
    this.paused = false;
    this.speed = 1;
    this.lastTime = performance.now();
    this.addEvent(null, "Simulation reset — all systems ready");
    this.emit();
  }
  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  emit() {
    this.listeners.forEach((listener) => listener());
  }
  addEvent(car, message) {
    this.events.unshift({ id: this.nextEventId++, time: this.elapsed, car, message });
    this.events = this.events.slice(0, 12);
  }
  requestHall(floor, direction) {
    floor = clampFloor(floor);
    if (direction === "up" && floor === FLOOR_COUNT - 1)
      return;
    if (direction === "down" && floor === 0)
      return;
    if (this.hallCalls.some((call) => call.floor === floor && call.direction === direction))
      return;
    this.hallCalls.push({
      id: this.nextCallId++,
      floor,
      direction,
      createdAt: this.elapsed,
      assignedCar: null
    });
    this.addEvent(null, `Hall call placed at floor ${floor} ${direction === "up" ? "↑" : "↓"}`);
    this.dispatch();
    this.emit();
  }
  requestDestination(carId, floor) {
    floor = clampFloor(floor);
    const car = this.elevators[carId];
    if (!car || car.destinations.has(floor))
      return;
    if (car.phase !== "moving" && Math.round(car.position) === floor) {
      this.beginOpening(car);
    } else {
      car.destinations.add(floor);
      car.stops.add(floor);
    }
    this.addEvent(carId, `Floor ${floor} selected inside car ${carId}`);
    this.chooseTarget(car);
    this.emit();
  }
  togglePause() {
    this.paused = !this.paused;
    this.lastTime = performance.now();
    this.addEvent(null, this.paused ? "Simulation paused" : "Simulation resumed");
    this.emit();
  }
  setSpeed(speed) {
    this.speed = Math.max(0.5, Math.min(3, speed));
    this.emit();
  }
  tick(now = performance.now()) {
    const realDelta = Math.min((now - this.lastTime) / 1000, 0.08);
    this.lastTime = now;
    if (this.paused)
      return;
    const delta = realDelta * this.speed;
    this.elapsed += delta;
    this.elevators.forEach((car) => this.updateCar(car, delta));
    this.dispatch();
    this.emit();
  }
  dispatch() {
    const pending = this.hallCalls.filter((call) => call.assignedCar === null);
    for (const call of pending) {
      const car = this.selectCar(call);
      if (!car)
        continue;
      call.assignedCar = car.id;
      car.hallCalls.add(call.id);
      car.stops.add(call.floor);
      this.chooseTarget(car);
      this.addEvent(car.id, `Car ${car.id} assigned to floor ${call.floor}`);
    }
  }
  selectCar(call) {
    return [...this.elevators].map((car) => {
      const distance = Math.abs(car.position - call.floor);
      const atRestBonus = car.phase === "idle" ? -1.5 : 0;
      const movingToward = car.direction === "up" ? call.floor >= car.position : call.floor <= car.position;
      const directionPenalty = car.phase === "moving" && !movingToward ? FLOOR_COUNT * 0.75 : 0;
      const loadPenalty = car.stops.size * 0.5;
      return { car, score: distance + atRestBonus + directionPenalty + loadPenalty };
    }).sort((a, b) => a.score - b.score)[0]?.car;
  }
  chooseTarget(car) {
    if (car.phase !== "idle" || car.stops.size === 0)
      return;
    const stops = [...car.stops];
    if (car.direction) {
      const ahead = car.direction === "up" ? stops.filter((floor) => floor >= car.position) : stops.filter((floor) => floor <= car.position);
      car.target = this.extreme(ahead.length ? ahead : stops, car.direction);
    } else {
      car.target = stops.reduce((nearest, floor) => Math.abs(floor - car.position) < Math.abs(nearest - car.position) ? floor : nearest);
    }
    if (Math.abs(car.position - car.target) < 0.001) {
      this.beginOpening(car);
    } else {
      car.direction = car.target > car.position ? "up" : "down";
      car.phase = "moving";
    }
  }
  extreme(stops, direction) {
    return direction === "up" ? Math.min(...stops) : Math.max(...stops);
  }
  updateCar(car, delta) {
    if (car.phase === "idle") {
      this.chooseTarget(car);
      return;
    }
    if (car.phase === "moving" && car.target !== null) {
      const step = CAR_SPEED_FLOORS_PER_SECOND * delta;
      const distance = car.target - car.position;
      if (Math.abs(distance) <= step) {
        car.position = car.target;
        this.beginOpening(car);
      } else {
        car.position += Math.sign(distance) * step;
        if (car.stops.size) {
          const floor = car.direction === "up" ? Math.floor(car.position) : Math.ceil(car.position);
          if (car.stops.has(floor) && (car.direction === "up" ? floor >= car.position - step : floor <= car.position + step)) {
            car.target = floor;
          }
        }
      }
      return;
    }
    car.phaseElapsed += delta * 1000;
    if (car.phase === "opening" && car.phaseElapsed >= DOOR_OPEN_DURATION) {
      car.phase = "dwelling";
      car.phaseElapsed = 0;
    } else if (car.phase === "dwelling" && car.phaseElapsed >= DOOR_DWELL_DURATION) {
      car.phase = "closing";
      car.phaseElapsed = 0;
    } else if (car.phase === "closing" && car.phaseElapsed >= DOOR_CLOSE_DURATION) {
      car.phase = "idle";
      car.phaseElapsed = 0;
      this.chooseTarget(car);
    }
  }
  beginOpening(car) {
    const floor = Math.round(car.position);
    car.position = floor;
    car.target = null;
    car.phase = "opening";
    car.phaseElapsed = 0;
    car.stops.delete(floor);
    car.destinations.delete(floor);
    const calls = this.hallCalls.filter((call) => call.assignedCar === car.id && call.floor === floor);
    for (const call of calls) {
      this.totalWait += this.elapsed - call.createdAt;
      this.completedTrips++;
      car.trips++;
      car.hallCalls.delete(call.id);
    }
    if (calls.length)
      this.hallCalls = this.hallCalls.filter((call) => !calls.includes(call));
    this.addEvent(car.id, `Doors opening at floor ${floor}`);
    if (car.stops.size === 0)
      car.direction = null;
  }
  getSnapshot() {
    return {
      elevators: this.elevators.map((car) => ({
        ...car,
        stops: new Set(car.stops),
        destinations: new Set(car.destinations),
        hallCalls: new Set(car.hallCalls)
      })),
      hallCalls: this.hallCalls.map((call) => ({ ...call })),
      completedTrips: this.completedTrips,
      averageWait: this.completedTrips ? this.totalWait / this.completedTrips : 0,
      events: this.events.map((event) => ({ ...event })),
      elapsed: this.elapsed,
      paused: this.paused,
      speed: this.speed
    };
  }
}

// src/ui.ts
var engine = new ElevatorEngine;
var building = document.querySelector("#building");
var carControls = document.querySelector("#car-controls");
var eventLog = document.querySelector("#event-log");
var byId = (id) => document.querySelector(`#${id}`);
var floorRows = Array.from({ length: FLOOR_COUNT }, (_, index) => FLOOR_COUNT - 1 - index);
function iconDirection(direction) {
  return direction === "up" ? "↑" : "↓";
}
function createBuilding() {
  building.style.setProperty("--floor-count", String(FLOOR_COUNT));
  building.style.height = `${FLOOR_COUNT * FLOOR_HEIGHT}px`;
  building.innerHTML = `
    <div class="floor-side">
      ${floorRows.map((floor) => `
        <div class="floor-row-label">
          <span class="floor-number">${String(floor).padStart(2, "0")}</span>
          <span class="floor-name">${floor === 0 ? "LOBBY" : floor === 9 ? "ROOF" : `LEVEL ${floor}`}</span>
        </div>
      `).join("")}
    </div>
    <div class="shafts">
      ${Array.from({ length: ELEVATOR_COUNT }, (_, id) => `
        <div class="shaft" data-shaft="${id}">
          <div class="shaft-label">CAR ${id}</div>
          <div class="shaft-rail left"></div><div class="shaft-rail right"></div>
          <div class="elevator-car" data-car="${id}">
            <span class="car-top" data-car-label="${id}">C${id} · 00</span>
            <div class="car-doors"><div class="door left-door"></div><div class="door right-door"></div></div>
          </div>
        </div>
      `).join("")}
    </div>
    <div class="call-side">
      ${floorRows.map((floor) => `
        <div class="hall-controls" data-floor="${floor}">
          ${floor < FLOOR_COUNT - 1 ? `<button class="hall-button" data-call-floor="${floor}" data-direction="up" aria-label="Call elevator up from floor ${floor}">↑</button>` : `<span class="call-spacer"></span>`}
          ${floor > 0 ? `<button class="hall-button" data-call-floor="${floor}" data-direction="down" aria-label="Call elevator down from floor ${floor}">↓</button>` : `<span class="call-spacer"></span>`}
        </div>
      `).join("")}
    </div>
  `;
  building.querySelectorAll("[data-call-floor]").forEach((button) => {
    button.addEventListener("click", () => {
      engine.requestHall(Number(button.dataset.callFloor), button.dataset.direction);
    });
  });
}
function createCarControls() {
  carControls.innerHTML = Array.from({ length: ELEVATOR_COUNT }, (_, id) => `
    <article class="car-card" data-card="${id}">
      <div class="car-card-header">
        <div><span class="car-chip">C${id}</span><strong>Elevator ${id}</strong></div>
        <span class="car-state" data-state="${id}"><i></i>IDLE</span>
      </div>
      <div class="car-summary">
        <div><span>CURRENT FLOOR</span><strong data-current-floor="${id}">00</strong></div>
        <div><span>NEXT STOP</span><strong data-next-stop="${id}">—</strong></div>
        <div class="direction-display" data-direction="${id}">—</div>
      </div>
      <div class="destination-label"><span>DESTINATION FLOOR</span><i>SELECT</i></div>
      <div class="floor-buttons">
        ${Array.from({ length: FLOOR_COUNT }, (_, floor) => `
          <button type="button" class="destination-button" data-car-id="${id}" data-destination="${floor}" aria-label="Send elevator ${id} to floor ${floor}">${floor}</button>
        `).join("")}
      </div>
      <div class="door-status"><span class="door-status-light" data-door-light="${id}"></span><span data-door-text="${id}">DOORS CLOSED</span><small data-trips="${id}">0 TRIPS</small></div>
    </article>
  `).join("");
  carControls.querySelectorAll("[data-destination]").forEach((button) => {
    button.addEventListener("click", () => {
      engine.requestDestination(Number(button.dataset.carId), Number(button.dataset.destination));
    });
  });
}
function carStateLabel(car) {
  if (car.phase === "moving")
    return "MOVING";
  if (car.phase === "opening")
    return "OPENING";
  if (car.phase === "dwelling")
    return "OPEN";
  if (car.phase === "closing")
    return "CLOSING";
  return "IDLE";
}
function formatTime(seconds) {
  const hours = Math.floor(seconds / 3600).toString().padStart(2, "0");
  const minutes = Math.floor(seconds % 3600 / 60).toString().padStart(2, "0");
  const secs = Math.floor(seconds % 60).toString().padStart(2, "0");
  return `${hours}:${minutes}:${secs}`;
}
function render(snapshot) {
  const active = snapshot.elevators.filter((car) => car.phase !== "idle").length;
  byId("active-cars").textContent = String(active);
  byId("queue-count").textContent = String(snapshot.hallCalls.length);
  byId("avg-wait").textContent = snapshot.averageWait.toFixed(1);
  byId("completed-count").textContent = String(snapshot.completedTrips);
  byId("event-count").textContent = `${snapshot.events.length} EVENTS`;
  byId("pause-icon").textContent = snapshot.paused ? "▶" : "Ⅱ";
  byId("pause-label").textContent = snapshot.paused ? "Resume" : "Pause";
  byId("speed-output").textContent = `${snapshot.speed}×`;
  byId("building-rate").textContent = `${snapshot.speed}× SIMULATION SPEED`;
  byId("speed-range").value = String(snapshot.speed);
  document.body.classList.toggle("is-paused", snapshot.paused);
  snapshot.elevators.forEach((car) => {
    const carEl = building.querySelector(`[data-car="${car.id}"]`);
    carEl.style.bottom = `${car.position * FLOOR_HEIGHT}px`;
    carEl.dataset.phase = car.phase;
    carEl.querySelector("[data-car-label]").textContent = `C${car.id} · ${String(Math.round(car.position)).padStart(2, "0")}`;
    const openProgress = car.phase === "opening" ? Math.min(car.phaseElapsed / 700, 1) : car.phase === "dwelling" ? 1 : car.phase === "closing" ? Math.max(0, 1 - car.phaseElapsed / 650) : 0;
    carEl.style.setProperty("--door-open", openProgress.toFixed(3));
    byIdState(car, openProgress);
  });
  building.querySelectorAll("[data-floor]").forEach((row) => {
    const floor = Number(row.dataset.floor);
    row.querySelectorAll("[data-direction]").forEach((button) => {
      const waiting = snapshot.hallCalls.some((call) => call.floor === floor && call.direction === button.dataset.direction);
      button.classList.toggle("active", waiting);
      button.setAttribute("aria-pressed", String(waiting));
    });
  });
  carControls.querySelectorAll("[data-destination]").forEach((button) => {
    const car = snapshot.elevators[Number(button.dataset.carId)];
    const floor = Number(button.dataset.destination);
    const selected = car.destinations.has(floor);
    button.classList.toggle("selected", selected);
    button.setAttribute("aria-pressed", String(selected));
  });
  eventLog.innerHTML = snapshot.events.map((event) => `
    <div class="event-item ${event.id === snapshot.events[0]?.id ? "latest" : ""}">
      <time>${formatTime(event.time)}</time>
      <span class="event-mark ${event.car !== null ? "car-event" : ""}"></span>
      <p>${event.car !== null ? `<b>CAR ${event.car}</b> ` : ""}${event.message.replace(/^Car \d /, "")}</p>
    </div>
  `).join("");
}
function byIdState(car, openProgress) {
  const state = document.querySelector(`[data-state="${car.id}"]`);
  state.dataset.phase = car.phase;
  state.innerHTML = `<i></i>${carStateLabel(car)}`;
  document.querySelector(`[data-current-floor="${car.id}"]`).textContent = String(Math.round(car.position)).padStart(2, "0");
  document.querySelector(`[data-next-stop="${car.id}"]`).textContent = car.target === null ? "—" : String(car.target).padStart(2, "0");
  document.querySelector(`[data-direction="${car.id}"]`).textContent = car.direction ? iconDirection(car.direction) : "—";
  document.querySelector(`[data-door-light="${car.id}"]`).classList.toggle("open", openProgress > 0.05);
  document.querySelector(`[data-door-text="${car.id}"]`).textContent = openProgress > 0.95 ? "DOORS OPEN" : car.phase === "moving" ? "DOORS CLOSED" : `DOORS ${openProgress > 0 ? "TRANSITION" : "CLOSED"}`;
  document.querySelector(`[data-trips="${car.id}"]`).textContent = `${car.trips} TRIPS`;
}
function updateClock() {
  byId("clock-time").textContent = new Date().toLocaleTimeString("en-GB");
}
createBuilding();
createCarControls();
engine.subscribe(() => render(engine.getSnapshot()));
render(engine.getSnapshot());
updateClock();
setInterval(updateClock, 1000);
byId("pause-button").addEventListener("click", () => engine.togglePause());
byId("reset-button").addEventListener("click", () => engine.reset());
byId("speed-range").addEventListener("input", (event) => {
  engine.setSpeed(Number(event.target.value));
});
function animate(now) {
  engine.tick(now);
  requestAnimationFrame(animate);
}
requestAnimationFrame(animate);
