// src/audio.ts
class SoundController {
  ctx = null;
  enabled = false;
  isEnabled() {
    return this.enabled;
  }
  setEnabled(enabled) {
    this.enabled = enabled;
    if (enabled) {
      try {
        if (!this.ctx) {
          const AudioCtx = window.AudioContext || window.webkitAudioContext;
          if (AudioCtx) {
            this.ctx = new AudioCtx;
          }
        }
        if (this.ctx && this.ctx.state === "suspended") {
          this.ctx.resume();
        }
      } catch {
        this.enabled = false;
      }
    }
  }
  toggle() {
    this.setEnabled(!this.enabled);
    return this.enabled;
  }
  playArrivalChime(direction) {
    if (!this.enabled || !this.ctx)
      return;
    try {
      const now = this.ctx.currentTime;
      const firstFreq = direction === "DOWN" ? 1318.51 : 1046.5;
      const secondFreq = direction === "DOWN" ? 1046.5 : 1318.51;
      this.playTone(firstFreq, now, 0.35, 0.05);
      this.playTone(secondFreq, now + 0.14, 0.38, 0.045);
    } catch {}
  }
  playTone(freq, startTime, duration, peakGain) {
    if (!this.ctx)
      return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(freq, startTime);
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.exponentialRampToValueAtTime(peakGain, startTime + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(startTime);
    osc.stop(startTime + duration + 0.02);
  }
}

// src/config.ts
var FLOOR_COUNT = 10;
var ELEVATOR_COUNT = 4;
var SIM_CONFIG = {
  FLOOR_COUNT,
  ELEVATOR_COUNT,
  MAX_SPEED_FLOORS_PER_SEC: 1.8,
  ACCEL_FLOORS_PER_SEC2: 2.2,
  DOOR_OPEN_DURATION: 0.75,
  DOOR_DWELL_DURATION: 2.4,
  DOOR_CLOSE_DURATION: 0.75,
  STOP_PENALTY_FLOORS: 2.5,
  OPPOSITE_DIR_PENALTY: 6,
  REASSIGN_HYSTERESIS: 2,
  MAX_SUBSTEP_SEC: 0.025,
  SPEED_OPTIONS: [0.5, 1, 2, 4],
  MAX_LOG_ENTRIES: 40
};

// src/scheduler.ts
function hallCallKey(floor, direction) {
  return `${floor}:${direction}`;
}
function getAssignedHallCalls(elevatorId, hallCalls) {
  const result = [];
  for (const call of hallCalls.values()) {
    if (call.assignedElevatorId === elevatorId) {
      result.push(call);
    }
  }
  return result;
}
function canStopBeforeFloor(elevator, floor) {
  if (elevator.phase !== "MOVING" || Math.abs(elevator.velocity) < 0.05) {
    return true;
  }
  const delta = floor - elevator.position;
  if (Math.abs(delta) < 0.001) {
    return false;
  }
  const travelSign = Math.sign(elevator.velocity);
  if (Math.sign(delta) !== travelSign) {
    return false;
  }
  const v = Math.abs(elevator.velocity);
  const minDist = v * v / (2 * SIM_CONFIG.ACCEL_FLOORS_PER_SEC2 * 1.15);
  return Math.abs(delta) >= minDist - 0.05;
}
function findUpTarget(elevator, carCalls, assigned, refPos, enforceBraking) {
  const eps = 0.001;
  const primary = [];
  for (const f of carCalls) {
    if (f > refPos + eps && (!enforceBraking || canStopBeforeFloor(elevator, f))) {
      primary.push(f);
    }
  }
  for (const call of assigned) {
    if (call.direction === "UP" && call.floor > refPos + eps && (!enforceBraking || canStopBeforeFloor(elevator, call.floor))) {
      primary.push(call.floor);
    }
  }
  if (primary.length > 0) {
    return Math.min(...primary);
  }
  const turnaround = [];
  for (const call of assigned) {
    if (call.direction === "DOWN" && call.floor > refPos + eps && (!enforceBraking || canStopBeforeFloor(elevator, call.floor))) {
      turnaround.push(call.floor);
    }
  }
  if (turnaround.length > 0) {
    return Math.max(...turnaround);
  }
  return null;
}
function findDownTarget(elevator, carCalls, assigned, refPos, enforceBraking) {
  const eps = 0.001;
  const primary = [];
  for (const f of carCalls) {
    if (f < refPos - eps && (!enforceBraking || canStopBeforeFloor(elevator, f))) {
      primary.push(f);
    }
  }
  for (const call of assigned) {
    if (call.direction === "DOWN" && call.floor < refPos - eps && (!enforceBraking || canStopBeforeFloor(elevator, call.floor))) {
      primary.push(call.floor);
    }
  }
  if (primary.length > 0) {
    return Math.max(...primary);
  }
  const turnaround = [];
  for (const call of assigned) {
    if (call.direction === "UP" && call.floor < refPos - eps && (!enforceBraking || canStopBeforeFloor(elevator, call.floor))) {
      turnaround.push(call.floor);
    }
  }
  if (turnaround.length > 0) {
    return Math.min(...turnaround);
  }
  return null;
}
function computeNextTargetFloor(elevator, hallCalls) {
  const carCalls = Array.from(elevator.carCalls);
  const assigned = getAssignedHallCalls(elevator.id, hallCalls);
  if (carCalls.length === 0 && assigned.length === 0) {
    return { targetFloor: null, direction: "IDLE" };
  }
  if (elevator.phase !== "MOVING") {
    const hasCurrentCarCall = elevator.carCalls.has(elevator.currentFloor);
    const currentHallCall = assigned.find((c) => c.floor === elevator.currentFloor);
    if (hasCurrentCarCall || currentHallCall) {
      const dir = elevator.direction !== "IDLE" ? elevator.direction : currentHallCall ? currentHallCall.direction : "IDLE";
      return { targetFloor: elevator.currentFloor, direction: dir };
    }
  }
  const isMoving = elevator.phase === "MOVING";
  const refPos = elevator.position;
  if (elevator.direction === "UP") {
    const upTarget = findUpTarget(elevator, carCalls, assigned, refPos, isMoving);
    if (upTarget !== null) {
      return { targetFloor: upTarget, direction: "UP" };
    }
    const downTarget = findDownTarget(elevator, carCalls, assigned, refPos, false);
    if (downTarget !== null) {
      return { targetFloor: downTarget, direction: "DOWN" };
    }
    const fallbackUp = findUpTarget(elevator, carCalls, assigned, refPos, false);
    if (fallbackUp !== null) {
      return { targetFloor: fallbackUp, direction: "UP" };
    }
    return { targetFloor: null, direction: "IDLE" };
  }
  if (elevator.direction === "DOWN") {
    const downTarget = findDownTarget(elevator, carCalls, assigned, refPos, isMoving);
    if (downTarget !== null) {
      return { targetFloor: downTarget, direction: "DOWN" };
    }
    const upTarget = findUpTarget(elevator, carCalls, assigned, refPos, false);
    if (upTarget !== null) {
      return { targetFloor: upTarget, direction: "UP" };
    }
    const fallbackDown = findDownTarget(elevator, carCalls, assigned, refPos, false);
    if (fallbackDown !== null) {
      return { targetFloor: fallbackDown, direction: "DOWN" };
    }
    return { targetFloor: null, direction: "IDLE" };
  }
  const allStops = [...carCalls, ...assigned.map((c) => c.floor)];
  let nearest = allStops[0];
  let bestDist = Math.abs(nearest - refPos);
  for (let i = 1;i < allStops.length; i++) {
    const d = Math.abs(allStops[i] - refPos);
    if (d < bestDist) {
      bestDist = d;
      nearest = allStops[i];
    }
  }
  if (Math.abs(nearest - refPos) <= 0.001) {
    const matchCall = assigned.find((c) => c.floor === Math.round(nearest));
    return {
      targetFloor: Math.round(nearest),
      direction: matchCall ? matchCall.direction : "IDLE"
    };
  }
  if (nearest > refPos) {
    const upTarget = findUpTarget(elevator, carCalls, assigned, refPos, false);
    return { targetFloor: upTarget ?? nearest, direction: "UP" };
  }
  const downTarget = findDownTarget(elevator, carCalls, assigned, refPos, false);
  return { targetFloor: downTarget ?? nearest, direction: "DOWN" };
}
function estimateDoorRemainingFloorEquiv(elevator) {
  const speed = SIM_CONFIG.MAX_SPEED_FLOORS_PER_SEC;
  if (elevator.phase === "OPENING") {
    const openRem = (1 - elevator.doorProgress) * SIM_CONFIG.DOOR_OPEN_DURATION;
    return (openRem + SIM_CONFIG.DOOR_DWELL_DURATION + SIM_CONFIG.DOOR_CLOSE_DURATION) * speed;
  }
  if (elevator.phase === "OPEN") {
    return (Math.max(0, elevator.dwellTimer) + SIM_CONFIG.DOOR_CLOSE_DURATION) * speed;
  }
  if (elevator.phase === "CLOSING") {
    return elevator.doorProgress * SIM_CONFIG.DOOR_CLOSE_DURATION * speed;
  }
  return 0;
}
function scoreElevatorForHallCall(elevator, call, hallCalls) {
  const assignedOther = getAssignedHallCalls(elevator.id, hallCalls).filter((c) => c.key !== call.key);
  const committedSet = new Set(elevator.carCalls);
  for (const c of assignedOther) {
    committedSet.add(c.floor);
  }
  const committedStops = Array.from(committedSet);
  const committedStopCount = committedStops.length;
  const doorRemaining = estimateDoorRemainingFloorEquiv(elevator);
  const loadPenalty = committedStopCount * 1.2;
  const tieBreaker = elevator.floorsTraveled * 0.001 + elevator.id * 0.0001;
  let effectiveDir = elevator.direction;
  if (effectiveDir === "IDLE" && committedStopCount > 0) {
    const nearest = committedStops.reduce((best, f) => Math.abs(f - elevator.position) < Math.abs(best - elevator.position) ? f : best);
    if (nearest > elevator.position + 0.01) {
      effectiveDir = "UP";
    } else if (nearest < elevator.position - 0.01) {
      effectiveDir = "DOWN";
    }
  }
  if (committedStopCount === 0 && call.assignedElevatorId === elevator.id) {
    return Math.abs(elevator.position - call.floor) + doorRemaining + tieBreaker;
  }
  if (effectiveDir === "IDLE" && committedStopCount === 0) {
    return Math.abs(elevator.position - call.floor) + doorRemaining + loadPenalty + tieBreaker;
  }
  if (elevator.phase !== "MOVING" && elevator.currentFloor === call.floor && (effectiveDir === "IDLE" || effectiveDir === call.direction)) {
    return Math.max(0, doorRemaining * 0.35 - 1) + tieBreaker;
  }
  const isAhead = effectiveDir === "UP" && call.floor > elevator.position + 0.01 || effectiveDir === "DOWN" && call.floor < elevator.position - 0.01;
  if (effectiveDir === call.direction && isAhead && canStopBeforeFloor(elevator, call.floor)) {
    let intermediateStops = 0;
    for (const stop of committedStops) {
      if (effectiveDir === "UP" && stop > elevator.position && stop < call.floor) {
        intermediateStops++;
      } else if (effectiveDir === "DOWN" && stop < elevator.position && stop > call.floor) {
        intermediateStops++;
      }
    }
    return Math.abs(call.floor - elevator.position) + intermediateStops * SIM_CONFIG.STOP_PENALTY_FLOORS + doorRemaining - 0.5 + tieBreaker;
  }
  let farStop = elevator.position;
  if (effectiveDir === "UP") {
    farStop = committedStops.length > 0 ? Math.max(...committedStops, elevator.position) : elevator.position;
  } else if (effectiveDir === "DOWN") {
    farStop = committedStops.length > 0 ? Math.min(...committedStops, elevator.position) : elevator.position;
  }
  return Math.abs(farStop - elevator.position) + Math.abs(farStop - call.floor) + committedStopCount * SIM_CONFIG.STOP_PENALTY_FLOORS + SIM_CONFIG.OPPOSITE_DIR_PENALTY + doorRemaining + loadPenalty + tieBreaker;
}
function dispatchHallCalls(elevators, hallCalls) {
  const decisions = [];
  for (const call of hallCalls.values()) {
    let bestElevator = elevators[0];
    let bestScore = Infinity;
    let currentScore = Infinity;
    let currentElevator = null;
    for (const elevator of elevators) {
      const score = scoreElevatorForHallCall(elevator, call, hallCalls);
      if (score < bestScore) {
        bestScore = score;
        bestElevator = elevator;
      }
      if (call.assignedElevatorId === elevator.id) {
        currentScore = score;
        currentElevator = elevator;
      }
    }
    if (call.assignedElevatorId === null || currentElevator === null) {
      call.assignedElevatorId = bestElevator.id;
      decisions.push({
        call,
        elevatorId: bestElevator.id,
        score: bestScore,
        reassigned: false
      });
      continue;
    }
    if (bestElevator.id !== currentElevator.id) {
      const currDist = Math.abs(currentElevator.position - call.floor);
      const isAlmostArriving = currDist <= 0.8 && currentElevator.phase === "MOVING" && (currentElevator.direction === "UP" && call.floor >= currentElevator.position || currentElevator.direction === "DOWN" && call.floor <= currentElevator.position);
      if (!isAlmostArriving && bestScore + SIM_CONFIG.REASSIGN_HYSTERESIS < currentScore) {
        call.assignedElevatorId = bestElevator.id;
        decisions.push({
          call,
          elevatorId: bestElevator.id,
          score: bestScore,
          reassigned: true
        });
      }
    }
  }
  return decisions;
}

// src/engine.ts
function createInitialElevator(id) {
  return {
    id,
    position: 0,
    velocity: 0,
    currentFloor: 0,
    phase: "IDLE",
    direction: "IDLE",
    doorProgress: 0,
    dwellTimer: 0,
    carCalls: new Set,
    targetFloor: null,
    tripsCompleted: 0,
    floorsTraveled: 0,
    lastArrivalSimTime: -10,
    arrivalDirection: "IDLE"
  };
}

class ElevatorSimulation {
  floorCount;
  elevatorCount;
  elevators = [];
  hallCalls = new Map;
  passengers = [];
  logs = [];
  paused = false;
  speed = 1;
  trafficMode = "OFF";
  simTime = 0;
  onArrival;
  nextLogId = 1;
  nextPassengerId = 1;
  trafficSpawnTimer = 0;
  totalWaitTime = 0;
  servedHallCalls = 0;
  maxWaitTime = 0;
  constructor(floorCount = SIM_CONFIG.FLOOR_COUNT, elevatorCount = SIM_CONFIG.ELEVATOR_COUNT) {
    this.floorCount = Math.max(2, floorCount);
    this.elevatorCount = Math.max(1, elevatorCount);
    this.initElevators();
    this.logEvent("SYSTEM", `Initialized ${this.floorCount} floors, ${this.elevatorCount} cars (LOOK)`);
  }
  initElevators() {
    this.elevators = [];
    for (let i = 0;i < this.elevatorCount; i++) {
      this.elevators.push(createInitialElevator(i));
    }
  }
  reset() {
    this.hallCalls.clear();
    this.passengers = [];
    this.logs = [];
    this.simTime = 0;
    this.totalWaitTime = 0;
    this.servedHallCalls = 0;
    this.maxWaitTime = 0;
    this.trafficSpawnTimer = this.trafficMode === "RUSH" ? 0.6 : 1.5;
    this.paused = false;
    this.initElevators();
    this.logEvent("SYSTEM", "Simulation reset to ground floor");
  }
  setPaused(paused) {
    if (this.paused === paused)
      return;
    this.paused = paused;
    this.logEvent("SYSTEM", paused ? "Simulation paused" : "Simulation resumed");
  }
  setSpeed(speed) {
    const clamped = Math.max(0.25, Math.min(8, speed));
    if (this.speed === clamped)
      return;
    this.speed = clamped;
    this.logEvent("SYSTEM", `Speed set to ${clamped}×`);
  }
  setTrafficMode(mode) {
    if (this.trafficMode === mode)
      return;
    this.trafficMode = mode;
    if (mode === "LIGHT") {
      this.trafficSpawnTimer = 0.8;
      this.logEvent("SYSTEM", "Traffic generator: Light");
    } else if (mode === "RUSH") {
      this.trafficSpawnTimer = 0.35;
      this.logEvent("SYSTEM", "Traffic generator: Rush Hour");
    } else {
      this.logEvent("SYSTEM", "Traffic generator: Manual");
    }
  }
  requestHallCall(floor, direction) {
    if (floor < 0 || floor >= this.floorCount)
      return false;
    if (floor === 0 && direction === "DOWN")
      return false;
    if (floor === this.floorCount - 1 && direction === "UP")
      return false;
    const dirGlyph = direction === "UP" ? "▲" : "▼";
    for (const elevator of this.elevators) {
      if (elevator.phase === "MOVING" || elevator.currentFloor !== floor)
        continue;
      const hasOpposingCalls = elevator.direction !== "IDLE" && elevator.direction !== direction;
      const hasOtherStops = elevator.carCalls.size > 0 || getAssignedHallCalls(elevator.id, this.hallCalls).length > 0;
      if (!hasOpposingCalls || !hasOtherStops) {
        if (elevator.phase === "OPEN" || elevator.phase === "OPENING") {
          elevator.dwellTimer = SIM_CONFIG.DOOR_DWELL_DURATION;
          if (elevator.direction === "IDLE" || !hasOtherStops) {
            elevator.direction = direction;
          }
          this.logEvent("DOOR", `Car ${elevator.id} held open at F${floor} (${dirGlyph})`, elevator.id, floor);
          return true;
        }
        if (elevator.phase === "CLOSING" || elevator.phase === "IDLE") {
          elevator.phase = "OPENING";
          elevator.direction = direction;
          elevator.lastArrivalSimTime = this.simTime;
          elevator.arrivalDirection = direction;
          this.logEvent("DOOR", `Car ${elevator.id} reopened at F${floor} (${dirGlyph})`, elevator.id, floor);
          this.boardWaitingPassengersAtFloor(elevator, floor);
          return true;
        }
      }
    }
    const key = hallCallKey(floor, direction);
    if (this.hallCalls.has(key)) {
      return false;
    }
    const call = {
      key,
      floor,
      direction,
      createdAt: this.simTime,
      assignedElevatorId: null
    };
    this.hallCalls.set(key, call);
    this.logEvent("HALL", `Hall call F${floor} ${dirGlyph}`, undefined, floor);
    this.dispatchAll();
    this.refreshTargets(true);
    return true;
  }
  requestCarCall(elevatorId, floor) {
    const elevator = this.elevators[elevatorId];
    if (!elevator || floor < 0 || floor >= this.floorCount)
      return false;
    if (elevator.phase !== "MOVING" && elevator.currentFloor === floor) {
      if (elevator.phase === "IDLE" || elevator.phase === "CLOSING") {
        elevator.phase = "OPENING";
        elevator.lastArrivalSimTime = this.simTime;
        this.logEvent("DOOR", `Car ${elevatorId} reopened at F${floor}`, elevatorId, floor);
      } else if (elevator.phase === "OPEN") {
        elevator.dwellTimer = SIM_CONFIG.DOOR_DWELL_DURATION;
        this.logEvent("DOOR", `Car ${elevatorId} dwell extended at F${floor}`, elevatorId, floor);
      }
      return true;
    }
    if (elevator.carCalls.has(floor))
      return false;
    elevator.carCalls.add(floor);
    this.logEvent("CAR", `Car ${elevatorId} → F${floor}`, elevatorId, floor);
    const next = computeNextTargetFloor(elevator, this.hallCalls);
    elevator.targetFloor = next.targetFloor;
    if (elevator.phase === "IDLE" && next.targetFloor !== null && next.targetFloor !== elevator.currentFloor) {
      elevator.direction = next.direction;
      elevator.phase = "MOVING";
    }
    this.dispatchAll();
    this.refreshTargets(false);
    return true;
  }
  openDoors(elevatorId) {
    const elevator = this.elevators[elevatorId];
    if (!elevator || elevator.phase === "MOVING")
      return;
    if (elevator.phase === "CLOSING" || elevator.phase === "IDLE") {
      elevator.phase = "OPENING";
      this.logEvent("DOOR", `Car ${elevatorId} doors opening (F${elevator.currentFloor})`, elevatorId, elevator.currentFloor);
    } else if (elevator.phase === "OPEN") {
      elevator.dwellTimer = SIM_CONFIG.DOOR_DWELL_DURATION;
      this.logEvent("DOOR", `Car ${elevatorId} dwell reset (F${elevator.currentFloor})`, elevatorId, elevator.currentFloor);
    }
  }
  closeDoors(elevatorId) {
    const elevator = this.elevators[elevatorId];
    if (!elevator || elevator.phase !== "OPEN")
      return;
    elevator.dwellTimer = 0;
    elevator.phase = "CLOSING";
    this.logEvent("DOOR", `Car ${elevatorId} doors closing (F${elevator.currentFloor})`, elevatorId, elevator.currentFloor);
  }
  step(realDeltaSec) {
    if (this.paused || realDeltaSec <= 0)
      return;
    const clampedReal = Math.min(realDeltaSec, 0.05);
    let remaining = clampedReal * this.speed;
    while (remaining > 0.000001) {
      const dt = Math.min(remaining, SIM_CONFIG.MAX_SUBSTEP_SEC);
      remaining -= dt;
      this.simTime += dt;
      if (this.trafficMode !== "OFF") {
        this.trafficSpawnTimer -= dt;
        if (this.trafficSpawnTimer <= 0) {
          this.spawnTrafficPassenger();
          this.trafficSpawnTimer = this.nextTrafficInterval();
        }
      }
      for (const elevator of this.elevators) {
        this.stepElevator(elevator, dt);
      }
    }
  }
  getTelemetry() {
    let tripsCompleted = 0;
    let totalFloorsTraveled = 0;
    let activeCarCalls = 0;
    for (const elevator of this.elevators) {
      tripsCompleted += elevator.tripsCompleted;
      totalFloorsTraveled += elevator.floorsTraveled;
      activeCarCalls += elevator.carCalls.size;
    }
    return {
      simTime: this.simTime,
      tripsCompleted,
      activeHallCalls: this.hallCalls.size,
      activeCarCalls,
      avgWaitTime: this.servedHallCalls > 0 ? this.totalWaitTime / this.servedHallCalls : 0,
      maxWaitTime: this.maxWaitTime,
      totalFloorsTraveled,
      servedHallCalls: this.servedHallCalls
    };
  }
  getPassengerCounts() {
    const waitingByFloor = new Array(this.floorCount).fill(0);
    const ridingByCar = new Array(this.elevatorCount).fill(0);
    for (const p of this.passengers) {
      if (p.boardedElevatorId === null) {
        if (p.originFloor >= 0 && p.originFloor < this.floorCount) {
          waitingByFloor[p.originFloor]++;
        }
      } else if (p.boardedElevatorId >= 0 && p.boardedElevatorId < this.elevatorCount) {
        ridingByCar[p.boardedElevatorId]++;
      }
    }
    return { waitingByFloor, ridingByCar };
  }
  dispatchAll() {
    const decisions = dispatchHallCalls(this.elevators, this.hallCalls);
    for (const d of decisions) {
      const dirGlyph = d.call.direction === "UP" ? "▲" : "▼";
      const verb = d.reassigned ? "reassigned" : "assigned";
      this.logEvent("DISPATCH", `F${d.call.floor} ${dirGlyph} ${verb} → Car ${d.elevatorId}`, d.elevatorId, d.call.floor);
    }
  }
  refreshTargets(startIdleCars) {
    for (const elevator of this.elevators) {
      const next = computeNextTargetFloor(elevator, this.hallCalls);
      elevator.targetFloor = next.targetFloor;
      if (startIdleCars && elevator.phase === "IDLE" && next.targetFloor !== null) {
        if (next.targetFloor === elevator.currentFloor) {
          this.handleArrival(elevator);
        } else {
          elevator.direction = next.direction;
          elevator.phase = "MOVING";
        }
      }
    }
  }
  stepElevator(elevator, dt) {
    switch (elevator.phase) {
      case "IDLE": {
        const next = computeNextTargetFloor(elevator, this.hallCalls);
        elevator.targetFloor = next.targetFloor;
        if (next.targetFloor === null) {
          elevator.direction = "IDLE";
          elevator.velocity = 0;
          break;
        }
        if (next.targetFloor === elevator.currentFloor) {
          elevator.position = elevator.currentFloor;
          elevator.velocity = 0;
          elevator.direction = next.direction;
          this.handleArrival(elevator);
          break;
        }
        elevator.direction = next.direction;
        elevator.phase = "MOVING";
        break;
      }
      case "MOVING": {
        const next = computeNextTargetFloor(elevator, this.hallCalls);
        elevator.targetFloor = next.targetFloor;
        if (next.targetFloor === null) {
          const settleFloor = elevator.velocity > 0.05 ? Math.min(this.floorCount - 1, Math.ceil(elevator.position)) : elevator.velocity < -0.05 ? Math.max(0, Math.floor(elevator.position)) : Math.round(elevator.position);
          const settleDist = settleFloor - elevator.position;
          if (Math.abs(settleDist) <= 0.02 || Math.abs(elevator.velocity) <= 0.05) {
            elevator.position = Math.max(0, Math.min(this.floorCount - 1, Math.round(elevator.position)));
            elevator.currentFloor = Math.round(elevator.position);
            elevator.velocity = 0;
            elevator.direction = "IDLE";
            elevator.phase = "IDLE";
            break;
          }
          const sign = Math.sign(settleDist);
          const vBrake = Math.sqrt(2 * SIM_CONFIG.ACCEL_FLOORS_PER_SEC2 * Math.abs(settleDist));
          const vDesired = sign * Math.min(SIM_CONFIG.MAX_SPEED_FLOORS_PER_SEC, vBrake);
          const dv = vDesired - elevator.velocity;
          const maxDv = SIM_CONFIG.ACCEL_FLOORS_PER_SEC2 * 1.25 * dt;
          elevator.velocity += Math.sign(dv) * Math.min(Math.abs(dv), maxDv);
          const prevPos = elevator.position;
          elevator.position = Math.max(0, Math.min(this.floorCount - 1, elevator.position + elevator.velocity * dt));
          elevator.floorsTraveled += Math.abs(elevator.position - prevPos);
          elevator.currentFloor = Math.round(elevator.position);
          break;
        }
        elevator.direction = next.direction;
        const target = next.targetFloor;
        const dist = target - elevator.position;
        const absDist = Math.abs(dist);
        const sign = Math.sign(dist);
        const vBrake = Math.sqrt(2 * SIM_CONFIG.ACCEL_FLOORS_PER_SEC2 * absDist);
        const vDesired = sign * Math.min(SIM_CONFIG.MAX_SPEED_FLOORS_PER_SEC, vBrake);
        const isSlowing = Math.abs(vDesired) < Math.abs(elevator.velocity) || Math.sign(vDesired) !== Math.sign(elevator.velocity);
        const maxAccel = isSlowing ? SIM_CONFIG.ACCEL_FLOORS_PER_SEC2 * 1.25 : SIM_CONFIG.ACCEL_FLOORS_PER_SEC2;
        const dv = vDesired - elevator.velocity;
        const maxDv = maxAccel * dt;
        if (Math.abs(dv) <= maxDv) {
          elevator.velocity = vDesired;
        } else {
          elevator.velocity += Math.sign(dv) * maxDv;
        }
        const prevPos = elevator.position;
        const nextPos = prevPos + elevator.velocity * dt;
        const crossedTarget = (prevPos - target) * (nextPos - target) <= 0;
        if (Math.abs(target - nextPos) <= 0.015 || crossedTarget) {
          elevator.floorsTraveled += Math.abs(target - prevPos);
          elevator.position = target;
          elevator.velocity = 0;
          elevator.currentFloor = target;
          this.handleArrival(elevator);
        } else {
          elevator.position = Math.max(0, Math.min(this.floorCount - 1, nextPos));
          elevator.floorsTraveled += Math.abs(elevator.position - prevPos);
          elevator.currentFloor = Math.round(elevator.position);
        }
        break;
      }
      case "OPENING": {
        elevator.doorProgress = Math.min(1, elevator.doorProgress + dt / SIM_CONFIG.DOOR_OPEN_DURATION);
        if (elevator.doorProgress >= 1) {
          elevator.doorProgress = 1;
          elevator.phase = "OPEN";
          elevator.dwellTimer = SIM_CONFIG.DOOR_DWELL_DURATION;
        }
        break;
      }
      case "OPEN": {
        elevator.dwellTimer -= dt;
        if (elevator.dwellTimer <= 0) {
          elevator.dwellTimer = 0;
          elevator.phase = "CLOSING";
        }
        break;
      }
      case "CLOSING": {
        elevator.doorProgress = Math.max(0, elevator.doorProgress - dt / SIM_CONFIG.DOOR_CLOSE_DURATION);
        if (elevator.doorProgress <= 0) {
          elevator.doorProgress = 0;
          const next = computeNextTargetFloor(elevator, this.hallCalls);
          elevator.targetFloor = next.targetFloor;
          if (next.targetFloor === elevator.currentFloor) {
            this.handleArrival(elevator);
          } else if (next.targetFloor !== null) {
            elevator.direction = next.direction;
            elevator.phase = "MOVING";
          } else {
            elevator.direction = "IDLE";
            elevator.phase = "IDLE";
            this.dispatchAll();
          }
        }
        break;
      }
    }
  }
  handleArrival(elevator) {
    const floor = elevator.currentFloor;
    elevator.carCalls.delete(floor);
    const assignedAfterCarClear = getAssignedHallCalls(elevator.id, this.hallCalls);
    const hasBeyondUp = Array.from(elevator.carCalls).some((f) => f > floor) || assignedAfterCarClear.some((c) => c.floor > floor);
    const hasBeyondDown = Array.from(elevator.carCalls).some((f) => f < floor) || assignedAfterCarClear.some((c) => c.floor < floor);
    const hasStopsBeyond = elevator.direction === "UP" ? hasBeyondUp : elevator.direction === "DOWN" ? hasBeyondDown : false;
    const upCall = this.hallCalls.get(hallCallKey(floor, "UP"));
    const downCall = this.hallCalls.get(hallCallKey(floor, "DOWN"));
    if (!hasStopsBeyond) {
      if (elevator.direction === "UP") {
        if (!upCall && downCall && downCall.assignedElevatorId === elevator.id) {
          elevator.direction = "DOWN";
        } else if (!upCall && downCall && !hasBeyondDown) {
          elevator.direction = "DOWN";
        } else if (!upCall && hasBeyondDown) {
          elevator.direction = "DOWN";
        } else if (!upCall && !downCall && !hasBeyondDown) {
          elevator.direction = "IDLE";
        }
      } else if (elevator.direction === "DOWN") {
        if (!downCall && upCall && upCall.assignedElevatorId === elevator.id) {
          elevator.direction = "UP";
        } else if (!downCall && upCall && !hasBeyondUp) {
          elevator.direction = "UP";
        } else if (!downCall && hasBeyondUp) {
          elevator.direction = "UP";
        } else if (!downCall && !upCall && !hasBeyondUp) {
          elevator.direction = "IDLE";
        }
      } else {
        if (upCall && upCall.assignedElevatorId === elevator.id) {
          elevator.direction = "UP";
        } else if (downCall && downCall.assignedElevatorId === elevator.id) {
          elevator.direction = "DOWN";
        } else if (upCall) {
          elevator.direction = "UP";
        } else if (downCall) {
          elevator.direction = "DOWN";
        }
      }
    }
    const callsToClear = [];
    if (elevator.direction === "UP" && upCall) {
      callsToClear.push(upCall);
    } else if (elevator.direction === "DOWN" && downCall) {
      callsToClear.push(downCall);
    } else if (!hasStopsBeyond) {
      if (upCall && upCall.assignedElevatorId === elevator.id) {
        callsToClear.push(upCall);
        elevator.direction = "UP";
      } else if (downCall && downCall.assignedElevatorId === elevator.id) {
        callsToClear.push(downCall);
        elevator.direction = "DOWN";
      }
    }
    for (const call of callsToClear) {
      this.hallCalls.delete(call.key);
      const wait = Math.max(0, this.simTime - call.createdAt);
      this.totalWaitTime += wait;
      this.servedHallCalls += 1;
      if (wait > this.maxWaitTime) {
        this.maxWaitTime = wait;
      }
    }
    if (this.passengers.length > 0) {
      this.passengers = this.passengers.filter((p) => !(p.boardedElevatorId === elevator.id && p.destinationFloor === floor));
      this.boardWaitingPassengersAtFloor(elevator, floor);
    }
    elevator.tripsCompleted += 1;
    elevator.lastArrivalSimTime = this.simTime;
    elevator.arrivalDirection = elevator.direction;
    elevator.phase = "OPENING";
    const dirSuffix = elevator.direction === "UP" ? " ▲" : elevator.direction === "DOWN" ? " ▼" : "";
    this.logEvent("ARRIVE", `Car ${elevator.id} arrived at F${floor}${dirSuffix}`, elevator.id, floor);
    this.onArrival?.(elevator.id, floor, elevator.direction);
    this.dispatchAll();
    this.refreshTargets(false);
  }
  boardWaitingPassengersAtFloor(elevator, floor) {
    const hasOtherStops = elevator.carCalls.size > 0 || getAssignedHallCalls(elevator.id, this.hallCalls).length > 0;
    for (const p of this.passengers) {
      if (p.boardedElevatorId !== null || p.originFloor !== floor)
        continue;
      if (elevator.direction === "IDLE" || elevator.direction === p.direction || !hasOtherStops && elevator.carCalls.size === 0) {
        p.boardedElevatorId = elevator.id;
        if (elevator.direction === "IDLE" || !hasOtherStops) {
          elevator.direction = p.direction;
        }
        elevator.carCalls.add(p.destinationFloor);
      }
    }
  }
  spawnTrafficPassenger() {
    if (this.passengers.length >= 40)
      return;
    let origin = 0;
    let destination = 1;
    if (this.trafficMode === "RUSH" && Math.random() < 0.65) {
      origin = 0;
      destination = 1 + Math.floor(Math.random() * (this.floorCount - 1));
    } else {
      origin = Math.floor(Math.random() * this.floorCount);
      destination = Math.floor(Math.random() * (this.floorCount - 1));
      if (destination >= origin) {
        destination += 1;
      }
    }
    const direction = destination > origin ? "UP" : "DOWN";
    this.passengers.push({
      id: this.nextPassengerId++,
      originFloor: origin,
      destinationFloor: destination,
      direction,
      spawnedAt: this.simTime,
      boardedElevatorId: null
    });
    const servedImmediately = this.requestHallCall(origin, direction);
    if (servedImmediately) {
      for (const elevator of this.elevators) {
        if (elevator.phase !== "MOVING" && elevator.currentFloor === origin && (elevator.phase === "OPENING" || elevator.phase === "OPEN") && (elevator.direction === "IDLE" || elevator.direction === direction)) {
          this.boardWaitingPassengersAtFloor(elevator, origin);
          break;
        }
      }
    }
  }
  nextTrafficInterval() {
    if (this.trafficMode === "RUSH") {
      return 1.2 + Math.random() * 1.4;
    }
    return 3.4 + Math.random() * 2.8;
  }
  logEvent(type, message, elevatorId, floor) {
    this.logs.unshift({
      id: this.nextLogId++,
      simTime: this.simTime,
      type,
      message,
      elevatorId,
      floor
    });
    if (this.logs.length > SIM_CONFIG.MAX_LOG_ENTRIES) {
      this.logs.length = SIM_CONFIG.MAX_LOG_ENTRIES;
    }
  }
}

// src/ui.ts
function directionArrow(dir) {
  if (dir === "UP")
    return "▲";
  if (dir === "DOWN")
    return "▼";
  return "—";
}
function phaseLabel(phase) {
  switch (phase) {
    case "IDLE":
      return "IDLE";
    case "MOVING":
      return "MOVING";
    case "OPENING":
      return "OPENING";
    case "OPEN":
      return "OPEN";
    case "CLOSING":
      return "CLOSING";
  }
}
function formatSimTime(seconds) {
  const s = Math.floor(seconds);
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${mins}:${rem.toString().padStart(2, "0")}`;
}
function formatWait(seconds) {
  return `${seconds.toFixed(1)}s`;
}

class ElevatorUI {
  sim;
  sound;
  specPill;
  pauseBtn;
  pauseIconPlay;
  pauseIconPause;
  pauseLabel;
  soundBtn;
  soundLabel;
  soundIconOn;
  soundIconOff;
  resetBtn;
  speedButtons = [];
  trafficButtons = [];
  buildingRoot;
  copGrid;
  kpiTrips;
  kpiCalls;
  kpiAvgWait;
  kpiFloors;
  simClock;
  logList;
  floorRefs = [];
  shaftRefs = [];
  copRefs = [];
  lastTopLogId = -1;
  lastLogCount = -1;
  lastTripsText = "";
  lastCallsText = "";
  lastWaitText = "";
  lastFloorsText = "";
  lastClockText = "";
  lastPaused = null;
  lastSpeed = null;
  lastTraffic = null;
  lastSoundEnabled = null;
  constructor(sim, sound) {
    this.sim = sim;
    this.sound = sound;
    this.specPill = this.requireEl("spec-pill");
    this.pauseBtn = this.requireEl("btn-pause");
    this.pauseIconPlay = this.requireEl("icon-play");
    this.pauseIconPause = this.requireEl("icon-pause");
    this.pauseLabel = this.requireEl("pause-label");
    this.soundBtn = this.requireEl("btn-sound");
    this.soundLabel = this.requireEl("sound-label");
    this.soundIconOn = this.requireEl("icon-sound-on");
    this.soundIconOff = this.requireEl("icon-sound-off");
    this.resetBtn = this.requireEl("btn-reset");
    this.buildingRoot = this.requireEl("building-root");
    this.copGrid = this.requireEl("cop-grid");
    this.kpiTrips = this.requireEl("kpi-trips");
    this.kpiCalls = this.requireEl("kpi-calls");
    this.kpiAvgWait = this.requireEl("kpi-avg-wait");
    this.kpiFloors = this.requireEl("kpi-floors");
    this.simClock = this.requireEl("sim-clock");
    this.logList = this.requireEl("dispatch-log");
    this.applyDimensions();
    this.buildTopbarControls();
    this.buildBuilding();
    this.buildCopGrid();
    this.bindGlobalEvents();
    this.render();
  }
  requireEl(id) {
    const el = document.getElementById(id);
    if (!el) {
      throw new Error(`Required element #${id} not found in DOM`);
    }
    return el;
  }
  applyDimensions() {
    const root = document.documentElement;
    root.style.setProperty("--floor-count", String(this.sim.floorCount));
    root.style.setProperty("--elevator-count", String(this.sim.elevatorCount));
    this.specPill.textContent = `${this.sim.floorCount}F · ${this.sim.elevatorCount}C · LOOK DISPATCH`;
  }
  buildTopbarControls() {
    const speedGroup = this.requireEl("speed-group");
    speedGroup.innerHTML = "";
    for (const s of SIM_CONFIG.SPEED_OPTIONS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "seg-btn";
      btn.dataset.speed = String(s);
      btn.textContent = `${s}×`;
      btn.addEventListener("click", () => {
        this.sim.setSpeed(s);
        this.renderControls();
      });
      speedGroup.appendChild(btn);
      this.speedButtons.push(btn);
    }
    const trafficGroup = this.requireEl("traffic-group");
    trafficGroup.innerHTML = "";
    const modes = [
      { mode: "OFF", label: "Manual" },
      { mode: "LIGHT", label: "Light" },
      { mode: "RUSH", label: "Rush" }
    ];
    for (const item of modes) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "seg-btn";
      btn.dataset.traffic = item.mode;
      btn.textContent = item.label;
      btn.addEventListener("click", () => {
        this.sim.setTrafficMode(item.mode);
        this.renderControls();
      });
      trafficGroup.appendChild(btn);
      this.trafficButtons.push(btn);
    }
    this.pauseBtn.addEventListener("click", () => {
      this.sim.setPaused(!this.sim.paused);
      this.renderControls();
    });
    this.soundBtn.addEventListener("click", () => {
      this.sound.toggle();
      this.renderControls();
    });
    this.resetBtn.addEventListener("click", () => {
      this.sim.reset();
      this.lastTopLogId = -1;
      this.lastLogCount = -1;
      this.render();
    });
  }
  buildBuilding() {
    this.buildingRoot.innerHTML = "";
    this.floorRefs = new Array(this.sim.floorCount);
    this.shaftRefs = new Array(this.sim.elevatorCount);
    const header = document.createElement("div");
    header.className = "building-header";
    const landingHeader = document.createElement("div");
    landingHeader.className = "landing-header";
    landingHeader.innerHTML = "<span>FLOOR</span><span>CALLS</span>";
    header.appendChild(landingHeader);
    for (let e = 0;e < this.sim.elevatorCount; e++) {
      const sh = document.createElement("div");
      sh.className = "shaft-header";
      const topRow = document.createElement("div");
      topRow.className = "shaft-header-top";
      const carLabel = document.createElement("span");
      carLabel.className = "shaft-car-id";
      carLabel.textContent = `E${e}`;
      const phase = document.createElement("span");
      phase.className = "phase-pill phase-idle";
      phase.textContent = "IDLE";
      topRow.append(carLabel, phase);
      const led = document.createElement("div");
      led.className = "shaft-led";
      const floorLed = document.createElement("span");
      floorLed.className = "led-floor";
      floorLed.textContent = "F0";
      const dirLed = document.createElement("span");
      dirLed.className = "led-dir dir-idle";
      dirLed.textContent = "—";
      led.append(floorLed, dirLed);
      sh.append(topRow, led);
      header.appendChild(sh);
      this.shaftRefs[e] = {
        headerLedFloor: floorLed,
        headerDir: dirLed,
        headerPhase: phase,
        track: document.createElement("div"),
        cable: document.createElement("div"),
        carWrapper: document.createElement("div"),
        carInterior: document.createElement("div"),
        carTarget: document.createElement("span"),
        carPax: document.createElement("span"),
        doorLeft: document.createElement("div"),
        doorRight: document.createElement("div"),
        floorCells: new Array(this.sim.floorCount),
        lastFloorText: "",
        lastDir: "IDLE",
        lastPhase: "IDLE",
        lastTargetText: "",
        lastPaxText: "",
        lastArrivalFlash: -1,
        lastGlowing: false,
        lastMovingState: "",
        lastActiveFloorCell: -1
      };
    }
    const body = document.createElement("div");
    body.className = "building-body";
    const floorsCol = document.createElement("div");
    floorsCol.className = "floors-column";
    for (let f = this.sim.floorCount - 1;f >= 0; f--) {
      const row = document.createElement("div");
      row.className = "floor-row";
      row.dataset.floor = String(f);
      if (f === 0)
        row.classList.add("floor-ground");
      const badge = document.createElement("div");
      badge.className = "floor-badge";
      const num = document.createElement("span");
      num.className = "floor-num";
      num.textContent = String(f);
      badge.appendChild(num);
      if (f === 0) {
        const g = document.createElement("span");
        g.className = "floor-ground-tag";
        g.textContent = "G";
        badge.appendChild(g);
      }
      const waitBadge = document.createElement("span");
      waitBadge.className = "floor-wait-badge";
      waitBadge.hidden = true;
      badge.appendChild(waitBadge);
      const controls = document.createElement("div");
      controls.className = "hall-controls";
      let upBtn = null;
      let upTag = null;
      if (f < this.sim.floorCount - 1) {
        const pair = document.createElement("div");
        pair.className = "hall-btn-pair";
        upBtn = document.createElement("button");
        upBtn.type = "button";
        upBtn.className = "hall-btn hall-up";
        upBtn.dataset.floor = String(f);
        upBtn.dataset.dir = "UP";
        upBtn.setAttribute("aria-label", `Call elevator up from floor ${f}`);
        upBtn.textContent = "▲";
        upBtn.addEventListener("click", () => {
          this.sim.requestHallCall(f, "UP");
          this.render();
        });
        upTag = document.createElement("span");
        upTag.className = "assign-tag assign-up";
        upTag.hidden = true;
        pair.append(upBtn, upTag);
        controls.appendChild(pair);
      } else {
        const spacer = document.createElement("div");
        spacer.className = "hall-btn-spacer";
        controls.appendChild(spacer);
      }
      let downBtn = null;
      let downTag = null;
      if (f > 0) {
        const pair = document.createElement("div");
        pair.className = "hall-btn-pair";
        downBtn = document.createElement("button");
        downBtn.type = "button";
        downBtn.className = "hall-btn hall-down";
        downBtn.dataset.floor = String(f);
        downBtn.dataset.dir = "DOWN";
        downBtn.setAttribute("aria-label", `Call elevator down from floor ${f}`);
        downBtn.textContent = "▼";
        downBtn.addEventListener("click", () => {
          this.sim.requestHallCall(f, "DOWN");
          this.render();
        });
        downTag = document.createElement("span");
        downTag.className = "assign-tag assign-down";
        downTag.hidden = true;
        pair.append(downBtn, downTag);
        controls.appendChild(pair);
      } else {
        const spacer = document.createElement("div");
        spacer.className = "hall-btn-spacer";
        controls.appendChild(spacer);
      }
      row.append(badge, controls);
      floorsCol.appendChild(row);
      this.floorRefs[f] = {
        row,
        upBtn,
        downBtn,
        upTag,
        downTag,
        waitBadge,
        lastUpActive: false,
        lastDownActive: false,
        lastUpTag: "",
        lastDownTag: "",
        lastWaitText: ""
      };
    }
    body.appendChild(floorsCol);
    for (let e = 0;e < this.sim.elevatorCount; e++) {
      const ref = this.shaftRefs[e];
      const track = ref.track;
      track.className = "shaft-track";
      track.dataset.elevator = String(e);
      const rails = document.createElement("div");
      rails.className = "shaft-rails";
      track.appendChild(rails);
      const cable = ref.cable;
      cable.className = "hoist-cable";
      track.appendChild(cable);
      const cellsContainer = document.createElement("div");
      cellsContainer.className = "shaft-cells";
      for (let f = this.sim.floorCount - 1;f >= 0; f--) {
        const cell = document.createElement("div");
        cell.className = "shaft-floor-cell";
        if (f === 0)
          cell.classList.add("cell-ground");
        const lantern = document.createElement("div");
        lantern.className = "arrival-lantern";
        cell.appendChild(lantern);
        cellsContainer.appendChild(cell);
        ref.floorCells[f] = cell;
      }
      track.appendChild(cellsContainer);
      const carWrapper = ref.carWrapper;
      carWrapper.className = "elevator-car-wrapper";
      carWrapper.dataset.elevator = String(e);
      carWrapper.title = `Car ${e} — click to highlight its control panel`;
      carWrapper.addEventListener("click", () => this.highlightCopCard(e));
      const shackle = document.createElement("div");
      shackle.className = "car-shackle";
      const carBody = document.createElement("div");
      carBody.className = "elevator-car";
      const doorway = document.createElement("div");
      doorway.className = "car-doorway";
      const interior = ref.carInterior;
      interior.className = "car-interior";
      const carTag = document.createElement("span");
      carTag.className = "car-id-tag";
      carTag.textContent = `E${e}`;
      const carTarget = ref.carTarget;
      carTarget.className = "car-target-tag";
      const carPax = ref.carPax;
      carPax.className = "car-pax-tag";
      carPax.hidden = true;
      interior.append(carTag, carTarget, carPax);
      const doorLeft = ref.doorLeft;
      doorLeft.className = "car-door door-left";
      const doorRight = ref.doorRight;
      doorRight.className = "car-door door-right";
      doorway.append(interior, doorLeft, doorRight);
      carBody.appendChild(doorway);
      carWrapper.append(shackle, carBody);
      track.appendChild(carWrapper);
      body.appendChild(track);
    }
    this.buildingRoot.append(header, body);
  }
  buildCopGrid() {
    this.copGrid.innerHTML = "";
    this.copRefs = [];
    for (let e = 0;e < this.sim.elevatorCount; e++) {
      const card = document.createElement("article");
      card.className = "cop-card";
      card.dataset.elevator = String(e);
      const head = document.createElement("div");
      head.className = "cop-header";
      const titleWrap = document.createElement("div");
      titleWrap.className = "cop-title-wrap";
      const title = document.createElement("span");
      title.className = "cop-title";
      title.textContent = `CAR ${e}`;
      const phaseBadge = document.createElement("span");
      phaseBadge.className = "phase-pill phase-idle";
      phaseBadge.textContent = "IDLE";
      titleWrap.append(title, phaseBadge);
      const led = document.createElement("div");
      led.className = "cop-led";
      const ledFloor = document.createElement("span");
      ledFloor.className = "led-floor";
      ledFloor.textContent = "F0";
      const ledDir = document.createElement("span");
      ledDir.className = "led-dir dir-idle";
      ledDir.textContent = "—";
      led.append(ledFloor, ledDir);
      head.append(titleWrap, led);
      const btnGrid = document.createElement("div");
      btnGrid.className = "cop-floor-grid";
      const floorBtns = [];
      for (let f = 0;f < this.sim.floorCount; f++) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "cop-floor-btn";
        btn.dataset.elevator = String(e);
        btn.dataset.floor = String(f);
        btn.setAttribute("aria-label", `Send Car ${e} to floor ${f}`);
        btn.textContent = String(f);
        btn.addEventListener("click", () => {
          this.sim.requestCarCall(e, f);
          this.render();
        });
        btnGrid.appendChild(btn);
        floorBtns.push(btn);
      }
      const footer = document.createElement("div");
      footer.className = "cop-footer";
      const doorBtns = document.createElement("div");
      doorBtns.className = "cop-door-btns";
      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = "cop-door-btn";
      openBtn.textContent = "◄|►";
      openBtn.title = "Open / Hold Doors";
      openBtn.setAttribute("aria-label", `Open doors for Car ${e}`);
      openBtn.addEventListener("click", () => {
        this.sim.openDoors(e);
        this.render();
      });
      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "cop-door-btn";
      closeBtn.textContent = "►|◄";
      closeBtn.title = "Close Doors";
      closeBtn.setAttribute("aria-label", `Close doors for Car ${e}`);
      closeBtn.disabled = true;
      closeBtn.addEventListener("click", () => {
        this.sim.closeDoors(e);
        this.render();
      });
      doorBtns.append(openBtn, closeBtn);
      const nextStop = document.createElement("span");
      nextStop.className = "cop-next-stop";
      nextStop.textContent = "NEXT —";
      footer.append(doorBtns, nextStop);
      card.append(head, btnGrid, footer);
      this.copGrid.appendChild(card);
      this.copRefs.push({
        card,
        ledFloor,
        ledDir,
        phaseBadge,
        nextStop,
        floorBtns,
        openBtn,
        closeBtn,
        highlightTimer: null,
        lastFloorText: "",
        lastDir: "IDLE",
        lastPhase: "IDLE",
        lastNextText: "",
        lastCurrentFloor: -1,
        lastActiveMask: new Array(this.sim.floorCount).fill(false),
        lastOpenDisabled: false,
        lastCloseDisabled: true
      });
    }
  }
  bindGlobalEvents() {
    window.addEventListener("keydown", (event) => {
      const target = event.target;
      const tag = target?.tagName ?? "";
      if (tag === "BUTTON" || tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") {
        return;
      }
      if (event.code === "Space") {
        event.preventDefault();
        this.sim.setPaused(!this.sim.paused);
        this.renderControls();
      } else if (event.key === "r" && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        this.sim.reset();
        this.lastTopLogId = -1;
        this.lastLogCount = -1;
        this.render();
      }
    });
  }
  highlightCopCard(elevatorId) {
    const ref = this.copRefs[elevatorId];
    if (!ref)
      return;
    if (ref.highlightTimer !== null) {
      window.clearTimeout(ref.highlightTimer);
    }
    ref.card.classList.remove("cop-highlight");
    ref.card.offsetWidth;
    ref.card.classList.add("cop-highlight");
    ref.card.scrollIntoView({ block: "nearest", behavior: "smooth" });
    ref.highlightTimer = window.setTimeout(() => {
      ref.card.classList.remove("cop-highlight");
      ref.highlightTimer = null;
    }, 1250);
  }
  render() {
    const passengerCounts = this.sim.getPassengerCounts();
    this.renderControls();
    this.renderFloors(passengerCounts.waitingByFloor);
    this.renderElevators(passengerCounts.ridingByCar);
    this.renderTelemetry();
    this.renderLog();
  }
  renderControls() {
    if (this.lastPaused !== this.sim.paused) {
      this.lastPaused = this.sim.paused;
      this.pauseBtn.classList.toggle("is-paused", this.sim.paused);
      this.pauseLabel.textContent = this.sim.paused ? "Resume" : "Pause";
      this.pauseIconPlay.style.display = this.sim.paused ? "block" : "none";
      this.pauseIconPause.style.display = this.sim.paused ? "none" : "block";
    }
    if (this.lastSpeed !== this.sim.speed) {
      this.lastSpeed = this.sim.speed;
      for (const btn of this.speedButtons) {
        btn.classList.toggle("is-active", Number(btn.dataset.speed) === this.sim.speed);
      }
    }
    if (this.lastTraffic !== this.sim.trafficMode) {
      this.lastTraffic = this.sim.trafficMode;
      for (const btn of this.trafficButtons) {
        btn.classList.toggle("is-active", btn.dataset.traffic === this.sim.trafficMode);
      }
    }
    const soundEnabled = this.sound.isEnabled();
    if (this.lastSoundEnabled !== soundEnabled) {
      this.lastSoundEnabled = soundEnabled;
      this.soundBtn.classList.toggle("is-active", soundEnabled);
      this.soundLabel.textContent = soundEnabled ? "Chime" : "Muted";
      this.soundIconOn.style.display = soundEnabled ? "block" : "none";
      this.soundIconOff.style.display = soundEnabled ? "none" : "block";
    }
  }
  renderFloors(waitingByFloor) {
    for (let f = 0;f < this.sim.floorCount; f++) {
      const ref = this.floorRefs[f];
      const upCall = this.sim.hallCalls.get(hallCallKey(f, "UP"));
      const downCall = this.sim.hallCalls.get(hallCallKey(f, "DOWN"));
      if (ref.upBtn && ref.upTag) {
        const active = Boolean(upCall);
        if (active !== ref.lastUpActive) {
          ref.lastUpActive = active;
          ref.upBtn.classList.toggle("is-active", active);
        }
        const tag = upCall && upCall.assignedElevatorId !== null ? `E${upCall.assignedElevatorId}` : "";
        if (tag !== ref.lastUpTag) {
          ref.lastUpTag = tag;
          ref.upTag.textContent = tag;
          ref.upTag.hidden = tag === "";
        }
      }
      if (ref.downBtn && ref.downTag) {
        const active = Boolean(downCall);
        if (active !== ref.lastDownActive) {
          ref.lastDownActive = active;
          ref.downBtn.classList.toggle("is-active", active);
        }
        const tag = downCall && downCall.assignedElevatorId !== null ? `E${downCall.assignedElevatorId}` : "";
        if (tag !== ref.lastDownTag) {
          ref.lastDownTag = tag;
          ref.downTag.textContent = tag;
          ref.downTag.hidden = tag === "";
        }
      }
      const waitCount = waitingByFloor[f] ?? 0;
      const waitText = waitCount > 0 ? `${waitCount}` : "";
      if (waitText !== ref.lastWaitText) {
        ref.lastWaitText = waitText;
        ref.waitBadge.textContent = waitText;
        ref.waitBadge.hidden = waitCount === 0;
      }
    }
  }
  renderElevators(ridingByCar) {
    const floorCount = this.sim.floorCount;
    const nowSim = this.sim.simTime;
    for (let e = 0;e < this.sim.elevatorCount; e++) {
      const el = this.sim.elevators[e];
      const shaft = this.shaftRefs[e];
      const cop = this.copRefs[e];
      shaft.carWrapper.style.transform = `translate3d(0, -${el.position * 100}%, 0)`;
      const cablePct = Math.max(0, (floorCount - 1 - el.position) / floorCount * 100);
      shaft.cable.style.height = `${cablePct}%`;
      const slide = el.doorProgress * 94;
      shaft.doorLeft.style.transform = `translate3d(-${slide}%, 0, 0)`;
      shaft.doorRight.style.transform = `translate3d(${slide}%, 0, 0)`;
      const isGlowing = el.doorProgress > 0.05;
      if (isGlowing !== shaft.lastGlowing) {
        shaft.lastGlowing = isGlowing;
        shaft.carInterior.classList.toggle("is-lit", isGlowing);
      }
      const movingState = el.phase === "MOVING" ? el.direction === "UP" ? "moving-up" : "moving-down" : el.phase === "IDLE" ? "idle" : "doors";
      if (movingState !== shaft.lastMovingState) {
        shaft.lastMovingState = movingState;
        shaft.carWrapper.dataset.state = movingState;
      }
      const arrivalActive = nowSim - el.lastArrivalSimTime < 1.8 && el.phase !== "MOVING";
      const activeCellFloor = arrivalActive ? el.currentFloor : -1;
      if (activeCellFloor !== shaft.lastActiveFloorCell) {
        if (shaft.lastActiveFloorCell >= 0) {
          shaft.floorCells[shaft.lastActiveFloorCell].classList.remove("is-arrived", "arrived-up", "arrived-down");
        }
        shaft.lastActiveFloorCell = activeCellFloor;
        if (activeCellFloor >= 0) {
          const cell = shaft.floorCells[activeCellFloor];
          cell.classList.add("is-arrived");
          if (el.arrivalDirection === "UP")
            cell.classList.add("arrived-up");
          if (el.arrivalDirection === "DOWN")
            cell.classList.add("arrived-down");
        }
      }
      const targetText = el.targetFloor !== null ? `→${el.targetFloor}` : "";
      if (targetText !== shaft.lastTargetText) {
        shaft.lastTargetText = targetText;
        shaft.carTarget.textContent = targetText;
      }
      const pax = ridingByCar[e] ?? 0;
      const paxText = pax > 0 ? `${pax}p` : "";
      if (paxText !== shaft.lastPaxText) {
        shaft.lastPaxText = paxText;
        shaft.carPax.textContent = paxText;
        shaft.carPax.hidden = pax === 0;
      }
      const floorText = `F${el.currentFloor}`;
      if (floorText !== shaft.lastFloorText) {
        shaft.lastFloorText = floorText;
        shaft.headerLedFloor.textContent = floorText;
      }
      if (floorText !== cop.lastFloorText) {
        cop.lastFloorText = floorText;
        cop.ledFloor.textContent = floorText;
      }
      if (el.direction !== shaft.lastDir) {
        shaft.lastDir = el.direction;
        shaft.headerDir.textContent = directionArrow(el.direction);
        shaft.headerDir.className = `led-dir dir-${el.direction.toLowerCase()}`;
      }
      if (el.direction !== cop.lastDir) {
        cop.lastDir = el.direction;
        cop.ledDir.textContent = directionArrow(el.direction);
        cop.ledDir.className = `led-dir dir-${el.direction.toLowerCase()}`;
      }
      if (el.phase !== shaft.lastPhase) {
        shaft.lastPhase = el.phase;
        shaft.headerPhase.textContent = phaseLabel(el.phase);
        shaft.headerPhase.className = `phase-pill phase-${el.phase.toLowerCase()}`;
      }
      if (el.phase !== cop.lastPhase) {
        cop.lastPhase = el.phase;
        cop.phaseBadge.textContent = phaseLabel(el.phase);
        cop.phaseBadge.className = `phase-pill phase-${el.phase.toLowerCase()}`;
      }
      const nextText = el.targetFloor !== null ? `NEXT F${el.targetFloor}` : "NEXT —";
      if (nextText !== cop.lastNextText) {
        cop.lastNextText = nextText;
        cop.nextStop.textContent = nextText;
      }
      if (el.currentFloor !== cop.lastCurrentFloor) {
        if (cop.lastCurrentFloor >= 0) {
          cop.floorBtns[cop.lastCurrentFloor].classList.remove("is-current");
        }
        cop.lastCurrentFloor = el.currentFloor;
        cop.floorBtns[el.currentFloor].classList.add("is-current");
      }
      for (let f = 0;f < floorCount; f++) {
        const active = el.carCalls.has(f);
        if (active !== cop.lastActiveMask[f]) {
          cop.lastActiveMask[f] = active;
          cop.floorBtns[f].classList.toggle("is-active", active);
        }
      }
      const openDisabled = el.phase === "MOVING";
      if (openDisabled !== cop.lastOpenDisabled) {
        cop.lastOpenDisabled = openDisabled;
        cop.openBtn.disabled = openDisabled;
      }
      const closeDisabled = el.phase !== "OPEN";
      if (closeDisabled !== cop.lastCloseDisabled) {
        cop.lastCloseDisabled = closeDisabled;
        cop.closeBtn.disabled = closeDisabled;
      }
    }
  }
  renderTelemetry() {
    const snap = this.sim.getTelemetry();
    const tripsText = String(snap.tripsCompleted);
    if (tripsText !== this.lastTripsText) {
      this.lastTripsText = tripsText;
      this.kpiTrips.textContent = tripsText;
    }
    const callsText = String(snap.activeHallCalls + snap.activeCarCalls);
    if (callsText !== this.lastCallsText) {
      this.lastCallsText = callsText;
      this.kpiCalls.textContent = callsText;
    }
    const waitText = formatWait(snap.avgWaitTime);
    if (waitText !== this.lastWaitText) {
      this.lastWaitText = waitText;
      this.kpiAvgWait.textContent = waitText;
    }
    const floorsText = snap.totalFloorsTraveled.toFixed(1);
    if (floorsText !== this.lastFloorsText) {
      this.lastFloorsText = floorsText;
      this.kpiFloors.textContent = floorsText;
    }
    const clockText = formatSimTime(snap.simTime);
    if (clockText !== this.lastClockText) {
      this.lastClockText = clockText;
      this.simClock.textContent = clockText;
    }
  }
  renderLog() {
    const logs = this.sim.logs;
    const topId = logs.length > 0 ? logs[0].id : 0;
    if (topId === this.lastTopLogId && logs.length === this.lastLogCount) {
      return;
    }
    this.lastTopLogId = topId;
    this.lastLogCount = logs.length;
    const frag = document.createDocumentFragment();
    const visibleCount = Math.min(logs.length, 24);
    for (let i = 0;i < visibleCount; i++) {
      const entry = logs[i];
      const li = document.createElement("li");
      li.className = `log-item log-${entry.type.toLowerCase()}`;
      const time = document.createElement("span");
      time.className = "log-time";
      time.textContent = formatSimTime(entry.simTime);
      const tag = document.createElement("span");
      tag.className = "log-tag";
      tag.textContent = entry.type;
      const msg = document.createElement("span");
      msg.className = "log-msg";
      msg.textContent = entry.message;
      li.append(time, tag, msg);
      frag.appendChild(li);
    }
    this.logList.innerHTML = "";
    this.logList.appendChild(frag);
  }
}

// script.ts
function bootstrap() {
  const sim = new ElevatorSimulation(FLOOR_COUNT, ELEVATOR_COUNT);
  const sound = new SoundController;
  sim.onArrival = (_elevatorId, _floor, direction) => {
    sound.playArrivalChime(direction);
  };
  const ui = new ElevatorUI(sim, sound);
  window.__ELEVATOR_SIM__ = sim;
  let lastTimestamp = performance.now();
  const frame = (now) => {
    const dt = Math.max(0, (now - lastTimestamp) / 1000);
    lastTimestamp = now;
    sim.step(dt);
    ui.render();
    window.requestAnimationFrame(frame);
  };
  window.requestAnimationFrame(frame);
}
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", bootstrap, { once: true });
} else {
  bootstrap();
}
