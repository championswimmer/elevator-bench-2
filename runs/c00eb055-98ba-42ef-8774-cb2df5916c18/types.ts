export type Dir = -1 | 0 | 1;
export type CarState = 'idle' | 'moving' | 'opening' | 'open' | 'closing';
export type Pattern = 'mixed' | 'upPeak' | 'downPeak' | 'interfloor';

export interface HallCall {
  floor: number;
  dir: 1 | -1;
  /** Simulation time the button was pressed. */
  since: number;
  /** Car id this call is assigned to (null until dispatched). */
  assigned: number | null;
}

export interface Passenger {
  id: number;
  origin: number;
  dest: number;
  dir: 1 | -1;
  spawnedAt: number;
}

/** A floor an elevator has been asked to visit. hdir 0 = car (cabin) button. */
export interface Stop {
  floor: number;
  hdir: Dir;
}
