// config.ts
var FLOOR_COUNT = 10;
var ELEVATOR_COUNT = 4;
var PHYSICS = {
  MAX_SPEED: 2.1,
  ACCELERATION: 3.4,
  DOOR_OPEN_DURATION: 0.75,
  DOOR_DWELL_DURATION: 2.2,
  DOOR_CLOSE_DURATION: 0.75,
  ARRIVAL_FLASH_DURATION: 1.4
};
var SPEED_OPTIONS = [0.5, 1, 2, 4];
var MAX_EVENT_LOG = 60;

// renderer.ts
class SimulatorRenderer {
  sim;
  selectedElevatorId = 0;
  elevatorRefs = [];
  floorRefs = new Map;
  copFloorButtons = new Map;
  pauseBtn;
  speedButtons = new Map;
  copTitle;
  copStatusBadge;
  copNextStop;
  copTrips;
  copQueueList;
  metricTrips;
  metricAvgWait;
  metricActiveCalls;
  metricFloors;
  logList;
  lastRenderedLogId = -1;
  constructor(sim) {
    this.sim = sim;
    this.mount();
  }
  mount() {
    const root = document.getElementById("app");
    if (!root)
      throw new Error("Missing #app root element");
    document.documentElement.style.setProperty("--floor-count", String(FLOOR_COUNT));
    document.documentElement.style.setProperty("--elevator-count", String(ELEVATOR_COUNT));
    root.innerHTML = "";
    const topbar = this.createTopBar();
    root.appendChild(topbar);
    const main = document.createElement("main");
    main.className = "workspace";
    const buildingSection = this.createBuildingSection();
    const controlDeck = this.createControlDeck();
    main.appendChild(buildingSection);
    main.appendChild(controlDeck);
    root.appendChild(main);
    this.selectElevator(0);
    this.render();
  }
  createTopBar() {
    const header = document.createElement("header");
    header.className = "topbar";
    const brand = document.createElement("div");
    brand.className = "brand";
    brand.innerHTML = `
      <div class="brand-mark" aria-hidden="true">
        <span></span><span></span>
      </div>
      <div class="brand-text">
        <h1>ELEVATOR SIMULATOR</h1>
        <span class="brand-sub">${FLOOR_COUNT} FLOORS (0–${FLOOR_COUNT - 1}) · ${ELEVATOR_COUNT} ELEVATORS · LOOK DISPATCH</span>
      </div>
    `;
    const controls = document.createElement("div");
    controls.className = "sim-controls";
    this.pauseBtn = document.createElement("button");
    this.pauseBtn.type = "button";
    this.pauseBtn.className = "ctrl-btn ctrl-btn--primary";
    this.pauseBtn.title = "Pause or Resume simulation (Space)";
    this.pauseBtn.addEventListener("click", () => {
      this.sim.paused = !this.sim.paused;
      this.render();
    });
    controls.appendChild(this.pauseBtn);
    const speedGroup = document.createElement("div");
    speedGroup.className = "speed-group";
    speedGroup.setAttribute("role", "group");
    speedGroup.setAttribute("aria-label", "Simulation speed");
    for (const speed of SPEED_OPTIONS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "speed-btn";
      btn.textContent = `${speed}×`;
      btn.addEventListener("click", () => {
        this.sim.speedMultiplier = speed;
        this.render();
      });
      this.speedButtons.set(speed, btn);
      speedGroup.appendChild(btn);
    }
    controls.appendChild(speedGroup);
    const randBtn = document.createElement("button");
    randBtn.type = "button";
    randBtn.className = "ctrl-btn";
    randBtn.textContent = "+ Random Call";
    randBtn.addEventListener("click", () => {
      this.sim.triggerRandomCall();
      this.render();
    });
    controls.appendChild(randBtn);
    const rushBtn = document.createElement("button");
    rushBtn.type = "button";
    rushBtn.className = "ctrl-btn ctrl-btn--accent";
    rushBtn.textContent = "Rush Hour";
    rushBtn.addEventListener("click", () => {
      this.sim.triggerRushHour();
      this.render();
    });
    controls.appendChild(rushBtn);
    const resetBtn = document.createElement("button");
    resetBtn.type = "button";
    resetBtn.className = "ctrl-btn ctrl-btn--danger";
    resetBtn.textContent = "Reset";
    resetBtn.addEventListener("click", () => {
      this.sim.reset();
      this.lastRenderedLogId = -1;
      this.render();
    });
    controls.appendChild(resetBtn);
    header.appendChild(brand);
    header.appendChild(controls);
    return header;
  }
  createBuildingSection() {
    const section = document.createElement("section");
    section.className = "building-panel";
    section.setAttribute("aria-label", "Building elevator shafts");
    const shaftHeaderRow = document.createElement("div");
    shaftHeaderRow.className = "shaft-header-row";
    const floorColHeader = document.createElement("div");
    floorColHeader.className = "floor-col-header";
    floorColHeader.innerHTML = "<span>FLOOR</span><span>HALL CALL</span>";
    shaftHeaderRow.appendChild(floorColHeader);
    const shaftHeaders = document.createElement("div");
    shaftHeaders.className = "shaft-headers";
    const buildingBody = document.createElement("div");
    buildingBody.className = "building-body";
    const floorsColumn = document.createElement("div");
    floorsColumn.className = "floors-column";
    for (let f = FLOOR_COUNT - 1;f >= 0; f--) {
      const row = document.createElement("div");
      row.className = "floor-row";
      if (f === 0)
        row.classList.add("floor-row--ground");
      const labelWrap = document.createElement("div");
      labelWrap.className = "floor-label";
      labelWrap.innerHTML = `
        <span class="floor-num">${f}</span>
        ${f === 0 ? '<span class="floor-tag">G</span>' : ""}
      `;
      const callGroup = document.createElement("div");
      callGroup.className = "hall-call-group";
      let upBtn = null;
      let downBtn = null;
      if (f < FLOOR_COUNT - 1) {
        upBtn = document.createElement("button");
        upBtn.type = "button";
        upBtn.className = "hall-btn hall-btn--up";
        upBtn.setAttribute("aria-label", `Call elevator up from floor ${f}`);
        upBtn.title = `Floor ${f} — Call UP`;
        upBtn.textContent = "▲";
        upBtn.addEventListener("click", () => {
          this.sim.requestHallCall(f, "UP");
          this.render();
        });
        callGroup.appendChild(upBtn);
      } else {
        const spacer = document.createElement("span");
        spacer.className = "hall-btn-spacer";
        callGroup.appendChild(spacer);
      }
      if (f > 0) {
        downBtn = document.createElement("button");
        downBtn.type = "button";
        downBtn.className = "hall-btn hall-btn--down";
        downBtn.setAttribute("aria-label", `Call elevator down from floor ${f}`);
        downBtn.title = `Floor ${f} — Call DOWN`;
        downBtn.textContent = "▼";
        downBtn.addEventListener("click", () => {
          this.sim.requestHallCall(f, "DOWN");
          this.render();
        });
        callGroup.appendChild(downBtn);
      } else {
        const spacer = document.createElement("span");
        spacer.className = "hall-btn-spacer";
        callGroup.appendChild(spacer);
      }
      const dispatchTag = document.createElement("span");
      dispatchTag.className = "dispatch-tag";
      dispatchTag.textContent = "";
      row.appendChild(labelWrap);
      row.appendChild(callGroup);
      row.appendChild(dispatchTag);
      floorsColumn.appendChild(row);
      this.floorRefs.set(f, { upBtn, downBtn, dispatchTag });
    }
    const shaftsContainer = document.createElement("div");
    shaftsContainer.className = "shafts-container";
    const floorLines = document.createElement("div");
    floorLines.className = "shaft-floor-lines";
    for (let f = FLOOR_COUNT - 1;f >= 0; f--) {
      const line = document.createElement("div");
      line.className = "shaft-floor-band";
      if (f === 0)
        line.classList.add("shaft-floor-band--ground");
      floorLines.appendChild(line);
    }
    shaftsContainer.appendChild(floorLines);
    const shaftsGrid = document.createElement("div");
    shaftsGrid.className = "shafts-grid";
    for (let id = 0;id < ELEVATOR_COUNT; id++) {
      const headerCard = document.createElement("button");
      headerCard.type = "button";
      headerCard.className = "shaft-header-card";
      headerCard.title = `Select Elevator ${id}`;
      headerCard.addEventListener("click", () => this.selectElevator(id));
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
      const shaft = document.createElement("div");
      shaft.className = "shaft";
      const rail = document.createElement("div");
      rail.className = "shaft-rail";
      shaft.appendChild(rail);
      const cable = document.createElement("div");
      cable.className = "shaft-cable";
      shaft.appendChild(cable);
      const car = document.createElement("button");
      car.type = "button";
      car.className = "elevator-car";
      car.setAttribute("aria-label", `Select Elevator ${id} controls`);
      car.addEventListener("click", () => this.selectElevator(id));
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
      const tabBtn = document.createElement("button");
      const tabFloor = document.createElement("span");
      const tabCount = document.createElement("span");
      this.elevatorRefs.push({
        headerCard,
        headerFloor: headerCard.querySelector(".led-floor"),
        headerDir: headerCard.querySelector(".led-dir"),
        headerStatus: headerCard.querySelector(".elv-status-pill"),
        car,
        cable,
        doorLeft: car.querySelector(".car-door--left"),
        doorRight: car.querySelector(".car-door--right"),
        carInteriorFloor: car.querySelector(".car-interior-floor"),
        carBadgeFloor: car.querySelector(".car-badge-floor"),
        carBadgeDir: car.querySelector(".car-badge-dir"),
        carQueue: car.querySelector(".car-queue"),
        tabBtn,
        tabFloor,
        tabCount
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
  createControlDeck() {
    const aside = document.createElement("aside");
    aside.className = "control-deck";
    const copCard = document.createElement("section");
    copCard.className = "deck-card cop-card";
    const copHeader = document.createElement("div");
    copHeader.className = "card-header";
    copHeader.innerHTML = `
      <h2>CABIN CONTROL PANEL</h2>
      <span class="card-hint">Click a car or tab to send floors</span>
    `;
    copCard.appendChild(copHeader);
    const tabs = document.createElement("div");
    tabs.className = "car-tabs";
    for (let id = 0;id < ELEVATOR_COUNT; id++) {
      const ref = this.elevatorRefs[id];
      const tab = ref.tabBtn;
      tab.type = "button";
      tab.className = "car-tab";
      tab.addEventListener("click", () => this.selectElevator(id));
      const nameSpan = document.createElement("span");
      nameSpan.className = "car-tab-name";
      nameSpan.textContent = `ELV ${id}`;
      ref.tabFloor.className = "car-tab-floor";
      ref.tabFloor.textContent = "F0";
      ref.tabCount.className = "car-tab-count";
      ref.tabCount.textContent = "";
      tab.appendChild(nameSpan);
      tab.appendChild(ref.tabFloor);
      tab.appendChild(ref.tabCount);
      tabs.appendChild(tab);
    }
    copCard.appendChild(tabs);
    const copStatus = document.createElement("div");
    copStatus.className = "cop-status-bar";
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
    this.copTitle = copStatus.querySelector(".cop-car-title");
    this.copStatusBadge = copStatus.querySelector(".cop-status-badge");
    this.copNextStop = copStatus.querySelector(".cop-next-stop");
    this.copTrips = copStatus.querySelector(".cop-trips");
    copCard.appendChild(copStatus);
    const keypad = document.createElement("div");
    keypad.className = "cop-keypad";
    for (let f = 0;f < FLOOR_COUNT; f++) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "cop-floor-btn";
      btn.textContent = f === 0 ? "0" : String(f);
      if (f === 0)
        btn.title = "Ground Floor (0)";
      btn.addEventListener("click", () => {
        this.sim.requestCarFloor(this.selectedElevatorId, f);
        this.render();
      });
      this.copFloorButtons.set(f, btn);
      keypad.appendChild(btn);
    }
    copCard.appendChild(keypad);
    const doorActions = document.createElement("div");
    doorActions.className = "cop-door-actions";
    const openBtn = document.createElement("button");
    openBtn.type = "button";
    openBtn.className = "door-btn";
    openBtn.innerHTML = "<span>◀|▶</span> Hold / Open";
    openBtn.addEventListener("click", () => {
      this.sim.holdDoorOpen(this.selectedElevatorId);
      this.render();
    });
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "door-btn";
    closeBtn.innerHTML = "<span>▶|◀</span> Close Door";
    closeBtn.addEventListener("click", () => {
      this.sim.closeDoorNow(this.selectedElevatorId);
      this.render();
    });
    doorActions.appendChild(openBtn);
    doorActions.appendChild(closeBtn);
    copCard.appendChild(doorActions);
    const queueRow = document.createElement("div");
    queueRow.className = "cop-queue-row";
    queueRow.innerHTML = `<span class="cop-queue-label">Stops:</span>`;
    this.copQueueList = document.createElement("div");
    this.copQueueList.className = "cop-queue-chips";
    queueRow.appendChild(this.copQueueList);
    copCard.appendChild(queueRow);
    aside.appendChild(copCard);
    const metricsCard = document.createElement("section");
    metricsCard.className = "deck-card metrics-card";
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
    this.metricTrips = metricsCard.querySelector('[data-metric="trips"]');
    this.metricAvgWait = metricsCard.querySelector('[data-metric="wait"]');
    this.metricActiveCalls = metricsCard.querySelector('[data-metric="active"]');
    this.metricFloors = metricsCard.querySelector('[data-metric="floors"]');
    aside.appendChild(metricsCard);
    const logCard = document.createElement("section");
    logCard.className = "deck-card log-card";
    logCard.innerHTML = `
      <div class="card-header">
        <h2>DISPATCH LOG</h2>
      </div>
    `;
    this.logList = document.createElement("div");
    this.logList.className = "event-log";
    logCard.appendChild(this.logList);
    aside.appendChild(logCard);
    return aside;
  }
  selectElevator(id) {
    if (id < 0 || id >= ELEVATOR_COUNT)
      return;
    this.selectedElevatorId = id;
    this.render();
  }
  render() {
    this.pauseBtn.textContent = this.sim.paused ? "▶ Resume" : "⏸ Pause";
    this.pauseBtn.classList.toggle("is-paused", this.sim.paused);
    for (const [speed, btn] of this.speedButtons) {
      btn.classList.toggle("is-active", this.sim.speedMultiplier === speed);
    }
    for (let f = 0;f < FLOOR_COUNT; f++) {
      const refs = this.floorRefs.get(f);
      if (!refs)
        continue;
      const upCall = this.sim.hallCalls.get(`${f}:UP`);
      const downCall = this.sim.hallCalls.get(`${f}:DOWN`);
      if (refs.upBtn) {
        refs.upBtn.classList.toggle("is-active", Boolean(upCall));
      }
      if (refs.downBtn) {
        refs.downBtn.classList.toggle("is-active", Boolean(downCall));
      }
      const tags = [];
      if (upCall && upCall.assignedElevatorId !== null) {
        tags.push(`E${upCall.assignedElevatorId}▲`);
      }
      if (downCall && downCall.assignedElevatorId !== null) {
        tags.push(`E${downCall.assignedElevatorId}▼`);
      }
      refs.dispatchTag.textContent = tags.join(" ");
      refs.dispatchTag.classList.toggle("is-visible", tags.length > 0);
    }
    for (const elv of this.sim.elevators) {
      this.renderElevator(elv);
    }
    this.renderSelectedCOP();
    const metrics = this.sim.getMetrics();
    this.metricTrips.textContent = String(metrics.tripsCompleted);
    this.metricAvgWait.textContent = `${metrics.avgWaitTime.toFixed(1)}s`;
    this.metricActiveCalls.textContent = String(metrics.activeHallCalls + metrics.activeCarRequests);
    this.metricFloors.textContent = String(Math.round(metrics.totalFloorsTraveled));
    const latestId = this.sim.eventLog.length > 0 ? this.sim.eventLog[0].id : 0;
    if (latestId !== this.lastRenderedLogId) {
      this.lastRenderedLogId = latestId;
      this.renderEventLog();
    }
  }
  renderElevator(elv) {
    const refs = this.elevatorRefs[elv.id];
    const displayFloor = Math.round(elv.currentFloor);
    const dirSymbol = elv.direction === "UP" ? "▲" : elv.direction === "DOWN" ? "▼" : "•";
    const isSelected = elv.id === this.selectedElevatorId;
    const floorsFromTop = FLOOR_COUNT - 1 - elv.currentFloor;
    refs.car.style.transform = `translateY(${floorsFromTop * 100}%)`;
    const cablePercent = floorsFromTop / FLOOR_COUNT * 100;
    refs.cable.style.height = `${Math.max(0, cablePercent)}%`;
    const openSlide = elv.doorProgress * 88;
    refs.doorLeft.style.transform = `translateX(-${openSlide}%)`;
    refs.doorRight.style.transform = `translateX(${openSlide}%)`;
    const isMoving = Math.abs(elv.velocity) > 0.02;
    const isArrived = elv.arrivalFlashTimer > 0;
    const isDoorOpen = elv.doorState !== "CLOSED";
    refs.car.classList.toggle("is-selected", isSelected);
    refs.car.classList.toggle("is-moving", isMoving);
    refs.car.classList.toggle("is-door-open", isDoorOpen);
    refs.car.classList.toggle("is-arrived", isArrived);
    refs.headerCard.classList.toggle("is-selected", isSelected);
    refs.headerCard.classList.toggle("is-moving", isMoving);
    refs.headerCard.classList.toggle("is-arrived", isArrived);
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
    const stops = this.getSortedStops(elv);
    refs.carQueue.textContent = stops.length > 0 ? `→ ${stops.slice(0, 4).join(", ")}${stops.length > 4 ? "…" : ""}` : "";
    refs.tabBtn.classList.toggle("is-selected", isSelected);
    refs.tabFloor.textContent = `F${displayFloor} ${dirSymbol}`;
    refs.tabCount.textContent = stops.length > 0 ? String(stops.length) : "";
    refs.tabCount.classList.toggle("is-visible", stops.length > 0);
  }
  renderSelectedCOP() {
    const elv = this.sim.elevators[this.selectedElevatorId];
    if (!elv)
      return;
    const displayFloor = Math.round(elv.currentFloor);
    const statusLabel = this.getStatusLabel(elv);
    this.copTitle.textContent = `ELV ${elv.id} · Floor ${displayFloor}`;
    this.copStatusBadge.textContent = statusLabel;
    this.copStatusBadge.dataset.status = statusLabel;
    this.copNextStop.textContent = elv.targetFloor !== null ? `F${elv.targetFloor}` : "—";
    this.copTrips.textContent = String(elv.tripsCompleted);
    const hallFloors = new Set;
    for (const key of elv.assignedHallCalls) {
      const call = this.sim.hallCalls.get(key);
      if (call)
        hallFloors.add(call.floor);
    }
    for (let f = 0;f < FLOOR_COUNT; f++) {
      const btn = this.copFloorButtons.get(f);
      if (!btn)
        continue;
      btn.classList.toggle("is-requested", elv.carRequests.has(f));
      btn.classList.toggle("is-hall-stop", !elv.carRequests.has(f) && hallFloors.has(f));
      btn.classList.toggle("is-current", displayFloor === f && Math.abs(elv.velocity) < 0.05);
    }
    const stops = this.getSortedStops(elv);
    if (stops.length === 0) {
      this.copQueueList.innerHTML = '<span class="queue-empty">None (Idle)</span>';
    } else {
      this.copQueueList.innerHTML = stops.map((f) => {
        const isCar = elv.carRequests.has(f);
        return `<span class="queue-chip ${isCar ? "queue-chip--car" : "queue-chip--hall"}">F${f}</span>`;
      }).join("");
    }
  }
  renderEventLog() {
    const frag = document.createDocumentFragment();
    for (const entry of this.sim.eventLog) {
      const row = document.createElement("div");
      row.className = `log-entry log-entry--${entry.type}`;
      const time = document.createElement("span");
      time.className = "log-time";
      time.textContent = this.formatTime(entry.simTime);
      const msg = document.createElement("span");
      msg.className = "log-msg";
      msg.textContent = entry.message;
      row.appendChild(time);
      row.appendChild(msg);
      frag.appendChild(row);
    }
    this.logList.innerHTML = "";
    this.logList.appendChild(frag);
  }
  getStatusLabel(elv) {
    if (elv.doorState === "OPENING")
      return "OPENING";
    if (elv.doorState === "OPEN")
      return "OPEN";
    if (elv.doorState === "CLOSING")
      return "CLOSING";
    if (Math.abs(elv.velocity) > 0.02) {
      return elv.direction === "UP" ? "UP" : "DOWN";
    }
    return "IDLE";
  }
  getSortedStops(elv) {
    const set = new Set(elv.carRequests);
    for (const key of elv.assignedHallCalls) {
      const call = this.sim.hallCalls.get(key);
      if (call)
        set.add(call.floor);
    }
    const arr = Array.from(set);
    if (elv.direction === "DOWN") {
      arr.sort((a, b) => b - a);
    } else {
      arr.sort((a, b) => a - b);
    }
    return arr;
  }
  formatTime(sec) {
    const mins = Math.floor(sec / 60);
    const rem = sec % 60;
    const mm = String(mins).padStart(2, "0");
    const ss = rem.toFixed(1).padStart(4, "0");
    return `${mm}:${ss}`;
  }
}

// scheduler.ts
function getStoppingDistance(velocity) {
  return velocity * velocity / (2 * PHYSICS.ACCELERATION);
}
function getElevatorStopFloors(elevator, hallCalls) {
  const stops = new Set(elevator.carRequests);
  for (const key of elevator.assignedHallCalls) {
    const call = hallCalls.get(key);
    if (call) {
      stops.add(call.floor);
    }
  }
  return stops;
}
function scoreElevatorForCall(elevator, floor, callDir, hallCalls) {
  const dist = Math.abs(elevator.currentFloor - floor);
  const stops = getElevatorStopFloors(elevator, hallCalls);
  const loadPenalty = stops.size * 1.4;
  if (elevator.direction === "IDLE" && elevator.doorState === "CLOSED" && stops.size === 0) {
    return dist;
  }
  if (dist < 0.05 && Math.abs(elevator.velocity) < 0.05) {
    if (elevator.direction === "IDLE" || elevator.direction === callDir) {
      return 0;
    }
  }
  const stoppingDist = getStoppingDistance(elevator.velocity);
  if (elevator.direction === "UP") {
    const canStopOnWay = floor >= elevator.currentFloor + stoppingDist - 0.08;
    if (callDir === "UP" && canStopOnWay) {
      return dist + loadPenalty * 0.5;
    }
    const highestStop = Math.max(elevator.currentFloor, ...Array.from(stops), elevator.targetFloor ?? elevator.currentFloor);
    const travelToPeak = Math.max(0, highestStop - elevator.currentFloor);
    const returnDist = Math.abs(highestStop - floor);
    return travelToPeak + returnDist + FLOOR_COUNT * 0.4 + loadPenalty;
  }
  if (elevator.direction === "DOWN") {
    const canStopOnWay = floor <= elevator.currentFloor - stoppingDist + 0.08;
    if (callDir === "DOWN" && canStopOnWay) {
      return dist + loadPenalty * 0.5;
    }
    const lowestStop = Math.min(elevator.currentFloor, ...Array.from(stops), elevator.targetFloor ?? elevator.currentFloor);
    const travelToBottom = Math.max(0, elevator.currentFloor - lowestStop);
    const returnDist = Math.abs(floor - lowestStop);
    return travelToBottom + returnDist + FLOOR_COUNT * 0.4 + loadPenalty;
  }
  return dist + 1 + loadPenalty;
}
function selectBestElevator(elevators, floor, callDir, hallCalls) {
  let best = elevators[0];
  let bestScore = Number.POSITIVE_INFINITY;
  for (const elevator of elevators) {
    const score = scoreElevatorForCall(elevator, floor, callDir, hallCalls);
    if (score < bestScore) {
      bestScore = score;
      best = elevator;
    }
  }
  return best;
}
function computeNextTarget(elevator, hallCalls) {
  const stops = getElevatorStopFloors(elevator, hallCalls);
  if (stops.size === 0) {
    return { targetFloor: null, direction: "IDLE" };
  }
  const stoppingDist = getStoppingDistance(elevator.velocity);
  const stopList = Array.from(stops);
  const findNextUp = (minFloor) => {
    const candidates = stopList.filter((f) => f >= minFloor);
    if (candidates.length === 0)
      return null;
    const sameDirOrCar = candidates.filter((f) => elevator.carRequests.has(f) || elevator.assignedHallCalls.has(`${f}:UP`));
    if (sameDirOrCar.length > 0) {
      return Math.min(...sameDirOrCar);
    }
    return Math.max(...candidates);
  };
  const findNextDown = (maxFloor) => {
    const candidates = stopList.filter((f) => f <= maxFloor);
    if (candidates.length === 0)
      return null;
    const sameDirOrCar = candidates.filter((f) => elevator.carRequests.has(f) || elevator.assignedHallCalls.has(`${f}:DOWN`));
    if (sameDirOrCar.length > 0) {
      return Math.max(...sameDirOrCar);
    }
    return Math.min(...candidates);
  };
  if (elevator.direction === "UP") {
    const minReachable = elevator.velocity > 0.05 ? elevator.currentFloor + stoppingDist - 0.08 : elevator.currentFloor - 0.01;
    const upTarget = findNextUp(minReachable);
    if (upTarget !== null) {
      return { targetFloor: upTarget, direction: "UP" };
    }
    const downTarget = findNextDown(elevator.currentFloor + 0.01);
    if (downTarget !== null) {
      return { targetFloor: downTarget, direction: "DOWN" };
    }
  } else if (elevator.direction === "DOWN") {
    const maxReachable = elevator.velocity < -0.05 ? elevator.currentFloor - stoppingDist + 0.08 : elevator.currentFloor + 0.01;
    const downTarget = findNextDown(maxReachable);
    if (downTarget !== null) {
      return { targetFloor: downTarget, direction: "DOWN" };
    }
    const upTarget = findNextUp(elevator.currentFloor - 0.01);
    if (upTarget !== null) {
      return { targetFloor: upTarget, direction: "UP" };
    }
  }
  let nearest = stopList[0];
  let nearestDist = Math.abs(nearest - elevator.currentFloor);
  for (const f of stopList) {
    const d = Math.abs(f - elevator.currentFloor);
    if (d < nearestDist) {
      nearestDist = d;
      nearest = f;
    }
  }
  if (Math.abs(nearest - elevator.currentFloor) < 0.02) {
    if (elevator.assignedHallCalls.has(`${nearest}:UP`)) {
      return { targetFloor: nearest, direction: "UP" };
    }
    if (elevator.assignedHallCalls.has(`${nearest}:DOWN`)) {
      return { targetFloor: nearest, direction: "DOWN" };
    }
    return { targetFloor: nearest, direction: "IDLE" };
  }
  return {
    targetFloor: nearest,
    direction: nearest > elevator.currentFloor ? "UP" : "DOWN"
  };
}

// simulation.ts
class ElevatorSimulation {
  elevators = [];
  hallCalls = new Map;
  eventLog = [];
  simTime = 0;
  paused = false;
  speedMultiplier = 1;
  nextEventId = 1;
  totalWaitTime = 0;
  maxWaitTime = 0;
  servedHallCalls = 0;
  constructor() {
    this.reset();
  }
  reset() {
    this.elevators = [];
    for (let i = 0;i < ELEVATOR_COUNT; i++) {
      this.elevators.push({
        id: i,
        currentFloor: 0,
        velocity: 0,
        targetFloor: null,
        direction: "IDLE",
        doorState: "CLOSED",
        doorProgress: 0,
        dwellRemaining: 0,
        carRequests: new Set,
        assignedHallCalls: new Set,
        tripsCompleted: 0,
        floorsTraveled: 0,
        arrivalFlashTimer: 0
      });
    }
    this.hallCalls.clear();
    this.eventLog = [];
    this.simTime = 0;
    this.totalWaitTime = 0;
    this.maxWaitTime = 0;
    this.servedHallCalls = 0;
    this.addLog("system", `Initialized ${FLOOR_COUNT} floors (0–${FLOOR_COUNT - 1}) & ${ELEVATOR_COUNT} elevators.`);
  }
  addLog(type, message) {
    this.eventLog.unshift({
      id: this.nextEventId++,
      simTime: this.simTime,
      type,
      message
    });
    if (this.eventLog.length > MAX_EVENT_LOG) {
      this.eventLog.length = MAX_EVENT_LOG;
    }
  }
  requestHallCall(floor, direction) {
    if (floor < 0 || floor >= FLOOR_COUNT)
      return;
    if (floor === 0 && direction === "DOWN")
      return;
    if (floor === FLOOR_COUNT - 1 && direction === "UP")
      return;
    const key = `${floor}:${direction}`;
    if (this.hallCalls.has(key))
      return;
    const immediate = this.elevators.find((e) => Math.abs(e.currentFloor - floor) < 0.04 && Math.abs(e.velocity) < 0.05 && (e.direction === "IDLE" || e.direction === direction));
    if (immediate) {
      immediate.currentFloor = floor;
      immediate.velocity = 0;
      immediate.arrivalFlashTimer = PHYSICS.ARRIVAL_FLASH_DURATION;
      if (immediate.doorState === "CLOSED" || immediate.doorState === "CLOSING") {
        immediate.doorState = "OPENING";
      } else if (immediate.doorState === "OPEN") {
        immediate.dwellRemaining = PHYSICS.DOOR_DWELL_DURATION;
      }
      this.servedHallCalls++;
      this.addLog("arrival", `F${floor} ${direction === "UP" ? "▲" : "▼"} served immediately by ELV ${immediate.id}`);
      return;
    }
    const call = {
      key,
      floor,
      direction,
      createdAt: this.simTime,
      assignedElevatorId: null
    };
    this.hallCalls.set(key, call);
    const chosen = selectBestElevator(this.elevators, floor, direction, this.hallCalls);
    call.assignedElevatorId = chosen.id;
    chosen.assignedHallCalls.add(key);
    this.addLog("dispatch", `F${floor} ${direction === "UP" ? "▲" : "▼"} called → ELV ${chosen.id} dispatched`);
    if (chosen.doorState === "CLOSED") {
      this.updateElevatorTarget(chosen);
    }
  }
  requestCarFloor(elevatorId, floor) {
    const elevator = this.elevators[elevatorId];
    if (!elevator || floor < 0 || floor >= FLOOR_COUNT)
      return;
    if (Math.abs(elevator.currentFloor - floor) < 0.04 && Math.abs(elevator.velocity) < 0.05) {
      elevator.currentFloor = floor;
      if (elevator.doorState === "CLOSED" || elevator.doorState === "CLOSING") {
        elevator.doorState = "OPENING";
      } else if (elevator.doorState === "OPEN") {
        elevator.dwellRemaining = PHYSICS.DOOR_DWELL_DURATION;
      }
      return;
    }
    if (elevator.carRequests.has(floor))
      return;
    elevator.carRequests.add(floor);
    this.addLog("cabin", `ELV ${elevatorId} cabin button F${floor} pressed`);
    if (elevator.doorState === "CLOSED") {
      this.updateElevatorTarget(elevator);
    }
  }
  holdDoorOpen(elevatorId) {
    const elevator = this.elevators[elevatorId];
    if (!elevator)
      return;
    if (Math.abs(elevator.velocity) > 0.05)
      return;
    if (elevator.doorState === "CLOSED" || elevator.doorState === "CLOSING") {
      elevator.doorState = "OPENING";
    } else if (elevator.doorState === "OPEN") {
      elevator.dwellRemaining = PHYSICS.DOOR_DWELL_DURATION;
    }
  }
  closeDoorNow(elevatorId) {
    const elevator = this.elevators[elevatorId];
    if (!elevator)
      return;
    if (elevator.doorState === "OPEN") {
      elevator.dwellRemaining = 0;
      elevator.doorState = "CLOSING";
    }
  }
  triggerRandomCall() {
    const floor = Math.floor(Math.random() * FLOOR_COUNT);
    let dir;
    if (floor === 0) {
      dir = "UP";
    } else if (floor === FLOOR_COUNT - 1) {
      dir = "DOWN";
    } else {
      dir = Math.random() < 0.5 ? "UP" : "DOWN";
    }
    this.requestHallCall(floor, dir);
  }
  triggerRushHour() {
    const burstCount = Math.min(6, Math.max(4, Math.floor(FLOOR_COUNT * 0.6)));
    for (let i = 0;i < burstCount; i++) {
      this.triggerRandomCall();
    }
    for (let i = 0;i < Math.min(2, ELEVATOR_COUNT); i++) {
      const elvId = Math.floor(Math.random() * ELEVATOR_COUNT);
      const dest = Math.floor(Math.random() * FLOOR_COUNT);
      this.requestCarFloor(elvId, dest);
    }
    this.addLog("system", "Rush hour traffic burst injected");
  }
  step(dtSeconds) {
    if (this.paused)
      return;
    const clampedDt = Math.min(dtSeconds, 0.1) * this.speedMultiplier;
    if (clampedDt <= 0)
      return;
    this.simTime += clampedDt;
    for (const elevator of this.elevators) {
      this.stepElevator(elevator, clampedDt);
    }
  }
  stepElevator(elevator, dt) {
    if (elevator.arrivalFlashTimer > 0) {
      elevator.arrivalFlashTimer = Math.max(0, elevator.arrivalFlashTimer - dt);
    }
    if (elevator.doorState !== "CLOSED") {
      elevator.velocity = 0;
      if (elevator.doorState === "OPENING") {
        elevator.doorProgress += dt / PHYSICS.DOOR_OPEN_DURATION;
        if (elevator.doorProgress >= 1) {
          elevator.doorProgress = 1;
          elevator.doorState = "OPEN";
          elevator.dwellRemaining = PHYSICS.DOOR_DWELL_DURATION;
        }
      } else if (elevator.doorState === "OPEN") {
        elevator.dwellRemaining -= dt;
        if (elevator.dwellRemaining <= 0) {
          elevator.dwellRemaining = 0;
          elevator.doorState = "CLOSING";
        }
      } else if (elevator.doorState === "CLOSING") {
        elevator.doorProgress -= dt / PHYSICS.DOOR_CLOSE_DURATION;
        if (elevator.doorProgress <= 0) {
          elevator.doorProgress = 0;
          elevator.doorState = "CLOSED";
          this.updateElevatorTarget(elevator);
        }
      }
      return;
    }
    this.updateElevatorTarget(elevator);
    if (elevator.targetFloor === null) {
      elevator.velocity = 0;
      elevator.direction = "IDLE";
      return;
    }
    const target = elevator.targetFloor;
    const delta = target - elevator.currentFloor;
    const absDelta = Math.abs(delta);
    if (absDelta < 0.015 && Math.abs(elevator.velocity) < 0.3) {
      this.arriveAtFloor(elevator, target);
      return;
    }
    const desiredSign = Math.sign(delta);
    const stoppingDist = getStoppingDistance(elevator.velocity);
    let accel = 0;
    if (Math.sign(elevator.velocity) !== desiredSign && Math.abs(elevator.velocity) > 0.01) {
      accel = desiredSign * PHYSICS.ACCELERATION;
    } else if (absDelta <= stoppingDist + 0.02) {
      accel = -desiredSign * PHYSICS.ACCELERATION;
    } else {
      accel = desiredSign * PHYSICS.ACCELERATION;
    }
    let nextVelocity = elevator.velocity + accel * dt;
    if (Math.abs(nextVelocity) > PHYSICS.MAX_SPEED) {
      nextVelocity = Math.sign(nextVelocity) * PHYSICS.MAX_SPEED;
    }
    if (absDelta < 0.08 && Math.abs(nextVelocity) < 0.25) {
      nextVelocity = desiredSign * 0.25;
    }
    const prevFloor = elevator.currentFloor;
    const avgVelocity = (elevator.velocity + nextVelocity) * 0.5;
    let nextFloor = prevFloor + avgVelocity * dt;
    nextFloor = Math.max(0, Math.min(FLOOR_COUNT - 1, nextFloor));
    const crossedTarget = prevFloor <= target && nextFloor >= target || prevFloor >= target && nextFloor <= target;
    if (crossedTarget) {
      elevator.floorsTraveled += Math.abs(target - prevFloor);
      this.arriveAtFloor(elevator, target);
    } else {
      elevator.floorsTraveled += Math.abs(nextFloor - prevFloor);
      elevator.currentFloor = nextFloor;
      elevator.velocity = nextVelocity;
      elevator.direction = nextFloor > prevFloor ? "UP" : "DOWN";
    }
  }
  arriveAtFloor(elevator, floor) {
    elevator.currentFloor = floor;
    elevator.velocity = 0;
    elevator.targetFloor = null;
    elevator.doorState = "OPENING";
    elevator.doorProgress = 0;
    elevator.arrivalFlashTimer = PHYSICS.ARRIVAL_FLASH_DURATION;
    elevator.tripsCompleted++;
    const clearedReasons = [];
    if (elevator.carRequests.delete(floor)) {
      clearedReasons.push("cabin");
    }
    const upKey = `${floor}:UP`;
    const downKey = `${floor}:DOWN`;
    const hasUp = elevator.assignedHallCalls.has(upKey);
    const hasDown = elevator.assignedHallCalls.has(downKey);
    if (hasUp && (elevator.direction === "UP" || !hasDown || !this.hasStopsBeyond(elevator, floor, "DOWN"))) {
      this.completeHallCall(elevator, upKey);
      clearedReasons.push("▲");
    }
    if (hasDown && (elevator.direction === "DOWN" || !hasUp || !this.hasStopsBeyond(elevator, floor, "UP"))) {
      this.completeHallCall(elevator, downKey);
      clearedReasons.push("▼");
    }
    const nextPlan = computeNextTarget(elevator, this.hallCalls);
    elevator.direction = nextPlan.direction;
    const tag = clearedReasons.length > 0 ? ` (${clearedReasons.join(", ")})` : "";
    this.addLog("arrival", `ELV ${elevator.id} arrived at F${floor}${tag}`);
  }
  hasStopsBeyond(elevator, floor, dir) {
    for (const f of elevator.carRequests) {
      if (dir === "UP" && f > floor)
        return true;
      if (dir === "DOWN" && f < floor)
        return true;
    }
    for (const key of elevator.assignedHallCalls) {
      const call = this.hallCalls.get(key);
      if (!call)
        continue;
      if (dir === "UP" && call.floor > floor)
        return true;
      if (dir === "DOWN" && call.floor < floor)
        return true;
    }
    return false;
  }
  completeHallCall(elevator, key) {
    elevator.assignedHallCalls.delete(key);
    const call = this.hallCalls.get(key);
    if (call) {
      const wait = Math.max(0, this.simTime - call.createdAt);
      this.totalWaitTime += wait;
      if (wait > this.maxWaitTime) {
        this.maxWaitTime = wait;
      }
      this.servedHallCalls++;
      this.hallCalls.delete(key);
    }
  }
  updateElevatorTarget(elevator) {
    const plan = computeNextTarget(elevator, this.hallCalls);
    elevator.targetFloor = plan.targetFloor;
    elevator.direction = plan.direction;
  }
  getMetrics() {
    let tripsCompleted = 0;
    let activeCarRequests = 0;
    let totalFloorsTraveled = 0;
    for (const e of this.elevators) {
      tripsCompleted += e.tripsCompleted;
      activeCarRequests += e.carRequests.size;
      totalFloorsTraveled += e.floorsTraveled;
    }
    return {
      simTime: this.simTime,
      tripsCompleted,
      activeHallCalls: this.hallCalls.size,
      activeCarRequests,
      avgWaitTime: this.servedHallCalls > 0 ? this.totalWaitTime / this.servedHallCalls : 0,
      maxWaitTime: this.maxWaitTime,
      servedHallCalls: this.servedHallCalls,
      totalFloorsTraveled
    };
  }
}

// script.ts
function bootstrap() {
  const simulation = new ElevatorSimulation;
  const renderer = new SimulatorRenderer(simulation);
  let lastTimestamp = performance.now();
  const tick = (now) => {
    const dt = (now - lastTimestamp) / 1000;
    lastTimestamp = now;
    simulation.step(dt);
    renderer.render();
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  window.addEventListener("keydown", (event) => {
    if (event.code === "Space" && document.activeElement === document.body) {
      event.preventDefault();
      simulation.paused = !simulation.paused;
      renderer.render();
    }
  });
}
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", bootstrap);
} else {
  bootstrap();
}
