// Exercise the actual event handlers without a DOM. Hooks, time and storage
// are local to one test. No patching global objects or reading real cookies.
const assert = require('node:assert/strict')
const jsx = require('react/jsx-runtime')
const { load, programme, seating } = require('./cinema.cjs')
const flush = () => new Promise(resolve => setImmediate(resolve))

function nodes(node) {
  if (Array.isArray(node)) return node.flatMap(nodes)
  return node?.props ? [node, ...nodes(node.props.children)] : []
}
function text(node) {
  if (Array.isArray(node)) return node.map(text).join('')
  return node?.props ? text(node.props.children) : String(node ?? '')
}

function client() {
  const storage = new Map()
  const intervals = new Map()
  const effects = []
  let frame, clock = 0
  const hooks = {
    useState(value) {
      const current = frame
      const i = current.index++
      if (!(i in current.values)) current.values[i] = value
      return [current.values[i], next => { current.values[i] = next }]
    },
    useRef(value) { return frame.values[frame.index++] ??= { current: value } },
    useEffect(fn) { if (!frame.mounted) effects.push(fn) },
  }
  const events = { hidden: false, addEventListener() {}, removeEventListener() {} }
  const browser = {
    window: events, document: events, navigator: {}, crypto: require('node:crypto'),
    performance: { now: () => clock }, requestAnimationFrame: fn => fn(),
    setInterval(fn, ms) { intervals.set(ms, fn); return ms },
    clearInterval: ms => intervals.delete(ms),
    sessionStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key),
    },
  }
  const shared = {
    react: hooks, 'react/jsx-runtime': jsx, './cinema.module.css': {},
  }
  function renderFrame(current, render) {
    frame = current
    frame.index = 0
    return render()
  }
  function mountEffects(current) {
    current.mounted = true
    const cleanup = effects.splice(0).map(fn => fn())
    return () => { for (const fn of cleanup) fn?.() }
  }
  return { shared, browser, storage, intervals, renderFrame, mountEffects, advance(ms) { clock += ms } }
}

function picker(actions) {
  const { shared, browser, storage, intervals, renderFrame, mountEffects, advance } = client()
  const SeatPicker = load('storefront/SeatPicker.tsx', {
    ...shared, 'lucide-react': require('lucide-react'), '../cinema/seating': seating,
    './check': load('storefront/check.ts', { './programme': programme }),
    './AuditoriumView': 'View',
  }, browser).default
  const HoldPicker = load('storefront/HoldPicker.tsx', {
    ...shared, './holdActions': actions, './SeatPicker': SeatPicker,
  }, browser).default

  async function mount(show) {
    const parent = { values: [] }
    let child
    function render() {
      const root = renderFrame(parent, () => HoldPicker({ show }))
      if (root.type !== SeatPicker) {
        child = undefined
        return root
      }
      if (!child || child.key !== root.key) child = { key: root.key, values: [] }
      return renderFrame(child, () => SeatPicker(root.props))
    }
    render()
    const stop = mountEffects(parent)
    await flush()
    const button = label => nodes(render()).find(node => node.type === 'button' &&
      (node.props['data-id'] === label || text(node) === label || node.props['aria-label'] === label))
    return {
      button, content: () => text(render()),
      selected: () => nodes(render()).filter(node => node.props['data-id'] && node.props['aria-pressed'])
        .map(node => node.props['data-id']),
      async click(label) {
        const target = button(label)
        assert(target && !target.props.disabled, 'Expected enabled control: ' + label)
        await target.props.onClick()
        await flush()
      },
      async poll() {
        advance(15000)
        intervals.get(15000)()
        await flush()
      },
      stop,
    }
  }
  return { mount, storage }
}

function desk(actions) {
  const { shared, browser, storage, renderFrame, mountEffects } = client()
  const SeatDesk = load('dashboard/seat-operations/SeatDesk.tsx', {
    ...shared, './change': actions, './seat-desk.module.css': {},
  }, {
    ...browser,
    FormData: class {
      get(name) { return name === 'reason' ? 'Maintenance inspection' : '' }
    },
  }).default
  function mount(initial) {
    const frame = { values: [] }
    // GraphQL returns null for an absent optional field on first load.
    const props = { initial: { pendingKey: null, ...initial } }
    const render = () => renderFrame(frame, () => SeatDesk(props))
    const find = type => nodes(render()).find(node => node.type === type)
    render()
    const stop = mountEffects(frame)
    return {
      stop, content: () => text(render()), canSelect: () => !!find('select'),
      finder: () => nodes(render()).find(node => node.props.type === 'search'),
      search(value) { this.finder().props.onChange({ target: { value } }) },
      select(id) { find('select').props.onChange({ target: { value: id } }) },
      selected: () => find('select').props.value,
      listed: () => nodes(find('select')).filter(node => node.type === 'option' && node.props.value)
        .map(node => node.props.value),
      canSubmit: () => !!find('form'),
      async submitSelected() {
        find('form').props.onSubmit({ preventDefault() {} })
        await flush()
      },
      async submit(id) {
        find('select').props.onChange({ target: { value: id } })
        find('form').props.onSubmit({ preventDefault() {} })
        await flush()
      },
      async settle() {
        const button = find('button')
        assert.equal(text(button), 'Resolve previous change')
        await button.props.onClick()
        await flush()
      },
    }
  }
  return { mount, storage }
}

module.exports = { picker, desk, flush }
