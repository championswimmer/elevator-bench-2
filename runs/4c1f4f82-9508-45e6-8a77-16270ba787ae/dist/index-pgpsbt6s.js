// simulation.ts
var FLOOR_COUNT = 10;
var ELEVATOR_COUNT = 4;
var FLOORS_PER_SECOND = 1.5;
var DOOR_SECONDS = 0.45;
var DWELL_SECONDS = 1.6;
function pendingFloors(car) {
  return [...new Set([...car.destinations, ...Array.from(car.calls, (call) => call.floor)])];
}
function callKey(floor, direction) {
  return `${floor}:${direction}`;
}
function hasWorkAhead(car) {
  return car.direction !== 0 && pendingFloors(car).some((floor) => (floor - car.position) * car.direction > 0);
}
function selectTarget(car) {
  const floors = pendingFloors(car);
  if (floors.length === 0)
    return null;
  if (car.direction === 0) {
    const nearest = floors.reduce((best, floor) => Math.abs(floor - car.position) < Math.abs(best - car.position) ? floor : best);
    car.direction = Math.sign(nearest - car.position);
    if (car.direction === 0)
      return nearest;
  }
  const inDirection = (direction) => {
    const ahead = floors.filter((floor) => (floor - car.position) * direction >= 0).sort((a, b) => (a - b) * direction);
    if (!ahead.length)
      return null;
    const compatible = ahead.find((floor) => car.destinations.has(floor) || [...car.calls].some((call) => call.floor === floor && call.direction === direction));
    return compatible ?? ahead[ahead.length - 1];
  };
  let target = inDirection(car.direction);
  if (target === null) {
    car.direction = -car.direction;
    target = inDirection(car.direction);
  }
  return target;
}

class Simulator {
  cars = [];
  hallCalls = new Map;
  elapsed = 0;
  stops = 0;
  pickups = 0;
  totalWait = 0;
  constructor() {
    this.reset();
  }
  reset() {
    this.cars = Array.from({ length: ELEVATOR_COUNT }, (_, id) => ({
      id,
      position: Math.round(id * (FLOOR_COUNT - 1) / Math.max(1, ELEVATOR_COUNT - 1)),
      direction: 0,
      target: null,
      state: "idle",
      doorProgress: 0,
      dwell: 0,
      destinations: new Set,
      calls: new Set
    }));
    this.hallCalls.clear();
    this.elapsed = 0;
    this.stops = 0;
    this.pickups = 0;
    this.totalWait = 0;
  }
  requestHall(floor, direction) {
    if (floor < 0 || floor >= FLOOR_COUNT || floor + direction < 0 || floor + direction >= FLOOR_COUNT)
      return;
    const key = callKey(floor, direction);
    if (this.hallCalls.has(key))
      return;
    const car = this.cars.reduce((best, candidate) => this.estimatePickup(candidate, floor, direction) < this.estimatePickup(best, floor, direction) ? candidate : best);
    const call = { floor, direction, requestedAt: this.elapsed, carId: car.id };
    this.hallCalls.set(key, call);
    car.calls.add(call);
  }
  requestDestination(carId, floor) {
    const car = this.cars[carId];
    if (!car || floor < 0 || floor >= FLOOR_COUNT)
      return;
    car.destinations.add(floor);
  }
  estimatePickup(car, floor, direction) {
    const floors = pendingFloors(car);
    const distance = Math.abs(floor - car.position);
    if (distance === 0 && car.state !== "moving" && (car.direction === 0 || car.direction === direction || !hasWorkAhead(car)))
      return 0;
    let travel = distance;
    if (car.direction !== 0 && floors.length) {
      const ahead = (floor - car.position) * car.direction >= 0;
      if (!ahead || car.direction !== direction) {
        const turnaround = car.direction === 1 ? Math.max(car.position, ...floors) : Math.min(car.position, ...floors);
        travel = Math.abs(turnaround - car.position) + Math.abs(turnaround - floor);
      }
    }
    const intermediateStops = floors.filter((stop) => stop !== floor && Math.abs(stop - car.position) <= travel).length;
    const doorDelay = car.state === "idle" || car.state === "moving" ? 0 : DWELL_SECONDS;
    return travel / FLOORS_PER_SECOND + intermediateStops * (DOOR_SECONDS * 2 + DWELL_SECONDS) + doorDelay;
  }
  serveFloor(car) {
    const floor = car.position;
    const turning = !hasWorkAhead(car);
    let served = car.destinations.delete(floor);
    for (const call of car.calls) {
      if (call.floor !== floor)
        continue;
      if (car.direction !== 0 && call.direction !== car.direction && !turning)
        continue;
      car.calls.delete(call);
      this.hallCalls.delete(callKey(call.floor, call.direction));
      this.pickups++;
      this.totalWait += this.elapsed - call.requestedAt;
      served = true;
    }
    return served;
  }
  arrive(car) {
    this.serveFloor(car);
    car.target = null;
    car.state = "opening";
    car.dwell = DWELL_SECONDS;
    this.stops++;
  }
  tick(seconds) {
    this.elapsed += seconds;
    for (const car of this.cars) {
      if (car.state === "opening" || car.state === "open" || car.state === "closing") {
        if (this.serveFloor(car)) {
          car.dwell = DWELL_SECONDS;
          if (car.state === "closing")
            car.state = "opening";
        }
      }
      switch (car.state) {
        case "idle":
        case "moving": {
          car.target = selectTarget(car);
          if (car.target === null) {
            car.state = "idle";
            car.direction = 0;
            break;
          }
          const distance = car.target - car.position;
          const travel = FLOORS_PER_SECOND * seconds;
          if (Math.abs(distance) <= travel) {
            car.position = car.target;
            this.arrive(car);
          } else {
            car.state = "moving";
            car.position += Math.sign(distance) * travel;
          }
          break;
        }
        case "opening":
          car.doorProgress = Math.min(1, car.doorProgress + seconds / DOOR_SECONDS);
          if (car.doorProgress === 1)
            car.state = "open";
          break;
        case "open":
          car.dwell -= seconds;
          if (car.dwell <= 0)
            car.state = "closing";
          break;
        case "closing":
          car.doorProgress = Math.max(0, car.doorProgress - seconds / DOOR_SECONDS);
          if (car.doorProgress === 0) {
            car.state = "idle";
            if (pendingFloors(car).length === 0)
              car.direction = 0;
          }
          break;
      }
    }
  }
}

// script.ts
var simulation = new Simulator;
var paused = false;
var speed = 1;
function byId(id) {
  return document.getElementById(id);
}
function setText(element, value) {
  if (element.textContent !== value)
    element.textContent = value;
}
var floorNumber = (floor) => String(floor).padStart(2, "0");
var floors = Array.from({ length: FLOOR_COUNT }, (_, floor) => floor);
var cars = simulation.cars;
var carHeadings = byId("shaft-headings");
var shaftBody = byId("shaft-body");
var buildingGrid = byId("building-grid");
var controls = byId("car-controls");
buildingGrid.style.setProperty("--floor-count", String(FLOOR_COUNT));
buildingGrid.style.setProperty("--car-count", String(ELEVATOR_COUNT));
byId("building-summary").textContent = `${FLOOR_COUNT} floors  /  ${ELEVATOR_COUNT} elevators`;
byId("building-caption").textContent = `${FLOOR_COUNT} landings · ${ELEVATOR_COUNT} shafts`;
byId("car-count").textContent = `${ELEVATOR_COUNT} cars`;
byId("total-cars").textContent = `/ ${ELEVATOR_COUNT}`;
controls.style.setProperty("--car-count", String(ELEVATOR_COUNT));
carHeadings.innerHTML = `<span class="column-label">Floor</span><span class="column-label hall-heading">Call</span>` + cars.map((car) => `<div class="shaft-heading"><span class="shaft-state-dot" id="shaft-dot-${car.id}"></span>Car ${car.id}<span class="shaft-position" id="shaft-position-${car.id}">${floorNumber(car.position)}</span></div>`).join("");
var descendingFloors = [...floors].reverse();
shaftBody.innerHTML = `
  <div class="floor-labels">
    ${descendingFloors.map((floor) => `<div class="floor-row" id="floor-row-${floor}"><span>${floorNumber(floor)}</span>${floor === 0 ? "<small>G</small>" : ""}</div>`).join("")}
  </div>
  <div class="hall-controls">
    ${descendingFloors.map((floor) => `<div class="hall-row">
      <button type="button" class="hall-button" data-floor="${floor}" data-direction="1" aria-label="Call up from floor ${floor}" aria-pressed="false" ${floor === FLOOR_COUNT - 1 ? "disabled" : ""}><span aria-hidden="true">↑</span></button>
      <button type="button" class="hall-button" data-floor="${floor}" data-direction="-1" aria-label="Call down from floor ${floor}" aria-pressed="false" ${floor === 0 ? "disabled" : ""}><span aria-hidden="true">↓</span></button>
    </div>`).join("")}
  </div>
  ${cars.map((car) => `<div class="shaft" aria-label="Elevator ${car.id} shaft">
    <div class="shaft-rail rail-left"></div><div class="shaft-rail rail-right"></div>
    <div class="shaft-landings" aria-hidden="true">${floors.map(() => '<div class="landing"><i></i></div>').join("")}</div>
    <div class="cabin idle" id="cabin-${car.id}" aria-hidden="true">
      <div class="cabin-indicator"><span class="cabin-arrow" id="cabin-arrow-${car.id}">–</span><span class="cabin-floor" id="cabin-floor-${car.id}">${floorNumber(car.position)}</span></div>
      <div class="door-frame"><div class="door-interior"></div><div class="door left-door"></div><div class="door right-door"></div></div>
    </div>
  </div>`).join("")}`;
controls.innerHTML = cars.map((car) => `
  <article class="car-card" id="car-card-${car.id}">
    <div class="car-card-header">
      <div class="car-identity"><div class="car-number" aria-hidden="true">${floorNumber(car.id)}</div><div><h3>Car ${car.id}</h3><p class="car-location" id="car-location-${car.id}">Floor ${car.position}</p></div></div>
      <span class="car-status idle" id="car-status-${car.id}"><i></i><span>Idle</span></span>
    </div>
    <div class="keypad" role="group" aria-label="Car ${car.id} destination floors">
      ${floors.map((floor) => `<button type="button" class="destination-button" data-car="${car.id}" data-floor="${floor}" aria-label="Send car ${car.id} to floor ${floor}" aria-pressed="false">${floor}</button>`).join("")}
    </div>
  </article>`).join("");
var hallButtons = Array.from(document.querySelectorAll(".hall-button")).map((button) => ({
  button,
  floor: Number(button.dataset.floor),
  direction: Number(button.dataset.direction)
}));
var floorRows = floors.map((floor) => byId(`floor-row-${floor}`));
var carViews = cars.map((car) => ({
  cabin: byId(`cabin-${car.id}`),
  indicator: byId(`cabin-arrow-${car.id}`),
  display: byId(`cabin-floor-${car.id}`),
  shaftPosition: byId(`shaft-position-${car.id}`),
  shaftDot: byId(`shaft-dot-${car.id}`),
  location: byId(`car-location-${car.id}`),
  card: byId(`car-card-${car.id}`),
  status: byId(`car-status-${car.id}`),
  statusLabel: byId(`car-status-${car.id}`).querySelector("span"),
  buttons: Array.from(controls.querySelectorAll(`[data-car="${car.id}"]`))
}));
for (const { button, floor, direction } of hallButtons) {
  button.addEventListener("click", () => {
    simulation.requestHall(floor, direction);
    render();
  });
}
for (const view of carViews) {
  for (const button of view.buttons) {
    button.addEventListener("click", () => {
      simulation.requestDestination(Number(button.dataset.car), Number(button.dataset.floor));
      render();
    });
  }
}
var movingCount = byId("moving-count");
var availability = byId("availability");
var waitingCount = byId("waiting-count");
var stopsCount = byId("stops-count");
var averageWait = byId("average-wait");
var elapsed = byId("elapsed");
var pauseButton = byId("pause-button");
var speedButtons = Array.from(document.querySelectorAll(".speed-button"));
function floorDisplay(car) {
  if (car.state !== "moving")
    return car.position;
  return car.direction === 1 ? Math.floor(car.position) : Math.ceil(car.position);
}
function render() {
  let moving = 0;
  let idle = 0;
  for (const car of simulation.cars) {
    const view = carViews[car.id];
    const displayedFloor = floorDisplay(car);
    const visualState = car.state === "moving" ? "moving" : car.state === "idle" ? "idle" : "doors";
    const directionArrow = car.direction === 1 ? "↑" : "↓";
    const statusLabel = {
      idle: "Idle",
      moving: `Moving ${directionArrow}`,
      opening: "Opening",
      open: "Doors open",
      closing: "Closing"
    }[car.state];
    if (car.state === "moving")
      moving++;
    if (car.state === "idle")
      idle++;
    view.cabin.style.top = `${(FLOOR_COUNT - 1 - car.position) * 100 / FLOOR_COUNT}%`;
    view.cabin.style.setProperty("--door-offset", `${car.doorProgress * 100}%`);
    view.cabin.className = `cabin ${visualState}`;
    view.shaftDot.className = `shaft-state-dot ${visualState}`;
    view.status.className = `car-status ${visualState}`;
    view.card.className = `car-card ${visualState}`;
    setText(view.indicator, car.state === "moving" ? directionArrow : car.state === "idle" ? "–" : "↔");
    setText(view.display, floorNumber(displayedFloor));
    setText(view.shaftPosition, floorNumber(displayedFloor));
    setText(view.statusLabel, statusLabel);
    setText(view.location, car.target !== null ? `Floor ${displayedFloor} → ${car.target}` : `Floor ${displayedFloor}`);
    for (const button of view.buttons) {
      const floor = Number(button.dataset.floor);
      const requested = car.destinations.has(floor);
      button.classList.toggle("requested", requested);
      button.classList.toggle("current", car.position === floor && !requested);
      button.setAttribute("aria-pressed", String(requested));
    }
  }
  const activeFloors = new Set;
  for (const { button, floor, direction } of hallButtons) {
    const call = simulation.hallCalls.get(`${floor}:${direction}`);
    const active = Boolean(call);
    if (active)
      activeFloors.add(floor);
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
    const label = `Call ${direction === 1 ? "up" : "down"} from floor ${floor}`;
    button.setAttribute("aria-label", call ? `${label}, assigned to car ${call.carId}` : label);
    button.title = call ? `Waiting for car ${call.carId}` : label;
  }
  floorRows.forEach((row, floor) => row.classList.toggle("floor-active", activeFloors.has(floor)));
  setText(movingCount, String(moving));
  setText(availability, `${idle} ${idle === 1 ? "car" : "cars"} idle`);
  setText(waitingCount, String(simulation.hallCalls.size));
  setText(stopsCount, String(simulation.stops));
  const average = simulation.pickups ? (simulation.totalWait / simulation.pickups).toFixed(1) : null;
  if (average === null)
    setText(averageWait, "—");
  else if (averageWait.textContent !== `${average}s`)
    averageWait.innerHTML = `${average}<small>s</small>`;
  const seconds = Math.floor(simulation.elapsed);
  setText(elapsed, `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`);
}
function updatePlayback() {
  setText(byId("simulation-status"), paused ? "Simulation paused" : "Simulation running");
  byId("live-dot").classList.toggle("paused", paused);
  setText(byId("pause-label"), paused ? "Resume" : "Pause");
  byId("pause-icon").classList.toggle("play", paused);
}
pauseButton.addEventListener("click", () => {
  paused = !paused;
  updatePlayback();
});
byId("reset-button").addEventListener("click", () => {
  simulation.reset();
  paused = false;
  updatePlayback();
  render();
});
for (const button of speedButtons) {
  button.addEventListener("click", () => {
    speed = Number(button.dataset.speed);
    for (const candidate of speedButtons) {
      const selected = candidate === button;
      candidate.classList.toggle("selected", selected);
      candidate.setAttribute("aria-pressed", String(selected));
    }
  });
}
var lastFrame = performance.now();
function frame(now) {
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
