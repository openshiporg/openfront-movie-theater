// Load the actual TS/TSX modules with explicit test ports, without booting Next or Keystone.
// Compile once per source file. Each evaluation receives its own local bindings.
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const { readFileSync } = require('node:fs')
const { resolve } = require('node:path')
const ts = require('typescript')
const zod = require('zod')
const compiled = new Map()

function load(file, imports = {}, globals = {}) {
  if (!compiled.has(file)) {
    const source = readFileSync(resolve(__dirname, '../../features', file), 'utf8')
    const result = ts.transpileModule(source, {
      fileName: file, reportDiagnostics: true,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
      },
    })
    assert.deepEqual(result.diagnostics, [])
    compiled.set(file, result.outputText)
  }
  const exports = {}
  const localRequire = name => {
    assert(Object.hasOwn(imports, name), 'Missing dependency for ' + file + ': ' + name)
    return imports[name]
  }
  const run = new Function('exports', 'require', ...Object.keys(globals), compiled.get(file))
  run(exports, localRequire, ...Object.values(globals))
  return exports
}

const seating = load('cinema/seating.ts')
const common = { 'node:crypto': crypto, zod, '../../cinema/seating': seating }
const layout = load('keystone/lib/cinemaLayout.ts', common)
const holds = load('keystone/lib/seatHolds.ts', common)
const programme = load('storefront/programme.ts', {
  'server-only': {}, '@/features/keystone/context': { keystoneContext: {} },
  '@/features/keystone/lib/cinemaLayout': layout, '@/features/cinema/seating': seating,
  '@/features/keystone/lib/seatHolds': holds,
})
const core = load('keystone/mcp-oauth/core.ts', { 'node:crypto': crypto }, {
  process: { env: { SESSION_SECRET: crypto.randomBytes(32).toString('hex') } },
})
const staff = load('keystone/mutations/seatBlocks.ts', {
  'node:crypto': crypto, zod, graphql: require('graphql'),
  '../mcp-oauth/session': load('keystone/mcp-oauth/session.ts', { './core': core }),
  '../lib/seatHolds': holds, '../lib/cinemaLayout': layout,
})

// One accessible pair and an adjacent ordinary pair. Prices, geometry and
// screening metadata go through the same publication parser as production.
function publication() {
  const room = {
    widthMm: 12000, depthMm: 16000, heightMm: 6500, screenCenterXmm: 6000,
    screenBottomMm: 750, screenHeightMm: 4300, screenWidthMm: 9000,
  }
  const positions = [1, 2, 3, 4].map(n => ({
    section: 'Main', row: 'A', segment: 'left', ordinal: n, label: 'A' + n,
    xMm: n === 1 ? 2500 : 2000 + 700 * n, zMm: 7000, elevationMm: 200,
    seatWidthMm: n === 1 ? 900 : 600, seatDepthMm: n === 1 ? 1200 : 640,
    eyeOffsetMm: n === 1 ? 960 : 1100, sellable: true, obstruction: '',
    kind: n === 1 ? 'wheelchair_space' : n === 2 ? 'companion' : 'standard',
    spaceLabel: n === 2 ? 'A1' : null,
  }))
  const input = {
    cinema: { slug: 'cinema', name: 'Cinema', currency: 'EUR', timezone: 'Europe/Paris' },
    auditorium: { code: 'one', name: 'One' },
    film: { slug: 'film', title: 'Test screening', synopsis: 'Test', rating: 'G' },
    presentation: {
      code: 'flat', format: '2D', language: 'English', captions: true,
      subtitleLanguage: 'French', audioDescription: true, runtimeMinutes: 93,
    },
    layoutVersion: 1, layout: { room, positions }, preparationMinutes: 10, turnaroundMinutes: 15,
    prices: positions.map(({ label }, i) => ({ label, priceMinor: 1100 + i * 40 })),
    salesOpenAt: '2026-12-31T12:00:00Z', salesCloseAt: '2027-01-01T12:00:00Z',
    startsAt: '2027-01-01T12:00:00Z',
  }
  const { data, prices, hash, priceHash } = layout.parsePublication(JSON.stringify(input))
  const show = {
    ...data, id: 'show', status: 'published', cinemaId: 'c', inventoryRevision: 7,
    publishedById: 'staff', auditoriumId: 'a', layoutId: 'layout', presentationId: 'presentation',
    cinema: { ...data.cinema, id: 'c' }, auditorium: { ...data.auditorium, id: 'a', cinemaId: 'c' },
    presentation: { ...data.presentation, id: 'presentation', filmId: 'film', film: { ...data.film, id: 'film' } },
    priceHash, priceCurrency: 'EUR',
    layout: { ...room, id: 'layout', version: 1, auditoriumId: 'a', geometryHash: hash },
  }
  const inventory = positions.map(p => ({
    id: 's' + p.ordinal, screeningId: show.id, revision: 1, status: 'available',
    activeHoldId: null, activeBlockId: null, priceMinor: prices.get(p.label),
    layoutSeatId: 'layout' + p.ordinal,
    layoutSeat: { ...p, id: 'layout' + p.ordinal, layoutId: 'layout', spaceId: p.spaceLabel ? 'layout1' : null,
      space: p.spaceLabel ? { id: 'layout1', label: p.spaceLabel, layoutId: 'layout' } : null },
  }))
  return { screening: [show], screeningSeat: inventory, holdSeat: [], seatHold: [],
    holdCommand: [], holdAttempt: [], blockAttempt: [], blockEvent: [], seatBlock: [] }
}

function matches(row, where) {
  return Object.entries(where).every(([key, value]) => {
    if (value === null || typeof value !== 'object') return row[key] === value
    if ('in' in value) return value.in.includes(row[key])
    if ('not' in value) return row[key] !== value.not
    if ('lte' in value) return row[key] <= value.lte
    if ('gt' in value) return row[key] > value.gt
    throw Error('Unsupported filter: ' + key)
  })
}

function table(state, name) {
  const rows = state[name]
  function find({ where, orderBy, take }) {
    const found = rows.filter(row => matches(row, where))
    for (const sort of [orderBy].flat().filter(Boolean).reverse()) {
      const [[key, direction]] = Object.entries(sort)
      found.sort((a, b) => (direction === 'asc' ? 1 : -1) *
        (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0))
    }
    return found.slice(0, take)
  }
  return {
    findFirst: args => structuredClone(find(args)[0] ?? null),
    findUnique({ where }) {
      const key = where.screeningId_guestProofHash_requestKey ?? where.screeningId_actorKey_requestKey ?? where
      const found = find({ where: key })
      assert(found.length <= 1, 'Duplicate ' + name)
      return structuredClone(found[0] ?? null)
    },
    findMany(args) {
      const found = structuredClone(find(args))
      if (name === 'screeningSeat') for (const row of found) {
        const block = state.seatBlock.find(b => b.id === row.activeBlockId)
        row.activeBlock = block ? { ...block, command: state.blockEvent.find(e => e.id === block.commandId) } : null
      }
      return found
    },
    count: args => find(args).length,
    create({ data }) {
      const row = { ...data, id: name + rows.length }
      rows.push(row)
      return structuredClone(row)
    },
    createMany({ data }) {
      rows.push(...data)
      return { count: data.length }
    },
    updateMany({ where, data }) {
      const found = find({ where })
      for (const row of found) for (const [key, value] of Object.entries(data)) {
        row[key] = value?.increment ? row[key] + value.increment : value
      }
      return { count: found.length }
    },
  }
}

// A single-screening FIFO lock and private transaction copy. This checks the
// handlers' ordering and readback, not PostgreSQL constraints or isolation.
function fixture() {
  let state = publication()
  const layoutSize = state.screeningSeat.length
  let clock = Date.UTC(2027, 0, 1)
  let queue = Promise.resolve()
  const db = {
    async $transaction(body, options) {
      assert.equal(options.isolationLevel, 'ReadCommitted')
      const previous = queue
      let unlock
      queue = new Promise(resolve => { unlock = resolve })
      await previous
      try {
        const work = structuredClone(state)
        const tx = Object.fromEntries(Object.keys(work).map(name => [name, table(work, name)]))
        tx.layoutSeat = { count: ({ where }) => where.layoutId === 'layout' ? layoutSize : 0 }
        const locks = ['Screening', 'ScreeningSeat', 'SeatHold']
        tx.$queryRaw = (parts, ...args) => {
          const sql = parts.join('?')
          if (locks.length) {
            assert.deepEqual(args, ['show'])
            assert(sql.includes('FROM "' + locks.shift() + '"') && sql.includes('FOR UPDATE'))
            return [{ inventoryRevision: work.screening[0].inventoryRevision }]
          }
          if (sql.includes('FOR SHARE OF u,r')) {
            assert.deepEqual(args, ['staff', 'role'])
            return [{ scope: 'c' }]
          }
          assert.match(sql, /clock_timestamp/)
          return [{ now: new Date(clock) }]
        }
        const result = await body(tx)
        assert.equal(locks.length, 0)
        state = work
        return result
      } finally { unlock() }
    },
  }
  const session = { itemId: 'staff', listKey: 'User', data: { role: {
    id: 'role', canAccessDashboard: true, canManageBoxOffice: true,
    canBlockSeats: true, seatBlockCinema: 'c',
  } } }
  const context = { session, prisma: db }
  const guest = () => {
    const jar = new Map()
    return load('storefront/holdActions.ts', {
      'next/headers': { cookies: async () => ({
        get: name => jar.get(name), set: (name, value) => jar.set(name, { value }),
      }) },
      '@/features/keystone/context': { keystoneContext: { prisma: db } },
      '@/features/keystone/mcp-oauth/core': core, '@/features/keystone/lib/seatHolds': holds,
      './programme': programme,
    })
  }
  return {
    guest, get data() { return state }, advance(ms) { clock += ms },
    expire: () => holds.expireScreening(db, 'show'),
    revoke() { session.data.role.canBlockSeats = false },
    desk: () => staff.seatOperations(null, { screeningId: 'show' }, context),
    prepare: input => staff.prepareSeatBlock(null, { input }, context),
    deliver: input => staff.changeSeatBlock(null, { input }, context),
    settle: key => staff.settleSeatBlock(null, { screeningId: 'show', key }, context),
  }
}

function command({ show, mine }, action, ids = []) {
  return {
    action, key: crypto.randomUUID(), revision: show.revision, hash: show.geometryHash,
    layoutVersion: show.layoutVersion, currency: show.currency, mode: mine?.mode ?? 'together',
    prior: mine ? { id: mine.id, version: mine.version } : null,
    lines: ids.map(id => ({ id, amount: show.seats.find(p => p.id === id).priceMinor })),
  }
}

async function customer(f) {
  const actions = f.guest()
  const binding = await actions.prepareGuest()
  const read = () => actions.holdAction('show', binding)
  const prepare = input => actions.prepareHold('show', binding, input)
  const deliver = input => actions.holdAction('show', binding, input)
  async function send(input) {
    assert.equal((await prepare(input)).key, input.key)
    const result = await deliver(input)
    assert.equal(result.result, 'changed')
    return result
  }
  return { actions, binding, read, prepare, deliver, send }
}

module.exports = { fixture, customer, command, load, programme, seating }
