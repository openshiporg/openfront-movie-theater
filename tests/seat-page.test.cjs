const test = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const ts = require('typescript')
const { renderToStaticMarkup } = require('react-dom/server')
const fileName = require.resolve('../app/dashboard/(admin)/seat-operations/page.tsx')
const {outputText, diagnostics} = ts.transpileModule(readFileSync(fileName,'utf8'), {
  fileName, reportDiagnostics:true, compilerOptions:{module:ts.ModuleKind.CommonJS,
    target:ts.ScriptTarget.ES2022, jsx:ts.JsxEmit.ReactJSX, esModuleInterop:true}
})
assert.deepEqual(diagnostics, [])
const listed = [{id:'evening', title:'Film', cinema:'Central', auditorium:'Two', format:'2D', when:'20:00'}]
const fields = 'screeningId revision pendingKey'
const query = 'query SeatDesk($id:ID!){seatOperations(screeningId:$id){'+fields+'}}'

async function render(show, shows, response, expectedId) {
  const calls = []
  const ports = {
    'react/jsx-runtime': require('react/jsx-runtime'), 'next/link':'a',
    '@/features/storefront/programme':{programme:async (...args)=>{
      calls.push(['programme',...args])
      if (shows === null) throw Error('private programme failure')
      return shows
    }},
    '@/features/dashboard/seat-operations/contract':{fields},
    '@/features/dashboard/seat-operations/SeatDesk':({initial})=>'Desk '+initial.screeningId+' '+initial.pendingKey,
    '@/features/dashboard/lib/keystoneClient':{keystoneClient:async (...args)=>{
      calls.push(['desk',...args])
      if (response === 'reject') throw Error('private desk failure')
      return response
    }}
  }
  const mod = {}
  new Function('exports','require',outputText)(mod,name=>{assert.ok(Object.hasOwn(ports,name));return ports[name]})
  const page = await mod.default({searchParams:Promise.resolve({show})})
  const html = renderToStaticMarkup(page)
  const expected = [['programme']]
  if (expectedId) expected.push(['desk',query,{id:expectedId}])
  assert.deepEqual(calls,expected)
  assert.doesNotMatch(html,/private/)
  return html
}
const success = screeningId=>({success:true,data:{seatOperations:{screeningId,revision:3,pendingKey:'pending'}}})
const invalid = [undefined,'','bad id','x'.repeat(81),['evening','late'],['evening']]
for (const show of ['evening',...invalid]) {
  test('programme rejection: no desk, scoped retry for '+JSON.stringify(show),async()=>{
    const html = await render(show,null,success('evening'))
    assert.match(html,/Programme unavailable/)
    assert.ok(html.includes(`href="${show==='evening'?'?show=evening':'/dashboard/seat-operations'}">Retry programme`))
    assert.doesNotMatch(html,/Desk |Seat operations unavailable|No upcoming|Load seats/)
  })
}
for (const shows of [listed,[]]) {
  const mode = shows.length?'listed':'empty'
  test(mode+': no desk for absent or malformed selection',async()=>{
    for (const show of invalid) {
      const html = await render(show,shows,success('evening'))
      assert.equal(html.includes('Load seats'),!!shows.length)
      assert.equal(html.includes('No upcoming screenings.'),!shows.length)
      assert.doesNotMatch(html,/Desk |unavailable/)
    }
  })
  test(mode+': one desk call even for an unlisted screening',async()=>{
    for (const id of ['evening','earlier']) {
      const html = await render(id,shows,success(id),id)
      assert.ok(html.includes('Desk '+id+' pending'))
      assert.equal(html.includes('value="evening" selected=""'),!!shows.length && id==='evening')
    }
  })
  test(mode+': denied, rejected, null and mismatched desk replies never retry automatically',async()=>{
    for (const response of ['reject',null,{success:false,error:'private'}, {success:true,data:null},
      {success:true,data:{seatOperations:null}},success('other')]) {
      const html = await render('evening',shows,response,'evening')
      assert.match(html,/Seat operations unavailable/)
      assert.match(html,/href="\?show=evening">Retry seat operations/)
      assert.doesNotMatch(html,/Desk |Programme unavailable/)
    }
  })
}
