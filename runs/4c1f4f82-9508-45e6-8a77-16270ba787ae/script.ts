import { ELEVATOR_COUNT, FLOOR_COUNT, Simulator, type Elevator } from './simulation';

const simulation = new Simulator();
let paused = false;
let speed = 1;

function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

function setText(element: HTMLElement, value: string): void {
  if (element.textContent !== value) element.textContent = value;
}

const floorNumber = (floor: number) => String(floor).padStart(2, '0');
const floors = Array.from({ length: FLOOR_COUNT }, (_, floor) => floor);
const cars = simulation.cars;
const carHeadings = byId('shaft-headings');
const shaftBody = byId('shaft-body');
const buildingGrid = byId('building-grid');
const controls = byId('car-controls');

buildingGrid.style.setProperty('--floor-count', String(FLOOR_COUNT));
buildingGrid.style.setProperty('--car-count', String(ELEVATOR_COUNT));
byId('building-summary').textContent = `${FLOOR_COUNT} floors  /  ${ELEVATOR_COUNT} elevators`;
byId('building-caption').textContent = `${FLOOR_COUNT} landings · ${ELEVATOR_COUNT} shafts`;
byId('car-count').textContent = `${ELEVATOR_COUNT} cars`;
byId('total-cars').textContent = `/ ${ELEVATOR_COUNT}`;
controls.style.setProperty('--car-count', String(ELEVATOR_COUNT));

carHeadings.innerHTML = `<span class="column-label">Floor</span><span class="column-label hall-heading">Call</span>` +
  cars.map(car => `<div class="shaft-heading"><span class="shaft-state-dot" id="shaft-dot-${car.id}"></span>Car ${car.id}<span class="shaft-position" id="shaft-position-${car.id}">${floorNumber(car.position)}</span></div>`).join('');

const descendingFloors = [...floors].reverse();
shaftBody.innerHTML = `
  <div class="floor-labels">
    ${descendingFloors.map(floor => `<div class="floor-row" id="floor-row-${floor}"><span>${floorNumber(floor)}</span>${floor === 0 ? '<small>G</small>' : ''}</div>`).join('')}
  </div>
  <div class="hall-controls">
    ${descendingFloors.map(floor => `<div class="hall-row">
      <button type="button" class="hall-button" data-floor="${floor}" data-direction="1" aria-label="Call up from floor ${floor}" aria-pressed="false" ${floor === FLOOR_COUNT - 1 ? 'disabled' : ''}><span aria-hidden="true">↑</span></button>
      <button type="button" class="hall-button" data-floor="${floor}" data-direction="-1" aria-label="Call down from floor ${floor}" aria-pressed="false" ${floor === 0 ? 'disabled' : ''}><span aria-hidden="true">↓</span></button>
    </div>`).join('')}
  </div>
  ${cars.map(car => `<div class="shaft" aria-label="Elevator ${car.id} shaft">
    <div class="shaft-rail rail-left"></div><div class="shaft-rail rail-right"></div>
    <div class="shaft-landings" aria-hidden="true">${floors.map(() => '<div class="landing"><i></i></div>').join('')}</div>
    <div class="cabin idle" id="cabin-${car.id}" aria-hidden="true">
      <div class="cabin-indicator"><span class="cabin-arrow" id="cabin-arrow-${car.id}">–</span><span class="cabin-floor" id="cabin-floor-${car.id}">${floorNumber(car.position)}</span></div>
      <div class="door-frame"><div class="door-interior"></div><div class="door left-door"></div><div class="door right-door"></div></div>
    </div>
  </div>`).join('')}`;

controls.innerHTML = cars.map(car => `
  <article class="car-card" id="car-card-${car.id}">
    <div class="car-card-header">
      <div class="car-identity"><div class="car-number" aria-hidden="true">${floorNumber(car.id)}</div><div><h3>Car ${car.id}</h3><p class="car-location" id="car-location-${car.id}">Floor ${car.position}</p></div></div>
      <span class="car-status idle" id="car-status-${car.id}"><i></i><span>Idle</span></span>
    </div>
    <div class="keypad" role="group" aria-label="Car ${car.id} destination floors">
      ${floors.map(floor => `<button type="button" class="destination-button" data-car="${car.id}" data-floor="${floor}" aria-label="Send car ${car.id} to floor ${floor}" aria-pressed="false">${floor}</button>`).join('')}
    </div>
  </article>`).join('');

const hallButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.hall-button')).map(button => ({
  button,
  floor: Number(button.dataset.floor),
  direction: Number(button.dataset.direction) as -1 | 1,
}));
const floorRows = floors.map(floor => byId(`floor-row-${floor}`));

const carViews = cars.map(car => ({
  cabin: byId(`cabin-${car.id}`),
  indicator: byId(`cabin-arrow-${car.id}`),
  display: byId(`cabin-floor-${car.id}`),
  shaftPosition: byId(`shaft-position-${car.id}`),
  shaftDot: byId(`shaft-dot-${car.id}`),
  location: byId(`car-location-${car.id}`),
  card: byId(`car-card-${car.id}`),
  status: byId(`car-status-${car.id}`),
  statusLabel: byId(`car-status-${car.id}`).querySelector('span') as HTMLElement,
  buttons: Array.from(controls.querySelectorAll<HTMLButtonElement>(`[data-car="${car.id}"]`)),
}));

for (const { button, floor, direction } of hallButtons) {
  button.addEventListener('click', () => {
    simulation.requestHall(floor, direction);
    render();
  });
}
for (const view of carViews) {
  for (const button of view.buttons) {
    button.addEventListener('click', () => {
      simulation.requestDestination(Number(button.dataset.car), Number(button.dataset.floor));
      render();
    });
  }
}

const movingCount = byId('moving-count');
const availability = byId('availability');
const waitingCount = byId('waiting-count');
const stopsCount = byId('stops-count');
const averageWait = byId('average-wait');
const elapsed = byId('elapsed');
const pauseButton = byId<HTMLButtonElement>('pause-button');
const speedButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.speed-button'));

function floorDisplay(car: Elevator): number {
  if (car.state !== 'moving') return car.position;
  return car.direction === 1 ? Math.floor(car.position) : Math.ceil(car.position);
}

function render(): void {
  let moving = 0;
  let idle = 0;
  for (const car of simulation.cars) {
    const view = carViews[car.id];
    const displayedFloor = floorDisplay(car);
    const visualState = car.state === 'moving' ? 'moving' : car.state === 'idle' ? 'idle' : 'doors';
    const directionArrow = car.direction === 1 ? '↑' : '↓';
    const statusLabel = {
      idle: 'Idle', moving: `Moving ${directionArrow}`, opening: 'Opening', open: 'Doors open', closing: 'Closing',
    }[car.state];
    if (car.state === 'moving') moving++;
    if (car.state === 'idle') idle++;

    view.cabin.style.top = `${(FLOOR_COUNT - 1 - car.position) * 100 / FLOOR_COUNT}%`;
    view.cabin.style.setProperty('--door-offset', `${car.doorProgress * 100}%`);
    view.cabin.className = `cabin ${visualState}`;
    view.shaftDot.className = `shaft-state-dot ${visualState}`;
    view.status.className = `car-status ${visualState}`;
    view.card.className = `car-card ${visualState}`;
    setText(view.indicator, car.state === 'moving' ? directionArrow : car.state === 'idle' ? '–' : '↔');
    setText(view.display, floorNumber(displayedFloor));
    setText(view.shaftPosition, floorNumber(displayedFloor));
    setText(view.statusLabel, statusLabel);
    setText(view.location, car.target !== null ? `Floor ${displayedFloor} → ${car.target}` : `Floor ${displayedFloor}`);
    for (const button of view.buttons) {
      const floor = Number(button.dataset.floor);
      const requested = car.destinations.has(floor);
      button.classList.toggle('requested', requested);
      button.classList.toggle('current', car.position === floor && !requested);
      button.setAttribute('aria-pressed', String(requested));
    }
  }

  const activeFloors = new Set<number>();
  for (const { button, floor, direction } of hallButtons) {
    const call = simulation.hallCalls.get(`${floor}:${direction}`);
    const active = Boolean(call);
    if (active) activeFloors.add(floor);
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
    const label = `Call ${direction === 1 ? 'up' : 'down'} from floor ${floor}`;
    button.setAttribute('aria-label', call ? `${label}, assigned to car ${call.carId}` : label);
    button.title = call ? `Waiting for car ${call.carId}` : label;
  }
  floorRows.forEach((row, floor) => row.classList.toggle('floor-active', activeFloors.has(floor)));

  setText(movingCount, String(moving));
  setText(availability, `${idle} ${idle === 1 ? 'car' : 'cars'} idle`);
  setText(waitingCount, String(simulation.hallCalls.size));
  setText(stopsCount, String(simulation.stops));
  const average = simulation.pickups ? (simulation.totalWait / simulation.pickups).toFixed(1) : null;
  if (average === null) setText(averageWait, '—');
  else if (averageWait.textContent !== `${average}s`) averageWait.innerHTML = `${average}<small>s</small>`;
  const seconds = Math.floor(simulation.elapsed);
  setText(elapsed, `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`);
}

function updatePlayback(): void {
  setText(byId('simulation-status'), paused ? 'Simulation paused' : 'Simulation running');
  byId('live-dot').classList.toggle('paused', paused);
  setText(byId('pause-label'), paused ? 'Resume' : 'Pause');
  byId('pause-icon').classList.toggle('play', paused);
}

pauseButton.addEventListener('click', () => {
  paused = !paused;
  updatePlayback();
});
byId('reset-button').addEventListener('click', () => {
  simulation.reset();
  paused = false;
  updatePlayback();
  render();
});
for (const button of speedButtons) {
  button.addEventListener('click', () => {
    speed = Number(button.dataset.speed);
    for (const candidate of speedButtons) {
      const selected = candidate === button;
      candidate.classList.toggle('selected', selected);
      candidate.setAttribute('aria-pressed', String(selected));
    }
  });
}

let lastFrame = performance.now();
function frame(now: number): void {
  const dt = Math.min((now - lastFrame) / 1000, 0.1);
  lastFrame = now;
  if (!paused) {
    simulation.tick(dt * speed);
    render();
  }
  requestAnimationFrame(frame);
}

render();
requestAnimationFrame(frame);
