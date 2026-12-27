'use client'

import { useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Eye, Grid2X2, List, Minus, Plus, RotateCcw } from 'lucide-react'
import { formatPrice, maxParty, contiguous, recommend, validParty, type Show, type Seat } from '../cinema/seating'
import type { HoldControls } from './HoldPicker'
import { reviewSeats } from './check'
import AuditoriumView from './AuditoriumView'
import s from './cinema.module.css'

function focusCheckout(node:HTMLHeadingElement|null) {
  node?.focus()
}
function kind(p: Seat) {
  return p.spaceLabel ? 'Companion for ' + p.spaceLabel : p.kind.replaceAll('_',' ')
}
function bounds(show: Show) {
  // Footprint validation guarantees separation on at least one axis, including
  // banks offset by a millimetre. Never use a global minimum centre delta.
  const width = Math.min(...show.seats.map(p => p.seatWidthMm))
  const depth = Math.min(...show.seats.map(p => p.seatDepthMm + 200))
  return { width: Math.min(13500,Math.ceil(36*show.room.widthMm/width)),
    height: Math.min(7800,Math.ceil(36*show.room.depthMm/depth)) }
}

export default function SeatPicker({ show, controls }: { show: Show; controls?:HoldControls }) {
  const mine = controls?.mine
  const identity = JSON.stringify([show.id,show.layoutVersion,show.geometryHash,show.revision,show.currency])
  const layout = JSON.stringify([show.id,show.layoutVersion,show.geometryHash,show.currency])
  const restored = show.seats.filter(p=>mine?.ids.includes(p.id))
  const [quantity, setQuantity] = useState(restored.length || 1)
  const [selectionPin, setPin] = useState<{
    identity: string; layout: string; lines: { id:string; label:string; amount:number }[]
  } | undefined>(mine ? {identity,layout,lines:restored.map(p=>({id:p.id,label:p.label,amount:p.priceMinor}))} : undefined)
  const [pointerId, setPointer] = useState<string>()
  const index = new Map(show.seats.map(p => [p.id,p]))
  const pointer = pointerId ? index.get(pointerId) : undefined
  const ids = new Set(selectionPin?.lines.map(p => p.id))
  const picked = Array.from(ids).flatMap(id => index.get(id) ?? [])
  // Unrelated inventory churn cannot invalidate an unchanged, owned allocation.
  const exactOwned = mine && mine.ids.length === ids.size && mine.ids.every(id => ids.has(id))
  const conflict = selectionPin && ((!exactOwned && selectionPin.identity !== identity) || selectionPin.layout !== layout || index.size !== show.seats.length ||
    selectionPin.lines.some(line => {
      const p = index.get(line.id)
      return !p || p.status !== 'available' || !p.sellable || line.label !== p.label || line.amount !== p.priceMinor
    }))
  const [viewId, setViewId] = useState('')
  const [returning, setReturning] = useState(false)
  const [inside, setInside] = useState(false)
  const [pan, setAngle] = useState(0)
  const [list, setList] = useState(false)
  const [individual, setIndividual] = useState(mine?.mode === 'individual')
  const [message, setMessage] = useState('')
  const [review, setReview] = useState<Awaited<ReturnType<typeof reviewSeats>>>(null)
  const [checking, setBusy] = useState(false)
  const busy = checking || !!controls?.pending || (!!mine && !controls?.seconds)
  const sameHold = exactOwned && mine.mode === (individual ? 'individual' : 'together')
  const [stale, setStale] = useState(false)
  const originId = useRef('')
  const seatsRef = useRef<HTMLDivElement>(null)
  const switchRef = useRef<HTMLButtonElement>(null)
  const reviewRef = useRef<HTMLHeadingElement>(null)
  const setPan = (n: number) => setAngle(Math.max(-1.1, Math.min(1.1,n)))
  const eyeSeat = picked.find(p => p.id === viewId) ?? picked[0]
  const total = picked.reduce((sum,p) => sum+p.priceMinor,0)
  const money = (n: number) => formatPrice(n, show.currency)
  const mode = individual ? 'individual' : 'together'
  const complete = validParty(picked, quantity, mode)
  const target = pointer && !individual ? recommend(show, quantity, pointer) : []
  const room = show.room
  const size = bounds(show)

  function update(next: Seat[], id?: string) {
    setPin(next.length ? { identity, layout, lines: next.map(p => ({id:p.id,label:p.label,amount:p.priceMinor})) } : undefined)
    setViewId(id ?? next[0]?.id ?? ''); setAngle(0); setMessage(''); setPointer(undefined)
    if (!next.length) setInside(false)
  }
  function changeCount(n: number) {
    if (n < 1 || n > maxParty) return
    if (n < picked.length) {
      setMessage('Remove seats in Individual mode before reducing your party. Removing a wheelchair space also removes its companions.')
      return
    }
    setQuantity(n); setMessage(''); setPointer(undefined)
    if (individual || !eyeSeat) return
    const next = recommend(show,n,eyeSeat)
    if (next.length && picked.every(p => next.some(q => q.id === p.id))) update(next,eyeSeat.id)
    else setMessage('Your seats are unchanged. Choose another group or add seats individually.')
  }
  function select(p: Seat) {
    if (busy || stale || review || !p.sellable || p.status !== 'available') return
    if (!individual) {
      const group = recommend(show,quantity,p)
      if (group.length) update(group,p.id)
      else setMessage(p.kind === 'companion' ? 'Include the linked wheelchair space in your party.' : 'No eligible run here. Try another row or select individually.')
      return
    }
    if (ids.has(p.id)) {
      update(picked.filter(item => item.id !== p.id && item.spaceLabel !== p.label))
    } else if (picked.length >= quantity) setMessage('Deselect a seat first, or increase the party size.')
    else if (p.spaceLabel && !picked.some(item => item.label === p.spaceLabel)) setMessage('Select ' + p.spaceLabel + ' before this companion seat.')
    else update([...picked,p],p.id)
  }
  function toggleView() {
    setReturning(inside && !list)
    if (!inside) originId.current = eyeSeat?.id ?? ''
    setPointer(undefined); setAngle(0); setInside(!inside)
    if (inside) requestAnimationFrame(() => {
      const candidates = seatsRef.current?.querySelectorAll<HTMLButtonElement>('button[data-id]')
      const origin = Array.from(candidates ?? []).find(el => el.dataset.id === originId.current)
      ;(origin ?? switchRef.current)?.focus()
    })
  }
  async function check() {
    if (busy || !complete || stale) return
    setBusy(true); setMessage('')
    try {
      const quote = await (controls?.review ?? reviewSeats)(show.id, show.revision, show.layoutVersion, show.geometryHash, picked.map(p => p.id), mode)
      if (!quote || quote.mode !== mode || quote.currency !== show.currency || quote.lines.length !== picked.length ||
          !quote.lines.every(line => picked.some(p => p.id === line.id && p.label === line.label && p.priceMinor === line.amount))) {
        setStale(true); setMessage('Availability or prices changed. Reload the seating plan and choose again.'); return
      }
      setReview(quote)
      requestAnimationFrame(() => reviewRef.current?.focus())
    } catch { setMessage('Could not check these seats. Your selection is unchanged.') }
    finally { setBusy(false) }
  }
  if (conflict && selectionPin) return <main className={s.stage}><section className={s.programme}>
    <h1 role="alert">Your seating plan changed</h1>
    {selectionPin.lines.some(line=>index.get(line.id)?.status === 'blocked') && <p>Unavailable: {selectionPin.lines.filter(line=>index.get(line.id)?.status === 'blocked').map(line=>line.label).join(', ')}. No replacement has been selected.</p>}
    <p>Previous selection: {selectionPin.lines.map(p => p.label).join(', ')}. Check the latest positions and prices before choosing again.</p>
    {mine && <p>Last held seats: {restored.map(p=>p.label).join(', ')}. Reload to verify the deadline and manage your hold.</p>}
    <a className={s.cta} href={'?show='+encodeURIComponent(show.id)}>Reload seats</a>
  </section></main>
  const selection = picked.map(p => p.label).join(', ')
  const remaining = controls?.seconds ?? 0
  const checkout = controls?.checkout
  if (checkout && controls && mine && remaining > 0) {
    const back = () => {
      controls.closeCheckout()
      setReview(null)
      requestAnimationFrame(()=>switchRef.current?.focus())
    }
    return <main className={s.stage} onKeyDown={e=>{if (e.key === 'Escape') back()}}>
      <div className={s.frame}>
        <header className={s.top}>
          <button className={s.pill} onClick={back}><ArrowLeft size={16}/> Seats</button>
          <strong className={s.clock} role="timer">Held · {Math.floor(remaining/60)}:{String(remaining%60).padStart(2,'0')}</strong>
        </header>
        <section className={s.review} tabIndex={0} aria-labelledby="checkout-heading">
          <h2 id="checkout-heading" tabIndex={-1} ref={focusCheckout} className={s.checkoutTitle}>Checkout review</h2>
          <h3>{show.title}</h3>
          <p>{show.when} · {show.cinema} · {show.auditorium}<br/>{show.format} · {show.language} · {show.runtime} min · {show.rating}
            {show.captions && ' · Captions'}{show.subtitleLanguage && ' · Subtitles: '+show.subtitleLanguage}{show.audioDescription && ' · Audio description'}</p>
          <div className={s.plan} aria-hidden="true">
            <span>Screen</span>
            {show.seats.map(p=><i key={p.id} className={s.mini} data-picked={mine.ids.includes(p.id)}
              style={{left:p.xMm/room.widthMm*100+'%',top:p.zMm/room.depthMm*100+'%'}}/>)}
          </div>
          <strong>{checkout.mode === 'together' ? 'Together' : checkout.together ? 'Individual selection' : 'Individual selection · not seated together'}</strong>
          {checkout.lines.map(line=><div className={s.line} key={line.id}>
            <div><strong className={s.badge}>{line.label}</strong> {line.section} · Row {line.row}
              <small>{line.companionFor ? 'Companion for '+line.companionFor : line.kind.replaceAll('_',' ')}</small>
              {line.obstruction && <strong>Restricted view: {line.obstruction}</strong>}
            </div><strong>{money(line.amountMinor)}</strong>
          </div>)}
        </section>
        <footer className={s.dock}>
          <div className={s.summary}><strong>Inclusive total · {checkout.currency}</strong><span>{checkout.lines.length} {checkout.lines.length === 1 ? 'ticket' : 'tickets'} · {money(checkout.totalMinor)}</span></div>
          <small>Temporary hold only. Payment is not available. No booking or tickets have been issued.</small>
          <span className={s.timeWarning} role="status">{remaining <= 60 ? 'Less than a minute remains. Manage seats to check extension options.' : ''}</span>
          <button className={s.cta+' '+s.manage} onClick={back}>Manage held seats</button>
        </footer>
      </div>
    </main>
  }
  const banner = controls && <div className={s.hold}>
    {mine && <div className={s.line}>
      <strong>{remaining ? 'Held '+restored.map(p=>p.label).join(', ')+' · '+Math.floor(remaining/60)+':'+String(remaining%60).padStart(2,'0') : 'Checking expiry…'}</strong>
      {mine.canRefresh && sameHold && <button className={s.pill} title="Extend once by up to four minutes" disabled={busy} onClick={()=>controls.send({action:'refresh',mode:mine.mode,lines:[]})}>Extend</button>}
      <button className={s.pill} disabled={busy} onClick={()=>controls.send({action:'release',mode:mine.mode,lines:[]})}>Release</button>
    </div>}
    {mine && sameHold && complete && !review && !stale && <button className={s.checkoutLink} disabled={busy} onClick={controls.openCheckout}>Review checkout · {money(total)} <ArrowRight size={14}/></button>}
    {mine && !sameHold && <small>Your current hold is unchanged while you edit.</small>}
    {controls.message && <small role="status">{controls.message}</small>}
  </div>
  return <main className={s.stage} data-inside={inside && !review} onKeyDown={e => {
    if (e.key === 'Escape' && !busy) {
      if (review) { setReview(null); requestAnimationFrame(() => switchRef.current?.focus()) }
      else if (inside) toggleView()
    }
  }}>
    <AuditoriumView selected={ids} show={show} seat={eyeSeat} active={inside && !review} pan={pan} setPan={setPan} />
    <div className={s.frame}>
      <header className={s.top}>
        <div className={s.info}><a href={'?film='+show.film} aria-label="Back to showtimes"><ArrowLeft size={18}/></a>
          <div><h1>{show.title}</h1><small>{show.when} · {show.auditorium} · {show.format}
            {show.captions && ' · Captions'}{show.subtitleLanguage && ' · Subtitles: '+show.subtitleLanguage}{show.audioDescription && ' · Audio description'}</small></div></div>
        {!review && <div className={s.stepper}><button aria-label="Fewer tickets" disabled={inside || busy || stale || quantity === 1} onClick={() => changeCount(quantity-1)}><Minus size={14}/></button>
          <span>{quantity} {quantity === 1 ? 'ticket' : 'tickets'}</span>
          <button aria-label="More tickets" disabled={inside || busy || stale || quantity === maxParty} onClick={() => changeCount(quantity+1)}><Plus size={14}/></button></div>}
      </header>
      {review ? <section className={s.review}>
        <h2 tabIndex={-1} ref={reviewRef}>Review your seats</h2>
        <p>{show.cinema} · {show.language} · {show.runtime} min · {show.rating}</p>
        <strong>{review.mode === 'together' ? 'Together' : contiguous(picked) ? 'Individual selection' : 'Individual selection · not seated together'}</strong>
        {review.lines.map(line => <div className={s.line} key={line.id}><div><strong>{line.section} · Row {line.row} · {line.label}</strong>
          <small>{line.spaceLabel ? 'Companion for '+line.spaceLabel : line.kind.replaceAll('_',' ')}</small>
          {line.obstruction && <strong>Restricted view: {line.obstruction}</strong>}</div><span>{money(line.amount)}</span></div>)}
        <div className={s.line}><strong>Total</strong><strong>{money(total)}</strong></div>
        {banner}
        <p>{mine && !remaining ? 'Checking your hold status.' : sameHold ? 'These seats are temporarily held. This is not a ticket.' : mine ? 'Your existing hold stays in place until a replacement succeeds or it expires.' : 'Availability checked. These seats are not held.'} Online booking is not available yet.</p>
        {controls && !mine && <small>Hold for up to 8 minutes, subject to the screening cutoff and your remaining time.</small>}
        {controls && sameHold && <button className={s.cta} disabled={busy} onClick={controls.openCheckout}>{controls.pending ? 'Checking…' : 'Review checkout · '+money(total)}</button>}
        {controls && !sameHold && <button className={s.cta} disabled={busy} onClick={()=>controls.send({action:mine ? 'replace' : 'hold',mode:review.mode,
          lines:review.lines.map(({id,amount})=>({id,amount}))})}>{controls.pending ? 'Checking…' : mine ? 'Replace hold' : 'Hold seats'}</button>}
        <button className={sameHold ? s.pill : s.cta} disabled={busy} onClick={() => { setReview(null); requestAnimationFrame(() => switchRef.current?.focus()) }}>Back to selection</button>
      </section> : <>
        <div className={s.middle}>
          {!inside && <div className={s.tools}>
            <button className={s.pill} aria-pressed={list} onClick={() => {setList(!list); setPointer(undefined)}}>{list ? <Grid2X2 size={15}/> : <List size={15}/>}{list ? 'Map' : 'Seat list'}</button>
            <button className={s.pill} aria-pressed={individual} disabled={busy || stale} onClick={() => {
              if (individual && !contiguous(picked)) {
                setMessage('These seats are not together. Remove separated seats or choose Best together. Individual selection retained.')
                return
              }
              setIndividual(!individual); setPointer(undefined); setMessage('')
            }}>{individual ? 'Individual' : 'Together'}</button>
            <button className={s.pill} disabled={busy || stale} onClick={() => {
              const group = recommend(show,quantity)
              if (group.length) { setIndividual(false); update(group) } else setMessage('No ordinary seats together. Choose individual seats or another time.')
            }}>Best together</button>
          </div>}
          {inside && eyeSeat && <div className={s.pan}>
            <button aria-label="Look left" onClick={() => setPan(pan-.23)}><ArrowLeft size={16}/></button>
            <button onClick={() => setPan(0)}><RotateCcw size={15}/> Centre</button>
            <button aria-label="Look right" onClick={() => setPan(pan+.23)}><ArrowRight size={16}/></button>
          </div>}
          <div ref={seatsRef} className={s.scroll} data-return={returning} onAnimationEnd={() => setReturning(false)} data-list={list && !inside}>
            {list && !inside ? show.seats.map(p => <button key={p.id} data-id={p.id} className={s.listing} aria-disabled={busy || stale || p.status !== 'available'}
              aria-pressed={ids.has(p.id)} onClick={() => select(p)}>
              <strong>{p.section} · Row {p.row} · {p.label}</strong><small>{kind(p)} · {p.sightline}</small>
              <span>{mine?.ids.includes(p.id) ? 'Held by you · '+money(p.priceMinor) : p.status === 'available' ? money(p.priceMinor) : p.status}</span>
            </button>) : <div className={s.plan} style={inside ? undefined : {minWidth:size.width,minHeight:size.height}}>
              {!inside && <div className={s.screen} style={{left:room.screenCenterXmm/room.widthMm*100+'%', width:room.screenWidthMm/room.widthMm*100+'%'}}>Screen</div>}
              {show.seats.map(p => {
                const style = { left:p.xMm/room.widthMm*100+'%', top:p.zMm/room.depthMm*100+'%' }
                if (inside) return <span key={p.id} style={style} className={s.mini} data-blocked={p.status === 'blocked'} aria-hidden="true" data-picked={ids.has(p.id)} />
                return <button key={p.id} type="button" className={s.seat} data-id={p.id} style={style} data-available={p.status === 'available'} data-blocked={p.status === 'blocked'}
                  data-owned={mine?.ids.includes(p.id)} data-suggested={target.some(t => t.id === p.id)} aria-pressed={ids.has(p.id)} disabled={busy || stale || p.status !== 'available'}
                  aria-label={p.section+', row '+p.row+', '+p.label+', '+kind(p)+', '+(mine?.ids.includes(p.id) ? 'held by you' : p.status)+', '+(p.sellable ? money(p.priceMinor) : 'not for sale')+', '+p.sightline}
                  onPointerEnter={() => setPointer(p.id)} onPointerLeave={() => setPointer(undefined)} onFocus={() => setPointer(p.id)} onBlur={() => setPointer(undefined)} onClick={() => select(p)}>
                  {pointerId === p.id && <span className={s.tooltip} style={{transform:p.xMm < room.widthMm*.22 ? 'translateX(-10%)' : p.xMm > room.widthMm*.78 ? 'translateX(-90%)' : undefined}} aria-hidden="true">{p.label} · {p.status === 'available' ? money(p.priceMinor) : p.status}</span>}
                  {p.status === 'blocked' ? '×' : ids.has(p.id) ? '✓' : p.kind === 'wheelchair_space' ? '♿' : p.kind === 'companion' ? 'C' : p.kind === 'transfer' ? 'T' : p.obstruction ? '!' : ''}
                </button>
              })}
            </div>}
          </div>
          {!inside && !list && <div className={s.legend}>{pointer ? <span>{pointer.label} · {kind(pointer)} · {pointer.status === 'available' ? money(pointer.priceMinor) : pointer.status} {pointer.obstruction}</span> :  '□ Available   ▪ Held / excluded   × Blocked   ✓ Selected   ·   C Companion   T Transfer   ! Restricted'}</div>}
        </div>
        <footer className={s.dock}>
          {banner}
          {inside && eyeSeat && <><div className={s.eyes}>{picked.map(p => <button key={p.id} aria-pressed={eyeSeat.id === p.id} onClick={() => { setAngle(0); setViewId(p.id) }}>{p.label}</button>)}</div>
            <small aria-live="polite">Illustration · {eyeSeat.label} · {eyeSeat.sightline}</small></>}
          {message && <p role="alert">{message}</p>}
          {!inside && picked.some(p => p.obstruction) && <small role="status">Restricted view: {picked.filter(p => p.obstruction).map(p => p.label + ' · ' + p.obstruction).join('; ')}</small>}
          {individual && !contiguous(picked) && <small>Individual selection · not seated together</small>}
          <div className={s.summary} aria-live="polite"><strong>{selection || 'Select your seats'}</strong><span>{picked.length} / {quantity} · {money(total)}</span></div>
          <div className={s.controls}>
            <button ref={switchRef} className={s.pill} disabled={!eyeSeat || busy} onClick={toggleView}>{inside ? <Grid2X2 size={16}/> : <Eye size={16}/>}{inside ? 'Seats' : 'Preview'}</button>
            {stale ? <a href={'?show='+encodeURIComponent(show.id)} className={s.cta}>Reload seats</a> :
              <button className={s.cta} disabled={!complete || busy} onClick={check}>{busy ? 'Checking…' : 'Review seats · '+money(total)}</button>}
          </div>
        </footer>
      </>}
    </div>
  </main>
}
