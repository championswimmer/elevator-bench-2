import { NUM_ELEVATORS, NUM_FLOORS } from './config';
import { Simulation } from './sim';
import { Traffic } from './traffic';
import { View } from './ui';
import type { Pattern } from './types';

const $ = <T extends HTMLElement>(id: string): T => {
  const n = document.getElementById(id);
  if (!n) throw new Error(`Missing #${id}`);
  return n as T;
};

const traffic = new Traffic();
let sim = new Simulation();
let speed = 1;
let paused = false;

const view = new View($('building'), $('cars'), $('metrics'), $('log'), {
  onHall: (floor, dir) => sim.pressHall(floor, dir),
  onCar: (car, floor) => sim.pressCar(car, floor),
  onDoor: (car, action) => sim.pressDoor(car, action),
});

function attach(s: Simulation): void {
  s.onLog = (t, msg, kind) => view.addLog(t, msg, kind);
  s.onLog(0, `Simulation ready: ${NUM_FLOORS} floors, ${NUM_ELEVATORS} cars`, 'info');
}
attach(sim);

// ── header copy ──
$('subtitle').textContent =
  `${NUM_FLOORS} floors (0–${NUM_FLOORS - 1}) · ${NUM_ELEVATORS} elevators · LOOK sweep with ETA-based dispatch`;

// ── controls ──
const pauseBtn = $<HTMLButtonElement>('btn-pause');
function setPaused(p: boolean): void {
  paused = p;
  pauseBtn.textContent = p ? '▶ Resume' : '⏸ Pause';
  pauseBtn.classList.toggle('active', p);
  document.body.classList.toggle('paused', p);
}
pauseBtn.addEventListener('click', () => setPaused(!paused));

const speedBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('#speed-seg button'));
function setSpeed(v: number): void {
  speed = v;
  for (const b of speedBtns) b.classList.toggle('active', Number(b.dataset.speed) === v);
}
for (const b of speedBtns) b.addEventListener('click', () => setSpeed(Number(b.dataset.speed)));
setSpeed(1);

$('btn-reset').addEventListener('click', () => {
  sim = new Simulation();
  view.resetLog();
  attach(sim);
  traffic.setRate(traffic.rate);
});

const rate = $<HTMLInputElement>('traffic-rate');
const rateOut = $<HTMLOutputElement>('traffic-rate-out');
function applyRate(): void {
  const v = Number(rate.value);
  traffic.setRate(v);
  rateOut.textContent = v === 0 ? 'off' : `${v}/min`;
}
rate.addEventListener('input', applyRate);
rate.value = String(traffic.rate);
applyRate();

const pattern = $<HTMLSelectElement>('traffic-pattern');
pattern.addEventListener('change', () => {
  traffic.pattern = pattern.value as Pattern;
});

$('btn-burst').addEventListener('click', () => {
  for (let i = 0; i < 6; i++) traffic.spawn(sim);
});

window.addEventListener('keydown', (ev) => {
  const t = ev.target as HTMLElement | null;
  if (ev.code === 'Space' && t && !['BUTTON', 'INPUT', 'SELECT'].includes(t.tagName)) {
    ev.preventDefault();
    setPaused(!paused);
  }
});

// ── main loop: fixed sub-steps for stable physics at any speed ──
const STEP = 1 / 60;
let last = performance.now();
let acc = 0;
function frame(now: number): void {
  const real = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (!paused) {
    acc += real * speed;
    let guard = 0;
    while (acc >= STEP && guard++ < 60) {
      traffic.update(sim, STEP);
      sim.update(STEP);
      acc -= STEP;
    }
    if (guard >= 60) acc = 0;
  }
  view.render(sim);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

