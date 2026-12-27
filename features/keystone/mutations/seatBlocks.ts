import { createHash } from 'node:crypto'
import { GraphQLError } from 'graphql'
import { z } from 'zod'
import type { Context } from '.keystone/types'
import type { Prisma } from '@prisma/client'
import { mcpSessionMarker } from '../mcp-oauth/session'
import { bump, counted, locked, sweep, transact, checkInventory, blockRead, type BlockRead } from '../lib/seatHolds'
import { geometryHash, layoutInput } from '../lib/cinemaLayout'

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/)
const change = z.object({
  screeningId:id, cinemaId:id, revision:z.number().int().positive(), action:z.enum(['block','unblock']),
  key:z.string().uuid(), reason:z.string().trim().min(3).max(300).regex(/[^\s]/),
  seats:z.array(id).min(1).max(8), blocks:z.array(id).max(8),
  minutes:z.number().int().min(1).max(1440).nullish(),
}).strict()
type Tx = Prisma.TransactionClient

// Lock both the role assignment and grants through commit, including replays.
// A role is scoped to one cinema unless explicitly granted supervisor scope.
async function authorize(tx:Tx, actor:string, role:string, scope:string) {
  const grants = await tx.$queryRaw<{scope:string}[]>`SELECT r."seatBlockCinema" AS scope FROM "User" u
    JOIN "Role" r ON r.id = u.role WHERE u.id = ${actor} AND r.id = ${role} AND r."canAccessDashboard" = TRUE
      AND r."canManageBoxOffice" = TRUE AND r."canBlockSeats" = TRUE FOR SHARE OF u,r`
  if (grants.length !== 1 || grants[0].scope !== scope) throw Error('Staff role changed')
}

async function inventory(tx:Tx, screeningId:string, scope:string, history?:BlockRead) {
  const show = await tx.screening.findUnique({where:{id:screeningId},include:{cinema:{select:{id:true}},auditorium:true,layout:true,presentation:{include:{film:true}}}})
  if (!show?.publishedById || !show.cinemaId || show.cinema?.id !== show.cinemaId || !show.layout || !show.auditorium || show.auditorium.cinemaId !== show.cinemaId ||
      show.layout.auditoriumId !== show.auditorium.id || !show.presentation?.film || (scope !== '*' && scope !== show.cinemaId)) throw Error('Invalid screening scope')
  const layout = show.layout
  const rows = await tx.screeningSeat.findMany({where:{screeningId},orderBy:{id:'asc'},take:801,
    include:{layoutSeat:{include:{space:true}},activeBlock:{include:{command:true}}}})
  await checkInventory(tx,screeningId,rows,history)
  const positions = rows.map(row=>{
    const p = row.layoutSeat
    if (!p || !row.layoutSeatId || row.layoutSeatId !== p.id || p.layoutId !== layout.id ||
        p.spaceId !== (p.space?.id ?? null) || (p.space && p.space.layoutId !== layout.id)) throw Error('Layout mismatch')
    return {section:p.section,row:p.row,label:p.label,segment:p.segment,ordinal:p.ordinal,xMm:p.xMm,zMm:p.zMm,
      elevationMm:p.elevationMm,eyeOffsetMm:p.eyeOffsetMm,seatWidthMm:p.seatWidthMm,seatDepthMm:p.seatDepthMm,
      kind:p.kind,obstruction:p.obstruction,sellable:p.sellable,spaceLabel:p.space?.label ?? null}
  })
  const frozen = layoutInput.parse({positions,room:{widthMm:layout.widthMm,heightMm:layout.heightMm,depthMm:layout.depthMm,
    screenCenterXmm:layout.screenCenterXmm,screenWidthMm:layout.screenWidthMm,screenBottomMm:layout.screenBottomMm,screenHeightMm:layout.screenHeightMm}})
  if (geometryHash(frozen) !== layout.geometryHash) throw Error('Changed layout')
  const seats = rows.map((row,i)=>{
    const p = frozen.positions[i], b = row.activeBlock
    if (!['available','excluded','held','blocked'].includes(row.status ?? '') ||
        (row.status === 'excluded') === p.sellable) throw Error('Invalid seat ownership')
    // Treat the complete sellable wheelchair/companion cluster as one unit for
    // maintenance, never downgrade a companion or make a structural exclusion sellable.
    const root = p.kind === 'wheelchair_space' ? p.label : p.spaceLabel
    const group = root && p.sellable ? rows.filter((_,j)=>{
      const q = frozen.positions[j]
      return q.sellable && (q.label === root || q.spaceLabel === root)
    }).map(q=>q.id).sort() : [row.id]
    return {id:row.id,label:p.label,section:p.section,row:p.row,kind:p.kind,status:row.status,group,
      blockId:row.activeBlockId,reason:b?.command?.reason ?? null,expiresAt:b?.expiresAt?.toISOString() ?? null}
  })
  for (const p of seats) {
    if (p.status !== 'blocked') continue
    const generation = rows.find(row=>row.id === p.id)?.activeBlock?.commandId
    if (!generation || p.group.some(k=>rows.find(row=>row.id === k)?.activeBlock?.commandId !== generation)) throw Error('Split protected block')
  }
  return {show,seats,view:{screeningId,cinemaId:show.cinemaId,title:show.presentation.film.title+' · '+show.auditorium.name,
    revision:show.inventoryRevision,seats}}
}

type Operation = {phase:'read'} | {phase:'settle';key:string} | {phase:'prepare'|'deliver';input:z.infer<typeof change>}

async function operate(context:Context, screeningId:string, op:Operation) {
  const input = 'input' in op ? op.input : undefined
  const session = context.session, role = session?.data?.role
  if (!session?.itemId || session.listKey !== 'User' || mcpSessionMarker(session) || !role?.id || !role.canAccessDashboard ||
      !role.canManageBoxOffice || !role.canBlockSeats || !role.seatBlockCinema) throw Error('Staff grant required')
  const actorKey = id.parse(session.itemId), roleKey = id.parse(role.id), scope = role.seatBlockCinema
  return transact(context.prisma,async tx=>{
    const {now,revision} = await locked(tx,screeningId,t=>authorize(t,actorKey,roleKey,scope))
    const history = op.phase === 'read' ? blockRead(tx,screeningId,revision) : undefined
    const before = await inventory(tx,screeningId,scope,history)
    if (input && input.cinemaId !== before.show.cinemaId) throw Error('Wrong cinema')
    const commandKey = op.phase === 'settle' ? op.key : input?.key
    const attempt = commandKey ? await tx.blockAttempt.findUnique({where:{requestKey:commandKey}}) : null
    const pending = await tx.blockAttempt.findUnique({where:{slot:screeningId}})
    const cinemaKey = id.parse(before.show.cinemaId)
    if (pending && (pending.state !== 'pending' || pending.screeningId !== screeningId || pending.cinemaKey !== cinemaKey)) throw Error('Invalid staff slot')
    const outstanding = pending ? {pendingKey:pending.requestKey,pendingAction:pending.action,
      pendingLabels:z.array(z.string()).parse(JSON.parse(pending.targets)),admitBefore:pending.admitBefore.toISOString()} : {}
    const requestHash = createHash('sha256').update(JSON.stringify(input ?? null)).digest('hex')
    if (attempt && (attempt.screeningId !== screeningId || attempt.cinemaKey !== cinemaKey || attempt.requestKey !== commandKey ||
        (input && (attempt.actorKey !== actorKey || attempt.roleKey !== roleKey || attempt.requestHash !== requestHash)))) throw Error('Command changed')
    // No legacy/replayed receipt can be used to manufacture a new attempt.
    if (op.phase === 'prepare' && !attempt) {
      const historical = await tx.blockEvent.findUnique({where:{screeningId_actorKey_requestKey:{screeningId,actorKey,requestKey:op.input.key}}})
      if (historical) throw Error('Missing historical attempt')
      if (pending) return {...before.view,...outstanding,outcome:'pending'}
      if (before.show.status !== 'published' || before.show.startsAt <= now) throw Error('Closed screening')
      const data = op.input
      if (data.minutes && +now+data.minutes*60000 > +before.show.startsAt) return {...before.view,outcome:'invalidDuration'}
      const admitBefore = new Date(Math.min(+now+40000,+before.show.startsAt))
      const pendingLabels = before.seats.filter(p=>data.seats.includes(p.id)).map(p=>p.label)
      await tx.blockAttempt.create({data:{screeningId,cinemaKey,actorKey,roleKey,requestKey:data.key,requestHash,
        slot:screeningId,state:'pending',action:data.action,targets:JSON.stringify(pendingLabels),admitBefore}})
      return {...before.view,commandKey,pendingKey:data.key,pendingAction:data.action,pendingLabels,admitBefore:admitBefore.toISOString(),outcome:'prepared'}
    }
    // Neither a missing row nor a current inventory snapshot is a terminal answer.
    if (op.phase !== 'read' && !attempt) throw Error('Unknown staff request')
    const expired = await sweep(tx,screeningId,now,revision,history)
    const current = expired ? await inventory(tx,screeningId,scope) : before
    if (!attempt) return {...current.view,...outstanding,outcome:pending?'pending':'current'}
    const receipt = await tx.blockEvent.findUnique({where:{screeningId_actorKey_requestKey:{screeningId,actorKey:attempt.actorKey,requestKey:attempt.requestKey}}})
    const latest = {...current.view,commandKey,...(pending?.id !== attempt.id ? outstanding : {})}
    if (attempt.state !== 'pending' && (attempt.slot !== null || !attempt.settledAt || !attempt.settledBy || !attempt.settledRole)) throw Error('Incomplete staff settlement')
    if (attempt.state === 'committed') {
      if (!receipt || receipt.id !== attempt.eventId || receipt.requestHash !== attempt.requestHash ||
          receipt.action !== attempt.action || receipt.roleKey !== attempt.roleKey ||
          receipt.inventoryRevision !== receipt.priorRevision+1 || receipt.inventoryRevision > revision ||
          attempt.settledBy !== attempt.actorKey || attempt.settledRole !== attempt.roleKey) throw Error('Missing staff audit')
      return {...latest,eventId:receipt.id,outcome:'replayed'}
    }
    if (receipt || attempt.eventId) throw Error('Inconsistent staff audit')
    if (attempt.state === 'retired') return {...latest,outcome:'retired'}
    if (attempt.state !== 'pending' || pending?.id !== attempt.id || attempt.settledAt) throw Error('Missing pending slot')
    const finish = async (eventId:string|null) => {
      counted(await tx.blockAttempt.updateMany({where:{id:attempt.id,screeningId,slot:screeningId,state:'pending',
        requestKey:attempt.requestKey,requestHash:attempt.requestHash},data:{state:eventId?'committed':'retired',eventId,
        slot:null,settledAt:now,settledBy:actorKey,settledRole:roleKey}}))
    }
    const retire = async (outcome:'retired'|'conflict') => {
      await finish(null)
      return {...latest,outcome}
    }
    // A currently authorized replacement operator may retire an old shift's
    // pending request but cannot deliver it or impersonate its original author.
    if (op.phase === 'settle' || !(+attempt.admitBefore > +now) || before.show.status !== 'published' || before.show.startsAt <= now) return retire('retired')
    if (op.phase === 'prepare') return {...current.view,...outstanding,commandKey,outcome:'prepared'}
    if (!input) throw Error('Missing command')
    const identity = {screeningId,actorKey,requestKey:input.key}
    if (expired || revision !== input.revision || current.view.revision !== revision) return retire('conflict')
    const selected = current.seats.filter(p=>input.seats.includes(p.id))
    if (selected.length !== input.seats.length || selected.some(p=>p.group.some(k=>!input.seats.includes(k)))) return retire('conflict')
    const blocking = input.action === 'block'
    if (blocking ? input.blocks.length || selected.some(p=>p.status !== 'available') :
      input.minutes != null || input.blocks.length !== selected.length || selected.some(p=>p.status !== 'blocked' || !p.blockId || !input.blocks.includes(p.blockId))) return retire('conflict')
    // Exactly one cluster per operation. Its expiry and release cannot split.
    if (selected[0].group.length !== selected.length || selected.some(p=>p.group.length !== selected.length)) return retire('conflict')
    if (!blocking) {
      const originals = await tx.seatBlock.findMany({where:{screeningId,id:{in:input.blocks}}})
      const commands = new Set(originals.map(b=>b.commandId))
      if (originals.length !== selected.length || commands.size !== 1 || !originals[0]?.commandId ||
          await tx.seatBlock.count({where:{screeningId,commandId:originals[0].commandId}}) !== selected.length) throw Error('Incomplete block generation')
    }
    const expiresAt = input.minutes ? new Date(+now+input.minutes*60000) : null
    if (expiresAt && expiresAt > current.show.startsAt) return retire('conflict')
    const event = await tx.blockEvent.create({data:{...identity,requestHash,roleKey,reason:input.reason,action:input.action,
      occurredAt:now,priorRevision:revision,inventoryRevision:revision+1,
      // Keep the supplied orders: the exact request digest distinguishes them.
      seatSnapshot:JSON.stringify(selected.map(p=>({seat:p.id,label:p.label,priorBlock:p.blockId,group:p.group,expiresAt,
        seatIndex:input.seats.indexOf(p.id),blockIndex:p.blockId ? input.blocks.indexOf(p.blockId) : null})))}})
    for (const p of selected) {
      const block = blocking ? await tx.seatBlock.create({data:{screeningId,screeningSeatId:p.id,commandId:event.id,expiresAt}}) : null
      counted(await tx.screeningSeat.updateMany({where:{id:p.id,screeningId,activeHoldId:null,
        status:blocking?'available':'blocked',activeBlockId:blocking?null:p.blockId},
        data:{status:blocking?'blocked':'available',activeBlockId:block?.id ?? null,revision:{increment:1}}}))
    }
    await bump(tx,screeningId,revision)
    // Read back the complete receipt and generation before the transaction commits.
    await finish(event.id)
    const after = await inventory(tx,screeningId,scope)
    if (after.view.revision !== revision+1 || after.seats.some(p=>input.seats.includes(p.id) && p.status !== (blocking?'blocked':'available'))) throw Error('Block readback failed')
    return {...after.view,eventId:event.id,commandKey,outcome:'changed'}
  })
}

export async function seatOperations(_:unknown,{screeningId}:{screeningId:string},context:Context) {
  try { return await operate(context,id.parse(screeningId),{phase:'read'}) }
  catch { throw new GraphQLError('Seat operations unavailable. Check your staff access and screening.') }
}
export async function prepareSeatBlock(_:unknown,{input}:{input:unknown},context:Context) {
  try {
    const data = change.parse(input)
    return await operate(context,data.screeningId,{phase:'prepare',input:data})
  } catch { throw new GraphQLError('Could not prepare seat change.') }
}
export async function settleSeatBlock(_:unknown,{screeningId,key}:{screeningId:string;key:string},context:Context) {
  try { return await operate(context,id.parse(screeningId),{phase:'settle',key:z.string().uuid().parse(key)}) }
  catch { throw new GraphQLError('Seat change remains unverified.') }
}
export async function changeSeatBlock(_:unknown,{input}:{input:unknown},context:Context) {
  try {
    const data = change.parse(input)
    return await operate(context,data.screeningId,{phase:'deliver',input:data})
  } catch { throw new GraphQLError('Change not confirmed. Check access, screening, reason and duration. Verify the current seats before retrying.') }
}
