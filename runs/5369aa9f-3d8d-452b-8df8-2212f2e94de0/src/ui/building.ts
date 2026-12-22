/** The cutaway view: landings with call buttons and queues, plus the shafts. */
import { arrow, floorName, type Simulation } from "../sim/simulation";
import type { Direction } from "../sim/types";
import { button, carHue, el, setData, setText, toggle } from "./dom";

const VISIBLE_QUEUE = 6;
const VISIBLE_RIDERS = 8;

interface Landing {
  floor: number;
  up: HTMLButtonElement | null;
  down: HTMLButtonElement | null;
  queue: HTMLElement;
}

interface Shaft {
  head: HTMLElement;
  headFloor: HTMLElement;
  headArrow: HTMLElement;
  slot: HTMLElement;
  car: HTMLElement;
  riders: HTMLElement;
  doorLeft: HTMLElement;
  doorRight: HTMLElement;
  markers: HTMLElement[];
  riderKey: string;
}

export class BuildingView {
  private landings: Landing[] = [];
  private shafts: Shaft[] = [];
  private queueKeys: string[] = [];

  constructor(
    root: HTMLElement,
    private readonly sim: Simulation,
    onSelectCar: (id: number) => void,
  ) {
    const { floorCount, elevatorCount } = sim.config;
    root.style.setProperty("--floors", String(floorCount));
    root.style.setProperty("--cars", String(elevatorCount));

    const header = el("div", "tower-row tower-head");
    // The floor-number column needs no heading.
    header.append(el("div"), el("div", "head-label", "Call"), el("div", "head-label", "Waiting"));
    const heads = el("div", "shaft-row");

    const body = el("div", "tower-row tower-body");
    const numbers = el("div", "column");
    const calls = el("div", "column");
    const queues = el("div", "column");
    const shaftRow = el("div", "shaft-row");

    // Top floor first, matching how a building is drawn.
    for (let floor = floorCount - 1; floor >= 0; floor--) {
      const name = floorName(floor);
      const call = (direction: Direction, exists: boolean) => {
        if (!exists) return null;
        const word = direction === 1 ? "up" : "down";
        return button(`hall-button ${word}`, arrow(direction), `Call ${word} from floor ${name}`, () =>
          sim.pressHall(floor, direction),
        );
      };
      const up = call(1, floor < floorCount - 1);
      const down = call(-1, floor > 0);
      const buttons = el("div", "cell hall-buttons");
      buttons.append(up ?? el("span", "hall-spacer"), down ?? el("span", "hall-spacer"));
      const queue = el("div", "cell queue");

      numbers.append(el("div", "cell floor-number", name));
      calls.append(buttons);
      queues.append(queue);
      this.landings[floor] = { floor, up, down, queue };
    }

    for (let id = 0; id < elevatorCount; id++) {
      const head = button("shaft-head", "", `Show controls for car ${id}`, () => onSelectCar(id));
      head.style.setProperty("--hue", String(carHue(id)));
      const headFloor = el("strong", "head-floor");
      const headArrow = el("span", "head-arrow");
      const readout = el("span", "head-readout");
      readout.append(headArrow, headFloor);
      head.append(el("span", "head-name", `Car ${id}`), readout);
      heads.append(head);

      const shaft = el("div", "shaft");
      shaft.style.setProperty("--hue", String(carHue(id)));
      const markers: HTMLElement[] = [];
      for (let floor = 0; floor < floorCount; floor++) {
        const marker = el("i", "marker");
        marker.style.setProperty("--level", String(floor));
        markers.push(marker);
        shaft.append(marker);
      }

      const slot = el("div", "car-slot");
      const car = el("div", "car");
      const riders = el("div", "riders");
      const doorLeft = el("div", "door left");
      const doorRight = el("div", "door right");
      car.append(riders, doorLeft, doorRight);
      car.addEventListener("click", () => onSelectCar(id));
      slot.append(car);
      shaft.append(slot);
      shaftRow.append(shaft);

      this.shafts.push({ head, headFloor, headArrow, slot, car, riders, doorLeft, doorRight, markers, riderKey: "" });
    }

    header.append(heads);
    body.append(numbers, calls, queues, shaftRow);
    root.replaceChildren(header, body);
  }

  /** Forget cached markup after the simulation is reset. */
  invalidate(): void {
    this.queueKeys = [];
    for (const shaft of this.shafts) shaft.riderKey = "";
  }

  render(selectedCar: number): void {
    const { sim } = this;

    for (const { floor, up, down, queue } of this.landings) {
      for (const [node, direction] of [[up, 1], [down, -1]] as const) {
        if (!node) continue;
        const call = sim.hallCalls.get(`${floor}:${direction}`);
        const assigned = call && call.carId !== null ? call.carId : null;
        toggle(node, "lit", call !== undefined);
        setData(node, "car", assigned === null ? "" : String(assigned));
        const hue = assigned === null ? "" : String(carHue(assigned));
        if (node.style.getPropertyValue("--hue") !== hue) node.style.setProperty("--hue", hue);
      }
      this.renderQueue(floor, queue);
    }

    sim.cars.forEach((car, id) => {
      const shaft = this.shafts[id];
      // The slot is one floor tall, so a percentage shift maps straight to floors.
      shaft.slot.style.transform = `translate3d(0, ${-car.position * 100}%, 0)`;
      const shift = car.doorOpenness * 92;
      shaft.doorLeft.style.transform = `translateX(${-shift}%)`;
      shaft.doorRight.style.transform = `translateX(${shift}%)`;

      setText(shaft.headFloor, floorName(car.floor));
      setText(shaft.headArrow, arrow(car.direction));
      toggle(shaft.head, "selected", id === selectedCar);
      toggle(shaft.head, "off", !car.inService);
      toggle(shaft.car, "off", !car.inService);
      toggle(shaft.car, "selected", id === selectedCar);
      toggle(shaft.car, "open", car.door !== "closed");

      const riderKey = car.riders.map((p) => p.destination).join(",");
      if (riderKey !== shaft.riderKey) {
        shaft.riderKey = riderKey;
        shaft.riders.replaceChildren(...car.riders.slice(0, VISIBLE_RIDERS).map(() => el("i", "rider")));
      }

      const stops = sim.stopsFor(car);
      shaft.markers.forEach((marker, floor) => {
        toggle(marker, "car-call", stops.car.has(floor));
        toggle(marker, "hall-call", stops.up.has(floor) || stops.down.has(floor));
      });
    });
  }

  private renderQueue(floor: number, node: HTMLElement): void {
    const waiting = this.sim.waiting[floor];
    const key = waiting.map((p) => p.destination).join(",");
    if (key === this.queueKeys[floor]) return;
    this.queueKeys[floor] = key;

    const people = waiting.slice(0, VISIBLE_QUEUE).map((p) => {
      const person = el("span", `person ${p.destination > floor ? "up" : "down"}`, floorName(p.destination));
      person.title = `Going to floor ${floorName(p.destination)}`;
      return person;
    });
    if (waiting.length > VISIBLE_QUEUE) people.push(el("span", "overflow", `+${waiting.length - VISIBLE_QUEUE}`));
    node.replaceChildren(...people);
  }
}
