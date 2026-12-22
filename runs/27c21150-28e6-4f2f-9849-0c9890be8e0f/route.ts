import { ACCELERATION, DOOR_DWELL, DOOR_TRAVEL_TIME, MAX_SPEED } from "./config";

export type Dir = -1 | 0 | 1;

/** Everything one car has promised to do. */
export interface Calls {
  car: Set<number>;
  up: Set<number>;
  down: Set<number>;
}

export const hallSet = (calls: Calls, dir: Dir): Set<number> => (dir > 0 ? calls.up : calls.down);

/**
 * LOOK rule. Travelling in `dir`, stop at the nearest floor wanted by a rider or by
 * someone going the same way. If there is none, run to the furthest opposite call,
 * where the car will turn around. Floors closer than `minDistance` are out of reach.
 */
export function nextStop(calls: Calls, pos: number, dir: Dir, minDistance: number): number | null {
  if (dir === 0) return null;
  const distance = (f: number) => (f - pos) * dir;
  let near: number | null = null;
  for (const set of [calls.car, hallSet(calls, dir)]) {
    for (const f of set) {
      if (distance(f) >= minDistance && (near === null || distance(f) < distance(near))) near = f;
    }
  }
  if (near !== null) return near;
  let far: number | null = null;
  for (const f of hallSet(calls, -dir as Dir)) {
    if (distance(f) >= minDistance && (far === null || distance(f) > distance(far))) far = f;
  }
  return far;
}

const STOP_COST = 2 * DOOR_TRAVEL_TIME + DOOR_DWELL + MAX_SPEED / ACCELERATION;

/** Seconds until a car following the LOOK rule would answer a hall call. Mutates `calls`. */
export function estimateArrival(
  calls: Calls, pos: number, dir: Dir, brake: number, floor: number, callDir: Dir,
): number {
  hallSet(calls, callDir).add(floor);
  let heading: Dir = dir || ((Math.sign(floor - pos) || callDir) as Dir);
  let reach = brake;
  let time = 0;
  let flips = 0;
  while (flips < 4) {
    const stop = nextStop(calls, pos, heading, reach);
    if (stop === null) {
      heading = -heading as Dir;
      reach = 0;
      flips++;
      continue;
    }
    time += Math.abs(stop - pos) / MAX_SPEED;
    pos = stop;
    reach = 0;
    calls.car.delete(stop);
    const goesOn = nextStop(calls, pos, heading, 1e-6) !== null;
    if (!goesOn && !hallSet(calls, heading).has(stop)) heading = -heading as Dir;
    if (stop === floor && heading === callDir) return time;
    hallSet(calls, heading).delete(stop);
    time += STOP_COST;
  }
  return time + 60;
}
