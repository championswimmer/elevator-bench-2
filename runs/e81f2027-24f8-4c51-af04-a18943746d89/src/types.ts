export const UP = 1;
export const DOWN = -1;
export type Direction = typeof UP | typeof DOWN;

export type ElevatorState = 'idle' | 'moving' | 'doors';
export type DoorState = 'closed' | 'opening' | 'open' | 'closing';

export interface HallCall {
  readonly floor: number;
  readonly direction: Direction;
  /** Simulation time at which the button was pressed. */
  readonly requestedAt: number;
  /** Elevator the scheduler gave this call to, or null while it is deferred. */
  elevatorId: number | null;
}

/** One entry of an elevator's ordered stop queue. */
export interface PlannedStop {
  floor: number;
  /** Directions of the hall calls that will be picked up at this stop. */
  calls: Direction[];
}

export const opposite = (direction: Direction): Direction => (direction === UP ? DOWN : UP);

export const arrow = (direction: Direction | null): string =>
  direction === null ? '—' : direction === UP ? '▲' : '▼';
