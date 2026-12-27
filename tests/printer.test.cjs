const test = require('node:test')
const assert = require('node:assert/strict')
const { config } = require('@keystone-6/core')
const { createSystem, getArtifacts } = require('@keystone-6/core/___internal-do-not-use-will-break-in-patch/artifacts')
const { models } = require('../features/keystone/models/index.ts')

// Keep the printer input independent of application secrets and startup.
// Use the production Lists and Keystone's real resolver, printer and formatter.
const required = {
  Auditorium: { cinema:'Cinema' }, FilmPresentation: { film:'Film' },
  LayoutVersion: { auditorium:'Auditorium' }, LayoutSeat: { layout:'LayoutVersion' },
  Screening: { cinema:'Cinema', auditorium:'Auditorium', presentation:'FilmPresentation', layout:'LayoutVersion', publishedBy:'User' },
  ScreeningSeat: { screening:'Screening', layoutSeat:'LayoutSeat' },
  SeatBlock: { screening:'Screening', screeningSeat:'ScreeningSeat', command:'BlockEvent' },
  BlockAttempt: { screening:'Screening' }, BlockEvent: { screening:'Screening' }, SeatHold: { screening:'Screening' },
  HoldSeat: { screening:'Screening', hold:'SeatHold', screeningSeat:'ScreeningSeat' },
  HoldAttempt: { screening:'Screening' }, HoldCommand: { screening:'Screening', hold:'SeatHold' },
}
const conditional = {
  LayoutSeat: { space:'LayoutSeat' }, ScreeningSeat: { activeHold:'SeatHold', activeBlock:'SeatBlock' },
  BlockAttempt: { event:'BlockEvent' }, HoldAttempt: { committedHold:'SeatHold' },
}

test('Keystone prints required and conditional cinema links with mapped IDs, indexes and inverses', async () => {
  const system = createSystem(config({ lists:models, db:{ provider:'postgresql', url:'' } }))
  const { prisma } = await getArtifacts(system)
  const printed = new Map([...prisma.matchAll(/^model (\w+) \{([^}]+)\}/gm)].map(([,name,body]) =>
    [name, body.trim().split('\n').map(line => line.trim().replace(/\s+/g,' '))]))
  assert.deepEqual([...printed.keys()].sort(), Object.keys(models).sort())
  function once(model, line) {
    assert.equal(printed.get(model).filter(value => value === line).length, 1, model + ': ' + line)
  }
  for (const [links, suffix] of [[required,''], [conditional,'?']]) {
    for (const [owner, fields] of Object.entries(links)) {
      for (const [key, target] of Object.entries(fields)) {
        const name = owner + '_' + key
        once(owner, key + ' ' + target + suffix + ' @relation("' + name + '", fields: [' + key + 'Id], references: [id])')
        once(owner, key + 'Id String' + suffix + ' @map("' + key + '")')
        once(owner, '@@index([' + key + 'Id])')
        once(target, 'from_' + name + ' ' + owner + '[] @relation("' + name + '")')
      }
    }
  }
})
