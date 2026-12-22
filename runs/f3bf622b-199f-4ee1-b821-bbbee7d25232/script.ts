import { resolveConfig } from './src/config';
import { Simulation } from './src/engine';
import { ChimePlayer } from './src/sound';
import { SimulatorUI } from './src/ui';

const cfg = resolveConfig();
const sim = new Simulation(cfg);
const chime = new ChimePlayer();
const ui = new SimulatorUI(sim, chime);

(window as unknown as Record<string, unknown>).__elevatorSim = sim;

let last = performance.now();
function frame(now: number): void {
  const dt = (now - last) / 1000;
  last = now;
  sim.update(dt);
  ui.tick(dt);
  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);
