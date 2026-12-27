import test from 'node:test'
import assert from 'node:assert/strict'
import { recommend, validParty, sightlines, screenAim, type Show, type Seat } from '../features/cinema/seating'
import { camera } from '../features/storefront/auditorium'
import { geometryHash, layoutInput, screeningPrices } from '../features/keystone/lib/cinemaLayout'

// Isolated coordinates for geometry and eligibility assertions only. Never seeded or bundled in the UI.
const room = { widthMm: 10000, heightMm: 6000, depthMm: 15000, screenCenterXmm: 5000,
  screenWidthMm: 8000, screenBottomMm: 600, screenHeightMm: 4000 }
function seat(n: number, patch: Partial<Seat> = {}): Seat {
  return { id: String(n), sightline:'', label: 'A'+n, section:'S', row:'A', segment: n < 4 ? 'left' : 'right',
    ordinal:n, xMm:1000+n*900, zMm:6400, elevationMm:300, eyeOffsetMm:1200, seatWidthMm:patch.kind === 'wheelchair_space' ? 900 : 650, seatDepthMm:patch.kind === 'wheelchair_space' ? 1200 : 600,
    kind:'standard', sellable:true, spaceLabel:null, obstruction:'', priceMinor:1130, status:'available', ...patch }
}
const show = { room, seats:[seat(1),seat(2),seat(3),seat(4),seat(5)] } as Show
const space = seat(1,{kind:'wheelchair_space'})
const companion = seat(2,{kind:'companion',spaceLabel:space.label})

test('party cannot cross an aisle, ordinal gap or occupied position', () => {
  assert.equal(recommend(show,4).length,0)
  assert.deepEqual(recommend(show,3).map(p=>p.id),['1','2','3'])
  for (const status of ['held','sold','blocked'] as const) {
    assert.equal(recommend({...show,seats:[seat(1),seat(2,{status}),seat(3)]},2).length,0)
  }
  assert.equal(recommend({...show,seats:[seat(1),seat(3)]},2).length,0)
  assert.equal(validParty([space,space],2),false)
})
test('protected seats need explicit choice and companions need their actual space', () => {
  const accessible = {...show,seats:[space,companion]}
  assert.deepEqual(recommend(accessible,2),[])
  assert.deepEqual(recommend(accessible,1,space),[space])
  assert.deepEqual(recommend(accessible,2,companion),[space,companion])
  assert.equal(validParty([companion],1),false)
  assert.equal(validParty([seat(3,{kind:'wheelchair_space'}),companion],2),false)
})
test('eye point, screen centre and lens use physical geometry, not row labels', () => {
  for (const p of [seat(1),seat(6),seat(1,{zMm:11400})]) {
    const cam = camera(room,p,390,800,1,0)
    const [x,y,z] = cam.local([5000,2600,0])
    assert.ok(Math.abs(x)<1e-8 && Math.abs(y)<1e-8 && z>0)
    assert.ok(cam.local([5100,2600,0])[0] > 0)
    assert.equal(cam.local([p.xMm,1500,p.zMm])[2],0)
  }
  const chairs = [seat(6,{row:'B',zMm:11400, obstruction:'Rail'}),seat(1),seat(6)]
  const descriptions = sightlines(room,chairs)
  assert.match(descriptions[0],/Row 2 from front.*right of centre.*° left.*° up.*Rail/)
  assert.match(descriptions[1],/Row 1 from front.*left of centre.*° right/)
  assert.match(descriptions[2],/Row 1 from front.*right of centre/)
  for (const [i,p] of chairs.entries()) {
    const aim = screenAim(room,p)
    const [, , depth] = camera(room,p,390,800,1,0).local([5000,2600,0])
    assert.ok(Math.abs(depth-aim.distance)<1e-8)
    assert.ok(descriptions[i].includes((depth/1000).toFixed(1)+' m'))
  }
})
test('geometry fingerprint is stable under input order, not coordinate or eye changes', () => {
  const hash = (...rows: Seat[]) => geometryHash(layoutInput.parse({ room, positions: rows.map(({id,priceMinor,status,sightline,...rest}) => rest) }))
  assert.equal(hash(space,companion),hash(companion,space))
  assert.notEqual(hash(space),hash({...space,eyeOffsetMm:900}))
  assert.throws(() => hash(companion),/adjacent space/)
  assert.throws(() => hash(space,{...companion,segment:'other'}),/adjacent space/)
  assert.throws(() => hash(space,space),/labels/)
  assert.throws(() => hash(seat(1,{xMm:10})),/outside/)
})

test('companions may flank one space but cannot point across segments or be orphaned', () => {
  const centre = seat(2,{kind:'wheelchair_space'})
  const left = seat(1,{kind:'companion',spaceLabel:centre.label})
  const right = seat(3,{kind:'companion',spaceLabel:centre.label})
  assert.ok(validParty([left,centre,right],3))
  assert.ok(!validParty([left,right],2))
  assert.ok(!validParty([left,{...centre,segment:'other'}],2))
  assert.ok(!validParty([left,{...centre,sellable:false}],2))
})

test('screening price pin binds cinema, currency, geometry and exact sellable coverage', () => {
  const positions = [seat(1),seat(2),seat(3,{sellable:false})]
  const a = {label:'A1',priceMinor:0}, b = {label:'A2',priceMinor:1250}
  const pin = (entries: typeof a[], cinema='east', currency='EUR', geometry='first') =>
    screeningPrices(cinema,currency,geometry,positions,entries).priceHash
  const original = pin([a,b])
  assert.equal(original,pin([b,a]))
  for (const changed of [pin([a,b],'west'),pin([a,b],'east','USD'),pin([a,b],'east','EUR','next'),pin([a,{...b,priceMinor:1251}])]) assert.notEqual(original,changed)
  for (const invalid of [[a],[a,a],[a,b,{label:'A3',priceMinor:100}],[a,{...b,priceMinor:-1}]]) assert.throws(() => pin(invalid))
  assert.throws(() => pin([a,b],'east','ZZZ'))
})

test('Together is an explicit review constraint, not a label for an individual split', () => {
  assert.equal(validParty([seat(3),seat(4)],2,'individual'),true)
  assert.equal(validParty([seat(3),seat(4)],2,'together'),false)
  assert.equal(validParty([seat(1),seat(3)],2,'together'),false)
  assert.equal(validParty([companion,space],2,'together'),true)
  assert.equal(validParty([companion],1,'individual'),false)
  assert.deepEqual(recommend({...show,seats:structuredClone(show.seats).reverse()},3).map(s=>s.id),['1','2','3'])
})

test('surveyed envelopes reject overlaps and allow staggered banks without phantom row ranks', () => {
  const geometry = (...chairs: Seat[]) => geometryHash(layoutInput.parse({room,positions:chairs.map(({id,status,sightline,priceMinor,...p})=>p)}))
  const a = seat(1), b = seat(2,{row:'B',xMm:a.xMm,zMm:a.zMm+1})
  assert.throws(()=>geometry(a,b),/Overlapping/)
  assert.throws(()=>geometry({...a,seatWidthMm:1}),/footprint/)
  assert.throws(()=>geometry({...space,seatDepthMm:600}),/footprint/)
  assert.throws(()=>geometry({...a,zMm:599}),/outside/)
  assert.ok(geometry({...a,zMm:600}))
  const opposite = seat(5,{zMm:a.zMm+1})
  assert.ok(geometry(a,opposite))
  assert.ok(sightlines(room,[opposite,a]).every(line=>line.startsWith('Row 1 ')))
  assert.ok(geometry(a,{...b,zMm:a.zMm+800}))
  assert.notEqual(geometry(a),geometry({...a,seatDepthMm:700}))
})
