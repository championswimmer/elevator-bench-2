// The building dimensions. Floors and cars are both numbered from zero.
export const FLOOR_COUNT = 10
export const CAR_COUNT = 4

export type Direction = -1 | 1
type Phase = 'idle' | 'moving' | 'opening' | 'open' | 'closing'
type Call = { floor: number, direction: Direction, started: number, destination?: number }

export interface Car {
  id: number
  position: number
  direction: Direction
  speed: number
  phase: Phase
  door: number
  dwell: number
  calls: Call[]
  destinations: Set<number>
}

const ACCELERATION = 4.4
const MAX_SPEED = 2.05
const DOOR_TIME = 0.58
const DWELL = 2.4
const sign = (n: number): Direction => n < 0 ? -1 : 1
const brakingDistance = (car: Car) => car.speed ** 2 / (2 * ACCELERATION)

function pending(car: Car) {
  return [...car.destinations, ...car.calls.map(call => call.floor)]
}

// Continue the sweep to the last request ahead. Serve opposite-direction
// hall calls on the return leg, unless this stop is the turnaround.
function nextStop(car: Car) {
  const ahead = (n: number) => (n - car.position) * car.direction
  const reachable = (n: number) => ahead(n) > 0 && ahead(n) >= brakingDistance(car) - 0.001
  const floors = pending(car).filter(reachable).sort((a,b) => (a-b) * car.direction)
  const matching = floors.find(n => car.destinations.has(n) ||
    car.calls.some(call => call.floor === n && call.direction === car.direction))
  return matching ?? floors.at(-1)
}

function cost(car: Car, floor: number, direction: Direction) {
  const delta = floor - car.position
  if (delta === 0 && car.phase !== 'moving') return -1
  const stops = pending(car)
  let distance = Math.abs(delta)
  if (car.phase === 'moving') {
    const turn = Math.max(...stops.map(n => (n - car.position) * car.direction))
    if (delta * car.direction < brakingDistance(car) || direction !== car.direction) {
      distance = turn + Math.abs(turn - delta * car.direction)
    } else {
      distance *= 0.8
    }
  }
  return distance + new Set(stops).size * 1.8 + (car.phase === 'idle' || car.phase === 'moving' ? 0 : 2)
}

export class Simulation {
  cars: Car[] = Array.from({length: CAR_COUNT}, (_, id) => ({
    id, position: Math.round(([0, 6, 3, 8][id] ?? 9 * id / CAR_COUNT) * (FLOOR_COUNT - 1) / 9),
    direction: 1, phase: 'idle', speed: 0, door: 0, dwell: 0, calls: [], destinations: new Set<number>()
  }))
  time = 0
  callCount = 0
  stops = 0
  pickups = 0
  waitTime = 0
  auto = false
  private nextTraffic = 0
  onArrival?: (car: Car) => void

  call(floor: number, direction: Direction, destination?: number) {
    const assigned = this.cars.find(c => c.calls.some(r => r.floor === floor && r.direction === direction))
    if (assigned) return assigned
    const car = this.cars.reduce((a,b) => cost(a,floor,direction) <= cost(b,floor,direction) ? a : b)
    this.callCount++
    car.calls.push({floor, direction, started: this.time, destination})
    if (floor === car.position && car.phase !== 'moving') this.open(car)
    return car
  }

  send(car: Car, floor: number) {
    if (car.position === floor && car.phase !== 'moving') this.open(car)
    else car.destinations.add(floor)
  }

  open(car: Car) {
    if (car.phase === 'moving') return
    if (car.phase === 'idle') {
      this.onArrival?.(car)
      this.stops++
    }
    car.destinations.delete(car.position)
    car.phase = car.door === 1 ? 'open' : 'opening'
    car.dwell = DWELL
    if (car.phase === 'open') this.pickup(car)
  }

  close(car: Car) {
    if (car.phase === 'open') car.phase = 'closing'
  }

  private pickup(car: Car) {
    car.calls = car.calls.filter(call => {
      if (car.position !== call.floor) return true
      this.waitTime += this.time - call.started
      this.pickups++
      if (call.destination != null) car.destinations.add(call.destination)
      return false
    })
  }

  toggleTraffic() {
    this.auto = !this.auto
    this.nextTraffic = this.time
  }

  advance(seconds: number) {
    // Small steps keep braking, arrivals and doors consistent at all playback rates.
    while (seconds > 0) {
      const dt = Math.min(seconds, 1/120)
      seconds -= dt
      this.time += dt
      if (this.auto && this.time >= this.nextTraffic && FLOOR_COUNT > 1) {
        const origin = Math.floor(Math.random() * FLOOR_COUNT)
        const destination = (origin + 1 + Math.floor(Math.random() * (FLOOR_COUNT - 1))) % FLOOR_COUNT
        this.call(origin, sign(destination-origin), destination)
        this.nextTraffic = this.time + 2 + Math.random() * 3
      }
      for (const car of this.cars) this.step(car, dt)
    }
  }

  private step(car: Car, dt: number) {
    switch (car.phase) {
      case 'idle': {
        const floors = pending(car)
        if (!floors.length) return
        if (floors.includes(car.position)) return this.open(car)
        if (nextStop(car) == null) car.direction = sign(floors[0] - car.position)
        car.phase = 'moving'
        break
      }
      case 'moving': {
        const target = nextStop(car)!
        const distance = Math.abs(target - car.position)
        const speed = Math.min(MAX_SPEED, car.speed + ACCELERATION * dt,
          Math.sqrt(2 * ACCELERATION * distance + (ACCELERATION * dt) ** 2) - ACCELERATION * dt)
        if (distance < 0.001 || speed * dt >= distance) {
          car.position = target
          car.speed = 0
          car.phase = 'idle'
          this.open(car)
        } else {
          car.position += car.direction * speed * dt
          car.speed = speed
        }
        break
      }
      case 'opening':
        car.door = Math.min(1, car.door + dt/DOOR_TIME)
        if (car.door === 1) {
          car.phase = 'open'
          this.pickup(car)
        }
        break
      case 'open':
        car.dwell -= dt
        if (car.dwell <= 0) this.close(car)
        break
      case 'closing':
        car.door = Math.max(0, car.door - dt/DOOR_TIME)
        if (car.door === 0) car.phase = 'idle'
    }
  }
}
