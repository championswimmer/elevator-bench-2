// A fixed-seed, low-resolution cityscape, redrawn only when the viewport changes.
export function drawCity(canvas: HTMLCanvasElement) {
  const pixel = Math.max(2, Math.round(Math.min(innerWidth / 480, innerHeight / 280)))
  const w = canvas.width = Math.ceil(innerWidth / pixel)
  const h = canvas.height = Math.ceil(innerHeight / pixel)
  const ctx = canvas.getContext('2d')!
  let seed = 345
  function random() {
    seed = (1664525 * seed + 1013904223) >>> 0
    return seed / 4294967296
  }
  const int = (n: number) => Math.floor(random()*n)
  function block(x: number, y: number, width: number, height: number, color: string) {
    ctx.fillStyle = color
    ctx.fillRect(Math.floor(x), Math.floor(y), width, height)
  }
  function glow(x:number, y:number, r:number, color:string) {
    const light = ctx.createRadialGradient(x,y,0,x,y,r)
    light.addColorStop(0, color)
    light.addColorStop(1, color.slice(0,7)+'00')
    ctx.fillStyle = light
    ctx.fillRect(x-r,y-r,r*2,r*2)
  }
  const sky = ctx.createLinearGradient(0,0,0,h)
  ;['#0a0b28','#161444','#322269','#65389b','#b05aa9','#fa8c97','#ffb58e'].forEach((color, i) =>
    sky.addColorStop([0,0.23,0.39,0.518,0.62,0.71,0.8][i], color))
  ctx.fillStyle = sky
  ctx.fillRect(0,0,w,h)

  const title = document.querySelector('h1')!.getBoundingClientRect()
  for (let i=0; i<w*h/325; i++) {
    const x = int(w), y = int(h*.56)
    const color = ['#bca4f657','#a0a2e277','#c5caff','#ffcfce','#827cd8'][int(5)]
    const bright = random() < .08
    if (x*pixel >= title.left-10 && x*pixel <= title.right+10 &&
        y*pixel >= title.top-8 && y*pixel <= title.bottom+8) continue
    if (bright) {
      block(x-1,y,3,1,'#f5cafaad')
      block(x,y-1,1,3,'#f5cafaad')
      block(x,y,1,1,'#fff6e2')
      glow(x,y,4,'#ffabf33a')
    } else block(x,y,1,1,color)
  }

  const tall = title.top > innerHeight * .15
  const mx = Math.floor(tall ? w*.14 : Math.min(w*.065, title.left / pixel / 2))
  const my = Math.floor(h*(tall ? .09 : .188))
  const r = Math.min(13, mx - 3)
  glow(mx,my,45,'#ac70f842')
  glow(mx,my,21,'#ffbd8b38')
  for (let y=-r; y<=r; y++) {
    for (let x=-r;x<=r;x++) {
      if (Math.hypot(x,y) <= r && Math.hypot(x-r*.48,y+r*.36)>r*.93) {
        block(mx+x,my+y,1,1,Math.hypot(x,y)>r-.95?'#ffbb86':'#ffe8ac')
      }
    }
  }

  // Terraced banks of clouds, rim-lit from below.
  function cloud(left: number, base: number, width: number, body: string, edge:string) {
    let dy=0
    for (let i=0;i<width;i+=3) {
      dy = Math.max(-3,Math.min(2,dy+int(5)-2))
      const rise = Math.sin(i*Math.PI/width)
      const height = Math.max(1, Math.floor((7 + 4*Math.sin(10*i/width) + dy)*rise))
      block(left+i,base-height,3,height,body)
      if (height>2) block(left+i,base-height,3,1,edge)
      if (random() < .13) block(left+i,base+2+int(3),int(12)+2,1,edge)
    }
  }
  for (const side of [0, w-80]) {
    cloud(side-20,h*.36,74,'#382578','#463088')
    cloud(side+28,h*.32,54,'#362573','#452d81')
    cloud(side-14,h*.49,86,'#553196','#7540b2')
    cloud(side+38,h*.52,57,'#7440a9','#9855bd')
    cloud(side-10,h*.61,88,'#b456a5','#e580ae')
    cloud(side+8,h*.67,62,'#cf67a4','#ffacaa')
  }

  function tower(x:number,y:number,width:number,layer:number) {
    const colors = [
      ['#955099','#b168a8','#cd78a6'],
      ['#513782','#704498','#9860b0'],
      ['#2c2361','#44307a','#7952a4'],
      ['#171644','#262156','#43367c'],
      ['#0d1030','#191942','#242052']
    ][layer]
    const [wall,side,trim] = colors
    const right = x<w/2
    const edge = right ? x+width-1 : x
    const n = 1+int(width/3)
    if (random()<.65) block(x+2,y-3,width-4,3,wall)
    if (random()<.5) {
      block(x+n,y-5,3,5,wall)
      block(x+n+1,y-9,1,6,wall)
    }
    if (layer>1 && random()<.33) {
      const mast=10+int(14)
      block(x+n,y-mast,1,mast,side)
      block(x+n-1,y-7,3,7,wall)
      block(x+n,y-mast,1,1,'#ff669b')
      glow(x+n,y-mast,4,'#ff448888')
    }
    block(x,y,width,h-y,wall)
    block(right?x+width-n:x,y,n,h-y,side)
    block(edge,y,1,h-y,trim)
    block(x,y,width,1,trim)
    if (layer===0) return
    const style=int(4)
    const light = ['#837cfd','#af86ff','#ff86b4','#ffc799','#6593fa'][int(5)]
    for (let j=y+3;j<h;j+=4) {
      if (style===1) block(x+1,j-1,width-2,1,side)
      for (let k=x+2;k<x+width-2;k+=style===0?4:3) {
        const lit = random()<.27
        const tint = random()<.66?light:(random()<.55?'#ffb984':'#bb8cfa')
        block(k,j,style===0?2:1,style===2?1:2,lit?tint+(layer===1?'65':'ce'):trim+'77')
      }
    }
    if (style===3 && layer>1 && width>11) {
      block(x+1,y+1,width-2,1,light)
      block(x+1,y+3,width-2,1,light+'ac')
    }
  }
  for(let layer=0;layer<5;layer++) {
    let x=-int(10)
    while(x<w) {
      const width = 6+layer*2+int(9+layer*3)
      const y = h*([.65,.69,.73,.82,.94][layer]+random()*.115)
      tower(x,Math.floor(y),width,layer)
      x+=width+int(3)
    }
    if(layer===2) {
      tower(4,Math.floor(h*.565),15,2)
      tower(w-27,Math.floor(h*.605),20,2)
    }
    if(layer===3) {
      tower(-10,Math.floor(h*.69),23,3)
      tower(w-12,Math.floor(h*.52),15,3)
    }
  }
}
