import { Building, hallKey } from "./Building";
import { NUM_ELEVATORS, NUM_FLOORS } from "./constants";
import type { Direction, HallDirection } from "./types";

const arrows: Record<Direction, string> = { "-1": "▼", 0: "—", 1: "▲" };

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K, className = "", content = "",
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content) node.textContent = content;
  return node;
}

function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

function setText(node: HTMLElement, content: string): void {
  if (node.textContent !== content) node.textContent = content;
}

function setPressed(button: HTMLButtonElement, pressed: boolean): void {
  const value = String(pressed);
  if (button.getAttribute("aria-pressed") !== value) button.setAttribute("aria-pressed", value);
}

interface ElevatorDisplay {
  car: HTMLElement;
  carReadout: HTMLElement;
  leftDoor: HTMLElement;
  rightDoor: HTMLElement;
  card: HTMLElement;
  state: HTMLElement;
  floor: HTMLElement;
  direction: HTMLElement;
  doors: HTMLElement;
  queue: HTMLElement;
  buttons: HTMLButtonElement[];
}

export class View {
  private readonly halls = new Map<string, HTMLButtonElement>();
  private readonly displays: ElevatorDisplay[] = [];
  private readonly trips = byId("completed-trips");
  private readonly wait = byId("average-wait");
  private readonly pending = byId("pending-calls");
  private readonly deferred = byId("deferred-calls");
  private readonly clock = byId("simulation-time");

  constructor(
    onHall: (floor: number, direction: HallDirection) => void,
    onDestination: (elevator: number, floor: number) => void,
  ) {
    byId("building-description").textContent = `${NUM_FLOORS} floors · ${NUM_ELEVATORS} elevators`;
    const board = byId("building-board");
    board.style.setProperty("--floor-count", String(NUM_FLOORS));
    board.style.setProperty("--elevator-count", String(NUM_ELEVATORS));
    const heading = byId("board-heading");
    const body = byId("board-body");
    const callHeading = element("div", "landing-heading");
    callHeading.append(element("span", "", "Floor"), element("span", "", "Hall calls"));
    heading.append(callHeading);

    const landings = element("div", "landings");
    for (let floor = NUM_FLOORS - 1; floor >= 0; floor--) {
      const row = element("div", "landing");
      const floorLabel = element("div", "floor-label");
      floorLabel.append(element("strong", "", String(floor)));
      if (floor === 0) floorLabel.append(element("small", "", "G"));
      row.append(floorLabel);

      const calls = element("div", "hall-buttons");
      for (const direction of [1, -1] as const) {
        if ((floor === 0 && direction === -1) ||
            (floor === NUM_FLOORS - 1 && direction === 1)) continue;

        const button = element("button", "hall-button", arrows[direction]);
        button.type = "button";
        button.dataset.floor = String(floor);
        button.dataset.direction = direction === 1 ? "up" : "down";
        button.setAttribute("aria-label", `Call ${direction === 1 ? "up" : "down"} from floor ${floor}`);
        button.title = button.getAttribute("aria-label")!;
        setPressed(button, false);
        button.addEventListener("click", () => onHall(floor, direction));
        this.halls.set(hallKey(floor, direction), button);
        calls.append(button);
      }
      row.append(calls);
      landings.append(row);
    }
    body.append(landings);

    for (let id = 0; id < NUM_ELEVATORS; id++) {
      const shaftHeading = element("div", "shaft-heading");
      shaftHeading.append(element("span", "shaft-id", `E${id}`), element("span", "shaft-name", `Elevator ${id}`));
      heading.append(shaftHeading);

      const shaft = element("div", "shaft");
      shaft.setAttribute("aria-label", `Elevator ${id} shaft`);
      const levels = element("div", "shaft-levels");
      for (let floor = NUM_FLOORS - 1; floor >= 0; floor--) levels.append(element("div", "shaft-level"));
      shaft.append(levels);

      const car = element("div", "car");
      car.dataset.elevator = String(id);
      const carReadout = element("div", "car-readout");
      const carFrame = element("div", "car-frame");
      const cabin = element("div", "car-interior");
      const leftDoor = element("div", "car-door left-door");
      const rightDoor = element("div", "car-door right-door");
      carFrame.append(cabin, leftDoor, rightDoor);
      car.append(carReadout, carFrame);
      shaft.append(car);
      body.append(shaft);

      const card = element("article", "elevator-card");
      card.dataset.elevator = String(id);
      card.setAttribute("aria-label", `Elevator ${id} controls`);
      const cardHeader = element("header", "card-header");
      const cardTitle = element("h3", "", `Elevator ${id}`);
      const state = element("span", "state-badge", "idle");
      cardHeader.append(cardTitle, state);

      const readout = element("div", "cabin-readout");
      const floorBlock = element("div", "readout-floor");
      const floor = element("strong", "current-floor", "0");
      floorBlock.append(element("span", "readout-label", "Current floor"), floor);
      const directionBlock = element("div", "readout-direction");
      const direction = element("strong", "direction-arrow", "—");
      directionBlock.append(element("span", "readout-label", "Direction"), direction);
      const doorBlock = element("div", "readout-doors");
      const doors = element("strong", "door-state", "closed");
      doorBlock.append(element("span", "readout-label", "Doors"), doors);
      readout.append(floorBlock, directionBlock, doorBlock);

      const destinationLabel = element("div", "card-label", "Destination");
      const keypad = element("div", "keypad");
      const buttons: HTMLButtonElement[] = [];
      for (let target = NUM_FLOORS - 1; target >= 0; target--) {
        const button = element("button", "destination-button", String(target));
        button.type = "button";
        button.dataset.floor = String(target);
        button.setAttribute("aria-label", `Elevator ${id}, select floor ${target}`);
        button.title = button.getAttribute("aria-label")!;
        setPressed(button, false);
        button.addEventListener("click", () => onDestination(id, target));
        buttons[target] = button;
        keypad.append(button);
      }

      const queueRow = element("div", "queue-row");
      const queue = element("div", "stop-queue", "No stops");
      queueRow.append(element("span", "card-label", "Pending stops"), queue);
      card.append(cardHeader, readout, destinationLabel, keypad, queueRow);
      byId("elevator-cards").append(card);

      this.displays.push({ car, carReadout, leftDoor, rightDoor, card, state, floor, direction, doors, queue, buttons });
    }
  }

  render(building: Building): void {
    for (const [key, button] of this.halls) {
      const call = building.hallCalls.get(key);
      setPressed(button, Boolean(call));
      button.dataset.assignment = call
        ? call.assignedTo === null ? "Waiting for assignment" : `Assigned to elevator ${call.assignedTo}`
        : "";
      button.title = [button.getAttribute("aria-label"), button.dataset.assignment].filter(Boolean).join(" · ");
    }

    for (const car of building.elevators) {
      const display = this.displays[car.id];
      display.car.style.setProperty("--position", String(car.position));
      display.car.dataset.door = car.doorState;
      display.car.dataset.state = car.state;
      display.leftDoor.style.transform = `translateX(${-car.doorOpenness * 100}%)`;
      display.rightDoor.style.transform = `translateX(${car.doorOpenness * 100}%)`;
      setText(display.carReadout, `${arrows[car.direction]}  ${car.floor}`);

      display.card.dataset.state = car.state;
      setText(display.state, car.state);
      setText(display.floor, String(car.floor));
      setText(display.direction, arrows[car.direction]);
      setText(display.doors, car.doorState);
      display.doors.dataset.door = car.doorState;

      for (let floor = 0; floor < NUM_FLOORS; floor++) {
        setPressed(display.buttons[floor], car.destinations.has(floor));
      }

      const stops = building.stopsFor(car);
      const queueKey = stops.join(",");
      if (display.queue.dataset.stops !== queueKey) {
        display.queue.dataset.stops = queueKey;
        display.queue.replaceChildren();
        if (stops.length) {
          stops.forEach((floor, index) => {
            if (index) display.queue.append(element("span", "queue-arrow", "›"));
            display.queue.append(element("span", "stop-chip", String(floor)));
          });
        } else {
          display.queue.append(element("span", "empty-queue", "No stops"));
        }
      }
    }

    setText(this.trips, String(building.completedTrips));
    setText(this.wait, building.averageWaitSeconds.toFixed(1));
    setText(this.pending, String(building.hallCalls.size));
    setText(this.deferred, String(building.deferredCalls));
    const seconds = Math.floor(building.elapsedMs / 1000);
    setText(this.clock, `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`);
  }
}
