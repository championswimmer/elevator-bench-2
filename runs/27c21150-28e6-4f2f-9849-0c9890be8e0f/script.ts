import { Simulation, type Traffic } from "./simulation";
import { View } from "./view";

const STEP = 1 / 60;
const SPEEDS = [1, 2, 4];

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
}

const sim = new Simulation();
const view = new View(sim, byId("building"), byId("panels"), byId("metrics"));

let speed = 1;
let paused = false;

const speedGroup = byId("speed");
const speedButtons = SPEEDS.map((value) => {
  const el = document.createElement("button");
  el.type = "button";
  el.textContent = `${value}×`;
  el.addEventListener("click", () => setSpeed(value));
  speedGroup.append(el);
  return el;
});

function setSpeed(value: number): void {
  speed = value;
  speedButtons.forEach((el, i) => el.setAttribute("aria-pressed", String(SPEEDS[i] === value)));
}
setSpeed(1);

const pauseButton = byId<HTMLButtonElement>("pause");
pauseButton.addEventListener("click", () => {
  paused = !paused;
  pauseButton.textContent = paused ? "Resume" : "Pause";
});
byId("reset").addEventListener("click", () => sim.reset());

const traffic = byId<HTMLSelectElement>("traffic");
const applyTraffic = () => (sim.traffic = traffic.value as Traffic);
traffic.addEventListener("change", applyTraffic);
applyTraffic(); // Browsers may restore the previous choice on reload.

let last = performance.now();
let backlog = 0;

function frame(now: number): void {
  // Cap the gap so a background tab resumes where it left off instead of jumping.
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
