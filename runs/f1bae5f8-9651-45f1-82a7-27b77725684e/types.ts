import type { SpeedMultiplier } from './constants.ts';

export type HallDirection = 'up' | 'down';
export type Direction = HallDirection | 'idle';
export type ElevatorState = 'idle' | 'moving' | 'doors';
export type DoorState = 'closed' | 'opening' | 'open' | 'closing';

export interface SimulationConfig {
  numFloors: number;
  numElevators: number;
  floorTravelTimeMs: number;
  doorOpenTimeMs: number;
  doorDwellTimeMs: number;
  doorCloseTimeMs: number;
}

export interface HallCall {
  floor: number;
  direction: HallDirection;
  requestedAtMs: number;
  assignedElevatorId: number | null;
}

export interface CabinRequest {
  floor: number;
  requestedAtMs: number;
}

export interface ServicedRequestEvent {
  elevatorId: number;
  floor: number;
  requestedAtMs: number;
  arrivedAtMs: number;
  kind: 'hall' | 'cabin';
  hallDirection?: HallDirection;
}

export interface FloorSnapshot {
  floor: number;
  hasUpButton: boolean;
  hasDownButton: boolean;
  upActive: boolean;
  downActive: boolean;
}

export interface ElevatorSnapshot {
  id: number;
  state: ElevatorState;
  direction: Direction;
  doorState: DoorState;
  doorProgress: number; // 0 = closed, 1 = fully open
  position: number; // continuous floor coordinate [0, numFloors - 1]
  currentFloor: number; // integer floor [0, numFloors - 1]
  cabinDestinations: number[]; // active interior cabin button floors
  pendingStops: number[]; // ordered LOOK visit queue
}

export interface SimulationMetrics {
  completedTrips: number;
  totalWaitTimeMs: number;
  averageWaitTimeSec: number;
  simTimeMs: number;
  pendingHallCallCount: number;
}

export interface BuildingSnapshot {
  config: SimulationConfig;
  paused: boolean;
  speed: SpeedMultiplier;
  floors: FloorSnapshot[];
  elevators: ElevatorSnapshot[];
  metrics: SimulationMetrics;
}
