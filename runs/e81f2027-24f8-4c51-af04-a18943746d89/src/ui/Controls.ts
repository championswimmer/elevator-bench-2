import type { Building } from '../Building';
import type { SimulationLoop } from '../SimulationLoop';
import { SPEED_OPTIONS } from '../config';
import { button, byId, setAttr, setText } from './dom';

/** Pause, reset and speed. */
export class Controls {
  private readonly pause = byId('pause');
  private readonly speeds: Array<{ speed: number; element: HTMLButtonElement }>;

  constructor(
    building: Building,
    private readonly loop: SimulationLoop,
  ) {
    this.pause.addEventListener('click', () => {
      loop.paused = !loop.paused;
    });
    byId('reset').addEventListener('click', () => {
      building.reset();
      loop.paused = false;
    });
    this.speeds = SPEED_OPTIONS.map((speed) => ({
      speed,
      element: button('speed', `${speed}x`, `${speed}x speed`, () => {
        loop.speed = speed;
      }),
    }));
    byId('speeds').append(...this.speeds.map((s) => s.element));
  }

  render(): void {
    setText(this.pause, this.loop.paused ? 'Resume' : 'Pause');
    if (document.body.classList.contains('paused') !== this.loop.paused) {
      document.body.classList.toggle('paused', this.loop.paused);
    }
    for (const { speed, element } of this.speeds) {
      setAttr(element, 'aria-pressed', String(speed === this.loop.speed));
    }
  }
}
