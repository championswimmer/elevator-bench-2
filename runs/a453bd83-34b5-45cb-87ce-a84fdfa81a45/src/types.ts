export type Direction = "up" | "down";
export type Phase = "idle" | "moving" | "opening" | "dwelling" | "closing";

export interface HallCall {
  id: number;
  floor: number;
  direction: Direction;
  createdAt: number;
  assignedCar: number | null;
}

export interface Elevator {
  id: number;
  position: number;
  target: number | null;
  direction: Direction | null;
  phase: Phase;
  stops: Set<number>;
  destinations: Set<number>;
  hallCalls: Set<number>;
  phaseElapsed: number;
  trips: number;
}

export interface SimulationEvent {
  id: number;
  time: number;
  car: number | null;
  message: string;
}

export interface SimulationSnapshot {
  elevators: Elevator[];
  hallCalls: HallCall[];
  completedTrips: number;
  averageWait: number;
  events: SimulationEvent[];
  elapsed: number;
  paused: boolean;
  speed: number;
}
