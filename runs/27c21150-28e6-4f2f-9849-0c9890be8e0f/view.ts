import { CAR_CAPACITY, CAR_COLORS, ELEVATOR_COUNT, FLOOR_COUNT } from "./config";
import { Diagram } from "./diagram";
import type { Dir } from "./route";
import type { Car, Passenger, Simulation } from "./simulation";

const ARROW = '<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M7 2 13 11H1z"/></svg>';
const ARROW_DOWN = '<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M7 12 1 3h12z"/></svg>';
const COATS = ["#33414d", "#4b3a4f", "#2f4a47", "#5a4636", "#3b4470"];
const WALK_SPEED = 260;

interface HallButton { el: HTMLButtonElement; floor: number; dir: Dir }
interface PersonView { el: HTMLElement; x: number; inside: boolean }
interface PanelView {
  root: HTMLElement;
  screen: HTMLElement;
  floor: HTMLElement;
  status: HTMLElement;
  keys: HTMLButtonElement[];
}

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", html = ""): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (html) el.innerHTML = html;
  return el;
}

function button(className: string, label: string, html: string, onClick: () => void): HTMLButtonElement {
  const el = make("button", className, html);
  el.type = "button";
  if (label) el.setAttribute("aria-label", label);
  el.addEventListener("click", onClick);
  return el;
}

function setText(el: HTMLElement, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

const mean = (list: number[]) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);
const seconds = (value: number | null) => (value === null ? "–" : `${value.toFixed(1)} s`);

export class View {
  private diagram: Diagram;
  private hallButtons: HallButton[] = [];
  private overflow: HTMLElement[] = [];
  private bodies: HTMLElement[] = [];
  private doors: HTMLElement[] = [];
  private marks: HTMLElement[][] = [];
  private panels: PanelView[] = [];
  private people = new Map<number, PersonView>();
  private metrics = new Map<string, HTMLElement>();
  private rowHeight = 0;
  private lobbyLeft = 0;
  private lobbyWidth = 0;
  private shaftLeft = 0;
  private shaftWidth = 0;

  constructor(
    private sim: Simulation,
    private building: HTMLElement,
    private panelRoot: HTMLElement,
    private metricRoot: HTMLElement,
  ) {
    document.documentElement.style.setProperty("--floors", String(FLOOR_COUNT));
    document.documentElement.style.setProperty("--cars", String(ELEVATOR_COUNT));
    this.diagram = new Diagram(sim);
    this.buildFloors();
    this.buildShafts();
    building.append(this.diagram.root);
    this.buildPanels();
    for (const name of ["Delivered", "Waiting now", "Average wait", "Average ride", "Call response"]) {
      const value = make("dd");
      const group = make("div");
      const term = make("dt");
      term.textContent = name;
      group.append(term, value);
      this.metricRoot.append(group);
      this.metrics.set(name, value);
    }
    new ResizeObserver(() => this.measure()).observe(building);
    this.measure();
  }

  // ---- Construction ----------------------------------------------------------

  private buildFloors(): void {
    for (let floor = FLOOR_COUNT - 1; floor >= 0; floor--) {
      const row = make("div", "floor");
      const label = make("div", "floor-label");
      label.textContent = String(floor);
      const hall = make("div", "hall");
      for (const dir of [1, -1] as const) {
        const name = dir > 0 ? "up" : "down";
        const el = button("", `Call elevator going ${name} from floor ${floor}`, dir > 0 ? ARROW : ARROW_DOWN,
          () => this.sim.pressHall(floor, dir));
        if (floor + dir < 0 || floor + dir >= FLOOR_COUNT) el.classList.add("blank");
        else this.hallButtons.push({ el, floor, dir });
        hall.append(el);
      }
      const lobby = button("lobby", `Add a passenger on floor ${floor}`, "<span>+ passenger</span>",
        () => this.sim.addPassenger(floor));
      const more = make("span", "more");
      lobby.append(more);
      this.overflow[floor] = more;
      row.append(label, hall, lobby, make("div"), make("div", "exit"));
      this.building.append(row);
    }
  }

  private buildShafts(): void {
    const back = make("div", "shafts back");
    const front = make("div", "shafts front");
    for (const car of this.sim.cars) {
      const color = CAR_COLORS[car.id % CAR_COLORS.length]!;
      const shaft = make("div", "shaft");
      shaft.style.setProperty("--car", color);
      this.marks.push(Array.from({ length: FLOOR_COUNT }, (_, floor) => {
        const mark = make("div", "stop-mark");
        mark.style.bottom = `${((floor + 0.5) / FLOOR_COUNT) * 100}%`;
        shaft.append(mark);
        return mark;
      }));
      const body = make("div", "car car-body");
      shaft.append(body);
      const cover = make("div", "shaft");
      cover.style.setProperty("--car", color);
      const doors = make("div", "car car-doors", `<i></i><i></i><span class="car-no">${car.id}</span>`);
      cover.append(doors);
      back.append(shaft);
      front.append(cover);
      this.bodies.push(body);
      this.doors.push(doors);
    }
    this.building.append(back, front);
  }

  private buildPanels(): void {
    for (const { id } of this.sim.cars) {
      const root = make("article", "panel");
      root.style.setProperty("--car", CAR_COLORS[id % CAR_COLORS.length]!);
      const head = make("div", "panel-head");
      const screen = make("div", "screen", ARROW);
      const floor = make("span");
      screen.append(floor);
      const info = make("div", "", `<h2>Car ${id}</h2>`);
      const status = make("p");
      info.append(status);
      const doorButtons = make("div", "door-buttons");
      doorButtons.append(
        button("", `Open doors of car ${id}`, "Open", () => this.sim.openDoors(this.sim.cars[id]!)),
        button("", `Close doors of car ${id}`, "Close", () => this.sim.closeDoors(this.sim.cars[id]!)),
      );
      head.append(screen, info, doorButtons);
      const grid = make("div", "keys");
      const keys = Array.from({ length: FLOOR_COUNT }, (_, f) =>
        button("", `Send car ${id} to floor ${f}`, String(f), () => this.sim.pressCar(this.sim.cars[id]!, f)));
      grid.append(...keys);
      root.append(head, grid);
      this.panelRoot.append(root);
      this.panels.push({ root, screen, floor, status, keys });
    }
  }

  private measure(): void {
    const box = this.building.getBoundingClientRect();
    const lobby = this.building.querySelector(".lobby")!.getBoundingClientRect();
    const shaft = this.building.querySelector(".shaft")!.getBoundingClientRect();
    this.rowHeight = this.building.querySelector(".floor")!.getBoundingClientRect().height;
    this.lobbyLeft = lobby.left - box.left;
    this.lobbyWidth = lobby.width;
    this.shaftLeft = shaft.left - box.left;
    this.shaftWidth = shaft.width;
    this.diagram.resize();
  }

  // ---- Per-frame rendering ---------------------------------------------------

  /** `dt` is simulated time since the last frame, so walking pauses and speeds up too. */
  render(dt: number): void {
    for (const { el, floor, dir } of this.hallButtons) {
      const call = this.sim.hallCalls.get(`${floor}:${dir}`);
      el.classList.toggle("lit", !!call);
      el.setAttribute("aria-pressed", String(!!call));
      if (call) el.style.setProperty("--car", CAR_COLORS[call.car % CAR_COLORS.length]!);
    }
    this.sim.cars.forEach((car, i) => this.renderCar(car, i));
    this.renderPeople(dt);
    this.renderMetrics();
    this.diagram.draw();
  }

  private renderCar(car: Car, i: number): void {
    const shift = `translateY(${-car.pos * this.rowHeight}px)`;
    this.bodies[i]!.style.transform = shift;
    const doors = this.doors[i]!;
    doors.style.transform = shift;
    const eased = car.door * car.door * (3 - 2 * car.door);
    const leaf = `scaleX(${1 - eased * 0.9})`;
    (doors.children[0] as HTMLElement).style.transform = leaf;
    (doors.children[1] as HTMLElement).style.transform = leaf;

    const calls = this.sim.callsFor(car);
    const here = this.sim.floorOf(car);
    const panel = this.panels[i]!;
    for (let f = 0; f < FLOOR_COUNT; f++) {
      const inside = car.carCalls.has(f);
      const mark = this.marks[i]![f]!;
      mark.classList.toggle("car-call", inside);
      mark.classList.toggle("hall-call", !inside && (calls.up.has(f) || calls.down.has(f)));
      const key = panel.keys[f]!;
      key.classList.toggle("lit", inside);
      key.classList.toggle("here", f === here);
      key.setAttribute("aria-pressed", String(inside));
    }
    panel.screen.classList.toggle("up", car.dir > 0);
    panel.screen.classList.toggle("down", car.dir < 0);
    setText(panel.floor, String(here));
    setText(panel.status, `${this.describe(car)}\n${car.riders.length}/${CAR_CAPACITY} aboard`);
  }

  private describe(car: Car): string {
    if (car.phase === "moving") return car.parking ? "Parking" : `To floor ${car.target}`;
    return { idle: "Idle", opening: "Opening", open: "Doors open", closing: "Closing" }[car.phase];
  }

  private renderPeople(dt: number): void {
    const queues = new Map<number, number>();
    const seen = new Set<number>();
    const slots = Math.max(1, Math.floor((this.lobbyWidth - 8) / 16));
    for (const p of this.sim.passengers) {
      seen.add(p.id);
      let x: number;
      let height = p.from;
      let lift = 1;
      let hidden = false;
      if (p.state === "waiting") {
        const place = queues.get(p.from) ?? 0;
        queues.set(p.from, place + 1);
        x = this.lobbyLeft + this.lobbyWidth - 12 - Math.min(place, slots - 1) * 16;
        hidden = place >= slots;
      } else if (p.state === "riding") {
        const car = this.sim.cars[p.car]!;
        const slot = car.riders.indexOf(p);
        const perRow = CAR_CAPACITY / 2;
        const spacing = (this.shaftWidth - 28) / Math.max(1, perRow - 1);
        x = this.shaftLeft + (p.car + 0.5) * this.shaftWidth + ((slot % perRow) - (perRow - 1) / 2) * spacing;
        height = car.pos;
        lift = slot >= perRow ? 7 : 4;
      } else {
        x = this.shaftLeft + ELEVATOR_COUNT * this.shaftWidth + 24;
        height = p.to;
      }

      const view = this.people.get(p.id) ?? this.addPerson(p);
      const distance = x - view.x;
      const stride = WALK_SPEED * dt;
      view.x = Math.abs(distance) <= stride ? x : view.x + Math.sign(distance) * stride;
      if (p.state === "riding" && Math.abs(x - view.x) < 3) view.inside = true;
      if (p.state === "leaving") {
        view.inside = false;
        hidden = view.x === x;
      }
      view.el.classList.toggle("inside", view.inside);
      view.el.classList.toggle("gone", hidden);
      view.el.style.transform = `translate(${view.x}px, ${-height * this.rowHeight - lift}px)`;
    }
    for (const [id, view] of this.people) {
      if (seen.has(id)) continue;
      view.el.remove();
      this.people.delete(id);
    }
    this.overflow.forEach((el, floor) => {
      const extra = (queues.get(floor) ?? 0) - slots;
      setText(el, extra > 0 ? `+${extra}` : "");
    });
  }

  private addPerson(p: Passenger): PersonView {
    const el = make("div", "person", `<b>${p.to}</b>`);
    el.style.setProperty("--coat", COATS[p.id % COATS.length]!);
    this.building.append(el);
    const view: PersonView = { el, x: this.lobbyLeft + 8, inside: false };
    this.people.set(p.id, view);
    return view;
  }

  private renderMetrics(): void {
    const { sim } = this;
    const waiting = sim.passengers.filter((p) => p.state === "waiting").length;
    const values: Record<string, string> = {
      "Delivered": String(sim.delivered),
      "Waiting now": String(waiting),
      "Average wait": seconds(mean(sim.waits)),
      "Average ride": seconds(mean(sim.rides)),
      "Call response": seconds(mean(sim.responses)),
    };
    for (const [name, el] of this.metrics) setText(el, values[name]!);
  }
}
