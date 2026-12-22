export type CallDirection = 'UP' | 'DOWN';
export type Direction = CallDirection | 'IDLE';
export type DoorState = 'CLOSED' | 'OPENING' | 'OPEN' | 'CLOSING';

export interface HallCall {
  key: string; // `${floor}:${direction}`
  floor: number;
  direction: CallDirection;
  createdAt: number; // simulation time in seconds
  assignedElevatorId: number | null;
}

export interface ElevatorState {
  id: number;
  /** Continuous floor position in [0, FLOOR_COUNT - 1] */
  currentFloor: number;
  /** Signed velocity in floors/sec (+UP, -DOWN) */
  velocity: number;
  /** Current intended next stop, or null if idle */
  targetFloor: number | null;
  /** Logical travel direction */
  direction: Direction;
  /** Current door phase */
  doorState: DoorState;
  /** 0 = fully closed, 1 = fully open */
  doorProgress: number;
  /** Seconds remaining in OPEN dwell phase */
  dwellRemaining: number;
  /** Floor numbers pressed inside this elevator car */
  carRequests: Set<number>;
  /** Hall call keys (`floor:direction`) assigned to this elevator */
  assignedHallCalls: Set<string>;
  /** Telemetry counters */
  tripsCompleted: number;
  floorsTraveled: number;
  /** Visual arrival chime countdown in seconds */
  arrivalFlashTimer: number;
}

export type EventLogType = 'call' | 'dispatch' | 'arrival' | 'cabin' | 'system';

export interface EventLogEntry {
  id: number;
  simTime: number;
  type: EventLogType;
  message: string;
}

export interface SimulationMetrics {
  simTime: number;
  tripsCompleted: number;
  activeHallCalls: number;
  activeCarRequests: number;
  avgWaitTime: number;
  maxWaitTime: number;
  servedHallCalls: number;
  totalFloorsTraveled: number;
}
