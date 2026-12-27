'use client'
import { useEffect, useRef, useState } from 'react'
import { change, prepare, settle } from './change'
import type { Change, Desk } from './contract'
import styles from './seat-desk.module.css'

async function bounded(action:Promise<Desk|null>) {
  let timer:ReturnType<typeof setTimeout> | undefined
  try {
    const result = await Promise.race([action,new Promise<never>((_,reject)=>{
      timer=setTimeout(()=>reject(Error('Staff operation timed out')),25000)
    })])
    if (!result) throw Error('Unverified response')
    return result
  } finally { clearTimeout(timer) }
}

function describe(p:Desk['seats'][number]) {
  return [p.section,p.row,p.label,p.kind.replaceAll('_',' '),p.status].join(' · ')
}

// Every typed word must start a word of the visible position text or its block reason.
function matches(p:Desk['seats'][number],query:string) {
  const words = (describe(p)+' '+(p.reason ?? '')).toLowerCase().split(/\s+/)
  return query.toLowerCase().split(/\s+/).every(term=>words.some(word=>word.startsWith(term)))
}

export default function SeatDesk({initial}:{initial:Desk}) {
  const [desk,setDesk] = useState(initial)
  const [focus,setFocus] = useState('')
  const [query,setQuery] = useState('')
  const [message,setMessage] = useState('')
  const [busy,setBusy] = useState(false)
  const [unknown,setUnknown] = useState<string|null>(initial.pendingKey)
  const [ready,setReady] = useState(false)
  const marker = 'cinema:staff:'+initial.screeningId
  const mounted = useRef(false)
  useEffect(()=>{
    mounted.current=true
    try {
      const key = sessionStorage.getItem(marker) ?? initial.pendingKey
      if (key !== null && !/^[0-9a-f-]{36}$/i.test(key)) throw Error('Invalid seat request locator')
      setUnknown(key)
      if (key) setMessage('An earlier seat change is unresolved. Check its outcome before relying on these seats.')
      setReady(true)
    } catch { setReady(false); setMessage('Cannot verify previous requests. Restore session storage and reload.') }
    return ()=>{mounted.current=false}
  },[marker,initial.pendingKey])
  const writing = useRef(false)
  const seat = desk.seats.find(p=>p.id===focus)
  const group = desk.seats.filter(p=>seat?.group.includes(p.id))
  const blocking = seat?.status === 'available'
  const eligible = seat && (blocking || seat.status === 'blocked') && group.every(p=>p.status===seat.status)
  const found = desk.seats.filter(p=>matches(p,query))
  // Keep the selected position listed so filtering never changes the selection.
  const listed = desk.seats.filter(p=>p.id===focus || found.includes(p))
  function terminal(next:Desk,key:string) {
    if (next.screeningId !== desk.screeningId || next.cinemaId !== desk.cinemaId || next.commandKey !== key || next.pendingKey === key ||
        !['changed','replayed','retired','conflict'].includes(next.outcome) ||
        (['changed','replayed'].includes(next.outcome) !== !!next.eventId)) throw Error('Unverified settlement')
    const saved=sessionStorage.getItem(marker)
    if (saved !== null && saved !== key) throw Error('Different outstanding change')
    if (saved) sessionStorage.removeItem(marker)
    if (sessionStorage.getItem(marker) !== null) throw Error('Cannot clear marker')
    setDesk(next); setUnknown(next.pendingKey); setFocus('')
    setMessage(next.pendingKey ? 'Another staff change needs resolution.' : next.outcome === 'conflict' ?
      'Inventory changed or unavailable. Request retired. Review the updated seats.' : next.outcome === 'retired' ?
      'Earlier request retired without applying it. It cannot arrive later.' : next.outcome === 'replayed' ?
      'Earlier command recorded. Current seats shown.' : 'Change recorded. Current seats shown.')
  }
  async function resolve(key:string) {
    if (writing.current) return
    writing.current=true; setBusy(true)
    try {
      const result=await bounded(settle(desk.screeningId,key))
      if (result.outcome !== 'replayed' && result.outcome !== 'retired') throw Error('No terminal evidence')
      if (mounted.current) terminal(result,key)
    } catch { setMessage('Outcome still unknown. Verify permissions and resolve again. No change was resubmitted.') }
    finally { writing.current=false; setBusy(false) }
  }
  async function send(input:Change) {
    if (writing.current || unknown || !ready) return
    if (input.reason.length < 3 || input.reason.length > 300) {
      setMessage('Enter a reason of 3–300 characters after trimming spaces.'); return
    }
    if (input.minutes !== null && (!Number.isInteger(input.minutes) || input.minutes<1 || input.minutes>1440)) {
      setMessage('Use 1–1440 whole minutes or leave the duration blank.'); return
    }
    writing.current=true; setBusy(true); setMessage('')
    let dispatched=false
    try {
      const existing=sessionStorage.getItem(marker)
      if (existing) { setUnknown(existing); setMessage('Resolve the earlier change first.'); return }
      const permit=await bounded(prepare(input))
      if (!mounted.current) return
      if (permit.screeningId !== desk.screeningId || permit.cinemaId !== desk.cinemaId) throw Error('Wrong scope')
      if (permit.outcome==='invalidDuration') { setMessage('Choose a duration ending before the screening starts.'); return }
      if (permit.outcome==='pending' && permit.pendingKey) {
        setDesk(permit); setUnknown(permit.pendingKey); setMessage('Resolve the pending staff change first.'); return
      }
      if (permit.outcome!=='prepared' || permit.commandKey!==input.key || permit.pendingKey!==input.key) throw Error('Not prepared')
      if (sessionStorage.getItem(marker)!==null) throw Error('Another pending change')
      sessionStorage.setItem(marker,input.key)
      if (sessionStorage.getItem(marker)!==input.key) throw Error('Locator unavailable')
      dispatched=true; setDesk(permit); setUnknown(input.key)
      const next=await bounded(change(input))
      if (mounted.current) terminal(next,input.key)
    } catch {
      if (dispatched) setMessage('Change not confirmed. Resolve the earlier request; do not rely on a seat snapshot.')
      else { setReady(false); setMessage('Preparation not verified. Reload to check outstanding requests. No inventory change was sent by this form.') }
    } finally { writing.current=false; setBusy(false) }
  }
  return <section className={styles.desk+' space-y-4'}>
    <h2 className="text-lg font-semibold">{desk.title} · revision {desk.revision}</h2>
    <p role="status">{message}</p>
    {!ready && <a className="underline" href={'?show='+encodeURIComponent(desk.screeningId)}>Reload and check requests</a>}
    {ready && unknown && <div className="space-y-2">
      {desk.pendingKey===unknown && <p>Pending: {desk.pendingAction} · {desk.pendingLabels?.join(', ')}. Admission closes {desk.admitBefore}.</p>}
      <p>Resolution checks the recorded outcome or stops the uncommitted request, including one from another shift. It never submits the change again.</p>
      <button disabled={busy} className="border rounded px-4 py-2" onClick={()=>resolve(unknown)}>{busy?'Checking request…':'Resolve previous change'}</button>
    </div>}
    {ready && !unknown && <div>
      <label className="block">Find by section, row, seat, type, status or block reason
        <input className="block border rounded p-2 w-full bg-background" type="search" autoComplete="off" disabled={busy} value={query} onChange={e=>setQuery(e.target.value)}/>
      </label>
      <p className={styles.count} aria-live="polite">{found.length ? found.length+' of '+desk.seats.length+' positions' : 'No positions match'}</p>
    </div>}
    {ready && !unknown && <label className="block">Seat
      <select className="block border rounded p-2 w-full bg-background" disabled={busy || !!unknown} value={focus} onChange={e=>setFocus(e.target.value)}>
        <option value="">Select a position</option>
        {listed.map(p=><option key={p.id} value={p.id}>{describe(p)}</option>)}
      </select>
    </label>}
    {ready && !unknown && seat && <div className="space-y-2">
      <p>Entire affected group: <strong>{group.map(p=>p.label).join(', ')}</strong></p>
      {seat.reason && <p>Current block: {seat.reason} · {seat.expiresAt ? 'until '+seat.expiresAt : 'manual release'}</p>}
      {!eligible && <p>Held, excluded or mixed groups cannot be changed.</p>}
    </div>}
    {ready && !unknown && eligible && <form key={focus} className="space-y-4" onSubmit={e=>{
      e.preventDefault(); if (unknown || busy) return
      const form = new FormData(e.currentTarget)
      void send({screeningId:desk.screeningId,cinemaId:desk.cinemaId,revision:desk.revision,key:crypto.randomUUID(),
        action:blocking?'block':'unblock',reason:String(form.get('reason')??'').trim(),
        minutes:form.get('minutes') ? Number(form.get('minutes')) : null,seats:group.map(p=>p.id),blocks:group.flatMap(p=>p.blockId?[p.blockId]:[])})
    }}>
      <label className="block">Staff reason (required)
        <input className="block border rounded p-2 w-full" name="reason" required minLength={3} maxLength={300} disabled={busy || !!unknown}/>
      </label>
      {blocking && <label className="block">Minutes until expiry (1–1440, before showtime; blank for manual release)
        <input className="block border rounded p-2" type="number" min={1} max={1440} name="minutes" disabled={busy || !!unknown}/>
      </label>}
      <button className="bg-primary text-primary-foreground rounded px-4 py-2" disabled={busy || !!unknown}>{blocking?'Block':'Unblock'} {group.map(p=>p.label).join(', ')}</button>
    </form>}
  </section>
}
