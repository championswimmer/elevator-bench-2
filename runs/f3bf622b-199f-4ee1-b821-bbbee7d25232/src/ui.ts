import { carColor } from './config';
import { getCandidateStops } from './dispatch';
import type { Simulation } from './engine';
import type { ChimePlayer } from './sound';
import type { Elevator, EventKind, ScenarioName, TrafficRate } from './types';

const ARROW_UP = '<svg viewBox="0 0 12 12" fill="currentColor"><path d="M6 2 11 9H1z"/></svg>';
const ARROW_DOWN = '<svg viewBox="0 0 12 12" fill="currentColor"><path d="M6 10 1 3h10z"/></svg>';

function dirIcon(dir: number): string {
  if (dir > 0) return ARROW_UP;
  if (dir < 0) return ARROW_DOWN;
  return '<svg viewBox="0 0 12 12" fill="currentColor"><rect x="2" y="5" width="8" height="2" rx="1"/></svg>';
}

function stateLabel(car: Elevator): string {
  switch (car.state) {
    case 'IDLE':
      return 'Idle';
    case 'MOVING':
      return `To ${car.segTarget} ${car.direction > 0 ? '↑' : '↓'}`;
    case 'OPENING':
      return 'Opening';
    case 'DWELLING':
      return 'Boarding';
    case 'CLOSING':
      return 'Closing';
  }
}

function formatClock(t: number, tenths = true): string {
  const total = Math.max(0, t);
  const m = Math.floor(total / 60);
  const s = Math.floor(total % 60);
  const d = Math.floor((total * 10) % 10);
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return tenths ? `${mm}:${ss}.${d}` : `${mm}:${ss}`;
}

function required<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
}

interface CarDom {
  root: HTMLDivElement;
  box: HTMLDivElement;
  led: HTMLElement;
  load: HTMLElement;
  dirEl: HTMLElement;
  doorL: HTMLDivElement;
  doorR: HTMLDivElement;
  paxEl: HTMLDivElement;
  head: HTMLButtonElement;
  headState: HTMLElement;
  shaft: HTMLDivElement;
  markers: HTMLDivElement;
  lastBottom: string;
  lastHeight: string;
  lastDoor: number;
  lastLed: string;
  lastDir: number | null;
  lastLoad: string;
  lastHeadState: string;
  markerKey: string;
}

interface CabinDom {
  card: HTMLDivElement;
  pos: HTMLElement;
  state: HTMLElement;
  load: HTMLElement;
  keyBtns: Map<number, HTMLButtonElement>;
  lastSig: string;
}

interface FleetDom {
  row: HTMLDivElement;
  dotEl: HTMLElement;
  posDot: HTMLDivElement;
  info: HTMLElement;
}

export class SimulatorUI {
  private sim: Simulation;
  private chime: ChimePlayer;
  private selectedCar = 0;
  private cars: CarDom[] = [];
  private cabins: CabinDom[] = [];
  private fleet: FleetDom[] = [];
  private upBtns: HTMLButtonElement[] = [];
  private downBtns: HTMLButtonElement[] = [];
  private floorLabels: HTMLElement[] = [];
  private waitPills: HTMLElement[] = [];

  private lastHallSig = '';
  private lastClock = '';
  private slowTimer = 0;
  private lastSampleTime = 0;
  private lastSampleRides = 0;
  private history: number[] = [];

  private logList = required<HTMLDivElement>('log-list');
  private canvas = required<HTMLCanvasElement>('throughput-canvas');

  constructor(sim: Simulation, chime: ChimePlayer) {
    this.sim = sim;
    this.chime = chime;

    this.buildBuilding();
    this.buildCabins();
    this.buildFleet();
    this.bindControls();

    this.sim.onEvent = (ev) => this.appendLog(ev);
    this.sim.onChime = (id) => this.chime.chime(id);
    this.renderFullLog();
    this.applySelection();
    this.render();
    this.slowRender();
  }

  private buildBuilding(): void {
    const F = this.sim.cfg.floorCount;
    const N = this.sim.cfg.elevatorCount;
    const building = required<HTMLDivElement>('building');
    const stack = required<HTMLDivElement>('building-stack');
    stack.style.setProperty('--cars', String(N));
    stack.style.setProperty('--band-h', `${100 / F}%`);
    building.style.setProperty('--cars', String(N));

    const flCorner = document.createElement('div');
    flCorner.className = 'corner-cell labels';
    flCorner.textContent = 'FLR';
    building.appendChild(flCorner);

    const hallCorner = document.createElement('div');
    hallCorner.className = 'corner-cell halls';
    hallCorner.textContent = 'HALL';
    building.appendChild(hallCorner);

    const floorLabelsEl = document.createElement('div');
    floorLabelsEl.className = 'floor-labels';

    const hallCol = document.createElement('div');
    hallCol.className = 'hall-col';

    this.upBtns = new Array(F);
    this.downBtns = new Array(F);
    this.floorLabels = new Array(F);
    this.waitPills = new Array(F);

    for (let f = F - 1; f >= 0; f--) {
      const label = document.createElement('div');
      label.className = 'floor-label';
      label.title = `Send selected car to floor ${f}`;
      const pip = document.createElement('span');
      pip.className = 'call-pip';
      const num = document.createElement('span');
      num.className = 'fl-num';
      num.textContent = String(f);
      label.append(pip, num);
      if (f === 0) {
        const nm = document.createElement('span');
        nm.className = 'fl-name';
        nm.textContent = 'Lobby';
        label.appendChild(nm);
      }
      label.addEventListener('click', () => {
        this.sim.sendCarTo(this.selectedCar, f);
      });
      floorLabelsEl.appendChild(label);
      this.floorLabels[f] = label;

      const row = document.createElement('div');
      row.className = 'hall-row';

      const upBtn = document.createElement('button');
      upBtn.className = 'hall-btn up';
      upBtn.innerHTML = ARROW_UP;
      upBtn.dataset.floor = String(f);
      upBtn.dataset.dir = '1';
      upBtn.setAttribute('aria-label', `Hall call up at floor ${f}`);
      if (f >= F - 1) {
        upBtn.classList.add('hidden-dir');
        upBtn.tabIndex = -1;
      } else {
        upBtn.addEventListener('click', () => this.sim.pressHall(f, 1));
      }

      const downBtn = document.createElement('button');
      downBtn.className = 'hall-btn down';
      downBtn.innerHTML = ARROW_DOWN;
      downBtn.dataset.floor = String(f);
      downBtn.dataset.dir = '-1';
      downBtn.setAttribute('aria-label', `Hall call down at floor ${f}`);
      if (f <= 0) {
        downBtn.classList.add('hidden-dir');
        downBtn.tabIndex = -1;
      } else {
        downBtn.addEventListener('click', () => this.sim.pressHall(f, -1));
      }

      const pill = document.createElement('span');
      pill.className = 'wait-pill';
      pill.textContent = '0';

      row.append(upBtn, downBtn, pill);
      hallCol.appendChild(row);
      this.upBtns[f] = upBtn;
      this.downBtns[f] = downBtn;
      this.waitPills[f] = pill;
    }

    building.append(floorLabelsEl, hallCol);

    for (let i = 0; i < N; i++) {
      const accent = carColor(i);

      const head = document.createElement('button');
      head.className = 'shaft-head';
      head.style.gridColumn = String(i + 3);
      head.style.setProperty('--accent', accent);
      const headTop = document.createElement('div');
      headTop.className = 'shaft-head-top';
      headTop.innerHTML = `<span class="car-color-dot"></span><span>CAR ${i}</span>`;
      const headState = document.createElement('div');
      headState.className = 'shaft-head-state';
      headState.textContent = 'Idle';
      head.append(headTop, headState);
      head.addEventListener('click', () => this.selectCar(i));
      building.appendChild(head);

      const shaft = document.createElement('div');
      shaft.className = 'shaft';
      shaft.style.gridColumn = String(i + 3);
      shaft.style.setProperty('--accent', accent);
      shaft.style.setProperty('--band-h', `${100 / F}%`);
      shaft.dataset.shaft = String(i);

      const markers = document.createElement('div');
      shaft.appendChild(markers);

      const root = document.createElement('div');
      root.className = 'car';
      root.dataset.car = String(i);
      root.title = `Car ${i} — click to select`;

      const cable = document.createElement('div');
      cable.className = 'car-cable';

      const box = document.createElement('div');
      box.className = 'car-box';

      const top = document.createElement('div');
      top.className = 'car-top';
      const led = document.createElement('span');
      led.className = 'car-led';
      const topRight = document.createElement('div');
      topRight.className = 'car-top-right';
      const load = document.createElement('span');
      load.className = 'car-load';
      const dirEl = document.createElement('span');
      dirEl.className = 'car-dir';
      topRight.append(load, dirEl);
      top.append(led, topRight);

      const cabin = document.createElement('div');
      cabin.className = 'car-cabin';
      const paxEl = document.createElement('div');
      paxEl.className = 'cabin-pax';
      const doorL = document.createElement('div');
      doorL.className = 'door door-left';
      const doorR = document.createElement('div');
      doorR.className = 'door door-right';
      cabin.append(paxEl, doorL, doorR);

      const sill = document.createElement('div');
      sill.className = 'car-sill';

      box.append(top, cabin, sill);
      root.append(cable, box);
      root.addEventListener('click', (e) => {
        e.stopPropagation();
        this.selectCar(i);
      });

      shaft.appendChild(root);
      shaft.addEventListener('click', (e) => {
        const rect = shaft.getBoundingClientRect();
        if (rect.height <= 0) return;
        const ratio = (e.clientY - rect.top) / rect.height;
        const floor = Math.max(0, Math.min(F - 1, F - 1 - Math.floor(ratio * F)));
        this.sim.sendCarTo(this.selectedCar, floor);
      });

      building.appendChild(shaft);

      this.cars.push({
        root,
        box,
        led,
        load,
        dirEl,
        doorL,
        doorR,
        paxEl,
        head,
        headState,
        shaft,
        markers,
        lastBottom: '',
        lastHeight: '',
        lastDoor: -1,
        lastLed: '',
        lastDir: null,
        lastLoad: '',
        lastHeadState: '',
        markerKey: '',
      });
    }
  }

  private buildCabins(): void {
    const F = this.sim.cfg.floorCount;
    const wrap = required<HTMLDivElement>('cabin-panels');
    wrap.style.setProperty('--cars', String(this.sim.cfg.elevatorCount));
    const keyCols = Math.max(2, Math.min(5, F));

    const hint = document.createElement('div');
    hint.className = 'cabin-hint';
    hint.innerHTML =
      '<strong>Cabin keypads</strong><span>Press inside a car to select its destination. Lit buttons are queued stops; press again to cancel.</span>';
    wrap.appendChild(hint);

    for (let i = 0; i < this.sim.cfg.elevatorCount; i++) {
      const accent = carColor(i);
      const card = document.createElement('div');
      card.className = 'cabin-card';
      card.style.setProperty('--accent', accent);
      card.dataset.cabin = String(i);

      const head = document.createElement('button');
      head.className = 'cabin-head';
      head.innerHTML = `<span class="car-color-dot"></span><span>CAR ${i}</span>`;
      const pos = document.createElement('span');
      pos.className = 'cabin-pos';
      head.appendChild(pos);
      head.addEventListener('click', () => this.selectCar(i));

      const status = document.createElement('div');
      status.className = 'cabin-status';
      const state = document.createElement('span');
      state.className = 'cabin-state';
      const load = document.createElement('span');
      load.className = 'cabin-load';
      status.append(state, load);

      const keypad = document.createElement('div');
      keypad.className = 'keypad';
      keypad.style.setProperty('--key-cols', String(keyCols));
      const keyBtns = new Map<number, HTMLButtonElement>();
      for (let f = F - 1; f >= 0; f--) {
        const btn = document.createElement('button');
        btn.className = 'key-btn';
        btn.textContent = String(f);
        btn.dataset.car = String(i);
        btn.dataset.floor = String(f);
        btn.setAttribute('aria-label', `Car ${i} destination ${f}`);
        btn.addEventListener('click', () => {
          this.selectCar(i);
          this.sim.pressCar(i, f);
        });
        keypad.appendChild(btn);
        keyBtns.set(f, btn);
      }

      const doorsBtn = document.createElement('button');
      doorsBtn.className = 'cabin-doors-btn';
      doorsBtn.textContent = 'Open / hold doors';
      doorsBtn.addEventListener('click', () => this.sim.holdDoors(i));

      card.append(head, status, keypad, doorsBtn);
      wrap.appendChild(card);
      this.cabins.push({
        card,
        pos,
        state,
        load,
        keyBtns,
        lastSig: '',
      });
    }
  }

  private buildFleet(): void {
    const list = required<HTMLDivElement>('fleet-list');
    for (let i = 0; i < this.sim.cfg.elevatorCount; i++) {
      const accent = carColor(i);
      const row = document.createElement('div');
      row.className = 'fleet-row';
      row.style.setProperty('--accent', accent);
      row.dataset.fleet = String(i);

      const dot = document.createElement('span');
      dot.className = 'car-color-dot';
      const idEl = document.createElement('span');
      idEl.className = 'fleet-id';
      idEl.textContent = `Car ${i}`;
      const bar = document.createElement('div');
      bar.className = 'fleet-posbar';
      const posDot = document.createElement('div');
      posDot.className = 'fleet-posdot';
      bar.appendChild(posDot);
      const info = document.createElement('span');
      info.className = 'fleet-info';

      row.append(dot, idEl, bar, info);
      row.addEventListener('click', () => this.selectCar(i));
      list.appendChild(row);
      this.fleet.push({ row, dotEl: dot, posDot, info });
    }
  }

  private bindControls(): void {
    const pauseBtn = required<HTMLButtonElement>('btn-pause');
    const togglePause = () => {
      this.sim.running = !this.sim.running;
      this.syncPauseUI();
    };
    pauseBtn.addEventListener('click', togglePause);

    document.querySelectorAll<HTMLButtonElement>('.speed-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const s = Number(btn.dataset.speed);
        if (Number.isFinite(s) && s > 0) this.sim.speed = s;
        document.querySelectorAll('.speed-btn').forEach((b) => {
          b.classList.toggle('active', b === btn);
        });
      });
    });

    const soundBtn = required<HTMLButtonElement>('btn-sound');
    soundBtn.addEventListener('click', () => {
      this.chime.enabled = !this.chime.enabled;
      soundBtn.classList.toggle('active', this.chime.enabled);
      if (this.chime.enabled) this.chime.unlock();
    });

    required('btn-reset').addEventListener('click', () => {
      this.sim.reset();
      this.history = [];
      this.lastSampleTime = 0;
      this.lastSampleRides = 0;
      this.lastHallSig = '__force__';
      this.cars.forEach((c) => {
        c.lastBottom = '';
        c.markerKey = '__force__';
      });
      this.cabins.forEach((c) => (c.lastSig = '__force__'));
      this.renderFullLog();
      this.syncPauseUI();
      this.drawChart();
      this.render();
      this.slowRender();
    });

    const autoChk = required<HTMLInputElement>('chk-auto');
    autoChk.addEventListener('change', () => {
      this.sim.autoTraffic = autoChk.checked;
    });

    document.querySelectorAll<HTMLButtonElement>('#rate-group .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rate = btn.dataset.rate as TrafficRate;
        if (rate === 'calm' || rate === 'normal' || rate === 'rush') {
          this.sim.trafficRate = rate;
          document.querySelectorAll('#rate-group .seg-btn').forEach((b) => {
            b.classList.toggle('active', b === btn);
          });
        }
      });
    });

    required('btn-random').addEventListener('click', () => this.sim.spawnRandomCall());
    required('btn-burst').addEventListener('click', () => this.sim.runScenario('burst'));
    document.querySelectorAll<HTMLButtonElement>('[data-scenario]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const name = btn.dataset.scenario as ScenarioName;
        this.sim.runScenario(name);
      });
    });

    required('btn-clear-log').addEventListener('click', () => {
      this.logList.innerHTML = '';
    });

    window.addEventListener('pointerdown', () => this.chime.unlock());
    window.addEventListener('keydown', (e) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      if (e.code === 'Space') {
        e.preventDefault();
        togglePause();
      } else if (/^[0-9]$/.test(e.key)) {
        const f = Number(e.key);
        if (f < this.sim.cfg.floorCount) this.sim.pressCar(this.selectedCar, f);
      }
    });

    this.chime.enabled = true;
    this.syncPauseUI();
  }

  private syncPauseUI(): void {
    const pauseBtn = required<HTMLButtonElement>('btn-pause');
    const dot = required('status-dot');
    const pill = required('run-state');
    pauseBtn.textContent = this.sim.running ? 'Pause' : 'Resume';
    dot.classList.toggle('running', this.sim.running);
    pill.textContent = this.sim.running ? 'RUNNING' : 'PAUSED';
    pill.classList.toggle('paused', !this.sim.running);
  }

  selectCar(id: number): void {
    if (id < 0 || id >= this.sim.cfg.elevatorCount) return;
    this.selectedCar = id;
    this.applySelection();
  }

  private applySelection(): void {
    const accent = carColor(this.selectedCar);
    required('selected-chip').textContent = `Selected: Car ${this.selectedCar}`;
    required('selected-chip').style.color = accent;
    this.cars.forEach((c, i) => {
      c.root.classList.toggle('selected', i === this.selectedCar);
      c.head.classList.toggle('selected', i === this.selectedCar);
      c.shaft.classList.toggle('selected-shaft', i === this.selectedCar);
    });
    this.cabins.forEach((c, i) => c.card.classList.toggle('selected', i === this.selectedCar));
    this.fleet.forEach((f, i) => f.row.classList.toggle('selected', i === this.selectedCar));
  }

  private appendLog(ev: {
    id: number;
    time: number;
    kind: EventKind;
    message: string;
  }): void {
    const empty = this.logList.querySelector('.log-empty');
    if (empty) empty.remove();

    const row = document.createElement('div');
    row.className = 'log-entry';
    const colors: Record<EventKind, string> = {
      call: '#fbbf24',
      assign: '#38bdf8',
      arrive: '#38bdf8',
      service: '#34d399',
      door: '#94a3b8',
      system: '#c084fc',
    };
    row.style.setProperty('--ev-color', colors[ev.kind]);
    const t = document.createElement('span');
    t.className = 'log-time';
    t.textContent = formatClock(ev.time, false);
    const msg = document.createElement('span');
    msg.className = 'log-msg';
    msg.textContent = ev.message;
    row.append(t, msg);

    const nearBottom =
      this.logList.scrollHeight - this.logList.scrollTop - this.logList.clientHeight < 60;
    this.logList.appendChild(row);
    while (this.logList.children.length > 140 && this.logList.firstChild) {
      this.logList.removeChild(this.logList.firstChild);
    }
    if (nearBottom) this.logList.scrollTop = this.logList.scrollHeight;
  }

  private renderFullLog(): void {
    this.logList.innerHTML = '';
    for (const ev of this.sim.events) this.appendLog(ev);
    this.logList.scrollTop = this.logList.scrollHeight;
  }

  render(): void {
    const F = this.sim.cfg.floorCount;
    const sim = this.sim;

    const clock = formatClock(sim.time);
    if (clock !== this.lastClock) {
      required('sim-clock').textContent = clock;
      this.lastClock = clock;
    }

    for (let i = 0; i < sim.elevators.length; i++) {
      const car = sim.elevators[i];
      const dom = this.cars[i];

      const bottom = `${((car.position / F) * 100 + (0.07 / F) * 100).toFixed(4)}%`;
      const height = `${((0.89 / F) * 100).toFixed(4)}%`;
      if (bottom !== dom.lastBottom) {
        dom.root.style.bottom = bottom;
        dom.lastBottom = bottom;
      }
      if (height !== dom.lastHeight) {
        dom.root.style.height = height;
        dom.lastHeight = height;
      }

      const doorKey = Math.round(car.doorOpen * 200);
      if (doorKey !== dom.lastDoor) {
        const open = doorKey / 200;
        dom.doorL.style.transform = `translate3d(${(-open * 98).toFixed(2)}%, 0, 0)`;
        dom.doorR.style.transform = `translate3d(${(open * 98).toFixed(2)}%, 0, 0)`;
        dom.lastDoor = doorKey;
      }

      const ledText = String(Math.round(car.position));
      if (ledText !== dom.lastLed) {
        dom.led.textContent = ledText;
        dom.lastLed = ledText;
      }

      if (car.direction !== dom.lastDir) {
        dom.dirEl.innerHTML = dirIcon(car.direction);
        dom.lastDir = car.direction;
      }

      const loadText = String(car.passengers.length);
      if (loadText !== dom.lastLoad) {
        dom.load.textContent = loadText;
        dom.lastLoad = loadText;
        dom.paxEl.innerHTML = '';
        const shown = Math.min(car.passengers.length, 10);
        for (let k = 0; k < shown; k++) {
          const fig = document.createElement('span');
          fig.className = 'pax-fig';
          dom.paxEl.appendChild(fig);
        }
      }

      const hs = stateLabel(car);
      if (hs !== dom.lastHeadState) {
        dom.headState.textContent = hs;
        dom.lastHeadState = hs;
      }

      const stops = getCandidateStops(car, sim.hallCalls)
        .sort((a, b) => a - b);
      const mKey = stops.join(',');
      if (mKey !== dom.markerKey) {
        dom.markers.innerHTML = '';
        for (const f of stops) {
          const m = document.createElement('div');
          m.className = 'target-marker';
          m.style.bottom = `${(f / F) * 100}%`;
          m.style.height = `${100 / F}%`;
          dom.markers.appendChild(m);
        }
        dom.markerKey = mKey;
      }
    }

    const hallSig = sim.hallCalls
      .map((h) => `${h.floor}:${h.dir}:${h.passengers.length}:${h.assignedCar}`)
      .join('|');
    if (hallSig !== this.lastHallSig) {
      const activeUp = new Map<number, (typeof sim.hallCalls)[number]>();
      const activeDown = new Map<number, (typeof sim.hallCalls)[number]>();
      const countAt = new Array<number>(F).fill(0);
      for (const h of sim.hallCalls) {
        if (h.dir > 0) activeUp.set(h.floor, h);
        else activeDown.set(h.floor, h);
        countAt[h.floor] += h.passengers.length;
      }
      for (let f = 0; f < F; f++) {
        const u = activeUp.get(f);
        const d = activeDown.get(f);
        const ub = this.upBtns[f];
        const db = this.downBtns[f];
        ub.classList.toggle('active', Boolean(u));
        db.classList.toggle('active', Boolean(d));
        if (u) {
          ub.style.setProperty(
            '--assign-color',
            u.assignedCar !== null ? carColor(u.assignedCar) : '#fbbf24',
          );
          ub.title = `UP call · ${u.passengers.length} waiting · Car ${u.assignedCar ?? '?'}`;
        } else {
          ub.title = `Call elevator UP at floor ${f}`;
        }
        if (d) {
          db.style.setProperty(
            '--assign-color',
            d.assignedCar !== null ? carColor(d.assignedCar) : '#fbbf24',
          );
          db.title = `DOWN call · ${d.passengers.length} waiting · Car ${d.assignedCar ?? '?'}`;
        } else {
          db.title = `Call elevator DOWN at floor ${f}`;
        }
        const pill = this.waitPills[f];
        pill.textContent = String(countAt[f]);
        pill.classList.toggle('visible', countAt[f] > 0);
        this.floorLabels[f].classList.toggle('has-call', countAt[f] > 0);
      }
      this.lastHallSig = hallSig;
    }

    for (let i = 0; i < sim.elevators.length; i++) {
      const car = sim.elevators[i];
      const dom = this.cabins[i];
      const callsKey = Array.from(car.carCalls).sort((a, b) => a - b).join(',');
      const sig = `${car.state}|${car.direction}|${Math.round(car.position)}|${car.passengers.length}|${callsKey}`;
      if (sig !== dom.lastSig) {
        dom.pos.textContent = `F${Math.round(car.position)}`;
        dom.state.textContent = stateLabel(car);
        dom.load.textContent = `${car.passengers.length}/${sim.cfg.capacity}`;
        dom.keyBtns.forEach((btn, f) => {
          btn.classList.toggle('lit', car.carCalls.has(f));
        });
        dom.lastSig = sig;
      }
    }
  }

  tick(dtReal: number): void {
    this.render();
    this.slowTimer += dtReal;
    if (this.slowTimer >= 0.2) {
      this.slowTimer = 0;
      this.slowRender();
    }
  }

  private slowRender(): void {
    const sim = this.sim;
    const m = sim.metrics;

    required('m-rides').textContent = String(m.ridesCompleted);
    required('m-wait').textContent =
      m.waitSamples > 0 ? `${(m.totalWaitTime / m.waitSamples).toFixed(1)}s` : '0.0s';
    required('m-ride').textContent =
      m.rideSamples > 0 ? `${(m.totalRideTime / m.rideSamples).toFixed(1)}s` : '0.0s';
    required('m-active').textContent = String(sim.hallCalls.length);
    const riding = sim.elevators.reduce((acc, c) => acc + c.passengers.length, 0);
    required('m-pax').textContent = String(riding);
    required('m-dist').textContent = String(Math.round(m.totalDistance));

    const idleCount = sim.elevators.filter((c) => c.state === 'IDLE').length;
    required('fleet-summary').textContent = `${idleCount} idle`;

    for (let i = 0; i < sim.elevators.length; i++) {
      const car = sim.elevators[i];
      const dom = this.fleet[i];
      const frac = this.sim.cfg.floorCount > 1 ? car.position / (this.sim.cfg.floorCount - 1) : 0;
      dom.posDot.style.left = `${(frac * 100).toFixed(2)}%`;
      const arrow = car.direction > 0 ? '↑' : car.direction < 0 ? '↓' : '·';
      dom.info.textContent = `${arrow}${Math.round(car.position)} · ${car.passengers.length}p`;
    }

    if (sim.time < this.lastSampleTime) {
      this.lastSampleTime = sim.time;
      this.lastSampleRides = m.ridesCompleted;
      this.history = [];
    }
    if (sim.time - this.lastSampleTime >= 1) {
      this.history.push(m.ridesCompleted - this.lastSampleRides);
      if (this.history.length > 60) this.history.shift();
      this.lastSampleTime = sim.time;
      this.lastSampleRides = m.ridesCompleted;
      this.drawChart();
    }
  }

  private drawChart(): void {
    const canvas = this.canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(10, Math.floor(canvas.clientWidth * dpr));
    const h = Math.max(10, Math.floor(canvas.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    ctx.clearRect(0, 0, w, h);

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
    ctx.lineWidth = 1;
    for (const yFrac of [0.3, 0.95]) {
      ctx.beginPath();
      ctx.moveTo(0, h * yFrac);
      ctx.lineTo(w, h * yFrac);
      ctx.stroke();
    }

    const data = this.history;
    if (data.length === 0) return;
    const max = Math.max(4, ...data);
    const stepX = data.length > 1 ? w / (Math.min(60, Math.max(30, data.length)) - 1) : w;
    const startX = data.length > 1 ? w - (data.length - 1) * stepX : 0;

    ctx.beginPath();
    data.forEach((v, idx) => {
      const x = startX + idx * stepX;
      const y = h * 0.92 - (v / max) * h * 0.78;
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 1.8 * dpr;
    ctx.lineJoin = 'round';
    ctx.stroke();

    ctx.lineTo(startX + (data.length - 1) * stepX, h);
    ctx.lineTo(startX, h);
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, 'rgba(56, 189, 248, 0.3)');
    grad.addColorStop(1, 'rgba(56, 189, 248, 0.0)');
    ctx.fillStyle = grad;
    ctx.fill();
  }
}
