export type Direction = 'UP' | 'DOWN' | 'IDLE';

export type CallDirection = 'UP' | 'DOWN';

export type ElevatorPhase = 'IDLE' | 'MOVING' | 'OPENING' | 'OPEN' | 'CLOSING';

export type TrafficMode = 'OFF' | 'LIGHT' | 'RUSH';

export interface HallCall {
  key: string;
  floor: number;
  direction: CallDirection;
  createdAt: number;
  assignedElevatorId: number | null;
}

export interface VirtualPassenger {
  id: number;
  originFloor: number;
  destinationFloor: number;
  direction: CallDirection;
  spawnedAt: number;
  boardedElevatorId: number | null;
}

export interface ElevatorState {
  id: number;
  position: number;
  velocity: number;
  currentFloor: number;
  phase: ElevatorPhase;
  direction: Direction;
  doorProgress: number;
  dwellTimer: number;
  carCalls: Set<number>;
  targetFloor: number | null;
  tripsCompleted: number;
  floorsTraveled: number;
  lastArrivalSimTime: number;
  arrivalDirection: Direction;
}

export type DispatchEventType =
  | 'HALL'
  | 'CAR'
  | 'DISPATCH'
  | 'ARRIVE'
  | 'DOOR'
  | 'SYSTEM';

export interface DispatchEvent {
  id: number;
  simTime: number;
  type: DispatchEventType;
  message: string;
  elevatorId?: number;
  floor?: number;
}

export interface TelemetrySnapshot {
  simTime: number;
  tripsCompleted: number;
  activeHallCalls: number;
  activeCarCalls: number;
  avgWaitTime: number;
  maxWaitTime: number;
  totalFloorsTraveled: number;
  servedHallCalls: number;
}
