import type { SimConfig } from './config';
import type { Direction, Elevator, HallCall } from './types';

export function getCandidateStops(car: Elevator, hallCalls: HallCall[]): number[] {
  const stops = new Set<number>(car.carCalls);
  for (const p of car.passengers) stops.add(p.dest);
  for (const call of hallCalls) {
    if (call.assignedCar === car.id) stops.add(call.floor);
  }
  return Array.from(stops);
}

export function pickNextFrom(
  stops: number[],
  pos: number,
  sweepDir: Direction,
): { floor: number; sweepDir: Direction } | null {
  if (stops.length === 0) return null;

  for (const f of stops) {
    if (Math.abs(f - pos) < 0.02) return { floor: f, sweepDir };
  }

  if (sweepDir === 0) {
    let best = stops[0];
    for (const f of stops) {
      const d = Math.abs(f - pos);
      const bestD = Math.abs(best - pos);
      if (d < bestD - 1e-6 || (Math.abs(d - bestD) <= 1e-6 && f > best)) best = f;
    }
    return { floor: best, sweepDir: best >= pos ? 1 : -1 };
  }

  const ahead = stops.filter((f) =>
    sweepDir > 0 ? f - pos > 0.02 : pos - f > 0.02,
  );

  if (ahead.length > 0) {
    const floor = sweepDir > 0 ? Math.min(...ahead) : Math.max(...ahead);
    return { floor, sweepDir };
  }

  const rev = -sweepDir as Direction;
  const floor = rev > 0 ? Math.min(...stops) : Math.max(...stops);
  return { floor, sweepDir: rev };
}

export function selectNextStop(
  car: Elevator,
  hallCalls: HallCall[],
): { floor: number; sweepDir: Direction } | null {
  const stops = getCandidateStops(car, hallCalls).filter(
    (f) => Math.abs(f - car.position) >= 0.02,
  );
  return pickNextFrom(stops, car.position, car.sweepDir);
}

export function segmentDuration(dist: number): number {
  return 0.38 + dist * 0.38;
}

export function estimateArrival(
  car: Elevator,
  hallCalls: HallCall[],
  targetFloor: number,
  cfg: SimConfig,
): number {
  if (
    (car.state === 'DWELLING' || car.state === 'OPENING') &&
    Math.round(car.position) === targetFloor
  ) {
    return 0.3;
  }

  const simStops = new Set<number>(getCandidateStops(car, hallCalls));
  simStops.add(targetFloor);
  let simPos = car.position;
  let simSweep: Direction = car.sweepDir || car.direction;
  let t = 0;

  if (car.state === 'MOVING') {
    simStops.add(car.segTarget);
  } else if (car.state === 'OPENING') {
    t += (1 - car.doorOpen) * cfg.doorTime + cfg.dwellTime;
    simStops.delete(Math.round(car.position));
  } else if (car.state === 'DWELLING') {
    t += Math.max(0, car.dwellDuration - car.stateTimer) + cfg.doorTime;
    simStops.delete(Math.round(car.position));
  } else if (car.state === 'CLOSING') {
    t += (1 - car.doorOpen) * cfg.doorTime;
  }

  const stopCost = cfg.doorTime * 2 + cfg.dwellTime;
  let guard = 0;
  while (simStops.size > 0 && guard < cfg.floorCount * 4 + 40) {
    const pick = pickNextFrom(Array.from(simStops), simPos, simSweep);
    if (!pick) break;
    const dist = Math.abs(pick.floor - simPos);
    t += segmentDuration(dist);
    if (pick.floor === targetFloor) return t + cfg.doorTime;
    t += stopCost;
    simStops.delete(pick.floor);
    simPos = pick.floor;
    simSweep = pick.sweepDir;
    guard++;
  }

  return Math.abs(car.position - targetFloor) * 0.4 + cfg.doorTime;
}

export function chooseBestCar(
  cars: Elevator[],
  hallCalls: HallCall[],
  floor: number,
  cfg: SimConfig,
  excludeCarId?: number,
): number | null {
  let bestId: number | null = null;
  let bestScore = Infinity;

  for (const car of cars) {
    if (car.id === excludeCarId) continue;
    const full = car.passengers.length >= cfg.capacity;
    const eta = estimateArrival(car, hallCalls, floor, cfg);
    const assignedCount = hallCalls.reduce(
      (acc, h) => acc + (h.assignedCar === car.id ? 1 : 0),
      0,
    );
    const score =
      eta + car.passengers.length * 0.25 + assignedCount * 0.4 + (full ? 80 : 0);
    if (score < bestScore) {
      bestScore = score;
      bestId = car.id;
    }
  }
  return bestId;
}
