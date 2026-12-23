import { Building } from "./Building";
import { View } from "./View";

const building = new Building();
let speed = 1;
let paused = false;
let lastTime = performance.now();

function advanceTo(now: number): void {
  const nextTime = Math.max(lastTime, now);
  if (!paused) building.advance((nextTime - lastTime) * speed);
  lastTime = nextTime;
}

const view = new View(
  (floor, direction) => {
    advanceTo(performance.now());
    building.callHall(floor, direction);
    view.render(building);
  },
  (id, floor) => {
    advanceTo(performance.now());
    building.selectDestination(id, floor);
    view.render(building);
  },
);

const pauseButton = document.getElementById("pause") as HTMLButtonElement;
const pauseLabel = document.getElementById("pause-label")!;
const pauseIcon = document.getElementById("pause-icon")!;
const runStatus = document.getElementById("run-status")!;
const runLabel = document.getElementById("run-label")!;
const speedSelector = document.getElementById("speed") as HTMLSelectElement;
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

document.getElementById("reset")!.addEventListener("click", () => {
  building.reset();
  lastTime = performance.now();
  view.render(building);
});

speedSelector.addEventListener("change", () => {
  advanceTo(performance.now());
  speed = Number(speedSelector.value);
  view.render(building);
});

function frame(now: number): void {
  advanceTo(now);
  view.render(building);
  requestAnimationFrame(frame);
}

view.render(building);
requestAnimationFrame(frame);
