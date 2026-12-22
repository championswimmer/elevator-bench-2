export const FLOOR_COUNT = 10;
export const ELEVATOR_COUNT = 4;

export interface SimConfig {
  floorCount: number;
  elevatorCount: number;
  capacity: number;
  doorTime: number;
  dwellTime: number;
}

export const DEFAULT_CONFIG: SimConfig = {
  floorCount: FLOOR_COUNT,
  elevatorCount: ELEVATOR_COUNT,
  capacity: 10,
  doorTime: 0.95,
  dwellTime: 2.2,
};

export function resolveConfig(): SimConfig {
  const cfg = { ...DEFAULT_CONFIG };
  if (typeof window !== 'undefined') {
    const params = new URLSearchParams(window.location.search);
    const floors = Number(params.get('floors'));
    const cars = Number(params.get('cars'));
    if (Number.isInteger(floors) && floors >= 2 && floors <= 30) cfg.floorCount = floors;
    if (Number.isInteger(cars) && cars >= 1 && cars <= 12) cfg.elevatorCount = cars;
  }
  return cfg;
}

export const CAR_COLORS = [
  '#38bdf8',
  '#fbbf24',
  '#34d399',
  '#c084fc',
  '#fb7185',
  '#f97316',
  '#2dd4bf',
  '#a3e635',
  '#818cf8',
  '#f472b6',
  '#22d3ee',
  '#eab308',
];

export function carColor(id: number): string {
  return CAR_COLORS[id % CAR_COLORS.length];
}

export const FLOOR_NAMES: Record<number, string> = {
  0: 'Lobby',
};
