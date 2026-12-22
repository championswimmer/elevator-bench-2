import { ElevatorSim } from './engine';
import { ELEVATOR_COUNT, FLOOR_COUNT, FLOOR_HEIGHT_PX } from './config';

const ARROWS = ['▼', '·', '▲']; // index by dir + 1

interface FloorRowEls {
  row: HTMLElement;
  badge: HTMLElement;
  up: HTMLButtonElement;
  down: HTMLButtonElement;
}

interface CarEls {
  root: HTMLElement;
  display: HTMLElement;
  load: HTMLElement;
  doorLeft: HTMLElement;
  doorRight: HTMLElement;
}

export function createUI(sim: ElevatorSim): { start: () => void } {
  let speed = 1;
  let paused = false;
  let autoTraffic = false;
  let lastTrafficAt = 0;
  let panelElevatorId: number | null = null;

  const floorList = mustGet<HTMLElement>('floor-list');
  const shafts = mustGet<HTMLElement>('shafts');
  const metrics = mustGet<HTMLElement>('metrics');
  const pauseBtn = mustGet<HTMLButtonElement>('pause-btn');
  const resetBtn = mustGet<HTMLButtonElement>('reset-btn');
  const trafficToggle = mustGet<HTMLInputElement>('traffic-toggle');
  const speedGroup = mustGet<HTMLElement>('speed-group');
  const carPanel = mustGet<HTMLElement>('car-panel');
  const carPanelTitle = mustGet<HTMLElement>('car-panel-title');
  const carPanelFloor = mustGet<HTMLElement>('car-panel-floor');
  const carPanelArrow = mustGet<HTMLElement>('car-panel-arrow');
  const carPanelLoad = mustGet<HTMLElement>('car-panel-load');
  const carPanelButtons = mustGet<HTMLElement>('car-panel-buttons');
  const carPanelClose = mustGet<HTMLButtonElement>('car-panel-close');
  const doorOpenBtn = mustGet<HTMLButtonElement>('door-open-btn');
  const doorCloseBtn = mustGet<HTMLButtonElement>('door-close-btn');

  // ---- static DOM construction ----

  const floorRows: FloorRowEls[] = [];
  for (let f = FLOOR_COUNT - 1; f >= 0; f--) {
    const row = document.createElement('div');
    row.className = 'floor-row';

    const label = document.createElement('div');
    label.className = 'floor-label';
    label.innerHTML = f === 0 ? '0<small>Ground</small>' : `${f}`;

    const badge = document.createElement('span');
    badge.className = 'waiting-badge';
    badge.textContent = '0';

    const up = document.createElement('button');
    up.className = 'call-btn';
    up.textContent = '▲';
    up.title = `Call elevator up from floor ${f}`;
    up.addEventListener('click', () => sim.requestHallCall(f, 1));

    const down = document.createElement('button');
    down.className = 'call-btn';
    down.textContent = '▼';
    down.title = `Call elevator down from floor ${f}`;
    down.addEventListener('click', () => sim.requestHallCall(f, -1));

    row.append(label, badge, up, down);
    floorList.append(row);
    floorRows[f] = { row, badge, up, down };
  }

  const cars: CarEls[] = [];
  for (let i = 0; i < ELEVATOR_COUNT; i++) {
    const shaft = document.createElement('div');
    shaft.className = 'shaft';
    shaft.style.height = `${FLOOR_COUNT * FLOOR_HEIGHT_PX}px`;

    const car = document.createElement('div');
    car.className = 'car';
    car.title = `Elevator ${i} — click for controls`;

    const display = document.createElement('div');
    display.className = 'car-display';

    const load = document.createElement('div');
    load.className = 'car-load';

    const doorLeft = document.createElement('div');
    doorLeft.className = 'door left';
    const doorRight = document.createElement('div');
    doorRight.className = 'door right';

    car.append(doorLeft, doorRight, display, load);
    car.addEventListener('click', () => openPanel(i));
    shaft.append(car);
    shafts.append(shaft);
    cars[i] = { root: car, display, load, doorLeft, doorRight };
  }

  const floorPanelButtons: HTMLButtonElement[] = [];
  for (let f = FLOOR_COUNT - 1; f >= 0; f--) {
    const btn = document.createElement('button');
    btn.className = 'floor-btn';
    btn.textContent = `${f}`;
    btn.addEventListener('click', () => {
      if (panelElevatorId !== null) sim.requestCarCall(panelElevatorId, f);
    });
    carPanelButtons.append(btn);
    floorPanelButtons[f] = btn;
  }

  // ---- controls ----

  pauseBtn.addEventListener('click', () => {
    paused = !paused;
    pauseBtn.textContent = paused ? 'Resume' : 'Pause';
    pauseBtn.classList.toggle('active', paused);
  });

  resetBtn.addEventListener('click', () => {
    sim.reset();
    lastTrafficAt = 0;
  });

  trafficToggle.addEventListener('change', () => {
    autoTraffic = trafficToggle.checked;
  });

  speedGroup.addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    if (!target.classList.contains('speed-btn')) return;
    speed = Number(target.dataset.speed);
    for (const btn of speedGroup.querySelectorAll('.speed-btn')) {
      btn.classList.toggle('active', btn === target);
    }
  });

  carPanelClose.addEventListener('click', () => {
    panelElevatorId = null;
    carPanel.hidden = true;
  });

  doorOpenBtn.addEventListener('click', () => {
    if (panelElevatorId !== null) sim.requestDoorOpen(panelElevatorId);
  });

  doorCloseBtn.addEventListener('click', () => {
    if (panelElevatorId !== null) sim.requestDoorClose(panelElevatorId);
  });

  function openPanel(elevatorId: number): void {
    panelElevatorId = elevatorId;
    carPanel.hidden = false;
    carPanelTitle.textContent = `Elevator ${elevatorId}`;
  }

  // ---- per-frame rendering ----

  function render(): void {
    for (let f = 0; f < FLOOR_COUNT; f++) {
      const els = floorRows[f];
      const waiting = sim.waitingCount(f);
      els.badge.textContent = `${waiting}`;
      els.badge.classList.toggle('has-waiters', waiting > 0);
      els.up.classList.toggle('active', sim.hasCall(f, 1));
      els.down.classList.toggle('active', sim.hasCall(f, -1));
    }

    for (const car of sim.elevators) {
      const els = cars[car.id];
      els.root.style.transform = `translateY(${-car.pos * FLOOR_HEIGHT_PX}px)`;
      const doorWidth = 50 * (1 - car.doorProgress);
      els.doorLeft.style.width = `${doorWidth}%`;
      els.doorRight.style.width = `${doorWidth}%`;
      els.display.textContent = `${Math.round(car.pos)} ${ARROWS[car.dir + 1]}`;
      els.load.textContent = car.passengers.length > 0 ? `● ${car.passengers.length}` : '';
    }

    const avgWait = sim.metrics.waitCount > 0 ? sim.metrics.waitSum / sim.metrics.waitCount : 0;
    metrics.innerHTML =
      `<span>Trips completed: <b>${sim.metrics.tripsCompleted}</b></span>` +
      `<span>Avg wait: <b>${avgWait.toFixed(1)}s</b></span>` +
      `<span>Active calls: <b>${sim.hallCalls.length}</b></span>` +
      `<span>Distance: <b>${sim.metrics.distance.toFixed(0)} fl</b></span>` +
      `<span>Sim time: <b>${sim.time.toFixed(0)}s</b></span>`;

    if (panelElevatorId !== null) {
      const car = sim.elevators[panelElevatorId];
      carPanelFloor.textContent = `${Math.round(car.pos)}`;
      carPanelArrow.textContent = ARROWS[car.dir + 1];
      carPanelLoad.textContent = `${car.passengers.length} passenger${car.passengers.length === 1 ? '' : 's'}`;
      for (let f = 0; f < FLOOR_COUNT; f++) {
        floorPanelButtons[f].classList.toggle('active', car.stops.has(f));
      }
    }
  }

  function spawnRandomTraffic(): void {
    const floor = Math.floor(Math.random() * FLOOR_COUNT);
    const direction = floor === 0 ? 1 : floor === FLOOR_COUNT - 1 ? -1 : Math.random() < 0.5 ? 1 : -1;
    sim.requestHallCall(floor, direction as 1 | -1);
  }

  function start(): void {
    let last = performance.now();
    const frame = (now: number) => {
      const dt = Math.min((now - last) / 1000, 0.1); // clamp tab-switch jumps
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

function mustGet<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
}
