import { eye, screenAim, type Position, type Room, type Show } from '../cinema/seating'

// Audience-right is +x. The screen is z=0, and the audience recedes along +z.
// A camera looking down sees the same x/z plan as the selector. Keep a fixed
// lens at eye level so front and back rows do not see an identically sized screen.
type Point = [number, number, number]
const mix = (a: number,b: number,t: number) => a + (b-a)*t
export function camera(room: Room, seat: Position, width: number, height: number, t: number, pan: number) {
  const e = eye(seat)
  const lens = Math.min(width * .91, height * 1.14)
  const aim = screenAim(room,seat)
  const yaw = (aim.yaw + pan) * t
  const pitch = mix(-Math.PI / 2, aim.pitch, t)
  const radius = Math.max(room.widthMm * lens / width, room.depthMm * lens / height) * 1.12
  const x = mix(room.widthMm / 2, e.x, t), z = mix(room.depthMm / 2, e.z, t)
  const y = mix(Math.max(radius, room.heightMm * 1.3), e.y, t)
  const sy = Math.sin(yaw), cy = Math.cos(yaw), sp = Math.sin(pitch), cp = Math.cos(pitch)
  return {
    lens,
    local([px,py,pz]: Point): Point {
      const forward = sy * (px-x) - cy * (pz-z)
      return [cy * (px-x) + sy * (pz-z), cp * (py-y) - sp * forward, cp * forward + sp * (py-y)]
    },
  }
}

// Clip each wall at the near plane rather than letting corners behind the eye
// invert across the screen when a patron pans to the side.
function clip(vertices: Point[]) {
  const result: Point[] = []
  const near = 50
  let last = vertices[vertices.length-1]
  for (const p of vertices) {
    if ((p[2] >= near) !== (last[2] >= near)) {
      const t = (near-last[2]) / (p[2]-last[2])
      result.push([mix(last[0],p[0],t), mix(last[1],p[1],t), near])
    }
    if (p[2] >= near) result.push(p)
    last = p
  }
  return result
}

export function paint(ctx: CanvasRenderingContext2D, show: Show, seat: Position, width: number, height: number, t: number, pan: number, selected: ReadonlySet<string> = new Set()) {
  const r = show.room
  const cam = camera(r, seat, width, height, t, pan)
  const cx = width/2, cy = height*.48
  function face(points: Point[], fill: string | CanvasGradient) {
    const visible = clip(points.map(cam.local))
    if (visible.length < 3) return
    ctx.beginPath()
    for (const [x,y,z] of visible) ctx.lineTo(cx+x*cam.lens/z, cy-y*cam.lens/z)
    ctx.closePath(); ctx.fillStyle = fill; ctx.fill()
  }
  const { widthMm:w, heightMm:h, depthMm:d, screenCenterXmm:center, screenBottomMm:bottom } = r
  const left = center - r.screenWidthMm/2, right = center + r.screenWidthMm/2, top = bottom + r.screenHeightMm
  ctx.fillStyle = '#070707'; ctx.fillRect(0,0,width,height)
  const floor = ctx.createRadialGradient(cx,cy,5,cx,cy,Math.max(width,height)*.75)
  floor.addColorStop(0,'#544e44'); floor.addColorStop(1,'#10100e')
  face([[0,0,0],[w,0,0],[w,0,d],[0,0,d]],floor)
  face([[0,0,0],[w,0,0],[w,h,0],[0,h,0]],'#121211')
  const glow = ctx.createLinearGradient(0,0,width,0)
  glow.addColorStop(0,'#172734'); glow.addColorStop(.48,'#bbd4da'); glow.addColorStop(1,'#15232d')
  ctx.shadowColor = '#afcbff66'; ctx.shadowBlur = 38
  face([[left,bottom,0],[right,bottom,0],[right,top,0],[left,top,0]],glow)
  ctx.shadowBlur = 0
  for (const x of [0,w]) {
    face([[x,0,0],[x,0,d],[x,h,d],[x,h,0]],'#181614')
    const step = d/26
    for (let i=0; i<26; i++) {
      const z = i*step
      face([[x,0,z],[x,h,z],[x,h,z+step*.8],[x,0,z+step*.8]],'#26231e')
      ctx.shadowColor = '#fff0bc'; ctx.shadowBlur = 9
      face([[x,0,z],[x,h,z],[x,h,z+step*.065],[x,0,z+step*.065]],'#fff2cf')
      ctx.shadowBlur = 0
    }
  }
  // Only model chairs at actual chair positions. Wheelchair places are floor space.
  const chairs = show.seats.map(p => ({ p, point:cam.local([p.xMm,p.elevationMm+Math.min(900,p.eyeOffsetMm*.76),p.zMm]) }))
    .filter(({p,point}) => p.kind !== 'wheelchair_space' && point[2] > 100 && (t < .96 || p.zMm < seat.zMm))
    .sort((a,b) => b.point[2] - a.point[2])
  for (const {p,point:[x,y,z]} of chairs) {
    const scale = cam.lens/z, size = p.seatWidthMm * scale * .93
    const sx = cx + x*scale, sy = cy-y*scale
    if (sx + size < 0 || sx - size > width || sy > height) continue
    const body = ctx.createLinearGradient(0,sy,0,sy+size)
    body.addColorStop(0,'#514e46'); body.addColorStop(.09,'#282724'); body.addColorStop(.55,'#100f0f'); body.addColorStop(1,'#090909')
    ctx.fillStyle = body; ctx.beginPath(); ctx.roundRect(sx-size/2,sy,size,size*(.82+t*.55),size*.2); ctx.fill()
    ctx.strokeStyle = '#070707'; ctx.stroke()
  }
  // Crossfade selected seat centres in camera space. A wheelchair space gets
  // a floor marker, never a chair. The persistent mini-map takes over at eye level.
  if (t < .85) for (const p of show.seats) {
    if (!selected.has(p.id)) continue
    const rise = p.kind === 'wheelchair_space' ? 0 : Math.min(900,p.eyeOffsetMm*.76)
    const [x,y,z] = cam.local([p.xMm,p.elevationMm+rise,p.zMm])
    if (z <= 100) continue
    const size = Math.min(44,Math.max(8,p.seatWidthMm*cam.lens/z*.9))
    ctx.fillStyle = 'rgba(33,119,255,' + Math.min(1,(.85-t)*4) + ')'
    ctx.beginPath(); ctx.roundRect(cx+x*cam.lens/z-size/2,cy-y*cam.lens/z-(rise ? 0 : size/2),size,size,size*.25); ctx.fill()
  }
  const shade = ctx.createLinearGradient(0,0,0,height)
  shade.addColorStop(0,'#070707d0'); shade.addColorStop(.26,'#07070700'); shade.addColorStop(.64,'#07070700'); shade.addColorStop(1,'#070707f0')
  ctx.fillStyle = shade; ctx.fillRect(0,0,width,height)
}
