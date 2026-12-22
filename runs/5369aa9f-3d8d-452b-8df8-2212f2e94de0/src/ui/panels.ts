/** The car operating panels: what a rider sees and presses inside each car. */
import { arrow, floorName, type Simulation } from "../sim/simulation";
import type { Elevator } from "../sim/elevator";
import { button, carHue, el, setText, toggle } from "./dom";

interface Panel {
  root: HTMLElement;
  floor: HTMLElement;
  arrow: HTMLElement;
  status: HTMLElement;
  load: HTMLElement;
  loadFill: HTMLElement;
  keys: HTMLButtonElement[];
  open: HTMLButtonElement;
  close: HTMLButtonElement;
  service: HTMLInputElement;
}

function describe(car: Elevator): string {
  if (car.door === "opening") return "Doors opening";
  if (car.door === "closing") return "Doors closing";
  if (car.door === "open") return "Doors open";
  if (car.isMoving) return car.velocity > 0 ? "Going up" : "Going down";
  return car.inService ? "Idle" : "Out of service";
}

export class CarPanels {
  private panels: Panel[] = [];

  constructor(
    root: HTMLElement,
    private readonly sim: Simulation,
    onSelectCar: (id: number) => void,
  ) {
    const { floorCount, elevatorCount } = sim.config;
    root.replaceChildren();

    for (let id = 0; id < elevatorCount; id++) {
      const panel = el("article", "panel");
      panel.style.setProperty("--hue", String(carHue(id)));
      panel.addEventListener("pointerdown", () => onSelectCar(id));

      const floor = el("strong", "display-floor");
      const direction = el("span", "display-arrow");
      const status = el("span", "display-status");
      const display = el("div", "display");
      display.append(floor, direction, status);

      const load = el("span", "load-text");
      const loadFill = el("i");
      const loadBar = el("div", "load-bar");
      loadBar.append(loadFill);
      const loadRow = el("div", "load");
      loadRow.append(loadBar, load);

      const pad = el("div", "keypad");
      const keys: HTMLButtonElement[] = [];
      for (let f = 0; f < floorCount; f++) {
        const key = button("key", floorName(f), `Car ${id}: go to floor ${floorName(f)}`, () => sim.pressCar(id, f));
        keys.push(key);
        pad.append(key);
      }

      const open = button("door-key", "◀ ▶", `Car ${id}: open doors`, () => sim.openDoor(id));
      const close = button("door-key", "▶ ◀", `Car ${id}: close doors`, () => sim.closeDoor(id));
      const doors = el("div", "door-keys");
      doors.append(open, close);

      const service = el("input");
      service.type = "checkbox";
      service.addEventListener("change", () => sim.setInService(id, service.checked));
      const serviceLabel = el("label", "service");
      serviceLabel.append(service, "In service");

      const title = el("header");
      title.append(el("h3", "", `Car ${id}`), serviceLabel);
      panel.append(title, display, loadRow, pad, doors);
      root.append(panel);

      this.panels.push({ root: panel, floor, arrow: direction, status, load, loadFill, keys, open, close, service });
    }
  }

  reveal(id: number): void {
    this.panels[id]?.root.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  render(selectedCar: number): void {
    const { capacity } = this.sim.config;
    this.sim.cars.forEach((car, id) => {
      const panel = this.panels[id];
      setText(panel.floor, floorName(car.floor));
      setText(panel.arrow, arrow(car.direction));
      setText(panel.status, describe(car));
      setText(panel.load, `${car.riders.length}/${capacity}`);
      const width = `${(car.riders.length / capacity) * 100}%`;
      if (panel.loadFill.style.width !== width) panel.loadFill.style.width = width;

      panel.keys.forEach((key, floor) => {
        toggle(key, "lit", car.carCalls.has(floor));
        toggle(key, "here", car.floor === floor);
      });
      panel.open.disabled = !car.isStoppedAt(car.floor);
      panel.close.disabled = car.door !== "open";
      if (panel.service.checked !== car.inService) panel.service.checked = car.inService;
      toggle(panel.root, "selected", id === selectedCar);
      toggle(panel.root, "off", !car.inService);
    });
  }
}
