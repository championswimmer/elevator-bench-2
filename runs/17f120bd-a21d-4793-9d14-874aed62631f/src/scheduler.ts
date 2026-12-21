import { SIM_CONFIG } from './config';
import type { CallDirection, Direction, ElevatorState, HallCall } from './types';

export interface DispatchDecision {
  call: HallCall;
  elevatorId: number;
  score: number;
  reassigned: boolean;
}

export function hallCallKey(floor: number, direction: CallDirection): string {
  return `${floor}:${direction}`;
}

export function getAssignedHallCalls(
  elevatorId: number,
  hallCalls: Map<string, HallCall>,
): HallCall[] {
  const result: HallCall[] = [];
  for (const call of hallCalls.values()) {
    if (call.assignedElevatorId === elevatorId) {
      result.push(call);
    }
  }
  return result;
}

/**
 * Checks whether a moving elevator can comfortably decelerate to stop at `floor`
 * without exceeding comfortable braking acceleration.
 */
export function canStopBeforeFloor(elevator: ElevatorState, floor: number): boolean {
  if (elevator.phase !== 'MOVING' || Math.abs(elevator.velocity) < 0.05) {
    return true;
  }
  const delta = floor - elevator.position;
  if (Math.abs(delta) < 0.001) {
    return false;
  }
  const travelSign = Math.sign(elevator.velocity);
  if (Math.sign(delta) !== travelSign) {
    return false;
  }
  const v = Math.abs(elevator.velocity);
  const minDist = (v * v) / (2 * SIM_CONFIG.ACCEL_FLOORS_PER_SEC2 * 1.15);
  return Math.abs(delta) >= minDist - 0.05;
}

function findUpTarget(
  elevator: ElevatorState,
  carCalls: number[],
  assigned: HallCall[],
  refPos: number,
  enforceBraking: boolean,
): number | null {
  const eps = 0.001;
  const primary: number[] = [];

  for (const f of carCalls) {
    if (f > refPos + eps && (!enforceBraking || canStopBeforeFloor(elevator, f))) {
      primary.push(f);
    }
  }
  for (const call of assigned) {
    if (
      call.direction === 'UP' &&
      call.floor > refPos + eps &&
      (!enforceBraking || canStopBeforeFloor(elevator, call.floor))
    ) {
      primary.push(call.floor);
    }
  }
  if (primary.length > 0) {
    return Math.min(...primary);
  }

  // Turnaround calls: travel to the highest DOWN hall call above us so the return sweep is optimal.
  const turnaround: number[] = [];
  for (const call of assigned) {
    if (
      call.direction === 'DOWN' &&
      call.floor > refPos + eps &&
      (!enforceBraking || canStopBeforeFloor(elevator, call.floor))
    ) {
      turnaround.push(call.floor);
    }
  }
  if (turnaround.length > 0) {
    return Math.max(...turnaround);
  }

  return null;
}

function findDownTarget(
  elevator: ElevatorState,
  carCalls: number[],
  assigned: HallCall[],
  refPos: number,
  enforceBraking: boolean,
): number | null {
  const eps = 0.001;
  const primary: number[] = [];

  for (const f of carCalls) {
    if (f < refPos - eps && (!enforceBraking || canStopBeforeFloor(elevator, f))) {
      primary.push(f);
    }
  }
  for (const call of assigned) {
    if (
      call.direction === 'DOWN' &&
      call.floor < refPos - eps &&
      (!enforceBraking || canStopBeforeFloor(elevator, call.floor))
    ) {
      primary.push(call.floor);
    }
  }
  if (primary.length > 0) {
    return Math.max(...primary);
  }

  // Turnaround calls: travel to the lowest UP hall call below us.
  const turnaround: number[] = [];
  for (const call of assigned) {
    if (
      call.direction === 'UP' &&
      call.floor < refPos - eps &&
      (!enforceBraking || canStopBeforeFloor(elevator, call.floor))
    ) {
      turnaround.push(call.floor);
    }
  }
  if (turnaround.length > 0) {
    return Math.min(...turnaround);
  }

  return null;
}

/**
 * Computes the next floor and travel direction for an elevator using LOOK scheduling.
 */
export function computeNextTargetFloor(
  elevator: ElevatorState,
  hallCalls: Map<string, HallCall>,
): { targetFloor: number | null; direction: Direction } {
  const carCalls = Array.from(elevator.carCalls);
  const assigned = getAssignedHallCalls(elevator.id, hallCalls);

  if (carCalls.length === 0 && assigned.length === 0) {
    return { targetFloor: null, direction: 'IDLE' };
  }

  // If stopped at a floor that has a pending car call or assigned hall call, serve it right away.
  if (elevator.phase !== 'MOVING') {
    const hasCurrentCarCall = elevator.carCalls.has(elevator.currentFloor);
    const currentHallCall = assigned.find((c) => c.floor === elevator.currentFloor);
    if (hasCurrentCarCall || currentHallCall) {
      const dir =
        elevator.direction !== 'IDLE'
          ? elevator.direction
          : currentHallCall
            ? currentHallCall.direction
            : 'IDLE';
      return { targetFloor: elevator.currentFloor, direction: dir };
    }
  }

  const isMoving = elevator.phase === 'MOVING';
  const refPos = elevator.position;

  if (elevator.direction === 'UP') {
    const upTarget = findUpTarget(elevator, carCalls, assigned, refPos, isMoving);
    if (upTarget !== null) {
      return { targetFloor: upTarget, direction: 'UP' };
    }
    const downTarget = findDownTarget(elevator, carCalls, assigned, refPos, false);
    if (downTarget !== null) {
      return { targetFloor: downTarget, direction: 'DOWN' };
    }
    // Fallback if a stop above was just past the comfortable braking point.
    const fallbackUp = findUpTarget(elevator, carCalls, assigned, refPos, false);
    if (fallbackUp !== null) {
      return { targetFloor: fallbackUp, direction: 'UP' };
    }
    return { targetFloor: null, direction: 'IDLE' };
  }

  if (elevator.direction === 'DOWN') {
    const downTarget = findDownTarget(elevator, carCalls, assigned, refPos, isMoving);
    if (downTarget !== null) {
      return { targetFloor: downTarget, direction: 'DOWN' };
    }
    const upTarget = findUpTarget(elevator, carCalls, assigned, refPos, false);
    if (upTarget !== null) {
      return { targetFloor: upTarget, direction: 'UP' };
    }
    const fallbackDown = findDownTarget(elevator, carCalls, assigned, refPos, false);
    if (fallbackDown !== null) {
      return { targetFloor: fallbackDown, direction: 'DOWN' };
    }
    return { targetFloor: null, direction: 'IDLE' };
  }

  // IDLE: pick the nearest pending stop to decide initial direction, then apply LOOK
  // so turnaround hall calls still select the furthest turnaround floor.
  const allStops: number[] = [...carCalls, ...assigned.map((c) => c.floor)];
  let nearest = allStops[0];
  let bestDist = Math.abs(nearest - refPos);
  for (let i = 1; i < allStops.length; i++) {
    const d = Math.abs(allStops[i] - refPos);
    if (d < bestDist) {
      bestDist = d;
      nearest = allStops[i];
    }
  }

  if (Math.abs(nearest - refPos) <= 0.001) {
    const matchCall = assigned.find((c) => c.floor === Math.round(nearest));
    return {
      targetFloor: Math.round(nearest),
      direction: matchCall ? matchCall.direction : 'IDLE',
    };
  }

  if (nearest > refPos) {
    const upTarget = findUpTarget(elevator, carCalls, assigned, refPos, false);
    return { targetFloor: upTarget ?? nearest, direction: 'UP' };
  }
  const downTarget = findDownTarget(elevator, carCalls, assigned, refPos, false);
  return { targetFloor: downTarget ?? nearest, direction: 'DOWN' };
}

function estimateDoorRemainingFloorEquiv(elevator: ElevatorState): number {
  const speed = SIM_CONFIG.MAX_SPEED_FLOORS_PER_SEC;
  if (elevator.phase === 'OPENING') {
    const openRem = (1 - elevator.doorProgress) * SIM_CONFIG.DOOR_OPEN_DURATION;
    return (openRem + SIM_CONFIG.DOOR_DWELL_DURATION + SIM_CONFIG.DOOR_CLOSE_DURATION) * speed;
  }
  if (elevator.phase === 'OPEN') {
    return (Math.max(0, elevator.dwellTimer) + SIM_CONFIG.DOOR_CLOSE_DURATION) * speed;
  }
  if (elevator.phase === 'CLOSING') {
    return elevator.doorProgress * SIM_CONFIG.DOOR_CLOSE_DURATION * speed;
  }
  return 0;
}

/**
 * Estimates the effective cost (in floor-distance equivalents) for an elevator
 * to serve a given hall call. Lower score is better.
 */
export function scoreElevatorForHallCall(
  elevator: ElevatorState,
  call: HallCall,
  hallCalls: Map<string, HallCall>,
): number {
  const assignedOther = getAssignedHallCalls(elevator.id, hallCalls).filter(
    (c) => c.key !== call.key,
  );
  const committedSet = new Set<number>(elevator.carCalls);
  for (const c of assignedOther) {
    committedSet.add(c.floor);
  }
  const committedStops = Array.from(committedSet);
  const committedStopCount = committedStops.length;

  const doorRemaining = estimateDoorRemainingFloorEquiv(elevator);
  const loadPenalty = committedStopCount * 1.2;
  const tieBreaker = elevator.floorsTraveled * 0.001 + elevator.id * 0.0001;

  // Determine effective direction when idle with pending stops just assigned this tick.
  let effectiveDir: Direction = elevator.direction;
  if (effectiveDir === 'IDLE' && committedStopCount > 0) {
    const nearest = committedStops.reduce((best, f) =>
      Math.abs(f - elevator.position) < Math.abs(best - elevator.position) ? f : best,
    );
    if (nearest > elevator.position + 0.01) {
      effectiveDir = 'UP';
    } else if (nearest < elevator.position - 0.01) {
      effectiveDir = 'DOWN';
    }
  }

  // If this car has no other committed stops besides this call (e.g., heading up empty
  // to serve a DOWN turnaround), don't apply the opposite-direction penalty against itself.
  if (committedStopCount === 0 && call.assignedElevatorId === elevator.id) {
    return Math.abs(elevator.position - call.floor) + doorRemaining + tieBreaker;
  }

  // Truly idle elevator with no committed stops.
  if (effectiveDir === 'IDLE' && committedStopCount === 0) {
    return Math.abs(elevator.position - call.floor) + doorRemaining + loadPenalty + tieBreaker;
  }

  // Already stopped at the exact floor with compatible or idle state.
  if (
    elevator.phase !== 'MOVING' &&
    elevator.currentFloor === call.floor &&
    (effectiveDir === 'IDLE' || effectiveDir === call.direction)
  ) {
    return Math.max(0, doorRemaining * 0.35 - 1.0) + tieBreaker;
  }

  // Check if the call is ahead in the elevator's current travel direction and matches direction.
  const isAhead =
    (effectiveDir === 'UP' && call.floor > elevator.position + 0.01) ||
    (effectiveDir === 'DOWN' && call.floor < elevator.position - 0.01);

  if (
    effectiveDir === call.direction &&
    isAhead &&
    canStopBeforeFloor(elevator, call.floor)
  ) {
    let intermediateStops = 0;
    for (const stop of committedStops) {
      if (effectiveDir === 'UP' && stop > elevator.position && stop < call.floor) {
        intermediateStops++;
      } else if (effectiveDir === 'DOWN' && stop < elevator.position && stop > call.floor) {
        intermediateStops++;
      }
    }
    return (
      Math.abs(call.floor - elevator.position) +
      intermediateStops * SIM_CONFIG.STOP_PENALTY_FLOORS +
      doorRemaining -
      0.5 +
      tieBreaker
    );
  }

  // Otherwise the car must complete its current sweep to the farthest stop, then reverse.
  let farStop = elevator.position;
  if (effectiveDir === 'UP') {
    farStop = committedStops.length > 0 ? Math.max(...committedStops, elevator.position) : elevator.position;
  } else if (effectiveDir === 'DOWN') {
    farStop = committedStops.length > 0 ? Math.min(...committedStops, elevator.position) : elevator.position;
  }

  return (
    Math.abs(farStop - elevator.position) +
    Math.abs(farStop - call.floor) +
    committedStopCount * SIM_CONFIG.STOP_PENALTY_FLOORS +
    SIM_CONFIG.OPPOSITE_DIR_PENALTY +
    doorRemaining +
    loadPenalty +
    tieBreaker
  );
}

/**
 * Assigns or hysteretically reassigns active hall calls to the optimal elevator.
 */
export function dispatchHallCalls(
  elevators: ElevatorState[],
  hallCalls: Map<string, HallCall>,
): DispatchDecision[] {
  const decisions: DispatchDecision[] = [];

  for (const call of hallCalls.values()) {
    let bestElevator = elevators[0];
    let bestScore = Infinity;
    let currentScore = Infinity;
    let currentElevator: ElevatorState | null = null;

    for (const elevator of elevators) {
      const score = scoreElevatorForHallCall(elevator, call, hallCalls);
      if (score < bestScore) {
        bestScore = score;
        bestElevator = elevator;
      }
      if (call.assignedElevatorId === elevator.id) {
        currentScore = score;
        currentElevator = elevator;
      }
    }

    if (call.assignedElevatorId === null || currentElevator === null) {
      call.assignedElevatorId = bestElevator.id;
      decisions.push({
        call,
        elevatorId: bestElevator.id,
        score: bestScore,
        reassigned: false,
      });
      continue;
    }

    if (bestElevator.id !== currentElevator.id) {
      const currDist = Math.abs(currentElevator.position - call.floor);
      const isAlmostArriving =
        currDist <= 0.8 &&
        currentElevator.phase === 'MOVING' &&
        ((currentElevator.direction === 'UP' && call.floor >= currentElevator.position) ||
          (currentElevator.direction === 'DOWN' && call.floor <= currentElevator.position));

      if (
        !isAlmostArriving &&
        bestScore + SIM_CONFIG.REASSIGN_HYSTERESIS < currentScore
      ) {
        call.assignedElevatorId = bestElevator.id;
        decisions.push({
          call,
          elevatorId: bestElevator.id,
          score: bestScore,
          reassigned: true,
        });
      }
    }
  }

  return decisions;
}
