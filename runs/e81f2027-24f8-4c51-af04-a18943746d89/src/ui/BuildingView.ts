import type { Building } from '../Building';
import { DOWN, UP, arrow, type Direction } from '../types';
import { button, byId, el, setAttr, setText, setVar } from './dom';

interface CallButton {
  floor: number;
  direction: Direction;
  element: HTMLButtonElement;
}

interface Shaft {
  indicator: HTMLElement;
  car: HTMLElement;
}

/** The building in section: landings with call buttons, and a shaft per elevator. */
export class BuildingView {
  private readonly callButtons: CallButton[] = [];
  private readonly shafts: Shaft[];

  constructor(private readonly building: Building) {
    const root = byId('building');
    setVar(root, '--floors', String(building.floors.length));
    setVar(root, '--elevators', String(building.elevators.length));

    const landings = el('div', 'landings');
    for (const floor of [...building.floors].reverse()) {
      const calls = el('div', 'calls');
      for (const direction of [UP, DOWN] as const) {
        if (!floor.hasButton(direction)) continue;
        const element = button(
          `call ${direction === UP ? 'call-up' : 'call-down'}`,
          arrow(direction),
          `Call elevator going ${direction === UP ? 'up' : 'down'} from floor ${floor.number}`,
          () => building.pressHallButton(floor.number, direction),
        );
        calls.append(element);
        this.callButtons.push({ floor: floor.number, direction, element });
      }
      landings.append(el('div', 'landing', el('span', 'floor-number', String(floor.number)), calls));
    }
    root.append(el('div', 'shaft-head landings-head', 'Floor'), landings);

    this.shafts = building.elevators.map((elevator, index) => {
      const indicator = el('span', 'indicator');
      const head = el('div', 'shaft-head', el('span', 'shaft-name', `E${elevator.id}`), indicator);
      const car = el('div', 'car', el('div', 'door door-left'), el('div', 'door door-right'));
      const shaft = el('div', 'shaft', car);
      head.style.gridColumn = shaft.style.gridColumn = String(index + 2);
      root.append(head, shaft);
      return { indicator, car };
    });
  }

  render(): void {
    for (const { floor, direction, element } of this.callButtons) {
      setAttr(element, 'aria-pressed', String(this.building.hasHallCall(floor, direction)));
    }
    this.building.elevators.forEach((elevator, i) => {
      const shaft = this.shafts[i];
      if (!shaft) return;
      setText(shaft.indicator, `${elevator.floor} ${arrow(elevator.direction)}`);
      setVar(shaft.car, '--position', elevator.position.toFixed(4));
      setVar(shaft.car, '--openness', elevator.doorOpenness.toFixed(4));
    });
  }
}
