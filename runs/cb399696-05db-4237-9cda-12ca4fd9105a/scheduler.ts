import { FLOOR_COUNT, PHYSICS } from './config';
import type { CallDirection, Direction, ElevatorState, HallCall } from './types';

/**
 * Compute stopping distance for an elevator moving at velocity v.
 */
export function getStoppingDistance(velocity: number): number {
  return (velocity * velocity) / (2 * PHYSICS.ACCELERATION);
}

/**
 * Collect all floor stops currently assigned to an elevator (both car requests
 * and assigned hall calls).
 */
export function getElevatorStopFloors(
  elevator: ElevatorState,
  hallCalls: Map<string, HallCall>
): Set<number> {
  const stops = new Set<number>(elevator.carRequests);
  for (const key of elevator.assignedHallCalls) {
    const call = hallCalls.get(key);
    if (call) {
      stops.add(call.floor);
    }
  }
  return stops;
}

/**
 * Evaluate the dispatch cost for assigning a hall call (floor, direction)
 * to a given elevator using a Directional Nearest-Car / LOOK heuristic.
 * Lower score = better candidate.
 */
export function scoreElevatorForCall(
  elevator: ElevatorState,
  floor: number,
  callDir: CallDirection,
  hallCalls: Map<string, HallCall>
): number {
  const dist = Math.abs(elevator.currentFloor - floor);
  const stops = getElevatorStopFloors(elevator, hallCalls);
  const loadPenalty = stops.size * 1.4;

  // Idle elevator: straightforward distance + slight preference over busy cars
  if (elevator.direction === 'IDLE' && elevator.doorState === 'CLOSED' && stops.size === 0) {
    return dist;
  }

  // Already stopped at the exact floor
  if (dist < 0.05 && Math.abs(elevator.velocity) < 0.05) {
    if (elevator.direction === 'IDLE' || elevator.direction === callDir) {
      return 0;
    }
  }

  const stoppingDist = getStoppingDistance(elevator.velocity);

  if (elevator.direction === 'UP') {
    const canStopOnWay = floor >= elevator.currentFloor + stoppingDist - 0.08;
    if (callDir === 'UP' && canStopOnWay) {
      // Best case: already heading UP toward this floor and can stop smoothly
      return dist + loadPenalty * 0.5;
    }
    // Must finish going UP to its highest stop, then reverse to reach `floor`
    const highestStop = Math.max(
      elevator.currentFloor,
      ...Array.from(stops),
      elevator.targetFloor ?? elevator.currentFloor
    );
    const travelToPeak = Math.max(0, highestStop - elevator.currentFloor);
    const returnDist = Math.abs(highestStop - floor);
    return travelToPeak + returnDist + FLOOR_COUNT * 0.4 + loadPenalty;
  }

  if (elevator.direction === 'DOWN') {
    const canStopOnWay = floor <= elevator.currentFloor - stoppingDist + 0.08;
    if (callDir === 'DOWN' && canStopOnWay) {
      // Best case: already heading DOWN toward this floor and can stop smoothly
      return dist + loadPenalty * 0.5;
    }
    // Must finish going DOWN to its lowest stop, then reverse to reach `floor`
    const lowestStop = Math.min(
      elevator.currentFloor,
      ...Array.from(stops),
      elevator.targetFloor ?? elevator.currentFloor
    );
    const travelToBottom = Math.max(0, elevator.currentFloor - lowestStop);
    const returnDist = Math.abs(floor - lowestStop);
    return travelToBottom + returnDist + FLOOR_COUNT * 0.4 + loadPenalty;
  }

  // IDLE but doors open/closing or has queued stops
  return dist + 1.0 + loadPenalty;
}

/**
 * Pick the best elevator for a given hall call.
 */
export function selectBestElevator(
  elevators: ElevatorState[],
  floor: number,
  callDir: CallDirection,
  hallCalls: Map<string, HallCall>
): ElevatorState {
  let best = elevators[0];
  let bestScore = Number.POSITIVE_INFINITY;

  for (const elevator of elevators) {
    const score = scoreElevatorForCall(elevator, floor, callDir, hallCalls);
    if (score < bestScore) {
      bestScore = score;
      best = elevator;
    }
  }

  return best;
}

/**
 * LOOK algorithm: determine the next target floor and travel direction for an elevator
 * based on its current position, current direction, car requests, and assigned hall calls.
 */
export function computeNextTarget(
  elevator: ElevatorState,
  hallCalls: Map<string, HallCall>
): { targetFloor: number | null; direction: Direction } {
  const stops = getElevatorStopFloors(elevator, hallCalls);
  if (stops.size === 0) {
    return { targetFloor: null, direction: 'IDLE' };
  }

  const stoppingDist = getStoppingDistance(elevator.velocity);
  const stopList = Array.from(stops);

  // Helper: find nearest stop above / at current reachable position
  const findNextUp = (minFloor: number): number | null => {
    // Prefer car requests and UP hall calls first when scanning upward
    const candidates = stopList.filter((f) => f >= minFloor);
    if (candidates.length === 0) return null;

    // Check if there are car requests or UP hall calls above
    const sameDirOrCar = candidates.filter(
      (f) =>
        elevator.carRequests.has(f) ||
        elevator.assignedHallCalls.has(`${f}:UP`)
    );
    if (sameDirOrCar.length > 0) {
      return Math.min(...sameDirOrCar);
    }
    // Otherwise go to the highest DOWN hall call so we can sweep down efficiently
    return Math.max(...candidates);
  };

  // Helper: find nearest stop below / at current reachable position
  const findNextDown = (maxFloor: number): number | null => {
    const candidates = stopList.filter((f) => f <= maxFloor);
    if (candidates.length === 0) return null;

    const sameDirOrCar = candidates.filter(
      (f) =>
        elevator.carRequests.has(f) ||
        elevator.assignedHallCalls.has(`${f}:DOWN`)
    );
    if (sameDirOrCar.length > 0) {
      return Math.max(...sameDirOrCar);
    }
    // Otherwise go to the lowest UP hall call so we can sweep up efficiently
    return Math.min(...candidates);
  };

  if (elevator.direction === 'UP') {
    const minReachable =
      elevator.velocity > 0.05
        ? elevator.currentFloor + stoppingDist - 0.08
        : elevator.currentFloor - 0.01;
    const upTarget = findNextUp(minReachable);
    if (upTarget !== null) {
      return { targetFloor: upTarget, direction: 'UP' };
    }
    // Reverse to DOWN
    const downTarget = findNextDown(elevator.currentFloor + 0.01);
    if (downTarget !== null) {
      return { targetFloor: downTarget, direction: 'DOWN' };
    }
  } else if (elevator.direction === 'DOWN') {
    const maxReachable =
      elevator.velocity < -0.05
        ? elevator.currentFloor - stoppingDist + 0.08
        : elevator.currentFloor + 0.01;
    const downTarget = findNextDown(maxReachable);
    if (downTarget !== null) {
      return { targetFloor: downTarget, direction: 'DOWN' };
    }
    // Reverse to UP
    const upTarget = findNextUp(elevator.currentFloor - 0.01);
    if (upTarget !== null) {
      return { targetFloor: upTarget, direction: 'UP' };
    }
  }

  // IDLE (or fallback): pick the nearest stop
  let nearest = stopList[0];
  let nearestDist = Math.abs(nearest - elevator.currentFloor);
  for (const f of stopList) {
    const d = Math.abs(f - elevator.currentFloor);
    if (d < nearestDist) {
      nearestDist = d;
      nearest = f;
    }
  }

  if (Math.abs(nearest - elevator.currentFloor) < 0.02) {
    // Already at that floor: choose direction from hall call if present, else IDLE
    if (elevator.assignedHallCalls.has(`${nearest}:UP`)) {
      return { targetFloor: nearest, direction: 'UP' };
    }
    if (elevator.assignedHallCalls.has(`${nearest}:DOWN`)) {
      return { targetFloor: nearest, direction: 'DOWN' };
    }
    return { targetFloor: nearest, direction: 'IDLE' };
  }

  return {
    targetFloor: nearest,
    direction: nearest > elevator.currentFloor ? 'UP' : 'DOWN',
  };
}
