const test = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { fixture, customer, command } = require('./support/cinema.cjs')

const pair = ['s1','s2']
const rows = (f, ids) => f.data.screeningSeat.filter(p => ids.includes(p.id))
async function change(f, ids, minutes, reason) {
  const view = await f.desk()
  const blocks = view.seats.filter(p => ids.includes(p.id) && p.blockId).map(p => p.blockId)
  const input = { screeningId:'show', cinemaId:'c', key:randomUUID(), revision:view.revision,
    action:blocks.length ? 'unblock' : 'block', seats:ids, blocks, reason, minutes }
  assert.equal((await f.prepare(input)).outcome, 'prepared')
  const result = await f.deliver(input)
  assert.equal(result.outcome, 'changed')
  return { input, eventId:result.eventId }
}

async function supersede(ids) {
  const f = fixture()
  const first = await change(f, ids, 1, 'First service')
  const old = rows(f, ids).map(p => p.activeBlockId)
  const release = await change(f, ids, null, 'First repair complete')
  const current = await change(f, ids, null, 'New manual closure')
  return { f, first, release, current, old }
}

for (const ids of [['s3'], pair]) {
  const name = ids.join('+')
  for (const [damage, corrupt] of Object.entries({
    'retired timer': ({ f, old }) => rows(f, ids).forEach((p,i) => { p.activeBlockId = old[i] }),
    'all pointers lost': ({ f }) => rows(f, ids).forEach(p => Object.assign(p,{status:'available',activeBlockId:null})),
    'foreign screening': ({ f }) => { f.data.seatBlock.at(-1).screeningId = 'other' },
    'foreign seat claiming current block': ({ f }) => f.data.screeningSeat.push({
      ...rows(f,ids)[0], id:'foreignSeat', screeningId:'elsewhere',
    }),
    'foreign extra member': ({ f }) => f.data.seatBlock.push({ ...f.data.seatBlock.at(-1), id:'stray', screeningId:'elsewhere', screeningSeatId:'other' }),
    'changed reason': ({ f }) => { f.data.blockEvent.at(-1).reason = 'Wrong reason' },
    'coordinated digest substitution': ({ f }) => {
      f.data.blockEvent.at(-1).requestHash = f.data.blockAttempt.at(-1).requestHash = 'a'.repeat(64)
    },
    'foreign event': ({ f }) => { f.data.blockEvent.at(-1).screeningId = 'other' },
    'foreign receipt': ({ f }) => { f.data.blockAttempt.at(-1).cinemaKey = 'other' },
    'wrong receipt generation': ({ f, first }) => { f.data.blockAttempt.at(-1).eventId = first.eventId },
    'missing committed attempt': ({ f }) => f.data.blockAttempt.pop(),
    'missing release event': ({ f }) => f.data.blockEvent.splice(1,1),
    'wrong prior block': ({ f }) => {
      const event = f.data.blockEvent[1]
      const snapshot = JSON.parse(event.seatSnapshot)
      snapshot[0].priorBlock = 'other'
      event.seatSnapshot = JSON.stringify(snapshot)
    },
  })) {
    test(name + ' refuses ' + damage + ' without changing inventory', async () => {
      const setup = await supersede(ids)
      const { f, current } = setup
      const guest = await customer(f)
      const intent = command(await guest.read(), 'hold', ids)
      f.advance(60000)
      await guest.prepare(intent)
      corrupt(setup)
      const before = structuredClone(f.data)
      await assert.rejects(f.expire(), /Invalid|Incomplete|Unknown/)
      await assert.rejects(guest.read(), /Invalid|Incomplete|Unknown/)
      await assert.rejects(guest.deliver(intent), /Invalid|Incomplete|Unknown/)
      await assert.rejects(f.desk(), /unavailable/)
      await assert.rejects(f.settle(current.input.key), /unverified/)
      await assert.rejects(f.deliver(current.input), /not confirmed/)
      assert.deepEqual(f.data, before)
    })
  }

  test(name + ' refuses retired generation restored after worker expiry', async () => {
    const f = fixture(), guest = await customer(f)
    await change(f, ids, 1, 'Timed closure')
    const old = rows(f, ids).map(p=>p.activeBlockId)
    f.advance(60000)
    assert.equal(await f.expire(),1)
    await change(f, ids, null, 'Indefinite closure')
    rows(f,ids).forEach((p,i)=>{ p.activeBlockId = old[i] })
    const before = structuredClone(f.data)
    await assert.rejects(f.expire(), /Invalid/)
    await assert.rejects(guest.read(), /Invalid/)
    await assert.rejects(f.desk(), /unavailable/)
    assert.deepEqual(f.data, before)
  })

  test(name + ' retired timer cannot return after manual unblock alone', async () => {
    const f = fixture()
    await change(f, ids, 1, 'Repair')
    const old = rows(f, ids).map(p=>p.activeBlockId)
    await change(f, ids, null, 'Cleared')
    rows(f,ids).forEach((p,i)=>Object.assign(p,{status:'blocked',activeBlockId:old[i]}))
    f.advance(60000)
    const before = structuredClone(f.data)
    await assert.rejects(f.expire(), /Invalid/)
    await assert.rejects(f.desk(), /unavailable/)
    assert.deepEqual(f.data, before)
  })

  test(name + ' exact historical receipts never move the new generation', async () => {
    const { f, first, release, current } = await supersede(ids)
    const before = structuredClone(f.data)
    f.advance(60000)
    assert.equal(await f.expire(), 0)
    for (const { input, eventId } of [first, release, current]) {
      for (const result of [await f.settle(input.key), await f.deliver(input)]) {
        assert.equal(result.outcome, 'replayed')
        assert.equal(result.eventId, eventId)
        for (const p of result.seats.filter(p=>ids.includes(p.id))) assert.equal(p.reason, 'New manual closure')
      }
    }
    await assert.rejects(f.deliver({ ...first.input, reason:'Changed reason' }), /not confirmed/)
    f.revoke()
    await assert.rejects(f.settle(first.input.key), /unverified/)
    await assert.rejects(f.deliver(current.input), /not confirmed/)
    assert.deepEqual(f.data, before)
    const rival = await customer(f)
    const intent = command(await rival.read(), 'hold', ids)
    await rival.prepare(intent)
    assert.equal((await rival.deliver(intent)).result, 'conflict')
  })

  test(name + ' rejects premature system expiry even with a matching generation', async () => {
    const f = fixture(), guest = await customer(f)
    await change(f, ids, 1, 'Timed repair')
    f.advance(60000)
    assert.equal(await f.expire(),1)
    f.data.blockEvent.at(-1).occurredAt = f.data.blockEvent[0].occurredAt
    const before = structuredClone(f.data)
    await assert.rejects(f.expire(), /Invalid expiry/)
    await assert.rejects(guest.read(), /Invalid expiry/)
    assert.deepEqual(f.data,before)
  })

  test(name + ' expiry retires only once and permits subsequent guest ownership', async () => {
    const f = fixture(), guest = await customer(f)
    const first = await change(f, ids, 1, 'Timed service')
    f.advance(60000)
    assert.deepEqual(await Promise.all([f.expire(), f.expire()]), [1,0])
    const held = await guest.send(command(await guest.read(), 'hold', ids))
    assert.equal((await f.settle(first.input.key)).eventId, first.eventId)
    assert.deepEqual((await guest.read()).mine, held.mine)
    assert.deepEqual(f.data.blockEvent.map(e=>e.action), ['block','expire'])
  })
}

test('reverse seat and block input orders retain their exact receipt', async () => {
  const f = fixture()
  const first = await change(f, [...pair].reverse(), undefined, 'Manual closure')
  const release = await change(f, [...pair].reverse(), null, 'Cleared')
  assert.equal((await f.deliver(first.input)).eventId, first.eventId)
  assert.equal((await f.settle(release.input.key)).eventId, release.eventId)
  assert.deepEqual(f.data.blockEvent.map(e=>e.action), ['block','unblock'])
})

test('older orderless snapshots verify against original digests without rewriting history', async () => {
  const f = fixture()
  const first = await change(f, [...pair].reverse(), 1, 'First inspection')
  await change(f, [...pair].reverse(), null, 'Cleared')
  await change(f, pair, null, 'New closure')
  for (const event of f.data.blockEvent) {
    const lines = JSON.parse(event.seatSnapshot)
    for (const line of lines) { delete line.seatIndex; delete line.blockIndex }
    event.seatSnapshot = JSON.stringify(lines)
  }
  const before = structuredClone(f.data)
  f.advance(60000)
  assert.equal(await f.expire(), 0)
  assert.equal((await f.deliver(first.input)).eventId, first.eventId)
  assert.deepEqual(f.data, before)
})

test('expiry rejects a foreign pointer to the local timed generation', async () => {
  const f = fixture()
  await change(f, pair, 1, 'Timed closure')
  f.data.screeningSeat.push({ ...rows(f,pair)[0], id:'foreignSeat', screeningId:'elsewhere' })
  f.advance(60000)
  const before = structuredClone(f.data)
  await assert.rejects(f.expire(), /Invalid/)
  assert.deepEqual(f.data, before)
})

test('expiry rejects an exposed hold whose pointers were replaced by a timed generation', async () => {
  const f = fixture(), guest = await customer(f)
  await guest.send(command(await guest.read(), 'hold', pair))
  f.data.seatHold[0].exposure = 'unknown'
  const other = fixture()
  await change(other, pair, 1, 'Timed closure')
  for (const name of ['blockAttempt','blockEvent','seatBlock','screeningSeat']) {
    f.data[name] = structuredClone(other.data[name])
  }
  f.advance(60000)
  const before = structuredClone(f.data)
  await assert.rejects(f.expire(), /Invalid/)
  assert.deepEqual(f.data, before)
})

test('mixed pair cannot expire, including alongside a due valid generation', async () => {
  const { f, old } = await supersede(pair)
  await change(f, ['s3'], 1, 'Separate closure')
  rows(f, pair)[0].activeBlockId = old[0]
  f.advance(60000)
  const before = structuredClone(f.data)
  await assert.rejects(f.expire())
  assert.deepEqual(f.data, before)
})

test('foreign pointer into an exposed pair blocks staff, worker and checkout', async () => {
  const f = fixture(), guest = await customer(f)
  const held = await guest.send(command(await guest.read(), 'hold', pair))
  f.data.seatHold[0].exposure = 'pending'
  f.data.screeningSeat.push({ ...rows(f,pair)[0], id:'foreignSeat', screeningId:'elsewhere' })
  const before = structuredClone(f.data)
  await assert.rejects(f.desk(), /unavailable/)
  await assert.rejects(f.expire(), /Invalid/)
  await assert.rejects(guest.actions.reviewCheckout('show',guest.binding,held.mine.reviewId), /Invalid foreign hold pointer/)
  assert.deepEqual(f.data,before)
})

test('two disjoint groups can expire at the same revision', async () => {
  const f = fixture()
  await change(f, pair, 1, 'Rail service')
  await change(f, ['s3'], 1, 'Seat repair')
  f.advance(60000)
  assert.equal(await f.expire(), 2)
  assert.equal(f.data.blockEvent[2].inventoryRevision, f.data.blockEvent[3].inventoryRevision)
  assert((await f.desk()).seats.every(p => p.status === 'available'))
  await change(f, pair, null, 'Manual inspection')
  assert.equal(await f.expire(), 0)
})

test('refresh, replace and release receipts resolve to original generations after a rival hold', async () => {
  const f = fixture(), guest = await customer(f), rival = await customer(f)
  let current = await guest.read()
  const requests = []
  for (const [action, ids] of [['hold',pair], ['refresh',[]], ['replace',['s3','s4']], ['release',[]]]) {
    const request = command(current,action,ids)
    requests.push(request)
    current = await guest.send(request)
  }
  const other = await rival.send(command(await rival.read(),'hold',pair))
  const before = structuredClone(f.data)
  for (const input of requests) {
    const resolved = await guest.actions.recoverHold('show',guest.binding,input.key)
    assert.deepEqual(resolved.settlement, {key:input.key,outcome:'committed'})
    assert.equal(resolved.mine,null)
    assert.equal((await guest.deliver(input)).result,'replayed')
  }
  assert.deepEqual((await rival.read()).mine,other.mine)
  assert.deepEqual(f.data,before)
})

test('retargeting both guest receipt fields cannot substitute another generation', async () => {
  const f = fixture(), guest = await customer(f)
  const input = command(await guest.read(), 'hold', pair)
  const held = await guest.send(input)
  const next = await guest.send(command(held, 'replace', ['s3','s4']))
  f.data.holdCommand[0].holdId = f.data.holdAttempt[0].committedHoldId = next.mine.id
  const before = structuredClone(f.data)
  await assert.rejects(guest.actions.recoverHold('show', guest.binding, input.key), /receipt/i)
  await assert.rejects(guest.deliver(input), /receipt/i)
  assert.deepEqual(f.data, before)
})

test('contradictory released exposure with missing pointers does not unlock a pair', async () => {
  const f = fixture(), guest = await customer(f), rival = await customer(f)
  await guest.send(command(await guest.read(), 'hold', pair))
  Object.assign(f.data.seatHold[0], { status:'released', exposure:'unknown', activeKey:null })
  rows(f, pair).forEach(p=>Object.assign(p,{status:'available',activeHoldId:null}))
  const before = structuredClone(f.data)
  await assert.rejects(rival.read(), /Invalid/)
  await assert.rejects(f.desk(), /unavailable/)
  assert.deepEqual(f.data, before)
})
