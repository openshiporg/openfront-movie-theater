import Link from 'next/link'
import { programme } from '@/features/storefront/programme'
import { keystoneClient } from '@/features/dashboard/lib/keystoneClient'
import SeatDesk from '@/features/dashboard/seat-operations/SeatDesk'
import { fields, type Desk } from '@/features/dashboard/seat-operations/contract'

export const dynamic = 'force-dynamic'
export default async function SeatOperationsPage({searchParams}:{searchParams:Promise<{show?:string|string[]}>}) {
  const {show} = await searchParams
  let shows: Awaited<ReturnType<typeof programme>> | null = null
  try { shows = await programme() } catch { /* Render a scoped retry below. */ }
  const selected = typeof show === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(show) ? show : null
  const retry = selected ? '?show='+encodeURIComponent(selected) : '/dashboard/seat-operations'
  // A desk lookup can expire holds. Never run it after programme failure.
  const desk = shows !== null && selected ? await keystoneClient<{seatOperations:Desk}>(
    'query SeatDesk($id:ID!){seatOperations(screeningId:$id){'+fields+'}}',{id:selected}).catch(() => null) : null
  const current = desk?.success && desk.data?.seatOperations?.screeningId === selected ? desk.data.seatOperations : null
  return <main className="mx-auto max-w-4xl p-6 space-y-5">
    <Link href="/dashboard" className="underline">Dashboard</Link>
    <h1 className="text-2xl font-semibold">Seat operations</h1>
    {shows === null ? <p role="alert">Programme unavailable. <a className="underline" href={retry}>Retry programme</a></p>
      : !shows.length ? <p role="status">No upcoming screenings.</p>
      : <form className="flex gap-3 flex-wrap" action="/dashboard/seat-operations">
      <select key={selected ?? ''} aria-label="Screening" className="border rounded p-2 max-w-full bg-background" name="show" defaultValue={selected ?? ''} required>
        <option value="">Choose a screening</option>
        {shows.map(s=><option key={s.id} value={s.id}>{s.when} · {s.title} · {s.cinema} · {s.auditorium} · {s.format}</option>)}
      </select>
      <button className="rounded border px-4 py-2">Load seats</button>
    </form>}
    {current ? <SeatDesk key={selected+':'+current.revision+':'+(current.pendingKey ?? '')} initial={current}/> : shows !== null && selected ? <p role="alert">Seat operations unavailable. Check your assigned cinema and box-office permissions. <a className="underline" href={retry}>Retry seat operations</a></p> : null}
  </main>
}
