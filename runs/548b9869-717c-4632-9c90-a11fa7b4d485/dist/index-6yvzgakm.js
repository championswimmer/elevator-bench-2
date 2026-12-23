// config.ts
var FLOOR_COUNT = 10;
var ELEVATOR_COUNT = 4;
var FLOOR_HEIGHT_PX = 64;
var ELEVATOR_SPEED = 1.8;
var DOOR_MOVE_TIME = 1;
var DOOR_DWELL_TIME = 2.2;
var MAX_PASSENGERS_PER_CALL = 3;

// engine.ts
class ElevatorSim {
  elevators = [];
  hallCalls = [];
  time = 0;
  metrics = { tripsCompleted: 0, waitSum: 0, waitCount: 0, distance: 0 };
  constructor() {
    this.reset();
  }
  reset() {
    this.elevators = [];
    for (let i = 0;i < ELEVATOR_COUNT; i++) {
      this.elevators.push({
        id: i,
        pos: 0,
        dir: 0,
        lastDir: 1,
        state: "idle",
        stops: new Set,
        passengers: [],
        doorProgress: 0,
        dwellLeft: 0
      });
    }
    this.hallCalls = [];
    this.time = 0;
    this.metrics = { tripsCompleted: 0, waitSum: 0, waitCount: 0, distance: 0 };
  }
  hasCall(floor, direction) {
    return this.hallCalls.some((c) => c.floor === floor && c.direction === direction);
  }
  waitingCount(floor) {
    return this.hallCalls.filter((c) => c.floor === floor).length;
  }
  requestHallCall(floor, direction) {
    if (floor < 0 || floor >= FLOOR_COUNT)
      return;
    if (floor === 0 && direction === -1)
      return;
    if (floor === FLOOR_COUNT - 1 && direction === 1)
      return;
    if (this.hasCall(floor, direction))
      return;
    const car = this.pickElevator(floor, direction);
    this.hallCalls.push({ floor, direction, assignedTo: car.id, createdAt: this.time });
    car.stops.add(floor);
    this.wake(car);
  }
  requestCarCall(elevatorId, floor) {
    const car = this.elevators[elevatorId];
    if (!car || floor < 0 || floor >= FLOOR_COUNT)
      return;
    car.stops.add(floor);
    this.wake(car);
  }
  requestDoorOpen(elevatorId) {
    const car = this.elevators[elevatorId];
    if (!car)
      return;
    if (car.state === "dwell") {
      car.dwellLeft = DOOR_DWELL_TIME;
    } else if (car.state === "closing") {
      car.state = "dwell";
      car.dwellLeft = DOOR_DWELL_TIME;
    } else if (car.state === "idle" && car.doorProgress === 0) {
      car.state = "opening";
    }
  }
  requestDoorClose(elevatorId) {
    const car = this.elevators[elevatorId];
    if (!car)
      return;
    if (car.state === "dwell" || car.state === "opening") {
      car.state = "closing";
    }
  }
  tick(dt) {
    if (dt <= 0)
      return;
    this.time += dt;
    for (const car of this.elevators)
      this.tickElevator(car, dt);
  }
  wake(car) {
    if (car.state === "idle")
      car.state = "moving";
  }
  pickElevator(floor, direction) {
    let best = null;
    let bestCost = Infinity;
    for (const car of this.elevators) {
      const dist = Math.abs(car.pos - floor);
      let cost;
      if (car.state === "idle") {
        cost = dist + 1;
      } else if ((car.state === "opening" || car.state === "dwell" || car.state === "closing") && dist < 0.01) {
        cost = 0.5;
      } else if (car.dir !== 0 && car.dir === direction && (floor - car.pos) * direction > 0) {
        cost = dist + 1;
      } else {
        cost = dist + FLOOR_COUNT * 2 + 1;
      }
      if (cost < bestCost) {
        bestCost = cost;
        best = car;
      }
    }
    return best;
  }
  tickElevator(car, dt) {
    switch (car.state) {
      case "idle": {
        if (car.stops.size > 0)
          car.state = "moving";
        break;
      }
      case "moving": {
        if (car.stops.size === 0) {
          car.state = "idle";
          car.dir = 0;
          break;
        }
        const target = this.nextTarget(car);
        if (target === null) {
          car.state = "idle";
          car.dir = 0;
          break;
        }
        const diff = target - car.pos;
        car.dir = diff > 0 ? 1 : -1;
        const step = ELEVATOR_SPEED * dt;
        if (Math.abs(diff) <= step) {
          this.metrics.distance += Math.abs(diff);
          car.pos = target;
          this.arrive(car, target);
        } else {
          car.pos += Math.sign(diff) * step;
          this.metrics.distance += step;
        }
        break;
      }
      case "opening": {
        car.doorProgress = Math.min(1, car.doorProgress + dt / DOOR_MOVE_TIME);
        if (car.doorProgress >= 1) {
          car.state = "dwell";
          car.dwellLeft = DOOR_DWELL_TIME;
        }
        break;
      }
      case "dwell": {
        car.dwellLeft -= dt;
        if (car.dwellLeft <= 0)
          car.state = "closing";
        break;
      }
      case "closing": {
        car.doorProgress = Math.max(0, car.doorProgress - dt / DOOR_MOVE_TIME);
        if (car.doorProgress <= 0) {
          if (car.stops.size > 0) {
            car.state = "moving";
          } else {
            car.state = "idle";
            car.dir = 0;
          }
        }
        break;
      }
    }
  }
  nextTarget(car) {
    if (car.stops.size === 0)
      return null;
    let best = null;
    let bestDist = Infinity;
    if (car.dir === 0) {
      for (const s of car.stops) {
        const d = Math.abs(s - car.pos);
        if (d < bestDist) {
          bestDist = d;
          best = s;
        }
      }
      return best;
    }
    for (const s of car.stops) {
      const ahead = (s - car.pos) * car.dir;
      if (ahead >= 0 && ahead < bestDist) {
        bestDist = ahead;
        best = s;
      }
    }
    if (best !== null)
      return best;
    for (const s of car.stops) {
      const d = Math.abs(s - car.pos);
      if (d < bestDist) {
        bestDist = d;
        best = s;
      }
    }
    return best;
  }
  arrive(car, floor) {
    if (car.dir !== 0)
      car.lastDir = car.dir;
    car.stops.delete(floor);
    car.passengers = car.passengers.filter((p) => {
      if (p.dest === floor) {
        this.metrics.tripsCompleted++;
        return false;
      }
      return true;
    });
    const remaining = [];
    for (const call of this.hallCalls) {
      if (call.floor === floor && call.assignedTo === car.id) {
        this.metrics.waitSum += this.time - call.createdAt;
        this.metrics.waitCount++;
        const group = 1 + Math.floor(Math.random() * MAX_PASSENGERS_PER_CALL);
        for (let i = 0;i < group; i++) {
          let dest = floor;
          while (dest === floor)
            dest = Math.floor(Math.random() * FLOOR_COUNT);
          car.passengers.push({ dest });
          car.stops.add(dest);
        }
      } else {
        remaining.push(call);
      }
    }
    this.hallCalls = remaining;
    car.state = "opening";
  }
}

// ui.ts
var ARROWS = ["▼", "·", "▲"];
function createUI(sim) {
  let speed = 1;
  let paused = false;
  let autoTraffic = false;
  let lastTrafficAt = 0;
  let panelElevatorId = null;
  const floorList = mustGet("floor-list");
  const shafts = mustGet("shafts");
  const metrics = mustGet("metrics");
  const pauseBtn = mustGet("pause-btn");
  const resetBtn = mustGet("reset-btn");
  const trafficToggle = mustGet("traffic-toggle");
  const speedGroup = mustGet("speed-group");
  const carPanel = mustGet("car-panel");
  const carPanelTitle = mustGet("car-panel-title");
  const carPanelFloor = mustGet("car-panel-floor");
  const carPanelArrow = mustGet("car-panel-arrow");
  const carPanelLoad = mustGet("car-panel-load");
  const carPanelButtons = mustGet("car-panel-buttons");
  const carPanelClose = mustGet("car-panel-close");
  const doorOpenBtn = mustGet("door-open-btn");
  const doorCloseBtn = mustGet("door-close-btn");
  const floorRows = [];
  for (let f = FLOOR_COUNT - 1;f >= 0; f--) {
    const row = document.createElement("div");
    row.className = "floor-row";
    const label = document.createElement("div");
    label.className = "floor-label";
    label.innerHTML = f === 0 ? "0<small>Ground</small>" : `${f}`;
    const badge = document.createElement("span");
    badge.className = "waiting-badge";
    badge.textContent = "0";
    const up = document.createElement("button");
    up.className = "call-btn";
    up.textContent = "▲";
    up.title = `Call elevator up from floor ${f}`;
    up.addEventListener("click", () => sim.requestHallCall(f, 1));
    const down = document.createElement("button");
    down.className = "call-btn";
    down.textContent = "▼";
    down.title = `Call elevator down from floor ${f}`;
    down.addEventListener("click", () => sim.requestHallCall(f, -1));
    row.append(label, badge, up, down);
    floorList.append(row);
    floorRows[f] = { row, badge, up, down };
  }
  const cars = [];
  for (let i = 0;i < ELEVATOR_COUNT; i++) {
    const shaft = document.createElement("div");
    shaft.className = "shaft";
    shaft.style.height = `${FLOOR_COUNT * FLOOR_HEIGHT_PX}px`;
    const car = document.createElement("div");
    car.className = "car";
    car.title = `Elevator ${i} — click for controls`;
    const display = document.createElement("div");
    display.className = "car-display";
    const load = document.createElement("div");
    load.className = "car-load";
    const doorLeft = document.createElement("div");
    doorLeft.className = "door left";
    const doorRight = document.createElement("div");
    doorRight.className = "door right";
    car.append(doorLeft, doorRight, display, load);
    car.addEventListener("click", () => openPanel(i));
    shaft.append(car);
    shafts.append(shaft);
    cars[i] = { root: car, display, load, doorLeft, doorRight };
  }
  const floorPanelButtons = [];
  for (let f = FLOOR_COUNT - 1;f >= 0; f--) {
    const btn = document.createElement("button");
    btn.className = "floor-btn";
    btn.textContent = `${f}`;
    btn.addEventListener("click", () => {
      if (panelElevatorId !== null)
        sim.requestCarCall(panelElevatorId, f);
    });
    carPanelButtons.append(btn);
    floorPanelButtons[f] = btn;
  }
  pauseBtn.addEventListener("click", () => {
    paused = !paused;
    pauseBtn.textContent = paused ? "Resume" : "Pause";
    pauseBtn.classList.toggle("active", paused);
  });
  resetBtn.addEventListener("click", () => {
    sim.reset();
    lastTrafficAt = 0;
  });
  trafficToggle.addEventListener("change", () => {
    autoTraffic = trafficToggle.checked;
  });
  speedGroup.addEventListener("click", (e) => {
    const target = e.target;
    if (!target.classList.contains("speed-btn"))
      return;
    speed = Number(target.dataset.speed);
    for (const btn of speedGroup.querySelectorAll(".speed-btn")) {
      btn.classList.toggle("active", btn === target);
    }
  });
  carPanelClose.addEventListener("click", () => {
    panelElevatorId = null;
    carPanel.hidden = true;
  });
  doorOpenBtn.addEventListener("click", () => {
    if (panelElevatorId !== null)
      sim.requestDoorOpen(panelElevatorId);
  });
  doorCloseBtn.addEventListener("click", () => {
    if (panelElevatorId !== null)
      sim.requestDoorClose(panelElevatorId);
  });
  function openPanel(elevatorId) {
    panelElevatorId = elevatorId;
    carPanel.hidden = false;
    carPanelTitle.textContent = `Elevator ${elevatorId}`;
  }
  function render() {
    for (let f = 0;f < FLOOR_COUNT; f++) {
      const els = floorRows[f];
      const waiting = sim.waitingCount(f);
      els.badge.textContent = `${waiting}`;
      els.badge.classList.toggle("has-waiters", waiting > 0);
      els.up.classList.toggle("active", sim.hasCall(f, 1));
      els.down.classList.toggle("active", sim.hasCall(f, -1));
    }
    for (const car of sim.elevators) {
      const els = cars[car.id];
      els.root.style.transform = `translateY(${-car.pos * FLOOR_HEIGHT_PX}px)`;
      const doorWidth = 50 * (1 - car.doorProgress);
      els.doorLeft.style.width = `${doorWidth}%`;
      els.doorRight.style.width = `${doorWidth}%`;
      els.display.textContent = `${Math.round(car.pos)} ${ARROWS[car.dir + 1]}`;
      els.load.textContent = car.passengers.length > 0 ? `● ${car.passengers.length}` : "";
    }
    const avgWait = sim.metrics.waitCount > 0 ? sim.metrics.waitSum / sim.metrics.waitCount : 0;
    metrics.innerHTML = `<span>Trips completed: <b>${sim.metrics.tripsCompleted}</b></span>` + `<span>Avg wait: <b>${avgWait.toFixed(1)}s</b></span>` + `<span>Active calls: <b>${sim.hallCalls.length}</b></span>` + `<span>Distance: <b>${sim.metrics.distance.toFixed(0)} fl</b></span>` + `<span>Sim time: <b>${sim.time.toFixed(0)}s</b></span>`;
    if (panelElevatorId !== null) {
      const car = sim.elevators[panelElevatorId];
      carPanelFloor.textContent = `${Math.round(car.pos)}`;
      carPanelArrow.textContent = ARROWS[car.dir + 1];
      carPanelLoad.textContent = `${car.passengers.length} passenger${car.passengers.length === 1 ? "" : "s"}`;
      for (let f = 0;f < FLOOR_COUNT; f++) {
        floorPanelButtons[f].classList.toggle("active", car.stops.has(f));
      }
    }
  }
  function spawnRandomTraffic() {
    const floor = Math.floor(Math.random() * FLOOR_COUNT);
    const direction = floor === 0 ? 1 : floor === FLOOR_COUNT - 1 ? -1 : Math.random() < 0.5 ? 1 : -1;
    sim.requestHallCall(floor, direction);
  }
  function start() {
    let last = performance.now();
    const frame = (now) => {
      const dt = Math.min((now - last) / 1000, 0.1);
      last = now;
      if (!paused) {
        sim.tick(dt * speed);
        if (autoTraffic && sim.time - lastTrafficAt > 2.5) {
          lastTrafficAt = sim.time;
          spawnRandomTraffic();
        }
      }
      render();
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }
  return { start };
}
function mustGet(id) {
  const el = document.getElementById(id);
  if (!el)
    throw new Error(`Missing element #${id}`);
  return el;
}

// script.ts
var sim = new ElevatorSim;
var ui = createUI(sim);
ui.start();
