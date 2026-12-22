import { NUM_FLOORS } from './config';
import type { Pattern } from './types';
import type { Simulation } from './sim';

/** Poisson passenger generator with a few commuter-style patterns. */
export class Traffic {
  pattern: Pattern = 'mixed';
  private perMinute = 8;
  private timer = 0;

  constructor() {
    this.timer = this.nextGap();
  }

  get rate(): number {
    return this.perMinute;
  }

  setRate(perMinute: number): void {
    this.perMinute = perMinute;
    this.timer = this.nextGap();
  }

  update(sim: Simulation, dt: number): void {
    if (this.perMinute <= 0) return;
    this.timer -= dt;
    let guard = 0;
    while (this.timer <= 0 && guard++ < 20) {
      this.spawn(sim);
      this.timer += this.nextGap();
    }
  }

  spawn(sim: Simulation): void {
    const top = NUM_FLOORS - 1;
    const other = (not: number): number => {
      let f = Math.floor(Math.random() * NUM_FLOORS);
      if (f === not) f = (f + 1 + Math.floor(Math.random() * (NUM_FLOORS - 1))) % NUM_FLOORS;
      return f;
    };
    const above0 = (): number => 1 + Math.floor(Math.random() * top);
    let origin: number;
    let dest: number;
    const r = Math.random();
    switch (this.pattern) {
      case 'upPeak':
        if (r < 0.8) {
          origin = 0;
          dest = above0();
        } else {
          origin = other(-1);
          dest = other(origin);
        }
        break;
      case 'downPeak':
        if (r < 0.8) {
          origin = above0();
          dest = 0;
        } else {
          origin = other(-1);
          dest = other(origin);
        }
        break;
      case 'interfloor':
        origin = 1 + Math.floor(Math.random() * Math.max(1, top));
        dest = 1 + Math.floor(Math.random() * Math.max(1, top));
        if (origin === dest) dest = dest === top ? 1 : dest + 1;
        break;
      default: // mixed: lobby-heavy office traffic
        if (r < 0.4) {
          origin = 0;
          dest = above0();
        } else if (r < 0.7) {
          origin = above0();
          dest = 0;
        } else {
          origin = other(-1);
          dest = other(origin);
        }
    }
    sim.spawnPassenger(origin, dest);
  }

  private nextGap(): number {
    if (this.perMinute <= 0) return 1;
    return -Math.log(1 - Math.random()) / (this.perMinute / 60);
  }
}
