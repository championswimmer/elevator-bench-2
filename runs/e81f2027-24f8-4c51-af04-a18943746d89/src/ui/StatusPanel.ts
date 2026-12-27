import type { Building } from '../Building';
import type { Elevator } from '../Elevator';
import { arrow } from '../types';
import { byId, el, setText } from './dom';

const COLUMNS: Array<(elevator: Elevator) => string> = [
  (e) => e.state,
  (e) => String(e.floor),
  (e) => arrow(e.direction),
  (e) => e.door,
  (e) => e.plannedStops().map((stop) => stop.floor + stop.calls.map(arrow).join('')).join(', ') || 'None',
];

/** Telemetry table and aggregate metrics. */
export class StatusPanel {
  private readonly completed = byId('completed');
  private readonly averageWait = byId('average-wait');
  private readonly deferred = byId('deferred');
  private readonly rows: HTMLElement[][];

  constructor(private readonly building: Building) {
    const body = byId('status-rows');
    this.rows = building.elevators.map((elevator) => {
      const name = el('th', '', String(elevator.id));
      name.scope = 'row';
      const cells = COLUMNS.map(() => el('td'));
      body.append(el('tr', '', name, ...cells));
      return cells;
    });
  }

  render(): void {
    const { elevators, metrics, scheduler } = this.building;
    elevators.forEach((elevator, i) => {
      COLUMNS.forEach((format, column) => {
        const cell = this.rows[i]?.[column];
        if (cell) setText(cell, format(elevator));
      });
    });
    setText(this.completed, String(metrics.completedTrips));
    setText(this.averageWait, `${metrics.averageWaitSeconds.toFixed(1)} s`);
    setText(this.deferred, scheduler.deferredCalls.map((c) => c.floor + arrow(c.direction)).join(', ') || 'None');
  }
}
