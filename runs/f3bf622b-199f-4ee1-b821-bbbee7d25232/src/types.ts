export type CarState = 'IDLE' | 'MOVING' | 'OPENING' | 'DWELLING' | 'CLOSING';
export type Direction = -1 | 0 | 1;

export interface Passenger {
  id: number;
  from: number;
  dest: number;
  dir: 1 | -1;
  createdAt: number;
  boardTime: number;
}

export interface HallCall {
  floor: number;
  dir: 1 | -1;
  passengers: Passenger[];
  createdAt: number;
  assignedCar: number | null;
}

export interface Elevator {
  id: number;
  position: number;
  state: CarState;
  direction: Direction;
  sweepDir: Direction;
  stateTimer: number;
  dwellDuration: number;
  doorOpen: number;
  segStart: number;
  segTarget: number;
  segElapsed: number;
  segDuration: number;
  carCalls: Set<number>;
  passengers: Passenger[];
  tripsServed: number;
  distance: number;
}

export type EventKind = 'call' | 'assign' | 'arrive' | 'service' | 'system' | 'door';

export interface SimEvent {
  id: number;
  time: number;
  kind: EventKind;
  message: string;
  carId?: number;
}

export interface Metrics {
  ridesCompleted: number;
  totalWaitTime: number;
  waitSamples: number;
  totalRideTime: number;
  rideSamples: number;
  totalDistance: number;
}

export type TrafficRate = 'calm' | 'normal' | 'rush';
export type ScenarioName = 'morning' | 'evening' | 'lunch' | 'burst';
