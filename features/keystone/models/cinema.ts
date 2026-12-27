import { list } from '@keystone-6/core'
import { checkbox, integer, relationship, select, text, timestamp } from '@keystone-6/core/fields'
import { trackingFields } from './trackingFields'

// Publication is a single command. No raw List mutations, including relation writes.
// Public reads use the explicit projection, never the backing Lists.
const locked = { operation: { query: () => false, create: () => false, update: () => false, delete: () => false } }
// Presentation only. The operation callbacks above remain authoritative.
const internalUI = { isHidden: true, hideCreate: true, hideDelete: true }
const label = () => text({ validation: { isRequired: true } })
const number = (min = 0) => integer({ validation: { isRequired: true, min } })
const instant = () => timestamp({ validation: { isRequired: true } })
// Keystone emits an optional relation and nullable scalar for an owned
// to-one link. Its field hook also runs on the generated many-side inverse.
const optionalLink = (ref: string) => relationship({ ref, many: false })
const link = (ref: string) => relationship({ ref, many: false, db: {
  extendPrismaSchema(field) {
    // Keystone 6.5.1 supplies one inverse line or the entire owned triple.
    // Match the exact mapping and index before removing either nullable marker.
    if (/^from_([A-Za-z]+)_([A-Za-z]+) \1\[\] @relation\("\1_\2"\)$/.test(field)) return field
    const owner = /^([A-Za-z]+) [A-Za-z]+\? @relation\("([A-Za-z]+)_/.exec(field)
    if (owner) {
      const [, key, listName] = owner
      const relation = `${key} ${ref}? @relation("${listName}_${key}", fields: [${key}Id], references: [id])`
      const scalar = `${key}Id String? @map("${key}") `
      const index = `@@index([${key}Id])`
      if (field === [relation, scalar, index].join('\n')) {
        return field.replace('? @relation(', ' @relation(').replace('? @map(', ' @map(')
      }
    }
    throw Error('Unexpected Keystone relationship shape for '+ref)
  },
} })
const unique = (...fields: string[]) => ({
  extendPrismaSchema: (model: string) => model.replace(/}$/, fields.map(f => '@@unique([' + f + '])').join('\n') + '\n}'),
})

// Single exhibitor deployment. Physical layout identities are immutable across repeat shows.
export const cinemaModels = {
  Cinema: list({ access: locked, ui: internalUI, fields: {
    slug: text({ isIndexed: 'unique', validation: { isRequired: true } }), name: label(), timezone: label(), currency: label(), ...trackingFields,
  }}),
  Auditorium: list({ access: locked, ui: internalUI, db: unique('cinemaId, code'), fields: {
    cinema: link('Cinema'), code: label(), name: label(), ...trackingFields,
  }}),
  Film: list({ access: locked, ui: internalUI, fields: {
    slug: text({ isIndexed: 'unique', validation: { isRequired: true } }), title: label(), synopsis: label(), rating: label(), ...trackingFields,
  }}),
  FilmPresentation: list({ access: locked, ui: internalUI, db: unique('filmId, code'), fields: {
    film: link('Film'), code: label(), format: label(), language: label(),
    captions: checkbox(), subtitleLanguage: text(), audioDescription: checkbox(), runtimeMinutes: number(1), ...trackingFields,
  }}),
  LayoutVersion: list({ access: locked, ui: internalUI, db: unique('auditoriumId, version'), fields: {
    auditorium: link('Auditorium'), version: number(1), geometryHash: label(), widthMm: number(1), depthMm: number(1),
    heightMm: number(1), screenCenterXmm: number(), screenWidthMm: number(1), screenBottomMm: number(), screenHeightMm: number(1),
    publishedAt: instant(), ...trackingFields,
  }}),
  LayoutSeat: list({ access: locked, ui: internalUI, db: unique('layoutId, label', 'layoutId, section, row, segment, ordinal', 'layoutId, xMm, zMm'), fields: {
    layout: link('LayoutVersion'), label: label(), section: label(), row: label(), segment: label(), ordinal: number(),
    xMm: number(), zMm: number(1), elevationMm: number(), eyeOffsetMm: number(1), seatWidthMm: number(1), seatDepthMm: number(1),
    kind: select({ type: 'string', options: ['standard', 'premium', 'wheelchair_space', 'companion', 'transfer'], validation: { isRequired: true } }),
    // One owning space per companion. Multiple seats may reference the same space.
    space: optionalLink('LayoutSeat'), obstruction: text(), sellable: checkbox({ defaultValue: true }), ...trackingFields,
  }}),
  Screening: list({ access: locked, ui: internalUI, db: unique('auditoriumId, startsAt'), fields: {
    cinema: link('Cinema'), auditorium: link('Auditorium'), presentation: link('FilmPresentation'), layout: link('LayoutVersion'),
    startsAt: instant(), endsAt: instant(), occupiedFrom: instant(), occupiedUntil: instant(), salesOpenAt: instant(), salesCloseAt: instant(),
    status: select({ type: 'string', options: ['published', 'cancelled', 'completed'], validation: { isRequired: true } }),
    priceCurrency: label(), priceHash: label(), inventoryRevision: number(1), publishedBy: link('User'), ...trackingFields,
  }}),
  ScreeningSeat: list({ access: locked, ui: internalUI, db: unique('screeningId, layoutSeatId'), fields: {
    screening: link('Screening'), layoutSeat: link('LayoutSeat'), priceMinor: number(), revision: number(1),
    activeHold: optionalLink('SeatHold'), activeBlock: optionalLink('SeatBlock'),
    status: select({ type: 'string', options: ['available', 'excluded', 'held', 'blocked'], validation: { isRequired: true } }),
    ...trackingFields,
  }}),
  // One immutable block per screening-seat generation. The active pointer
  // on ScreeningSeat is authoritative. Audit rows are append-only commands.
  SeatBlock: list({ access: locked, ui: internalUI, db: unique('screeningId, screeningSeatId, id','commandId, screeningSeatId'), fields: {
    screening: link('Screening'), screeningSeat: link('ScreeningSeat'), command: link('BlockEvent'),
    expiresAt: timestamp(), ...trackingFields,
  }}),
  // One unresolved staff command per screening, including across shifts.
  BlockAttempt: list({ access: locked, ui: internalUI, fields: {
    screening: link('Screening'), cinemaKey: label(), actorKey: label(), roleKey: label(),
    requestKey: text({isIndexed:'unique',validation:{isRequired:true}}), requestHash: label(),
    slot: text({isIndexed:'unique',db:{isNullable:true}}), action: label(), targets: label(),
    state: select({options:['pending','committed','retired'],validation:{isRequired:true}}),
    admitBefore: instant(), settledAt: timestamp(), settledBy: text(), settledRole: text(),
    event: optionalLink('BlockEvent'), ...trackingFields,
  }}),
  BlockEvent: list({ access: locked, ui: internalUI, db: unique('screeningId, actorKey, requestKey'), fields: {
    screening: link('Screening'), actorKey: label(), roleKey: label(), requestKey: label(), requestHash: label(),
    action: label(), reason: label(), seatSnapshot: label(), occurredAt: instant(),
    priorRevision: number(1), inventoryRevision: number(1), ...trackingFields,
  }}),
  // Guest web channel. A replacement creates a successor; the old quote stays immutable.
  SeatHold: list({ access: locked, ui: internalUI, db: unique('screeningId, id'), fields: {
    screening: link('Screening'), guestProofHash: label(),
    activeKey: text({ isIndexed: 'unique', db: { isNullable: true } }),
    status: select({ options: ['active','expired','released','replaced','exposed'], validation: { isRequired: true } }),
    exposure: select({ options: ['none','pending','unknown'], validation: { isRequired: true } }),
    mode: label(), quoteHash: label(), quoteSnapshot: label(), startedAt: instant(), expiresAt: instant(),
    ceiling: instant(), refreshed: checkbox(), version: number(1), ...trackingFields,
  }}),
  HoldSeat: list({ access: locked, ui: internalUI, db: unique('holdId, screeningSeatId','screeningId, holdId, screeningSeatId'), fields: {
    screening: link('Screening'), hold: link('SeatHold'), screeningSeat: link('ScreeningSeat'),
    accessGroup: text(), amountMinor: number(), ...trackingFields,
  }}),
  // A pending attempt authorizes one exact intent for a short interval. Only
  // the transaction that changes inventory can mark it committed.
  HoldAttempt: list({ access: locked, ui: internalUI, db: unique('screeningId, guestProofHash, requestKey'), fields: {
    screening: link('Screening'), guestProofHash: label(), requestKey: label(), requestHash: label(),
    pendingKey: text({ isIndexed: 'unique', db: { isNullable: true } }),
    operation: label(), admitBefore: instant(),
    // Only committed attempts identify a generation; verify it against the receipt.
    committedHold: optionalLink('SeatHold'),
    state: select({ options: ['pending','fenced','committed'], validation: { isRequired: true } }),
    ...trackingFields,
  }}),
  HoldCommand: list({ access: locked, ui: internalUI, db: unique('screeningId, guestProofHash, requestKey'), fields: {
    screening: link('Screening'), guestProofHash: label(), requestKey: label(), requestHash: label(),
    operation: label(), hold: link('SeatHold'), inventoryRevision: number(1),
    ...trackingFields,
  }}),
}
