import { Building } from './Building.ts';
import { SPEED_OPTIONS, type SpeedMultiplier } from './constants.ts';
import type { BuildingSnapshot, Direction, ElevatorSnapshot, HallDirection } from './types.ts';

function formatDirection(dir: Direction): string {
  if (dir === 'up') return '▲';
  if (dir === 'down') return '▼';
  return '—';
}

interface FloorRowRefs {
  upBtn: HTMLButtonElement | null;
  downBtn: HTMLButtonElement | null;
}

interface ElevatorCarRefs {
  carEl: HTMLDivElement;
  doorLeftEl: HTMLDivElement;
  doorRightEl: HTMLDivElement;
  floorEl: HTMLSpanElement;
  dirEl: HTMLSpanElement;
  doorStateEl: HTMLSpanElement;
  shaftHeaderFloorEl: HTMLSpanElement;
  shaftHeaderDirEl: HTMLSpanElement;
}

interface ElevatorCardRefs {
  cardEl: HTMLElement;
  stateBadgeEl: HTMLSpanElement;
  floorEl: HTMLSpanElement;
  dirEl: HTMLSpanElement;
  doorStateEl: HTMLSpanElement;
  queueEl: HTMLDivElement;
  cabinButtons: Map<number, HTMLButtonElement>;
  lastQueueKey: string;
}

/**
 * Manages DOM creation, event delegation, and 60fps state rendering for the Elevator Simulator.
 */
export class UIController {
  private readonly building: Building;

  // Top controls & metrics
  private readonly pauseBtn: HTMLButtonElement;
  private readonly resetBtn: HTMLButtonElement;
  private readonly statusPillEl: HTMLSpanElement;
  private readonly speedButtons = new Map<SpeedMultiplier, HTMLButtonElement>();
  private readonly metricTripsEl: HTMLElement;
  private readonly metricAvgWaitEl: HTMLElement;
  private readonly metricSimTimeEl: HTMLElement;
  private readonly metricPendingEl: HTMLElement;

  // Building & panel containers
  private readonly buildingGridEl: HTMLElement;
  private readonly elevatorCardsEl: HTMLElement;
  private readonly subtitleEl: HTMLElement | null;

  // Cached element refs for fast frame updates
  private readonly floorRows = new Map<number, FloorRowRefs>();
  private readonly elevatorCars = new Map<number, ElevatorCarRefs>();
  private readonly elevatorCards = new Map<number, ElevatorCardRefs>();

  constructor(building: Building) {
    this.building = building;

    this.pauseBtn = this.requireElement<HTMLButtonElement>('#btn-pause');
    this.resetBtn = this.requireElement<HTMLButtonElement>('#btn-reset');
    this.statusPillEl = this.requireElement<HTMLSpanElement>('#sim-status-pill');
    this.metricTripsEl = this.requireElement<HTMLElement>('#metric-trips');
    this.metricAvgWaitEl = this.requireElement<HTMLElement>('#metric-avg-wait');
    this.metricSimTimeEl = this.requireElement<HTMLElement>('#metric-sim-time');
    this.metricPendingEl = this.requireElement<HTMLElement>('#metric-pending-calls');
    this.buildingGridEl = this.requireElement<HTMLElement>('#building-grid');
    this.elevatorCardsEl = this.requireElement<HTMLElement>('#elevator-cards');
    this.subtitleEl = document.querySelector<HTMLElement>('#app-subtitle');

    this.buildSpeedControls();
    this.buildBuildingDOM();
    this.buildElevatorCardsDOM();
    this.bindGlobalControls();

    // Render initial snapshot immediately
    this.render(this.building.getSnapshot());
  }

  private requireElement<T extends Element>(selector: string): T {
    const el = document.querySelector<T>(selector);
    if (!el) {
      throw new Error(`Required DOM element not found: ${selector}`);
    }
    return el;
  }

  private buildSpeedControls(): void {
    const container = this.requireElement<HTMLElement>('#speed-controls');
    container.innerHTML = '';

    for (const speed of SPEED_OPTIONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'speed-btn';
      btn.dataset.speed = String(speed);
      btn.textContent = `${speed}x`;
      btn.setAttribute('aria-label', `Simulation speed ${speed}x`);
      btn.addEventListener('click', () => {
        this.building.setSpeed(speed);
        this.render(this.building.getSnapshot());
      });
      container.appendChild(btn);
      this.speedButtons.set(speed, btn);
    }
  }

  private bindGlobalControls(): void {
    this.pauseBtn.addEventListener('click', () => {
      this.building.togglePause();
      this.render(this.building.getSnapshot());
    });

    this.resetBtn.addEventListener('click', () => {
      this.building.reset();
      this.render(this.building.getSnapshot());
    });
  }

  private buildBuildingDOM(): void {
    const { numFloors, numElevators } = this.building.config;

    if (this.subtitleEl) {
      this.subtitleEl.textContent = `SCAN / LOOK Scheduler · ${numFloors} Floors · ${numElevators} Elevators`;
    }

    this.buildingGridEl.innerHTML = '';
    this.buildingGridEl.style.setProperty('--num-floors', String(numFloors));
    this.buildingGridEl.style.setProperty('--num-elevators', String(numElevators));

    // Left column: Floor labels + Up/Down hall call buttons (top floor N-1 down to 0)
    const hallCol = document.createElement('div');
    hallCol.className = 'hall-column';

    const hallHeader = document.createElement('div');
    hallHeader.className = 'shaft-header hall-header';
    hallHeader.textContent = 'Floors & Hall Calls';
    hallCol.appendChild(hallHeader);

    const floorList = document.createElement('div');
    floorList.className = 'hall-rows';

    for (let floorNum = numFloors - 1; floorNum >= 0; floorNum--) {
      const floorModel = this.building.floors[floorNum];
      const row = document.createElement('div');
      row.className = 'hall-row';
      row.dataset.floor = String(floorNum);

      const labelWrap = document.createElement('div');
      labelWrap.className = 'floor-label-wrap';

      const floorNumEl = document.createElement('span');
      floorNumEl.className = 'floor-number';
      floorNumEl.textContent = `F${floorNum}`;
      labelWrap.appendChild(floorNumEl);

      if (floorNum === 0) {
        const tag = document.createElement('span');
        tag.className = 'floor-tag';
        tag.textContent = 'GND';
        labelWrap.appendChild(tag);
      } else if (floorNum === numFloors - 1) {
        const tag = document.createElement('span');
        tag.className = 'floor-tag';
        tag.textContent = 'TOP';
        labelWrap.appendChild(tag);
      }

      row.appendChild(labelWrap);

      const btnGroup = document.createElement('div');
      btnGroup.className = 'hall-btn-group';

      let upBtn: HTMLButtonElement | null = null;
      let downBtn: HTMLButtonElement | null = null;

      if (floorModel.hasUpButton) {
        upBtn = this.createHallButton(floorNum, 'up');
        btnGroup.appendChild(upBtn);
      } else {
        const spacer = document.createElement('span');
        spacer.className = 'hall-btn-spacer';
        spacer.setAttribute('aria-hidden', 'true');
        btnGroup.appendChild(spacer);
      }

      if (floorModel.hasDownButton) {
        downBtn = this.createHallButton(floorNum, 'down');
        btnGroup.appendChild(downBtn);
      } else {
        const spacer = document.createElement('span');
        spacer.className = 'hall-btn-spacer';
        spacer.setAttribute('aria-hidden', 'true');
        btnGroup.appendChild(spacer);
      }

      row.appendChild(btnGroup);
      floorList.appendChild(row);
      this.floorRows.set(floorNum, { upBtn, downBtn });
    }

    hallCol.appendChild(floorList);
    this.buildingGridEl.appendChild(hallCol);

    // Shaft columns for each elevator 0 .. M-1
    const shaftsWrap = document.createElement('div');
    shaftsWrap.className = 'shafts-container';

    for (let id = 0; id < numElevators; id++) {
      const shaftCol = document.createElement('div');
      shaftCol.className = 'shaft-column';
      shaftCol.dataset.elevatorId = String(id);

      const header = document.createElement('div');
      header.className = 'shaft-header';

      const titleEl = document.createElement('span');
      titleEl.className = 'shaft-title';
      titleEl.textContent = `E${id}`;

      const readout = document.createElement('span');
      readout.className = 'shaft-led';

      const headerFloorEl = document.createElement('span');
      headerFloorEl.className = 'shaft-led-floor';
      headerFloorEl.textContent = '0';

      const headerDirEl = document.createElement('span');
      headerDirEl.className = 'shaft-led-dir';
      headerDirEl.textContent = '—';

      readout.append(headerFloorEl, headerDirEl);
      header.append(titleEl, readout);
      shaftCol.appendChild(header);

      const track = document.createElement('div');
      track.className = 'shaft-track';

      // Background floor levels
      const bgLines = document.createElement('div');
      bgLines.className = 'shaft-levels';
      for (let floorNum = numFloors - 1; floorNum >= 0; floorNum--) {
        const level = document.createElement('div');
        level.className = 'shaft-level';
        level.dataset.floor = String(floorNum);
        const watermark = document.createElement('span');
        watermark.className = 'shaft-level-mark';
        watermark.textContent = String(floorNum);
        level.appendChild(watermark);
        bgLines.appendChild(level);
      }
      track.appendChild(bgLines);

      // Elevator car
      const carEl = document.createElement('div');
      carEl.className = 'elevator-car state-idle';
      carEl.dataset.elevatorId = String(id);

      const carBody = document.createElement('div');
      carBody.className = 'car-body';

      // Illuminated cabin interior behind doors
      const interior = document.createElement('div');
      interior.className = 'car-interior';

      // Sliding split doors
      const doorFrame = document.createElement('div');
      doorFrame.className = 'car-doors';

      const doorLeftEl = document.createElement('div');
      doorLeftEl.className = 'car-door car-door-left';

      const doorRightEl = document.createElement('div');
      doorRightEl.className = 'car-door car-door-right';

      doorFrame.append(doorLeftEl, doorRightEl);

      // Car HUD overlay
      const hud = document.createElement('div');
      hud.className = 'car-hud';

      const hudTop = document.createElement('div');
      hudTop.className = 'car-hud-top';

      const floorEl = document.createElement('span');
      floorEl.className = 'car-floor';
      floorEl.textContent = '0';

      const dirEl = document.createElement('span');
      dirEl.className = 'car-dir';
      dirEl.textContent = '—';

      hudTop.append(floorEl, dirEl);

      const doorStateEl = document.createElement('span');
      doorStateEl.className = 'car-door-state';
      doorStateEl.textContent = 'closed';

      hud.append(hudTop, doorStateEl);

      carBody.append(interior, doorFrame, hud);
      carEl.appendChild(carBody);
      track.appendChild(carEl);

      shaftCol.appendChild(track);
      shaftsWrap.appendChild(shaftCol);

      this.elevatorCars.set(id, {
        carEl,
        doorLeftEl,
        doorRightEl,
        floorEl,
        dirEl,
        doorStateEl,
        shaftHeaderFloorEl: headerFloorEl,
        shaftHeaderDirEl: headerDirEl,
      });
    }

    this.buildingGridEl.appendChild(shaftsWrap);
  }

  private createHallButton(floorNumber: number, direction: HallDirection): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `hall-btn hall-btn-${direction}`;
    btn.dataset.floor = String(floorNumber);
    btn.dataset.direction = direction;
    btn.textContent = direction === 'up' ? '▲' : '▼';
    btn.title = `Floor ${floorNumber} — Call ${direction === 'up' ? 'Up' : 'Down'}`;
    btn.setAttribute('aria-label', `Floor ${floorNumber} call ${direction}`);
    btn.setAttribute('aria-pressed', 'false');

    btn.addEventListener('click', () => {
      this.building.requestHallCall(floorNumber, direction);
      this.render(this.building.getSnapshot());
    });

    return btn;
  }

  private buildElevatorCardsDOM(): void {
    const { numFloors, numElevators } = this.building.config;
    this.elevatorCardsEl.innerHTML = '';

    for (let id = 0; id < numElevators; id++) {
      const card = document.createElement('section');
      card.className = 'elevator-card state-idle';
      card.dataset.elevatorId = String(id);
      card.setAttribute('aria-label', `Elevator ${id} controls and status`);

      // Header row
      const header = document.createElement('div');
      header.className = 'card-header';

      const title = document.createElement('h3');
      title.className = 'card-title';
      title.textContent = `Elevator ${id}`;

      const stateBadgeEl = document.createElement('span');
      stateBadgeEl.className = 'state-badge state-idle';
      stateBadgeEl.textContent = 'idle';

      header.append(title, stateBadgeEl);
      card.appendChild(header);

      // Telemetry strip: Floor, Direction, Doors
      const telemetry = document.createElement('div');
      telemetry.className = 'card-telemetry';

      const floorMetric = this.createTelemetryCell('Floor', '0', 'telemetry-floor');
      const dirMetric = this.createTelemetryCell('Direction', '—', 'telemetry-dir');
      const doorMetric = this.createTelemetryCell('Doors', 'closed', 'telemetry-door');

      telemetry.append(floorMetric.cell, dirMetric.cell, doorMetric.cell);
      card.appendChild(telemetry);

      // Pending stop queue row
      const queueRow = document.createElement('div');
      queueRow.className = 'card-queue-row';

      const queueLabel = document.createElement('span');
      queueLabel.className = 'queue-label';
      queueLabel.textContent = 'Pending Queue';

      const queueEl = document.createElement('div');
      queueEl.className = 'queue-pills';
      queueEl.innerHTML = '<span class="queue-empty">None</span>';

      queueRow.append(queueLabel, queueEl);
      card.appendChild(queueRow);

      // Interior cabin buttons
      const cabinSection = document.createElement('div');
      cabinSection.className = 'cabin-panel';

      const cabinLabel = document.createElement('div');
      cabinLabel.className = 'cabin-panel-label';
      cabinLabel.textContent = 'Cabin Destinations';
      cabinSection.appendChild(cabinLabel);

      const btnGrid = document.createElement('div');
      btnGrid.className = 'cabin-btn-grid';

      const cabinButtons = new Map<number, HTMLButtonElement>();
      for (let floorNum = 0; floorNum < numFloors; floorNum++) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'cabin-btn';
        btn.dataset.elevatorId = String(id);
        btn.dataset.floor = String(floorNum);
        btn.textContent = String(floorNum);
        btn.title = `Elevator ${id} — Go to Floor ${floorNum}`;
        btn.setAttribute('aria-label', `Elevator ${id} floor ${floorNum}`);
        btn.setAttribute('aria-pressed', 'false');

        btn.addEventListener('click', () => {
          this.building.pressCabinButton(id, floorNum);
          this.render(this.building.getSnapshot());
        });

        btnGrid.appendChild(btn);
        cabinButtons.set(floorNum, btn);
      }

      cabinSection.appendChild(btnGrid);
      card.appendChild(cabinSection);

      this.elevatorCardsEl.appendChild(card);

      this.elevatorCards.set(id, {
        cardEl: card,
        stateBadgeEl,
        floorEl: floorMetric.valueEl,
        dirEl: dirMetric.valueEl,
        doorStateEl: doorMetric.valueEl,
        queueEl,
        cabinButtons,
        lastQueueKey: '',
      });
    }
  }

  private createTelemetryCell(
    label: string,
    initialValue: string,
    valueClass: string,
  ): { cell: HTMLDivElement; valueEl: HTMLSpanElement } {
    const cell = document.createElement('div');
    cell.className = 'telemetry-cell';

    const labelEl = document.createElement('span');
    labelEl.className = 'telemetry-label';
    labelEl.textContent = label;

    const valueEl = document.createElement('span');
    valueEl.className = `telemetry-value ${valueClass}`;
    valueEl.textContent = initialValue;

    cell.append(labelEl, valueEl);
    return { cell, valueEl };
  }

  /**
   * Synchronizes the entire UI with the latest simulation snapshot.
   */
  render(snapshot: BuildingSnapshot): void {
    // 1. Controls & status pill
    this.pauseBtn.textContent = snapshot.paused ? 'Resume' : 'Pause';
    this.pauseBtn.classList.toggle('is-paused', snapshot.paused);
    this.pauseBtn.setAttribute('aria-pressed', String(snapshot.paused));

    this.statusPillEl.textContent = snapshot.paused ? 'PAUSED' : 'RUNNING';
    this.statusPillEl.classList.toggle('paused', snapshot.paused);

    for (const [speed, btn] of this.speedButtons.entries()) {
      const active = snapshot.speed === speed;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    }

    // 2. Aggregate metrics
    this.metricTripsEl.textContent = String(snapshot.metrics.completedTrips);
    this.metricAvgWaitEl.textContent = `${snapshot.metrics.averageWaitTimeSec.toFixed(2)}s`;
    this.metricSimTimeEl.textContent = `${(snapshot.metrics.simTimeMs / 1000).toFixed(1)}s`;
    this.metricPendingEl.textContent = String(snapshot.metrics.pendingHallCallCount);

    // 3. Floor hall call buttons
    for (const floorSnap of snapshot.floors) {
      const refs = this.floorRows.get(floorSnap.floor);
      if (!refs) continue;
      if (refs.upBtn) {
        refs.upBtn.classList.toggle('lit', floorSnap.upActive);
        refs.upBtn.setAttribute('aria-pressed', String(floorSnap.upActive));
      }
      if (refs.downBtn) {
        refs.downBtn.classList.toggle('lit', floorSnap.downActive);
        refs.downBtn.setAttribute('aria-pressed', String(floorSnap.downActive));
      }
    }

    // 4. Elevator cars & live status / cabin cards
    for (const elev of snapshot.elevators) {
      this.renderElevatorCar(elev, snapshot.config.numFloors);
      this.renderElevatorCard(elev);
    }
  }

  private renderElevatorCar(elev: ElevatorSnapshot, numFloors: number): void {
    const refs = this.elevatorCars.get(elev.id);
    if (!refs) return;

    const dirSymbol = formatDirection(elev.direction);
    const floorsFromTop = numFloors - 1 - elev.position;

    refs.carEl.style.setProperty('--floors-from-top', floorsFromTop.toFixed(5));
    refs.carEl.className = `elevator-car state-${elev.state} door-${elev.doorState}`;

    const openPct = (elev.doorProgress * 100).toFixed(2);
    refs.doorLeftEl.style.transform = `translateX(-${openPct}%)`;
    refs.doorRightEl.style.transform = `translateX(${openPct}%)`;

    refs.floorEl.textContent = String(elev.currentFloor);
    refs.dirEl.textContent = dirSymbol;
    refs.doorStateEl.textContent = elev.doorState;

    refs.shaftHeaderFloorEl.textContent = String(elev.currentFloor);
    refs.shaftHeaderDirEl.textContent = dirSymbol;
  }

  private renderElevatorCard(elev: ElevatorSnapshot): void {
    const refs = this.elevatorCards.get(elev.id);
    if (!refs) return;

    const dirSymbol = formatDirection(elev.direction);

    refs.cardEl.className = `elevator-card state-${elev.state}`;
    refs.stateBadgeEl.className = `state-badge state-${elev.state}`;
    refs.stateBadgeEl.textContent = elev.state;

    refs.floorEl.textContent = String(elev.currentFloor);
    refs.dirEl.textContent = dirSymbol;
    refs.dirEl.dataset.dir = elev.direction;
    refs.doorStateEl.textContent = elev.doorState;
    refs.doorStateEl.dataset.doorState = elev.doorState;

    // Pending stop queue pills (only rebuild DOM when queue changes)
    const queueKey = elev.pendingStops.join(',');
    if (queueKey !== refs.lastQueueKey) {
      refs.lastQueueKey = queueKey;
      refs.queueEl.innerHTML = '';
      if (elev.pendingStops.length === 0) {
        const empty = document.createElement('span');
        empty.className = 'queue-empty';
        empty.textContent = 'None';
        refs.queueEl.appendChild(empty);
      } else {
        elev.pendingStops.forEach((floorNum, idx) => {
          if (idx > 0) {
            const sep = document.createElement('span');
            sep.className = 'queue-arrow';
            sep.textContent = '→';
            refs.queueEl.appendChild(sep);
          }
          const pill = document.createElement('span');
          pill.className = 'queue-pill';
          pill.textContent = String(floorNum);
          refs.queueEl.appendChild(pill);
        });
      }
    }

    // Cabin destination button states
    const activeCabinSet = new Set(elev.cabinDestinations);
    for (const [floorNum, btn] of refs.cabinButtons.entries()) {
      const isLit = activeCabinSet.has(floorNum);
      const isCurrent = elev.currentFloor === floorNum && elev.state !== 'moving';
      btn.classList.toggle('lit', isLit);
      btn.classList.toggle('is-current', isCurrent);
      btn.setAttribute('aria-pressed', String(isLit));
    }
  }
}
