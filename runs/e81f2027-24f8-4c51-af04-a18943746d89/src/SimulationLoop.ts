import type { Building } from './Building';
import { DEFAULT_SPEED, MAX_FRAME_MS } from './config';

/** Maps real time to simulation time: the only place that knows about frames, pausing and speed. */
export class SimulationLoop {
  speed: number = DEFAULT_SPEED;
  paused = false;
  private lastFrame: number | null = null;

  constructor(private readonly building: Building) {}

  start(onFrame: () => void): void {
    const frame = (time: number) => {
      const elapsed = Math.min(time - (this.lastFrame ?? time), MAX_FRAME_MS);
      this.lastFrame = time;
      if (!this.paused) this.building.advance(elapsed * this.speed);
      onFrame();
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }
}
