import { SoundController } from './src/audio';
import { ELEVATOR_COUNT, FLOOR_COUNT } from './src/config';
import { ElevatorSimulation } from './src/engine';
import { ElevatorUI } from './src/ui';

declare global {
  interface Window {
    __ELEVATOR_SIM__?: ElevatorSimulation;
  }
}

function bootstrap(): void {
  const sim = new ElevatorSimulation(FLOOR_COUNT, ELEVATOR_COUNT);
  const sound = new SoundController();
  sim.onArrival = (_elevatorId, _floor, direction) => {
    sound.playArrivalChime(direction);
  };

  const ui = new ElevatorUI(sim, sound);
  window.__ELEVATOR_SIM__ = sim;

  let lastTimestamp = performance.now();

  const frame = (now: number): void => {
    const dt = Math.max(0, (now - lastTimestamp) / 1000);
    lastTimestamp = now;

    sim.step(dt);
    ui.render();

    window.requestAnimationFrame(frame);
  };

  window.requestAnimationFrame(frame);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrap, { once: true });
} else {
  bootstrap();
}
