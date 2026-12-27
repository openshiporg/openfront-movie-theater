'use client'
import { useEffect, useRef, useState } from 'react'
import { paint } from './auditorium'
import type { Seat, Show } from '../cinema/seating'
import s from './cinema.module.css'

export default function AuditoriumView({ show, seat, active, pan, setPan, selected }: {
  show: Show; selected: ReadonlySet<string>; seat?: Seat; active: boolean; pan: number; setPan: (n: number) => void
}) {
  const selectedKey = JSON.stringify([...selected])
  const canvas = useRef<HTMLCanvasElement>(null)
  const progress = useRef(0)
  const flight = useRef<{target:number; start:number; initial:number} | null>(null)
  const drag = useRef<{ x: number; angle: number } | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const node = canvas.current
    if (!node || !seat || (!active && !progress.current)) { flight.current = null; return }
    let ctx: CanvasRenderingContext2D | null
    try { ctx = node.getContext('2d') } catch { setFailed(true); return }
    if (!ctx || !ctx.roundRect) { setFailed(true); return }
    const markers = new Set<string>(JSON.parse(selectedKey))
    const reduced = matchMedia('(prefers-reduced-motion: reduce)')
    const target = active ? 1 : 0
    // Pan, resize and equivalent fresh props must not keep restarting the flight.
    if (flight.current?.target !== target) flight.current = {target,initial:progress.current,start:performance.now()}
    const {initial,start} = flight.current
    let frame = 0
    function draw() {
      if (!node || !seat || !ctx) return
      const width = node.clientWidth, height = node.clientHeight
      if (!width || !height) return
      const ratio = Math.min(devicePixelRatio, 2)
      if (node.width !== Math.round(width*ratio) || node.height !== Math.round(height*ratio)) {
        node.width = Math.round(width*ratio); node.height = Math.round(height*ratio)
      }
      ctx.setTransform(ratio,0,0,ratio,0,0)
      const t = reduced.matches || initial === target ? 1 : Math.min(1,(performance.now()-start)/1050)
      progress.current = initial + (target-initial)*t*t*(3-2*t)
      try { paint(ctx, show, seat, width, height, progress.current, pan, markers) }
      catch { setFailed(true); return }
      if (failed) setFailed(false)
      if (t < 1) frame = requestAnimationFrame(draw)
    }
    const observer = new ResizeObserver(() => { cancelAnimationFrame(frame); draw() })
    observer.observe(node); draw()
    return () => { observer.disconnect(); cancelAnimationFrame(frame) }
  }, [show, seat, active, pan, selectedKey, failed])
  return <>
    <canvas className={s.room} ref={canvas} aria-hidden="true"
      onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); drag.current = { x:e.clientX, angle:pan } }}
      onPointerMove={e => { if (drag.current) setPan(drag.current.angle + (drag.current.x-e.clientX)/260) }}
      onLostPointerCapture={() => { drag.current = null }} />
    {active && failed && <p className={s.fallback}>Seat illustration unavailable. Use the seat details below.</p>}
  </>
}
