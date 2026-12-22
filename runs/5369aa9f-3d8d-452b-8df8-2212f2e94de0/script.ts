/** Entry point: builds the simulation, wires the controls and runs the clock. */
import { DEFAULT_CONFIG } from "./src/config";
import { Simulation } from "./src/sim/simulation";
import { randomTrip } from "./src/sim/traffic";
import type { TrafficPattern } from "./src/sim/types";
import { BuildingView } from "./src/ui/building";
import { Dashboard } from "./src/ui/dashboard";
import { byId, setText, toggle } from "./src/ui/dom";
import { CarPanels } from "./src/ui/panels";

/** Fixed physics step, so behaviour does not depend on frame rate or speed. */
const STEP = 1 / 60;
/** Longest real-time gap simulated at once (e.g. after the tab was hidden). */
const MAX_FRAME = 0.1;
/** The dashboard is text, so a few updates a second is plenty. */
const DASHBOARD_INTERVAL_MS = 150;
const BURST_SIZE = 8;

const sim = new Simulation(DEFAULT_CONFIG);
let paused = false;
let speed = 1;
let selectedCar = 0;
let dashboardDue = 0;

function selectCar(id: number): void {
  selectedCar = id;
}

const building = new BuildingView(byId("building"), sim, (id) => {
  selectCar(id);
  panels.reveal(id);
});
const panels = new CarPanels(byId("panels"), sim, selectCar);
const dashboard = new Dashboard(sim);

byId("summary").textContent = `${sim.config.floorCount} floors · ${sim.config.elevatorCount} cars`;

// ---- Controls -------------------------------------------------------------

const pauseButton = byId<HTMLButtonElement>("pause");
function setPaused(value: boolean): void {
  paused = value;
  setText(pauseButton, paused ? "Resume" : "Pause");
  pauseButton.setAttribute("aria-pressed", String(paused));
  toggle(document.body, "paused", paused);
}
pauseButton.addEventListener("click", () => setPaused(!paused));

const speedButtons = [...document.querySelectorAll<HTMLButtonElement>("[data-speed]")];
function setSpeed(value: number): void {
  speed = value;
  for (const b of speedButtons) b.setAttribute("aria-pressed", String(Number(b.dataset.speed) === speed));
}
for (const b of speedButtons) b.addEventListener("click", () => setSpeed(Number(b.dataset.speed)));
setSpeed(1);

function reset(): void {
  sim.reset();
  building.invalidate();
  dashboard.invalidate();
  dashboardDue = 0;
  setPaused(false);
}
byId("reset").addEventListener("click", reset);

const trafficToggle = byId<HTMLInputElement>("traffic-on");
const patternSelect = byId<HTMLSelectElement>("traffic-pattern");
const rateSlider = byId<HTMLInputElement>("traffic-rate");
const rateLabel = byId("traffic-rate-label");

function syncTraffic(): void {
  sim.traffic.enabled = trafficToggle.checked;
  sim.traffic.pattern = patternSelect.value as TrafficPattern;
  sim.traffic.perMinute = Number(rateSlider.value);
  setText(rateLabel, `${rateSlider.value} / min`);
}
for (const control of [trafficToggle, patternSelect, rateSlider]) control.addEventListener("input", syncTraffic);
// Browsers may restore form values on reload, so read them once up front.
syncTraffic();

byId("burst").addEventListener("click", () => {
  for (let i = 0; i < BURST_SIZE; i++) {
    const { origin, destination } = randomTrip(sim.traffic.pattern, sim.config.floorCount);
    sim.addPassenger(origin, destination);
  }
});

document.addEventListener("keydown", (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
  // Leave Space and letters alone while a control has focus.
  if (event.target instanceof Element && event.target.closest("button, input, select")) return;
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

// ---- Clock ----------------------------------------------------------------

let previous = performance.now();
let backlog = 0;

function frame(now: number): void {
  const elapsed = Math.max(0, Math.min((now - previous) / 1000, MAX_FRAME));
  previous = now;

  // Button presses still register while paused; only time stands still.
  if (!paused) backlog += elapsed * speed;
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
