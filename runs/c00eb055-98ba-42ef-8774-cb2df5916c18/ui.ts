import { CONFIG, NUM_ELEVATORS, NUM_FLOORS, floorLabel } from './config';
import { callKey, Elevator, Simulation } from './sim';
import type { Dir } from './types';

export interface Handlers {
  onHall(floor: number, dir: 1 | -1): void;
  onCar(car: number, floor: number): void;
  onDoor(car: number, action: 'open' | 'close'): void;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls = '',
  text?: string,
): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

const ARROW: Record<number, string> = { 1: '▲', [-1]: '▼', 0: '' };

/** Write-if-changed helpers keep per-frame DOM work minimal. */
function setText(n: HTMLElement, v: string): void {
  if (n.textContent !== v) n.textContent = v;
}
function setStyle(n: HTMLElement, key: 'transform' | 'height' | 'width', v: string): void {
  if (n.style[key] !== v) n.style[key] = v;
}

interface CarView {
  cab: HTMLElement;
  doorL: HTMLElement;
  doorR: HTMLElement;
  riders: HTMLElement;
  cabArrow: HTMLElement;
  headFloor: HTMLElement;
  headArrow: HTMLElement;
  markers: HTMLElement[];
  panel: HTMLElement;
  lcdFloor: HTMLElement;
  lcdArrow: HTMLElement;
  status: HTMLElement;
  load: HTMLElement;
  loadBar: HTMLElement;
  util: HTMLElement;
  keys: HTMLButtonElement[];
  riderCount: number;
}

interface FloorView {
  up?: HTMLButtonElement;
  down?: HTMLButtonElement;
  upTag?: HTMLElement;
  downTag?: HTMLElement;
  queue: HTMLElement;
  queueKey: string;
}

export class View {
  private cars: CarView[] = [];
  private floors: FloorView[] = [];
  private metricsEls: Record<string, HTMLElement> = {};
  private spark!: HTMLCanvasElement;
  private lastMetrics = 0;
  private lastHistoryLen = -1;

  constructor(
    private readonly buildingEl: HTMLElement,
    private readonly carsEl: HTMLElement,
    private readonly metricsEl: HTMLElement,
    private readonly logEl: HTMLElement,
    private readonly handlers: Handlers,
  ) {
    this.buildBuilding();
    this.buildCarPanels();
    this.buildMetrics();
  }

  /** Rebuild-free reset of the transient UI state (the DOM is re-used). */
  resetLog(): void {
    this.logEl.textContent = '';
    this.lastHistoryLen = -1;
    this.lastMetrics = 0;
  }

  addLog(time: number, msg: string, kind: string): void {
    const li = el('li', `log-${kind}`);
    const t = el('time', '', fmtClock(time));
    li.append(t, document.createTextNode(msg));
    this.logEl.prepend(li);
    while (this.logEl.childElementCount > CONFIG.logSize) this.logEl.lastElementChild?.remove();
  }

  // ───────────────────────── static DOM ─────────────────────────

  private buildBuilding(): void {
    const root = this.buildingEl;
    root.textContent = '';
    root.style.setProperty('--floors', String(NUM_FLOORS));
    root.style.setProperty('--cars', String(NUM_ELEVATORS));

    // Car heads (floor indicator above every shaft)
    const head = el('div', 'b-row b-head');
    head.append(el('div', 'b-corner', 'Floor calls'));
    const heads = el('div', 'shaft-grid');
    for (let i = 0; i < NUM_ELEVATORS; i++) {
      const h = el('div', 'car-head');
      const name = el('span', 'car-name', `Car ${i}`);
      const lcd = el('span', 'lcd mini');
      const arrow = el('i', 'arrow');
      const fl = el('b', '', '0');
      lcd.append(arrow, fl);
      h.append(name, lcd);
      heads.append(h);
      this.cars[i] = {
        headFloor: fl,
        headArrow: arrow,
      } as CarView;
    }
    head.append(heads);
    root.append(head);

    // Body: floor column + shafts
    const body = el('div', 'b-row b-body');
    const floorsCol = el('div', 'floors-col');
    for (let f = NUM_FLOORS - 1; f >= 0; f--) {
      const row = el('div', 'floor-row');
      const lab = el('div', 'floor-label');
      lab.append(el('b', '', floorLabel(f)), el('small', '', f === 0 ? 'lobby' : f === NUM_FLOORS - 1 ? 'top' : ''));
      const btns = el('div', 'hall-btns');
      const fv: FloorView = { queue: el('div', 'queue'), queueKey: '' };
      if (f < NUM_FLOORS - 1) {
        const b = el('button', 'hall-btn up');
        b.type = 'button';
        b.title = `Call an elevator up from floor ${f}`;
        b.setAttribute('aria-label', `Call up from floor ${f}`);
        const tag = el('span', 'tag');
        b.append(el('span', 'glyph', '▲'), tag);
        b.addEventListener('click', () => this.handlers.onHall(f, 1));
        fv.up = b;
        fv.upTag = tag;
        btns.append(b);
      } else btns.append(el('span', 'hall-spacer'));
      if (f > 0) {
        const b = el('button', 'hall-btn down');
        b.type = 'button';
        b.title = `Call an elevator down from floor ${f}`;
        b.setAttribute('aria-label', `Call down from floor ${f}`);
        const tag = el('span', 'tag');
        b.append(el('span', 'glyph', '▼'), tag);
        b.addEventListener('click', () => this.handlers.onHall(f, -1));
        fv.down = b;
        fv.downTag = tag;
        btns.append(b);
      } else btns.append(el('span', 'hall-spacer'));
      row.append(lab, btns, fv.queue);
      floorsCol.append(row);
      this.floors[f] = fv;
    }

    const shafts = el('div', 'shaft-grid shafts');
    for (let i = 0; i < NUM_ELEVATORS; i++) {
      const shaft = el('div', 'shaft');
      const markers: HTMLElement[] = [];
      // markers[f] sits on the floor line; floor 0 at the bottom.
      for (let f = 0; f < NUM_FLOORS; f++) {
        const m = el('i', 'marker');
        m.style.bottom = `calc(${f} * var(--floor-h) + var(--floor-h) / 2 - 3px)`;
        shaft.append(m);
        markers[f] = m;
      }
      const cab = el('div', 'cab');
      const frame = el('div', 'cab-body');
      const cabArrow = el('div', 'cab-arrow');
      const riders = el('div', 'cab-riders');
      const doorL = el('div', 'door l');
      const doorR = el('div', 'door r');
      frame.append(riders, doorL, doorR, cabArrow);
      cab.append(frame);
      shaft.append(cab);
      shafts.append(shaft);
      Object.assign(this.cars[i], { cab, doorL, doorR, riders, cabArrow, markers, riderCount: -1 });
    }
    body.append(floorsCol, shafts);
    root.append(body);
  }

  private buildCarPanels(): void {
    this.carsEl.textContent = '';
    for (let i = 0; i < NUM_ELEVATORS; i++) {
      const panel = el('div', 'car-panel');
      const top = el('div', 'cp-top');
      const title = el('div', 'cp-title', `Car ${i}`);
      const lcd = el('div', 'lcd');
      const arrow = el('i', 'arrow');
      const fl = el('b', '', '0');
      lcd.append(arrow, fl);
      top.append(title, lcd);

      const status = el('div', 'cp-status', 'Idle');
      const loadWrap = el('div', 'cp-load');
      const load = el('span', '', `0/${CONFIG.capacity}`);
      const bar = el('div', 'bar');
      const fill = el('i');
      bar.append(fill);
      const util = el('span', 'util', '0%');
      loadWrap.append(el('span', 'dim', 'load'), bar, load, el('span', 'dim', 'busy'), util);

      const keys = el('div', 'keypad');
      const kb: HTMLButtonElement[] = [];
      for (let f = 0; f < NUM_FLOORS; f++) {
        const b = el('button', 'key', floorLabel(f));
        b.type = 'button';
        b.title = `Car ${i}: go to floor ${f}`;
        b.setAttribute('aria-label', `Car ${i} go to floor ${f}`);
        b.addEventListener('click', () => this.handlers.onCar(i, f));
        keys.append(b);
        kb[f] = b;
      }
      const doors = el('div', 'door-btns');
      const open = el('button', 'btn small', '◀ ▶ Open');
      open.type = 'button';
      open.addEventListener('click', () => this.handlers.onDoor(i, 'open'));
      const close = el('button', 'btn small', '▶ ◀ Close');
      close.type = 'button';
      close.addEventListener('click', () => this.handlers.onDoor(i, 'close'));
      doors.append(open, close);

      panel.append(top, status, loadWrap, keys, doors);
      this.carsEl.append(panel);
      Object.assign(this.cars[i], {
        panel,
        lcdFloor: fl,
        lcdArrow: arrow,
        status,
        load,
        loadBar: fill,
        util,
        keys: kb,
      });
    }
  }

  private buildMetrics(): void {
    const m = this.metricsEl;
    m.textContent = '';
    const grid = el('div', 'metric-grid');
    const defs: [string, string][] = [
      ['time', 'Sim time'],
      ['waiting', 'Waiting now'],
      ['calls', 'Open calls'],
      ['avgWait', 'Avg wait'],
      ['longest', 'Longest wait now'],
      ['avgTrip', 'Avg trip'],
      ['delivered', 'Delivered'],
      ['thru', 'Per minute'],
    ];
    for (const [key, label] of defs) {
      const c = el('div', 'metric');
      const v = el('b', '', '–');
      c.append(el('span', '', label), v);
      grid.append(c);
      this.metricsEls[key] = v;
    }
    this.spark = el('canvas', 'spark');
    this.spark.width = 400;
    this.spark.height = 70;
    const cap = el('div', 'spark-cap', 'People waiting in lobbies (last 90 s)');
    m.append(grid, cap, this.spark);
  }

  // ───────────────────────── per-frame update ─────────────────────────

  render(sim: Simulation): void {
    for (const e of sim.elevators) this.renderCar(sim, e);
    this.renderFloors(sim);
    const now = performance.now();
    if (now - this.lastMetrics > 250) {
      this.lastMetrics = now;
      this.renderMetrics(sim);
    }
  }

  private renderCar(sim: Simulation, e: Elevator): void {
    const v = this.cars[e.id];
    setStyle(v.cab, 'transform', `translateY(${(-e.pos * 100).toFixed(3)}%)`);
    setStyle(v.doorL, 'transform', `translateX(${(-e.door * 100).toFixed(2)}%)`);
    setStyle(v.doorR, 'transform', `translateX(${(e.door * 100).toFixed(2)}%)`);

    const dir = e.shownDir;
    const floor = String(Math.round(e.pos));
    setText(v.headFloor, floor);
    setText(v.lcdFloor, floor);
    setText(v.headArrow, ARROW[dir]);
    setText(v.lcdArrow, ARROW[dir]);
    setText(v.cabArrow, ARROW[dir]);

    const cls = `cab state-${e.state}${e.riders.length ? ' loaded' : ''}${e.riders.length >= CONFIG.capacity ? ' full' : ''}`;
    if (v.cab.className !== cls) v.cab.className = cls;

    if (v.riderCount !== e.riders.length) {
      v.riderCount = e.riders.length;
      v.riders.textContent = '';
      for (const p of e.riders) {
        const d = el('i', p.dir > 0 ? 'p up' : 'p down');
        v.riders.append(d);
      }
    }

    // Status text
    let status: string;
    switch (e.state) {
      case 'opening':
        status = `Doors opening · floor ${e.floor}`;
        break;
      case 'open':
        status = `Doors open · floor ${e.floor}`;
        break;
      case 'closing':
        status = `Doors closing · floor ${e.floor}`;
        break;
      case 'moving':
        status = `${ARROW[dir]} Heading to ${e.target ?? '?'}${e.park !== null && e.target === e.park ? ' (parking)' : ''}`;
        break;
      default:
        status = e.idleFor > 0.5 ? `Idle at ${e.floor}` : `Ready at ${e.floor}`;
    }
    setText(v.status, status);
    const pcls = `car-panel state-${e.state}`;
    if (v.panel.className !== pcls) v.panel.className = pcls;

    setText(v.load, `${e.riders.length}/${CONFIG.capacity}`);
    setStyle(v.loadBar, 'width', `${(100 * e.riders.length) / CONFIG.capacity}%`);
    setText(v.util, `${sim.time > 1 ? Math.round((100 * e.stats.busyTime) / sim.time) : 0}%`);

    // Keypad + shaft markers
    for (let f = 0; f < NUM_FLOORS; f++) {
      const lit = e.carCalls[f];
      const here = e.stationary && e.floor === f && e.state !== 'idle';
      const k = v.keys[f];
      const kc = `key${lit ? ' lit' : ''}${here ? ' here' : ''}`;
      if (k.className !== kc) k.className = kc;
      let mc = 'marker';
      if (lit) mc += ' car';
      else if (this.assignedStop(sim, e.id, f)) mc += ' hall';
      const m = v.markers[f];
      if (m.className !== mc) m.className = mc;
    }
  }

  private assignedStop(sim: Simulation, id: number, f: number): boolean {
    const u = sim.hallCalls.get(callKey(f, 1));
    const d = sim.hallCalls.get(callKey(f, -1));
    return (u?.assigned === id) || (d?.assigned === id);
  }

  private renderFloors(sim: Simulation): void {
    for (let f = 0; f < NUM_FLOORS; f++) {
      const fv = this.floors[f];
      const up = sim.hallCalls.get(callKey(f, 1));
      const down = sim.hallCalls.get(callKey(f, -1));
      if (fv.up && fv.upTag) this.paintHall(fv.up, fv.upTag, up?.assigned, up !== undefined);
      if (fv.down && fv.downTag) this.paintHall(fv.down, fv.downTag, down?.assigned, down !== undefined);

      const q = sim.waiting[f];
      let ups = 0;
      for (const p of q) if (p.dir > 0) ups++;
      const key = `${ups}/${q.length - ups}`;
      if (key !== fv.queueKey) {
        fv.queueKey = key;
        fv.queue.textContent = '';
        const downs = q.length - ups;
        const dots = (n: number, cls: string): void => {
          for (let i = 0; i < Math.min(n, 6); i++) fv.queue.append(el('i', `p ${cls}`));
          if (n > 6) fv.queue.append(el('small', '', `+${n - 6}`));
        };
        dots(ups, 'up');
        dots(downs, 'down');
      }
    }
  }

  private paintHall(btn: HTMLButtonElement, tag: HTMLElement, assigned: number | null | undefined, lit: boolean): void {
    const cls = `hall-btn ${btn.classList.contains('up') ? 'up' : 'down'}${lit ? ' lit' : ''}`;
    if (btn.className !== cls) btn.className = cls;
    setText(tag, lit && assigned !== null && assigned !== undefined ? String(assigned) : '');
  }

  private renderMetrics(sim: Simulation): void {
    const s = sim.stats;
    const avg = (a: number[]): string => (a.length ? `${(a.reduce((x, y) => x + y, 0) / a.length).toFixed(1)} s` : '–');
    let longest = 0;
    for (const c of sim.hallCalls.values()) longest = Math.max(longest, sim.time - c.since);
    const recent = s.deliveries.filter((t) => sim.time - t <= 60).length;
    while (s.deliveries.length > 0 && sim.time - s.deliveries[0] > 60) s.deliveries.shift();
    const scale = Math.max(0.15, Math.min(60, sim.time) / 60);
    const m = this.metricsEls;
    setText(m.time, fmtClock(sim.time));
    setText(m.waiting, String(sim.queuedCount()));
    setText(m.calls, String(sim.hallCalls.size));
    setText(m.avgWait, avg(s.waitSamples));
    setText(m.longest, longest > 0 ? `${longest.toFixed(0)} s` : '–');
    setText(m.avgTrip, avg(s.tripSamples));
    setText(m.delivered, `${s.delivered}${s.turnedAway ? ` (+${s.turnedAway} left)` : ''}`);
    setText(m.thru, (recent / scale).toFixed(0));

    if (sim.history.length !== this.lastHistoryLen) {
      this.lastHistoryLen = sim.history.length;
      this.drawSpark(sim.history);
    }
  }

  private drawSpark(h: number[]): void {
    const c = this.spark;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const w = c.width;
    const hgt = c.height;
    ctx.clearRect(0, 0, w, hgt);
    const max = Math.max(6, ...h);
    ctx.strokeStyle = 'rgba(138,151,194,0.25)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 1; i < 3; i++) {
      const y = Math.round((hgt * i) / 3) + 0.5;
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
    }
    ctx.stroke();
    if (h.length < 2) return;
    const step = w / 89;
    const x0 = w - (h.length - 1) * step;
    const pts = h.map((v, i) => [x0 + i * step, hgt - 4 - (v / max) * (hgt - 10)] as const);
    ctx.beginPath();
    ctx.moveTo(pts[0][0], hgt);
    for (const [x, y] of pts) ctx.lineTo(x, y);
    ctx.lineTo(pts[pts.length - 1][0], hgt);
    ctx.closePath();
    ctx.fillStyle = 'rgba(53,224,192,0.18)';
    ctx.fill();
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.strokeStyle = '#35e0c0';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#8a97c2';
    ctx.font = '11px ui-monospace, monospace';
    ctx.fillText(`peak ${max}`, 6, 12);
  }
}

function fmtClock(t: number): string {
  const s = Math.floor(t);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

export type { Dir };
