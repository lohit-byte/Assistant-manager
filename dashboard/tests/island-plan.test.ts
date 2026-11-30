import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  IslandPlanError,
  estimateGems,
  furthestZeroGemTarget,
  planIsland,
} from '../lib/island-plan.ts'
import {
  DEFAULT_DROP,
  PING_CUSHION_MINUTES,
  type IslandDrop,
  type IslandItem,
  type IslandLadder,
  type IslandLadderNode,
} from '../lib/island.ts'

function node(
  label: string,
  gold: number,
  price: number | null = null,
  extra: Partial<IslandLadderNode> = {},
): IslandLadderNode {
  return {
    label,
    cells: 10,
    counts: { gold },
    progress_total: gold,
    price,
    ignored: false,
    ...extra,
  }
}

function ladder(nodes: IslandLadderNode[], drop: IslandDrop = DEFAULT_DROP): IslandLadder {
  return { event_kind: 'cells', duration_hours: 96, nodes, drop }
}

// Every item drips one unit per 10 minutes and starts with an empty pool, which
// keeps the exact-minimality fixture easy to brute force.
const FAST_DROP: IslandDrop = {
  gold: { pool: 0, minutes_per_item: 10 },
  food: { pool: 0, minutes_per_item: 10 },
  fight: { pool: 0, minutes_per_item: 10 },
  breed: { pool: 0, minutes_per_item: 10 },
  hatch: { pool: 0, minutes_per_item: 10 },
  pvp: { pool: 0, minutes_per_item: 10 },
}

function hasCode(code: string) {
  return (error: unknown): boolean => {
    assert.ok(error instanceof IslandPlanError)
    assert.equal(error.code, code)
    return true
  }
}

test('a generous budget waits every node out naturally for zero gems', () => {
  const plan = planIsland({
    ladder: ladder([node('a', 7, 100), node('b', 8, 100)]),
    targetIndex: 2,
    windowMinutes: 1000,
  })

  assert.deepEqual(
    plan.steps.map((step) => step.kind),
    ['collect', 'collect'],
  )
  assert.deepEqual(
    plan.steps.map((step) => step.wait_minutes),
    [80, 160],
  )
  assert.deepEqual(
    plan.steps.map((step) => step.at_minutes),
    [80, 240],
  )
  assert.equal(plan.reachable, true)
  assert.equal(plan.total_gems, 0)
  assert.equal(plan.total_minutes, 240)
  assert.equal(plan.zero_gem_minutes, 240)
  assert.equal(plan.budget_minutes, 1000)
  assert.deepEqual(
    plan.steps.map((step) => step.seq),
    [1, 2],
  )
})

test('tight two-node budget is exactly the brute-force optimum, not greedy', () => {
  const a = node('a', 10, 50)
  const b = node('b', 10, 100)
  const budget = 60
  const plan = planIsland({
    ladder: ladder([a, b], FAST_DROP),
    targetIndex: 2,
    windowMinutes: budget,
  })

  // Both nodes need 10 * 10 = 100 natural minutes; the budget is 60.
  let bruteBest = Number.POSITIVE_INFINITY
  let bruteWaits: [number, number] = [0, 0]
  for (let w1 = 0; w1 <= 100; w1 += 1) {
    for (let w2 = 0; w2 <= 100; w2 += 1) {
      if (w1 + w2 > budget) continue
      const cost = (estimateGems(a, w1, FAST_DROP) ?? 0) + (estimateGems(b, w2, FAST_DROP) ?? 0)
      if (cost < bruteBest) {
        bruteBest = cost
        bruteWaits = [w1, w2]
      }
    }
  }

  assert.equal(plan.total_gems, bruteBest)
  assert.equal(bruteBest, 66)
  assert.deepEqual(bruteWaits, [0, 60])
  assert.deepEqual(
    plan.steps.map((step) => step.wait_minutes),
    [0, 60],
  )
  assert.deepEqual(
    plan.steps.map((step) => step.gems),
    [50, 16],
  )

  // Plausible single-choice greedies: dump the whole budget on the first node
  // (then the leftover on the other), in either order.
  function greedyCost(order: number[]): number {
    const nodes = [a, b]
    const naturals = [100, 100]
    let left = budget
    let total = 0
    for (const index of order) {
      const wait = Math.min(naturals[index], left)
      total += estimateGems(nodes[index], wait, FAST_DROP) ?? 0
      left -= wait
    }
    return total
  }

  const cheapestFirst = greedyCost([0, 1])
  const otherFirst = greedyCost([1, 0])
  assert.equal(cheapestFirst, 108)
  assert.equal(otherFirst, 66)
  assert.ok((plan.total_gems ?? 0) < cheapestFirst)
  assert.ok((plan.total_gems ?? 0) <= otherFirst)
})

test('collected items shorten the first node and lower its gem cost', () => {
  const base = ladder([node('a', 20, 1000)])
  const plain = planIsland({ ladder: base, targetIndex: 1, windowMinutes: 400 })
  const collected = { gold: 10 }
  const boosted = planIsland({
    ladder: base,
    targetIndex: 1,
    windowMinutes: 400,
    collected,
  })

  // 20 gold, pool 6, drip 80 min: 1120 natural minutes, or 320 with 10 collected.
  assert.equal(plain.zero_gem_minutes, 14 * 80)
  assert.equal(boosted.zero_gem_minutes, 4 * 80)
  assert.equal(plain.steps[0].gems, 204)
  assert.equal(boosted.steps[0].gems, 0)
  assert.ok(boosted.steps[0].wait_minutes < plain.steps[0].wait_minutes)
  assert.deepEqual(boosted.steps[0].collected, { gold: 16 })

  // Inputs are never mutated.
  assert.deepEqual(collected, { gold: 10 })
  assert.deepEqual(base.nodes[0].counts, { gold: 20 })
})

test('a buffer shrinks the budget and can force gems', () => {
  const base = ladder([node('a', 20, 1000)])
  const noBuffer = planIsland({ ladder: base, targetIndex: 1, windowMinutes: 1200 })
  const buffered = planIsland({
    ladder: base,
    targetIndex: 1,
    windowMinutes: 1200,
    bufferMinutes: 200,
  })

  assert.equal(noBuffer.budget_minutes, 1200)
  assert.equal(buffered.budget_minutes, 1000)
  assert.equal(noBuffer.reachable, true)
  assert.equal(noBuffer.total_gems, 0)
  assert.equal(noBuffer.total_minutes, 1120)
  assert.equal(buffered.reachable, false)
  assert.ok((buffered.total_gems ?? 0) > 0)
  assert.equal(buffered.total_gems, 10)
  assert.equal(buffered.total_minutes, 960)
  assert.ok(buffered.total_minutes <= buffered.budget_minutes)
})

test('unknown prices are waited out naturally and poison total_gems', () => {
  const plan = planIsland({
    ladder: ladder([node('a', 20, null), node('b', 20, 500)]),
    targetIndex: 2,
    windowMinutes: 500,
  })

  const [unpriced, priced] = plan.steps
  assert.equal(unpriced.gems, null)
  assert.equal(unpriced.wait_minutes, 14 * 80)
  assert.equal(unpriced.kind, 'collect')
  assert.equal(plan.total_gems, null)
  assert.equal(plan.reachable, false)

  // The unpriced node consumes the whole budget (natural floor), so the priced
  // node pays at wait 0: ceil(500 * raw(14 gold) / raw(20 gold)).
  assert.equal(priced.wait_minutes, 0)
  assert.equal(priced.gems, 245)
  assert.equal(plan.total_minutes, 14 * 80)
})

test('the exported estimate follows the in-game gem cost tables', () => {
  const priced = node('a', 20, 1000)
  assert.equal(estimateGems(priced, 0, DEFAULT_DROP), 490)
  assert.equal(estimateGems(priced, 400, DEFAULT_DROP), 204)
  assert.equal(estimateGems(priced, 14 * 80, DEFAULT_DROP), 0)
  // Waits are clamped to the natural wait.
  assert.equal(estimateGems(priced, 5000, DEFAULT_DROP), 0)
  assert.equal(estimateGems(node('a', 20, null), 0, DEFAULT_DROP), null)
})

test('currentIndex skips earlier nodes and keeps ladder indices', () => {
  const plan = planIsland({
    ladder: ladder([
      node('a', 7, 100),
      node('b', 7, 100, { ignored: true }),
      node('c', 7, 100),
      node('d', 7, 100),
    ]),
    targetIndex: 3,
    currentIndex: 2,
    windowMinutes: 1000,
  })

  assert.equal(plan.current_index, 2)
  assert.equal(plan.target_index, 3)
  assert.deepEqual(
    plan.steps.map((step) => step.seq),
    [1, 2],
  )
  assert.deepEqual(
    plan.steps.map((step) => step.node_index),
    [2, 3],
  )
  assert.deepEqual(
    plan.steps.map((step) => step.node_label),
    ['c', 'd'],
  )
  assert.deepEqual(
    plan.steps.map((step) => step.at_minutes),
    [80, 160],
  )
})

test('first_ping_minutes is the first claim time plus the ping cushion', () => {
  const plan = planIsland({
    ladder: ladder([node('a', 7, 100), node('b', 7, 100)]),
    targetIndex: 2,
    windowMinutes: 1000,
  })
  assert.equal(plan.steps[0].at_minutes, 80)
  assert.equal(plan.first_ping_minutes, 80 + PING_CUSHION_MINUTES)
  assert.equal(plan.first_ping_minutes, 82)
  // The cushion is not baked into the step times.
  assert.equal(plan.steps[1].at_minutes, 160)
})

test('a custom drop changes the natural time', () => {
  const base = ladder([node('a', 26, 100)])
  const plain = planIsland({ ladder: base, targetIndex: 1, windowMinutes: 5000 })
  const fast = planIsland({
    ladder: ladder([node('a', 26, 100)], {
      ...DEFAULT_DROP,
      gold: { pool: 6, minutes_per_item: 40 },
    }),
    targetIndex: 1,
    windowMinutes: 5000,
  })

  assert.equal(plain.steps[0].wait_minutes, (26 - 6) * 80)
  assert.equal(fast.steps[0].wait_minutes, (26 - 6) * 40)
  assert.equal(fast.zero_gem_minutes, plain.zero_gem_minutes / 2)
})

test('collected above the requirement clamps instead of going negative', () => {
  const plan = planIsland({
    ladder: ladder([node('a', 10, 100)]),
    targetIndex: 1,
    windowMinutes: 1000,
    collected: { gold: 100 },
  })

  assert.equal(plan.zero_gem_minutes, 0)
  assert.equal(plan.steps[0].wait_minutes, 0)
  assert.equal(plan.steps[0].gems, 0)
  assert.equal(plan.steps[0].kind, 'collect')
  assert.deepEqual(plan.steps[0].remaining, { gold: 0 })
  assert.deepEqual(plan.steps[0].collected, { gold: 10 })
  assert.equal(plan.reachable, true)
  assert.equal(plan.total_gems, 0)
})

test('validation errors carry an explicit code', () => {
  assert.throws(
    () => planIsland({ ladder: ladder([]), targetIndex: 1, windowMinutes: 1000 }),
    hasCode('empty_ladder'),
  )
  assert.throws(
    () =>
      planIsland({
        ladder: ladder([node('a', 7, 100, { ignored: true })]),
        targetIndex: 1,
        windowMinutes: 1000,
      }),
    hasCode('empty_ladder'),
  )

  const two = ladder([node('a', 7, 100), node('b', 7, 100)])
  assert.throws(
    () => planIsland({ ladder: two, targetIndex: 3, windowMinutes: 1000 }),
    hasCode('target_out_of_range'),
  )
  assert.throws(
    () => planIsland({ ladder: two, targetIndex: 0, windowMinutes: 1000 }),
    hasCode('target_out_of_range'),
  )
  assert.throws(
    () => planIsland({ ladder: two, targetIndex: 1.5, windowMinutes: 1000 }),
    hasCode('target_out_of_range'),
  )
  assert.throws(
    () => planIsland({ ladder: two, targetIndex: 2, currentIndex: 3, windowMinutes: 1000 }),
    hasCode('current_after_target'),
  )
  assert.throws(
    () => planIsland({ ladder: two, targetIndex: 2, currentIndex: 1.5, windowMinutes: 1000 }),
    hasCode('current_after_target'),
  )
  assert.throws(
    () =>
      planIsland({
        ladder: two,
        targetIndex: 1,
        windowMinutes: 100,
        bufferMinutes: 200,
      }),
    hasCode('window_elapsed'),
  )

  // currentIndex below 1 clamps to the first node.
  const clamped = planIsland({
    ladder: two,
    targetIndex: 2,
    currentIndex: 0,
    windowMinutes: 1000,
  })
  assert.equal(clamped.current_index, 1)
  assert.equal(clamped.steps.length, 2)
})

test('tight multi-node plans stay inside the budget; unpriced nodes are the floor', () => {
  const tight = planIsland({
    ladder: ladder([node('a', 20, 1000), node('b', 20, 1000), node('c', 20, 1000)]),
    targetIndex: 3,
    windowMinutes: 500,
  })
  assert.equal(tight.budget_minutes, 500)
  assert.equal(tight.reachable, false)
  assert.ok(tight.total_minutes <= tight.budget_minutes)
  assert.ok((tight.total_gems ?? 0) > 0)

  // A priced single node also respects the budget: its wait is capped.
  const priced = planIsland({
    ladder: ladder([node('a', 20, 1000)]),
    targetIndex: 1,
    windowMinutes: 400,
  })
  assert.ok(priced.total_minutes <= priced.budget_minutes)
  assert.equal(priced.budget_minutes, 400)

  // Documented unavoidable natural floor: an unpriced node cannot be paid, so
  // its natural wait is forced even when it overruns the budget.
  const floor = planIsland({
    ladder: ladder([node('a', 20, null)]),
    targetIndex: 1,
    windowMinutes: 400,
  })
  assert.equal(floor.budget_minutes, 400)
  assert.equal(floor.total_minutes, 14 * 80)
  assert.ok(floor.total_minutes > floor.budget_minutes)
  assert.equal(floor.steps[0].gems, null)
  assert.equal(floor.total_gems, null)
})

test('furthestZeroGemTarget finds the highest node whose wait still fits, and skips priced ones', () => {
  // 10 minutes per gold unit. Node waits: 100, 200, 300 minutes.
  // A 250-minute window reaches node 2 for free but node 3 needs 300.
  const three = ladder([
    node('a', 10, 50),
    node('b', 10, 50),
    node('c', 10, 50),
  ], FAST_DROP)

  assert.equal(
    furthestZeroGemTarget({ ladder: three, windowMinutes: 250 }),
    2,
  )
  // A generous window reaches the top of the ladder without a gem.
  assert.equal(
    furthestZeroGemTarget({ ladder: three, windowMinutes: 300 }),
    3,
  )
  // Every node needs a paid claim: nothing is free.
  const paid = ladder([node('a', 10, 50)], FAST_DROP)
  assert.equal(
    furthestZeroGemTarget({ ladder: paid, windowMinutes: 0 }),
    null,
  )
})

test('furthestZeroGemTarget respects the current node and ignored rows', () => {
  const ignored = node('skip-me', 10, null, { ignored: true })
  const three = ladder([node('a', 10, 50), ignored, node('c', 10, 50)], FAST_DROP)

  assert.equal(
    furthestZeroGemTarget({ ladder: three, windowMinutes: 500, currentIndex: 2 }),
    2,
  )
})

// Pools are 0 on purpose: the captures were taken with the node's free drops
// still sitting in the pool, so the price on screen counts every uncollected item.
const NO_POOL: IslandDrop = {
  gold: { pool: 0, minutes_per_item: 80 },
  food: { pool: 0, minutes_per_item: 120 },
  fight: { pool: 0, minutes_per_item: 120 },
  breed: { pool: 0, minutes_per_item: 480 },
  hatch: { pool: 0, minutes_per_item: 480 },
  pvp: { pool: 0, minutes_per_item: 96 },
}

function singleNode(n: IslandLadderNode): IslandLadder {
  return { event_kind: 'relics', duration_hours: 72, nodes: [n], drop: NO_POOL }
}

test('mid-node prices match the in-game captures of 2026-11-25', () => {
  // Live Equipment challenge ladder rows, captured from the game.
  const node4: IslandLadderNode = {
    label: 'x3',
    cells: 3,
    counts: { gold: 22, food: 12, fight: 3, breed: 3, pvp: 4 },
    progress_total: 44,
    price: 121,
    ignored: false,
  }
  const node5: IslandLadderNode = {
    label: 'x5',
    cells: 5,
    counts: { gold: 30, food: 17, hatch: 5, pvp: 6 },
    progress_total: 58,
    price: 350,
    ignored: false,
  }

  const cases: Array<[IslandLadderNode, Partial<Record<IslandItem, number>>, number]> = [
    // 35/44 → 7 gems, 36/44 → 6, 37/44 → 6.
    [node4, { gold: 17, food: 11, fight: 3, breed: 2, pvp: 2 }, 7],
    [node4, { gold: 17, food: 11, fight: 3, breed: 2, pvp: 3 }, 6],
    [node4, { gold: 17, food: 11, fight: 3, breed: 2, pvp: 4 }, 6],
    // 5/58 → 280 gems, 6/58 → 278, 12/58 → 223.
    [node5, { gold: 4, hatch: 1 }, 280],
    [node5, { gold: 4, hatch: 1, pvp: 1 }, 278],
    [node5, { gold: 6, food: 4, hatch: 1, pvp: 1 }, 223],
  ]

  for (const [row, collected, expected] of cases) {
    const plan = planIsland({
      ladder: singleNode(row),
      targetIndex: 1,
      windowMinutes: 0,
      collected,
    })
    assert.equal(plan.steps[0].gems, expected)
  }
})

test('Monster Challenge x30 captures match the discount model (2026-11-30)', () => {
  // Live Monster Challenge reward node: REWARD PROGRESS caps 40 gold / 22 food /
  // 6 breed / 8 Fight Multiplayer (= pvp), bar denominator 76, zero-collected
  // price 427 gems. The in-game "1 ITEM" prices (1/1/3/1 gems) are flat shop
  // prices and are not the guider's item cost tables.
  const node: IslandLadderNode = {
    label: 'x30',
    cells: 30,
    counts: { gold: 40, food: 22, breed: 6, pvp: 8 },
    progress_total: 76,
    price: 427,
    ignored: false,
  }

  const cases: Array<[Partial<Record<IslandItem, number>>, number]> = [
    [{}, 427], // 0/76
    [{ gold: 1 }, 410], // 1/76
    [{ gold: 1, breed: 1 }, 408], // 2/76
    [{ gold: 1, breed: 1, pvp: 1 }, 406], // 3/76
    [{ gold: 2, food: 2, breed: 1, pvp: 1 }, 377], // 6/76
  ]

  for (const [collected, expected] of cases) {
    const plan = planIsland({
      ladder: singleNode(node),
      targetIndex: 1,
      windowMinutes: 0,
      collected,
    })
    assert.equal(plan.steps[0].gems, expected)
  }
})

test('a fully uncollected node costs its captured price', () => {
  const row: IslandLadderNode = {
    label: 'x3',
    cells: 3,
    counts: { gold: 22, food: 12, fight: 3, breed: 3, pvp: 4 },
    progress_total: 44,
    price: 121,
    ignored: false,
  }
  const plan = planIsland({ ladder: singleNode(row), targetIndex: 1, windowMinutes: 0 })
  assert.equal(plan.steps[0].gems, 121)
})
