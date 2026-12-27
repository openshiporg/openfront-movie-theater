import { createHash } from 'node:crypto'
import { z } from 'zod'
import { sameRun } from '../../cinema/seating'

const name = z.string().trim().min(1).max(120)
const mm = z.number().int().positive().max(150000)
const code = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(64)
const instant = z.string().datetime({ offset: true }).transform(s => new Date(s))
const room = z.object({ widthMm: mm, heightMm: mm, depthMm: mm, screenCenterXmm: mm,
  screenWidthMm: mm, screenBottomMm: mm, screenHeightMm: mm }).strict()
const position = z.object({
  section: name, row: name, label: name, segment: name, ordinal: z.number().int().min(0).max(10000),
  xMm: mm, zMm: mm, elevationMm: z.number().int().nonnegative().max(50000), eyeOffsetMm: mm,
  seatWidthMm: mm, seatDepthMm: mm, kind: z.enum(['standard','premium','wheelchair_space','transfer','companion']),
  obstruction: z.string().trim().max(250), sellable: z.boolean(), spaceLabel: name.nullable(),
}).strict()
export const layoutInput = z.object({ room, positions: z.array(position).min(1).max(800) }).strict()
export const publication = z.object({
  cinema: z.object({ slug: code, name, timezone: name, currency: z.string().regex(/^[A-Z]{3}$/) }).strict(),
  auditorium: z.object({ code, name }).strict(), layoutVersion: z.number().int().positive().max(100000),
  layout: layoutInput,
  film: z.object({ slug: code, title: name, synopsis: z.string().trim().min(1).max(3000), rating: name }).strict(),
  presentation: z.object({ code, format: name, language: name, captions: z.boolean(), subtitleLanguage: z.string().trim().max(120), audioDescription: z.boolean(), runtimeMinutes: z.number().int().min(1).max(720) }).strict(),
  startsAt: instant, salesOpenAt: instant, salesCloseAt: instant, preparationMinutes: z.number().int().min(0).max(240),
  turnaroundMinutes: z.number().int().min(1).max(240),
  prices: z.array(z.object({ label: name, priceMinor: z.number().int().min(0).max(10000000) }).strict()).min(1).max(800),
}).strict()

export function geometryHash(layout: z.infer<typeof layoutInput>) {
  const { room: r, positions } = layout
  if (r.screenWidthMm / 2 > Math.min(r.screenCenterXmm, r.widthMm - r.screenCenterXmm) ||
      r.screenBottomMm + r.screenHeightMm > r.heightMm) throw Error('Screen outside room')
  const labels = new Map(positions.map(p => [p.label, p]))
  if (labels.size !== positions.length || !positions.some(p => p.sellable)) throw Error('Invalid seat labels or capacity')
  for (const [i, p] of positions.entries()) {
    // Surveyed plan envelopes include operating space (e.g. extended recliners).
    // Conservative supported scene bounds, not a jurisdictional compliance claim.
    const wheel = p.kind === 'wheelchair_space'
    if (p.seatWidthMm < (wheel ? 900 : p.kind === 'transfer' ? 500 : 400) || p.seatWidthMm > 2500 ||
        p.seatDepthMm < (wheel ? 1200 : 500) || p.seatDepthMm > 3000 ||
        p.eyeOffsetMm < 500 || p.eyeOffsetMm > 2200) throw Error('Unsupported seat footprint or eye height')
    if (p.zMm - p.seatDepthMm/2 < 300 || p.zMm + p.seatDepthMm/2 > r.depthMm ||
        p.xMm - p.seatWidthMm / 2 < 0 || p.xMm + p.seatWidthMm / 2 > r.widthMm || p.zMm >= r.depthMm ||
        p.elevationMm + p.eyeOffsetMm >= r.heightMm) throw Error('Seat outside room')
    for (const other of positions.slice(0, i)) {
      const longitudinalGap = Math.abs(other.zMm-p.zMm) - (other.seatDepthMm+p.seatDepthMm)/2
      const lateralGap = Math.abs(other.xMm-p.xMm) - (other.seatWidthMm+p.seatWidthMm)/2
      if (lateralGap < 0 && longitudinalGap < 200) throw Error('Overlapping positions or insufficient row clearance')
      if (sameRun(p, other) && (p.zMm !== other.zMm || p.elevationMm !== other.elevationMm ||
          (p.ordinal - other.ordinal) * (p.xMm - other.xMm) <= 0)) throw Error('Invalid physical sequence')
    }
    const predecessor = positions.find(q => sameRun(q,p) && q.ordinal === p.ordinal - 1)
    if (predecessor && p.xMm - predecessor.xMm > (p.seatWidthMm + predecessor.seatWidthMm) / 2 + 300) {
      throw Error('Split the segment at a physical gap')
    }
    if (p.kind === 'companion') {
      const space = p.spaceLabel && labels.get(p.spaceLabel)
      if (!space || space.kind !== 'wheelchair_space' || !sameRun(p, space) || (p.sellable && !space.sellable) ||
          Math.abs(space.ordinal - p.ordinal) !== 1) throw Error('Companion requires an adjacent space')
    } else if (p.spaceLabel !== null) throw Error('Only a companion may point to a space')
  }
  return createHash('sha256').update(JSON.stringify([r, [...positions].sort((a,b) => a.label < b.label ? -1 : 1)])).digest('hex')
}

// A screening owns its one-category price book. Structural exclusions have no price entry.
export function screeningPrices(cinema: string, currency: string, geometry: string,
  positions: {label: string; sellable: boolean}[], entries: {label: string; priceMinor: number}[]) {
  if (!Intl.supportedValuesOf('currency').includes(currency)) throw Error('Unsupported currency')
  const prices = new Map(entries.map(p => [p.label,p.priceMinor]))
  const offered = positions.filter(p => p.sellable)
  if (prices.size !== entries.length || prices.size !== offered.length || offered.some(p => !prices.has(p.label)) ||
      entries.some(p => !Number.isSafeInteger(p.priceMinor) || p.priceMinor < 0 || p.priceMinor > 10000000)) {
    throw Error('Each sellable position needs exactly one inclusive price')
  }
  const ordered = [...prices].sort(([a],[b]) => a < b ? -1 : 1)
  const priceHash = createHash('sha256').update(JSON.stringify([cinema,currency,geometry,ordered])).digest('hex')
  return { prices, priceHash }
}

export function parsePublication(raw: string) {
  if (raw.length > 500000) throw Error('Programme too large')
  const data = publication.parse(JSON.parse(raw))
  new Intl.DateTimeFormat('en', { timeZone: data.cinema.timezone }).format(data.startsAt)
  if (data.salesOpenAt >= data.salesCloseAt || data.salesCloseAt > data.startsAt) throw Error('Invalid sales window')
  const hash = geometryHash(data.layout)
  const { prices, priceHash } = screeningPrices(data.cinema.slug,data.cinema.currency,hash,data.layout.positions,data.prices)
  const endsAt = new Date(+data.startsAt + data.presentation.runtimeMinutes * 60000)
  const occupiedFrom = new Date(+data.startsAt - data.preparationMinutes * 60000)
  const occupiedUntil = new Date(+endsAt + data.turnaroundMinutes * 60000)
  return { data, hash, prices, priceHash, endsAt, occupiedFrom, occupiedUntil }
}
