/** Random passenger arrivals (a Poisson process) for the auto-traffic mode. */
import type { TrafficPattern } from "./types";

export interface Trip {
  origin: number;
  destination: number;
}

/** Share of trips that follow the rush-hour flow during a peak pattern. */
const PEAK_SHARE = 0.85;
const LOBBY_SHARE = 0.35;

const randomInt = (min: number, max: number) => min + Math.floor(Math.random() * (max - min + 1));

export function randomTrip(pattern: TrafficPattern, floorCount: number): Trip {
  const top = floorCount - 1;
  if (pattern === "up-peak" && Math.random() < PEAK_SHARE) {
    return { origin: 0, destination: randomInt(1, top) };
  }
  if (pattern === "down-peak" && Math.random() < PEAK_SHARE) {
    return { origin: randomInt(1, top), destination: 0 };
  }
  const origin = Math.random() < LOBBY_SHARE ? 0 : randomInt(0, top);
  // Draw from the other floors only, so nobody travels to where they already are.
  let destination = randomInt(0, top - 1);
  if (destination >= origin) destination++;
  return { origin, destination };
}

export class TrafficGenerator {
  enabled = false;
  pattern: TrafficPattern = "mixed";
  perMinute = 20;
  /** Work remaining until the next arrival, in units of mean interval. */
  private countdown = 0.2;

  step(dt: number, floorCount: number, spawn: (trip: Trip) => void): void {
    if (!this.enabled) return;
    this.countdown -= (dt * this.perMinute) / 60;
    while (this.countdown <= 0) {
      this.countdown += -Math.log(1 - Math.random());
      spawn(randomTrip(this.pattern, floorCount));
    }
  }
}
