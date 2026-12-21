import type {Car} from './simulation'

// Shadow, midtone, door, frame and highlight.
const palettes = [
  ['#155059','#188d86','#34c8a4','#59f3bf','#baffdd'],
  ['#80412c','#cd772d','#f6a637','#ffd15a','#fff3a6'],
  ['#872d61','#cc467d','#f45894','#ff81b3','#ffd0dc'],
  ['#284287','#366bd0','#508efa','#74bcff','#cef6ff'],
]
export const palette = (id: number) => palettes[id % palettes.length]
const ink = '#0b0c26'
type Paint = (x:number,y:number,w:number,h:number,c:string) => void
function brush(canvas:HTMLCanvasElement): Paint {
  const ctx = canvas.getContext('2d')!
  ctx.clearRect(0,0,canvas.width,canvas.height)
  return (x,y,w,h,c) => {
    ctx.fillStyle = c
    ctx.fillRect(x,y,w,h)
  }
}

function elevator(p:Paint, car:Car, x:number,y:number,w:number,h:number) {
  const [dark,mid,door,frame,light] = palette(car.id)
  const travel = Math.round((w/2-6)*car.door*car.door*(3-2*car.door))
  // Steel surround and illuminated lintel
  p(x+2,y,w-4,h,ink)
  p(x,y+2,w,h-4,ink)
  p(x+1,y+1,w-2,h-2,dark)
  p(x+2,y+1,w-4,h-3,frame)
  p(x+3,y+1,w-6,1,light)
  p(x+2,y+2,w-4,2,door)
  p(x+3,y+4,w-6,h-6,dark)
  p(x+4,y+5,w-8,h-7,ink)
  p(x+w/2-6,y+1,12,3,ink)
  p(x+w/2-4,y+2,8,1,light)
  // Warm cabin and handrail behind the two panels
  p(x+5,y+6,w-10,h-9,'#592f53')
  p(x+7,y+6,w-14,h-11,'#d97a73')
  p(x+7,y+7,w-14,h-14,'#ffbd83')
  p(x+7,y+6,w-14,2,'#fff3b0')
  p(x+5,y+h-9,w-10,2,'#652b50')
  p(x+5,y+h-9,w-10,1,'#fff1ab')
  p(x+5,y+h-5,w-10,2,'#ffde95')
  for(let side=0;side<2;side++) {
    p(x+w/2-1+(side ? travel+1 : -travel),y+5,1,h-8,ink)
    const post = side ? x+w-4 : x+2
    p(post,y+4,2,h-7,frame)
    p(post,y+4,1,h-8,light)
    p(post,y+h-6,2,2,mid)
    p(post,y+5,2,1,mid)
    p(side?x+w-2:x,y+7,2,5,dark)
    const width = w/2-6-travel
    const start = side ? x+w/2+1+travel : x+5
    if (!width) continue
    p(start,y+5,width,h-8,mid)
    p(start,y+6,width,h-11,door)
    p(start,y+6,width,1,frame)
    p(start,y+h-5,width,1,dark)
    p(side?start+width-1:start,y+6,1,h-11,mid)
    p(side?start:start+width-1,y+6,1,h-11,frame)
    // Stepped reflections slide with the doors.
    for(let i=0; i<width;i++) {
      const yy = y+7 + Math.floor((width-i+(side?travel:0))*.64)
      p(start+i,yy,1,3,'#ffffff35')
      p(start+i,yy+4,1,1,'#ffffff29')
    }
  }
  p(x+2,y+h-3,w-4,1,frame)
  p(x+4,y+h-3,w-8,1,light)
  p(x+3,y+h-2,w-6,1,mid)
}

function sprite(p:Paint,x:number,y:number,rows:string[],colors:Record<string,string>) {
  rows.forEach((row,j) => {
    for(let i=0;i<row.length;i++) if(row[i] !== '.') p(x+i,y+j,1,1,colors[row[i]])
  })
}

function plant(p:Paint,x:number,y:number) {
  sprite(p,x,y,[
    '......bb....','.....bgb....','..dd.bgd....','..bgbggd..bb','..bgggd..bgd',
    '...dggd.bggd','bb..dgdgggd.','bggb.dggdd..','.dgggdgd.bb.','..dddggbggd.',
    '....ddggdd..','.....dg.....','..wwwwwwww..','..wllllaap..','...alllap...',
    '...wlllap...','...alllap...','....pppp....'
  ],{b:'#66f3ab',g:'#23b688',d:'#126770',w:'#ffd9ab',l:'#ff986d',a:'#c15c61',p:'#743d60'})
}

function person(p:Paint,x:number,y:number,time:number,variant:number) {
  const bob = Math.floor(time*1.6)%2
  const [,j,k,l] = palette(variant)
  sprite(p,x,y+bob,[
    '....iiiiii....','..iillllllii..','.ilkkklllllki.','.ikkkkkkkkkji.',
    '.ijjjjwwjjjji.','iiilllllllliii','ihhhhhhhhhhhi.','ihhhaaahhaaai.',
    '.ihhaaaaaaaai.','.ihhaaeaaaeai.','.ishaaeaaaeai.','..ihsaaaaaasi.',
    '...iissssssi..','..ijkiwawwki..','.ijkkkjwwjkki.','.iljkkkjjkkli.',
    '.ijjkjkwjkkji.','.iaiikkwkkiii.','.isiijjjjjiai.','..iihhhhhhhii.'
  ],{i:ink,h:'#432849',a:'#ffcb96',s:'#e98a69',e:time%4.9<.14?'#ffcb96':ink,w:'#ffe191',j,k,l})
  p(x+4,y+20,7,3,'#29204c')
  p(x+7,y+21,1,2,ink)
  p(x+3,y+22,4,2,ink)
  p(x+8,y+22,4,2,ink)
}

function cat(p:Paint,x:number,y:number,time:number) {
  const c = {w:'#ffd48a',o:'#ee8a4c',s:'#b74d4f',i:ink}
  sprite(p,x,y,['..o.....o..','..oo...oo..','..ooooooo..','..owwwwwo..','..wiwiwwo..','..wwwwwwo..','...owwwo...','...owwwoo..','..oowwwso..','..oswwwoo..','..wwswwso..'],c)
  p(x+9,y+9,4,2,c.o)
  p(x+12,y+6-Math.round(Math.sin(time*3)),2,4,c.o)
}

export function landing(canvas:HTMLCanvasElement,floor:number,waiting:number,time:number) {
  const p = brush(canvas)
  if (waiting) {
    person(p,waiting>1?0:7,3,time,(floor+2)%4)
    if(waiting>1) person(p,14,3,time+.5,floor)
  } else if (floor % 8 === 0 || floor % 8 === 4) {
    plant(p,8,9)
  } else if(floor%10 === 2) cat(p,6,16,time)
  else if(floor%10 === 6) {
    // Drinks machine
    p(6,4,15,23,ink)
    p(7,5,13,21,'#965091')
    p(7,5,12,20,'#ed6797')
    p(7,5,12,1,'#ffb299')
    p(8,7,10,10,'#533575')
    for(let i=0;i<3;i++) {
      p(9+i*3,8,2,3,['#ffb74e','#ff85bb','#75ecd3'][i])
      p(9+i*3,13,2,3,['#79a7ff','#7dffdc','#ffbe64'][i])
    }
    p(9,21,7,3,ink)
    p(16,18,2,1,'#fffcba')
  }
}

export function drawCar(canvas:HTMLCanvasElement,car:Car) {
  elevator(brush(canvas),car,0,0,40,26)
}

export function preview(canvas:HTMLCanvasElement, car:Car, time:number) {
  const p=brush(canvas)
  p(0,0,96,48,'#212046')
  for (let j=0;j<7;j++) {
    p(0,j*6,96,1,'#191936')
    for(let i=0;i<9;i++) p(i*12+(j%2)*6,j*6,1,6,'#191936')
  }
  p(0,39,96,1,'#080c21')
  p(0,40,96,8,'#403868')
  p(0,40,96,1,'#7c70a1')
  p(0,44,96,1,'#282348')
  for(let i=0;i<6;i++) p(i*20,41,1,7,'#282348')
  p(9,43,19,2,'#1e1b3c')
  p(74,42,16,2,'#1e1b3c')
  p(26,4,48,36,'#12122e')
  p(28,3,44,37,'#100e2b')
  elevator(p,car,28,4,44,37)
  plant(p,76,25)
  person(p,11,20,time,3)
}
