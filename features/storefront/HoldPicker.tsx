'use client'
import { useEffect, useRef, useState } from 'react'
import type { Show } from '../cinema/seating'
import type { CheckoutReview, HoldRequest, HoldView } from '../cinema/hold'
import { holdAction, prepareGuest, prepareHold, recoverHold, pendingHold, reviewOwned, reviewCheckout } from './holdActions'
import SeatPicker from './SeatPicker'
import s from './cinema.module.css'

export type HoldControls = {
  mine: HoldView['mine']; seconds: number; pending: boolean; message:string
  checkout: CheckoutReview|null
  openCheckout: () => Promise<void>
  closeCheckout: () => void
  review: typeof import('./check').reviewSeats
  send: (request:Pick<HoldRequest,'action'|'mode'|'lines'>) => Promise<void>
}

// A timeout never cancels the server transaction or authorizes a second write.
// Reopening must resolve the durable attempt, not just read a seat snapshot.
async function bounded<T>(operation:Promise<T>):Promise<T> {
  let timeout:ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([operation,new Promise<never>((_,reject)=>{
      timeout = setTimeout(()=>reject(Error('Seat session timeout')),25000)
    })])
  } finally { clearTimeout(timeout) }
}

// Polling is read/reconcile only. A lost mutation response never triggers another
// submission. Every explicit command carries a prior hold/version and show revision.
export default function HoldPicker({ show: initial }: {show:Show}) {
  const [view,setView] = useState<HoldView>()
  const [seconds,setSeconds] = useState(0)
  const [pending,setPending] = useState(false)
  const [notice,setNotice] = useState('')
  const [failure,setFailure] = useState('')
  const [checkout,setCheckout] = useState<CheckoutReview|null>(null)
  const reviewing = useRef('')
  const visibility = useRef(0)
  const recheck = useRef<(()=>void)|null>(null)
  const [restoring,setRestoring] = useState(false)
  const exitBarrier = useRef(false)
  const leaveDuringRead = useRef<(()=>void)|null>(null)
  const binding = useRef('')
  const serial = useRef(0)
  const writing = useRef(false)
  const deadline = useRef(0)
  const boot = useRef<Promise<string> | null>(null)
  const previous = useRef<HoldView['mine']>(null)
  const initialId = initial.id
  const marker = 'cinema:pending:'+initialId
  const unresolved = useRef(false)
  const reviewMarker = 'cinema:review:'+initialId
  function closeCheckout() {
    reviewing.current = ''
    setRestoring(false)
    setCheckout(null)
    try {
      sessionStorage.removeItem(reviewMarker)
      if (sessionStorage.getItem(reviewMarker) !== null) throw Error('Review locator retained')
    } catch { setNotice('Could not clear this review. Reload to check your hold.') }
  }
  function exitCheckout() {
    if (!reviewing.current || reviewing.current !== checkout?.reviewId || exitBarrier.current) return
    closeCheckout()
    leaveDuringRead.current?.()
  }
  async function verifyReview(current:HoldView, key:string, ticket:number) {
    const epoch = visibility.current
    const start = performance.now()
    const {mine,show} = current
    if (mine?.reviewId !== key || current.result === 'restricted') {
      closeCheckout()
      setNotice('Checkout review ended. Your session, seats, price or time may have changed. Check your hold again.')
      return
    }
    const quote = await bounded(reviewCheckout(initialId,binding.current,key)).catch(error=>{
      if (ticket !== serial.current || reviewing.current !== key || epoch !== visibility.current) return null
      throw error
    })
    if (ticket !== serial.current || reviewing.current !== key || epoch !== visibility.current || document.hidden) return
    const until = quote ? start + quote.expires - quote.now : 0
    const seats = show.seats.filter(p=>mine.ids.includes(p.id))
    if (sessionStorage.getItem(reviewMarker) !== key || sessionStorage.getItem(marker) !== null) throw Error('Review session changed')
    if (!quote || quote.screeningId !== initialId || quote.reviewId !== key || quote.mode !== mine.mode ||
        quote.expires !== mine.expires || !Number.isSafeInteger(quote.now) || !(until > performance.now()) || quote.currency !== show.currency ||
        quote.lines.length !== mine.ids.length || seats.length !== mine.ids.length ||
        seats.some((p,i)=>{
          const line = quote.lines[i]
          return line.id !== p.id || line.amountMinor !== p.priceMinor || line.label !== p.label || line.kind !== p.kind ||
            line.section !== p.section || line.row !== p.row || line.companionFor !== p.spaceLabel || line.obstruction !== p.obstruction
        }) ||
        quote.totalMinor !== seats.reduce((sum,p)=>sum+p.priceMinor,0)) {
      // This review read is newer than the map. Never fall back to claiming
      // ownership from that earlier snapshot after the server refused it.
      closeCheckout()
      unresolved.current = true
      setFailure('Checkout review ended. Reload to check your seats, price and remaining time.')
      return
    }
    setRestoring(false)
    if (!current.settlement) setNotice('')
    deadline.current = until
    setSeconds(Math.max(0,Math.ceil((until-performance.now())/1000)))
    setCheckout(quote)
  }
  async function openCheckout() {
    if (!view?.mine || exitBarrier.current || reviewing.current || writing.current || unresolved.current || failure || !seconds || performance.now() >= deadline.current) return
    const key = view.mine.reviewId
    const ticket = ++serial.current
    writing.current = true; setPending(true)
    try {
      if (sessionStorage.getItem(marker) !== null) throw Error('Pending hold')
      sessionStorage.setItem(reviewMarker,key)
      if (sessionStorage.getItem(reviewMarker) !== key) throw Error('Missing review locator')
      reviewing.current = key
      await verifyReview(view,key,ticket)
    } catch {
      if (ticket === serial.current) {
        unresolved.current = true
        setFailure('Could not verify checkout. Reload in the original session to recheck your hold. No payment was started.')
      }
    } finally {
      writing.current = false; setPending(false)
      const retry = recheck.current; recheck.current = null; retry?.()
    }
  }
  function clearMarker(key:string, next:HoldView|null) {
    const settled = next?.settlement
    if (!settled || settled.key !== key || (settled.outcome !== 'committed' && settled.outcome !== 'fenced')) {
      throw Error('Unsettled command')
    }
    if (sessionStorage.getItem(marker) !== key) throw Error('Seat command changed')
    sessionStorage.removeItem(marker)
    if (sessionStorage.getItem(marker) !== null) throw Error('Seat command not cleared')
  }
  function accept(next:HoldView|null, start:number) {
    if (!next) { unresolved.current = true; setFailure('This screening is unavailable.'); return }
    const prior = previous.current
    previous.current = next.mine
    deadline.current = next.mine ? start + next.mine.expires-next.now : 0
    setSeconds(Math.max(0,Math.ceil((deadline.current-performance.now())/1000)))
    setView(next)
    if (next.result === 'restricted') setFailure('Your selection is locked. Contact the cinema before making changes.')
    else if (next.result === 'limit') setNotice('Hold limit reached. You can still release a hold. New holds and swaps stop after 24 changes for this screening, including extensions and releases. Time and capacity limits also apply.')
    else if (next.result === 'current' && next.settlement) setNotice(next.settlement.outcome === 'committed'
      ? 'Your earlier change was recorded. Current availability is shown.'
      : 'Your earlier change did not take effect and cannot arrive later. Current availability is shown.')
    else if (next.result === 'conflict') setNotice('Availability or your hold changed. Check the current seats again.')
    else if (next.result === 'replayed') setNotice('Current seats checked. No repeat change was made.')
    else if (next.result === 'changed') setNotice(next.mine ? 'Temporary hold only. No tickets issued.' : 'Hold released.')
    else if (prior && !next.mine) setNotice('Your previous hold has ended. Check availability before selecting again.')
    else if (next.mine && prior?.id !== next.mine.id) setNotice('Your temporary hold was recovered.')
  }
  useEffect(() => {
    let alive = true, reading = false, entering = true
    const read = async () => {
      if (reading || writing.current || unresolved.current || !alive) return
      reading = true
      const ticket = ++serial.current
      const exiting = exitBarrier.current
      const epoch = visibility.current
      try {
        if (!binding.current) {
          // Serialize first-cookie preparation across same-origin tabs where
          // Web Locks are available. Strict-mode remounts share one request.
          boot.current ??= typeof navigator !== 'undefined' && navigator.locks
            ? Promise.resolve(navigator.locks.request('cinema-guest',()=>prepareGuest())) : prepareGuest()
          const proof = await bounded(boot.current)
          if (!alive) return
          binding.current = proof
        }
        const start = performance.now()
        // First entry is an explicit recovery barrier. A tab with a saved key
        // only resolves that key. Otherwise settle the guest's single open slot.
        let key = entering ? sessionStorage.getItem(marker) : null
        if (entering && key === null) {
          key = await bounded(pendingHold(initialId,binding.current))
          if (!alive || ticket !== serial.current) return
          if (key !== null) {
            if (sessionStorage.getItem(marker) !== null) throw Error('Seat command changed')
            sessionStorage.setItem(marker,key)
            if (sessionStorage.getItem(marker) !== key) throw Error('Locator lost')
          }
        }
        const next = key !== null ? await bounded(recoverHold(initialId,binding.current,key))
          : await bounded(holdAction(initialId,binding.current,undefined,exiting))
        if (!alive || ticket !== serial.current) return
        if (exiting) {
          if (sessionStorage.getItem(marker) !== null || sessionStorage.getItem(reviewMarker) !== null ||
              !next || next.show.id !== initialId || (next.result !== 'current' && next.result !== 'restricted')) {
            throw Error('Unverified seat ownership')
          }
          if (document.hidden || epoch !== visibility.current) return
          if (next.mine && !(start + next.mine.expires - next.now > performance.now())) throw Error('Expired seat snapshot')
          exitBarrier.current = false
          setRestoring(false)
        }
        if (key !== null) clearMarker(key,next)
        if (entering) {
          reviewing.current = sessionStorage.getItem(reviewMarker) ?? ''
          if (reviewing.current) setRestoring(true)
        }
        entering = false
        accept(next,start)
        if (next && reviewing.current) await verifyReview(next,reviewing.current,ticket)
      } catch {
        if (alive && ticket === serial.current) {
          unresolved.current = true
          if (exiting) setFailure('Seat ownership is unknown. Reload in the original session to verify your hold before making changes.')
          else if (reviewing.current) setFailure('Checkout could not be verified. Reload in the original session to check your hold. No payment was started.')
          else setFailure('Cannot verify your previous seat request. Its result is unknown. Reload in the original session to settle it before making changes.')
        }
      } finally {
        reading = false
        if (alive && !writing.current && recheck.current) {
          recheck.current = null
          void read()
        }
      }
    }
    // Closing a review prevents it reopening; it does not validate the map
    // fetched before that review. Quarantine the map until the outstanding
    // read drains and a new bound read returns, even after a late success.
    leaveDuringRead.current = () => {
      if (!alive || !reading) return
      serial.current++
      exitBarrier.current = true
      deadline.current = 0
      setSeconds(0); setRestoring(true)
      recheck.current = () => { void read() }
    }
    void read()
    const poll = setInterval(() => { if (!document.hidden) void read() },15000)
    const tick = setInterval(() => {
      if (!deadline.current) return
      const remaining = Math.max(0,Math.ceil((deadline.current-performance.now())/1000))
      setSeconds(remaining)
      if (!remaining) { deadline.current = 0; setCheckout(null); void read() }
    },1000)
    const resume = () => {
      visibility.current++
      if (reviewing.current) { setCheckout(null); setRestoring(true) }
      if (document.hidden) return
      if ((reviewing.current || exitBarrier.current) && (reading || writing.current)) recheck.current = () => { void read() }
      if (previous.current) { deadline.current = 0; setSeconds(0) }
      void read()
    }
    document.addEventListener('visibilitychange',resume)
    window.addEventListener('pageshow',resume)
    return () => {
      alive = false; leaveDuringRead.current = null; recheck.current = null; serial.current++; clearInterval(poll); clearInterval(tick)
      document.removeEventListener('visibilitychange',resume); window.removeEventListener('pageshow',resume)
    }
  },[initialId,marker,reviewMarker])

  async function send(intent:Pick<HoldRequest,'action'|'mode'|'lines'>) {
    if (!view || exitBarrier.current || reviewing.current || writing.current || unresolved.current || failure || (view.mine && (!seconds || performance.now() >= deadline.current))) return
    const {show,mine} = view
    writing.current = true; setPending(true)
    const ticket = ++serial.current
    const start = performance.now()
    try {
      if (sessionStorage.getItem(marker) !== null) throw Error('Unresolved hold change')
      const command:HoldRequest = {...intent,key:crypto.randomUUID(),revision:show.revision,
        layoutVersion:show.layoutVersion,hash:show.geometryHash,currency:show.currency,
        prior:mine ? {id:mine.id,version:mine.version} : null}
      const permit = await bounded(prepareHold(show.id,binding.current,command))
      if (ticket !== serial.current) return
      if (!permit || permit.key !== command.key) throw Error('Admission unavailable')
      if (sessionStorage.getItem(marker) !== null) throw Error('Another request needs resolution')
      // No inventory mutation may be dispatched until its locator survives a
      // storage round-trip. Never store a guest credential, payload or success.
      sessionStorage.setItem(marker,command.key)
      if (sessionStorage.getItem(marker) !== command.key) throw Error('Locator lost')
      const next = await bounded(holdAction(show.id,binding.current,command))
      if (ticket !== serial.current) return
      clearMarker(command.key,next)
      accept(next,start)
    } catch {
      if (ticket === serial.current) {
        unresolved.current = true
        setFailure('The hold result is unknown. Reload to resolve the previous request. Nothing will be resubmitted.')
      }
    } finally { writing.current = false; setPending(false) }
  }
  if (failure || !view || restoring) return <main className={s.stage}><section className={s.programme}>
    <h1>{initial.title}</h1><p role="status">{failure || (restoring ? 'Checking your held seats and total…' : 'Resolving previous requests and checking availability…')}</p>
    <a className={s.cta} href={'?show='+encodeURIComponent(initialId)}>Reload seats</a> <a className={s.pill} href="/">Films</a>
  </section></main>
  // Keep the camera and selected IDs mounted on extension. Replacements have
  // a new hold ID and restore only the committed membership.
  return <SeatPicker key={view.mine?.id ?? 'open'} show={view.show}
    controls={{mine:view.mine,seconds,pending,message:notice,send,openCheckout,closeCheckout:exitCheckout,
      checkout:seconds && checkout?.reviewId === view.mine?.reviewId ? checkout : null,review:(...args)=>bounded(reviewOwned(binding.current,...args))}} />
}
