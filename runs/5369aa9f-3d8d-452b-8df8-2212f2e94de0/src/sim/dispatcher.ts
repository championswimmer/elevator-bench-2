/**
 * Hall-call assignment. Each call goes to the car with the lowest estimated
 * arrival time, and is re-evaluated as conditions change.
 */
import type { SimConfig } from "../config";
import type { Elevator } from "./elevator";
import { estimateArrival } from "./planner";
import type { HallCall, Stops } from "./types";

const FULL_CAR_PENALTY = 30;
/** Seconds charged for a completely loaded car, scaled by occupancy. */
const LOAD_PENALTY = 3;
/** A rival car must be this much faster before a call changes hands. */
const REASSIGN_MARGIN = 2;

export function stopsFor(car: Elevator, calls: Iterable<HallCall>, ignore?: HallCall): Stops {
  const stops: Stops = { car: new Set(car.carCalls), up: new Set(), down: new Set() };
  if (car.isFull) return stops;
  for (const call of calls) {
    if (call.carId !== car.id || call === ignore) continue;
    (call.direction === 1 ? stops.up : stops.down).add(call.floor);
  }
  return stops;
}

export function eta(car: Elevator, call: HallCall, calls: Iterable<HallCall>, config: SimConfig): number {
  return estimateArrival(
    {
      position: car.position,
      speed: Math.abs(car.velocity),
      heading: car.direction,
      doorDelay: car.doorDelay,
      stops: stopsFor(car, calls, call),
    },
    call.floor,
    call.direction,
    config,
  );
}

function cost(car: Elevator, call: HallCall, calls: Map<string, HallCall>, config: SimConfig): number {
  if (!car.inService) return Number.POSITIVE_INFINITY;
  const load = (car.riders.length / config.capacity) * LOAD_PENALTY;
  return eta(car, call, calls.values(), config) + load + (car.isFull ? FULL_CAR_PENALTY : 0);
}

/** True once the assigned car is too close to arrival to be worth swapping. */
function isCommitted(car: Elevator, call: HallCall): boolean {
  if (!car.inService || car.isFull) return false;
  if (car.isStoppedAt(call.floor)) return car.direction === call.direction;
  const gap = (call.floor - car.position) * Math.sign(car.velocity);
  return car.isMoving && gap > 0 && gap <= car.brakeDistance + 0.75;
}

/** Assign or reassign one call. Returns true if it changed cars. */
export function dispatch(
  call: HallCall,
  cars: Elevator[],
  calls: Map<string, HallCall>,
  config: SimConfig,
): boolean {
  const current = call.carId === null ? undefined : cars[call.carId];
  if (current && isCommitted(current, call)) return false;

  let best: Elevator | null = null;
  let bestCost = Number.POSITIVE_INFINITY;
  for (const car of cars) {
    const c = cost(car, call, calls, config);
    if (c < bestCost) {
      best = car;
      bestCost = c;
    }
  }

  if (current && current.inService && best !== current) {
    if (bestCost > cost(current, call, calls, config) - REASSIGN_MARGIN) return false;
  }
  const next = best ? best.id : null;
  if (next === call.carId) return false;
  call.carId = next;
  return true;
}
