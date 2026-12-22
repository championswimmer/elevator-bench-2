import { ELEVATOR_COUNT, FLOOR_COUNT, SPEED_OPTIONS } from './config';
import type { ElevatorSimulation } from './simulation';
import type { ElevatorState } from './types';

interface ElevatorDomRefs {
  headerCard: HTMLButtonElement;
  headerFloor: HTMLElement;
  headerDir: HTMLElement;
  headerStatus: HTMLElement;
  car: HTMLButtonElement;
  cable: HTMLElement;
  doorLeft: HTMLElement;
  doorRight: HTMLElement;
  carInteriorFloor: HTMLElement;
  carBadgeFloor: HTMLElement;
  carBadgeDir: HTMLElement;
  carQueue: HTMLElement;
  tabBtn: HTMLButtonElement;
  tabFloor: HTMLElement;
  tabCount: HTMLElement;
}

interface FloorDomRefs {
  upBtn: HTMLButtonElement | null;
  downBtn: HTMLButtonElement | null;
  dispatchTag: HTMLElement;
}

export class SimulatorRenderer {
  private sim: ElevatorSimulation;
  private selectedElevatorId = 0;

  private elevatorRefs: ElevatorDomRefs[] = [];
  private floorRefs: Map<number, FloorDomRefs> = new Map();
  private copFloorButtons: Map<number, HTMLButtonElement> = new Map();

  // Header & control refs
  private pauseBtn!: HTMLButtonElement;
  private speedButtons: Map<number, HTMLButtonElement> = new Map();
  private copTitle!: HTMLElement;
  private copStatusBadge!: HTMLElement;
  private copNextStop!: HTMLElement;
  private copTrips!: HTMLElement;
  private copQueueList!: HTMLElement;

  // Telemetry refs
  private metricTrips!: HTMLElement;
  private metricAvgWait!: HTMLElement;
  private metricActiveCalls!: HTMLElement;
  private metricFloors!: HTMLElement;

  // Log refs
  private logList!: HTMLElement;
  private lastRenderedLogId = -1;

  constructor(sim: ElevatorSimulation) {
    this.sim = sim;
    this.mount();
  }

  private mount(): void {
    const root = document.getElementById('app');
    if (!root) throw new Error('Missing #app root element');

    // Expose counts to CSS for dynamic grid sizing
    document.documentElement.style.setProperty('--floor-count', String(FLOOR_COUNT));
    document.documentElement.style.setProperty('--elevator-count', String(ELEVATOR_COUNT));

    root.innerHTML = '';

    // 1. Top Bar
    const topbar = this.createTopBar();
    root.appendChild(topbar);

    // 2. Main Workspace Grid
    const main = document.createElement('main');
    main.className = 'workspace';

    const buildingSection = this.createBuildingSection();
    const controlDeck = this.createControlDeck();

    main.appendChild(buildingSection);
    main.appendChild(controlDeck);
    root.appendChild(main);

    this.selectElevator(0);
    this.render();
  }

  private createTopBar(): HTMLElement {
    const header = document.createElement('header');
    header.className = 'topbar';

    const brand = document.createElement('div');
    brand.className = 'brand';
    brand.innerHTML = `
      <div class="brand-mark" aria-hidden="true">
        <span></span><span></span>
      </div>
      <div class="brand-text">
        <h1>ELEVATOR SIMULATOR</h1>
        <span class="brand-sub">${FLOOR_COUNT} FLOORS (0–${FLOOR_COUNT - 1}) · ${ELEVATOR_COUNT} ELEVATORS · LOOK DISPATCH</span>
      </div>
    `;

    const controls = document.createElement('div');
    controls.className = 'sim-controls';

    // Pause / Resume
    this.pauseBtn = document.createElement('button');
    this.pauseBtn.type = 'button';
    this.pauseBtn.className = 'ctrl-btn ctrl-btn--primary';
    this.pauseBtn.title = 'Pause or Resume simulation (Space)';
    this.pauseBtn.addEventListener('click', () => {
      this.sim.paused = !this.sim.paused;
      this.render();
    });
    controls.appendChild(this.pauseBtn);

    // Speed pills
    const speedGroup = document.createElement('div');
    speedGroup.className = 'speed-group';
    speedGroup.setAttribute('role', 'group');
    speedGroup.setAttribute('aria-label', 'Simulation speed');
    for (const speed of SPEED_OPTIONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'speed-btn';
      btn.textContent = `${speed}×`;
      btn.addEventListener('click', () => {
        this.sim.speedMultiplier = speed;
        this.render();
      });
      this.speedButtons.set(speed, btn);
      speedGroup.appendChild(btn);
    }
    controls.appendChild(speedGroup);

    // Random Call
    const randBtn = document.createElement('button');
    randBtn.type = 'button';
    randBtn.className = 'ctrl-btn';
    randBtn.textContent = '+ Random Call';
    randBtn.addEventListener('click', () => {
      this.sim.triggerRandomCall();
      this.render();
    });
    controls.appendChild(randBtn);

    // Rush Hour
    const rushBtn = document.createElement('button');
    rushBtn.type = 'button';
    rushBtn.className = 'ctrl-btn ctrl-btn--accent';
    rushBtn.textContent = 'Rush Hour';
    rushBtn.addEventListener('click', () => {
      this.sim.triggerRushHour();
      this.render();
    });
    controls.appendChild(rushBtn);

    // Reset
    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'ctrl-btn ctrl-btn--danger';
    resetBtn.textContent = 'Reset';
    resetBtn.addEventListener('click', () => {
      this.sim.reset();
      this.lastRenderedLogId = -1;
      this.render();
    });
    controls.appendChild(resetBtn);

    header.appendChild(brand);
    header.appendChild(controls);
    return header;
  }

  private createBuildingSection(): HTMLElement {
    const section = document.createElement('section');
    section.className = 'building-panel';
    section.setAttribute('aria-label', 'Building elevator shafts');

    // Shaft Header Row
    const shaftHeaderRow = document.createElement('div');
    shaftHeaderRow.className = 'shaft-header-row';

    const floorColHeader = document.createElement('div');
    floorColHeader.className = 'floor-col-header';
    floorColHeader.innerHTML = '<span>FLOOR</span><span>HALL CALL</span>';
    shaftHeaderRow.appendChild(floorColHeader);

    const shaftHeaders = document.createElement('div');
    shaftHeaders.className = 'shaft-headers';

    // Building Body (Floor call column + vertical shafts)
    const buildingBody = document.createElement('div');
    buildingBody.className = 'building-body';

    const floorsColumn = document.createElement('div');
    floorsColumn.className = 'floors-column';

    for (let f = FLOOR_COUNT - 1; f >= 0; f--) {
      const row = document.createElement('div');
      row.className = 'floor-row';
      if (f === 0) row.classList.add('floor-row--ground');

      const labelWrap = document.createElement('div');
      labelWrap.className = 'floor-label';
      labelWrap.innerHTML = `
        <span class="floor-num">${f}</span>
        ${f === 0 ? '<span class="floor-tag">G</span>' : ''}
      `;

      const callGroup = document.createElement('div');
      callGroup.className = 'hall-call-group';

      let upBtn: HTMLButtonElement | null = null;
      let downBtn: HTMLButtonElement | null = null;

      if (f < FLOOR_COUNT - 1) {
        upBtn = document.createElement('button');
        upBtn.type = 'button';
        upBtn.className = 'hall-btn hall-btn--up';
        upBtn.setAttribute('aria-label', `Call elevator up from floor ${f}`);
        upBtn.title = `Floor ${f} — Call UP`;
        upBtn.textContent = '▲';
        upBtn.addEventListener('click', () => {
          this.sim.requestHallCall(f, 'UP');
          this.render();
        });
        callGroup.appendChild(upBtn);
      } else {
        const spacer = document.createElement('span');
        spacer.className = 'hall-btn-spacer';
        callGroup.appendChild(spacer);
      }

      if (f > 0) {
        downBtn = document.createElement('button');
        downBtn.type = 'button';
        downBtn.className = 'hall-btn hall-btn--down';
        downBtn.setAttribute('aria-label', `Call elevator down from floor ${f}`);
        downBtn.title = `Floor ${f} — Call DOWN`;
        downBtn.textContent = '▼';
        downBtn.addEventListener('click', () => {
          this.sim.requestHallCall(f, 'DOWN');
          this.render();
        });
        callGroup.appendChild(downBtn);
      } else {
        const spacer = document.createElement('span');
        spacer.className = 'hall-btn-spacer';
        callGroup.appendChild(spacer);
      }

      const dispatchTag = document.createElement('span');
      dispatchTag.className = 'dispatch-tag';
      dispatchTag.textContent = '';

      row.appendChild(labelWrap);
      row.appendChild(callGroup);
      row.appendChild(dispatchTag);
      floorsColumn.appendChild(row);

      this.floorRefs.set(f, { upBtn, downBtn, dispatchTag });
    }

    // Shafts container
    const shaftsContainer = document.createElement('div');
    shaftsContainer.className = 'shafts-container';

    // Horizontal floor guide lines spanning all shafts
    const floorLines = document.createElement('div');
    floorLines.className = 'shaft-floor-lines';
    for (let f = FLOOR_COUNT - 1; f >= 0; f--) {
      const line = document.createElement('div');
      line.className = 'shaft-floor-band';
      if (f === 0) line.classList.add('shaft-floor-band--ground');
      floorLines.appendChild(line);
    }
    shaftsContainer.appendChild(floorLines);

    // Individual vertical shafts
    const shaftsGrid = document.createElement('div');
    shaftsGrid.className = 'shafts-grid';

    // Pre-create elevator DOM refs (tab elements will be attached in createControlDeck)
    for (let id = 0; id < ELEVATOR_COUNT; id++) {
      // Header card
      const headerCard = document.createElement('button');
      headerCard.type = 'button';
      headerCard.className = 'shaft-header-card';
      headerCard.title = `Select Elevator ${id}`;
      headerCard.addEventListener('click', () => this.selectElevator(id));

      headerCard.innerHTML = `
        <div class="shaft-header-top">
          <span class="elv-name">ELV ${id}</span>
          <span class="elv-status-pill">IDLE</span>
        </div>
        <div class="shaft-header-readout">
          <span class="led-floor">0</span>
          <span class="led-dir">•</span>
        </div>
      `;
      shaftHeaders.appendChild(headerCard);

      // Shaft column
      const shaft = document.createElement('div');
      shaft.className = 'shaft';

      const rail = document.createElement('div');
      rail.className = 'shaft-rail';
      shaft.appendChild(rail);

      const cable = document.createElement('div');
      cable.className = 'shaft-cable';
      shaft.appendChild(cable);

      const car = document.createElement('button');
      car.type = 'button';
      car.className = 'elevator-car';
      car.setAttribute('aria-label', `Select Elevator ${id} controls`);
      car.addEventListener('click', () => this.selectElevator(id));

      car.innerHTML = `
        <div class="car-frame">
          <div class="car-top-strip">
            <span class="car-id">E${id}</span>
            <span class="car-indicator">
              <span class="car-badge-floor">0</span>
              <span class="car-badge-dir">•</span>
            </span>
          </div>
          <div class="car-door-viewport">
            <div class="car-interior">
              <span class="car-interior-floor">0</span>
            </div>
            <div class="car-door car-door--left"></div>
            <div class="car-door car-door--right"></div>
          </div>
          <div class="car-queue"></div>
        </div>
      `;

      shaft.appendChild(car);
      shaftsGrid.appendChild(shaft);

      // Placeholder tab elements (populated in createControlDeck)
      const tabBtn = document.createElement('button');
      const tabFloor = document.createElement('span');
      const tabCount = document.createElement('span');

      this.elevatorRefs.push({
        headerCard,
        headerFloor: headerCard.querySelector('.led-floor') as HTMLElement,
        headerDir: headerCard.querySelector('.led-dir') as HTMLElement,
        headerStatus: headerCard.querySelector('.elv-status-pill') as HTMLElement,
        car,
        cable,
        doorLeft: car.querySelector('.car-door--left') as HTMLElement,
        doorRight: car.querySelector('.car-door--right') as HTMLElement,
        carInteriorFloor: car.querySelector('.car-interior-floor') as HTMLElement,
        carBadgeFloor: car.querySelector('.car-badge-floor') as HTMLElement,
        carBadgeDir: car.querySelector('.car-badge-dir') as HTMLElement,
        carQueue: car.querySelector('.car-queue') as HTMLElement,
        tabBtn,
        tabFloor,
        tabCount,
      });
    }

    shaftsContainer.appendChild(shaftsGrid);
    shaftHeaderRow.appendChild(shaftHeaders);

    buildingBody.appendChild(floorsColumn);
    buildingBody.appendChild(shaftsContainer);

    section.appendChild(shaftHeaderRow);
    section.appendChild(buildingBody);
    return section;
  }

  private createControlDeck(): HTMLElement {
    const aside = document.createElement('aside');
    aside.className = 'control-deck';

    // 1. Cabin Operating Panel (COP)
    const copCard = document.createElement('section');
    copCard.className = 'deck-card cop-card';

    const copHeader = document.createElement('div');
    copHeader.className = 'card-header';
    copHeader.innerHTML = `
      <h2>CABIN CONTROL PANEL</h2>
      <span class="card-hint">Click a car or tab to send floors</span>
    `;
    copCard.appendChild(copHeader);

    // Elevator selector tabs
    const tabs = document.createElement('div');
    tabs.className = 'car-tabs';
    for (let id = 0; id < ELEVATOR_COUNT; id++) {
      const ref = this.elevatorRefs[id];
      const tab = ref.tabBtn;
      tab.type = 'button';
      tab.className = 'car-tab';
      tab.addEventListener('click', () => this.selectElevator(id));

      const nameSpan = document.createElement('span');
      nameSpan.className = 'car-tab-name';
      nameSpan.textContent = `ELV ${id}`;

      ref.tabFloor.className = 'car-tab-floor';
      ref.tabFloor.textContent = 'F0';

      ref.tabCount.className = 'car-tab-count';
      ref.tabCount.textContent = '';

      tab.appendChild(nameSpan);
      tab.appendChild(ref.tabFloor);
      tab.appendChild(ref.tabCount);
      tabs.appendChild(tab);
    }
    copCard.appendChild(tabs);

    // Selected car status bar
    const copStatus = document.createElement('div');
    copStatus.className = 'cop-status-bar';
    copStatus.innerHTML = `
      <div class="cop-status-main">
        <span class="cop-car-title">ELV 0</span>
        <span class="cop-status-badge">IDLE</span>
      </div>
      <div class="cop-status-meta">
        <span>Next: <strong class="cop-next-stop">—</strong></span>
        <span>Trips: <strong class="cop-trips">0</strong></span>
      </div>
    `;
    this.copTitle = copStatus.querySelector('.cop-car-title') as HTMLElement;
    this.copStatusBadge = copStatus.querySelector('.cop-status-badge') as HTMLElement;
    this.copNextStop = copStatus.querySelector('.cop-next-stop') as HTMLElement;
    this.copTrips = copStatus.querySelector('.cop-trips') as HTMLElement;
    copCard.appendChild(copStatus);

    // Floor Keypad (ordered top-to-bottom or neat 5-column matrix)
    const keypad = document.createElement('div');
    keypad.className = 'cop-keypad';
    for (let f = 0; f < FLOOR_COUNT; f++) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cop-floor-btn';
      btn.textContent = f === 0 ? '0' : String(f);
      if (f === 0) btn.title = 'Ground Floor (0)';
      btn.addEventListener('click', () => {
        this.sim.requestCarFloor(this.selectedElevatorId, f);
        this.render();
      });
      this.copFloorButtons.set(f, btn);
      keypad.appendChild(btn);
    }
    copCard.appendChild(keypad);

    // Door Open / Close buttons
    const doorActions = document.createElement('div');
    doorActions.className = 'cop-door-actions';

    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'door-btn';
    openBtn.innerHTML = '<span>◀|▶</span> Hold / Open';
    openBtn.addEventListener('click', () => {
      this.sim.holdDoorOpen(this.selectedElevatorId);
      this.render();
    });

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'door-btn';
    closeBtn.innerHTML = '<span>▶|◀</span> Close Door';
    closeBtn.addEventListener('click', () => {
      this.sim.closeDoorNow(this.selectedElevatorId);
      this.render();
    });

    doorActions.appendChild(openBtn);
    doorActions.appendChild(closeBtn);
    copCard.appendChild(doorActions);

    // Queue readout
    const queueRow = document.createElement('div');
    queueRow.className = 'cop-queue-row';
    queueRow.innerHTML = `<span class="cop-queue-label">Stops:</span>`;
    this.copQueueList = document.createElement('div');
    this.copQueueList.className = 'cop-queue-chips';
    queueRow.appendChild(this.copQueueList);
    copCard.appendChild(queueRow);

    aside.appendChild(copCard);

    // 2. Telemetry Metrics Card
    const metricsCard = document.createElement('section');
    metricsCard.className = 'deck-card metrics-card';
    metricsCard.innerHTML = `
      <div class="card-header">
        <h2>LIVE TELEMETRY</h2>
      </div>
      <div class="metrics-grid">
        <div class="metric-box">
          <span class="metric-label">TRIPS</span>
          <span class="metric-value" data-metric="trips">0</span>
        </div>
        <div class="metric-box">
          <span class="metric-label">AVG WAIT</span>
          <span class="metric-value" data-metric="wait">0.0s</span>
        </div>
        <div class="metric-box">
          <span class="metric-label">ACTIVE CALLS</span>
          <span class="metric-value" data-metric="active">0</span>
        </div>
        <div class="metric-box">
          <span class="metric-label">FLOORS</span>
          <span class="metric-value" data-metric="floors">0</span>
        </div>
      </div>
    `;
    this.metricTrips = metricsCard.querySelector('[data-metric="trips"]') as HTMLElement;
    this.metricAvgWait = metricsCard.querySelector('[data-metric="wait"]') as HTMLElement;
    this.metricActiveCalls = metricsCard.querySelector('[data-metric="active"]') as HTMLElement;
    this.metricFloors = metricsCard.querySelector('[data-metric="floors"]') as HTMLElement;
    aside.appendChild(metricsCard);

    // 3. Event Log Card
    const logCard = document.createElement('section');
    logCard.className = 'deck-card log-card';
    logCard.innerHTML = `
      <div class="card-header">
        <h2>DISPATCH LOG</h2>
      </div>
    `;
    this.logList = document.createElement('div');
    this.logList.className = 'event-log';
    logCard.appendChild(this.logList);
    aside.appendChild(logCard);

    return aside;
  }

  public selectElevator(id: number): void {
    if (id < 0 || id >= ELEVATOR_COUNT) return;
    this.selectedElevatorId = id;
    this.render();
  }

  public render(): void {
    // 1. Topbar state
    this.pauseBtn.textContent = this.sim.paused ? '▶ Resume' : '⏸ Pause';
    this.pauseBtn.classList.toggle('is-paused', this.sim.paused);

    for (const [speed, btn] of this.speedButtons) {
      btn.classList.toggle('is-active', this.sim.speedMultiplier === speed);
    }

    // 2. Floor hall call buttons & dispatch tags
    for (let f = 0; f < FLOOR_COUNT; f++) {
      const refs = this.floorRefs.get(f);
      if (!refs) continue;

      const upCall = this.sim.hallCalls.get(`${f}:UP`);
      const downCall = this.sim.hallCalls.get(`${f}:DOWN`);

      if (refs.upBtn) {
        refs.upBtn.classList.toggle('is-active', Boolean(upCall));
      }
      if (refs.downBtn) {
        refs.downBtn.classList.toggle('is-active', Boolean(downCall));
      }

      const tags: string[] = [];
      if (upCall && upCall.assignedElevatorId !== null) {
        tags.push(`E${upCall.assignedElevatorId}▲`);
      }
      if (downCall && downCall.assignedElevatorId !== null) {
        tags.push(`E${downCall.assignedElevatorId}▼`);
      }
      refs.dispatchTag.textContent = tags.join(' ');
      refs.dispatchTag.classList.toggle('is-visible', tags.length > 0);
    }

    // 3. Elevators (cars, doors, cables, headers, tabs)
    for (const elv of this.sim.elevators) {
      this.renderElevator(elv);
    }

    // 4. Selected Elevator Cabin Control Panel (COP)
    this.renderSelectedCOP();

    // 5. Metrics
    const metrics = this.sim.getMetrics();
    this.metricTrips.textContent = String(metrics.tripsCompleted);
    this.metricAvgWait.textContent = `${metrics.avgWaitTime.toFixed(1)}s`;
    this.metricActiveCalls.textContent = String(
      metrics.activeHallCalls + metrics.activeCarRequests
    );
    this.metricFloors.textContent = String(Math.round(metrics.totalFloorsTraveled));

    // 6. Event log (only rebuild when new entries arrive)
    const latestId = this.sim.eventLog.length > 0 ? this.sim.eventLog[0].id : 0;
    if (latestId !== this.lastRenderedLogId) {
      this.lastRenderedLogId = latestId;
      this.renderEventLog();
    }
  }

  private renderElevator(elv: ElevatorState): void {
    const refs = this.elevatorRefs[elv.id];
    const displayFloor = Math.round(elv.currentFloor);
    const dirSymbol = elv.direction === 'UP' ? '▲' : elv.direction === 'DOWN' ? '▼' : '•';
    const isSelected = elv.id === this.selectedElevatorId;

    // Smooth vertical car position: translateY is relative to car height (1 floor)
    const floorsFromTop = FLOOR_COUNT - 1 - elv.currentFloor;
    refs.car.style.transform = `translateY(${floorsFromTop * 100}%)`;

    // Hoist cable height from top of shaft down to top of car
    const cablePercent = (floorsFromTop / FLOOR_COUNT) * 100;
    refs.cable.style.height = `${Math.max(0, cablePercent)}%`;

    // Bi-parting doors (0 = closed, 1 = open)
    const openSlide = elv.doorProgress * 88;
    refs.doorLeft.style.transform = `translateX(-${openSlide}%)`;
    refs.doorRight.style.transform = `translateX(${openSlide}%)`;

    // Visual state classes
    const isMoving = Math.abs(elv.velocity) > 0.02;
    const isArrived = elv.arrivalFlashTimer > 0;
    const isDoorOpen = elv.doorState !== 'CLOSED';

    refs.car.classList.toggle('is-selected', isSelected);
    refs.car.classList.toggle('is-moving', isMoving);
    refs.car.classList.toggle('is-door-open', isDoorOpen);
    refs.car.classList.toggle('is-arrived', isArrived);

    refs.headerCard.classList.toggle('is-selected', isSelected);
    refs.headerCard.classList.toggle('is-moving', isMoving);
    refs.headerCard.classList.toggle('is-arrived', isArrived);

    // Text readouts
    refs.headerFloor.textContent = String(displayFloor);
    refs.headerDir.textContent = dirSymbol;
    refs.headerDir.dataset.dir = elv.direction;

    const statusLabel = this.getStatusLabel(elv);
    refs.headerStatus.textContent = statusLabel;
    refs.headerStatus.dataset.status = statusLabel;

    refs.carBadgeFloor.textContent = String(displayFloor);
    refs.carBadgeDir.textContent = dirSymbol;
    refs.carBadgeDir.dataset.dir = elv.direction;
    refs.carInteriorFloor.textContent = String(displayFloor);

    // Compact queue display on car bottom
    const stops = this.getSortedStops(elv);
    refs.carQueue.textContent =
      stops.length > 0 ? `→ ${stops.slice(0, 4).join(', ')}${stops.length > 4 ? '…' : ''}` : '';

    // Tab updates
    refs.tabBtn.classList.toggle('is-selected', isSelected);
    refs.tabFloor.textContent = `F${displayFloor} ${dirSymbol}`;
    refs.tabCount.textContent = stops.length > 0 ? String(stops.length) : '';
    refs.tabCount.classList.toggle('is-visible', stops.length > 0);
  }

  private renderSelectedCOP(): void {
    const elv = this.sim.elevators[this.selectedElevatorId];
    if (!elv) return;

    const displayFloor = Math.round(elv.currentFloor);
    const statusLabel = this.getStatusLabel(elv);

    this.copTitle.textContent = `ELV ${elv.id} · Floor ${displayFloor}`;
    this.copStatusBadge.textContent = statusLabel;
    this.copStatusBadge.dataset.status = statusLabel;
    this.copNextStop.textContent = elv.targetFloor !== null ? `F${elv.targetFloor}` : '—';
    this.copTrips.textContent = String(elv.tripsCompleted);

    // Assigned hall call floors for subtle indicator on keypad
    const hallFloors = new Set<number>();
    for (const key of elv.assignedHallCalls) {
      const call = this.sim.hallCalls.get(key);
      if (call) hallFloors.add(call.floor);
    }

    for (let f = 0; f < FLOOR_COUNT; f++) {
      const btn = this.copFloorButtons.get(f);
      if (!btn) continue;
      btn.classList.toggle('is-requested', elv.carRequests.has(f));
      btn.classList.toggle('is-hall-stop', !elv.carRequests.has(f) && hallFloors.has(f));
      btn.classList.toggle('is-current', displayFloor === f && Math.abs(elv.velocity) < 0.05);
    }

    // Queue chips
    const stops = this.getSortedStops(elv);
    if (stops.length === 0) {
      this.copQueueList.innerHTML = '<span class="queue-empty">None (Idle)</span>';
    } else {
      this.copQueueList.innerHTML = stops
        .map((f) => {
          const isCar = elv.carRequests.has(f);
          return `<span class="queue-chip ${isCar ? 'queue-chip--car' : 'queue-chip--hall'}">F${f}</span>`;
        })
        .join('');
    }
  }

  private renderEventLog(): void {
    const frag = document.createDocumentFragment();
    for (const entry of this.sim.eventLog) {
      const row = document.createElement('div');
      row.className = `log-entry log-entry--${entry.type}`;

      const time = document.createElement('span');
      time.className = 'log-time';
      time.textContent = this.formatTime(entry.simTime);

      const msg = document.createElement('span');
      msg.className = 'log-msg';
      msg.textContent = entry.message;

      row.appendChild(time);
      row.appendChild(msg);
      frag.appendChild(row);
    }
    this.logList.innerHTML = '';
    this.logList.appendChild(frag);
  }

  private getStatusLabel(elv: ElevatorState): string {
    if (elv.doorState === 'OPENING') return 'OPENING';
    if (elv.doorState === 'OPEN') return 'OPEN';
    if (elv.doorState === 'CLOSING') return 'CLOSING';
    if (Math.abs(elv.velocity) > 0.02) {
      return elv.direction === 'UP' ? 'UP' : 'DOWN';
    }
    return 'IDLE';
  }

  private getSortedStops(elv: ElevatorState): number[] {
    const set = new Set<number>(elv.carRequests);
    for (const key of elv.assignedHallCalls) {
      const call = this.sim.hallCalls.get(key);
      if (call) set.add(call.floor);
    }
    const arr = Array.from(set);
    if (elv.direction === 'DOWN') {
      arr.sort((a, b) => b - a);
    } else {
      arr.sort((a, b) => a - b);
    }
    return arr;
  }

  private formatTime(sec: number): string {
    const mins = Math.floor(sec / 60);
    const rem = sec % 60;
    const mm = String(mins).padStart(2, '0');
    const ss = rem.toFixed(1).padStart(4, '0');
    return `${mm}:${ss}`;
  }
}
