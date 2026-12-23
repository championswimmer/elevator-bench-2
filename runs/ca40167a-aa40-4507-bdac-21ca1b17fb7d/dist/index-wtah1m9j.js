// simulation.ts
var FLOOR_COUNT = 10;
var CAR_COUNT = 4;
var ACCELERATION = 4.4;
var MAX_SPEED = 2.05;
var DOOR_TIME = 0.58;
var DWELL = 2.4;
var sign = (n) => n < 0 ? -1 : 1;
var brakingDistance = (car) => car.speed ** 2 / (2 * ACCELERATION);
function pending(car) {
  return [...car.destinations, ...car.calls.map((call) => call.floor)];
}
function nextStop(car) {
  const ahead = (n) => (n - car.position) * car.direction;
  const reachable = (n) => ahead(n) > 0 && ahead(n) >= brakingDistance(car) - 0.001;
  const floors = pending(car).filter(reachable).sort((a, b) => (a - b) * car.direction);
  const matching = floors.find((n) => car.destinations.has(n) || car.calls.some((call) => call.floor === n && call.direction === car.direction));
  return matching ?? floors.at(-1);
}
function cost(car, floor, direction) {
  const delta = floor - car.position;
  if (delta === 0 && car.phase !== "moving")
    return -1;
  const stops = pending(car);
  let distance = Math.abs(delta);
  if (car.phase === "moving") {
    const turn = Math.max(...stops.map((n) => (n - car.position) * car.direction));
    if (delta * car.direction < brakingDistance(car) || direction !== car.direction) {
      distance = turn + Math.abs(turn - delta * car.direction);
    } else {
      distance *= 0.8;
    }
  }
  return distance + new Set(stops).size * 1.8 + (car.phase === "idle" || car.phase === "moving" ? 0 : 2);
}

class Simulation {
  cars = Array.from({ length: CAR_COUNT }, (_, id) => ({
    id,
    position: Math.round(([0, 6, 3, 8][id] ?? 9 * id / CAR_COUNT) * (FLOOR_COUNT - 1) / 9),
    direction: 1,
    phase: "idle",
    speed: 0,
    door: 0,
    dwell: 0,
    calls: [],
    destinations: new Set
  }));
  time = 0;
  callCount = 0;
  stops = 0;
  pickups = 0;
  waitTime = 0;
  auto = false;
  nextTraffic = 0;
  onArrival;
  call(floor, direction, destination) {
    const assigned = this.cars.find((c) => c.calls.some((r) => r.floor === floor && r.direction === direction));
    if (assigned)
      return assigned;
    const car = this.cars.reduce((a, b) => cost(a, floor, direction) <= cost(b, floor, direction) ? a : b);
    this.callCount++;
    car.calls.push({ floor, direction, started: this.time, destination });
    if (floor === car.position && car.phase !== "moving")
      this.open(car);
    return car;
  }
  send(car, floor) {
    if (car.position === floor && car.phase !== "moving")
      this.open(car);
    else
      car.destinations.add(floor);
  }
  open(car) {
    if (car.phase === "moving")
      return;
    if (car.phase === "idle") {
      this.onArrival?.(car);
      this.stops++;
    }
    car.destinations.delete(car.position);
    car.phase = car.door === 1 ? "open" : "opening";
    car.dwell = DWELL;
    if (car.phase === "open")
      this.pickup(car);
  }
  close(car) {
    if (car.phase === "open")
      car.phase = "closing";
  }
  pickup(car) {
    car.calls = car.calls.filter((call) => {
      if (car.position !== call.floor)
        return true;
      this.waitTime += this.time - call.started;
      this.pickups++;
      if (call.destination != null)
        car.destinations.add(call.destination);
      return false;
    });
  }
  toggleTraffic() {
    this.auto = !this.auto;
    this.nextTraffic = this.time;
  }
  advance(seconds) {
    while (seconds > 0) {
      const dt = Math.min(seconds, 1 / 120);
      seconds -= dt;
      this.time += dt;
      if (this.auto && this.time >= this.nextTraffic && FLOOR_COUNT > 1) {
        const origin = Math.floor(Math.random() * FLOOR_COUNT);
        const destination = (origin + 1 + Math.floor(Math.random() * (FLOOR_COUNT - 1))) % FLOOR_COUNT;
        this.call(origin, sign(destination - origin), destination);
        this.nextTraffic = this.time + 2 + Math.random() * 3;
      }
      for (const car of this.cars)
        this.step(car, dt);
    }
  }
  step(car, dt) {
    switch (car.phase) {
      case "idle": {
        const floors = pending(car);
        if (!floors.length)
          return;
        if (floors.includes(car.position))
          return this.open(car);
        if (nextStop(car) == null)
          car.direction = sign(floors[0] - car.position);
        car.phase = "moving";
        break;
      }
      case "moving": {
        const target = nextStop(car);
        const distance = Math.abs(target - car.position);
        const speed = Math.min(MAX_SPEED, car.speed + ACCELERATION * dt, Math.sqrt(2 * ACCELERATION * distance + (ACCELERATION * dt) ** 2) - ACCELERATION * dt);
        if (distance < 0.001 || speed * dt >= distance) {
          car.position = target;
          car.speed = 0;
          car.phase = "idle";
          this.open(car);
        } else {
          car.position += car.direction * speed * dt;
          car.speed = speed;
        }
        break;
      }
      case "opening":
        car.door = Math.min(1, car.door + dt / DOOR_TIME);
        if (car.door === 1) {
          car.phase = "open";
          this.pickup(car);
        }
        break;
      case "open":
        car.dwell -= dt;
        if (car.dwell <= 0)
          this.close(car);
        break;
      case "closing":
        car.door = Math.max(0, car.door - dt / DOOR_TIME);
        if (car.door === 0)
          car.phase = "idle";
    }
  }
}

// city.ts
function drawCity(canvas) {
  const pixel = Math.max(2, Math.round(Math.min(innerWidth / 480, innerHeight / 280)));
  const w = canvas.width = Math.ceil(innerWidth / pixel);
  const h = canvas.height = Math.ceil(innerHeight / pixel);
  const ctx = canvas.getContext("2d");
  let seed = 345;
  function random() {
    seed = 1664525 * seed + 1013904223 >>> 0;
    return seed / 4294967296;
  }
  const int = (n) => Math.floor(random() * n);
  function block(x, y, width, height, color) {
    ctx.fillStyle = color;
    ctx.fillRect(Math.floor(x), Math.floor(y), width, height);
  }
  function glow(x, y, r, color) {
    const light = ctx.createRadialGradient(x, y, 0, x, y, r);
    light.addColorStop(0, color);
    light.addColorStop(1, color.slice(0, 7) + "00");
    ctx.fillStyle = light;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
  const sky = ctx.createLinearGradient(0, 0, 0, h);
  ["#0a0b28", "#161444", "#322269", "#65389b", "#b05aa9", "#fa8c97", "#ffb58e"].forEach((color, i) => sky.addColorStop([0, 0.23, 0.39, 0.518, 0.62, 0.71, 0.8][i], color));
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);
  const title = document.querySelector("h1").getBoundingClientRect();
  for (let i = 0;i < w * h / 325; i++) {
    const x = int(w), y = int(h * 0.56);
    const color = ["#bca4f657", "#a0a2e277", "#c5caff", "#ffcfce", "#827cd8"][int(5)];
    const bright = random() < 0.08;
    if (x * pixel >= title.left - 10 && x * pixel <= title.right + 10 && y * pixel >= title.top - 8 && y * pixel <= title.bottom + 8)
      continue;
    if (bright) {
      block(x - 1, y, 3, 1, "#f5cafaad");
      block(x, y - 1, 1, 3, "#f5cafaad");
      block(x, y, 1, 1, "#fff6e2");
      glow(x, y, 4, "#ffabf33a");
    } else
      block(x, y, 1, 1, color);
  }
  const tall = title.top > innerHeight * 0.15;
  const mx = Math.floor(tall ? w * 0.14 : Math.min(w * 0.065, title.left / pixel / 2));
  const my = Math.floor(h * (tall ? 0.09 : 0.188));
  const r = Math.min(13, mx - 3);
  glow(mx, my, 45, "#ac70f842");
  glow(mx, my, 21, "#ffbd8b38");
  for (let y = -r;y <= r; y++) {
    for (let x = -r;x <= r; x++) {
      if (Math.hypot(x, y) <= r && Math.hypot(x - r * 0.48, y + r * 0.36) > r * 0.93) {
        block(mx + x, my + y, 1, 1, Math.hypot(x, y) > r - 0.95 ? "#ffbb86" : "#ffe8ac");
      }
    }
  }
  function cloud(left, base, width, body, edge) {
    let dy = 0;
    for (let i = 0;i < width; i += 3) {
      dy = Math.max(-3, Math.min(2, dy + int(5) - 2));
      const rise = Math.sin(i * Math.PI / width);
      const height = Math.max(1, Math.floor((7 + 4 * Math.sin(10 * i / width) + dy) * rise));
      block(left + i, base - height, 3, height, body);
      if (height > 2)
        block(left + i, base - height, 3, 1, edge);
      if (random() < 0.13)
        block(left + i, base + 2 + int(3), int(12) + 2, 1, edge);
    }
  }
  for (const side of [0, w - 80]) {
    cloud(side - 20, h * 0.36, 74, "#382578", "#463088");
    cloud(side + 28, h * 0.32, 54, "#362573", "#452d81");
    cloud(side - 14, h * 0.49, 86, "#553196", "#7540b2");
    cloud(side + 38, h * 0.52, 57, "#7440a9", "#9855bd");
    cloud(side - 10, h * 0.61, 88, "#b456a5", "#e580ae");
    cloud(side + 8, h * 0.67, 62, "#cf67a4", "#ffacaa");
  }
  function tower(x, y, width, layer) {
    const colors = [
      ["#955099", "#b168a8", "#cd78a6"],
      ["#513782", "#704498", "#9860b0"],
      ["#2c2361", "#44307a", "#7952a4"],
      ["#171644", "#262156", "#43367c"],
      ["#0d1030", "#191942", "#242052"]
    ][layer];
    const [wall, side, trim] = colors;
    const right = x < w / 2;
    const edge = right ? x + width - 1 : x;
    const n = 1 + int(width / 3);
    if (random() < 0.65)
      block(x + 2, y - 3, width - 4, 3, wall);
    if (random() < 0.5) {
      block(x + n, y - 5, 3, 5, wall);
      block(x + n + 1, y - 9, 1, 6, wall);
    }
    if (layer > 1 && random() < 0.33) {
      const mast = 10 + int(14);
      block(x + n, y - mast, 1, mast, side);
      block(x + n - 1, y - 7, 3, 7, wall);
      block(x + n, y - mast, 1, 1, "#ff669b");
      glow(x + n, y - mast, 4, "#ff448888");
    }
    block(x, y, width, h - y, wall);
    block(right ? x + width - n : x, y, n, h - y, side);
    block(edge, y, 1, h - y, trim);
    block(x, y, width, 1, trim);
    if (layer === 0)
      return;
    const style = int(4);
    const light = ["#837cfd", "#af86ff", "#ff86b4", "#ffc799", "#6593fa"][int(5)];
    for (let j = y + 3;j < h; j += 4) {
      if (style === 1)
        block(x + 1, j - 1, width - 2, 1, side);
      for (let k = x + 2;k < x + width - 2; k += style === 0 ? 4 : 3) {
        const lit = random() < 0.27;
        const tint = random() < 0.66 ? light : random() < 0.55 ? "#ffb984" : "#bb8cfa";
        block(k, j, style === 0 ? 2 : 1, style === 2 ? 1 : 2, lit ? tint + (layer === 1 ? "65" : "ce") : trim + "77");
      }
    }
    if (style === 3 && layer > 1 && width > 11) {
      block(x + 1, y + 1, width - 2, 1, light);
      block(x + 1, y + 3, width - 2, 1, light + "ac");
    }
  }
  for (let layer = 0;layer < 5; layer++) {
    let x = -int(10);
    while (x < w) {
      const width = 6 + layer * 2 + int(9 + layer * 3);
      const y = h * ([0.65, 0.69, 0.73, 0.82, 0.94][layer] + random() * 0.115);
      tower(x, Math.floor(y), width, layer);
      x += width + int(3);
    }
    if (layer === 2) {
      tower(4, Math.floor(h * 0.565), 15, 2);
      tower(w - 27, Math.floor(h * 0.605), 20, 2);
    }
    if (layer === 3) {
      tower(-10, Math.floor(h * 0.69), 23, 3);
      tower(w - 12, Math.floor(h * 0.52), 15, 3);
    }
  }
}

// art.ts
var palettes = [
  ["#155059", "#188d86", "#34c8a4", "#59f3bf", "#baffdd"],
  ["#80412c", "#cd772d", "#f6a637", "#ffd15a", "#fff3a6"],
  ["#872d61", "#cc467d", "#f45894", "#ff81b3", "#ffd0dc"],
  ["#284287", "#366bd0", "#508efa", "#74bcff", "#cef6ff"]
];
var palette = (id) => palettes[id % palettes.length];
var ink = "#0b0c26";
function brush(canvas) {
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  return (x, y, w, h, c) => {
    ctx.fillStyle = c;
    ctx.fillRect(x, y, w, h);
  };
}
function elevator(p, car, x, y, w, h) {
  const [dark, mid, door, frame, light] = palette(car.id);
  const travel = Math.round((w / 2 - 6) * car.door * car.door * (3 - 2 * car.door));
  p(x + 2, y, w - 4, h, ink);
  p(x, y + 2, w, h - 4, ink);
  p(x + 1, y + 1, w - 2, h - 2, dark);
  p(x + 2, y + 1, w - 4, h - 3, frame);
  p(x + 3, y + 1, w - 6, 1, light);
  p(x + 2, y + 2, w - 4, 2, door);
  p(x + 3, y + 4, w - 6, h - 6, dark);
  p(x + 4, y + 5, w - 8, h - 7, ink);
  p(x + w / 2 - 6, y + 1, 12, 3, ink);
  p(x + w / 2 - 4, y + 2, 8, 1, light);
  p(x + 5, y + 6, w - 10, h - 9, "#592f53");
  p(x + 7, y + 6, w - 14, h - 11, "#d97a73");
  p(x + 7, y + 7, w - 14, h - 14, "#ffbd83");
  p(x + 7, y + 6, w - 14, 2, "#fff3b0");
  p(x + 5, y + h - 9, w - 10, 2, "#652b50");
  p(x + 5, y + h - 9, w - 10, 1, "#fff1ab");
  p(x + 5, y + h - 5, w - 10, 2, "#ffde95");
  for (let side = 0;side < 2; side++) {
    p(x + w / 2 - 1 + (side ? travel + 1 : -travel), y + 5, 1, h - 8, ink);
    const post = side ? x + w - 4 : x + 2;
    p(post, y + 4, 2, h - 7, frame);
    p(post, y + 4, 1, h - 8, light);
    p(post, y + h - 6, 2, 2, mid);
    p(post, y + 5, 2, 1, mid);
    p(side ? x + w - 2 : x, y + 7, 2, 5, dark);
    const width = w / 2 - 6 - travel;
    const start = side ? x + w / 2 + 1 + travel : x + 5;
    if (!width)
      continue;
    p(start, y + 5, width, h - 8, mid);
    p(start, y + 6, width, h - 11, door);
    p(start, y + 6, width, 1, frame);
    p(start, y + h - 5, width, 1, dark);
    p(side ? start + width - 1 : start, y + 6, 1, h - 11, mid);
    p(side ? start : start + width - 1, y + 6, 1, h - 11, frame);
    for (let i = 0;i < width; i++) {
      const yy = y + 7 + Math.floor((width - i + (side ? travel : 0)) * 0.64);
      p(start + i, yy, 1, 3, "#ffffff35");
      p(start + i, yy + 4, 1, 1, "#ffffff29");
    }
  }
  p(x + 2, y + h - 3, w - 4, 1, frame);
  p(x + 4, y + h - 3, w - 8, 1, light);
  p(x + 3, y + h - 2, w - 6, 1, mid);
}
function sprite(p, x, y, rows, colors) {
  rows.forEach((row, j) => {
    for (let i = 0;i < row.length; i++)
      if (row[i] !== ".")
        p(x + i, y + j, 1, 1, colors[row[i]]);
  });
}
function plant(p, x, y) {
  sprite(p, x, y, [
    "......bb....",
    ".....bgb....",
    "..dd.bgd....",
    "..bgbggd..bb",
    "..bgggd..bgd",
    "...dggd.bggd",
    "bb..dgdgggd.",
    "bggb.dggdd..",
    ".dgggdgd.bb.",
    "..dddggbggd.",
    "....ddggdd..",
    ".....dg.....",
    "..wwwwwwww..",
    "..wllllaap..",
    "...alllap...",
    "...wlllap...",
    "...alllap...",
    "....pppp...."
  ], { b: "#66f3ab", g: "#23b688", d: "#126770", w: "#ffd9ab", l: "#ff986d", a: "#c15c61", p: "#743d60" });
}
function person(p, x, y, time, variant) {
  const bob = Math.floor(time * 1.6) % 2;
  const [, j, k, l] = palette(variant);
  sprite(p, x, y + bob, [
    "....iiiiii....",
    "..iillllllii..",
    ".ilkkklllllki.",
    ".ikkkkkkkkkji.",
    ".ijjjjwwjjjji.",
    "iiilllllllliii",
    "ihhhhhhhhhhhi.",
    "ihhhaaahhaaai.",
    ".ihhaaaaaaaai.",
    ".ihhaaeaaaeai.",
    ".ishaaeaaaeai.",
    "..ihsaaaaaasi.",
    "...iissssssi..",
    "..ijkiwawwki..",
    ".ijkkkjwwjkki.",
    ".iljkkkjjkkli.",
    ".ijjkjkwjkkji.",
    ".iaiikkwkkiii.",
    ".isiijjjjjiai.",
    "..iihhhhhhhii."
  ], { i: ink, h: "#432849", a: "#ffcb96", s: "#e98a69", e: time % 4.9 < 0.14 ? "#ffcb96" : ink, w: "#ffe191", j, k, l });
  p(x + 4, y + 20, 7, 3, "#29204c");
  p(x + 7, y + 21, 1, 2, ink);
  p(x + 3, y + 22, 4, 2, ink);
  p(x + 8, y + 22, 4, 2, ink);
}
function cat(p, x, y, time) {
  const c = { w: "#ffd48a", o: "#ee8a4c", s: "#b74d4f", i: ink };
  sprite(p, x, y, ["..o.....o..", "..oo...oo..", "..ooooooo..", "..owwwwwo..", "..wiwiwwo..", "..wwwwwwo..", "...owwwo...", "...owwwoo..", "..oowwwso..", "..oswwwoo..", "..wwswwso.."], c);
  p(x + 9, y + 9, 4, 2, c.o);
  p(x + 12, y + 6 - Math.round(Math.sin(time * 3)), 2, 4, c.o);
}
function landing(canvas, floor, waiting, time) {
  const p = brush(canvas);
  if (waiting) {
    person(p, waiting > 1 ? 0 : 7, 3, time, (floor + 2) % 4);
    if (waiting > 1)
      person(p, 14, 3, time + 0.5, floor);
  } else if (floor % 8 === 0 || floor % 8 === 4) {
    plant(p, 8, 9);
  } else if (floor % 10 === 2)
    cat(p, 6, 16, time);
  else if (floor % 10 === 6) {
    p(6, 4, 15, 23, ink);
    p(7, 5, 13, 21, "#965091");
    p(7, 5, 12, 20, "#ed6797");
    p(7, 5, 12, 1, "#ffb299");
    p(8, 7, 10, 10, "#533575");
    for (let i = 0;i < 3; i++) {
      p(9 + i * 3, 8, 2, 3, ["#ffb74e", "#ff85bb", "#75ecd3"][i]);
      p(9 + i * 3, 13, 2, 3, ["#79a7ff", "#7dffdc", "#ffbe64"][i]);
    }
    p(9, 21, 7, 3, ink);
    p(16, 18, 2, 1, "#fffcba");
  }
}
function drawCar(canvas, car) {
  elevator(brush(canvas), car, 0, 0, 40, 26);
}
function preview(canvas, car, time) {
  const p = brush(canvas);
  p(0, 0, 96, 48, "#212046");
  for (let j = 0;j < 7; j++) {
    p(0, j * 6, 96, 1, "#191936");
    for (let i = 0;i < 9; i++)
      p(i * 12 + j % 2 * 6, j * 6, 1, 6, "#191936");
  }
  p(0, 39, 96, 1, "#080c21");
  p(0, 40, 96, 8, "#403868");
  p(0, 40, 96, 1, "#7c70a1");
  p(0, 44, 96, 1, "#282348");
  for (let i = 0;i < 6; i++)
    p(i * 20, 41, 1, 7, "#282348");
  p(9, 43, 19, 2, "#1e1b3c");
  p(74, 42, 16, 2, "#1e1b3c");
  p(26, 4, 48, 36, "#12122e");
  p(28, 3, 44, 37, "#100e2b");
  elevator(p, car, 28, 4, 44, 37);
  plant(p, 76, 25);
  person(p, 11, 20, time, 3);
}

// icons.ts
var paths = {
  lift: "M6 1h4v2h2v2h2v2H2V5h2V3h2zM2 9h12v2h-2v2h-2v2H6v-2H4v-2H2z",
  pause: "M3 2h4v12H3zM10 2h4v12h-4z",
  play: "M3 1h2v1h2v2h2v1h2v2h2v2h-2v2H9v1H7v2H5v1H3z",
  speed: "M1 3h2v1h2v2h2v1h1v2H7v1H5v2H3v1H1zM8 3h2v1h2v2h2v1h1v2h-1v1h-2v2h-2v1H8z",
  reset: "M2 2h2v2h1V3h2V2h5v1h2v2h1v7h-1v2h-2v1H5v-1H3v-2H2v-2h2v2h2v1h5v-1h2V6h-1V5h-1V4H7v1H6v1h2v2H2z",
  mute: "M1 6h3V5h1V4h1V3h2v10H6v-1H5v-1H4v-1H1zM10 5h2v2h1V5h2v2h-1v2h1v2h-2V9h-1v2h-2V9h1V7h-1z",
  sound: "M1 6h3V5h1V4h1V3h2v10H6v-1H5v-1H4v-1H1zM10 6h1v1h1v2h-1v1h-1zM12 3h1v1h1v2h1v4h-1v2h-1v1h-1v-2h1V5h-1z",
  gamepad: "M3 3h10v1h1v2h1v3h1v4h-1v1h-3v-1h-1v-1h-1v-1H6v1H5v1H4v1H1v-1H0V9h1V6h1V4h1z M4 5v2H2v1h2v2h1V8h2V7H5V5z M11 5v2h2V5z M9 8v2h2V8z",
  stats: "M1 9h3v6H1zM6 5h3v10H6zM11 1h3v14h-3z",
  people: "M4 2h4v1h1v4H8v1H4V7H3V3h1zM3 9h6v1h2v2h1v2H0v-2h1v-2h2zM10 3h3v1h1v3h-1v1h-3zM11 9h3v1h1v1h1v3h-3v-3h-1v-1h-1z",
  open: "M7 1h2v14H7zM6 3v10H5v-1H4v-1H3v-1H2V9H1V7h1V6h1V5h1V4h1V3zM10 3h1v1h1v1h1v1h1v1h1v2h-1v1h-1v1h-1v1h-1v1h-1z",
  close: "M7 1h2v14H7zM1 3h1v1h1v1h1v1h1v1h1v2H5v1H4v1H3v1H2v1H1zM15 3v10h-1v-1h-1v-1h-1v-1h-1V9h-1V7h1V6h1V5h1V4h1V3z",
  up: "M7 4h2v2h2v2h2v2h2v2H1v-2h2V8h2V6h2z",
  down: "M7 12h2v-2h2V8h2V6h2V4H1v2h2v2h2v2h2z",
  car: "M2 2h12v1h1v12H1V3h1zM3 5v8h4V5zM9 5v8h4V5z"
};
function icon(name) {
  return `<svg viewBox="0 0 16 16" fill="currentColor" fill-rule="evenodd" aria-hidden="true"><path d="${paths[name]}"/></svg>`;
}

// script.ts
var get = (id) => document.getElementById(id);
var button = (id) => get(id);
var floors = Array.from({ length: FLOOR_COUNT }, (_, n) => n);
var root = document.documentElement.style;
root.setProperty("--cars", String(CAR_COUNT));
root.setProperty("--floors", String(FLOOR_COUNT));
root.setProperty("--tabs", String(Math.min(CAR_COUNT, 5)));
document.body.classList.toggle("compact", CAR_COUNT > 4);
document.querySelectorAll("[data-icon]").forEach((el) => {
  el.innerHTML = icon(el.dataset.icon);
});
var paintCity = () => drawCity(get("sky"));
paintCity();
document.fonts.ready.then(paintCity);
window.addEventListener("resize", paintCity);
var simulation = new Simulation;
var selected = 0;
var paused = false;
var rate = 1;
var sound = false;
var audio;
function chime() {
  if (!sound || !audio)
    return;
  const now = audio.currentTime;
  for (const [pitch, start] of [[784, now], [659.25, now + 0.16]]) {
    const note = audio.createOscillator();
    const gain = audio.createGain();
    note.frequency.value = pitch;
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(0.085, start + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.62);
    note.connect(gain).connect(audio.destination);
    note.start(start);
    note.stop(start + 0.64);
  }
}
simulation.onArrival = chime;
function addButton(parent, label, html, action) {
  const el = document.createElement("button");
  el.title = label;
  el.setAttribute("aria-label", label);
  el.innerHTML = html;
  el.onclick = action;
  parent.append(el);
  return el;
}
function tint(el, id) {
  el.style.setProperty("--accent", palette(id)[3]);
}
function selectCar(id) {
  selected = id;
  tint(document.querySelector(".controls"), id);
  for (const [n, car] of views.entries()) {
    for (const el of [car.tab, car.heading, car.cab])
      el.setAttribute("aria-pressed", String(n === id));
  }
  render();
}
var views = simulation.cars.map(({ id }) => {
  const choose = () => selectCar(id);
  const tab = addButton(get("cars"), `Select car ${id}`, icon("car") + " " + id, choose);
  const heading = addButton(get("shaft-titles"), `Select car ${id}`, `<span>Car</span> ${id}`, choose);
  const shaft = document.createElement("div");
  shaft.className = "shaft";
  shaft.innerHTML = floors.map(() => '<div class="level"></div>').join("");
  get("shafts").append(shaft);
  const cab = addButton(shaft, `Select car ${id}`, '<canvas width="40" height="26"></canvas>', choose);
  for (const el of [shaft, heading, tab])
    tint(el, id);
  return { tab, heading, cab, canvas: cab.querySelector("canvas"), shaft, door: -1, position: -1 };
});
var rows = [...floors].reverse().map((floor) => {
  const row = document.createElement("div");
  row.className = "landing";
  row.innerHTML = `<span>${floor}</span><div></div><canvas width="28" height="27" aria-hidden="true"></canvas>`;
  get("landings").append(row);
  const calls = [1, -1].map((direction) => {
    if (!floors.includes(floor + direction))
      return null;
    const name = direction === 1 ? "up" : "down";
    const el = addButton(row.querySelector("div"), `Call ${name} from floor ${floor}`, icon(name), () => {
      const car = simulation.call(floor, direction);
      selectCar(car.id);
    });
    el.className = name;
    return { el, direction };
  });
  return { floor, calls, canvas: row.querySelector("canvas"), waiting: -1 };
});
var keys = floors.map((floor) => addButton(get("keypad"), `Go to floor ${floor}`, String(floor), () => {
  simulation.send(simulation.cars[selected], floor);
  render();
}));
button("open").onclick = () => simulation.open(simulation.cars[selected]);
button("close").onclick = () => simulation.close(simulation.cars[selected]);
button("sound").onclick = () => {
  audio ??= new AudioContext;
  audio.resume();
  sound = !sound;
  button("sound").setAttribute("aria-pressed", String(sound));
  button("sound").innerHTML = icon(sound ? "sound" : "mute");
  if (sound)
    chime();
};
function playback() {
  button("pause").innerHTML = paused ? icon("play") + "Resume" : icon("pause") + "Pause";
  button("speed").innerHTML = icon("speed") + rate + "×";
  document.body.classList.toggle("paused", paused);
}
button("pause").onclick = () => {
  paused = !paused;
  playback();
};
button("speed").onclick = () => {
  rate = rate === 4 ? 0.5 : rate * 2;
  playback();
};
button("traffic").onclick = () => simulation.toggleTraffic();
button("reset").onclick = () => {
  simulation = new Simulation;
  simulation.onArrival = chime;
  paused = false;
  rate = 1;
  playback();
  selectCar(0);
};
function status(car) {
  if (car.phase === "moving")
    return car.direction > 0 ? "Going up" : "Going down";
  return { idle: "Idle", opening: "Opening", open: "Open", closing: "Closing" }[car.phase];
}
function label(id, text) {
  if (get(id).textContent !== text)
    get(id).textContent = text;
}
function pressed(el, on, attr = "aria-pressed") {
  if (el.getAttribute(attr) !== String(on))
    el.setAttribute(attr, String(on));
}
var lastSprite = -1;
var lastPreview = "";
function render() {
  const sim = simulation;
  const sprite = Math.floor(sim.time * 10);
  for (const car of sim.cars) {
    const view = views[car.id];
    if (view.position !== car.position) {
      view.cab.style.transform = `translateY(${-100 * car.position}%)`;
      view.position = car.position;
    }
    if (view.door !== car.door) {
      drawCar(view.canvas, car);
      view.door = car.door;
    }
    view.heading.classList.toggle("active", car.phase !== "idle");
  }
  const requests = sim.cars.flatMap((car) => car.calls);
  for (const row of rows) {
    const waiting = requests.filter((call) => call.floor === row.floor);
    for (const call of row.calls) {
      if (call)
        pressed(call.el, waiting.some((r) => r.direction === call.direction));
    }
    if (row.waiting !== waiting.length || lastSprite !== sprite && (waiting.length || row.floor % 10 === 2)) {
      landing(row.canvas, row.floor, waiting.length, sim.time);
      row.waiting = waiting.length;
    }
  }
  lastSprite = sprite;
  const car = sim.cars[selected];
  const key = [selected, sprite, car.door].join("/");
  if (key !== lastPreview) {
    preview(get("preview"), car, sim.time);
    lastPreview = key;
  }
  label("current", "Floor " + Math.round(car.position));
  label("status", paused ? "Paused" : status(car));
  keys.forEach((el, n) => {
    pressed(el, car.destinations.has(n));
    el.classList.toggle("here", car.position === n && car.phase !== "moving");
    el.classList.toggle("pickup", car.calls.some((call) => call.floor === n));
  });
  const open = button("open");
  const close = button("close");
  if (open.disabled !== (car.phase === "moving"))
    open.disabled = car.phase === "moving";
  if (close.disabled !== (car.phase !== "open"))
    close.disabled = car.phase !== "open";
  pressed(button("traffic"), sim.auto, "aria-checked");
  label("calls", String(sim.callCount));
  label("stops", String(sim.stops));
  label("wait", (sim.pickups ? sim.waitTime / sim.pickups : 0).toFixed(1) + "s");
}
selectCar(0);
var last = performance.now();
function frame(now) {
  if (!paused)
    simulation.advance(Math.min((now - last) / 1000, 0.1) * rate);
  last = now;
  render();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
