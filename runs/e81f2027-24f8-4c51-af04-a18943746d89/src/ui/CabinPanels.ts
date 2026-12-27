import type { Building } from '../Building';
import { arrow } from '../types';
import { button, byId, el, setAttr, setText } from './dom';

interface Cabin {
  indicator: HTMLElement;
  doors: HTMLElement;
  buttons: HTMLButtonElement[];
}

/** The car operating panel of each elevator: its display and destination buttons. */
export class CabinPanels {
  private readonly cabins: Cabin[];

  constructor(private readonly building: Building) {
    const root = byId('cabins');
    this.cabins = building.elevators.map((elevator) => {
      const indicator = el('span', 'indicator');
      const doors = el('span', 'cabin-doors');
      const buttons = building.floors.map((floor) =>
        button('destination', String(floor.number), `Elevator ${elevator.id}: go to floor ${floor.number}`, () =>
          building.pressCabinButton(elevator.id, floor.number),
        ),
      );
      const panel = el(
        'div',
        'cabin',
        el('div', 'cabin-head', el('h3', '', `Elevator ${elevator.id}`), doors, indicator),
        el('div', 'keypad', ...buttons),
      );
      panel.setAttribute('role', 'group');
      panel.setAttribute('aria-label', `Elevator ${elevator.id} cabin`);
      root.append(panel);
      return { indicator, doors, buttons };
    });
  }

  render(): void {
    this.building.elevators.forEach((elevator, i) => {
      const cabin = this.cabins[i];
      if (!cabin) return;
      setText(cabin.indicator, `${elevator.floor} ${arrow(elevator.direction)}`);
      setText(cabin.doors, `Doors ${elevator.door}`);
      cabin.buttons.forEach((element, floor) => {
        setAttr(element, 'aria-pressed', String(elevator.hasDestination(floor)));
      });
    });
  }
}
