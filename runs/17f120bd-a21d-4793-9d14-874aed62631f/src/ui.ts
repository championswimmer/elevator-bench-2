import { SIM_CONFIG } from './config';
import type { SoundController } from './audio';
import type { ElevatorSimulation } from './engine';
import { hallCallKey } from './scheduler';
import type { Direction, ElevatorPhase, TrafficMode } from './types';

interface FloorDomRefs {
  row: HTMLElement;
  upBtn: HTMLButtonElement | null;
  downBtn: HTMLButtonElement | null;
  upTag: HTMLElement | null;
  downTag: HTMLElement | null;
  waitBadge: HTMLElement;
  lastUpActive: boolean;
  lastDownActive: boolean;
  lastUpTag: string;
  lastDownTag: string;
  lastWaitText: string;
}

interface ShaftDomRefs {
  headerLedFloor: HTMLElement;
  headerDir: HTMLElement;
  headerPhase: HTMLElement;
  track: HTMLElement;
  cable: HTMLElement;
  carWrapper: HTMLElement;
  carInterior: HTMLElement;
  carTarget: HTMLElement;
  carPax: HTMLElement;
  doorLeft: HTMLElement;
  doorRight: HTMLElement;
  floorCells: HTMLElement[];
  lastFloorText: string;
  lastDir: Direction;
  lastPhase: ElevatorPhase;
  lastTargetText: string;
  lastPaxText: string;
  lastArrivalFlash: number;
  lastGlowing: boolean;
  lastMovingState: string;
  lastActiveFloorCell: number;
}

interface CopDomRefs {
  card: HTMLElement;
  ledFloor: HTMLElement;
  ledDir: HTMLElement;
  phaseBadge: HTMLElement;
  nextStop: HTMLElement;
  floorBtns: HTMLButtonElement[];
  openBtn: HTMLButtonElement;
  closeBtn: HTMLButtonElement;
  highlightTimer: number | null;
  lastFloorText: string;
  lastDir: Direction;
  lastPhase: ElevatorPhase;
  lastNextText: string;
  lastCurrentFloor: number;
  lastActiveMask: boolean[];
  lastOpenDisabled: boolean;
  lastCloseDisabled: boolean;
}

function directionArrow(dir: Direction): string {
  if (dir === 'UP') return '▲';
  if (dir === 'DOWN') return '▼';
  return '—';
}

function phaseLabel(phase: ElevatorPhase): string {
  switch (phase) {
    case 'IDLE':
      return 'IDLE';
    case 'MOVING':
      return 'MOVING';
    case 'OPENING':
      return 'OPENING';
    case 'OPEN':
      return 'OPEN';
    case 'CLOSING':
      return 'CLOSING';
  }
}

function formatSimTime(seconds: number): string {
  const s = Math.floor(seconds);
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${mins}:${rem.toString().padStart(2, '0')}`;
}

function formatWait(seconds: number): string {
  return `${seconds.toFixed(1)}s`;
}

export class ElevatorUI {
  private readonly sim: ElevatorSimulation;
  private readonly sound: SoundController;

  private readonly specPill: HTMLElement;
  private readonly pauseBtn: HTMLButtonElement;
  private readonly pauseIconPlay: SVGElement;
  private readonly pauseIconPause: SVGElement;
  private readonly pauseLabel: HTMLElement;
  private readonly soundBtn: HTMLButtonElement;
  private readonly soundLabel: HTMLElement;
  private readonly soundIconOn: SVGElement;
  private readonly soundIconOff: SVGElement;
  private readonly resetBtn: HTMLButtonElement;
  private readonly speedButtons: HTMLButtonElement[] = [];
  private readonly trafficButtons: HTMLButtonElement[] = [];

  private readonly buildingRoot: HTMLElement;
  private readonly copGrid: HTMLElement;
  private readonly kpiTrips: HTMLElement;
  private readonly kpiCalls: HTMLElement;
  private readonly kpiAvgWait: HTMLElement;
  private readonly kpiFloors: HTMLElement;
  private readonly simClock: HTMLElement;
  private readonly logList: HTMLElement;

  private floorRefs: FloorDomRefs[] = [];
  private shaftRefs: ShaftDomRefs[] = [];
  private copRefs: CopDomRefs[] = [];

  private lastTopLogId = -1;
  private lastLogCount = -1;
  private lastTripsText = '';
  private lastCallsText = '';
  private lastWaitText = '';
  private lastFloorsText = '';
  private lastClockText = '';
  private lastPaused: boolean | null = null;
  private lastSpeed: number | null = null;
  private lastTraffic: TrafficMode | null = null;
  private lastSoundEnabled: boolean | null = null;

  constructor(sim: ElevatorSimulation, sound: SoundController) {
    this.sim = sim;
    this.sound = sound;

    this.specPill = this.requireEl('spec-pill');
    this.pauseBtn = this.requireEl('btn-pause') as HTMLButtonElement;
    this.pauseIconPlay = this.requireEl('icon-play') as unknown as SVGElement;
    this.pauseIconPause = this.requireEl('icon-pause') as unknown as SVGElement;
    this.pauseLabel = this.requireEl('pause-label');
    this.soundBtn = this.requireEl('btn-sound') as HTMLButtonElement;
    this.soundLabel = this.requireEl('sound-label');
    this.soundIconOn = this.requireEl('icon-sound-on') as unknown as SVGElement;
    this.soundIconOff = this.requireEl('icon-sound-off') as unknown as SVGElement;
    this.resetBtn = this.requireEl('btn-reset') as HTMLButtonElement;

    this.buildingRoot = this.requireEl('building-root');
    this.copGrid = this.requireEl('cop-grid');
    this.kpiTrips = this.requireEl('kpi-trips');
    this.kpiCalls = this.requireEl('kpi-calls');
    this.kpiAvgWait = this.requireEl('kpi-avg-wait');
    this.kpiFloors = this.requireEl('kpi-floors');
    this.simClock = this.requireEl('sim-clock');
    this.logList = this.requireEl('dispatch-log');

    this.applyDimensions();
    this.buildTopbarControls();
    this.buildBuilding();
    this.buildCopGrid();
    this.bindGlobalEvents();
    this.render();
  }

  private requireEl(id: string): HTMLElement {
    const el = document.getElementById(id);
    if (!el) {
      throw new Error(`Required element #${id} not found in DOM`);
    }
    return el;
  }

  private applyDimensions(): void {
    const root = document.documentElement;
    root.style.setProperty('--floor-count', String(this.sim.floorCount));
    root.style.setProperty('--elevator-count', String(this.sim.elevatorCount));
    this.specPill.textContent = `${this.sim.floorCount}F · ${this.sim.elevatorCount}C · LOOK DISPATCH`;
  }

  private buildTopbarControls(): void {
    const speedGroup = this.requireEl('speed-group');
    speedGroup.innerHTML = '';
    for (const s of SIM_CONFIG.SPEED_OPTIONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'seg-btn';
      btn.dataset.speed = String(s);
      btn.textContent = `${s}×`;
      btn.addEventListener('click', () => {
        this.sim.setSpeed(s);
        this.renderControls();
      });
      speedGroup.appendChild(btn);
      this.speedButtons.push(btn);
    }

    const trafficGroup = this.requireEl('traffic-group');
    trafficGroup.innerHTML = '';
    const modes: Array<{ mode: TrafficMode; label: string }> = [
      { mode: 'OFF', label: 'Manual' },
      { mode: 'LIGHT', label: 'Light' },
      { mode: 'RUSH', label: 'Rush' },
    ];
    for (const item of modes) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'seg-btn';
      btn.dataset.traffic = item.mode;
      btn.textContent = item.label;
      btn.addEventListener('click', () => {
        this.sim.setTrafficMode(item.mode);
        this.renderControls();
      });
      trafficGroup.appendChild(btn);
      this.trafficButtons.push(btn);
    }

    this.pauseBtn.addEventListener('click', () => {
      this.sim.setPaused(!this.sim.paused);
      this.renderControls();
    });

    this.soundBtn.addEventListener('click', () => {
      this.sound.toggle();
      this.renderControls();
    });

    this.resetBtn.addEventListener('click', () => {
      this.sim.reset();
      this.lastTopLogId = -1;
      this.lastLogCount = -1;
      this.render();
    });
  }

  private buildBuilding(): void {
    this.buildingRoot.innerHTML = '';
    this.floorRefs = new Array(this.sim.floorCount);
    this.shaftRefs = new Array(this.sim.elevatorCount);

    // Header row: Landing label + shaft telemetry headers.
    const header = document.createElement('div');
    header.className = 'building-header';

    const landingHeader = document.createElement('div');
    landingHeader.className = 'landing-header';
    landingHeader.innerHTML = '<span>FLOOR</span><span>CALLS</span>';
    header.appendChild(landingHeader);

    for (let e = 0; e < this.sim.elevatorCount; e++) {
      const sh = document.createElement('div');
      sh.className = 'shaft-header';

      const topRow = document.createElement('div');
      topRow.className = 'shaft-header-top';
      const carLabel = document.createElement('span');
      carLabel.className = 'shaft-car-id';
      carLabel.textContent = `E${e}`;
      const phase = document.createElement('span');
      phase.className = 'phase-pill phase-idle';
      phase.textContent = 'IDLE';
      topRow.append(carLabel, phase);

      const led = document.createElement('div');
      led.className = 'shaft-led';
      const floorLed = document.createElement('span');
      floorLed.className = 'led-floor';
      floorLed.textContent = 'F0';
      const dirLed = document.createElement('span');
      dirLed.className = 'led-dir dir-idle';
      dirLed.textContent = '—';
      led.append(floorLed, dirLed);

      sh.append(topRow, led);
      header.appendChild(sh);

      this.shaftRefs[e] = {
        headerLedFloor: floorLed,
        headerDir: dirLed,
        headerPhase: phase,
        track: document.createElement('div'),
        cable: document.createElement('div'),
        carWrapper: document.createElement('div'),
        carInterior: document.createElement('div'),
        carTarget: document.createElement('span'),
        carPax: document.createElement('span'),
        doorLeft: document.createElement('div'),
        doorRight: document.createElement('div'),
        floorCells: new Array(this.sim.floorCount),
        lastFloorText: '',
        lastDir: 'IDLE',
        lastPhase: 'IDLE',
        lastTargetText: '',
        lastPaxText: '',
        lastArrivalFlash: -1,
        lastGlowing: false,
        lastMovingState: '',
        lastActiveFloorCell: -1,
      };
    }

    // Body grid: Floors column + vertical elevator shafts.
    const body = document.createElement('div');
    body.className = 'building-body';

    const floorsCol = document.createElement('div');
    floorsCol.className = 'floors-column';

    for (let f = this.sim.floorCount - 1; f >= 0; f--) {
      const row = document.createElement('div');
      row.className = 'floor-row';
      row.dataset.floor = String(f);
      if (f === 0) row.classList.add('floor-ground');

      const badge = document.createElement('div');
      badge.className = 'floor-badge';
      const num = document.createElement('span');
      num.className = 'floor-num';
      num.textContent = String(f);
      badge.appendChild(num);
      if (f === 0) {
        const g = document.createElement('span');
        g.className = 'floor-ground-tag';
        g.textContent = 'G';
        badge.appendChild(g);
      }

      const waitBadge = document.createElement('span');
      waitBadge.className = 'floor-wait-badge';
      waitBadge.hidden = true;
      badge.appendChild(waitBadge);

      const controls = document.createElement('div');
      controls.className = 'hall-controls';

      let upBtn: HTMLButtonElement | null = null;
      let upTag: HTMLElement | null = null;
      if (f < this.sim.floorCount - 1) {
        const pair = document.createElement('div');
        pair.className = 'hall-btn-pair';
        upBtn = document.createElement('button');
        upBtn.type = 'button';
        upBtn.className = 'hall-btn hall-up';
        upBtn.dataset.floor = String(f);
        upBtn.dataset.dir = 'UP';
        upBtn.setAttribute('aria-label', `Call elevator up from floor ${f}`);
        upBtn.textContent = '▲';
        upBtn.addEventListener('click', () => {
          this.sim.requestHallCall(f, 'UP');
          this.render();
        });
        upTag = document.createElement('span');
        upTag.className = 'assign-tag assign-up';
        upTag.hidden = true;
        pair.append(upBtn, upTag);
        controls.appendChild(pair);
      } else {
        const spacer = document.createElement('div');
        spacer.className = 'hall-btn-spacer';
        controls.appendChild(spacer);
      }

      let downBtn: HTMLButtonElement | null = null;
      let downTag: HTMLElement | null = null;
      if (f > 0) {
        const pair = document.createElement('div');
        pair.className = 'hall-btn-pair';
        downBtn = document.createElement('button');
        downBtn.type = 'button';
        downBtn.className = 'hall-btn hall-down';
        downBtn.dataset.floor = String(f);
        downBtn.dataset.dir = 'DOWN';
        downBtn.setAttribute('aria-label', `Call elevator down from floor ${f}`);
        downBtn.textContent = '▼';
        downBtn.addEventListener('click', () => {
          this.sim.requestHallCall(f, 'DOWN');
          this.render();
        });
        downTag = document.createElement('span');
        downTag.className = 'assign-tag assign-down';
        downTag.hidden = true;
        pair.append(downBtn, downTag);
        controls.appendChild(pair);
      } else {
        const spacer = document.createElement('div');
        spacer.className = 'hall-btn-spacer';
        controls.appendChild(spacer);
      }

      row.append(badge, controls);
      floorsCol.appendChild(row);

      this.floorRefs[f] = {
        row,
        upBtn,
        downBtn,
        upTag,
        downTag,
        waitBadge,
        lastUpActive: false,
        lastDownActive: false,
        lastUpTag: '',
        lastDownTag: '',
        lastWaitText: '',
      };
    }

    body.appendChild(floorsCol);

    // Shaft tracks
    for (let e = 0; e < this.sim.elevatorCount; e++) {
      const ref = this.shaftRefs[e];
      const track = ref.track;
      track.className = 'shaft-track';
      track.dataset.elevator = String(e);

      const rails = document.createElement('div');
      rails.className = 'shaft-rails';
      track.appendChild(rails);

      const cable = ref.cable;
      cable.className = 'hoist-cable';
      track.appendChild(cable);

      const cellsContainer = document.createElement('div');
      cellsContainer.className = 'shaft-cells';
      for (let f = this.sim.floorCount - 1; f >= 0; f--) {
        const cell = document.createElement('div');
        cell.className = 'shaft-floor-cell';
        if (f === 0) cell.classList.add('cell-ground');
        const lantern = document.createElement('div');
        lantern.className = 'arrival-lantern';
        cell.appendChild(lantern);
        cellsContainer.appendChild(cell);
        ref.floorCells[f] = cell;
      }
      track.appendChild(cellsContainer);

      // Elevator car wrapper (GPU translated along Y using exact % of its own 1-floor height)
      const carWrapper = ref.carWrapper;
      carWrapper.className = 'elevator-car-wrapper';
      carWrapper.dataset.elevator = String(e);
      carWrapper.title = `Car ${e} — click to highlight its control panel`;
      carWrapper.addEventListener('click', () => this.highlightCopCard(e));

      const shackle = document.createElement('div');
      shackle.className = 'car-shackle';

      const carBody = document.createElement('div');
      carBody.className = 'elevator-car';

      const doorway = document.createElement('div');
      doorway.className = 'car-doorway';

      const interior = ref.carInterior;
      interior.className = 'car-interior';
      const carTag = document.createElement('span');
      carTag.className = 'car-id-tag';
      carTag.textContent = `E${e}`;
      const carTarget = ref.carTarget;
      carTarget.className = 'car-target-tag';
      const carPax = ref.carPax;
      carPax.className = 'car-pax-tag';
      carPax.hidden = true;
      interior.append(carTag, carTarget, carPax);

      const doorLeft = ref.doorLeft;
      doorLeft.className = 'car-door door-left';
      const doorRight = ref.doorRight;
      doorRight.className = 'car-door door-right';

      doorway.append(interior, doorLeft, doorRight);
      carBody.appendChild(doorway);
      carWrapper.append(shackle, carBody);
      track.appendChild(carWrapper);

      body.appendChild(track);
    }

    this.buildingRoot.append(header, body);
  }

  private buildCopGrid(): void {
    this.copGrid.innerHTML = '';
    this.copRefs = [];

    for (let e = 0; e < this.sim.elevatorCount; e++) {
      const card = document.createElement('article');
      card.className = 'cop-card';
      card.dataset.elevator = String(e);

      const head = document.createElement('div');
      head.className = 'cop-header';

      const titleWrap = document.createElement('div');
      titleWrap.className = 'cop-title-wrap';
      const title = document.createElement('span');
      title.className = 'cop-title';
      title.textContent = `CAR ${e}`;
      const phaseBadge = document.createElement('span');
      phaseBadge.className = 'phase-pill phase-idle';
      phaseBadge.textContent = 'IDLE';
      titleWrap.append(title, phaseBadge);

      const led = document.createElement('div');
      led.className = 'cop-led';
      const ledFloor = document.createElement('span');
      ledFloor.className = 'led-floor';
      ledFloor.textContent = 'F0';
      const ledDir = document.createElement('span');
      ledDir.className = 'led-dir dir-idle';
      ledDir.textContent = '—';
      led.append(ledFloor, ledDir);

      head.append(titleWrap, led);

      const btnGrid = document.createElement('div');
      btnGrid.className = 'cop-floor-grid';

      const floorBtns: HTMLButtonElement[] = [];
      for (let f = 0; f < this.sim.floorCount; f++) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'cop-floor-btn';
        btn.dataset.elevator = String(e);
        btn.dataset.floor = String(f);
        btn.setAttribute('aria-label', `Send Car ${e} to floor ${f}`);
        btn.textContent = String(f);
        btn.addEventListener('click', () => {
          this.sim.requestCarCall(e, f);
          this.render();
        });
        btnGrid.appendChild(btn);
        floorBtns.push(btn);
      }

      const footer = document.createElement('div');
      footer.className = 'cop-footer';

      const doorBtns = document.createElement('div');
      doorBtns.className = 'cop-door-btns';

      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'cop-door-btn';
      openBtn.textContent = '◄|►';
      openBtn.title = 'Open / Hold Doors';
      openBtn.setAttribute('aria-label', `Open doors for Car ${e}`);
      openBtn.addEventListener('click', () => {
        this.sim.openDoors(e);
        this.render();
      });

      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'cop-door-btn';
      closeBtn.textContent = '►|◄';
      closeBtn.title = 'Close Doors';
      closeBtn.setAttribute('aria-label', `Close doors for Car ${e}`);
      closeBtn.disabled = true;
      closeBtn.addEventListener('click', () => {
        this.sim.closeDoors(e);
        this.render();
      });

      doorBtns.append(openBtn, closeBtn);

      const nextStop = document.createElement('span');
      nextStop.className = 'cop-next-stop';
      nextStop.textContent = 'NEXT —';

      footer.append(doorBtns, nextStop);

      card.append(head, btnGrid, footer);
      this.copGrid.appendChild(card);

      this.copRefs.push({
        card,
        ledFloor,
        ledDir,
        phaseBadge,
        nextStop,
        floorBtns,
        openBtn,
        closeBtn,
        highlightTimer: null,
        lastFloorText: '',
        lastDir: 'IDLE',
        lastPhase: 'IDLE',
        lastNextText: '',
        lastCurrentFloor: -1,
        lastActiveMask: new Array<boolean>(this.sim.floorCount).fill(false),
        lastOpenDisabled: false,
        lastCloseDisabled: true,
      });
    }
  }

  private bindGlobalEvents(): void {
    window.addEventListener('keydown', (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName ?? '';
      if (tag === 'BUTTON' || tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') {
        return;
      }

      if (event.code === 'Space') {
        event.preventDefault();
        this.sim.setPaused(!this.sim.paused);
        this.renderControls();
      } else if (event.key === 'r' && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        this.sim.reset();
        this.lastTopLogId = -1;
        this.lastLogCount = -1;
        this.render();
      }
    });
  }

  private highlightCopCard(elevatorId: number): void {
    const ref = this.copRefs[elevatorId];
    if (!ref) return;
    if (ref.highlightTimer !== null) {
      window.clearTimeout(ref.highlightTimer);
    }
    ref.card.classList.remove('cop-highlight');
    void ref.card.offsetWidth; // restart pulse animation cleanly
    ref.card.classList.add('cop-highlight');
    ref.card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    ref.highlightTimer = window.setTimeout(() => {
      ref.card.classList.remove('cop-highlight');
      ref.highlightTimer = null;
    }, 1250);
  }

  render(): void {
    const passengerCounts = this.sim.getPassengerCounts();
    this.renderControls();
    this.renderFloors(passengerCounts.waitingByFloor);
    this.renderElevators(passengerCounts.ridingByCar);
    this.renderTelemetry();
    this.renderLog();
  }

  private renderControls(): void {
    if (this.lastPaused !== this.sim.paused) {
      this.lastPaused = this.sim.paused;
      this.pauseBtn.classList.toggle('is-paused', this.sim.paused);
      this.pauseLabel.textContent = this.sim.paused ? 'Resume' : 'Pause';
      this.pauseIconPlay.style.display = this.sim.paused ? 'block' : 'none';
      this.pauseIconPause.style.display = this.sim.paused ? 'none' : 'block';
    }

    if (this.lastSpeed !== this.sim.speed) {
      this.lastSpeed = this.sim.speed;
      for (const btn of this.speedButtons) {
        btn.classList.toggle('is-active', Number(btn.dataset.speed) === this.sim.speed);
      }
    }

    if (this.lastTraffic !== this.sim.trafficMode) {
      this.lastTraffic = this.sim.trafficMode;
      for (const btn of this.trafficButtons) {
        btn.classList.toggle('is-active', btn.dataset.traffic === this.sim.trafficMode);
      }
    }

    const soundEnabled = this.sound.isEnabled();
    if (this.lastSoundEnabled !== soundEnabled) {
      this.lastSoundEnabled = soundEnabled;
      this.soundBtn.classList.toggle('is-active', soundEnabled);
      this.soundLabel.textContent = soundEnabled ? 'Chime' : 'Muted';
      this.soundIconOn.style.display = soundEnabled ? 'block' : 'none';
      this.soundIconOff.style.display = soundEnabled ? 'none' : 'block';
    }
  }

  private renderFloors(waitingByFloor: number[]): void {
    for (let f = 0; f < this.sim.floorCount; f++) {
      const ref = this.floorRefs[f];
      const upCall = this.sim.hallCalls.get(hallCallKey(f, 'UP'));
      const downCall = this.sim.hallCalls.get(hallCallKey(f, 'DOWN'));

      if (ref.upBtn && ref.upTag) {
        const active = Boolean(upCall);
        if (active !== ref.lastUpActive) {
          ref.lastUpActive = active;
          ref.upBtn.classList.toggle('is-active', active);
        }
        const tag =
          upCall && upCall.assignedElevatorId !== null
            ? `E${upCall.assignedElevatorId}`
            : '';
        if (tag !== ref.lastUpTag) {
          ref.lastUpTag = tag;
          ref.upTag.textContent = tag;
          ref.upTag.hidden = tag === '';
        }
      }

      if (ref.downBtn && ref.downTag) {
        const active = Boolean(downCall);
        if (active !== ref.lastDownActive) {
          ref.lastDownActive = active;
          ref.downBtn.classList.toggle('is-active', active);
        }
        const tag =
          downCall && downCall.assignedElevatorId !== null
            ? `E${downCall.assignedElevatorId}`
            : '';
        if (tag !== ref.lastDownTag) {
          ref.lastDownTag = tag;
          ref.downTag.textContent = tag;
          ref.downTag.hidden = tag === '';
        }
      }

      const waitCount = waitingByFloor[f] ?? 0;
      const waitText = waitCount > 0 ? `${waitCount}` : '';
      if (waitText !== ref.lastWaitText) {
        ref.lastWaitText = waitText;
        ref.waitBadge.textContent = waitText;
        ref.waitBadge.hidden = waitCount === 0;
      }
    }
  }

  private renderElevators(ridingByCar: number[]): void {
    const floorCount = this.sim.floorCount;
    const nowSim = this.sim.simTime;

    for (let e = 0; e < this.sim.elevatorCount; e++) {
      const el = this.sim.elevators[e];
      const shaft = this.shaftRefs[e];
      const cop = this.copRefs[e];

      // Smooth GPU-composited motion transforms
      shaft.carWrapper.style.transform = `translate3d(0, -${el.position * 100}%, 0)`;

      const cablePct = Math.max(0, ((floorCount - 1 - el.position) / floorCount) * 100);
      shaft.cable.style.height = `${cablePct}%`;

      const slide = el.doorProgress * 94;
      shaft.doorLeft.style.transform = `translate3d(-${slide}%, 0, 0)`;
      shaft.doorRight.style.transform = `translate3d(${slide}%, 0, 0)`;

      const isGlowing = el.doorProgress > 0.05;
      if (isGlowing !== shaft.lastGlowing) {
        shaft.lastGlowing = isGlowing;
        shaft.carInterior.classList.toggle('is-lit', isGlowing);
      }

      const movingState =
        el.phase === 'MOVING'
          ? el.direction === 'UP'
            ? 'moving-up'
            : 'moving-down'
          : el.phase === 'IDLE'
            ? 'idle'
            : 'doors';
      if (movingState !== shaft.lastMovingState) {
        shaft.lastMovingState = movingState;
        shaft.carWrapper.dataset.state = movingState;
      }

      // Highlight shaft floor cell with arrival lantern pulse briefly on arrival
      const arrivalActive =
        nowSim - el.lastArrivalSimTime < 1.8 && el.phase !== 'MOVING';
      const activeCellFloor = arrivalActive ? el.currentFloor : -1;
      if (activeCellFloor !== shaft.lastActiveFloorCell) {
        if (shaft.lastActiveFloorCell >= 0) {
          shaft.floorCells[shaft.lastActiveFloorCell].classList.remove(
            'is-arrived',
            'arrived-up',
            'arrived-down',
          );
        }
        shaft.lastActiveFloorCell = activeCellFloor;
        if (activeCellFloor >= 0) {
          const cell = shaft.floorCells[activeCellFloor];
          cell.classList.add('is-arrived');
          if (el.arrivalDirection === 'UP') cell.classList.add('arrived-up');
          if (el.arrivalDirection === 'DOWN') cell.classList.add('arrived-down');
        }
      }

      // Car interior target + riding count tags
      const targetText = el.targetFloor !== null ? `→${el.targetFloor}` : '';
      if (targetText !== shaft.lastTargetText) {
        shaft.lastTargetText = targetText;
        shaft.carTarget.textContent = targetText;
      }

      const pax = ridingByCar[e] ?? 0;
      const paxText = pax > 0 ? `${pax}p` : '';
      if (paxText !== shaft.lastPaxText) {
        shaft.lastPaxText = paxText;
        shaft.carPax.textContent = paxText;
        shaft.carPax.hidden = pax === 0;
      }

      // Discrete header + COP LED readouts
      const floorText = `F${el.currentFloor}`;
      if (floorText !== shaft.lastFloorText) {
        shaft.lastFloorText = floorText;
        shaft.headerLedFloor.textContent = floorText;
      }
      if (floorText !== cop.lastFloorText) {
        cop.lastFloorText = floorText;
        cop.ledFloor.textContent = floorText;
      }

      if (el.direction !== shaft.lastDir) {
        shaft.lastDir = el.direction;
        shaft.headerDir.textContent = directionArrow(el.direction);
        shaft.headerDir.className = `led-dir dir-${el.direction.toLowerCase()}`;
      }
      if (el.direction !== cop.lastDir) {
        cop.lastDir = el.direction;
        cop.ledDir.textContent = directionArrow(el.direction);
        cop.ledDir.className = `led-dir dir-${el.direction.toLowerCase()}`;
      }

      if (el.phase !== shaft.lastPhase) {
        shaft.lastPhase = el.phase;
        shaft.headerPhase.textContent = phaseLabel(el.phase);
        shaft.headerPhase.className = `phase-pill phase-${el.phase.toLowerCase()}`;
      }
      if (el.phase !== cop.lastPhase) {
        cop.lastPhase = el.phase;
        cop.phaseBadge.textContent = phaseLabel(el.phase);
        cop.phaseBadge.className = `phase-pill phase-${el.phase.toLowerCase()}`;
      }

      const nextText =
        el.targetFloor !== null ? `NEXT F${el.targetFloor}` : 'NEXT —';
      if (nextText !== cop.lastNextText) {
        cop.lastNextText = nextText;
        cop.nextStop.textContent = nextText;
      }

      if (el.currentFloor !== cop.lastCurrentFloor) {
        if (cop.lastCurrentFloor >= 0) {
          cop.floorBtns[cop.lastCurrentFloor].classList.remove('is-current');
        }
        cop.lastCurrentFloor = el.currentFloor;
        cop.floorBtns[el.currentFloor].classList.add('is-current');
      }

      for (let f = 0; f < floorCount; f++) {
        const active = el.carCalls.has(f);
        if (active !== cop.lastActiveMask[f]) {
          cop.lastActiveMask[f] = active;
          cop.floorBtns[f].classList.toggle('is-active', active);
        }
      }

      const openDisabled = el.phase === 'MOVING';
      if (openDisabled !== cop.lastOpenDisabled) {
        cop.lastOpenDisabled = openDisabled;
        cop.openBtn.disabled = openDisabled;
      }

      const closeDisabled = el.phase !== 'OPEN';
      if (closeDisabled !== cop.lastCloseDisabled) {
        cop.lastCloseDisabled = closeDisabled;
        cop.closeBtn.disabled = closeDisabled;
      }
    }
  }

  private renderTelemetry(): void {
    const snap = this.sim.getTelemetry();

    const tripsText = String(snap.tripsCompleted);
    if (tripsText !== this.lastTripsText) {
      this.lastTripsText = tripsText;
      this.kpiTrips.textContent = tripsText;
    }

    const callsText = String(snap.activeHallCalls + snap.activeCarCalls);
    if (callsText !== this.lastCallsText) {
      this.lastCallsText = callsText;
      this.kpiCalls.textContent = callsText;
    }

    const waitText = formatWait(snap.avgWaitTime);
    if (waitText !== this.lastWaitText) {
      this.lastWaitText = waitText;
      this.kpiAvgWait.textContent = waitText;
    }

    const floorsText = snap.totalFloorsTraveled.toFixed(1);
    if (floorsText !== this.lastFloorsText) {
      this.lastFloorsText = floorsText;
      this.kpiFloors.textContent = floorsText;
    }

    const clockText = formatSimTime(snap.simTime);
    if (clockText !== this.lastClockText) {
      this.lastClockText = clockText;
      this.simClock.textContent = clockText;
    }
  }

  private renderLog(): void {
    const logs = this.sim.logs;
    const topId = logs.length > 0 ? logs[0].id : 0;
    if (topId === this.lastTopLogId && logs.length === this.lastLogCount) {
      return;
    }
    this.lastTopLogId = topId;
    this.lastLogCount = logs.length;

    const frag = document.createDocumentFragment();
    const visibleCount = Math.min(logs.length, 24);
    for (let i = 0; i < visibleCount; i++) {
      const entry = logs[i];
      const li = document.createElement('li');
      li.className = `log-item log-${entry.type.toLowerCase()}`;

      const time = document.createElement('span');
      time.className = 'log-time';
      time.textContent = formatSimTime(entry.simTime);

      const tag = document.createElement('span');
      tag.className = 'log-tag';
      tag.textContent = entry.type;

      const msg = document.createElement('span');
      msg.className = 'log-msg';
      msg.textContent = entry.message;

      li.append(time, tag, msg);
      frag.appendChild(li);
    }

    this.logList.innerHTML = '';
    this.logList.appendChild(frag);
  }
}
