import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Prisma, PrismaClient, SeatHold, HoldAttempt, BlockEvent } from '@prisma/client'
import { maxParty, validParty, contiguous, type Show } from '../../cinema/seating'
import type { HoldView, HoldRequest, MyHold, Settlement, CheckoutReview } from '../../cinema/hold'

type Tx = Prisma.TransactionClient
type Projection = (tx: Tx, id: string, now: Date, history?:BlockRead) => Promise<Show | null>
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/)
const integer = z.number().int().min(1).max(2147483647)
const hash = z.string().regex(/^[a-f0-9]{64}$/)
const request = z.object({
  action:z.enum(['hold','replace','release','refresh']), key:z.string().uuid(), revision:integer,
  hash, layoutVersion:integer, currency:z.string().regex(/^[A-Z]{3}$/),
  prior:z.object({id,version:integer}).strict().nullable(), mode:z.enum(['individual','together']),
  lines:z.array(z.object({id,amount:z.number().int().min(0).max(10000000)}).strict()).max(maxParty),
}).strict()
const digest = (text: string) => createHash('sha256').update(text).digest('hex')
const minute = 60000
export function counted(result: {count:number}, expected = 1) {
  if (result.count !== expected) throw Error('Inventory write conflict')
}
export async function bump(tx: Tx, screeningId: string, revision: number) {
  counted(await tx.screening.updateMany({where:{id:screeningId,inventoryRevision:revision},data:{inventoryRevision:{increment:1}}}))
}

// Lock the screening before seats, then holds. All writers (including future
// checkout/exposure transitions) must participate. Read DB time AFTER waiting.
export async function locked(tx: Tx, screeningId: string, authorize?: (tx:Tx)=>Promise<void>) {
  const rows = await tx.$queryRaw<{inventoryRevision:number}[]>`SELECT "inventoryRevision" FROM "Screening" WHERE id = ${screeningId} FOR UPDATE`
  if (rows.length !== 1) throw Error('Unknown screening')
  await tx.$queryRaw`SELECT id FROM "ScreeningSeat" WHERE screening = ${screeningId} ORDER BY id FOR UPDATE`
  await tx.$queryRaw`SELECT id FROM "SeatHold" WHERE screening = ${screeningId} AND "activeKey" IS NOT NULL ORDER BY id FOR UPDATE`
  if (authorize) await authorize(tx)
  const [{now}] = await tx.$queryRaw<{now:Date}[]>`SELECT clock_timestamp() AS now`
  return {now, revision:rows[0].inventoryRevision}
}

type Member = {screeningId:string|null; screeningSeatId:string|null; amountMinor:number; accessGroup:string}
type Pointer = {id:string; status:string|null; activeHoldId:string|null; activeBlockId:string|null; priceMinor:number}

const holdQuote = z.object({screening:id,mode:z.enum(['individual','together']),lines:z.array(z.object({
  id,label:z.string(),kind:z.string(),space:z.string().nullable(),amount:z.number().int().nonnegative(),
})).min(1).max(maxParty)})

function checkMembers(screeningId:string, hold:SeatHold, lines:Member[], seats:Pointer[]) {
  const holdId = hold.id
  if (hold.screeningId !== screeningId || hold.activeKey !== digest(screeningId+':'+hold.guestProofHash) ||
      digest(hold.quoteSnapshot) !== hold.quoteHash) throw Error('Invalid hold snapshot')
  const quoted = holdQuote.parse(JSON.parse(hold.quoteSnapshot))
  if (quoted.screening !== screeningId || quoted.mode !== hold.mode) throw Error('Invalid hold quote')
  if (lines.some(line=>line.screeningId !== screeningId || !line.screeningSeatId)) throw Error('Invalid membership screening')
  const ids = lines.map(line => id.parse(line.screeningSeatId))
  if (!ids.length || ids.length > maxParty || new Set(ids).size !== ids.length) throw Error('Invalid membership')
  if (quoted.lines.length !== ids.length || lines.some(line => {
    const p = quoted.lines.find(p=>p.id === line.screeningSeatId)
    if (!p || p.amount !== line.amountMinor) return true
    if (p.kind === 'companion') return !p.space || p.space !== line.accessGroup ||
      !quoted.lines.some(space => space.kind === 'wheelchair_space' && space.label === p.space)
    return line.accessGroup !== (p.kind === 'wheelchair_space' ? p.label : '')
  })) throw Error('Invalid hold group')
  if (seats.length !== ids.length || seats.some(p=>p.status !== 'held' || p.activeBlockId || p.activeHoldId !== holdId ||
      !lines.some(line=>line.screeningSeatId === p.id && line.amountMinor === p.priceMinor))) throw Error('Invalid active pointer')
  return ids
}

async function members(tx:Tx, screeningId:string, hold:SeatHold) {
  const holdId = hold.id
  const lines = await tx.holdSeat.findMany({where:{holdId},orderBy:{screeningSeatId:'asc'},take:maxParty+1})
  const seats = await tx.screeningSeat.findMany({where:{activeHoldId:holdId},take:maxParty+1})
  if (seats.some(p=>p.screeningId !== screeningId)) throw Error('Invalid active pointer')
  return checkMembers(screeningId,hold,lines,seats)
}

type BlockPointer = Pick<Pointer,'id'|'status'|'activeBlockId'|'activeHoldId'>
type Generation = {commandId:string; expiresAt:Date|null; members:Map<string,string>}
const blockSnapshot = z.array(z.object({
  seat:id, label:z.string(), priorBlock:id.nullable(), group:z.array(id).max(maxParty),
  seatIndex:z.number().int().nonnegative().optional(), blockIndex:z.number().int().nonnegative().nullable().optional(),
  expiresAt:z.string().datetime().nullable(),
})).min(1).max(maxParty)
const expirySnapshot = z.array(z.object({seat:id,block:id})).min(1).max(maxParty)

// Older immutable snapshots did not retain input order. A valid cluster is
// at most a wheelchair space with one companion on each side. Check only
// permutations of the recorded IDs, never substitute another seat or block.
function orders(ids:string[]):string[][] {
  if (ids.length < 2) return [ids]
  return ids.flatMap((value,i)=>orders(ids.filter((_,j)=>i !== j)).map(rest=>[value,...rest]))
}

function verifyBlockDigest(event:BlockEvent, cinemaId:string, lines:z.infer<typeof blockSnapshot>) {
  if (lines.length > 3) throw Error('Invalid maintenance cluster')
  const minutes = lines[0].expiresAt === null ? null : (Date.parse(lines[0].expiresAt)-Number(event.occurredAt))/minute
  if (minutes !== null && (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440)) throw Error('Invalid block deadline')
  const matches = (seats:string[],blocks:string[]) => {
    const request = {screeningId:event.screeningId,cinemaId,revision:event.priorRevision,action:event.action,
      key:event.requestKey,reason:event.reason,seats,blocks}
    return digest(JSON.stringify({...request,minutes})) === event.requestHash ||
      (minutes === null && digest(JSON.stringify(request)) === event.requestHash)
  }
  if (lines.every(p=>p.seatIndex === undefined && p.blockIndex === undefined)) {
    const blocks = orders(lines.flatMap(p=>p.priorBlock ? [p.priorBlock] : []))
    if (orders(lines.map(p=>p.seat)).some(ids=>blocks.some(prior=>matches(ids,prior)))) return
  } else {
    const ordered = [...lines].sort((a,b)=>Number(a.seatIndex)-Number(b.seatIndex))
    const prior = lines.filter(p=>p.priorBlock !== null).sort((a,b)=>Number(a.blockIndex)-Number(b.blockIndex))
    if (ordered.some((p,i)=>p.seatIndex !== i || (p.priorBlock === null) !== (p.blockIndex === null)) ||
        prior.some((p,i)=>p.blockIndex !== i)) throw Error('Invalid block order')
    if (matches(ordered.map(p=>p.seat),prior.map(p=>p.priorBlock!))) return
  }
  throw Error('Invalid block request digest')
}

// One handoff between projection and sweep, inside a single locked read.
// Never share across requests, commands, expiries or transaction retries.
const handoff = Symbol('locked block history')
type Fold = { cinemaId:string; seats:Set<string>; live:Map<string,Generation> }
export type BlockRead = {
  readonly tx:Tx; readonly screeningId:string; readonly revision:number
  [handoff]?:Fold
}
export function blockRead(tx:Tx, screeningId:string, revision:number):BlockRead {
  return {tx,screeningId,revision}
}

function checkPointers(rows:BlockPointer[], live:Map<string,Generation>) {
  for (const row of rows) {
    const expected = live.get(row.id)?.members.get(row.id) ?? null
    if (row.activeBlockId !== expected || (row.status === 'blocked') !== !!expected || (expected && row.activeHoldId)) {
      throw Error('Invalid current block generation')
    }
  }
}

// A pointer proves ancestry, not currency. Fold the independent audit stream
// by revision (not wall time) and compare, never repair, the live pointers.
// An unblock/expiry must name exactly one complete, still-current generation.
async function currentBlocks(tx:Tx, screeningId:string, rows:BlockPointer[], history?:BlockRead) {
  const show = await tx.screening.findUnique({where:{id:screeningId},select:{cinemaId:true,inventoryRevision:true}})
  if (!show?.cinemaId) throw Error('Invalid block screening')
  if (history && (history.tx !== tx || history.screeningId !== screeningId || history.revision !== show.inventoryRevision)) {
    throw Error('Invalid locked screening snapshot')
  }
  if (history?.[handoff]) {
    const prior = history[handoff]
    delete history[handoff]
    if (prior.cinemaId !== show.cinemaId || prior.seats.size !== rows.length || new Set(rows.map(p=>p.id)).size !== rows.length ||
        rows.some(p=>!prior.seats.has(p.id))) throw Error('Invalid screening membership')
    checkPointers(rows,prior.live)
    return new Set(prior.live.values())
  }
  const events = await tx.blockEvent.findMany({where:{screeningId},orderBy: {inventoryRevision:'asc'}})
  const attempts = await tx.blockAttempt.findMany({where:{screeningId,state:'committed'}})
  const receipts = new Map(attempts.map(a=>[a.eventId,a] as const))
  if (receipts.size !== attempts.length) throw Error('Invalid block receipts')
  const blocks = await tx.seatBlock.findMany({where:{screeningId}})
  // A foreign row can reference a local event even if it was excluded by
  // the screening filter. Do not accept or retire an incomplete generation.
  const commandIds = events.filter(e=>e.action === 'block').map(e=>e.id)
  if (commandIds.length && await tx.seatBlock.count({where:{commandId:{in:commandIds}}}) !== blocks.length) {
    throw Error('Invalid foreign block membership')
  }
  const byCommand = new Map<string, typeof blocks>()
  for (const block of blocks) {
    if (!block.commandId || !block.screeningSeatId) throw Error('Invalid block member')
    const group = byCommand.get(block.commandId) ?? []
    group.push(block)
    byCommand.set(block.commandId,group)
  }
  const live = new Map<string,Generation>()
  if (rows.length > 800) throw Error('Invalid screening capacity')
  const seats = new Set(rows.map(p=>p.id))
  let previous = 0, previousExpiry = false
  for (const event of events) {
    const expiry = event.action === 'expire'
    if (!Number.isInteger(event.priorRevision) || event.inventoryRevision !== event.priorRevision+1 ||
        event.inventoryRevision > show.inventoryRevision || !Number.isFinite(+event.occurredAt) ||
        event.priorRevision < 1 || (event.inventoryRevision === previous && !(expiry && previousExpiry))) {
      throw Error('Invalid block revision')
    }
    previous = event.inventoryRevision
    previousExpiry = expiry
    if (expiry) {
      const parsed = expirySnapshot.safeParse(JSON.parse(event.seatSnapshot))
      if (!parsed.success || event.actorKey !== 'system:expiry' || event.roleKey !== 'system' ||
          event.requestHash !== digest(event.seatSnapshot)) throw Error('Invalid expiry receipt')
      const lines = parsed.data
      const generation = live.get(lines[0].seat)
      if (!generation?.expiresAt || generation.expiresAt > event.occurredAt || event.requestKey !== generation.commandId ||
          lines.length !== generation.members.size || new Set(lines.map(p=>p.seat)).size !== lines.length ||
          lines.some(p=>live.get(p.seat) !== generation || generation.members.get(p.seat) !== p.block)) {
        throw Error('Invalid expiry generation')
      }
      for (const p of lines) live.delete(p.seat)
      continue
    }
    const parsed = blockSnapshot.safeParse(JSON.parse(event.seatSnapshot))
    if (!parsed.success) throw Error('Invalid block snapshot')
    const lines = parsed.data
    const receipt = receipts.get(event.id)
    if (!receipt || receipt.slot !== null || receipt.cinemaKey !== show.cinemaId || !hash.safeParse(event.requestHash).success ||
        receipt.actorKey !== event.actorKey || receipt.roleKey !== event.roleKey || receipt.action !== event.action ||
        receipt.requestKey !== event.requestKey || receipt.requestHash !== event.requestHash ||
        receipt.settledBy !== event.actorKey || receipt.settledRole !== event.roleKey ||
        !receipt.settledAt || +receipt.settledAt !== +event.occurredAt || !(receipt.admitBefore > event.occurredAt) ||
        receipt.targets !== JSON.stringify(lines.map(p=>p.label))) throw Error('Invalid block receipt')
    receipts.delete(event.id)
    const ids = new Set(lines.map(p=>p.seat))
    if (ids.size !== lines.length || lines.some(p=>!seats.has(p.seat) || p.group.length !== ids.size ||
        lines.some(q=>!p.group.includes(q.seat)) || p.expiresAt !== lines[0].expiresAt)) throw Error('Incomplete block group')
    verifyBlockDigest(event,show.cinemaId,lines)
    if (event.action === 'block') {
      const group = byCommand.get(event.id)
      if (!group || group.length !== lines.length) throw Error('Incomplete block generation')
      const generation:Generation = {commandId:event.id, expiresAt:group[0].expiresAt, members:new Map()}
      for (const p of lines) {
        const block = group.find(b=>b.screeningSeatId === p.seat)
        if (!block || live.has(p.seat) || p.priorBlock !== null ||
            (block.expiresAt?.toISOString() ?? null) !== p.expiresAt) throw Error('Invalid block generation')
        generation.members.set(p.seat,block.id)
        live.set(p.seat,generation)
      }
      byCommand.delete(event.id)
    } else {
      const generation = live.get(lines[0].seat)
      if (event.action !== 'unblock' || !generation || generation.members.size !== lines.length ||
          lines.some(p=>p.expiresAt !== null || live.get(p.seat) !== generation ||
            generation.members.get(p.seat) !== p.priorBlock)) throw Error('Invalid unblock generation')
      for (const p of lines) live.delete(p.seat)
    }
  }
  if (receipts.size || byCommand.size) throw Error('Invalid orphan block history')
  checkPointers(rows,live)
  if (blocks.length && await tx.screeningSeat.count({where:{activeBlockId:{in:blocks.map(b=>b.id)}}}) !== live.size) {
    throw Error('Invalid foreign block pointer')
  }
  if (history) history[handoff] = {cinemaId:show.cinemaId,seats,live}
  return new Set(live.values())
}

// Check both directions, including a live hold whose last pointer disappeared.
export async function checkInventory(tx:Tx, screeningId:string, rows:Pointer[], history?:BlockRead) {
  const generations = await currentBlocks(tx,screeningId,rows,history)
  if (await tx.seatHold.count({where:{screeningId,status:{in:['released','expired','replaced']},exposure:{not:'none'}}})) {
    throw Error('Invalid retired hold exposure')
  }
  const active = await tx.seatHold.findMany({where:{screeningId,status:{in:['active','exposed']}},take:801})
  const groups = new Map<string,{hold:SeatHold; seats:Pointer[]; lines:Member[]}>()
  if (active.length > rows.length) throw Error('Invalid active hold count')
  for (const hold of active) groups.set(hold.id,{hold,seats:[],lines:[]})
  for (const row of rows) {
    if ((row.status === 'held') !== (row.activeHoldId !== null) ||
        (row.status === 'blocked') !== (row.activeBlockId !== null) || row.activeHoldId === '') throw Error('Invalid hold ownership')
    if (!row.activeHoldId) continue
    const group = groups.get(row.activeHoldId)
    if (!group) throw Error('Invalid hold ownership')
    group.seats.push(row)
  }
  if (!groups.size) return generations
  const holdIds = [...groups.keys()]
  if (await tx.screeningSeat.count({where:{activeHoldId:{in:holdIds}}}) !== rows.filter(p=>p.activeHoldId).length) {
    throw Error('Invalid foreign hold pointer')
  }
  const lines = await tx.holdSeat.findMany({where:{holdId:{in:holdIds}},take:801})
  if (lines.length > rows.length) throw Error('Invalid membership count')
  for (const line of lines) {
    const group = line.holdId && groups.get(line.holdId)
    if (!group) throw Error('Invalid membership owner')
    group.lines.push(line)
  }
  for (const group of groups.values()) checkMembers(screeningId,group.hold,group.lines,group.seats)
  return generations
}

async function retire(tx: Tx, screeningId: string, h: SeatHold, now: Date, status: 'expired'|'released'|'replaced') {
  if (h.exposure !== 'none' || h.status !== 'active') throw Error('Not releasable')
  const ids = await members(tx,screeningId,h)
  counted(await tx.seatHold.updateMany({where:{id:h.id,screeningId,guestProofHash:h.guestProofHash,version:h.version,
    activeKey:h.activeKey,status:'active',exposure:'none',expiresAt:status === 'expired' ? {lte:now} : {gt:now}},
    data:{status,activeKey:null,version:{increment:1}}}))
  counted(await tx.screeningSeat.updateMany({where:{screeningId,id:{in:ids},status:'held',activeHoldId:h.id},
    data:{status:'available',activeHoldId:null,revision:{increment:1}}}),ids.length)
}

async function checkedSeats(tx:Tx, screeningId:string, history?:BlockRead) {
  const rows = await tx.screeningSeat.findMany({where:{screeningId},take:801,
    select:{id:true,status:true,activeBlockId:true,activeHoldId:true,priceMinor:true}})
  return checkInventory(tx,screeningId,rows,history)
}

// A desk read can become a writer at a deadline. Never use its earlier
// projection as authority to expire a generation; fold again before writing.
async function expireBlocks(tx:Tx, screeningId:string, now:Date, revision:number, history?:BlockRead) {
  if (history?.[handoff] && [...history[handoff].live.values()].some(g=>g.expiresAt && g.expiresAt <= now)) {
    delete history[handoff]
    history = undefined
  }
  let expired = 0
  for (const {commandId,expiresAt,members:active} of await checkedSeats(tx,screeningId,history)) {
    if (!expiresAt || expiresAt > now) continue
    const members = await tx.seatBlock.findMany({where:{commandId},orderBy:{screeningSeatId:'asc'}})
    if (members.length !== active.size || members.some(b=>b.screeningId !== screeningId ||
        !b.screeningSeatId || active.get(b.screeningSeatId) !== b.id || +expiresAt !== Number(b.expiresAt))) throw Error('Incomplete block')
    expired++
    for (const block of members) {
      if (!block.expiresAt || block.expiresAt > now || !block.screeningSeatId) throw Error('Inconsistent block deadline')
      counted(await tx.screeningSeat.updateMany({where:{screeningId,id:block.screeningSeatId,status:'blocked',activeBlockId:block.id,activeHoldId:null},
        data:{status:'available',activeBlockId:null,revision:{increment:1}}}))
    }
    const seatSnapshot = JSON.stringify(members.map(b=>({seat:b.screeningSeatId,block:b.id})))
    await tx.blockEvent.create({data:{screeningId,actorKey:'system:expiry',roleKey:'system',requestKey:commandId,
      requestHash:digest(seatSnapshot),action:'expire',reason:'Scheduled block deadline reached',seatSnapshot,
      occurredAt:now,priorRevision:revision,inventoryRevision:revision+1}})
  }
  return expired
}

export async function sweep(tx:Tx, screeningId:string, now:Date, revision:number, history?:BlockRead) {
  const due = await tx.seatHold.findMany({where:{screeningId,status:'active',activeKey:{not:null},exposure:'none',expiresAt:{lte:now}},orderBy:{id:'asc'}})
  for (const h of due) await retire(tx,screeningId,h,now,'expired')
  const changes = due.length + await expireBlocks(tx,screeningId,now,revision,due.length ? undefined : history)
  if (changes) {
    if (history) delete history[handoff]
    await bump(tx,screeningId,revision)
  }
  return changes
}

export async function transact<T>(db:PrismaClient, body:(tx:Tx)=>Promise<T>) {
  for (let i=0;;i++) {
    try { return await db.$transaction(body,{isolationLevel:'ReadCommitted',timeout:15000}) }
    catch (error) {
      if (i >= 2 || (error as {code?:string})?.code !== 'P2034') throw error
    }
  }
}
// Callable by a future maintenance worker; same lock and fences as lazy expiry.
export async function expireScreening(db:PrismaClient, screeningId:string) {
  id.parse(screeningId)
  return transact(db,async tx => {
    const {now,revision} = await locked(tx,screeningId)
    const changes = await sweep(tx,screeningId,now,revision)
    if (changes) await checkedSeats(tx,screeningId)
    return changes
  })
}

async function ownerView(tx:Tx, show:Show, owner:string, now:Date) {
  const activeKey = digest(show.id+':'+owner)
  const hold = await tx.seatHold.findUnique({where:{activeKey}})
  if (!hold) return {hold:null,mine:null,activeKey,restricted:false}
  if (hold.guestProofHash !== owner || hold.screeningId !== show.id) throw Error('Wrong owner')
  if (hold.exposure !== 'none' || hold.status !== 'active' || hold.expiresAt <= now) return {hold,mine:null,activeKey,restricted:true}
  const ids = await members(tx,show.id,hold)
  const mode = hold.mode
  if (mode !== 'individual' && mode !== 'together') throw Error('Invalid party')
  const own = show.seats.filter(s => ids.includes(s.id))
  if (own.some(p => p.status !== 'held')) throw Error('Stale projection')
  // Private view only: current members are eligible for whole-group replacement.
  for (const p of own) p.status = 'available'
  if (!validParty(own,ids.length,mode) || hold.quoteSnapshot !== snapshot(show,ids,mode) || digest(hold.quoteSnapshot) !== hold.quoteHash) throw Error('Quote changed')
  // A reproducible locator, not authorization. The durable hold generation and
  // immutable inclusive quote already exist. Other parties' revisions are irrelevant.
  const reviewId = digest(JSON.stringify(['seat-review-v1',show.id,hold.id,hold.version,+hold.expiresAt,
    hold.quoteHash,show.startsAt,show.salesCloseMs,show.film,show.title,show.cinema,show.auditorium,
    show.format,show.language,show.captions,show.subtitleLanguage,show.audioDescription,show.runtime,show.rating,show.when]))
  const mine: MyHold = {id:hold.id,version:hold.version,reviewId,ids,mode,expires:+hold.expiresAt,
    canRefresh:!hold.refreshed && +hold.ceiling > +hold.expiresAt}
  return {hold,mine,activeKey,restricted:false}
}
function snapshot(show:Show,ids:string[],mode:string) {
  const lines = show.seats.filter(p => ids.includes(p.id)).map(p => ({id:p.id,label:p.label,kind:p.kind,
    space:p.spaceLabel,amount:p.priceMinor})).sort((a,b)=>a.id < b.id ? -1 : 1)
  return JSON.stringify({screening:show.id,geometry:show.geometryHash,version:show.layoutVersion,currency:show.currency,mode,lines})
}

const locator = z.string().uuid()
const pendingSlot = (screeningId:string, owner:string) => digest('attempt:'+screeningId+':'+owner)

async function finish(tx:Tx, attempt:HoldAttempt, state:Settlement['outcome'], committedHoldId:string|null = null) {
  if ((state === 'committed') !== !!committedHoldId || attempt.committedHoldId) throw Error('Invalid attempt target')
  const {id,screeningId,guestProofHash,requestKey,requestHash} = attempt
  if (!screeningId) throw Error('Missing screening')
  counted(await tx.holdAttempt.updateMany({where:{id,screeningId,guestProofHash,requestKey,requestHash,
    state:'pending',pendingKey:pendingSlot(screeningId,guestProofHash)},data:{state,pendingKey:null,committedHoldId}}))
}

// Phase one never touches inventory. Repeated preparation cannot renew a key.
// A different tab cannot displace a still-admissible command by preparing another.
export async function prepareAttempt(db:PrismaClient, screeningId:string, guestProofHash:string, input:HoldRequest) {
  id.parse(screeningId); hash.parse(guestProofHash)
  const cmd = request.parse(input)
  const identity = {screeningId,guestProofHash,requestKey:cmd.key}
  const requestHash = digest(JSON.stringify(cmd))
  const pendingKey = pendingSlot(screeningId,guestProofHash)
  return transact(db,async tx => {
    const {now} = await locked(tx,screeningId)
    const prior = await tx.holdAttempt.findUnique({where:{screeningId_guestProofHash_requestKey:identity}})
    if (prior) {
      if (prior.committedHoldId || prior.requestHash !== requestHash || prior.state !== 'pending' || prior.pendingKey !== pendingKey || prior.admitBefore <= now) return null
      return {key:cmd.key,admitBefore:+prior.admitBefore}
    }
    if (await tx.holdCommand.findUnique({where:{screeningId_guestProofHash_requestKey:identity}})) {
      throw Error('Missing historical attempt')
    }
    const pending = await tx.holdAttempt.findUnique({where:{pendingKey}})
    if (pending) {
      if (pending.screeningId !== screeningId || pending.guestProofHash !== guestProofHash || pending.state !== 'pending') {
        throw Error('Invalid pending attempt')
      }
      if (pending.admitBefore > now) return null
      if (await tx.holdCommand.findUnique({where:{screeningId_guestProofHash_requestKey:{
        screeningId,guestProofHash,requestKey:pending.requestKey,
      }}})) throw Error('Inconsistent pending receipt')
      await finish(tx,pending,'fenced')
    }
    const screening = await tx.screening.findFirst({where:{id:screeningId,status:'published',salesOpenAt:{lte:now},salesCloseAt:{gt:now}},select:{salesCloseAt:true}})
    if (!screening) return null
    // Server clock and immutable offer cutoff, never client timestamps. Keep
    // 15s after the 25s UI timeout for explicit resolution to win the lock.
    const admitBefore = new Date(Math.min(+now+40000,+screening.salesCloseAt))
    await tx.holdAttempt.create({data:{...identity,requestHash,pendingKey,operation:cmd.action,admitBefore,state:'pending'}})
    return {key:cmd.key,admitBefore:+admitBefore}
  })
}

// A new tab may discover the pending key without mutating it. Only a named
// resolution can fence a command. Delayed discovery cannot cancel a successor.
export async function discoverAttempt(db:PrismaClient, screeningId:string, owner:string) {
  id.parse(screeningId); hash.parse(owner)
  return transact(db,async tx => {
    await locked(tx,screeningId)
    const attempt = await tx.holdAttempt.findUnique({where:{pendingKey:pendingSlot(screeningId,owner)}})
    if (!attempt) return null
    if (attempt.screeningId !== screeningId || attempt.guestProofHash !== owner || attempt.state !== 'pending') throw Error('Invalid pending slot')
    return locator.parse(attempt.requestKey)
  })
}

// No command, expiry sweep or checkout write: a lost response can only be
// recovered by reading this exact generation again under the inventory lock.
export async function checkoutReview(db:PrismaClient, project:Projection, screeningId:string,
  owner:string, reviewId:string):Promise<CheckoutReview|null> {
  id.parse(screeningId); hash.parse(owner); hash.parse(reviewId)
  return transact(db,async tx=>{
    const {now} = await locked(tx,screeningId)
    if (await tx.holdAttempt.findUnique({where:{pendingKey:pendingSlot(screeningId,owner)}})) return null
    const show = await project(tx,screeningId,now)
    if (!show || show.id !== screeningId || !show.salesCloseMs || !Number.isSafeInteger(show.salesCloseMs) ||
        show.salesCloseMs <= +now || !(Date.parse(show.startsAt) >= show.salesCloseMs)) return null
    const {mine,hold} = await ownerView(tx,show,owner,now)
    if (!mine || !hold || mine.reviewId !== reviewId || !Number.isSafeInteger(mine.expires) ||
        mine.expires <= +now || mine.expires > show.salesCloseMs || !(mine.expires <= +hold.ceiling) ||
        !(+hold.startedAt <= +now) || !(mine.expires <= +hold.startedAt+12*minute)) return null
    const seats = show.seats.filter(p=>mine.ids.includes(p.id))
    const lines = seats.map(p=>({id:p.id,label:p.label,section:p.section,row:p.row,kind:p.kind,
      companionFor:p.spaceLabel,obstruction:p.obstruction,amountMinor:p.priceMinor}))
    const totalMinor = lines.reduce((sum,line)=>sum+line.amountMinor,0)
    if (!Number.isSafeInteger(totalMinor) || totalMinor < 0) throw Error('Invalid inclusive amount')
    return {reviewId,screeningId,expires:mine.expires,now:+now,currency:show.currency,totalMinor,
      mode:mine.mode,together:contiguous(seats),lines}
  })
}

// Resolution and delivery serialize on the same screening lock.
export async function resolveAttempt(db:PrismaClient, project:Projection, screeningId:string, owner:string, key:string) {
  return runSession(db,project,screeningId,owner,undefined,{key:locator.parse(key)})
}

// guestProofHash is resolved by the server from the HTTP-only credential. Never
// take an owner from the request body. Replays return CURRENT state, not old claims.
export async function seatSession(db:PrismaClient, project:Projection, screeningId:string, guestProofHash:string,
  input?:HoldRequest, requireSettled = false):Promise<HoldView|null> {
  return runSession(db,project,screeningId,guestProofHash,input,undefined,requireSettled)
}

async function runSession(db:PrismaClient, project:Projection, screeningId:string, guestProofHash:string,
  input?:HoldRequest, resolution?:{key:string}, requireSettled = false):Promise<HoldView|null> {
  id.parse(screeningId); hash.parse(guestProofHash)
  const cmd = input === undefined ? null : request.parse(input)
  return transact(db,async (tx):Promise<HoldView|null> => {
    const {now, revision} = await locked(tx,screeningId)
    const pendingKey = pendingSlot(screeningId,guestProofHash)
    // A checkout exit must not clear uncertainty or silently settle a command.
    // Check the pending slot and current ownership in the same locked read.
    if (requireSettled && (cmd || resolution || await tx.holdAttempt.findUnique({where:{pendingKey}}))) {
      throw Error('Unresolved seat change')
    }
    const requestKey = cmd?.key ?? resolution?.key
    const identity = {screeningId,guestProofHash,requestKey:requestKey ?? ''}
    const attempt = requestKey ? await tx.holdAttempt.findUnique({where:{screeningId_guestProofHash_requestKey:identity}})
      : null
    if (attempt && (attempt.screeningId !== screeningId || attempt.guestProofHash !== guestProofHash)) throw Error('Wrong attempt owner')
    if (requestKey && !attempt) throw Error('Unknown seat command')
    const requestHash = cmd ? digest(JSON.stringify(cmd)) : ''
    if (attempt && cmd && (attempt.requestHash !== requestHash || attempt.operation !== cmd.action)) throw Error('Command payload changed')
    let settlement: Settlement | undefined
    if (attempt) {
      const receipt = await tx.holdCommand.findUnique({where:{screeningId_guestProofHash_requestKey:{...identity,requestKey:attempt.requestKey}}})
      if (attempt.state !== 'pending' && attempt.pendingKey !== null) throw Error('Invalid terminal attempt')
      if (attempt.state === 'committed') {
        // A receipt belongs to the original generation, not necessarily the
        // currently active hold. Never resolve against a missing or foreign one.
        if (!receipt?.holdId || !hash.safeParse(receipt.requestHash).success || receipt.holdId !== attempt.committedHoldId ||
            receipt.requestHash !== attempt.requestHash || receipt.operation !== attempt.operation ||
            !Number.isInteger(receipt.inventoryRevision) || receipt.inventoryRevision < 2 || receipt.inventoryRevision > revision) throw Error('Unverified receipt')
        const target = await tx.seatHold.findUnique({where:{id:receipt.holdId},select:{screeningId:true,guestProofHash:true}})
        if (!target || target.screeningId !== screeningId || target.guestProofHash !== guestProofHash) throw Error('Invalid receipt owner')
        // Matching duplicate pointers alone cannot prove the generation. The
        // latest acquisition at the receipt revision must be its unique origin.
        const origin = await tx.holdCommand.findFirst({where:{screeningId,guestProofHash,
          operation:{in:['hold','replace']},inventoryRevision:{lte:receipt.inventoryRevision}},
          orderBy:{inventoryRevision:'desc'}})
        if (origin?.holdId !== receipt.holdId ||
            await tx.holdCommand.count({where:{holdId:receipt.holdId,operation:{in:['hold','replace']}}}) !== 1) {
          throw Error('Invalid receipt generation')
        }
        settlement = {key:attempt.requestKey,outcome:'committed'}
      } else {
        if (receipt || attempt.committedHoldId) throw Error('Inconsistent attempt')
        if (attempt.state === 'fenced') settlement = {key:attempt.requestKey,outcome:'fenced'}
        else if (attempt.state !== 'pending' || attempt.pendingKey !== pendingKey) throw Error('Invalid admission')
        else if (resolution || !(+attempt.admitBefore > +now)) {
          await finish(tx,attempt,'fenced')
          settlement = {key:attempt.requestKey,outcome:'fenced'}
        }
      }
    }
    const history = cmd || resolution ? undefined : blockRead(tx,screeningId,revision)
    const expired = await sweep(tx,screeningId,now,revision,history)
    const show = await project(tx,screeningId,now,expired ? undefined : history)
    if (!show || !show.salesCloseMs || show.salesCloseMs <= +now) {
      // A closed show may return before the projection validates inventory.
      if (expired) await checkedSeats(tx,screeningId)
      if (attempt && !settlement) await finish(tx,attempt,'fenced')
      return null
    }
    const {hold,mine,activeKey,restricted} = await ownerView(tx,show,guestProofHash,now)
    const result = (result:HoldView['result']):HoldView => ({show,mine,now:+now,result,settlement})
    if (!cmd) return result(restricted ? 'restricted' : 'current')
    if (!attempt) throw Error('Missing admission')
    if (settlement) return result(restricted ? 'restricted' : settlement.outcome === 'committed' ? 'replayed' : 'conflict')
    const refuse = async (reason:'conflict'|'limit'|'restricted') => {
      await finish(tx,attempt,'fenced')
      settlement = {key:cmd.key,outcome:'fenced'}
      return result(reason)
    }
    if (restricted) return refuse('restricted')
    if (cmd.hash !== show.geometryHash || cmd.layoutVersion !== show.layoutVersion || cmd.currency !== show.currency ||
        ((cmd.action === 'hold' || cmd.action === 'replace') && cmd.revision !== show.revision) || (cmd.action === 'hold' ? !!hold || !!cmd.prior :
          !hold || !cmd.prior || cmd.prior.id !== hold.id || cmd.prior.version !== hold.version)) return refuse('conflict')
    if ((cmd.action === 'refresh' || cmd.action === 'release') && (cmd.lines.length || cmd.mode !== mine?.mode)) return refuse('conflict')
    let holdId = hold?.id
    if (cmd.action === 'release' && hold) {
      await retire(tx,screeningId,hold,now,'released')
    } else if (cmd.action === 'refresh' && hold) {
      if (!mine?.canRefresh) return refuse('limit')
      const expiresAt = new Date(Math.min(+hold.ceiling,+hold.expiresAt+4*minute,show.salesCloseMs))
      if (expiresAt <= hold.expiresAt) return refuse('limit')
      counted(await tx.seatHold.updateMany({where:{id:hold.id,screeningId,guestProofHash,activeKey,version:hold.version,
        status:'active',exposure:'none',expiresAt:{gt:now},refreshed:false},data:{expiresAt,refreshed:true,version:{increment:1}}}))
    } else {
      const ids = cmd.lines.map(l => l.id)
      const seats = show.seats.filter(p => ids.includes(p.id))
      if (!validParty(seats,ids.length,cmd.mode) || seats.some(p => cmd.lines.find(l => l.id === p.id)?.amount !== p.priceMinor)) return refuse('conflict')
      // Guest cookies can rotate. Preserve a margin above one full party and allow non-growing swaps.
      const capacity = show.seats.filter(p => p.sellable && p.status !== 'blocked').length
      const otherHeld = show.seats.filter(p => p.status === 'held').length
      if (capacity > maxParty && otherHeld + ids.length > Math.floor(capacity*.9) && ids.length > (mine?.ids.length ?? 0)) return refuse('limit')
      // Bound successful acquisition churn even if cookie identities rotate.
      if (!hold && await tx.seatHold.count({where:{screeningId,startedAt:{gt:new Date(+now-minute)}}}) >= 60) return refuse('limit')
      // Cumulative wall-clock budget survives release/rehold. Require a clear
      // cooldown before a subsequent window. No refresh reset during a window.
      const last = await tx.seatHold.findFirst({where:{screeningId,guestProofHash},orderBy:[{startedAt:'desc'},{refreshed:'desc'}]})
      const window = last && +last.ceiling + 15*minute > +now ? last : null
      const ceiling = window?.ceiling ?? new Date(Math.min(+now+12*minute,show.salesCloseMs))
      const expiresAt = hold?.expiresAt ?? new Date(Math.min(+now+8*minute,+ceiling,show.salesCloseMs))
      if (!(+expiresAt > +now) || +expiresAt > +ceiling) return refuse('limit')
      if (await tx.holdCommand.count({where:{screeningId,guestProofHash}}) >= 24) return refuse('limit')
      if (hold) await retire(tx,screeningId,hold,now,'replaced')
      const quoteSnapshot = snapshot(show,ids,cmd.mode)
      const fresh = await tx.seatHold.create({data:{screeningId,guestProofHash,activeKey,status:'active',exposure:'none',
        mode:cmd.mode,startedAt:now,expiresAt,ceiling,version:1,refreshed:window?.refreshed ?? false,quoteSnapshot,quoteHash:digest(quoteSnapshot)}})
      holdId = fresh.id
      counted(await tx.holdSeat.createMany({data:seats.map(p=>({screeningId,holdId:fresh.id,screeningSeatId:p.id,
        amountMinor:p.priceMinor,accessGroup:p.kind === 'wheelchair_space' ? p.label : p.spaceLabel ?? ''}))}),ids.length)
      counted(await tx.screeningSeat.updateMany({where:{screeningId,id:{in:ids},status:'available',activeHoldId:null},
        data:{activeHoldId:fresh.id,status:'held',revision:{increment:1}}}),ids.length)
    }
    if (!holdId) throw Error('Missing hold identity')
    await bump(tx,screeningId,show.revision)
    await tx.holdCommand.create({data:{...identity,requestHash,operation:cmd.action,holdId,inventoryRevision:show.revision+1}})
    const next = await project(tx,screeningId,now)
    if (!next || next.revision !== show.revision+1) throw Error('Inventory readback failed')
    const current = await ownerView(tx,next,guestProofHash,now)
    if (current.restricted || (cmd.action === 'release' ? !!current.mine : current.mine?.id !== holdId)) throw Error('Hold readback failed')
    await finish(tx,attempt,'committed',holdId)
    return {show:next,now:+now,mine:current.mine,result:'changed',settlement:{key:cmd.key,outcome:'committed'}}
  })
}
