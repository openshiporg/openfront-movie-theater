const test = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { fixture, customer, command, load } = require('./support/cinema.cjs')
const pair = ['s1', 's2']

// Run Keystone's actual field factories. Only GraphQL type handles are
// stand-ins; no database, schema generation or Keystone application startup.
const core = require('@keystone-6/core')
const fields = require('@keystone-6/core/fields')
const { cinemaModels } = load('keystone/models/cinema.ts', {
  '@keystone-6/core': core, '@keystone-6/core/fields': fields,
  './trackingFields': load('keystone/models/trackingFields.ts', { '@keystone-6/core/fields': fields }),
})
const types = { where: core.graphql.String, uniqueWhere: core.graphql.String,
  output: core.graphql.String, relateTo: { one: {} } }
const lists = Object.fromEntries([...Object.keys(cinemaModels), 'User'].map(name => [name, { types }]))
function dbField(listKey, fieldKey) {
  return cinemaModels[listKey].fields[fieldKey]({ provider:'postgresql', listKey, fieldKey, lists }).dbField
}

test('required owned links tighten both fields, not conditional pointers or virtual inverses', () => {
  const optional = new Set(['LayoutSeat.space', 'ScreeningSeat.activeHold', 'ScreeningSeat.activeBlock', 'BlockAttempt.event', 'HoldAttempt.committedHold'])
  let required = 0
  for (const [name, list] of Object.entries(cinemaModels)) {
    for (const check of Object.values(list.access.operation)) assert.equal(check(), false)
    for (const key of Object.keys(list.fields)) {
      const field = dbField(name, key)
      if (field.kind !== 'relation') continue
      assert.equal(field.mode, 'one')
      assert(field.list === 'User' || cinemaModels[field.list])
      const path = name + '.' + key
      if (optional.delete(path)) { assert.equal(field.extendPrismaSchema, undefined); continue }
      const transform = field.extendPrismaSchema
      assert.equal(typeof transform, 'function', path)
      const tag = name + '_' + key
      const inverse = 'from_' + tag + ' ' + name + '[] @relation("' + tag + '")'
      assert.equal(transform(inverse), inverse)
      const relation = key + ' ' + field.list + '? @relation("' + tag + '", fields: [' + key + 'Id], references: [id])'
      const scalar = key + 'Id String? @map("' + key + '") '
      const index = '@@index([' + key + 'Id])'
      const owned = [relation, scalar, index].join('\n')
      assert.equal(transform(owned), owned.replaceAll('?', ''))
      for (const malformed of [relation, relation + '\n' + scalar, owned + '\n' + index,
        owned.replace(index, '@@index([otherId])'), owned.replace('@map("', '@map("other_'),
        owned.replace('fields: [', 'fields: [other_'), owned.replace('String?', 'Int?'),
        owned.replace('references: [id]', 'references: [code]'), inverse + '\n' + index,
        inverse.replace('[]', '?'), inverse.replace('@relation("', '@relation("wrong_')]) {
        assert.throws(() => transform(malformed), /Unexpected Keystone relationship shape/)
      }
      required++
    }
  }
  assert.equal(optional.size, 0)
  assert.equal(required, 23)
})

test('compound keys use actual relation scalars and preserve historical generations', () => {
  const expected = {
    Screening: ['auditoriumId, startsAt'],
    ScreeningSeat: ['screeningId, layoutSeatId'],
    SeatHold: ['screeningId, id'],
    HoldSeat: ['holdId, screeningSeatId', 'screeningId, holdId, screeningSeatId'],
    SeatBlock: ['screeningId, screeningSeatId, id', 'commandId, screeningSeatId'],
    HoldAttempt: ['screeningId, guestProofHash, requestKey'],
    HoldCommand: ['screeningId, guestProofHash, requestKey'],
    BlockEvent: ['screeningId, actorKey, requestKey'],
  }
  for (const [list, keys] of Object.entries(expected)) {
    const fragment = cinemaModels[list].db.extendPrismaSchema('}')
    const actual = [...fragment.matchAll(/@@unique\(\[([^\]]+)\]\)/g)].map(m => m[1])
    assert.deepEqual(actual, keys)
    for (const key of keys.flatMap(k => k.split(', '))) {
      if (key === 'id') continue
      if (key.endsWith('Id')) assert.equal(dbField(list, key.slice(0,-2)).kind, 'relation')
      else assert.equal(dbField(list, key).kind, 'scalar')
    }
  }
})

test('live slots are nullable unique, durable identities and inventory values are required', () => {
  for (const [list, key] of [['SeatHold','activeKey'], ['HoldAttempt','pendingKey'], ['BlockAttempt','slot']]) {
    const field = dbField(list,key)
    assert.equal(field.mode, 'optional')
    assert.equal(field.index, 'unique')
  }
  for (const list of ['HoldCommand','HoldAttempt','BlockAttempt','BlockEvent']) {
    for (const key of ['requestHash','requestKey']) assert.equal(dbField(list,key).mode, 'required')
  }
  for (const key of ['revision','priceMinor','status']) assert.equal(dbField('ScreeningSeat',key).mode, 'required')
})

async function heldPair() {
  const f = fixture(), guest = await customer(f)
  const input = command(await guest.read(), 'hold', pair)
  const held = await guest.send(input)
  return { f, guest, input, held }
}

for (const [name, damage] of Object.entries({
  'owner row missing': d => d.seatHold.pop(),
  'owner from another screening': d => { d.seatHold[0].screeningId = 'other' },
  'inactive owner': d => { d.seatHold[0].status = 'released' },
  'missing active key': d => { d.seatHold[0].activeKey = null },
  'empty hold pointer': d => { d.screeningSeat[0].activeHoldId = '' },
  'empty block pointer': d => { d.screeningSeat[2].activeBlockId = '' },
  'missing companion membership': d => d.holdSeat.pop(),
  'duplicate member': d => d.holdSeat.push({ ...d.holdSeat[0] }),
  'all pointers lost': d => d.screeningSeat.forEach(p=>Object.assign(p,{status:'available',activeHoldId:null})),
  'extra foreign member': d => d.holdSeat.push({ ...d.holdSeat[0], screeningId:'other', screeningSeatId:'other' }),
  'membership references foreign screening': d => { d.holdSeat[1].screeningId = 'other' },
  'membership missing seat': d => { d.holdSeat[1].screeningSeatId = null },
  'companion references another space': d => { d.holdSeat[1].accessGroup = 'A3' },
  'held amount differs': d => { d.holdSeat[1].amountMinor++ },
  'available despite active membership': d => Object.assign(d.screeningSeat[1], { status: 'available', activeHoldId: null }),
  'two current owners': d => { d.screeningSeat[0].activeBlockId = 'other' },
})) {
  test('inventory rejects ' + name + ' for another guest and staff', async () => {
    const { f } = await heldPair()
    const rival = await customer(f)
    damage(f.data)
    const before = structuredClone(f.data)
    await assert.rejects(rival.read(), /Invalid|Unknown|Inconsistent/)
    await assert.rejects(f.desk(), /Seat operations unavailable/)
    assert.deepEqual(f.data, before)
  })
}

for (const [name, damage] of Object.entries({
  'missing target': d => { d.holdCommand[0].holdId = null },
  'unknown target': d => { d.holdCommand[0].holdId = d.holdAttempt[0].committedHoldId = 'missing' },
  'missing attempt target': d => { d.holdAttempt[0].committedHoldId = null },
  'missing receipt': d => d.holdCommand.pop(),
  'foreign guest': d => {
    d.seatHold.push({ ...d.seatHold[0], id:'other', guestProofHash:'a'.repeat(64), activeKey:null, status:'released' })
    d.holdCommand[0].holdId = d.holdAttempt[0].committedHoldId = 'other'
  },
  'foreign screening': d => {
    d.seatHold.push({ ...d.seatHold[0], id:'other', screeningId:'other', activeKey:null, status:'released' })
    d.holdCommand[0].holdId = d.holdAttempt[0].committedHoldId = 'other'
  },
  'future revision': d => { d.holdCommand[0].inventoryRevision += 10 },
  'terminal pending slot': d => { d.holdAttempt[0].pendingKey = 'stale' },
})) {
  test('guest recovery refuses receipt with ' + name, async () => {
    const { f, guest, input } = await heldPair()
    damage(f.data)
    const before = structuredClone(f.data)
    await assert.rejects(guest.actions.recoverHold('show', guest.binding, input.key), /receipt|attempt/i)
    assert.deepEqual(f.data, before)
  })
}

test('old valid receipt returns current successor, not historical ownership', async () => {
  const { guest, input, held } = await heldPair()
  const next = await guest.send(command(held, 'replace', ['s3','s4']))
  const recovered = await guest.actions.recoverHold('show', guest.binding, input.key)
  assert.equal(recovered.settlement.outcome, 'committed')
  assert.deepEqual(recovered.mine, next.mine)
})

test('expiry cannot fence a pending command with a contradictory receipt', async () => {
  const { f, guest, held } = await heldPair()
  const release = command(held, 'release')
  await guest.prepare(release)
  f.data.holdCommand.push({ ...f.data.holdCommand[0], requestKey:release.key })
  f.advance(40000)
  const before = structuredClone(f.data)
  await assert.rejects(guest.prepare(command(held, 'refresh')), /Inconsistent pending receipt/)
  assert.deepEqual(f.data, before)
})

test('a receipt without its original attempt cannot be admitted as a fresh request', async () => {
  const { f, guest, input } = await heldPair()
  f.data.holdAttempt.pop()
  const before = structuredClone(f.data)
  await assert.rejects(guest.prepare(input), /attempt/i)
  assert.deepEqual(f.data, before)
})

test('guest resolution cannot validate an unrelated historical hold from the same guest', async () => {
  const { f, guest, input, held } = await heldPair()
  const successor = await guest.send(command(held, 'replace', ['s3','s4']))
  f.data.holdCommand[0].holdId = successor.mine.id
  const before = structuredClone(f.data)
  await assert.rejects(guest.actions.recoverHold('show', guest.binding, input.key), /receipt/i)
  assert.deepEqual(f.data, before)
})

test('invalid protected membership prevents expiry from freeing even one seat', async () => {
  const { f, guest } = await heldPair()
  f.data.holdSeat[1].holdId = null
  const before = structuredClone(f.data)
  f.advance(480000)
  await assert.rejects(guest.read(), /Invalid hold group/)
  assert.deepEqual(f.data, before)
})

for (const exposure of ['pending','unknown','exposed']) {
  test('whole ' + exposure + ' pair remains locked past expiry', async () => {
    const { f, guest } = await heldPair()
    if (exposure === 'exposed') f.data.seatHold[0].status = exposure
    else f.data.seatHold[0].exposure = exposure
    const before = structuredClone(f.data)
    f.advance(480000)
    const owner = await guest.read()
    assert.equal(owner.result, 'restricted')
    assert.equal(owner.mine, null)
    assert.deepEqual((await f.desk()).seats.slice(0,2).map(p=>p.status), ['held','held'])
    const rival = await customer(f)
    const other = await rival.read()
    assert.deepEqual(other.show.seats.slice(0,2).map(p=>p.status), ['held','held'])
    assert(!JSON.stringify(other).includes(f.data.seatHold[0].guestProofHash))
    assert.deepEqual(f.data, before)
  })
}

async function blockedPair(minutes = null) {
  const f = fixture()
  const input = { screeningId:'show', cinemaId:'c', revision:(await f.desk()).revision, key:randomUUID(),
    action:'block', reason:'Repair inspection', seats:pair, blocks:[], minutes }
  await f.prepare(input)
  assert.equal((await f.deliver(input)).outcome, 'changed')
  return { f, input }
}

for (const [name, damage] of Object.entries({
  'missing block event': d => d.blockEvent.pop(),
  'foreign event': d => { d.blockEvent[0].screeningId = 'other' },
  'wrong event action': d => { d.blockEvent[0].action = 'unblock' },
  'missing block member': d => d.seatBlock.pop(),
  'extra block member': d => d.seatBlock.push({ ...d.seatBlock[0], id:'extra', screeningSeatId:'s3' }),
  'cross-screening block member': d => { d.seatBlock[0].screeningId = 'other' },
  'block points at different position': d => { d.seatBlock[0].screeningSeatId = 's4' },
  'split active cluster': d => Object.assign(d.screeningSeat[1], { status:'available', activeBlockId:null }),
  'wrong recorded group': d => { d.blockEvent[0].seatSnapshot = '[]' },
  'wrong deadline': d => { d.seatBlock[1].expiresAt = new Date('2027-01-01T01:00:00Z') },
})) {
  test('inventory rejects ' + name, async () => {
    const { f } = await blockedPair()
    const guest = await customer(f)
    damage(f.data)
    const before = structuredClone(f.data)
    await assert.rejects(guest.read(), /Invalid|Unknown|Incomplete|Inconsistent/)
    await assert.rejects(f.desk(), /Seat operations unavailable/)
    assert.deepEqual(f.data, before)
  })
}

for (const [name, damage] of Object.entries({
  'publisher absent': d => { d.screening[0].publishedById = null },
  'cinema absent': d => { d.screening[0].cinema = null },
  'presentation absent': d => { d.screening[0].presentation = null },
  'film absent': d => { d.screening[0].presentation.film = null },
  'room belongs to different cinema': d => { d.screening[0].auditorium.cinemaId = 'other' },
  'layout belongs to different room': d => { d.screening[0].layout.auditoriumId = 'other' },
  'inventory seat disconnected': d => { d.screeningSeat[0].layoutSeat = null },
  'seat belongs to different layout': d => { d.screeningSeat[0].layoutSeat.layoutId = 'other' },
  'companion belongs to different layout': d => { d.screeningSeat[1].layoutSeat.space.layoutId = 'other' },
  'orphaned space pointer': d => { d.screeningSeat[1].layoutSeat.spaceId = null },
  'wrong inventory layout pointer': d => { d.screeningSeat[0].layoutSeatId = 'layout2' },
})) {
  test('published screening unavailable: ' + name, async () => {
    const f = fixture(), guest = await customer(f)
    damage(f.data)
    const before = structuredClone(f.data)
    const result = await guest.read().catch(error => {
      assert.match(error.message, /Layout mismatch|Invalid screening/)
      return null
    })
    assert.equal(result, null)
    await assert.rejects(f.desk(), /Seat operations unavailable/)
    assert.deepEqual(f.data, before)
  })
}

test('timed block expires together, keeping historical audit and replay separate', async () => {
  const { f, input } = await blockedPair(1)
  const guest = await customer(f)
  f.advance(59999)
  const visible = await guest.read()
  assert.deepEqual(visible.show.seats.slice(0,2).map(p=>p.status), ['blocked','blocked'])
  for (const privateValue of [input.reason, input.key, f.data.blockEvent[0].id]) {
    assert(!JSON.stringify(visible).includes(privateValue))
  }
  f.advance(1)
  const replay = await f.settle(input.key)
  assert.equal(replay.outcome, 'replayed')
  assert.deepEqual(replay.seats.slice(0,2).map(p=>p.status), ['available','available'])
  assert.deepEqual(f.data.blockEvent.map(e=>e.action), ['block','expire'])
  assert.equal(f.data.seatBlock.length, 2)
})

test('staff event without its attempt cannot be prepared again', async () => {
  const { f, input } = await blockedPair()
  f.data.blockAttempt.pop()
  const before = structuredClone(f.data)
  await assert.rejects(f.prepare(input), /Could not prepare/)
  assert.deepEqual(f.data, before)
})

test('staff receipt cannot claim a future inventory revision', async () => {
  const { f, input } = await blockedPair()
  f.data.blockEvent[0].inventoryRevision++
  await assert.rejects(f.settle(input.key), /unverified/)
})

test('staff receipt must link to the original event', async () => {
  const { f, input } = await blockedPair()
  f.data.blockAttempt[0].eventId = null
  await assert.rejects(f.settle(input.key), /unverified/)
})
