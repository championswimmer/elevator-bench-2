import type { Elevator } from "./Elevator";
import type { Direction, HallCall, StopRequest } from "./types";

export function selectElevator(call: HallCall, elevators: Elevator[]): Elevator | undefined {
  const matching = elevators.filter((car) => {
    if (car.state === "idle" || car.direction !== call.direction) return false;
    const distanceAhead = (call.floor - car.position) * call.direction;

    // A car that has begun a segment cannot stop at the floor it just left.
    return distanceAhead > 0 || (distanceAhead === 0 && (car.ready || car.state === "doors"));
  });
  const candidates = matching.length ? matching : elevators.filter((car) => car.state === "idle");
  return candidates.sort((a, b) =>
    Math.abs(a.position - call.floor) - Math.abs(b.position - call.floor) || a.id - b.id
  )[0];
}

export function directionTo(from: number, to: number): Direction {
  return to > from ? 1 : to < from ? -1 : 0;
}

// LOOK: continue while there are requests ahead, including opposite-direction
// hall calls that need to be picked up at the eventual turnaround.
export function nextDirection(floor: number, direction: Direction, requests: StopRequest[]): Direction {
  if (requests.length === 0) return 0;

  const here = requests.filter((request) => request.floor === floor);
  if (direction === 0) {
    const localHall = here.find((request) => request.direction !== 0);
    if (localHall) return localHall.direction;
    const nearest = requests
      .filter((request) => request.floor !== floor)
      .sort((a, b) => Math.abs(a.floor - floor) - Math.abs(b.floor - floor) ||
        a.requestedAt - b.requestedAt || a.floor - b.floor)[0];
    return nearest ? directionTo(floor, nearest.floor) : 0;
  }

  const ahead = requests.some((request) => (request.floor - floor) * direction > 0);
  const matchingHall = here.some((request) => request.direction === direction);
  const cabinHere = here.some((request) => request.direction === 0);
  const oppositeHall = here.some((request) => request.direction === -direction);

  if (ahead || matchingHall || (cabinHere && !oppositeHall)) return direction;
  return direction === 1 ? -1 : 1;
}

export function servesAt(request: StopRequest, floor: number, direction: Direction): boolean {
  return request.floor === floor && (request.direction === 0 || request.direction === direction);
}

// Project the same routing decisions used when the car actually reaches a floor.
export function orderedStops(car: Elevator, requests: StopRequest[]): number[] {
  let remaining = requests.slice();
  let floor = car.state === "moving" && !car.ready ? car.targetFloor : car.floor;
  let direction = car.direction;
  const stops: number[] = [];

  while (remaining.length > 0) {
    direction = nextDirection(floor, direction, remaining);
    const afterStop = remaining.filter((request) => !servesAt(request, floor, direction));

    if (afterStop.length < remaining.length) {
      stops.push(floor);
      remaining = afterStop;
    } else {
      floor += direction;
    }
  }
  return stops;
}
