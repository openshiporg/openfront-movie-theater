const test = require('node:test')
const assert = require('node:assert/strict')
const React = require('react')
const jsx = require('react/jsx-runtime')
const { renderToStaticMarkup } = require('react-dom/server')
const radix = require('@radix-ui/react-popover')
const { Editor, Range } = require('slate')
const { Button } = require('../components/ui/button')
const { DocumentEditor, DocumentEditorProvider } = require('../features/dashboard/views/document/client/DocumentEditor')
const { DocumentToolbar } = require('../features/dashboard/views/document/client/components/DocumentToolbar')
const h = React.createElement
const documentFeatures = {
  formatting: {
    headingLevels: [1, 2], alignment: { center: true, end: true }, softBreaks: true,
    inlineMarks: { bold: true, italic: true, underline: true, strikethrough: true, code: true },
    blockTypes: { blockquote: true, code: true }, listTypes: { ordered: true, unordered: true },
  },
  layouts: [[1, 1]], links: true, dividers: true,
}
const props = {
  documentFeatures, componentBlocks: { panel: { label: 'Panel', schema: {} } },
  relationships: { related: { label: 'Related', listKey: 'User', selection: 'id' } },
  value: [{ type: 'paragraph', children: [{ text: 'abcdef' }] }], onChange() {},
}

test('rendered DocumentEditor: named, non-submit buttons and three native dialog triggers', () => {
  const html = renderToStaticMarkup(h(DocumentEditor, props))
  const buttons = html.match(/<button[^>]*>/g) ?? []
  const names = buttons.map(tag => tag.match(/aria-label="([^"]+)"/)?.[1])
  assert.deepEqual(names, ['Text style: Paragraph', 'Bold', 'Italic', 'Underline', 'Strikethrough',
    'Inline code', 'Text alignment', 'Bullet list', 'Numbered list', 'Divider', 'Link', 'Quote',
    'Layout', 'Code block', 'Insert', 'Expand'])
  for (const tag of buttons) assert.match(tag, /type="button"/)
  const dialogs = buttons.filter(tag => tag.includes('aria-haspopup="dialog"'))
  assert.equal(dialogs.length, 3)
  assert.equal(new Set(dialogs.map(tag => tag.match(/aria-controls="([^"]+)"/)[1])).size, 3)
  for (const tag of dialogs) assert.match(tag, /aria-expanded="false"/)
  assert.doesNotMatch(renderToStaticMarkup(h(DocumentEditor, { ...props, onChange: undefined })), /<button/)
})

// SSR has no portal host. Inline one dialog in this isolated test process and
// capture actual button props. This does not exercise browser focus or layout.
function render(open, value = props.value) {
  let editor
  const buttons = []
  const original = { jsx: jsx.jsx, jsxs: jsx.jsxs }
  let portal = 0, toggles = 0
  let toolbars = 0
  try {
    for (const [key, fn] of Object.entries(original)) {
      jsx[key] = (type, p, ...rest) => {
        if (type === DocumentEditorProvider) {
          editor = p.editor
          editor.selection = { anchor: { path: [0, 0], offset: 4 }, focus: { path: [0, 0], offset: 1 } }
        }
        if (type === DocumentToolbar) {
          toolbars++
          p = { ...p, viewState: { ...p.viewState, toggle() { toggles++ } } }
        }
        if (type === radix.Portal) return portal++ === open ? p.children : null
        if (type === radix.Content) p = { ...p, forceMount: true }
        if (type === Button) buttons.push(p)
        return fn(type, p, ...rest)
      }
    }
    renderToStaticMarkup(h(DocumentEditor, { ...props, value }))
    assert.equal(toolbars, 1)
  } finally {
    Object.assign(jsx, original)
  }
  return { editor, buttons, toggles: () => toggles }
}

function activate(name, detail, open, value) {
  const state = render(open, value)
  const button = state.buttons.find(b => (b['aria-label'] ?? b.children) === name)
  assert.ok(button, name)
  assert.equal(button.type, 'button')
  assert.ok(!button.disabled)
  if (detail) {
    let prevented = false
    button.onMouseDown({ preventDefault() { prevented = true } })
    assert.ok(prevented)
    assert.equal(state.editor.operations.length, 0)
    assert.equal(state.toggles(), 0)
  }
  // Radix Tooltip clears its delay timer on click. No DOM or focus emulation.
  const previous = global.window
  try {
    global.window = { clearTimeout }
    button.onClick({ detail, preventDefault() {}, stopPropagation() {} })
  } finally {
    if (previous === undefined) delete global.window
    else global.window = previous
  }
  return state
}

for (const detail of [0, 1]) {
  const input = detail ? 'pointer' : 'keyboard-style click'
  test('DocumentToolbar ' + input + ': heading and alignment keep reverse selection', () => {
    for (const [name, open, key, expected] of [['Heading 2', 0, 'level', 2], ['Align center', 1, 'textAlign', 'center']]) {
      const { editor } = activate(name, detail, open)
      assert.equal(editor.children[0][key], expected)
      assert.equal(Editor.string(editor, editor.selection), 'bcd')
      assert.ok(Range.isBackward(editor.selection))
    }
  })
  test('DocumentToolbar ' + input + ': return to paragraph and change alignment', () => {
    const heading = [{ type: 'heading', level: 2, textAlign: 'center', children: [{ text: 'abcdef' }] }]
    for (const name of ['Paragraph', 'Heading 2']) {
      const { editor } = activate(name, detail, 0, heading)
      assert.equal(editor.children[0].type, 'paragraph')
      assert.equal(Editor.string(editor, editor.selection), 'bcd')
      assert.ok(Range.isBackward(editor.selection))
    }
    assert.equal(activate('Align start', detail, 1, heading).editor.children[0].textAlign, undefined)
    assert.equal(activate('Align end', detail, 1, heading).editor.children[0].textAlign, 'end')
  })
  test('DocumentToolbar ' + input + ': inline marks target only bcd; expand once', () => {
    for (const [name, key] of [['Underline','underline'], ['Bold','bold'], ['Italic','italic'], ['Strikethrough','strikethrough'], ['Inline code','code']]) {
      const { editor } = activate(name, detail)
      assert.deepEqual(editor.children[0].children, [{ text: 'a' }, { text: 'bcd', [key]: true }, { text: 'ef' }])
      assert.ok(Range.isBackward(editor.selection))
    }
    assert.equal(activate('Expand', detail).toggles(), 1)
  })
  test('DocumentToolbar ' + input + ': shared block and link actions', () => {
    for (const [name, type] of [['Bullet list', 'unordered-list'], ['Numbered list', 'ordered-list'],
      ['Quote', 'blockquote'], ['Code block', 'code']]) {
      const { editor } = activate(name, detail)
      assert.equal(editor.children[0].type, type)
      assert.equal(Editor.string(editor, editor.selection), 'bcd')
      assert.ok(Range.isBackward(editor.selection))
    }
    const link = activate('Link', detail).editor
    assert.equal(link.children[0].children[1].type, 'link')
    assert.equal(Editor.string(link, link.selection), 'bcd')
    for (const name of ['Divider', 'Layout']) {
      const { editor } = activate(name, detail)
      assert.equal(editor.children.filter(n => n.type === name.toLowerCase()).length, 1)
      assert.equal(Editor.string(editor, []), 'aef')
    }
  })
  test('DocumentToolbar ' + input + ': shared relationship and component insertion', () => {
    const { editor } = activate('Related', detail, 2)
    const parts = editor.children[0].children
    assert.deepEqual(parts.map(n => n.type ?? n.text), ['a', 'relationship', 'ef'])
    assert.equal(parts[1].relationship, 'related')
    const blocks = activate('Panel', detail, 2).editor.children
    assert.equal(blocks.filter(n => n.type === 'component-block' && n.component === 'panel').length, 1)
  })
}
