import Link from 'next/link'
import { programme } from '@/features/storefront/programme'
import { keystoneClient } from '@/features/dashboard/lib/keystoneClient'
import SeatDesk from '@/features/dashboard/seat-operations/SeatDesk'
import { fields, type Desk } from '@/features/dashboard/seat-operations/contract'

export const dynamic = 'force-dynamic'
export default async function SeatOperationsPage({searchParams}:{searchParams:Promise<{show?:string}>}) {
  const {show} = await searchParams
  const shows = await programme()
  const selected = show && /^[a-zA-Z0-9_-]{1,80}$/.test(show) ? show : null
  const desk = selected ? await keystoneClient<{seatOperations:Desk}>(
    'query SeatDesk($id:ID!){seatOperations(screeningId:$id){'+fields+'}}',{id:selected}) : null
  return <main className="mx-auto max-w-4xl p-6 space-y-5">
    <Link href="/dashboard" className="underline">Dashboard</Link>
    <h1 className="text-2xl font-semibold">Seat operations</h1>
    <form className="flex gap-3 flex-wrap" action="/dashboard/seat-operations">
      <select aria-label="Screening" className="border rounded p-2 max-w-full bg-background" name="show" defaultValue={selected ?? ''} required>
        <option value="">Choose a screening</option>
        {shows.map(s=><option key={s.id} value={s.id}>{s.when} · {s.title} · {s.cinema} · {s.auditorium} · {s.format}</option>)}
      </select>
      <button className="rounded border px-4 py-2">Load seats</button>
    </form>
    {desk?.success ? <SeatDesk key={selected+':'+desk.data.seatOperations.revision+':'+(desk.data.seatOperations.pendingKey ?? '')} initial={desk.data.seatOperations}/> : selected ? <p role="alert">Seat operations unavailable. Check your assigned cinema and box-office permissions.</p> : null}
  </main>
}
