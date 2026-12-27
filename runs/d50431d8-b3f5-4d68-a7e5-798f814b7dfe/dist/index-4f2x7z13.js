// script.ts
var FLOORS = 10;
var ELEVATORS = 4;
var FLOOR_HEIGHT = 57;
var TRAVEL_MS = 1200;
var DOOR_MS = 1800;
var cars = Array.from({ length: ELEVATORS }, () => ({ position: 0, target: null, stops: new Set, doorUntil: 0, completed: 0 }));
var calls = new Map;
var selected = 0;
var paused = false;
var speed = 1;
var last = performance.now();
var simTime = 0;
var served = 0;
var app = document.querySelector("#app");
app.innerHTML = `<main class="shell"><header class="topbar"><div class="brand"><span class="logo">↟</span> liftlab<span style="color:#9bb3a2">.</span></div><div class="topright"><span>BUILDING OPERATIONS</span><span style="color:#d9e1d9"> / </span><span class="live"><i class="dot"></i> SYSTEM ONLINE</span></div></header><section class="heading"><div><div class="eyebrow">Simulation / Overview</div><h1>Elevator simulator<span style="color:#85b393">.</span></h1><p>A little lift for your day. Watch your building move in real time.</p></div><div class="controls"><button class="btn" id="reset">↻ &nbsp; Reset</button><button class="btn" id="speed">1× speed</button><button class="btn dark" id="pause">Ⅱ &nbsp; Pause</button></div></section><div class="layout"><section class="panel building"><div class="panelhead"><div><h2>Building overview</h2><div class="sub">Live view of all elevator activity</div></div><div class="legend"><span>In service</span><span>Idle</span></div></div><div class="building-grid" id="building"></div><div class="building-foot"><span>↑ &nbsp; Select a floor button to call an elevator</span><span>GROUND FLOOR &nbsp; 00</span></div></section><aside class="side"><section class="panel"><div class="status-head"><div><h2>System status</h2><div class="sub">Your building at a glance</div></div><span class="badge">● &nbsp; LIVE</span></div><div class="stats"><div class="stat"><strong id="active">0</strong><span>Active elevators</span></div><div class="stat"><strong id="served">0</strong><span>Stops completed</span></div></div></section><section class="panel"><div class="status-head"><div><h2>Elevator fleet</h2><div class="sub">Current position &amp; status</div></div><span class="badge">${ELEVATORS} CARS</span></div><div class="fleet-list" id="fleet"></div></section><section class="panel"><h2>Inside the elevator</h2><div class="sub">Choose a car, then select a destination</div><div class="select-row" id="selector"></div><div class="hint">Select destination floor</div><div class="keypad" id="keypad"></div><div class="bottom-note">Your selected floor will be added to this elevator’s route.</div></section></aside></div><footer class="footer"><span>BUILT FOR THE JOURNEY &nbsp; ✳</span><span><b>●</b> &nbsp; All systems operational</span></footer></main>`;
var building = document.querySelector("#building");
building.style.gridTemplateColumns = `95px repeat(${ELEVATORS},1fr)`;
building.innerHTML = `<div></div>${cars.map((_, i) => `<div class="shaft-title">LIFT <b>0${i}</b></div>`).join("")}<div class="floor-labels" style="grid-template-rows:repeat(${FLOORS},${FLOOR_HEIGHT}px)">${Array.from({ length: FLOORS }, (_, j) => {
  const f = FLOORS - 1 - j;
  return `<div class="floor-label"><span class="floor-num ${f === 0 ? "ground" : ""}">${String(f).padStart(2, "0")}</span><button class="call" data-floor="${f}" aria-label="Call elevator to floor ${f}" title="Call elevator">↑</button></div>`;
}).join("")}</div>${cars.map((_, i) => `<div class="shaft" style="height:${FLOORS * FLOOR_HEIGHT}px"><div class="car" id="car-${i}"><span class="car-icon"><i></i><i></i></span><small>0${i}</small></div></div>`).join("")}`;
var fleet = document.querySelector("#fleet");
var selector = document.querySelector("#selector");
var keypad = document.querySelector("#keypad");
selector.innerHTML = cars.map((_, i) => `<button class="select-car" data-car="${i}">LIFT 0${i}</button>`).join("");
keypad.innerHTML = Array.from({ length: FLOORS }, (_, i) => `<button class="key" data-destination="${i}">${String(i).padStart(2, "0")}</button>`).join("");
function chooseTarget(car) {
  if (car.target !== null || !car.stops.size)
    return;
  car.target = [...car.stops].sort((a, b) => Math.abs(a - car.position) - Math.abs(b - car.position))[0];
}
function request(f) {
  if (calls.has(f))
    return;
  const i = cars.map((c, i) => ({ i, score: Math.abs(c.position - f) + c.stops.size * 2 + (c.target !== null ? 1 : 0) })).sort((a, b) => a.score - b.score)[0].i;
  calls.set(f, i);
  cars[i].stops.add(f);
  chooseTarget(cars[i]);
  render();
}
building.addEventListener("click", (e) => {
  const b = e.target.closest("[data-floor]");
  if (b)
    request(Number(b.dataset.floor));
});
selector.addEventListener("click", (e) => {
  const b = e.target.closest("[data-car]");
  if (b) {
    selected = Number(b.dataset.car);
    render();
  }
});
keypad.addEventListener("click", (e) => {
  const b = e.target.closest("[data-destination]");
  if (b) {
    cars[selected].stops.add(Number(b.dataset.destination));
    chooseTarget(cars[selected]);
    render();
  }
});
document.querySelector("#pause").onclick = () => {
  paused = !paused;
  document.querySelector("#pause").innerHTML = paused ? "▶ &nbsp; Resume" : "Ⅱ &nbsp; Pause";
};
document.querySelector("#speed").onclick = () => {
  speed = speed === 1 ? 2 : speed === 2 ? 4 : 1;
  document.querySelector("#speed").textContent = `${speed}× speed`;
};
document.querySelector("#reset").onclick = () => {
  cars.forEach((c) => {
    c.position = 0;
    c.target = null;
    c.stops.clear();
    c.doorUntil = 0;
    c.completed = 0;
  });
  calls.clear();
  served = 0;
  simTime = 0;
  render();
};
function render() {
  cars.forEach((c, i) => {
    const el = document.querySelector(`#car-${i}`);
    el.style.bottom = `${c.position * FLOOR_HEIGHT + 5}px`;
    el.classList.toggle("moving", c.target !== null && simTime >= c.doorUntil);
    el.classList.toggle("open", simTime < c.doorUntil);
  });
  document.querySelector("#active").textContent = String(cars.filter((c) => c.target !== null || c.stops.size > 0 || simTime < c.doorUntil).length);
  document.querySelector("#served").textContent = String(served);
  fleet.innerHTML = cars.map((c, i) => `<div class="fleet"><div class="fleet-icon">↟</div><div class="fleet-info"><strong>Elevator 0${i}</strong><span>${simTime < c.doorUntil ? "Doors open" : c.target !== null ? c.target > c.position ? "Moving up" : "Moving down" : "Standing by"}</span></div><span class="floor-chip">FL ${String(Math.round(c.position)).padStart(2, "0")}</span></div>`).join("");
  document.querySelectorAll(".call").forEach((b) => b.classList.toggle("active", calls.has(Number(b.dataset.floor))));
  document.querySelectorAll(".select-car").forEach((b) => b.classList.toggle("selected", Number(b.dataset.car) === selected));
  document.querySelectorAll(".key").forEach((b) => b.classList.toggle("active", cars[selected].stops.has(Number(b.dataset.destination))));
}
function tick(now) {
  const dt = Math.min(now - last, 100) * speed;
  last = now;
  if (!paused) {
    simTime += dt;
    cars.forEach((c, i) => {
      if (simTime < c.doorUntil)
        return;
      chooseTarget(c);
      if (c.target === null)
        return;
      const distance = c.target - c.position, step = dt / TRAVEL_MS;
      if (Math.abs(distance) <= step) {
        c.position = c.target;
        c.stops.delete(c.target);
        if (calls.get(c.target) === i)
          calls.delete(c.target);
        c.target = null;
        c.doorUntil = simTime + DOOR_MS;
        c.completed++;
        served++;
      } else
        c.position += Math.sign(distance) * step;
    });
    render();
  }
  requestAnimationFrame(tick);
}
render();
requestAnimationFrame(tick);
