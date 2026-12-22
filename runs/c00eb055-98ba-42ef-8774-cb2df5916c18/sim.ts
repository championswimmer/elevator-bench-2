import { CONFIG, NUM_ELEVATORS, NUM_FLOORS } from './config';
import type { CarState, Dir, HallCall, Passenger, Stop } from './types';

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
export const callKey = (floor: number, dir: number): string => `${floor}:${dir}`;
const TOP = NUM_FLOORS - 1;

export class Elevator {
  pos = 0; // fractional floor
  vel = 0; // floors / second (signed)
  dir: Dir = 0; // current service direction
  state: CarState = 'idle';
  door = 0; // 0 closed .. 1 fully open
  dwell = 0;
  xfer = 0;
  idleFor = 0;
  park: number | null = null;
  target: number | null = null;
  closeReq = false;
  carCalls: boolean[] = new Array(NUM_FLOORS).fill(false);
  riders: Passenger[] = [];
  stats = { stops: 0, distance: 0, busyTime: 0, delivered: 0 };

  constructor(readonly id: number) {}

  get floor(): number {
    return Math.round(this.pos);
  }
  get stationary(): boolean {
    return Math.abs(this.vel) < 1e-6 && Math.abs(this.pos - Math.round(this.pos)) < 1e-3;
  }
  /** Direction to show on indicators (service dir, else physical motion). */
  get shownDir(): Dir {
    if (this.dir !== 0) return this.dir;
    return Math.abs(this.vel) > 1e-3 ? (Math.sign(this.vel) as Dir) : 0;
  }
}

export class Simulation {
  time = 0;
  readonly elevators: Elevator[] = [];
  readonly hallCalls = new Map<string, HallCall>();
  readonly waiting: Passenger[][] = [];
  readonly stats = {
    spawned: 0,
    delivered: 0,
    callsServed: 0,
    turnedAway: 0,
    waitSamples: [] as number[],
    tripSamples: [] as number[],
    deliveries: [] as number[], // timestamps (for throughput)
    maxWait: 0,
  };
  /** Number of queued (waiting passengers + open calls) sampled each second. */
  readonly history: number[] = [];
  onLog: (time: number, msg: string, kind: string) => void = () => {};

  private nextPid = 1;
  private dispatchTimer = 0;
  private sampleTimer = 0;

  constructor() {
    for (let i = 0; i < NUM_ELEVATORS; i++) {
      const e = new Elevator(i);
      // Spread cars out initially.
      e.pos = this.homeFloor(i);
      this.elevators.push(e);
    }
    for (let f = 0; f < NUM_FLOORS; f++) this.waiting.push([]);
  }

  // ───────────────────────── public API ─────────────────────────

  update(dt: number): void {
    this.time += dt;
    for (const e of this.elevators) {
      this.stepElevator(e, dt);
      if (e.state !== 'idle') e.stats.busyTime += dt;
    }
    this.dispatchTimer += dt;
    if (this.dispatchTimer >= CONFIG.dispatchInterval) {
      this.dispatchTimer = 0;
      this.ensureCalls();
      this.dispatch();
    }
    this.sampleTimer += dt;
    if (this.sampleTimer >= 1) {
      this.sampleTimer -= 1;
      this.history.push(this.queuedCount());
      if (this.history.length > 90) this.history.shift();
    }
  }

  /** A hall button was pressed (by a user or a simulated passenger). */
  pressHall(floor: number, dir: 1 | -1): void {
    if ((floor === TOP && dir === 1) || (floor === 0 && dir === -1)) return;
    const key = callKey(floor, dir);
    if (this.hallCalls.has(key)) return;
    if (this.catchOpenCar(floor, dir)) return;
    this.hallCalls.set(key, { floor, dir, since: this.time, assigned: null });
    this.dispatch();
    const c = this.hallCalls.get(key);
    this.log(`Call ${dir > 0 ? '▲' : '▼'} at floor ${floor} → Car ${c?.assigned ?? '?'}`, 'call');
  }

  /** A cabin button was pressed inside a car. */
  pressCar(carId: number, floor: number): void {
    const e = this.elevators[carId];
    if (!e || floor < 0 || floor > TOP) return;
    if (e.stationary && e.floor === floor) {
      if (e.state === 'open') e.dwell = Math.max(e.dwell, CONFIG.dwellTime * 0.6);
      else if (e.state === 'opening') return;
      else if (e.state === 'closing') e.state = 'opening';
      else e.carCalls[floor] = true; // idle → will open on next step
      return;
    }
    if (!e.carCalls[floor]) this.log(`Car ${carId} ← button ${floor}`, 'car');
    e.carCalls[floor] = true;
  }

  /** Door buttons inside a car. */
  pressDoor(carId: number, action: 'open' | 'close'): void {
    const e = this.elevators[carId];
    if (!e || !e.stationary) return;
    if (action === 'open') {
      if (e.state === 'open') e.dwell = Math.min(e.dwell + 3, 12);
      else if (e.state === 'closing') e.state = 'opening';
      else if (e.state === 'idle') {
        e.state = 'opening';
        e.xfer = 0.15;
        e.dwell = CONFIG.dwellTime;
      }
    } else if (e.state === 'open') {
      e.closeReq = true;
    }
  }

  spawnPassenger(origin: number, dest: number): void {
    if (origin === dest) return;
    if (this.waiting[origin].length >= CONFIG.maxWaitingPerFloor) {
      this.stats.turnedAway++;
      return;
    }
    const dir: 1 | -1 = dest > origin ? 1 : -1;
    this.waiting[origin].push({ id: this.nextPid++, origin, dest, dir, spawnedAt: this.time });
    this.stats.spawned++;
    this.pressHall(origin, dir);
  }

  homeFloor(id: number): number {
    return NUM_ELEVATORS > 1 ? Math.round((id * TOP) / (NUM_ELEVATORS - 1)) : 0;
  }

  queuedCount(): number {
    let n = 0;
    for (const q of this.waiting) n += q.length;
    return n;
  }

  // ─────────────────────── elevator mechanics ───────────────────────

  private stepElevator(e: Elevator, dt: number): void {
    switch (e.state) {
      case 'opening':
        e.door = Math.min(1, e.door + dt / CONFIG.doorTime);
        if (e.door >= 1) {
          e.state = 'open';
          e.dwell = Math.max(e.dwell, CONFIG.dwellTime);
        }
        break;
      case 'open':
        this.stepOpen(e, dt);
        break;
      case 'closing':
        e.door = Math.max(0, e.door - dt / CONFIG.doorTime);
        if (e.door <= 0) e.state = 'idle';
        break;
      default:
        this.stepDriving(e, dt);
    }
  }

  private stepOpen(e: Elevator, dt: number): void {
    const f = e.floor;
    if (e.carCalls[f]) {
      e.carCalls[f] = false;
      e.dwell = Math.max(e.dwell, 1.5);
    }
    // Absorb a same-direction hall call raised (and assigned elsewhere) meanwhile.
    if (e.dir !== 0 && e.riders.length < CONFIG.capacity && this.hallCalls.has(callKey(f, e.dir))) {
      this.clearCall(f, e.dir);
      e.dwell = Math.max(e.dwell, 1.5);
    }

    e.xfer -= dt;
    let busy = false;
    const alight = e.riders.findIndex((p) => p.dest === f);
    if (alight >= 0) {
      busy = true;
      if (e.xfer <= 0) {
        const [p] = e.riders.splice(alight, 1);
        this.stats.delivered++;
        this.stats.deliveries.push(this.time);
        this.stats.tripSamples.push(this.time - p.spawnedAt);
        if (this.stats.tripSamples.length > 40) this.stats.tripSamples.shift();
        e.stats.delivered++;
        e.xfer = CONFIG.transferTime;
        e.dwell = Math.max(e.dwell, 1.2);
      }
    } else if (this.canBoard(e)) {
      busy = true;
      if (e.xfer <= 0) {
        this.boardOne(e);
        e.xfer = CONFIG.transferTime;
        e.dwell = Math.max(e.dwell, 1.2);
      }
    }

    if (busy) e.dwell = Math.max(e.dwell, 0.8);
    if (e.closeReq) {
      e.closeReq = false;
      if (!busy) e.dwell = 0;
    }
    e.dwell -= dt;
    if (e.dwell <= 0 && !busy) e.state = 'closing';
  }

  private canBoard(e: Elevator): boolean {
    if (e.riders.length >= CONFIG.capacity) return false;
    return this.waiting[e.floor].some((p) => e.dir === 0 || p.dir === e.dir);
  }

  private boardOne(e: Elevator): void {
    const f = e.floor;
    const q = this.waiting[f];
    const i = q.findIndex((p) => e.dir === 0 || p.dir === e.dir);
    if (i < 0) return;
    const [p] = q.splice(i, 1);
    if (e.dir === 0) e.dir = p.dir;
    e.riders.push(p);
    e.carCalls[p.dest] = true;
    if (!q.some((x) => x.dir === p.dir)) this.clearCall(f, p.dir);
  }

  private clearCall(floor: number, dir: number): void {
    const key = callKey(floor, dir);
    const c = this.hallCalls.get(key);
    if (!c) return;
    this.hallCalls.delete(key);
    const wait = this.time - c.since;
    this.stats.callsServed++;
    this.stats.waitSamples.push(wait);
    if (this.stats.waitSamples.length > 40) this.stats.waitSamples.shift();
    this.stats.maxWait = Math.max(this.stats.maxWait, wait);
  }

  private stopsOf(e: Elevator, exclude?: HallCall): Stop[] {
    const s: Stop[] = [];
    for (let f = 0; f < NUM_FLOORS; f++) if (e.carCalls[f]) s.push({ floor: f, hdir: 0 });
    for (const c of this.hallCalls.values()) {
      if (c.assigned === e.id && c !== exclude) s.push({ floor: c.floor, hdir: c.dir });
    }
    return s;
  }

  /** If a car with open (or closing) doors can take this passenger right now, do so. */
  private catchOpenCar(floor: number, dir: 1 | -1): boolean {
    for (const e of this.elevators) {
      if (!e.stationary || e.floor !== floor) continue;
      if (e.riders.length >= CONFIG.capacity) continue;
      if (e.state !== 'open' && e.state !== 'opening' && e.state !== 'closing') continue;
      if (e.dir !== 0 && e.dir !== dir) continue;
      if (e.dir === 0) e.dir = dir;
      if (e.state === 'closing') e.state = 'opening';
      e.dwell = Math.max(e.dwell, 1.5);
      return true;
    }
    return false;
  }

  /** Called when a stationary car may have something to do at its current floor. */
  private tryServe(e: Elevator): boolean {
    const f = e.floor;
    const up = this.hallCalls.get(callKey(f, 1));
    const down = this.hallCalls.get(callKey(f, -1));
    const mineUp = up && up.assigned === e.id ? up : undefined;
    const mineDown = down && down.assigned === e.id ? down : undefined;
    const car = e.carCalls[f];
    if (!car && !mineUp && !mineDown) return false;

    const stops = this.stopsOf(e);
    const ahead = (d: Dir): boolean => d !== 0 && stops.some((s) => d * (s.floor - f) > 0);
    const mine = (d: Dir): HallCall | undefined => (d === 1 ? mineUp : d === -1 ? mineDown : undefined);

    let served: HallCall | undefined;
    if (e.dir !== 0 && mine(e.dir)) {
      served = mine(e.dir);
    } else if ((mineUp || mineDown) && (e.dir === 0 || !ahead(e.dir))) {
      let d: Dir;
      if (mineUp && mineDown) {
        d = ahead(1) && !ahead(-1) ? 1 : ahead(-1) && !ahead(1) ? -1 : mineUp.since <= mineDown.since ? 1 : -1;
      } else d = mineUp ? 1 : -1;
      e.dir = d;
      served = mine(d);
    } else if (!car) {
      return false; // opposite-direction call while we still have work ahead: skip it
    }

    if (car) e.carCalls[f] = false;
    if (served) this.clearCall(served.floor, served.dir);
    // Nothing further this way and nobody asked for a direction: be open to anyone.
    if (!served && !ahead(e.dir)) e.dir = 0;

    e.state = 'opening';
    e.xfer = 0.15;
    e.dwell = CONFIG.dwellTime;
    e.closeReq = false;
    e.stats.stops++;
    this.log(`Car ${e.id} stops at ${f}`, 'arrive');
    return true;
  }

  private brakeFloor(e: Elevator, dir: number): number {
    const brake = (e.vel * e.vel) / (2 * CONFIG.accel);
    return dir > 0
      ? Math.min(TOP, Math.ceil(e.pos + brake - 1e-4))
      : Math.max(0, Math.floor(e.pos - brake + 1e-4));
  }

  private stepDriving(e: Elevator, dt: number): void {
    const moving = Math.abs(e.vel) > 1e-6;
    if (!moving) {
      e.pos = Math.round(e.pos);
      if (this.tryServe(e)) return;
    }
    const stops = this.stopsOf(e);
    let target: number | null = null;

    if (stops.length > 0) {
      e.idleFor = 0;
      e.park = null;
      if (!moving) {
        const ahead = (d: Dir): boolean => d !== 0 && stops.some((s) => d * (s.floor - e.pos) > 0.001);
        if (e.dir === 0 || !ahead(e.dir)) {
          if (e.dir !== 0 && ahead(-e.dir as Dir)) e.dir = -e.dir as Dir;
          else if (e.dir === 0 && (ahead(1) || ahead(-1))) {
            let best = Infinity;
            for (const s of stops) {
              const d = Math.abs(s.floor - e.pos);
              if (d > 0.001 && d < best) {
                best = d;
                e.dir = s.floor > e.pos ? 1 : -1;
              }
            }
          } else if (!ahead(1) && !ahead(-1)) {
            // Only stops at this very floor remain – serve them regardless of direction.
            e.dir = 0;
            this.tryServe(e);
            return;
          }
        }
      }
      const dir: Dir = moving ? (Math.sign(e.vel) as Dir) : e.dir;
      if (dir !== 0) {
        e.dir = dir;
        const brake = moving ? (e.vel * e.vel) / (2 * CONFIG.accel) : 0;
        const ahead = stops.filter((s) => dir * (s.floor - e.pos) > 0.001);
        if (ahead.length === 0) {
          target = this.brakeFloor(e, dir);
        } else {
          let far = -Infinity;
          for (const s of ahead) far = Math.max(far, dir * s.floor);
          let best = Infinity;
          for (const s of ahead) {
            const servable = s.hdir === 0 || s.hdir === dir || dir * s.floor === far;
            const dist = dir * (s.floor - e.pos);
            if (servable && dist >= brake - 0.03 && dist < best) {
              best = dist;
              target = s.floor;
            }
          }
          if (target === null) target = this.brakeFloor(e, dir);
        }
      }
    } else if (moving) {
      target = this.brakeFloor(e, Math.sign(e.vel));
    } else {
      e.dir = 0;
      e.idleFor += dt;
      if (e.park === null && e.idleFor > CONFIG.parkDelay) {
        const h = this.homeFloor(e.id);
        if (e.floor !== h) e.park = h;
      }
      if (e.park !== null) {
        if (e.floor === e.park) e.park = null;
        else target = e.park;
      }
    }

    if (target === null) {
      e.vel = 0;
      e.state = 'idle';
      e.target = null;
      return;
    }

    // Trapezoidal-ish velocity profile toward the target.
    const d = target - e.pos;
    const sgn = d >= 0 ? 1 : -1;
    const dist = Math.abs(d);
    const vdes = sgn * Math.min(CONFIG.maxSpeed, Math.sqrt(2 * CONFIG.accel * 0.9 * dist));
    const maxdv = CONFIG.accel * dt;
    e.vel += clamp(vdes - e.vel, -maxdv, maxdv);
    const np = e.pos + e.vel * dt;
    if ((target - np) * sgn <= 0.0004 || (dist < 0.01 && Math.abs(e.vel) < 0.1)) {
      e.stats.distance += dist;
      e.pos = target;
      e.vel = 0;
    } else {
      e.stats.distance += Math.abs(np - e.pos);
      e.pos = np;
    }
    e.target = target;
    e.state = Math.abs(e.vel) > 1e-6 ? 'moving' : 'idle';
  }

  // ───────────────────────── dispatching ─────────────────────────

  /** Re-create calls for passengers still waiting after a car left. */
  private ensureCalls(): void {
    for (let f = 0; f < NUM_FLOORS; f++) {
      const q = this.waiting[f];
      if (q.length === 0) continue;
      for (const d of [1, -1] as const) {
        if (this.hallCalls.has(callKey(f, d)) || !q.some((p) => p.dir === d)) continue;
        this.pressHall(f, d);
      }
    }
  }

  /**
   * Assign every open hall call to the car with the lowest estimated
   * time-to-service (ETA of a LOOK sweep incl. the extra stop + a load penalty).
   * Existing assignments are sticky unless another car is clearly better.
   */
  dispatch(): void {
    const calls = [...this.hallCalls.values()].sort((a, b) => a.since - b.since);
    for (const call of calls) {
      let best = -1;
      let bestCost = Infinity;
      const costs: number[] = [];
      for (const e of this.elevators) {
        const c = this.cost(e, call);
        costs[e.id] = c;
        if (c < bestCost - 1e-9) {
          bestCost = c;
          best = e.id;
        }
      }
      if (call.assigned === null) {
        call.assigned = best;
        continue;
      }
      // Sticky: a car already braking for / heading straight to this floor keeps the call.
      const cur = this.elevators[call.assigned];
      if (cur.target === call.floor && Math.abs(cur.vel) > 1e-3) continue;
      if (best !== call.assigned && bestCost < costs[call.assigned] - CONFIG.reassignMargin) call.assigned = best;
    }
  }

  private cost(e: Elevator, call: HallCall): number {
    const stops = this.stopsOf(e, call);
    const probe: Stop = { floor: call.floor, hdir: call.dir };
    let c = this.eta(e, [...stops, probe], probe);
    c += stops.length * CONFIG.loadPenalty;
    c += e.riders.length >= CONFIG.capacity ? 25 : e.riders.length * 0.4;
    return c;
  }

  private travelTime(d: number): number {
    const v = CONFIG.maxSpeed;
    const a = CONFIG.accel;
    return d <= (v * v) / a ? 2 * Math.sqrt(d / a) : d / v + v / a;
  }

  /** Estimated seconds until car `e` reaches `probe`, following a LOOK sweep of `stops`. */
  private eta(e: Elevator, stops: Stop[], probe: Stop): number {
    const stopTime = CONFIG.doorTime * 2 + CONFIG.dwellTime * 0.8;
    let pos = e.pos;
    let t = 0;
    let dir: Dir = e.dir;
    if (Math.abs(e.vel) > 1e-3) {
      const s = Math.sign(e.vel) as Dir;
      pos = this.brakeFloor(e, s);
      t += Math.abs(e.vel) / CONFIG.accel;
      dir = s;
    } else if (e.state === 'open') t += Math.max(0, e.dwell) + CONFIG.doorTime;
    else if (e.state === 'opening') t += (1 - e.door) * CONFIG.doorTime + e.dwell + CONFIG.doorTime;
    else if (e.state === 'closing') t += e.door * CONFIG.doorTime;

    let remaining = stops.slice();
    if (dir === 0) {
      let bd = Infinity;
      for (const s of remaining) {
        const d = Math.abs(s.floor - pos);
        if (d < bd) {
          bd = d;
          dir = s.floor >= pos ? 1 : -1;
        }
      }
    }
    for (let guard = 0; guard < 80 && remaining.length > 0; guard++) {
      const ahead = remaining.filter((s) => dir * (s.floor - pos) >= -1e-6);
      if (ahead.length === 0) {
        dir = -dir as Dir;
        continue;
      }
      let far = -Infinity;
      for (const s of ahead) far = Math.max(far, dir * s.floor);
      let pick: Stop | null = null;
      let pickDist = Infinity;
      for (const s of ahead) {
        const servable = s.hdir === 0 || s.hdir === dir || dir * s.floor === far;
        const dist = dir * (s.floor - pos);
        if (servable && dist < pickDist) {
          pick = s;
          pickDist = dist;
        }
      }
      if (!pick) break;
      t += this.travelTime(pickDist);
      pos = pick.floor;
      const turnaround = pick.hdir === -dir;
      const served = (s: Stop): boolean =>
        s.floor === pos && (s.hdir === 0 || s.hdir === dir || turnaround);
      if (served(probe)) return t;
      remaining = remaining.filter((s) => !served(s));
      if (turnaround) dir = -dir as Dir;
      t += stopTime;
    }
    return t + 1000;
  }

  private log(msg: string, kind: string): void {
    this.onLog(this.time, msg, kind);
  }
}
