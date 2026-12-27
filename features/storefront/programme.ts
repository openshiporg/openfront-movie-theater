import 'server-only'
import { checkInventory, type BlockRead } from '@/features/keystone/lib/seatHolds'
import { keystoneContext } from '@/features/keystone/context'
import { geometryHash, layoutInput, screeningPrices } from '@/features/keystone/lib/cinemaLayout'
import { validParty, sightlines, type Show, type Seat, type PartyMode } from '@/features/cinema/seating'

import type { Prisma } from '@prisma/client'
const db = keystoneContext.prisma
const publicFields = {
  id: true, publishedById: true, startsAt: true, salesOpenAt: true, salesCloseAt: true, inventoryRevision: true,
  cinema: { select: { id: true, slug: true, name: true, timezone: true, currency: true } },
  auditorium: { select: { id: true, name: true, cinemaId: true } },
  presentation: { select: { format: true, language: true, captions: true, subtitleLanguage: true, audioDescription: true, runtimeMinutes: true,
    film: { select: { slug: true, title: true, synopsis: true, rating: true } } } },
} as const

export async function programme() {
  const now = new Date()
  const shows = await db.screening.findMany({ where: { status: 'published', startsAt: { gt: now } },
    select: publicFields, orderBy: [{ startsAt: 'asc' }, { id: 'asc' }], take: 120 })
  return shows.flatMap(s => {
    const film = s.presentation?.film
    if (!s.publishedById || !film || !s.presentation || !s.cinema || !s.auditorium || s.auditorium.cinemaId !== s.cinema.id) return []
    return [{ id: s.id, slug: film.slug, title: film.title, synopsis: film.synopsis, rating: film.rating,
      format: s.presentation.format, language: s.presentation.language, runtime: s.presentation.runtimeMinutes,
      captions: s.presentation.captions, subtitleLanguage: s.presentation.subtitleLanguage, audioDescription: s.presentation.audioDescription,
      cinema: s.cinema.name, auditorium: s.auditorium.name,
      when: localTime(s.startsAt, s.cinema.timezone), open: now >= s.salesOpenAt && now < s.salesCloseAt,
      state: now < s.salesOpenAt ? 'Coming soon' : now >= s.salesCloseAt ? 'Sales closed' : 'Choose seats' }]
  })
}
function localTime(at: Date, timeZone: string) {
  return new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' }).format(at)
}

// Bounded read, no guest credentials or staff fields. Never trust a map sent by the browser.
export async function screening(id: string): Promise<Show | null> {
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id)) return null
  return db.$transaction(tx => readShow(tx,id,new Date()), { isolationLevel: 'RepeatableRead' }).catch(() => {
    console.error('Screening projection failed; check inventory and published layout integrity')
    return null
  })
}

export async function readShow(tx: Prisma.TransactionClient, id: string, now: Date, history?:BlockRead): Promise<Show | null> {
    const s = await tx.screening.findFirst({ where: { id, status: 'published', salesOpenAt: { lte: now }, salesCloseAt: { gt: now } },
      select: { ...publicFields, layout: true, priceCurrency: true, priceHash: true } })
    if (!s?.publishedById || !s.layout || !s.presentation?.film || !s.cinema || !s.auditorium || s.layout.auditoriumId !== s.auditorium.id || s.auditorium.cinemaId !== s.cinema.id) return null
    const layout = s.layout
    const room = { widthMm: layout.widthMm, heightMm: layout.heightMm, depthMm: layout.depthMm, screenCenterXmm: layout.screenCenterXmm,
      screenWidthMm: layout.screenWidthMm, screenBottomMm: layout.screenBottomMm, screenHeightMm: layout.screenHeightMm }
    const rows = await tx.screeningSeat.findMany({ where: { screeningId: id }, take: 801,
      select: { id: true, layoutSeatId: true, status: true, activeHoldId: true, activeBlockId: true, priceMinor: true, layoutSeat: { include: { space: { select: { id: true, label: true, layoutId: true } } } } } })
    if (!rows.length || rows.length > 800 || new Set(rows.map(row => row.id)).size !== rows.length || rows.length !== await tx.layoutSeat.count({ where: { layoutId: layout.id } })) return null
    const positions = rows.map(({layoutSeat: p, layoutSeatId}) => {
      if (!p || !layoutSeatId || p.id !== layoutSeatId || p.layoutId !== layout.id ||
          p.spaceId !== (p.space?.id ?? null) || (p.space && p.space.layoutId !== layout.id)) throw Error('Layout mismatch')
      return { label: p.label, section: p.section, row: p.row, segment: p.segment, ordinal: p.ordinal,
        xMm: p.xMm, zMm: p.zMm, elevationMm: p.elevationMm, eyeOffsetMm: p.eyeOffsetMm, seatWidthMm: p.seatWidthMm, seatDepthMm: p.seatDepthMm,
        kind: p.kind, obstruction: p.obstruction, sellable: p.sellable, spaceLabel: p.space?.label ?? null }
    })
    const validated = layoutInput.parse({ room, positions })
    if (geometryHash(validated) !== layout.geometryHash) throw Error('Layout changed')
    const descriptions = sightlines(room, validated.positions)
    const entries = rows.flatMap(({priceMinor}, i) => validated.positions[i].sellable ? [{ label: validated.positions[i].label, priceMinor }] : [])
    if (s.priceCurrency !== s.cinema.currency || screeningPrices(s.cinema.slug,s.priceCurrency,layout.geometryHash,validated.positions,entries).priceHash !== s.priceHash) return null
    await checkInventory(tx,id,rows,history)
    const seats: Seat[] = rows.map(({id, status, priceMinor}, i) => {
      if (status !== 'available' && status !== 'excluded' && status !== 'held' && status !== 'blocked') throw Error('Unknown inventory state')
      if ((status !== 'excluded') !== validated.positions[i].sellable || (status === 'excluded' && priceMinor !== 0)) throw Error('Invalid seat exclusion')
      return { ...validated.positions[i], id, priceMinor, status, sightline: descriptions[i] }
    })
    seats.sort((a,b) => a.zMm - b.zMm || a.section.localeCompare(b.section) || a.row.localeCompare(b.row) || a.segment.localeCompare(b.segment) || a.ordinal - b.ordinal)
    return { id, room, seats, cinema: s.cinema.name, auditorium: s.auditorium.name, currency: s.priceCurrency,
      title: s.presentation.film.title, film: s.presentation.film.slug, synopsis: s.presentation.film.synopsis, rating: s.presentation.film.rating,
      format: s.presentation.format, language: s.presentation.language, runtime: s.presentation.runtimeMinutes,
      captions: s.presentation.captions, subtitleLanguage: s.presentation.subtitleLanguage, audioDescription: s.presentation.audioDescription,
      startsAt: s.startsAt.toISOString(), when: localTime(s.startsAt, s.cinema.timezone), revision: s.inventoryRevision,
      salesCloseMs: s.salesCloseAt.getTime(), layoutVersion: layout.version, geometryHash: layout.geometryHash }
}

export async function checkSelection(showId: string, revision: number, version: number, hash: string, ids: string[], mode: PartyMode) {
  if (mode !== 'individual' && mode !== 'together') return null
  if (!Array.isArray(ids) || !ids.length || ids.length > 8 || ids.some(id => typeof id !== 'string' || id.length > 80)) return null
  const current = await screening(showId)
  if (!current || current.revision !== revision || current.layoutVersion !== version || current.geometryHash !== hash) return null
  return reviewLines(current,ids,mode)
}

export function reviewLines(current:Show,ids:string[],mode:PartyMode) {
  const lines = current.seats.filter(s => ids.includes(s.id))
  if (!validParty(lines, ids.length, mode)) return null
  return { mode, lines: lines.map(s => ({ id: s.id, label: s.label, amount: s.priceMinor, section: s.section, row: s.row,
    kind: s.kind, spaceLabel: s.spaceLabel, obstruction: s.obstruction })), currency: current.currency }
}
