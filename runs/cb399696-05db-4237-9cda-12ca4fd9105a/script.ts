import { SimulatorRenderer } from './renderer';
import { ElevatorSimulation } from './simulation';

function bootstrap(): void {
  const simulation = new ElevatorSimulation();
  const renderer = new SimulatorRenderer(simulation);

  let lastTimestamp = performance.now();

  const tick = (now: number): void => {
    const dt = (now - lastTimestamp) / 1000;
    lastTimestamp = now;

    simulation.step(dt);
    renderer.render();

    requestAnimationFrame(tick);
  };

  requestAnimationFrame(tick);

  // Keyboard shortcut: Space to pause/resume when not focused on a button
  window.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.code === 'Space' && document.activeElement === document.body) {
      event.preventDefault();
      simulation.paused = !simulation.paused;
      renderer.render();
    }
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrap);
} else {
  bootstrap();
}
