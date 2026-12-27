// Shared by publication, map, price review and the auditorium camera. All distances in mm.
export type Room = {
  widthMm: number; heightMm: number; depthMm: number; screenCenterXmm: number
  screenWidthMm: number; screenBottomMm: number; screenHeightMm: number
}
export type Position = {
  label: string; section: string; row: string; segment: string; ordinal: number
  xMm: number; zMm: number; elevationMm: number; eyeOffsetMm: number; seatWidthMm: number; seatDepthMm: number
  kind: 'standard' | 'premium' | 'wheelchair_space' | 'companion' | 'transfer'
  obstruction: string; sellable: boolean; spaceLabel: string | null
}
export type Seat = Position & {
  id: string; priceMinor: number; sightline: string; status: 'available' | 'held' | 'sold' | 'blocked' | 'excluded'
}
export type Show = {
  id: string; title: string; film: string; synopsis: string; rating: string; cinema: string; auditorium: string
  format: string; language: string; captions: boolean; subtitleLanguage: string; audioDescription: boolean; runtime: number; startsAt: string; when: string; currency: string
  salesCloseMs?: number; layoutVersion: number; geometryHash: string; revision: number; room: Room; seats: Seat[]
}
export const maxParty = 8
export function formatPrice(amount: number, currency: string) {
  const fmt = new Intl.NumberFormat('en-GB', { style: 'currency', currency })
  return fmt.format(amount / 10 ** (fmt.resolvedOptions().maximumFractionDigits ?? 2))
}
export function eye(seat: Position) {
  return { x: seat.xMm, y: seat.elevationMm + seat.eyeOffsetMm, z: seat.zMm }
}
export function sameRun(a: Position, b: Position) {
  return a.section === b.section && a.row === b.row && a.segment === b.segment
}
export type PartyMode = 'together' | 'individual'
export function contiguous(seats: Seat[]) {
  const sorted = [...seats].sort((a,b) => a.ordinal-b.ordinal)
  return sorted.every((s,i) => sameRun(s,sorted[0]) && s.ordinal === sorted[0].ordinal+i)
}
export function validParty(seats: Seat[], quantity: number, mode: PartyMode = 'individual') {
  if (mode !== 'individual' && (mode !== 'together' || !contiguous(seats))) return false
  return quantity > 0 && quantity <= maxParty && seats.length === quantity && new Set(seats.map(s => s.id)).size === quantity &&
    seats.every(s => s.sellable && s.status === 'available' && (s.kind !== 'companion' ? s.spaceLabel === null :
      seats.some(space => space.kind === 'wheelchair_space' && space.label === s.spaceLabel && sameRun(s,space) &&
        Math.abs(s.ordinal-space.ordinal) === 1)))
}

// Explicit selection of an anchor permits its protected group. Ordinary recommendations
// never fill a wheelchair, transfer or companion place just to reach the requested count.
export function recommend(show: Show, quantity: number, anchor?: Seat): Seat[] {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > maxParty) return []
  const all = [...show.seats].sort((a,b) => a.zMm-b.zMm || a.section.localeCompare(b.section) ||
    a.row.localeCompare(b.row) || a.segment.localeCompare(b.segment) || a.ordinal-b.ordinal)
  const protectedAnchor = anchor?.kind === 'wheelchair_space' ? anchor.label : anchor?.spaceLabel
  let best: Seat[] = []
  let score = Infinity
  for (let i = 0; i <= all.length - quantity; i++) {
    const seats = all.slice(i, i + quantity)
    if (anchor && !seats.some(s => s.id === anchor.id)) continue
    if (!seats.every((s, j) => sameRun(s, seats[0]) && s.ordinal === seats[0].ordinal + j)) continue
    if (seats.some(s => (s.kind === 'wheelchair_space' && s.label !== protectedAnchor) ||
      (s.kind === 'companion' && s.spaceLabel !== protectedAnchor) || (s.kind === 'transfer' && s.id !== anchor?.id))) continue
    if (!validParty(seats, quantity)) continue
    const center = seats.reduce((sum, s) => sum + s.xMm, 0) / quantity
    const rank = seats.filter(s => s.obstruction).length * 10 +
      Math.abs(center - (anchor?.xMm ?? show.room.screenCenterXmm)) / show.room.widthMm +
      Math.abs(seats[0].zMm / show.room.depthMm - 0.64)
    if (rank < score) { best = seats; score = rank }
  }
  return best
}

export function screenAim(room: Room, seat: Position) {
  const e = eye(seat)
  const dx = room.screenCenterXmm - e.x
  const dy = room.screenBottomMm + room.screenHeightMm / 2 - e.y
  return { yaw: Math.atan2(dx,e.z), pitch: Math.atan2(dy,Math.hypot(dx,e.z)), distance: Math.hypot(dx,dy,e.z) }
}

// Rank named rows within the section, not tiny depth offsets in adjacent banks.
export function sightlines(room: Room, positions: Position[]) {
  const sections = new Map<string,Map<string,number>>()
  for (const p of positions) {
    const rows = sections.get(p.section) ?? new Map<string,number>()
    rows.set(p.row,Math.min(rows.get(p.row) ?? Infinity,p.zMm))
    sections.set(p.section,rows)
  }
  return positions.map(p => {
    const rows = sections.get(p.section)!
    const depths = [...new Set(rows.values())].sort((a,b) => a-b)
    return viewDescription(room,p,depths.indexOf(rows.get(p.row)!)+1)
  })
}
export function viewDescription(room: Room, seat: Position, rank: number) {
  const { yaw, pitch, distance } = screenAim(room,seat)
  const degrees = (n: number) => (Math.abs(n)*180/Math.PI).toFixed(1) + '°'
  const offset = seat.xMm - room.screenCenterXmm
  const side = offset === 0 ? 'centred' : (Math.abs(offset) / 1000).toFixed(1) + ' m ' + (offset < 0 ? 'left' : 'right') + ' of centre'
  return 'Row ' + rank + ' from front in section, ' + side + '. Screen centre: ' + (distance/1000).toFixed(1) + ' m, ' +
    degrees(yaw) + (yaw < 0 ? ' left' : yaw > 0 ? ' right' : ' straight ahead') + ', ' +
    degrees(pitch) + (pitch < 0 ? ' down' : pitch > 0 ? ' up' : ' level') +
    (seat.obstruction ? '. Restricted view: ' + seat.obstruction : '. No obstruction information supplied.')
}
