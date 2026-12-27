// constants.ts
var NUM_FLOORS = 10;
var NUM_ELEVATORS = 4;
var FLOOR_TRAVEL_TIME_MS = 1000;
var DOOR_OPEN_TIME_MS = 500;
var DOOR_DWELL_TIME_MS = 2000;
var DOOR_CLOSE_TIME_MS = 500;
var SPEED_OPTIONS = [0.5, 1, 2, 4];
var DEFAULT_SPEED = 1;

// Elevator.ts
var EPS = 0.000001;
function hallCallKey(floor, direction) {
  return `${floor}:${direction}`;
}
function oppositeDirection(direction) {
  return direction === "up" ? "down" : "up";
}

class Elevator {
  id;
  config;
  state = "idle";
  direction = "idle";
  doorState = "closed";
  doorProgress = 0;
  doorDwellElapsedMs = 0;
  position = 0;
  currentFloor = 0;
  cabinStops = new Map;
  assignedHallCalls = new Map;
  constructor(id, config) {
    this.id = id;
    this.config = config;
  }
  reset() {
    this.state = "idle";
    this.direction = "idle";
    this.doorState = "closed";
    this.doorProgress = 0;
    this.doorDwellElapsedMs = 0;
    this.position = 0;
    this.currentFloor = 0;
    this.cabinStops.clear();
    this.assignedHallCalls.clear();
  }
  hasAnyStops() {
    return this.cabinStops.size > 0 || this.assignedHallCalls.size > 0;
  }
  isStoppedAtFloor(floor) {
    return this.state !== "moving" && Math.abs(this.position - floor) <= EPS;
  }
  getServiceDirection() {
    if (this.state === "idle" || this.direction === "idle") {
      return "idle";
    }
    if (this.direction === "up") {
      const hasRegularUp = this.hasRegularStopsInDirection("up", false);
      if (hasRegularUp) {
        return "up";
      }
      const hasDownAbove = this.hasOppositeHallCallInDirection("up");
      if (hasDownAbove) {
        return "down";
      }
      return "up";
    } else {
      const hasRegularDown = this.hasRegularStopsInDirection("down", false);
      if (hasRegularDown) {
        return "down";
      }
      const hasUpBelow = this.hasOppositeHallCallInDirection("down");
      if (hasUpBelow) {
        return "up";
      }
      return "down";
    }
  }
  hasStopsAheadInDirection(dir, fromFloor) {
    const ref = fromFloor !== undefined ? fromFloor : this.position;
    for (const floor of this.cabinStops.keys()) {
      if (dir === "up" ? floor > ref + EPS : floor < ref - EPS) {
        return true;
      }
    }
    for (const call of this.assignedHallCalls.values()) {
      if (dir === "up" ? call.floor > ref + EPS : call.floor < ref - EPS) {
        return true;
      }
    }
    return false;
  }
  hasRegularStopsInDirection(dir, includeCurrent) {
    const ref = this.position;
    const cmp = (floor) => {
      if (dir === "up") {
        return includeCurrent ? floor >= ref - EPS : floor > ref + EPS;
      }
      return includeCurrent ? floor <= ref + EPS : floor < ref - EPS;
    };
    for (const floor of this.cabinStops.keys()) {
      if (cmp(floor))
        return true;
    }
    for (const call of this.assignedHallCalls.values()) {
      if (call.direction === dir && cmp(call.floor))
        return true;
    }
    return false;
  }
  hasOppositeHallCallInDirection(travelDir) {
    const opp = oppositeDirection(travelDir);
    const ref = this.position;
    for (const call of this.assignedHallCalls.values()) {
      if (call.direction !== opp)
        continue;
      if (travelDir === "up" ? call.floor > ref + EPS : call.floor < ref - EPS) {
        return true;
      }
    }
    return false;
  }
  addCabinDestination(floor, simTimeMs) {
    if (floor < 0 || floor >= this.config.numFloors) {
      return "invalid";
    }
    if (this.state === "doors" && this.isStoppedAtFloor(floor) && (this.doorState === "opening" || this.doorState === "open" || this.doorState === "closing")) {
      this.keepOrReopenDoors();
      return "reopened";
    }
    if (this.cabinStops.has(floor)) {
      return "duplicate";
    }
    this.cabinStops.set(floor, { floor, requestedAtMs: simTimeMs });
    if (this.state === "doors" && this.direction === "idle") {
      if (floor > this.currentFloor) {
        this.direction = "up";
      } else if (floor < this.currentFloor) {
        this.direction = "down";
      }
    }
    return "queued";
  }
  assignHallCall(call) {
    call.assignedElevatorId = this.id;
    this.assignedHallCalls.set(hallCallKey(call.floor, call.direction), call);
  }
  removeAssignedHallCall(floor, direction) {
    const key = hallCallKey(floor, direction);
    const call = this.assignedHallCalls.get(key);
    if (call) {
      this.assignedHallCalls.delete(key);
    }
    return call;
  }
  keepOrReopenDoors() {
    if (this.doorState === "closing") {
      this.doorState = "opening";
      this.doorDwellElapsedMs = 0;
    } else if (this.doorState === "open") {
      this.doorDwellElapsedMs = 0;
    } else if (this.doorState === "opening") {
      this.doorDwellElapsedMs = 0;
    }
  }
  startDoorCycle() {
    this.state = "doors";
    this.doorState = "opening";
    this.doorProgress = 0;
    this.doorDwellElapsedMs = 0;
  }
  getNextTargetInDirection(dir) {
    const ref = this.position;
    const isMoving = this.state === "moving";
    let bestRegular = null;
    for (const floor of this.cabinStops.keys()) {
      const ahead = dir === "up" ? isMoving ? floor > ref + EPS : floor >= ref - EPS : isMoving ? floor < ref - EPS : floor <= ref + EPS;
      if (!ahead)
        continue;
      if (bestRegular === null || (dir === "up" ? floor < bestRegular : floor > bestRegular)) {
        bestRegular = floor;
      }
    }
    for (const call of this.assignedHallCalls.values()) {
      if (call.direction !== dir)
        continue;
      const ahead = dir === "up" ? isMoving ? call.floor > ref + EPS : call.floor >= ref - EPS : isMoving ? call.floor < ref - EPS : call.floor <= ref + EPS;
      if (!ahead)
        continue;
      if (bestRegular === null || (dir === "up" ? call.floor < bestRegular : call.floor > bestRegular)) {
        bestRegular = call.floor;
      }
    }
    if (bestRegular !== null) {
      return bestRegular;
    }
    const opp = oppositeDirection(dir);
    let furthestOpposite = null;
    for (const call of this.assignedHallCalls.values()) {
      if (call.direction !== opp)
        continue;
      const ahead = dir === "up" ? isMoving ? call.floor > ref + EPS : call.floor >= ref - EPS : isMoving ? call.floor < ref - EPS : call.floor <= ref + EPS;
      if (!ahead)
        continue;
      if (furthestOpposite === null || (dir === "up" ? call.floor > furthestOpposite : call.floor < furthestOpposite)) {
        furthestOpposite = call.floor;
      }
    }
    return furthestOpposite;
  }
  getOrderedPendingStops() {
    if (!this.hasAnyStops()) {
      return [];
    }
    const ref = this.position;
    const isMoving = this.state === "moving";
    const cabin = Array.from(this.cabinStops.keys());
    const upCalls = Array.from(this.assignedHallCalls.values()).filter((c) => c.direction === "up").map((c) => c.floor);
    const downCalls = Array.from(this.assignedHallCalls.values()).filter((c) => c.direction === "down").map((c) => c.floor);
    let activeDir;
    if (this.direction === "up" || this.direction === "down") {
      activeDir = this.direction;
    } else {
      const allFloors = [...cabin, ...upCalls, ...downCalls];
      allFloors.sort((a, b) => Math.abs(a - ref) - Math.abs(b - ref));
      activeDir = allFloors[0] >= ref ? "up" : "down";
    }
    const ordered = [];
    const seen = new Set;
    const pushUnique = (floors) => {
      for (const f of floors) {
        if (!seen.has(f)) {
          seen.add(f);
          ordered.push(f);
        }
      }
    };
    if (activeDir === "up") {
      const aheadUp = [...cabin, ...upCalls].filter((f) => isMoving ? f > ref + EPS : f >= ref - EPS).sort((a, b) => a - b);
      pushUnique(aheadUp);
      const reverseDown = [...cabin, ...downCalls].filter((f) => !seen.has(f)).sort((a, b) => b - a);
      pushUnique(reverseDown);
      const remainingUp = upCalls.filter((f) => !seen.has(f)).sort((a, b) => a - b);
      pushUnique(remainingUp);
    } else {
      const aheadDown = [...cabin, ...downCalls].filter((f) => isMoving ? f < ref - EPS : f <= ref + EPS).sort((a, b) => b - a);
      pushUnique(aheadDown);
      const reverseUp = [...cabin, ...upCalls].filter((f) => !seen.has(f)).sort((a, b) => a - b);
      pushUnique(reverseUp);
      const remainingDown = downCalls.filter((f) => !seen.has(f)).sort((a, b) => b - a);
      pushUnique(remainingDown);
    }
    return ordered;
  }
  decideNextAction(simTimeMs, callbacks) {
    if (!this.hasAnyStops()) {
      const wasActive = this.state !== "idle" || this.direction !== "idle";
      this.state = "idle";
      this.direction = "idle";
      this.doorState = "closed";
      this.doorProgress = 0;
      if (wasActive) {
        callbacks.onDispatchReady(this, simTimeMs);
      }
      return;
    }
    const floor = this.currentFloor;
    const hasStopHere = this.cabinStops.has(floor) || this.assignedHallCalls.has(hallCallKey(floor, "up")) || this.assignedHallCalls.has(hallCallKey(floor, "down"));
    if (hasStopHere && Math.abs(this.position - floor) <= EPS) {
      callbacks.onArriveAtFloor(this, floor, simTimeMs);
      return;
    }
    if (this.direction === "up" && floor < this.config.numFloors - 1) {
      const nextUp = this.getNextTargetInDirection("up");
      if (nextUp !== null && nextUp > this.position + EPS) {
        this.state = "moving";
        return;
      }
    } else if (this.direction === "down" && floor > 0) {
      const nextDown = this.getNextTargetInDirection("down");
      if (nextDown !== null && nextDown < this.position - EPS) {
        this.state = "moving";
        return;
      }
    }
    const prevDir = this.direction;
    if (this.direction === "up" && this.hasStopsAheadInDirection("down")) {
      this.direction = "down";
    } else if (this.direction === "down" && this.hasStopsAheadInDirection("up")) {
      this.direction = "up";
    } else {
      const allFloors = [
        ...this.cabinStops.keys(),
        ...Array.from(this.assignedHallCalls.values()).map((c) => c.floor)
      ];
      allFloors.sort((a, b) => Math.abs(a - this.position) - Math.abs(b - this.position));
      const nearest = allFloors[0];
      if (nearest > this.position + EPS) {
        this.direction = "up";
      } else if (nearest < this.position - EPS) {
        this.direction = "down";
      } else {
        callbacks.onArriveAtFloor(this, Math.round(nearest), simTimeMs);
        return;
      }
    }
    this.state = "moving";
    if (prevDir !== this.direction) {
      callbacks.onDispatchReady(this, simTimeMs);
    }
  }
  step(dtMs, simTimeStartMs, callbacks) {
    let remainingMs = dtMs;
    let currentTimeMs = simTimeStartMs;
    let guard = 0;
    while (remainingMs > EPS && guard < 16) {
      guard++;
      if (this.state === "idle") {
        if (this.hasAnyStops()) {
          this.decideNextAction(currentTimeMs, callbacks);
          if (this.state === "idle")
            break;
          continue;
        }
        break;
      }
      if (this.state === "doors") {
        const consumed = this.stepDoors(remainingMs);
        remainingMs -= consumed;
        currentTimeMs += consumed;
        if (this.doorState === "closed") {
          this.decideNextAction(currentTimeMs, callbacks);
        }
        continue;
      }
      if (this.state === "moving") {
        if (this.direction === "idle") {
          this.decideNextAction(currentTimeMs, callbacks);
          continue;
        }
        const target = this.getNextTargetInDirection(this.direction);
        if (target === null) {
          this.decideNextAction(currentTimeMs, callbacks);
          continue;
        }
        const distance = Math.abs(target - this.position);
        const speedFloorsPerMs = 1 / this.config.floorTravelTimeMs;
        const maxTravel = remainingMs * speedFloorsPerMs;
        if (maxTravel >= distance - EPS) {
          const usedMs = distance / speedFloorsPerMs;
          this.position = target;
          this.currentFloor = target;
          remainingMs = Math.max(0, remainingMs - usedMs);
          currentTimeMs += usedMs;
          callbacks.onArriveAtFloor(this, target, currentTimeMs);
        } else {
          const delta = (this.direction === "up" ? 1 : -1) * maxTravel;
          this.position = Math.max(0, Math.min(this.config.numFloors - 1, this.position + delta));
          this.currentFloor = Math.round(this.position);
          currentTimeMs += remainingMs;
          remainingMs = 0;
        }
      }
    }
  }
  stepDoors(dtMs) {
    let remaining = dtMs;
    let consumed = 0;
    while (remaining > EPS && this.state === "doors") {
      if (this.doorState === "opening") {
        const openDuration = this.config.doorOpenTimeMs;
        const needed = Math.max(0, (1 - this.doorProgress) * openDuration);
        if (remaining >= needed - EPS) {
          this.doorProgress = 1;
          this.doorState = "open";
          this.doorDwellElapsedMs = 0;
          remaining = Math.max(0, remaining - needed);
          consumed += needed;
        } else {
          this.doorProgress = Math.min(1, this.doorProgress + remaining / openDuration);
          consumed += remaining;
          remaining = 0;
        }
      } else if (this.doorState === "open") {
        const dwellDuration = this.config.doorDwellTimeMs;
        const needed = Math.max(0, dwellDuration - this.doorDwellElapsedMs);
        if (remaining >= needed - EPS) {
          this.doorDwellElapsedMs = dwellDuration;
          this.doorState = "closing";
          remaining = Math.max(0, remaining - needed);
          consumed += needed;
        } else {
          this.doorDwellElapsedMs += remaining;
          consumed += remaining;
          remaining = 0;
        }
      } else if (this.doorState === "closing") {
        const closeDuration = this.config.doorCloseTimeMs;
        const needed = Math.max(0, this.doorProgress * closeDuration);
        if (remaining >= needed - EPS) {
          this.doorProgress = 0;
          this.doorState = "closed";
          remaining = Math.max(0, remaining - needed);
          consumed += needed;
          break;
        } else {
          this.doorProgress = Math.max(0, this.doorProgress - remaining / closeDuration);
          consumed += remaining;
          remaining = 0;
        }
      } else {
        break;
      }
    }
    return consumed;
  }
  getSnapshot() {
    return {
      id: this.id,
      state: this.state,
      direction: this.direction,
      doorState: this.doorState,
      doorProgress: this.doorProgress,
      position: this.position,
      currentFloor: this.currentFloor,
      cabinDestinations: Array.from(this.cabinStops.keys()).sort((a, b) => a - b),
      pendingStops: this.getOrderedPendingStops()
    };
  }
}

// Floor.ts
class Floor {
  floorNumber;
  hasUpButton;
  hasDownButton;
  upPressed = false;
  downPressed = false;
  constructor(floorNumber, numFloors) {
    this.floorNumber = floorNumber;
    this.hasUpButton = floorNumber < numFloors - 1;
    this.hasDownButton = floorNumber > 0;
  }
  canCall(direction) {
    return direction === "up" ? this.hasUpButton : this.hasDownButton;
  }
  isActive(direction) {
    return direction === "up" ? this.upPressed : this.downPressed;
  }
  press(direction) {
    if (!this.canCall(direction)) {
      return false;
    }
    if (this.isActive(direction)) {
      return false;
    }
    if (direction === "up") {
      this.upPressed = true;
    } else {
      this.downPressed = true;
    }
    return true;
  }
  clear(direction) {
    if (direction === "up") {
      this.upPressed = false;
    } else {
      this.downPressed = false;
    }
  }
  reset() {
    this.upPressed = false;
    this.downPressed = false;
  }
  getSnapshot() {
    return {
      floor: this.floorNumber,
      hasUpButton: this.hasUpButton,
      hasDownButton: this.hasDownButton,
      upActive: this.upPressed,
      downActive: this.downPressed
    };
  }
}

// Scheduler.ts
var EPS2 = 0.000001;

class Scheduler {
  activeCalls = new Map;
  deferredQueue = [];
  reset() {
    this.activeCalls.clear();
    this.deferredQueue.length = 0;
  }
  hasActiveCall(floor, direction) {
    return this.activeCalls.has(hallCallKey(floor, direction));
  }
  getCall(floor, direction) {
    return this.activeCalls.get(hallCallKey(floor, direction));
  }
  getActiveCallCount() {
    return this.activeCalls.size;
  }
  getDeferredCalls() {
    const result = [];
    for (const key of this.deferredQueue) {
      const call = this.activeCalls.get(key);
      if (call && call.assignedElevatorId === null) {
        result.push(call);
      }
    }
    return result;
  }
  enqueueHallCall(floor, direction, simTimeMs, elevators) {
    const key = hallCallKey(floor, direction);
    if (this.activeCalls.has(key)) {
      return null;
    }
    const call = {
      floor,
      direction,
      requestedAtMs: simTimeMs,
      assignedElevatorId: null
    };
    this.activeCalls.set(key, call);
    const chosen = this.findBestElevator(call, elevators);
    if (chosen) {
      chosen.assignHallCall(call);
      return { call, assignedElevator: chosen };
    }
    this.deferredQueue.push(key);
    return { call, assignedElevator: null };
  }
  dispatchPendingCalls(elevators) {
    const assigned = [];
    const remaining = [];
    for (const key of this.deferredQueue) {
      const call = this.activeCalls.get(key);
      if (!call)
        continue;
      if (call.assignedElevatorId !== null)
        continue;
      const chosen = this.findBestElevator(call, elevators);
      if (chosen) {
        chosen.assignHallCall(call);
        assigned.push({ call, elevator: chosen });
        if (chosen.state === "idle" && chosen.direction === "idle") {
          if (call.floor > chosen.position + EPS2) {
            chosen.direction = "up";
            chosen.state = "moving";
          } else if (call.floor < chosen.position - EPS2) {
            chosen.direction = "down";
            chosen.state = "moving";
          } else {
            chosen.direction = call.direction;
          }
        }
      } else {
        remaining.push(key);
      }
    }
    this.deferredQueue.length = 0;
    this.deferredQueue.push(...remaining);
    return assigned;
  }
  resolveHallCall(floor, direction, elevators) {
    const key = hallCallKey(floor, direction);
    const call = this.activeCalls.get(key);
    if (!call) {
      return;
    }
    this.activeCalls.delete(key);
    const idx = this.deferredQueue.indexOf(key);
    if (idx !== -1) {
      this.deferredQueue.splice(idx, 1);
    }
    for (const elevator of elevators) {
      elevator.removeAssignedHallCall(floor, direction);
    }
    return call;
  }
  findBestElevator(call, elevators) {
    let bestMoving = null;
    let bestMovingDist = Infinity;
    for (const elevator of elevators) {
      if (!this.isQualifyingActiveElevator(elevator, call.floor, call.direction)) {
        continue;
      }
      const dist = Math.abs(elevator.position - call.floor);
      if (dist < bestMovingDist - EPS2 || Math.abs(dist - bestMovingDist) <= EPS2 && bestMoving && elevator.id < bestMoving.id) {
        bestMoving = elevator;
        bestMovingDist = dist;
      }
    }
    if (bestMoving) {
      return bestMoving;
    }
    let bestIdle = null;
    let bestIdleDist = Infinity;
    for (const elevator of elevators) {
      if (elevator.state !== "idle" || elevator.hasAnyStops()) {
        continue;
      }
      const dist = Math.abs(elevator.position - call.floor);
      if (dist < bestIdleDist - EPS2 || Math.abs(dist - bestIdleDist) <= EPS2 && bestIdle && elevator.id < bestIdle.id) {
        bestIdle = elevator;
        bestIdleDist = dist;
      }
    }
    return bestIdle;
  }
  isQualifyingActiveElevator(elevator, targetFloor, callDirection) {
    if (elevator.state === "idle") {
      return false;
    }
    if (elevator.direction !== callDirection) {
      return false;
    }
    if (elevator.getServiceDirection() !== callDirection) {
      return false;
    }
    if (elevator.state === "moving") {
      if (callDirection === "up") {
        return elevator.position < targetFloor - EPS2;
      }
      return elevator.position > targetFloor + EPS2;
    }
    if (callDirection === "up") {
      return elevator.currentFloor < targetFloor;
    }
    return elevator.currentFloor > targetFloor;
  }
}

// Building.ts
class Building {
  config;
  floors;
  elevators;
  scheduler;
  paused = false;
  speed = DEFAULT_SPEED;
  simTimeMs = 0;
  completedTrips = 0;
  totalWaitTimeMs = 0;
  stepCallbacks;
  onRequestServiced;
  constructor(overrides) {
    this.config = {
      numFloors: overrides?.numFloors ?? NUM_FLOORS,
      numElevators: overrides?.numElevators ?? NUM_ELEVATORS,
      floorTravelTimeMs: overrides?.floorTravelTimeMs ?? FLOOR_TRAVEL_TIME_MS,
      doorOpenTimeMs: overrides?.doorOpenTimeMs ?? DOOR_OPEN_TIME_MS,
      doorDwellTimeMs: overrides?.doorDwellTimeMs ?? DOOR_DWELL_TIME_MS,
      doorCloseTimeMs: overrides?.doorCloseTimeMs ?? DOOR_CLOSE_TIME_MS
    };
    this.floors = Array.from({ length: this.config.numFloors }, (_, floorNum) => new Floor(floorNum, this.config.numFloors));
    this.elevators = Array.from({ length: this.config.numElevators }, (_, id) => new Elevator(id, this.config));
    this.scheduler = new Scheduler;
    this.stepCallbacks = {
      onArriveAtFloor: (elevator, floor, arrivalTimeMs) => {
        this.handleElevatorArrival(elevator, floor, arrivalTimeMs);
      },
      onDispatchReady: (_elevator, timeMs) => {
        this.dispatchDeferredCalls(timeMs);
      }
    };
  }
  isPaused() {
    return this.paused;
  }
  getSpeed() {
    return this.speed;
  }
  getSimTimeMs() {
    return this.simTimeMs;
  }
  setPaused(paused) {
    this.paused = paused;
  }
  togglePause() {
    this.paused = !this.paused;
    return this.paused;
  }
  setSpeed(speed) {
    if (SPEED_OPTIONS.includes(speed)) {
      this.speed = speed;
    }
  }
  reset() {
    this.paused = false;
    this.simTimeMs = 0;
    this.completedTrips = 0;
    this.totalWaitTimeMs = 0;
    for (const floor of this.floors) {
      floor.reset();
    }
    for (const elevator of this.elevators) {
      elevator.reset();
    }
    this.scheduler.reset();
  }
  requestHallCall(floorNumber, direction) {
    const floor = this.floors[floorNumber];
    if (!floor || !floor.canCall(direction)) {
      return false;
    }
    if (floor.isActive(direction) || this.scheduler.hasActiveCall(floorNumber, direction)) {
      return false;
    }
    if (!this.paused) {
      const doorsElevatorHere = this.findDoorsElevatorAtFloorForDirection(floorNumber, direction);
      if (doorsElevatorHere) {
        if (doorsElevatorHere.direction === "idle" || !doorsElevatorHere.hasStopsAheadInDirection(doorsElevatorHere.direction, floorNumber)) {
          doorsElevatorHere.direction = direction;
        }
        doorsElevatorHere.keepOrReopenDoors();
        this.recordServicedRequest({
          elevatorId: doorsElevatorHere.id,
          floor: floorNumber,
          requestedAtMs: this.simTimeMs,
          arrivedAtMs: this.simTimeMs,
          kind: "hall",
          hallDirection: direction
        });
        return true;
      }
    }
    floor.press(direction);
    const result = this.scheduler.enqueueHallCall(floorNumber, direction, this.simTimeMs, this.elevators);
    if (result && result.assignedElevator) {
      const elevator = result.assignedElevator;
      if (!this.paused && elevator.state === "idle") {
        elevator.decideNextAction(this.simTimeMs, this.stepCallbacks);
      }
    }
    return true;
  }
  pressCabinButton(elevatorId, targetFloor) {
    const elevator = this.elevators[elevatorId];
    if (!elevator || targetFloor < 0 || targetFloor >= this.config.numFloors) {
      return false;
    }
    if (this.paused && elevator.state === "doors" && elevator.isStoppedAtFloor(targetFloor) && (elevator.doorState === "opening" || elevator.doorState === "open" || elevator.doorState === "closing")) {
      elevator.keepOrReopenDoors();
      return true;
    }
    const outcome = elevator.addCabinDestination(targetFloor, this.simTimeMs);
    if (outcome === "duplicate" || outcome === "invalid") {
      return false;
    }
    if (outcome === "reopened") {
      return true;
    }
    if (!this.paused && elevator.state === "idle") {
      elevator.decideNextAction(this.simTimeMs, this.stepCallbacks);
    }
    return true;
  }
  tick(deltaRealMs) {
    if (this.paused || deltaRealMs <= 0) {
      return;
    }
    const simDtMs = deltaRealMs * this.speed;
    const startSimTime = this.simTimeMs;
    this.simTimeMs += simDtMs;
    this.dispatchDeferredCalls(startSimTime);
    for (const elevator of this.elevators) {
      elevator.step(simDtMs, startSimTime, this.stepCallbacks);
    }
    this.dispatchDeferredCalls(this.simTimeMs);
  }
  stepSimulationMs(simDtMs) {
    if (this.paused || simDtMs <= 0) {
      return;
    }
    const startSimTime = this.simTimeMs;
    this.simTimeMs += simDtMs;
    this.dispatchDeferredCalls(startSimTime);
    for (const elevator of this.elevators) {
      elevator.step(simDtMs, startSimTime, this.stepCallbacks);
    }
    this.dispatchDeferredCalls(this.simTimeMs);
  }
  dispatchDeferredCalls(timeMs) {
    const assignments = this.scheduler.dispatchPendingCalls(this.elevators);
    for (const { elevator } of assignments) {
      if (elevator.state === "idle" || elevator.state === "moving" && elevator.isStoppedAtFloor(elevator.currentFloor)) {
        elevator.decideNextAction(timeMs, this.stepCallbacks);
      }
    }
  }
  findDoorsElevatorAtFloorForDirection(floorNumber, direction) {
    for (const elevator of this.elevators) {
      if (elevator.state !== "doors")
        continue;
      if (!elevator.isStoppedAtFloor(floorNumber))
        continue;
      if (elevator.doorState !== "opening" && elevator.doorState !== "open" && elevator.doorState !== "closing") {
        continue;
      }
      if (elevator.direction === direction || elevator.direction === "idle") {
        return elevator;
      }
      if (!elevator.hasStopsAheadInDirection(elevator.direction, floorNumber)) {
        return elevator;
      }
    }
    return null;
  }
  handleElevatorArrival(elevator, floorNumber, arrivalTimeMs) {
    elevator.position = floorNumber;
    elevator.currentFloor = floorNumber;
    const cabinReq = elevator.cabinStops.get(floorNumber);
    if (cabinReq) {
      elevator.cabinStops.delete(floorNumber);
      this.recordServicedRequest({
        elevatorId: elevator.id,
        floor: floorNumber,
        requestedAtMs: cabinReq.requestedAtMs,
        arrivedAtMs: arrivalTimeMs,
        kind: "cabin"
      });
    }
    const prevDirection = elevator.direction;
    const hasStopsAhead = prevDirection !== "idle" && elevator.hasStopsAheadInDirection(prevDirection, floorNumber);
    let servicedHallDir = null;
    if (prevDirection !== "idle" && hasStopsAhead) {
      const matchingCall = this.scheduler.getCall(floorNumber, prevDirection);
      if (matchingCall && (matchingCall.assignedElevatorId === elevator.id || matchingCall.assignedElevatorId === null)) {
        servicedHallDir = prevDirection;
      }
    } else if (prevDirection !== "idle") {
      const sameDirCall = this.scheduler.getCall(floorNumber, prevDirection);
      const oppDir = oppositeDirection(prevDirection);
      const oppDirCall = this.scheduler.getCall(floorNumber, oppDir);
      if (sameDirCall && sameDirCall.assignedElevatorId === elevator.id) {
        servicedHallDir = prevDirection;
      } else if (oppDirCall && oppDirCall.assignedElevatorId === elevator.id) {
        servicedHallDir = oppDir;
      } else if (sameDirCall && sameDirCall.assignedElevatorId === null) {
        servicedHallDir = prevDirection;
      } else if (oppDirCall && oppDirCall.assignedElevatorId === null) {
        servicedHallDir = oppDir;
      }
    } else {
      const upCall = this.scheduler.getCall(floorNumber, "up");
      const downCall = this.scheduler.getCall(floorNumber, "down");
      if (upCall && upCall.assignedElevatorId === elevator.id) {
        servicedHallDir = "up";
      } else if (downCall && downCall.assignedElevatorId === elevator.id) {
        servicedHallDir = "down";
      } else if (upCall && upCall.assignedElevatorId === null) {
        servicedHallDir = "up";
      } else if (downCall && downCall.assignedElevatorId === null) {
        servicedHallDir = "down";
      }
    }
    if (servicedHallDir !== null) {
      const resolved = this.scheduler.resolveHallCall(floorNumber, servicedHallDir, this.elevators);
      this.floors[floorNumber].clear(servicedHallDir);
      if (resolved) {
        this.recordServicedRequest({
          elevatorId: elevator.id,
          floor: floorNumber,
          requestedAtMs: resolved.requestedAtMs,
          arrivedAtMs: arrivalTimeMs,
          kind: "hall",
          hallDirection: servicedHallDir
        });
      }
      elevator.direction = servicedHallDir;
    } else if (!hasStopsAhead) {
      if (prevDirection !== "idle") {
        const oppDir = oppositeDirection(prevDirection);
        if (elevator.hasStopsAheadInDirection(oppDir, floorNumber)) {
          elevator.direction = oppDir;
        } else {
          elevator.direction = "idle";
        }
      }
    }
    if (floorNumber === 0 && elevator.direction === "down") {
      elevator.direction = elevator.hasStopsAheadInDirection("up", 0) ? "up" : "idle";
    } else if (floorNumber === this.config.numFloors - 1 && elevator.direction === "up") {
      elevator.direction = elevator.hasStopsAheadInDirection("down", floorNumber) ? "down" : "idle";
    }
    elevator.startDoorCycle();
    if (elevator.direction !== prevDirection && elevator.direction !== "idle") {
      this.dispatchDeferredCalls(arrivalTimeMs);
    }
  }
  recordServicedRequest(event) {
    const waitMs = Math.max(0, event.arrivedAtMs - event.requestedAtMs);
    this.completedTrips += 1;
    this.totalWaitTimeMs += waitMs;
    this.onRequestServiced?.(event);
  }
  getSnapshot() {
    const averageWaitTimeSec = this.completedTrips > 0 ? this.totalWaitTimeMs / this.completedTrips / 1000 : 0;
    return {
      config: { ...this.config },
      paused: this.paused,
      speed: this.speed,
      floors: this.floors.map((f) => f.getSnapshot()),
      elevators: this.elevators.map((e) => e.getSnapshot()),
      metrics: {
        completedTrips: this.completedTrips,
        totalWaitTimeMs: this.totalWaitTimeMs,
        averageWaitTimeSec,
        simTimeMs: this.simTimeMs,
        pendingHallCallCount: this.scheduler.getActiveCallCount()
      }
    };
  }
}

// UIController.ts
function formatDirection(dir) {
  if (dir === "up")
    return "▲";
  if (dir === "down")
    return "▼";
  return "—";
}

class UIController {
  building;
  pauseBtn;
  resetBtn;
  statusPillEl;
  speedButtons = new Map;
  metricTripsEl;
  metricAvgWaitEl;
  metricSimTimeEl;
  metricPendingEl;
  buildingGridEl;
  elevatorCardsEl;
  subtitleEl;
  floorRows = new Map;
  elevatorCars = new Map;
  elevatorCards = new Map;
  constructor(building) {
    this.building = building;
    this.pauseBtn = this.requireElement("#btn-pause");
    this.resetBtn = this.requireElement("#btn-reset");
    this.statusPillEl = this.requireElement("#sim-status-pill");
    this.metricTripsEl = this.requireElement("#metric-trips");
    this.metricAvgWaitEl = this.requireElement("#metric-avg-wait");
    this.metricSimTimeEl = this.requireElement("#metric-sim-time");
    this.metricPendingEl = this.requireElement("#metric-pending-calls");
    this.buildingGridEl = this.requireElement("#building-grid");
    this.elevatorCardsEl = this.requireElement("#elevator-cards");
    this.subtitleEl = document.querySelector("#app-subtitle");
    this.buildSpeedControls();
    this.buildBuildingDOM();
    this.buildElevatorCardsDOM();
    this.bindGlobalControls();
    this.render(this.building.getSnapshot());
  }
  requireElement(selector) {
    const el = document.querySelector(selector);
    if (!el) {
      throw new Error(`Required DOM element not found: ${selector}`);
    }
    return el;
  }
  buildSpeedControls() {
    const container = this.requireElement("#speed-controls");
    container.innerHTML = "";
    for (const speed of SPEED_OPTIONS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "speed-btn";
      btn.dataset.speed = String(speed);
      btn.textContent = `${speed}x`;
      btn.setAttribute("aria-label", `Simulation speed ${speed}x`);
      btn.addEventListener("click", () => {
        this.building.setSpeed(speed);
        this.render(this.building.getSnapshot());
      });
      container.appendChild(btn);
      this.speedButtons.set(speed, btn);
    }
  }
  bindGlobalControls() {
    this.pauseBtn.addEventListener("click", () => {
      this.building.togglePause();
      this.render(this.building.getSnapshot());
    });
    this.resetBtn.addEventListener("click", () => {
      this.building.reset();
      this.render(this.building.getSnapshot());
    });
  }
  buildBuildingDOM() {
    const { numFloors, numElevators } = this.building.config;
    if (this.subtitleEl) {
      this.subtitleEl.textContent = `SCAN / LOOK Scheduler · ${numFloors} Floors · ${numElevators} Elevators`;
    }
    this.buildingGridEl.innerHTML = "";
    this.buildingGridEl.style.setProperty("--num-floors", String(numFloors));
    this.buildingGridEl.style.setProperty("--num-elevators", String(numElevators));
    const hallCol = document.createElement("div");
    hallCol.className = "hall-column";
    const hallHeader = document.createElement("div");
    hallHeader.className = "shaft-header hall-header";
    hallHeader.textContent = "Floors & Hall Calls";
    hallCol.appendChild(hallHeader);
    const floorList = document.createElement("div");
    floorList.className = "hall-rows";
    for (let floorNum = numFloors - 1;floorNum >= 0; floorNum--) {
      const floorModel = this.building.floors[floorNum];
      const row = document.createElement("div");
      row.className = "hall-row";
      row.dataset.floor = String(floorNum);
      const labelWrap = document.createElement("div");
      labelWrap.className = "floor-label-wrap";
      const floorNumEl = document.createElement("span");
      floorNumEl.className = "floor-number";
      floorNumEl.textContent = `F${floorNum}`;
      labelWrap.appendChild(floorNumEl);
      if (floorNum === 0) {
        const tag = document.createElement("span");
        tag.className = "floor-tag";
        tag.textContent = "GND";
        labelWrap.appendChild(tag);
      } else if (floorNum === numFloors - 1) {
        const tag = document.createElement("span");
        tag.className = "floor-tag";
        tag.textContent = "TOP";
        labelWrap.appendChild(tag);
      }
      row.appendChild(labelWrap);
      const btnGroup = document.createElement("div");
      btnGroup.className = "hall-btn-group";
      let upBtn = null;
      let downBtn = null;
      if (floorModel.hasUpButton) {
        upBtn = this.createHallButton(floorNum, "up");
        btnGroup.appendChild(upBtn);
      } else {
        const spacer = document.createElement("span");
        spacer.className = "hall-btn-spacer";
        spacer.setAttribute("aria-hidden", "true");
        btnGroup.appendChild(spacer);
      }
      if (floorModel.hasDownButton) {
        downBtn = this.createHallButton(floorNum, "down");
        btnGroup.appendChild(downBtn);
      } else {
        const spacer = document.createElement("span");
        spacer.className = "hall-btn-spacer";
        spacer.setAttribute("aria-hidden", "true");
        btnGroup.appendChild(spacer);
      }
      row.appendChild(btnGroup);
      floorList.appendChild(row);
      this.floorRows.set(floorNum, { upBtn, downBtn });
    }
    hallCol.appendChild(floorList);
    this.buildingGridEl.appendChild(hallCol);
    const shaftsWrap = document.createElement("div");
    shaftsWrap.className = "shafts-container";
    for (let id = 0;id < numElevators; id++) {
      const shaftCol = document.createElement("div");
      shaftCol.className = "shaft-column";
      shaftCol.dataset.elevatorId = String(id);
      const header = document.createElement("div");
      header.className = "shaft-header";
      const titleEl = document.createElement("span");
      titleEl.className = "shaft-title";
      titleEl.textContent = `E${id}`;
      const readout = document.createElement("span");
      readout.className = "shaft-led";
      const headerFloorEl = document.createElement("span");
      headerFloorEl.className = "shaft-led-floor";
      headerFloorEl.textContent = "0";
      const headerDirEl = document.createElement("span");
      headerDirEl.className = "shaft-led-dir";
      headerDirEl.textContent = "—";
      readout.append(headerFloorEl, headerDirEl);
      header.append(titleEl, readout);
      shaftCol.appendChild(header);
      const track = document.createElement("div");
      track.className = "shaft-track";
      const bgLines = document.createElement("div");
      bgLines.className = "shaft-levels";
      for (let floorNum = numFloors - 1;floorNum >= 0; floorNum--) {
        const level = document.createElement("div");
        level.className = "shaft-level";
        level.dataset.floor = String(floorNum);
        const watermark = document.createElement("span");
        watermark.className = "shaft-level-mark";
        watermark.textContent = String(floorNum);
        level.appendChild(watermark);
        bgLines.appendChild(level);
      }
      track.appendChild(bgLines);
      const carEl = document.createElement("div");
      carEl.className = "elevator-car state-idle";
      carEl.dataset.elevatorId = String(id);
      const carBody = document.createElement("div");
      carBody.className = "car-body";
      const interior = document.createElement("div");
      interior.className = "car-interior";
      const doorFrame = document.createElement("div");
      doorFrame.className = "car-doors";
      const doorLeftEl = document.createElement("div");
      doorLeftEl.className = "car-door car-door-left";
      const doorRightEl = document.createElement("div");
      doorRightEl.className = "car-door car-door-right";
      doorFrame.append(doorLeftEl, doorRightEl);
      const hud = document.createElement("div");
      hud.className = "car-hud";
      const hudTop = document.createElement("div");
      hudTop.className = "car-hud-top";
      const floorEl = document.createElement("span");
      floorEl.className = "car-floor";
      floorEl.textContent = "0";
      const dirEl = document.createElement("span");
      dirEl.className = "car-dir";
      dirEl.textContent = "—";
      hudTop.append(floorEl, dirEl);
      const doorStateEl = document.createElement("span");
      doorStateEl.className = "car-door-state";
      doorStateEl.textContent = "closed";
      hud.append(hudTop, doorStateEl);
      carBody.append(interior, doorFrame, hud);
      carEl.appendChild(carBody);
      track.appendChild(carEl);
      shaftCol.appendChild(track);
      shaftsWrap.appendChild(shaftCol);
      this.elevatorCars.set(id, {
        carEl,
        doorLeftEl,
        doorRightEl,
        floorEl,
        dirEl,
        doorStateEl,
        shaftHeaderFloorEl: headerFloorEl,
        shaftHeaderDirEl: headerDirEl
      });
    }
    this.buildingGridEl.appendChild(shaftsWrap);
  }
  createHallButton(floorNumber, direction) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `hall-btn hall-btn-${direction}`;
    btn.dataset.floor = String(floorNumber);
    btn.dataset.direction = direction;
    btn.textContent = direction === "up" ? "▲" : "▼";
    btn.title = `Floor ${floorNumber} — Call ${direction === "up" ? "Up" : "Down"}`;
    btn.setAttribute("aria-label", `Floor ${floorNumber} call ${direction}`);
    btn.setAttribute("aria-pressed", "false");
    btn.addEventListener("click", () => {
      this.building.requestHallCall(floorNumber, direction);
      this.render(this.building.getSnapshot());
    });
    return btn;
  }
  buildElevatorCardsDOM() {
    const { numFloors, numElevators } = this.building.config;
    this.elevatorCardsEl.innerHTML = "";
    for (let id = 0;id < numElevators; id++) {
      const card = document.createElement("section");
      card.className = "elevator-card state-idle";
      card.dataset.elevatorId = String(id);
      card.setAttribute("aria-label", `Elevator ${id} controls and status`);
      const header = document.createElement("div");
      header.className = "card-header";
      const title = document.createElement("h3");
      title.className = "card-title";
      title.textContent = `Elevator ${id}`;
      const stateBadgeEl = document.createElement("span");
      stateBadgeEl.className = "state-badge state-idle";
      stateBadgeEl.textContent = "idle";
      header.append(title, stateBadgeEl);
      card.appendChild(header);
      const telemetry = document.createElement("div");
      telemetry.className = "card-telemetry";
      const floorMetric = this.createTelemetryCell("Floor", "0", "telemetry-floor");
      const dirMetric = this.createTelemetryCell("Direction", "—", "telemetry-dir");
      const doorMetric = this.createTelemetryCell("Doors", "closed", "telemetry-door");
      telemetry.append(floorMetric.cell, dirMetric.cell, doorMetric.cell);
      card.appendChild(telemetry);
      const queueRow = document.createElement("div");
      queueRow.className = "card-queue-row";
      const queueLabel = document.createElement("span");
      queueLabel.className = "queue-label";
      queueLabel.textContent = "Pending Queue";
      const queueEl = document.createElement("div");
      queueEl.className = "queue-pills";
      queueEl.innerHTML = '<span class="queue-empty">None</span>';
      queueRow.append(queueLabel, queueEl);
      card.appendChild(queueRow);
      const cabinSection = document.createElement("div");
      cabinSection.className = "cabin-panel";
      const cabinLabel = document.createElement("div");
      cabinLabel.className = "cabin-panel-label";
      cabinLabel.textContent = "Cabin Destinations";
      cabinSection.appendChild(cabinLabel);
      const btnGrid = document.createElement("div");
      btnGrid.className = "cabin-btn-grid";
      const cabinButtons = new Map;
      for (let floorNum = 0;floorNum < numFloors; floorNum++) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "cabin-btn";
        btn.dataset.elevatorId = String(id);
        btn.dataset.floor = String(floorNum);
        btn.textContent = String(floorNum);
        btn.title = `Elevator ${id} — Go to Floor ${floorNum}`;
        btn.setAttribute("aria-label", `Elevator ${id} floor ${floorNum}`);
        btn.setAttribute("aria-pressed", "false");
        btn.addEventListener("click", () => {
          this.building.pressCabinButton(id, floorNum);
          this.render(this.building.getSnapshot());
        });
        btnGrid.appendChild(btn);
        cabinButtons.set(floorNum, btn);
      }
      cabinSection.appendChild(btnGrid);
      card.appendChild(cabinSection);
      this.elevatorCardsEl.appendChild(card);
      this.elevatorCards.set(id, {
        cardEl: card,
        stateBadgeEl,
        floorEl: floorMetric.valueEl,
        dirEl: dirMetric.valueEl,
        doorStateEl: doorMetric.valueEl,
        queueEl,
        cabinButtons,
        lastQueueKey: ""
      });
    }
  }
  createTelemetryCell(label, initialValue, valueClass) {
    const cell = document.createElement("div");
    cell.className = "telemetry-cell";
    const labelEl = document.createElement("span");
    labelEl.className = "telemetry-label";
    labelEl.textContent = label;
    const valueEl = document.createElement("span");
    valueEl.className = `telemetry-value ${valueClass}`;
    valueEl.textContent = initialValue;
    cell.append(labelEl, valueEl);
    return { cell, valueEl };
  }
  render(snapshot) {
    this.pauseBtn.textContent = snapshot.paused ? "Resume" : "Pause";
    this.pauseBtn.classList.toggle("is-paused", snapshot.paused);
    this.pauseBtn.setAttribute("aria-pressed", String(snapshot.paused));
    this.statusPillEl.textContent = snapshot.paused ? "PAUSED" : "RUNNING";
    this.statusPillEl.classList.toggle("paused", snapshot.paused);
    for (const [speed, btn] of this.speedButtons.entries()) {
      const active = snapshot.speed === speed;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", String(active));
    }
    this.metricTripsEl.textContent = String(snapshot.metrics.completedTrips);
    this.metricAvgWaitEl.textContent = `${snapshot.metrics.averageWaitTimeSec.toFixed(2)}s`;
    this.metricSimTimeEl.textContent = `${(snapshot.metrics.simTimeMs / 1000).toFixed(1)}s`;
    this.metricPendingEl.textContent = String(snapshot.metrics.pendingHallCallCount);
    for (const floorSnap of snapshot.floors) {
      const refs = this.floorRows.get(floorSnap.floor);
      if (!refs)
        continue;
      if (refs.upBtn) {
        refs.upBtn.classList.toggle("lit", floorSnap.upActive);
        refs.upBtn.setAttribute("aria-pressed", String(floorSnap.upActive));
      }
      if (refs.downBtn) {
        refs.downBtn.classList.toggle("lit", floorSnap.downActive);
        refs.downBtn.setAttribute("aria-pressed", String(floorSnap.downActive));
      }
    }
    for (const elev of snapshot.elevators) {
      this.renderElevatorCar(elev, snapshot.config.numFloors);
      this.renderElevatorCard(elev);
    }
  }
  renderElevatorCar(elev, numFloors) {
    const refs = this.elevatorCars.get(elev.id);
    if (!refs)
      return;
    const dirSymbol = formatDirection(elev.direction);
    const floorsFromTop = numFloors - 1 - elev.position;
    refs.carEl.style.setProperty("--floors-from-top", floorsFromTop.toFixed(5));
    refs.carEl.className = `elevator-car state-${elev.state} door-${elev.doorState}`;
    const openPct = (elev.doorProgress * 100).toFixed(2);
    refs.doorLeftEl.style.transform = `translateX(-${openPct}%)`;
    refs.doorRightEl.style.transform = `translateX(${openPct}%)`;
    refs.floorEl.textContent = String(elev.currentFloor);
    refs.dirEl.textContent = dirSymbol;
    refs.doorStateEl.textContent = elev.doorState;
    refs.shaftHeaderFloorEl.textContent = String(elev.currentFloor);
    refs.shaftHeaderDirEl.textContent = dirSymbol;
  }
  renderElevatorCard(elev) {
    const refs = this.elevatorCards.get(elev.id);
    if (!refs)
      return;
    const dirSymbol = formatDirection(elev.direction);
    refs.cardEl.className = `elevator-card state-${elev.state}`;
    refs.stateBadgeEl.className = `state-badge state-${elev.state}`;
    refs.stateBadgeEl.textContent = elev.state;
    refs.floorEl.textContent = String(elev.currentFloor);
    refs.dirEl.textContent = dirSymbol;
    refs.dirEl.dataset.dir = elev.direction;
    refs.doorStateEl.textContent = elev.doorState;
    refs.doorStateEl.dataset.doorState = elev.doorState;
    const queueKey = elev.pendingStops.join(",");
    if (queueKey !== refs.lastQueueKey) {
      refs.lastQueueKey = queueKey;
      refs.queueEl.innerHTML = "";
      if (elev.pendingStops.length === 0) {
        const empty = document.createElement("span");
        empty.className = "queue-empty";
        empty.textContent = "None";
        refs.queueEl.appendChild(empty);
      } else {
        elev.pendingStops.forEach((floorNum, idx) => {
          if (idx > 0) {
            const sep = document.createElement("span");
            sep.className = "queue-arrow";
            sep.textContent = "→";
            refs.queueEl.appendChild(sep);
          }
          const pill = document.createElement("span");
          pill.className = "queue-pill";
          pill.textContent = String(floorNum);
          refs.queueEl.appendChild(pill);
        });
      }
    }
    const activeCabinSet = new Set(elev.cabinDestinations);
    for (const [floorNum, btn] of refs.cabinButtons.entries()) {
      const isLit = activeCabinSet.has(floorNum);
      const isCurrent = elev.currentFloor === floorNum && elev.state !== "moving";
      btn.classList.toggle("lit", isLit);
      btn.classList.toggle("is-current", isCurrent);
      btn.setAttribute("aria-pressed", String(isLit));
    }
  }
}

// script.ts
var MAX_FRAME_DT_MS = 100;
function bootstrap() {
  const building = new Building;
  const ui = new UIController(building);
  window.__elevatorSimulator = { building, ui };
  let lastTimestamp = null;
  function frame(timestamp) {
    if (lastTimestamp === null) {
      lastTimestamp = timestamp;
    }
    const rawDt = timestamp - lastTimestamp;
    lastTimestamp = timestamp;
    const dtMs = Math.min(Math.max(0, rawDt), MAX_FRAME_DT_MS);
    if (!building.isPaused()) {
      building.tick(dtMs);
    }
    ui.render(building.getSnapshot());
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", bootstrap, { once: true });
} else {
  bootstrap();
}
