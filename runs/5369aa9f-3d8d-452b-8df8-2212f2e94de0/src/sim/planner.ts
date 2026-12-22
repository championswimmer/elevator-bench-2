/**
 * Pure routing logic (LOOK algorithm). The cars drive with it and the
 * dispatcher replays it to estimate arrival times, so both always agree.
 */
import type { SimConfig } from "../config";
import type { Direction, Heading, Stops } from "./types";

export interface Step {
  floor: number;
  /** Direction the car expects to serve once it gets there. */
  direction: Heading;
}

const EPSILON = 1e-6;

export function hallStops(stops: Stops, direction: Direction): Set<number> {
  return direction === 1 ? stops.up : stops.down;
}

function allStops(stops: Stops): number[] {
  return [...stops.car, ...stops.up, ...stops.down];
}

export function hasStopBeyond(floor: number, direction: Direction, stops: Stops): boolean {
  return allStops(stops).some((f) => (f - floor) * direction > 0);
}

/**
 * The next floor to stop at.
 *
 * A car keeps its heading while there is work ahead: it takes car calls and
 * same-direction hall calls in order, then runs to the furthest opposite-
 * direction hall call and turns around.
 *
 * `brakeDistance` is how far a moving car needs to stop; floors closer than
 * that are skipped, and a moving car never plans a reversal.
 */
export function planNext(
  position: number,
  brakeDistance: number,
  heading: Heading,
  stops: Stops,
): Step | null {
  if (heading === 0) {
    let nearest: number | null = null;
    for (const f of allStops(stops)) {
      if (nearest === null || Math.abs(f - position) < Math.abs(nearest - position)) nearest = f;
    }
    if (nearest === null) return null;
    if (Math.abs(nearest - position) < EPSILON) {
      return { floor: nearest, direction: stops.up.has(nearest) ? 1 : stops.down.has(nearest) ? -1 : 0 };
    }
    return planNext(position, brakeDistance, nearest > position ? 1 : -1, stops);
  }

  const reversed: Direction = heading === 1 ? -1 : 1;
  const directions: Direction[] = brakeDistance > 0 ? [heading] : [heading, reversed];

  for (const direction of directions) {
    const opposite: Direction = direction === 1 ? -1 : 1;
    const reach = (f: number) => (f - position) * direction;
    const ahead = (f: number) => reach(f) >= brakeDistance - EPSILON;

    const along = [...stops.car, ...hallStops(stops, direction)].filter(ahead);
    if (along.length > 0) {
      const floor = along.reduce((a, b) => (reach(b) < reach(a) ? b : a));
      return { floor, direction };
    }

    const against = [...hallStops(stops, opposite)].filter(ahead);
    if (against.length > 0) {
      const floor = against.reduce((a, b) => (reach(b) > reach(a) ? b : a));
      return { floor, direction: opposite };
    }
  }
  return null;
}

/** Which way a car that has just stopped at `floor` should announce. */
export function serviceDirection(floor: number, arriving: Heading, stops: Stops): Heading {
  if (arriving !== 0) {
    const reversed: Direction = arriving === 1 ? -1 : 1;
    if (hallStops(stops, arriving).has(floor) || hasStopBeyond(floor, arriving, stops)) return arriving;
    if (hallStops(stops, reversed).has(floor) || hasStopBeyond(floor, reversed, stops)) return reversed;
  }
  if (stops.up.has(floor)) return 1;
  if (stops.down.has(floor)) return -1;
  return 0;
}

/** Travel time under a trapezoidal speed profile, starting at `speed`. */
export function travelTime(distance: number, speed: number, config: SimConfig): number {
  const { maxSpeed, acceleration } = config;
  // Treat a moving car as partway through a trip that began from rest.
  const fromRest = distance + (speed * speed) / (2 * acceleration);
  const time =
    fromRest >= (maxSpeed * maxSpeed) / acceleration
      ? fromRest / maxSpeed + maxSpeed / acceleration
      : 2 * Math.sqrt(fromRest / acceleration);
  return Math.max(0, time - speed / acceleration);
}

export interface CarSnapshot {
  position: number;
  speed: number;
  heading: Heading;
  /** Seconds until the doors are shut and the car can move. */
  doorDelay: number;
  stops: Stops;
}

/** Seconds until the car would open for a hall call, following its current plan. */
export function estimateArrival(
  snapshot: CarSnapshot,
  floor: number,
  direction: Direction,
  config: SimConfig,
): number {
  const stops: Stops = {
    car: new Set(snapshot.stops.car),
    up: new Set(snapshot.stops.up),
    down: new Set(snapshot.stops.down),
  };
  hallStops(stops, direction).add(floor);

  const stopCost = config.doorOpenSeconds + config.doorDwellSeconds + config.doorCloseSeconds;
  let { position, speed, heading } = snapshot;
  let elapsed = snapshot.doorDelay;

  for (let i = 0; i < config.floorCount * 4; i++) {
    const brake = (speed * speed) / (2 * config.acceleration);
    const step = planNext(position, brake, heading, stops);
    if (!step) {
      if (speed === 0 || heading === 0) break;
      // Nothing reachable ahead: brake to a halt, then plan again.
      elapsed += speed / config.acceleration;
      position += brake * heading;
      speed = 0;
      continue;
    }
    elapsed += travelTime(Math.abs(step.floor - position), speed, config);
    position = step.floor;
    speed = 0;
    stops.car.delete(position);
    heading = serviceDirection(position, step.direction, stops);
    if (position === floor && heading === direction) return elapsed;
    if (heading !== 0) hallStops(stops, heading).delete(position);
    elapsed += stopCost;
  }
  return Number.POSITIVE_INFINITY;
}
