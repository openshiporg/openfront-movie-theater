import type { Context } from '.keystone/types'
import { GraphQLError } from 'graphql'
import { geometryHash, layoutInput, parsePublication, screeningPrices } from '../lib/cinemaLayout'
import { mcpSessionMarker } from '../mcp-oauth/session'

// Single exhibitor. Published catalogue facts never change in place. Different
// rooms can programme the same film and one room can reuse a frozen layout.
function unchanged<T extends object>(stored: T, input: Partial<T>) {
  for (const k of Object.keys(input) as (keyof T)[]) if (stored[k] !== input[k]) throw Error('Published facts differ')
  return stored
}
export async function publishScreening(_: unknown, { programme }: { programme: string }, context: Context) {
  const session = context.session
  if (!session?.itemId || session.listKey !== 'User' || !session.data?.role?.canProgramCinema || mcpSessionMarker(session)) {
    throw new GraphQLError('Cinema programming permission required')
  }
  try {
    const { data: d, hash, priceHash, endsAt, occupiedFrom, occupiedUntil } = parsePublication(programme)
    return await context.prisma.$transaction(async tx => {
      // One publisher per exhibitor for this bounded first slice. Inventory writers
      // must also acquire the room key before changing a schedule.
      await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(hashtextextended('cinema:programme',0))) AS lock`
      const actor = await tx.user.findUnique({ where: { id: session.itemId }, include: { role: true } })
      if (!actor?.role?.canProgramCinema || actor.roleId !== session.data.role.id) throw Error('Role changed')
      const cinema = unchanged(await tx.cinema.upsert({ where: { slug: d.cinema.slug }, update: {}, create: d.cinema }), d.cinema)
      const room = unchanged(await tx.auditorium.upsert({ where: { cinemaId_code: { cinemaId: cinema.id, code: d.auditorium.code } },
        update: {}, create: { ...d.auditorium, cinemaId: cinema.id } }), d.auditorium)
      const roomKey = 'cinema:auditorium:' + room.id
      await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(hashtextextended(${roomKey},0))) AS lock`
      if (await tx.screening.findFirst({ where: { auditoriumId: room.id, status: { not: 'cancelled' },
        occupiedFrom: { lt: occupiedUntil }, occupiedUntil: { gt: occupiedFrom } }, select: { id: true } })) throw Error('Room occupied')
      const film = unchanged(await tx.film.upsert({ where: { slug: d.film.slug }, update: {}, create: d.film }), d.film)
      const presentation = unchanged(await tx.filmPresentation.upsert({ where: { filmId_code: { filmId: film.id, code: d.presentation.code } },
        update: {}, create: { ...d.presentation, filmId: film.id } }), d.presentation)
      const ref = { auditoriumId: room.id, version: d.layoutVersion }
      let layout = await tx.layoutVersion.findUnique({ where: { auditoriumId_version: ref } })
      if (layout && layout.geometryHash !== hash) throw Error('Publish a new layout version')
      if (!layout) {
        layout = await tx.layoutVersion.create({ data: { ...ref, ...d.layout.room, geometryHash: hash, publishedAt: new Date() } })
        const layoutId = layout.id
        const positions = d.layout.positions
        await tx.layoutSeat.createMany({ data: positions.map(({ spaceLabel, ...p }) => ({ ...p, layoutId })) })
        const ids = new Map((await tx.layoutSeat.findMany({ where: { layoutId }, select: { id: true, label: true } })).map(p => [p.label,p.id]))
        for (const p of positions) if (p.spaceLabel) {
          const spaceId = ids.get(p.spaceLabel)
          if (!spaceId) throw Error('Missing accessible space')
          await tx.layoutSeat.update({ where: { layoutId_label: { layoutId, label: p.label } }, data: { spaceId } })
        }
      }
      const positions = await tx.layoutSeat.findMany({ where: { layoutId: layout.id }, include: { space: { select: { layoutId: true, label: true } } } })
      const stored = layoutInput.parse({
        room: Object.fromEntries(Object.keys(d.layout.room).map(key => [key,layout[key as keyof typeof d.layout.room]])),
        positions: positions.map(p => {
          if (p.space && p.space.layoutId !== layout.id) throw Error('Cross-layout companion')
          return { section:p.section, row:p.row, label:p.label, segment:p.segment, ordinal:p.ordinal,
            xMm:p.xMm, zMm:p.zMm, elevationMm:p.elevationMm, eyeOffsetMm:p.eyeOffsetMm, seatWidthMm:p.seatWidthMm, seatDepthMm:p.seatDepthMm,
            kind:p.kind, obstruction:p.obstruction, sellable:p.sellable, spaceLabel:p.space?.label ?? null }
        }),
      })
      if (geometryHash(stored) !== hash) throw Error('Stored layout changed')
      const pinned = screeningPrices(cinema.slug, cinema.currency, layout.geometryHash, positions, d.prices)
      if (positions.length !== d.layout.positions.length || pinned.priceHash !== priceHash) throw Error('Incomplete layout')
      const show = await tx.screening.create({ data: { auditoriumId: room.id, cinemaId: cinema.id, presentationId: presentation.id,
        layoutId: layout.id, startsAt: d.startsAt, endsAt, occupiedFrom, occupiedUntil, salesOpenAt: d.salesOpenAt,
        salesCloseAt: d.salesCloseAt, priceCurrency: cinema.currency, priceHash, status: 'published', publishedById: actor.id, inventoryRevision: 1 } })
      const result = await tx.screeningSeat.createMany({ data: positions.map(p => {
        const priceMinor = p.sellable ? pinned.prices.get(p.label) : 0
        if (priceMinor === undefined) throw Error('Missing price')
        return { screeningId: show.id, layoutSeatId: p.id, status: p.sellable ? 'available' : 'excluded', priceMinor, revision: 1 }
      }) })
      if (result.count !== positions.length) throw Error('Inventory incomplete')
      return show.id
    }, { timeout: 15000 })
  } catch {
    throw new GraphQLError('Screening not confirmed. Check programme fields, published versions, permissions and room occupancy before retrying.')
  }
}
