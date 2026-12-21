import { CAR_COUNT, FLOOR_COUNT, Simulation, type Car, type Direction } from './simulation'
import { drawCity } from './city'
import { palette, drawCar, landing, preview } from './art'
import { icon, type Icon } from './icons'

const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
const button = (id:string) => get<HTMLButtonElement>(id)
const floors = Array.from({length: FLOOR_COUNT}, (_,n) => n)
const root = document.documentElement.style
root.setProperty('--cars', String(CAR_COUNT))
root.setProperty('--floors', String(FLOOR_COUNT))
root.setProperty('--tabs', String(Math.min(CAR_COUNT, 5)))
document.body.classList.toggle('compact',CAR_COUNT > 4)
document.querySelectorAll<HTMLElement>('[data-icon]').forEach(el => {
  el.innerHTML = icon(el.dataset.icon as Icon)
})
const paintCity = () => drawCity(get<HTMLCanvasElement>('sky'))
paintCity()
document.fonts.ready.then(paintCity)
window.addEventListener('resize',paintCity)

let simulation = new Simulation()
let selected = 0
let paused = false
let rate = 1
let sound = false
let audio: AudioContext | undefined

function chime() {
  if (!sound || !audio) return
  const now = audio.currentTime
  for (const [pitch, start] of [[784,now],[659.25,now+.16]]) {
    const note = audio.createOscillator()
    const gain = audio.createGain()
    note.frequency.value = pitch
    gain.gain.setValueAtTime(0,start)
    gain.gain.linearRampToValueAtTime(.085,start+.01)
    gain.gain.exponentialRampToValueAtTime(.0001,start+.62)
    note.connect(gain).connect(audio.destination)
    note.start(start)
    note.stop(start+.64)
  }
}
simulation.onArrival = chime

function addButton(parent:HTMLElement, label:string, html:string, action:()=>void) {
  const el = document.createElement('button')
  el.title = label
  el.setAttribute('aria-label', label)
  el.innerHTML = html
  el.onclick = action
  parent.append(el)
  return el
}

function tint(el:HTMLElement, id:number) {
  el.style.setProperty('--accent',palette(id)[3])
}

function selectCar(id:number) {
  selected = id
  tint(document.querySelector('.controls')!,id)
  for (const [n,car] of views.entries()) {
    for (const el of [car.tab,car.heading,car.cab]) el.setAttribute('aria-pressed',String(n===id))
  }
  render()
}

const views = simulation.cars.map(({id}) => {
  const choose = () => selectCar(id)
  const tab = addButton(get('cars'),`Select car ${id}`,icon('car')+' '+id,choose)
  const heading = addButton(get('shaft-titles'),`Select car ${id}`,`<span>Car</span> ${id}`,choose)
  const shaft = document.createElement('div')
  shaft.className = 'shaft'
  shaft.innerHTML = floors.map(() => '<div class="level"></div>').join('')
  get('shafts').append(shaft)
  const cab = addButton(shaft,`Select car ${id}`,'<canvas width="40" height="26"></canvas>',choose)
  for (const el of [shaft,heading,tab]) tint(el,id)
  return {tab,heading,cab,canvas:cab.querySelector('canvas')!,shaft,door:-1,position:-1}
})

const rows = [...floors].reverse().map(floor => {
  const row = document.createElement('div')
  row.className='landing'
  row.innerHTML = `<span>${floor}</span><div></div><canvas width="28" height="27" aria-hidden="true"></canvas>`
  get('landings').append(row)
  const calls = ([1,-1] as Direction[]).map(direction => {
    if (!floors.includes(floor+direction)) return null
    const name = direction === 1 ? 'up' : 'down'
    const el = addButton(row.querySelector('div')!,`Call ${name} from floor ${floor}`,icon(name),()=>{
      const car = simulation.call(floor,direction)
      selectCar(car.id)
    })
    el.className = name
    return {el,direction}
  })
  return {floor,calls,canvas:row.querySelector('canvas')!,waiting:-1}
})

const keys = floors.map(floor => addButton(get('keypad'),`Go to floor ${floor}`,String(floor),()=>{
  simulation.send(simulation.cars[selected],floor)
  render()
}))

button('open').onclick = () => simulation.open(simulation.cars[selected])
button('close').onclick = () => simulation.close(simulation.cars[selected])
button('sound').onclick = () => {
  audio ??= new AudioContext()
  audio.resume()
  sound = !sound
  button('sound').setAttribute('aria-pressed',String(sound))
  button('sound').innerHTML = icon(sound?'sound':'mute')
  if (sound) chime()
}

function playback() {
  button('pause').innerHTML = paused ? icon('play')+'Resume' : icon('pause')+'Pause'
  button('speed').innerHTML = icon('speed')+rate+'×'
  document.body.classList.toggle('paused',paused)
}
button('pause').onclick = () => {
  paused = !paused
  playback()
}
button('speed').onclick = () => {
  rate = rate===4 ? .5 : rate*2
  playback()
}
button('traffic').onclick = () => simulation.toggleTraffic()
button('reset').onclick = () => {
  simulation = new Simulation()
  simulation.onArrival = chime
  paused = false
  rate = 1
  playback()
  selectCar(0)
}

function status(car:Car) {
  if (car.phase==='moving') return car.direction>0 ? 'Going up' : 'Going down'
  return {idle:'Idle',opening:'Opening',open:'Open',closing:'Closing'}[car.phase]
}

function label(id:string,text:string) {
  if (get(id).textContent !== text) get(id).textContent = text
}
function pressed(el:HTMLElement,on:boolean,attr='aria-pressed') {
  if (el.getAttribute(attr)!==String(on)) el.setAttribute(attr,String(on))
}

let lastSprite = -1
let lastPreview = ''
function render() {
  const sim = simulation
  const sprite = Math.floor(sim.time*10)
  for (const car of sim.cars) {
    const view = views[car.id]
    if (view.position !== car.position) {
      view.cab.style.transform = `translateY(${-100*car.position}%)`
      view.position = car.position
    }
    if (view.door !== car.door) {
      drawCar(view.canvas,car)
      view.door = car.door
    }
    view.heading.classList.toggle('active',car.phase!=='idle')
  }
  const requests = sim.cars.flatMap(car => car.calls)
  for (const row of rows) {
    const waiting = requests.filter(call => call.floor===row.floor)
    for (const call of row.calls) {
      if(call) pressed(call.el,waiting.some(r=>r.direction===call.direction))
    }
    if(row.waiting!==waiting.length || lastSprite!==sprite && (waiting.length || row.floor%10===2)) {
      landing(row.canvas,row.floor,waiting.length,sim.time)
      row.waiting = waiting.length
    }
  }
  lastSprite = sprite
  const car = sim.cars[selected]
  const key = [selected,sprite,car.door].join('/')
  if(key!==lastPreview) {
    preview(get<HTMLCanvasElement>('preview'),car,sim.time)
    lastPreview = key
  }
  label('current','Floor '+Math.round(car.position))
  label('status',paused?'Paused':status(car))
  keys.forEach((el,n)=>{
    pressed(el,car.destinations.has(n))
    el.classList.toggle('here',car.position===n && car.phase!=='moving')
    el.classList.toggle('pickup',car.calls.some(call=>call.floor===n))
  })
  const open = button('open')
  const close = button('close')
  if (open.disabled !== (car.phase==='moving')) open.disabled = car.phase==='moving'
  if (close.disabled !== (car.phase!=='open')) close.disabled = car.phase!=='open'
  pressed(button('traffic'),sim.auto,'aria-checked')
  label('calls',String(sim.callCount))
  label('stops',String(sim.stops))
  label('wait',(sim.pickups ? sim.waitTime/sim.pickups : 0).toFixed(1)+'s')
}

selectCar(0)
let last = performance.now()
function frame(now:number) {
  if (!paused) simulation.advance(Math.min((now-last)/1000,.1)*rate)
  last = now
  render()
  requestAnimationFrame(frame)
}
requestAnimationFrame(frame)
