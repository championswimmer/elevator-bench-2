import { ELEVATOR_COUNT, FLOOR_COUNT, FLOOR_HEIGHT } from "./config";
import { ElevatorEngine } from "./engine";
import type { Direction, Elevator, SimulationSnapshot } from "./types";

const engine = new ElevatorEngine();
const building = document.querySelector<HTMLElement>("#building")!;
const carControls = document.querySelector<HTMLElement>("#car-controls")!;
const eventLog = document.querySelector<HTMLElement>("#event-log")!;
const byId = (id: string) => document.querySelector<HTMLElement>(`#${id}`)!;

const floorRows = Array.from({ length: FLOOR_COUNT }, (_, index) => FLOOR_COUNT - 1 - index);

function iconDirection(direction: Direction) {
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

  building.querySelectorAll<HTMLButtonElement>("[data-call-floor]").forEach((button) => {
    button.addEventListener("click", () => {
      engine.requestHall(Number(button.dataset.callFloor), button.dataset.direction as Direction);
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

  carControls.querySelectorAll<HTMLButtonElement>("[data-destination]").forEach((button) => {
    button.addEventListener("click", () => {
      engine.requestDestination(Number(button.dataset.carId), Number(button.dataset.destination));
    });
  });
}

function carStateLabel(car: Elevator) {
  if (car.phase === "moving") return "MOVING";
  if (car.phase === "opening") return "OPENING";
  if (car.phase === "dwelling") return "OPEN";
  if (car.phase === "closing") return "CLOSING";
  return "IDLE";
}

function formatTime(seconds: number) {
  const hours = Math.floor(seconds / 3600).toString().padStart(2, "0");
  const minutes = Math.floor((seconds % 3600) / 60).toString().padStart(2, "0");
  const secs = Math.floor(seconds % 60).toString().padStart(2, "0");
  return `${hours}:${minutes}:${secs}`;
}

function render(snapshot: SimulationSnapshot) {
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
  (byId("speed-range") as HTMLInputElement).value = String(snapshot.speed);
  document.body.classList.toggle("is-paused", snapshot.paused);

  snapshot.elevators.forEach((car) => {
    const carEl = building.querySelector<HTMLElement>(`[data-car="${car.id}"]`)!;
    carEl.style.bottom = `${car.position * FLOOR_HEIGHT}px`;
    carEl.dataset.phase = car.phase;
    carEl.querySelector<HTMLElement>("[data-car-label]")!.textContent = `C${car.id} · ${String(Math.round(car.position)).padStart(2, "0")}`;
    const openProgress = car.phase === "opening"
      ? Math.min(car.phaseElapsed / 700, 1)
      : car.phase === "dwelling"
        ? 1
        : car.phase === "closing"
          ? Math.max(0, 1 - car.phaseElapsed / 650)
          : 0;
    carEl.style.setProperty("--door-open", openProgress.toFixed(3));

    byIdState(car, openProgress);
  });

  building.querySelectorAll<HTMLElement>("[data-floor]").forEach((row) => {
    const floor = Number(row.dataset.floor);
    row.querySelectorAll<HTMLButtonElement>("[data-direction]").forEach((button) => {
      const waiting = snapshot.hallCalls.some(
        (call) => call.floor === floor && call.direction === button.dataset.direction,
      );
      button.classList.toggle("active", waiting);
      button.setAttribute("aria-pressed", String(waiting));
    });
  });

  carControls.querySelectorAll<HTMLButtonElement>("[data-destination]").forEach((button) => {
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

function byIdState(car: Elevator, openProgress: number) {
  const state = document.querySelector<HTMLElement>(`[data-state="${car.id}"]`)!;
  state.dataset.phase = car.phase;
  state.innerHTML = `<i></i>${carStateLabel(car)}`;
  document.querySelector<HTMLElement>(`[data-current-floor="${car.id}"]`)!.textContent = String(Math.round(car.position)).padStart(2, "0");
  document.querySelector<HTMLElement>(`[data-next-stop="${car.id}"]`)!.textContent = car.target === null ? "—" : String(car.target).padStart(2, "0");
  document.querySelector<HTMLElement>(`[data-direction="${car.id}"]`)!.textContent = car.direction ? iconDirection(car.direction) : "—";
  document.querySelector<HTMLElement>(`[data-door-light="${car.id}"]`)!.classList.toggle("open", openProgress > 0.05);
  document.querySelector<HTMLElement>(`[data-door-text="${car.id}"]`)!.textContent = openProgress > 0.95 ? "DOORS OPEN" : car.phase === "moving" ? "DOORS CLOSED" : `DOORS ${openProgress > 0 ? "TRANSITION" : "CLOSED"}`;
  document.querySelector<HTMLElement>(`[data-trips="${car.id}"]`)!.textContent = `${car.trips} TRIPS`;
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
  engine.setSpeed(Number((event.target as HTMLInputElement).value));
});

function animate(now: number) {
  engine.tick(now);
  requestAnimationFrame(animate);
}
requestAnimationFrame(animate);
