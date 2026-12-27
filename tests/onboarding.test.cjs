// Exercise the real bootstrap action, redirect and rendered page. Replace only
// external I/O and React's browser lifecycle in this isolated Node test process.
const test = require('node:test')
const assert = require('node:assert/strict')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const Module = require('node:module')
const original = Module._load
let send, setCookie, dispatch
Module._load = function (name, ...args) {
  if (name === '@/features/dashboard/lib/keystoneClient') return { keystoneClient: (...args) => send(...args) }
  if (name === 'next/headers') return { cookies: async () => ({ set: (...args) => setCookie(...args) }) }
  if (name === '@/features/dashboard/actions/auth') return { createInitialUser: form => dispatch(form), signIn }
  return original.call(this, name, ...args)
}
const { createInitialUser, signIn } = require('../features/dashboard/actions/auth')
const { SignInPage } = require('../features/dashboard/screens/SignInPage')
const { InitPage } = require('../features/dashboard/screens/InitPage')
const { handleDashboardRoutes } = require('../features/dashboard/middleware')
Module._load = original

const marker = 'cinema:initial-account'
const recovery = '/dashboard/signin?setup=recover'
const email = 'operator@example.invalid'
const secret = 'not-a-real-credential'
const created = { success: true, data: { authenticate: { item: { id: 'initial' } } } }
function input(password = secret) {
  const f = new FormData()
  f.set('name', ' Operator ')
  f.set('email', email)
  f.set('password', password)
  return f
}

function setup(t, replies = []) {
  const writes = [], calls = [], storage = new Map(), logs = []
  const before = console.error
  console.error = (...args) => logs.push(args)
  global.window = new EventTarget()
  global.sessionStorage = {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key),
  }
  send = async (query, variables) => {
    calls.push({ query, variables })
    const result = replies.shift()
    if (result instanceof Error) throw result
    return result
  }
  setCookie = (...args) => writes.push(args)
  dispatch = createInitialUser
  t.after(() => {
    console.error = before
    delete global.window
    delete global.sessionStorage
    assert.ok(!JSON.stringify([logs, [...storage]]).includes(secret))
  })
  return { calls, writes, storage }
}

// Capture the action and drive the page's state across SSR passes. The mount
// effect and timeout are invoked explicitly, without a DOM or real timer.
function mount() {
  let state, action, timeout, pending = false
  const values = [], ref = { current: false }
  window.setTimeout = (fn, ms) => { assert.equal(ms, 25000); timeout = fn; return 1 }
  window.clearTimeout = () => { timeout = undefined }
  function render() {
    let index = 0
    const effects = []
    const hooks = { useState: React.useState, useRef: React.useRef, useActionState: React.useActionState, useEffect: React.useEffect }
    React.useState = initial => {
      const i = index++
      if (!(i in values)) values[i] = initial
      return [values[i], value => { values[i] = value }]
    }
    React.useRef = () => ref
    React.useEffect = fn => effects.push(fn)
    React.useActionState = (fn, initial) => {
      action = fn
      state ??= initial
      return [state, () => {}, pending]
    }
    try {
      const html = renderToStaticMarkup(React.createElement(InitPage))
      assert.ok(!html.includes(secret))
      return { html, effects }
    } finally {
      Object.assign(React, hooks)
    }
  }
  const first = render()
  assert.doesNotMatch(first.html, /<form/)
  const cleanup = first.effects[0]()
  render()
  return {
    html: () => render().html,
    submit: async (form = input()) => {
      const result = await action(state, form)
      assert.ok(!JSON.stringify(result).includes(secret))
      state = result
      return state
    },
    expire() { pending = true; const stop = render().effects[1](); timeout(); stop() },
    cleanup,
  }
}

function checkRecovery(page, confirmed) {
  const html = page.html()
  assert.match(html, /Movie Theater/)
  assert.match(html, /role="alert"/)
  assert.ok(html.includes('href="' + recovery + '"'))
  assert.doesNotMatch(html, /<form|Create account|type="password"/)
  if (confirmed) assert.match(html, /account was created.*Unable to sign in/)
  else {
    assert.match(html, /confirm whether setup finished/)
    assert.doesNotMatch(html, /account was created/)
  }
}

for (const [name, reply] of [
  ['refused', { success: true, data: { authenticate: { message: secret } } }],
  ['missing token', { success: true, data: {} }],
  ['transport lost', new Error(secret)],
  ['cookie failed', { success: true, data: { authenticate: { sessionToken: secret } } }],
]) test('initial account: confirmed creation, sign-in ' + name, async t => {
  const { calls, storage } = setup(t, [created, reply])
  setCookie = () => { throw Error(secret) }
  const page = mount()
  await page.submit()
  checkRecovery(page, true)
  await page.submit()
  assert.equal(calls.length, 2)
  assert.match(calls[0].query, /createInitialUser/)
  assert.match(calls[1].query, /authenticateUserWithPassword/)
  assert.deepEqual(calls[1].variables, { email, password: secret })
  assert.deepEqual([...storage], [[marker, 'submitted']])
  page.cleanup()
  const restored = mount()
  checkRecovery(restored, false)
  await restored.submit()
  assert.equal(calls.length, 2)
})

for (const [name, reply] of [
  ['lost reply', new Error(secret)], ['graph error', { success: false, error: secret }],
  ['malformed success flag', { ...created, success: 'false' }],
  ['missing result', undefined], ['missing item', { success: true, data: { authenticate: {} } }],
  ['empty ID', { success: true, data: { authenticate: { item: { id: ' ' } } } }],
]) test('initial account: ambiguous ' + name + ' never repeats or signs in automatically', async t => {
  const { calls, writes } = setup(t, [reply])
  const page = mount()
  await page.submit()
  checkRecovery(page, false)
  await page.submit()
  assert.equal(calls.length, 1)
  assert.equal(writes.length, 0)
})

test('initial account: rejected before mutation remains editable without a dispatch', async t => {
  const { calls, storage } = setup(t)
  assert.deepEqual(await createInitialUser(input('short')), { outcome: 'invalid' })
  const form = input()
  form.set('name', '   ')
  assert.deepEqual(await createInitialUser(form), { outcome: 'invalid' })
  dispatch = async () => ({ outcome: 'invalid' })
  const page = mount()
  await page.submit()
  assert.match(page.html(), /Create account/)
  assert.equal(calls.length, 0)
  assert.equal(storage.size, 0)
})

test('initial account: local validation then successful cookie and real Next redirect', async t => {
  const { calls, storage, writes } = setup(t, [created, { success: true, data: { authenticate: { sessionToken: secret } } }])
  const page = mount()
  await page.submit(input('short'))
  assert.match(page.html(), /at least 8 characters/)
  assert.match(page.html(), /Create account/)
  assert.equal(storage.size, 0)
  assert.equal(calls.length, 0)
  const form = input()
  form.set('from', '/dashboard/init')
  await assert.rejects(page.submit(form), error => /^NEXT_REDIRECT;[^;]+;\/dashboard;/.test(error.digest))
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[0].variables.data, { name: 'Operator', email, password: secret })
  assert.equal(writes.length, 1)
  assert.equal(writes[0][0], 'keystonejs-session')
  assert.equal(writes[0][2].httpOnly, true)
})

test('initial account: stale handler cannot duplicate an in-flight request', async t => {
  setup(t)
  let finish, count = 0
  dispatch = () => { count++; return new Promise(resolve => { finish = resolve }) }
  const page = mount()
  const first = page.submit()
  await page.submit()
  checkRecovery(page, false)
  assert.equal(count, 1)
  finish({ outcome: 'unknown' })
  await first
  checkRecovery(page, false)
})

test('initial account: overlapping submit, timeout, reload and late lost action response', async t => {
  setup(t)
  let reject, count = 0
  dispatch = () => { count++; return new Promise((_, fail) => { reject = fail }) }
  const page = mount(), first = page.submit()
  page.expire()
  checkRecovery(page, false)
  await page.submit()
  const restored = mount()
  checkRecovery(restored, false)
  await restored.submit()
  reject(Error(secret))
  await first
  checkRecovery(page, false)
  assert.equal(count, 1)
})

test('initial account: interrupted return after commit never sends credentials or creation again', async t => {
  const { calls } = setup(t, [created, { success: false }])
  dispatch = async form => { await createInitialUser(form); throw Error(secret) }
  const page = mount()
  await page.submit()
  checkRecovery(page, false)
  await page.submit()
  await mount().submit()
  assert.equal(calls.length, 2)
})

test('initial account: storage loss and previous tab history block dispatch', async t => {
  const { calls, storage } = setup(t)
  const page = mount()
  storage.set(marker, 'unrecognized')
  window.dispatchEvent(new Event('pageshow'))
  checkRecovery(page, false)
  await page.submit()
  storage.clear()
  sessionStorage.setItem = () => {}
  const blocked = mount()
  await blocked.submit()
  assert.match(blocked.html(), /storage/)
  sessionStorage.getItem = () => { throw Error(secret) }
  assert.match(mount().html(), /storage/)
  assert.equal(calls.length, 0)
})

test('initial account: recovery reaches the real sign-in form without a signup link', async t => {
  const { calls } = setup(t)
  const previous = process.env.PUBLIC_SIGNUPS_ALLOWED
  const originalHook = React.useActionState
  let handler
  try {
    process.env.PUBLIC_SIGNUPS_ALLOWED = 'true'
    React.useActionState = (fn, initial) => { handler = fn; return [initial, () => {}] }
    const page = async params => renderToStaticMarkup(await SignInPage({ searchParams: Promise.resolve(params) }))
    assert.match(await page({}), /dashboard\/signup/)
    const recoveryPage = await page({ setup: 'recover' })
    assert.equal(handler, signIn)
    assert.match(recoveryPage, /Movie Theater/)
    assert.match(recoveryPage, /current-password/)
    assert.doesNotMatch(recoveryPage, /dashboard\/signup|Create account|dashboard\/init/)
    assert.equal(calls.length, 0)
  } finally {
    React.useActionState = originalHook
    if (previous === undefined) delete process.env.PUBLIC_SIGNUPS_ALLOWED
    else process.env.PUBLIC_SIGNUPS_ALLOWED = previous
  }
})

test('initial account: sign-in recovery is public, never grants dashboard access', async () => {
  const route = (path, init, user = null) => {
    const url = new URL(path, 'https://example.invalid')
    return handleDashboardRoutes({ nextUrl: url, url: url.href }, user, init)
  }
  for (const init of [true, false]) assert.equal((await route(recovery, init)).headers.get('x-middleware-next'), '1')
  assert.match((await route('/dashboard/signin', true)).headers.get('location'), /\/dashboard\/init$/)
  assert.match((await route('/dashboard/seat-operations?setup=recover', true)).headers.get('location'), /\/dashboard\/init$/)
  assert.match((await route('/dashboard/seat-operations?setup=recover', false)).headers.get('location'), /\/dashboard\/signin/)
  assert.match((await route('/dashboard/seat-operations', false, { role: {} })).headers.get('location'), /no-access/)
  assert.match((await route(recovery, false, { role: { canAccessDashboard: true } })).headers.get('location'), /\/dashboard$/)
})
