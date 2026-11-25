import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  NODES_PER_LAP,
  dypRemaining,
  isAwake,
  isDypComplete,
  localHour,
  nextNode,
  nodeKey,
  parseSheetTarget,
  quietWindowLabel,
  sheetOptions,
  visibleRaceTeams,
} from '../lib/race.ts'
import { parseNodeSheet } from '../lib/node-sheet.ts'

test('nodeKey renders the lap.node key the sheet and bot use', () => {
  assert.equal(nodeKey(3, 4), '3.4')
  assert.equal(NODES_PER_LAP, 5)
})

test('nextNode wraps after node 5 and starts from the 0.0 sentinel', () => {
  assert.deepEqual(nextNode(0, 0), { lap: 1, node: 1 })
  assert.deepEqual(nextNode(1, 0), { lap: 1, node: 1 })
  assert.deepEqual(nextNode(1, 4), { lap: 1, node: 5 })
  assert.deepEqual(nextNode(1, 5), { lap: 2, node: 1 })
  assert.deepEqual(nextNode(9, 5), { lap: 10, node: 1 })
})

test('parseSheetTarget reads the leading count of a task text', () => {
  assert.equal(parseSheetTarget('15 breed'), 15)
  assert.equal(parseSheetTarget('1.5K members'), 1500)
  assert.equal(parseSheetTarget('20,000 food'), 20000)
  assert.equal(parseSheetTarget('2m gold'), 2_000_000)
  assert.equal(parseSheetTarget('  7  hatch  '), 7)
})

test('parseSheetTarget returns null when there is no leading count', () => {
  assert.equal(parseSheetTarget(null), null)
  assert.equal(parseSheetTarget(undefined), null)
  assert.equal(parseSheetTarget(''), null)
  assert.equal(parseSheetTarget('breed 15'), null)
  assert.equal(parseSheetTarget('K 15'), null)
})

test('dypRemaining never goes negative and completion needs a real target', () => {
  assert.equal(dypRemaining({ dyp_target: 10, dyp_progress: 3 }), 7)
  assert.equal(dypRemaining({ dyp_target: 10, dyp_progress: 12 }), 0)
  assert.equal(isDypComplete({ dyp_target: 10, dyp_progress: 10 }), true)
  assert.equal(isDypComplete({ dyp_target: 10, dyp_progress: 9 }), false)
  assert.equal(isDypComplete({ dyp_target: 0, dyp_progress: 0 }), false)
})

test('sheetOptions sorts numerically and ignores unparseable keys', () => {
  const nodes = {
    '10.2': { ofa: '', dyp: '', je: '' },
    '2.1': { ofa: '', dyp: '', je: '' },
    '1.3': { ofa: '', dyp: '', je: '' },
    'not-a-node': { ofa: '', dyp: '', je: '' },
    '1.x': { ofa: '', dyp: '', je: '' },
  }
  assert.deepEqual(
    sheetOptions(nodes).map((option) => option.key),
    ['1.3', '2.1', '10.2'],
  )
  assert.deepEqual(sheetOptions(nodes)[1], { key: '2.1', lap: 2, node: 1 })
  assert.deepEqual(sheetOptions({}), [])
})

test('isAwake is wrap-around aware', () => {
  // Quiet 08:00-23:00 (the defaults): awake late at night and early morning.
  assert.equal(isAwake(12, 8, 23), false)
  assert.equal(isAwake(23, 8, 23), true)
  assert.equal(isAwake(7, 8, 23), true)
  // Quiet 22:00-06:00: awake during the day.
  assert.equal(isAwake(23, 22, 6), false)
  assert.equal(isAwake(5, 22, 6), false)
  assert.equal(isAwake(6, 22, 6), true)
  assert.equal(isAwake(21, 22, 6), true)
  // start === end means there is no quiet window.
  assert.equal(isAwake(3, 8, 8), true)
})

test('quietWindowLabel formats both normal and wrap-around windows', () => {
  assert.equal(quietWindowLabel(8, 23), '08:00\u201323:00')
  assert.equal(quietWindowLabel(22, 6), '22:00\u201306:00')
  assert.equal(quietWindowLabel(0, 0), '00:00\u201300:00')
})

test('localHour applies minute-precision UTC offsets', () => {
  const midnight = new Date('2030-01-01T00:00:00Z')
  assert.equal(localHour(0, midnight), 0)
  assert.equal(localHour(330, midnight), 5) // UTC+5:30
  assert.equal(localHour(-180, midnight), 21) // UTC-3
  assert.equal(localHour(330, new Date('2030-01-01T20:00:00Z')), 1)
})

test('parseNodeSheet accepts the legacy plain-string sheet', () => {
  const parsed = parseNodeSheet({
    '0.1': { ofa: 'OFA task', dyp: '15 breed', je: 'JE task' },
    '0.2': { ofa: 'OFA 2', dyp: '20 breed', je: 'JE 2' },
  })
  assert.deepEqual(parsed.warnings, [])
  assert.equal(Object.keys(parsed.nodes).length, 2)
  assert.deepEqual(parsed.nodes['0.1'], { ofa: 'OFA task', dyp: '15 breed', je: 'JE task' })
})

test('parseNodeSheet accepts the Helper-bot {task, target} sheet and keeps raw task text', () => {
  const parsed = parseNodeSheet({
    nodes: {
      '1.2': {
        ofa: { task: 'OFA 40 hatch', target: 40 },
        dyp: { task: '1.5K breed', target: 1500 },
        je: { task: 'JE craft 5', target: '5' },
      },
    },
  })
  assert.deepEqual(parsed.warnings, [])
  assert.deepEqual(parsed.nodes['1.2'], {
    ofa: 'OFA 40 hatch',
    dyp: '1.5K breed',
    je: 'JE craft 5',
  })
  // The target is not folded into the text; the page parses it from the text.
  assert.equal(parseSheetTarget(parsed.nodes['1.2'].dyp), 1500)
})

test('parseNodeSheet skips malformed nodes with warnings and keeps the good ones', () => {
  const parsed = parseNodeSheet({
    '2.3': { ofa: 'ok', dyp: 'ok', je: 'ok' },
    'no-dot': { ofa: 'a', dyp: 'b', je: 'c' },
    '2.4': { ofa: 'a', dyp: 'b' },
    '2.5': 'not an object',
    '2.6': { ofa: 1, dyp: 2, je: 3 },
  })
  assert.deepEqual(Object.keys(parsed.nodes), ['2.3'])
  assert.equal(parsed.warnings.length, 4)
  assert.ok(parsed.warnings.some((warning) => warning.includes('no-dot')))
  assert.ok(parsed.warnings.some((warning) => warning.includes('2.4') && warning.includes('missing je')))
  assert.ok(parsed.warnings.some((warning) => warning.includes('2.5')))
  assert.ok(parsed.warnings.some((warning) => warning.includes('2.6')))
})

test('parseNodeSheet rejects only a non-object payload or nodes wrapper', () => {
  assert.throws(() => parseNodeSheet(null), /expected an object/)
  assert.throws(() => parseNodeSheet('nope'), /expected an object/)
  assert.throws(() => parseNodeSheet([]), /expected an object/)
  assert.throws(() => parseNodeSheet({ nodes: [] }), /expected 'nodes' to be an object/)
})


test('visibleRaceTeams gives staff every team and a captain only their own', () => {
  const teams = [
    { id: 1, name: 'A' },
    { id: 2, name: 'B' },
    { id: 3, name: 'C' },
  ]
  assert.deepEqual(
    visibleRaceTeams(teams, true, []).map((team) => team.id),
    [1, 2, 3],
  )
  assert.deepEqual(
    visibleRaceTeams(teams, false, [2]).map((team) => team.id),
    [2],
  )
  assert.deepEqual(visibleRaceTeams(teams, false, []), [])
  // captain ids may arrive as strings from the API
  assert.deepEqual(
    visibleRaceTeams(teams, false, ['3'] as unknown as number[]).map((team) => team.id),
    [3],
  )
})

