const test = require('node:test')
const assert = require('node:assert/strict')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const { Slate, withReact } = require('slate-react')
const { createEditor } = require('slate')
const { Toolbar } = require('../features/dashboard/views/document/client/DocumentEditor/Toolbar.tsx')
const { DocumentFieldRelationshipsProvider } = require('../features/dashboard/views/document/client/DocumentEditor/relationship.tsx')
const h = React.createElement

// Real server rendering: no stand-in for Slate, Radix, tooltips or the button slot.
function render(insert = true) {
  const editor = withReact(createEditor())
  const initialValue = [{ type:'paragraph', children:[{ text:'Selected' }] }]
  editor.selection = { anchor:{path:[0,0], offset:0}, focus:{path:[0,0], offset:8} }
  const documentFeatures = { formatting:{ inlineMarks:{underline:true}, headingLevels:[1,2],
    blockTypes:{}, alignment:{center:true}, listTypes:{} }, layouts:[] }
  const value = insert ? { related:{label:'Related'} } : {}
  const html = renderToStaticMarkup(h(Slate, {editor,initialValue},
    h(DocumentFieldRelationshipsProvider, {value}, h(Toolbar, {documentFeatures}))))
  assert.deepEqual(editor.children, initialValue)
  return html.match(/<button[^>]*>/g) ?? []
}

for (const label of ['Headings', 'More formatting', 'Text alignment', 'Insert']) {
  test('editor popover: ' + label + ' forwards the Radix trigger to a named native button', () => {
    const tags = render().filter(tag => tag.includes('aria-label="' + label + '"'))
    assert.equal(tags.length, 1)
    assert.match(tags[0], /type="button"/)
    assert.match(tags[0], /aria-haspopup="dialog"/)
    assert.match(tags[0], /aria-expanded="false"/)
    assert.match(tags[0], /aria-controls="[^" ]+"/)
  })
}

test('editor popover: unique dialog IDs, conditional insert, no nested button triggers', () => {
  const tags = render()
  assert.equal(tags.length, 4)
  assert.equal(new Set(tags.map(t => t.match(/aria-controls="([^"]+)"/)[1])).size, 4)
  assert.equal(render(false).length, 3)
})
