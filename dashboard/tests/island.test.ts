import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_DROP,
  generateSchedule,
  nodeNaturalMinutes,
  normalizeLadderKind,
  parseLadder,
  pingTime,
  stepPingMinutes,
  upcomingPings,
  type IslandLadder,
  type IslandLadderNode,
} from '../lib/island.ts'

function node(label: string, gold: number, extra: Partial<IslandLadderNode> = {}): IslandLadderNode {
  return {
    label,
    cells: 10,
    counts: { gold },
    progress_total: gold,
    price: null,
    ignored: false,
    ...extra,
  }
}

function ladder(...nodes: IslandLadderNode[]): IslandLadder {
  return { event_kind: 'cells', duration_hours: 96, nodes, drop: DEFAULT_DROP }
}

test('natural minutes use the drop pool and are zero below it', () => {
  assert.equal(nodeNaturalMinutes(node('a', 6), DEFAULT_DROP), 0)
  assert.equal(nodeNaturalMinutes(node('a', 25), DEFAULT_DROP), (25 - 6) * 80)
  assert.equal(
    nodeNaturalMinutes({ ...node('a', 1), counts: { food: 10 } }, DEFAULT_DROP),
    (10 - 4) * 120,
  )
})

test('parseLadder rejects a mismatched progress total and unknown items', () => {
  assert.throws(
    () => parseLadder({ ...ladder(node('a', 7)), nodes: [{ ...node('a', 7), progress_total: 99 }] }),
    /progress_total/,
  )
  assert.throws(
    () => parseLadder({ ...ladder(node('a', 7)), nodes: [{ ...node('a', 7), counts: { gems: 3 } }] }),
    /unknown item/,
  )
  assert.throws(() => parseLadder({ ...ladder(node('a', 7)), nodes: [] }), /no nodes/)
})

test('small ladder is collected without skips', () => {
  const sched = generateSchedule(ladder(node('a', 7), node('b', 7), node('c', 7)), 3, 96 * 60, {
    bufferHours: 7,
  })
  assert.deepEqual(
    sched.steps.map((s) => s.kind),
    ['collect', 'collect', 'collect'],
  )
  assert.deepEqual(
    sched.steps.map((s) => s.at_minutes),
    [80, 160, 240],
  )
  assert.equal(sched.total_skip_gems, 0)
})

test('heavy ladder skips the leftover hours', () => {
  const sched = generateSchedule(
    ladder(node('a', 54), node('b', 54), node('c', 54)),
    3,
    96 * 60,
    { bufferHours: 7 },
  )
  assert.ok(sched.steps.some((s) => s.kind === 'skip'))
  assert.equal(sched.steps.at(-1)!.at_minutes, 96 * 60 - 7 * 60)
})

test('target and buffer errors are explicit', () => {
  assert.throws(
    () => generateSchedule(ladder(node('a', 7)), 2, 96 * 60),
    (e: any) => e.code === 'target_out_of_range',
  )
  assert.throws(
    () => generateSchedule(ladder(node('a', 7)), 1, 60, { bufferHours: 7 }),
    (e: any) => e.code === 'buffer_too_large',
  )
})

test('gem totals are null unless every skip is priced', () => {
  const priced = generateSchedule(
    ladder(node('a', 54, { price: 600 }), node('b', 54, { price: 500 })),
    2,
    96 * 60,
    { bufferHours: 7 },
  )
  assert.equal(priced.total_skip_gems, 500)
  const missing = generateSchedule(
    ladder(node('a', 54, { price: 500 }), node('b', 54, { price: null })),
    2,
    96 * 60,
    { bufferHours: 7 },
  )
  assert.equal(missing.total_skip_gems, null)
})

test('shift moves steps and clamps inside the window', () => {
  const base = generateSchedule(ladder(node('a', 54), node('b', 54)), 2, 96 * 60, {
    bufferHours: 7,
  })
  const shifted = generateSchedule(ladder(node('a', 54), node('b', 54)), 2, 96 * 60, {
    bufferHours: 7,
    shiftMinutes: 120,
  })
  assert.deepEqual(
    shifted.steps.map((s) => s.at_minutes),
    base.steps.map((s) => s.at_minutes + 120),
  )
  const clamped = generateSchedule(ladder(node('a', 54), node('b', 54)), 2, 96 * 60, {
    bufferHours: 7,
    shiftMinutes: 99999,
  })
  assert.ok(clamped.steps.at(-1)!.at_minutes <= 96 * 60)
})

test('ping time is step time plus two minutes', () => {
  const sched = generateSchedule(ladder(node('a', 7)), 1, 96 * 60)
  assert.equal(stepPingMinutes(sched.steps[0]), 82)
  assert.equal(
    pingTime(new Date('2030-01-01T00:00:00Z'), sched.steps[0]).toISOString(),
    '2030-01-01T01:22:00.000Z',
  )
  const from = new Date('2030-01-01T02:00:00Z')
  assert.equal(
    upcomingPings(
      new Date('2030-01-01T00:00:00Z'),
      [sched.steps[0], { ...sched.steps[0], seq: 2, at_minutes: 180 }],
      from,
      1,
    ).length,
    1,
  )
})

test('a ladder inherits the event kind and window it is saved against', () => {
  const cells = ladder(node('a', 7))
  assert.equal(cells.duration_hours, 96)

  const relics = normalizeLadderKind(cells, 'relics')
  assert.equal(relics.event_kind, 'relics')
  assert.equal(relics.duration_hours, 72)
  // The nodes themselves are preserved: only the kind and window change.
  assert.deepEqual(relics.nodes, cells.nodes)
  assert.equal(cells.event_kind, 'cells', 'the input ladder is not mutated')

  assert.equal(normalizeLadderKind(cells, 'vault').duration_hours, 48)
})
