const test = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { fixture, customer, command } = require('./support/cinema.cjs')
const { picker, desk, flush } = require('./support/picker.cjs')

const pair = ['s1', 's2'] // A1 wheelchair space, A2 linked companion
const ordinary = ['s3', 's4']

function assertOwner(f, mine) {
  const active = f.data.screeningSeat.filter(row => row.activeHoldId === mine.id)
  assert.deepEqual(active.map(row => row.id), mine.ids)
  for (const seat of active) {
    assert.equal(seat.status, 'held')
    assert.equal(seat.activeBlockId, null)
  }
}

for (const first of ['pair', 'space']) {
  test('competing holds: ' + first + ' wins without an orphan companion', async () => {
    const f = fixture()
    const a = await customer(f)
    const b = await customer(f)
    const view = await a.read()
    const one = command(view, 'hold', pair)
    const two = command(await b.read(), 'hold', ['s1'])
    await Promise.all([a.prepare(one), b.prepare(two)])
    assert.equal(one.revision, two.revision)
    const jobs = [() => a.deliver(one), () => b.deliver(two)]
    if (first === 'space') jobs.reverse()
    const [winner, loser] = await Promise.all(jobs.map(run => run()))
    assert.equal(winner.result, 'changed')
    assert.equal(loser.result, 'conflict')
    assert.equal(loser.mine, null)
    assert.deepEqual(winner.mine.ids, first === 'pair' ? pair : ['s1'])
    assertOwner(f, winner.mine)
    const other = first === 'pair' ? b : a
    const orphan = command(await other.read(), 'hold', ['s2'])
    await other.prepare(orphan)
    assert.equal((await other.deliver(orphan)).result, 'conflict')
    assert.equal(f.data.holdCommand.length, 1)
    assert.equal(f.data.screening[0].inventoryRevision, view.show.revision + 1)
    assertOwner(f, winner.mine)
  })
}

test('two guests selecting the full linked pair cannot split it or acquire twice', async () => {
  const f = fixture()
  const guests = await Promise.all([customer(f), customer(f)])
  const inputs = await Promise.all(guests.map(async guest => command(await guest.read(), 'hold', pair)))
  await Promise.all(guests.map((guest, i) => guest.prepare(inputs[i])))
  const results = await Promise.all(guests.map((guest, i) => guest.deliver(inputs[i])))
  assert.deepEqual(results.map(r => r.result).sort(), ['changed', 'conflict'])
  const winner = results.find(r => r.mine)
  assert.deepEqual(winner.mine.ids, pair)
  assertOwner(f, winner.mine)
  assert.equal(f.data.holdSeat.length, 2)
  assert.equal(f.data.holdCommand.length, 1)
})

async function staffInput(f) {
  const desk = await f.desk()
  const blocks = desk.seats.filter(p => pair.includes(p.id) && p.blockId).map(p => p.blockId)
  const input = {
    screeningId: 'show', cinemaId: 'c', revision: desk.revision, key: randomUUID(),
    action: blocks.length ? 'unblock' : 'block', reason: blocks.length ? 'Inspection complete' : 'Inspect rail',
    seats: pair, blocks, minutes: null,
  }
  assert.equal((await f.prepare(input)).outcome, 'prepared')
  return input
}

for (const operation of ['block', 'unblock']) {
  for (const first of ['settle', 'deliver', 'deadline']) {
    test('delayed staff ' + operation + ': ' + first + ' first', async () => {
      const f = fixture()
      if (operation === 'unblock') {
        assert.equal((await f.deliver(await staffInput(f))).outcome, 'changed')
      }
      const input = await staffInput(f)
      assert.equal(input.action, operation)
      assert.equal((await f.desk()).pendingKey, input.key)
      const settle = () => f.settle(input.key)
      const deliver = () => f.deliver(input)
      if (first === 'deadline') f.advance(40000)
      const [result, resolution] = first === 'settle'
        ? await Promise.all([settle(), deliver()]) : await Promise.all([deliver(), settle()])
      const committed = first === 'deliver'
      assert.equal(result.outcome, committed ? 'changed' : 'retired')
      assert.equal(resolution.outcome, committed ? 'replayed' : 'retired')
      assert.equal(f.data.blockEvent.filter(e => e.requestKey === input.key).length, Number(committed))
      const blocked = committed === (operation === 'block')
      const guest = await customer(f)
      const view = await guest.read()
      const seats = view.show.seats.filter(p => pair.includes(p.id))
      assert.deepEqual(seats.map(p => p.status), Array(2).fill(blocked ? 'blocked' : 'available'))
      if (!blocked) assertOwner(f, (await guest.send(command(view, 'hold', pair))).mine)
      const before = structuredClone(f.data)
      f.advance(60000)
      assert.equal((await deliver()).outcome, committed ? 'replayed' : 'retired')
      assert.deepEqual(f.data, before, 'late command cannot touch current ownership or repeat the audit')
    })
  }
}

for (const action of ['block', 'unblock']) {
  test('desk reload retires an in-flight ' + action + ' without resubmitting', async () => {
    const f = fixture()
    if (action === 'unblock') await f.deliver(await staffInput(f))
    let delayed, dispatches = 0
    const tab = desk({
      prepare: f.prepare,
      async change(input) {
        dispatches++
        delayed = input
        return null // transport lost before delivery, not a server decision
      },
      settle: (id, key) => {
        assert.equal(id, 'show')
        return f.settle(key)
      },
    })
    const ui = tab.mount(await f.desk())
    await ui.submit('s1')
    assert.equal(delayed.action, action)
    assert.deepEqual(delayed.seats, pair)
    assert.equal(tab.storage.get('cinema:staff:show'), delayed.key)
    assert.match(ui.content(), /not confirmed/)
    ui.stop()
    const reopened = tab.mount(await f.desk())
    assert.equal(reopened.canSelect(), false)
    await reopened.settle()
    assert.match(reopened.content(), /retired without applying/)
    assert.equal(tab.storage.size, 0)
    assert.equal(dispatches, 1)
    const before = structuredClone(f.data)
    f.advance(action === 'block' ? 780000 : 60000)
    assert.equal((await f.deliver(delayed)).outcome, 'retired')
    assert.deepEqual(f.data, before)
    reopened.stop()
  })
}

test('desk finder narrows loaded positions by visible words and block reason only', async () => {
  const f = fixture()
  await f.deliver(await staffInput(f))
  const owner = await customer(f)
  await owner.send(command(await owner.read(), 'hold', ordinary))
  const unexpected = async () => { throw Error('Finder must not contact the server') }
  const ui = desk({ prepare: unexpected, change: unexpected, settle: unexpected }).mount(await f.desk())
  const before = structuredClone(f.data)
  const all = [...pair, ...ordinary]
  for (const [query, ids] of [
    ['', all], ['   ', all], ['a1', ['s1']], ['  MAIN  a3 ', ['s3']], ['wheelchair', ['s1']],
    ['companion', ['s2']], ['blocked', pair], ['held', ordinary], ['held a4', ['s4']],
    ['inspect', pair], ['rail a2', ['s2']], ['eld', []], ['blocked a3', []], ['(', []],
  ]) {
    ui.search(query)
    assert.deepEqual(ui.listed(), ids, query)
    assert(ui.content().includes(ids.length ? ids.length + ' of 4 positions' : 'No positions match'), query)
  }
  ui.search('held')
  ui.select('s3')
  assert.match(ui.content(), /Held, excluded or mixed groups cannot be changed/)
  assert.equal(ui.canSubmit(), false)
  assert.deepEqual(f.data, before)
  ui.stop()
})

test('desk finder keeps the selection and submits the entire group', async () => {
  const f = fixture()
  const sent = []
  const tab = desk({
    prepare: f.prepare, settle: (id, key) => f.settle(key),
    async change(input) {
      sent.push(input)
      assert.equal(ui.finder(), undefined, 'no finder while a change is unresolved')
      return f.deliver(input)
    },
  })
  const ui = tab.mount(await f.desk())
  ui.search('a1')
  ui.select('s1')
  ui.search('a4')
  assert.equal(ui.selected(), 's1')
  assert.deepEqual(ui.listed(), ['s1', 's4'])
  assert.match(ui.content(), /1 of 4 positions/)
  assert.match(ui.content(), /Entire affected group: A1, A2/)
  await ui.submitSelected()
  assert.equal(sent.length, 1)
  assert.deepEqual({ ...sent[0], key: null }, {
    screeningId: 'show', cinemaId: 'c', revision: 7, key: null, action: 'block',
    reason: 'Maintenance inspection', minutes: null, seats: pair, blocks: [],
  })
  assert.match(ui.content(), /Change recorded/)
  assert.equal(ui.selected(), '')
  assert.deepEqual(ui.listed(), ['s4'])
  ui.search('blocked')
  assert.deepEqual(ui.listed(), pair)
  assert.equal(tab.storage.size, 0)
  ui.stop()
})

for (const lost of ['hold', 'release', 'replace', 'refresh']) {
  test('lost guest ' + lost + ' response: reload resolves once without redelivery', async () => {
    const f = fixture()
    const owner = await customer(f)
    const view = await owner.read()
    const sent = []
    const tab = picker({
      ...owner.actions,
      async holdAction(...args) {
        const result = await owner.actions.holdAction(...args)
        const input = args[2]
        if (input) sent.push(input.action)
        if (input?.action === lost) throw Error('Reply lost after commit')
        return result
      },
    })
    const ui = await tab.mount(view.show)
    await ui.click('More tickets')
    await ui.click('s2')
    await ui.click('Review seats · €22.40')
    await ui.click('Hold seats')
    if (lost === 'release') await ui.click('Release')
    if (lost === 'refresh') await ui.click('Extend')
    if (lost === 'replace') {
      await ui.click('s3')
      await ui.click('Review seats · €24.00')
      await ui.click('Replace hold')
    }
    assert.match(ui.content(), /result is unknown/)
    assert.equal(tab.storage.get('cinema:pending:show'), f.data.holdCommand.at(-1).requestKey)
    const before = structuredClone(f.data)
    ui.stop()
    const recovered = await tab.mount(view.show)
    assert.match(recovered.content(), /earlier change was recorded/)
    const expected = { hold: pair, release: [], replace: ordinary, refresh: pair }
    assert.deepEqual(recovered.selected(), expected[lost])
    if (lost === 'refresh') assert.match(recovered.content(), /12:00/)
    assert.equal(tab.storage.size, 0)
    assert.deepEqual(sent, lost === 'hold' ? ['hold'] : ['hold', lost])
    assert.deepEqual(f.data, before)
    if (lost !== 'release') assertOwner(f, (await owner.read()).mine)
    else assert.equal((await owner.read()).mine, null)
    recovered.stop()
  })
}

for (const action of ['release', 'replace']) {
  test('reload fences an undelivered ' + action + ' before a late guest dispatch', async () => {
    const f = fixture()
    const owner = await customer(f)
    const held = await owner.send(command(await owner.read(), 'hold', pair))
    let delayed, sends = 0
    const tab = picker({
      ...owner.actions,
      holdAction(...args) {
        if (!args[2]) return owner.actions.holdAction(...args)
        sends++
        delayed = () => owner.actions.holdAction(...args)
        throw Error('Connection lost before delivery')
      },
    })
    const ui = await tab.mount(held.show)
    if (action === 'release') await ui.click('Release')
    else {
      await ui.click('s3')
      await ui.click('Review seats · €24.00')
      await ui.click('Replace hold')
    }
    assert.match(ui.content(), /unknown/)
    assert.equal(f.data.holdAttempt.at(-1).state, 'pending')
    ui.stop()
    const recovered = await tab.mount(held.show)
    assert.match(recovered.content(), /cannot arrive later/)
    assert.equal(tab.storage.size, 0)
    assert.equal(sends, 1)
    assert.deepEqual(recovered.selected(), pair)
    assert.equal((await delayed()).settlement.outcome, 'fenced')
    assert.deepEqual((await owner.read()).mine, held.mine)
    assertOwner(f, held.mine)
    assert.equal(f.data.holdCommand.length, 1)
    recovered.stop()
  })
}

function assertHidden(ui) {
  assert.doesNotMatch(ui.content(), /Held A|Inclusive total|Review checkout|Extend/)
  assert.equal(ui.button('Release'), undefined)
  assert.deepEqual(ui.selected(), [])
}

for (const order of ['refusal before exit', 'exit before refusal', 'exit before old success']) {
  const outcomes = order === 'refusal before exit'
    ? ['rival'] : ['rival', 'successor', 'rehold', 'pending', 'proof loss']
  for (const outcome of outcomes) {
    test('checkout: ' + order + ', ' + outcome, async () => {
      const f = fixture()
      const owner = await customer(f)
      const other = await customer(f)
      const held = await owner.send(command(await owner.read(), 'hold', pair))
      let reply, readAfterExit, observed, rival
      let delayed = false
      let session = owner.actions
      const writes = []
      const tab = picker({
        ...owner.actions,
        async reviewCheckout(...args) {
          if (!delayed) return owner.actions.reviewCheckout(...args)
          // The map poll already read A1+A2 as held. Deliver only the real
          // result of the second read, after the exit ordering is chosen.
          if (order === 'exit before old success') observed = await owner.actions.reviewCheckout(...args)
          await owner.send(command(held, 'release'))
          rival = await other.send(command(await other.read(), 'hold', pair))
          if (order !== 'exit before old success') observed = await owner.actions.reviewCheckout(...args)
          return new Promise(resolve => { reply = () => resolve(observed) })
        },
        holdAction(...args) {
          if (args[2]) writes.push(args[2].action)
          if (!args[3]) return owner.actions.holdAction(...args)
          return new Promise((resolve, reject) => {
            readAfterExit = () => session.holdAction(...args).then(resolve, reject)
          })
        },
      })
      const ui = await tab.mount(held.show)
      const staleRelease = ui.button('Release').props.onClick
      await ui.click('Review seats · €22.40')
      await ui.click('Review checkout · €22.40')
      assert.match(ui.content(), /Inclusive total/)
      const leave = ui.button('Manage held seats').props.onClick
      delayed = true
      f.advance(15000)
      await ui.poll()
      assert(reply)
      assertOwner(f, rival.mine)
      if (order === 'exit before old success') assert.equal(observed.reviewId, held.mine.reviewId)
      else assert.equal(observed, null)
      if (order === 'refusal before exit') {
        reply()
        await flush()
        assertHidden(ui)
        leave()
        await flush()
        assertHidden(ui)
        assert.equal(readAfterExit, undefined)
      } else {
        await ui.click('Manage held seats')
        assertHidden(ui)
        await staleRelease()
        reply()
        await flush()
        assertHidden(ui)
        assert(readAfterExit)
        await staleRelease()
        if (outcome === 'proof loss') session = f.guest()
        if (outcome === 'rehold') await other.send(command(rival, 'release'))
        const requested = outcome === 'rehold' ? pair : ordinary
        const next = command(await owner.read(), 'hold', requested)
        let successor
        if (outcome === 'successor' || outcome === 'rehold') successor = await owner.send(next)
        if (outcome === 'pending') await owner.prepare(next)
        const before = structuredClone(f.data)
        await readAfterExit()
        await flush()
        assert.deepEqual(f.data, before)
        assert.doesNotMatch(ui.content(), /Inclusive total/)
        if (successor) {
          assert.notEqual(successor.mine.id, held.mine.id)
          assert.notEqual(successor.mine.reviewId, held.mine.reviewId)
          assert.deepEqual(ui.selected(), requested)
          assert.equal(ui.button('Release').props.disabled, false)
          assertOwner(f, successor.mine)
        } else {
          assertHidden(ui)
          if (outcome !== 'rival') assert.match(ui.content(), /unknown/)
          if (outcome === 'pending') {
            assert.equal(f.data.holdAttempt.at(-1).state, 'pending')
          }
        }
      }
      if (outcome !== 'rehold') assertOwner(f, rival.mine)
      assert.deepEqual(writes, [])
      assert.equal(tab.storage.size, 0)
      ui.stop()
    })
  }
}
