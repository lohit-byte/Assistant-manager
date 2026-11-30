import {
  PING_CUSHION_MINUTES,
  type IslandDrop,
  type IslandItem,
  type IslandLadder,
  type IslandLadderNode,
} from './island.ts'

type IslandPlanErrorCode =
  | 'empty_ladder'
  | 'target_out_of_range'
  | 'current_after_target'
  | 'window_elapsed'

export class IslandPlanError extends Error {
  code: IslandPlanErrorCode

  constructor(code: IslandPlanErrorCode, message: string) {
    super(message)
    this.name = 'IslandPlanError'
    this.code = code
  }
}

export type PlanStepKind = 'collect' | 'claim'

export interface PlanStep {
  /** 1-based over the plan's nodes. */
  seq: number
  /** 1-based index among the non-ignored ladder nodes. */
  node_index: number
  node_label: string
  /** 'collect' when gems === 0, else 'claim'. */
  kind: PlanStepKind
  /** Cumulative minutes from plan start when this node is claimable. */
  at_minutes: number
  /** Wait spent on this node. */
  wait_minutes: number
  /** Cost paid at that moment; null when the price is unknown. */
  gems: number | null
  /** node.counts copy. */
  required: Partial<Record<IslandItem, number>>
  /** Effectively available at plan start for this node (pool + entered). */
  collected: Partial<Record<IslandItem, number>>
  /** What is still missing at the claim moment. */
  remaining: Partial<Record<IslandItem, number>>
}

export interface IslandPlan {
  target_index: number
  current_index: number
  buffer_minutes: number
  /** windowMinutes - bufferMinutes, clamped to >= 0. */
  budget_minutes: number
  steps: PlanStep[]
  /** Sum of waits. */
  total_minutes: number
  /** Sum of natural waits (a plan with no gems). */
  zero_gem_minutes: number
  /** null when any step has an unknown price. */
  total_gems: number | null
  /** zero_gem_minutes <= budget_minutes. */
  reachable: boolean
  /** steps[0].at_minutes + PING_CUSHION_MINUTES, or null when there are no steps. */
  first_ping_minutes: number | null
}

/**
 * Everything the drip model needs about one node, pre-computed once.
 *
 * `remaining0` is aligned with `items`. It is `count_j - min(count_j,
 * entered_j + pool_j)`: items already sitting in the drop pool (plus whatever
 * the player already collected on the current node) are assumed collectable at
 * plan start, so only the rest has to drip.
 */
interface NodeDrip {
  items: IslandItem[]
  counts: number[]
  rates: number[]
  pools: number[]
  entered: number[]
  remaining0: number[]
  total: number
  natural: number
}

const NO_RATE = { pool: 0, minutes_per_item: 0 }

function analyzeNode(
  node: IslandLadderNode,
  drop: IslandDrop,
  collected: Partial<Record<IslandItem, number>>,
): NodeDrip {
  const entries = Object.entries(node.counts) as [IslandItem, number][]
  const drip: NodeDrip = {
    items: [],
    counts: [],
    rates: [],
    pools: [],
    entered: [],
    remaining0: [],
    total: 0,
    natural: 0,
  }

  for (const [item, rawCount] of entries) {
    const count = Math.max(0, rawCount)
    const rate = (drop[item] ?? NO_RATE) as { pool: number; minutes_per_item: number }
    const pool = Math.max(0, rate.pool)
    const minutesPerItem = Math.max(0, rate.minutes_per_item)
    const entered = Math.max(0, Math.floor(collected[item] ?? 0))
    // The pool is collectable at plan start, so those items never need to drip.
    const available = Math.min(count, entered + pool)
    const remaining = Math.max(0, count - available)

    drip.items.push(item)
    drip.counts.push(count)
    drip.rates.push(minutesPerItem)
    drip.pools.push(pool)
    drip.entered.push(entered)
    drip.remaining0.push(remaining)
    drip.total += count
    drip.natural = Math.max(drip.natural, remaining * minutesPerItem)
  }

  return drip
}

/** remaining_j(w) = max(0, remaining_j(0) - floor(w / r_j)). */
function remainingAt(drip: NodeDrip, waitMinutes: number): number[] {
  return drip.remaining0.map((remaining, index) => {
    if (remaining <= 0) return 0
    const rate = drip.rates[index]
    // A zero rate cannot drip: such items simply never arrive naturally.
    if (rate <= 0) return remaining
    return Math.max(0, remaining - Math.floor(waitMinutes / rate))
  })
}

function triangular(remaining: number): number {
  return (remaining * (remaining + 1)) / 2
}

/**
 * Raw gem cost of the `remaining` items of one type, taken from the community
 * Progressive Islands guider (`ML_progressiveGuider.pl`). Every node of every
 * event uses the same six item types (gold 1, food 1, fight 3, breed 34,
 * hatch 34, PvP 1), so these tables are fixed:
 *
 *   gold  1, 2, 4, 5, 7, 8, 10, 11, ...  (cumulative)
 *   food  1, 2, 3, 4, 5, ...             (triangular)
 *   fight 3, 7, 11, 15, ...              (2r^2 + r)
 *   breed 3, 4, 5, 6, ...                (triangular + 2r)
 *   hatch same as breed
 *   pvp   same as food
 *
 * The in-game claim price is the raw cost times the node's discount. The
 * discount is not stored on the ladder, so it is derived from the captured
 * zero-collected price (`price`): discount = price / raw(counts).
 */
const ITEM_COST: Record<IslandItem, (remaining: number) => number> = {
  gold(remaining) {
    let total = 0
    for (let index = 1; index <= remaining; index += 1) {
      total += Math.floor((index - 1) / 2) * 3 + (index % 2 === 1 ? 1 : 2)
    }
    return total
  },
  food: triangular,
  fight: (remaining) => 2 * remaining * remaining + remaining,
  breed: (remaining) => triangular(remaining) + 2 * remaining,
  hatch: (remaining) => triangular(remaining) + 2 * remaining,
  pvp: triangular,
}

/** Σ ITEM_COST[item](count) over the node's item counts. */
function rawCost(items: IslandItem[], counts: number[]): number {
  return items.reduce((total, item, index) => total + ITEM_COST[item](Math.max(0, counts[index])), 0)
}

/**
 * The captured zero-collected price is the node's raw cost rounded down by its
 * hidden discount: price = ceil(raw(counts) * percent / 100). Dividing that
 * already-rounded price back out drifts a gem late in a node, so recover the
 * integer percent the guider deduces — the largest p in 99..0 whose rounding
 * reproduces the captured price — and apply it to the remaining items.
 */
function discountPercent(fullRaw: number, price: number): number | null {
  for (let percent = 99; percent >= 0; percent -= 1) {
    if (Math.ceil((fullRaw * percent) / 100) === price) return percent
  }
  return null
}

/**
 * Gem cost at wait `w`:
 *   0 when nothing remains, null when the node has no known price, else
 *   ceil(discount% * raw(remaining_j(w)) / 100), falling back to
 *   ceil(price * raw(remaining_j(w)) / raw(count_j)) when no integer discount
 *   reproduces the captured price.
 *
 * Verified against in-game captures: 2026-11-25 Equipment challenge (node 4 at
 * 35/44 → 7 gems, 36/44 → 6, 37/44 → 6; node 5 at 5/58 → 280, 6/58 → 278,
 * 12/58 → 223) and 2026-11-30 Monster Challenge node x30 (0/76 → 427, 1/76 →
 * 410, 2/76 → 408, 3/76 → 406, 6/76 → 377, discount 28%). The plain ratio of
 * the rounded price is off by +1 gem on three of those five states.
 */
function gemCostAt(drip: NodeDrip, node: IslandLadderNode, waitMinutes: number): number | null {
  const remaining = remainingAt(drip, waitMinutes)
  const sumRemaining = remaining.reduce((total, value) => total + value, 0)
  if (sumRemaining === 0) return 0
  if (node.price === null) return null
  const fullRaw = rawCost(drip.items, drip.counts)
  if (fullRaw <= 0) return 0
  const remainingRaw = rawCost(drip.items, remaining)
  const percent = discountPercent(fullRaw, node.price)
  if (percent !== null) return Math.ceil((remainingRaw * percent) / 100)
  return Math.ceil((node.price * remainingRaw) / fullRaw)
}

/**
 * Unknown-price nodes still show the "unknown" sentinel on the plan step, even
 * when they end up fully waited out. The exported estimate keeps the plain
 * formula (a fully-waited node costs 0).
 */
function stepGemsAt(drip: NodeDrip, node: IslandLadderNode, waitMinutes: number): number | null {
  if (node.price === null) return null
  return gemCostAt(drip, node, waitMinutes)
}

export function estimateGems(
  node: IslandLadderNode,
  waitMinutes: number,
  drop: IslandDrop,
): number | null {
  const drip = analyzeNode(node, drop, {})
  const wait = Math.max(0, Math.min(drip.natural, Math.floor(waitMinutes)))
  return gemCostAt(drip, node, wait)
}

interface Candidate {
  /** Integer wait, ascending. */
  wait: number
  cost: number
}

/**
 * Candidate waits for a priced node: cost is constant between two arrivals, so
 * only 0, r_j * k and the natural wait T can be optimal. Candidates beyond the
 * flexible budget are unusable and candidates that do not strictly lower the
 * cost are dominated (more time, no less gems), so both are dropped.
 */
function candidatesFor(
  drip: NodeDrip,
  node: IslandLadderNode,
  flexibleBudget: number,
): Candidate[] {
  const waits = new Set<number>()
  waits.add(0)
  if (drip.natural <= flexibleBudget) waits.add(drip.natural)

  for (let index = 0; index < drip.items.length; index += 1) {
    const remaining = drip.remaining0[index]
    const rate = drip.rates[index]
    if (remaining <= 0 || rate <= 0) continue
    const maxK = Math.min(remaining, Math.floor(flexibleBudget / rate))
    for (let k = 1; k <= maxK; k += 1) {
      const wait = rate * k
      if (wait <= drip.natural) waits.add(wait)
    }
  }

  const ordered = Array.from(waits).sort((a, b) => a - b)
  const front: Candidate[] = []
  let best = Number.POSITIVE_INFINITY
  for (const wait of ordered) {
    const cost = gemCostAt(drip, node, wait)
    if (cost === null) continue
    if (cost < best) {
      front.push({ wait, cost })
      best = cost
    }
  }
  return front
}

export function planIsland(input: {
  ladder: IslandLadder
  targetIndex: number
  windowMinutes: number
  bufferMinutes?: number
  currentIndex?: number
  collected?: Partial<Record<IslandItem, number>>
}): IslandPlan {
  const { ladder, targetIndex, windowMinutes } = input
  const bufferMinutes = input.bufferMinutes ?? 0

  const active = ladder.nodes.filter((node) => !node.ignored)
  if (active.length === 0) {
    throw new IslandPlanError('empty_ladder', 'The ladder has no usable nodes.')
  }
  if (!Number.isInteger(targetIndex) || targetIndex < 1 || targetIndex > active.length) {
    throw new IslandPlanError(
      'target_out_of_range',
      `The ladder only has ${active.length} usable nodes; target ${targetIndex} is out of range.`,
    )
  }

  const requestedCurrent = input.currentIndex ?? 1
  if (!Number.isInteger(requestedCurrent) || requestedCurrent > targetIndex) {
    throw new IslandPlanError(
      'current_after_target',
      `Current node ${requestedCurrent} must be an integer between 1 and the target (${targetIndex}).`,
    )
  }
  const currentIndex = Math.max(1, requestedCurrent)

  const budgetMinutes = windowMinutes - bufferMinutes
  if (budgetMinutes < 0) {
    throw new IslandPlanError(
      'window_elapsed',
      `A ${bufferMinutes} minute buffer does not fit inside the remaining ${windowMinutes} minute window.`,
    )
  }
  const capacity = Math.max(0, Math.floor(budgetMinutes))

  const planNodes = active.slice(currentIndex - 1, targetIndex).map((node, index) => {
    const entered = index === 0 ? (input.collected ?? {}) : {}
    const drip = analyzeNode(node, ladder.drop, entered)
    return { node, drip }
  })

  const zeroGemMinutes = planNodes.reduce((total, entry) => total + entry.drip.natural, 0)
  const reachable = zeroGemMinutes <= budgetMinutes

  const waits = new Array<number>(planNodes.length).fill(0)

  if (zeroGemMinutes <= budgetMinutes) {
    planNodes.forEach((entry, index) => {
      waits[index] = entry.drip.natural
    })
  } else {
    // Unknown prices cannot be paid and T = 0 needs no wait: both are forced to
    // their natural wait. That floor can exceed the budget; a forced node still
    // gets its T because there is no cheaper choice (the unavoidable natural
    // floor documented on the plan).
    const forced = planNodes.map(
      (entry) => entry.node.price === null || entry.drip.natural === 0,
    )
    let forcedFloor = 0
    planNodes.forEach((entry, index) => {
      if (forced[index]) {
        waits[index] = entry.drip.natural
        forcedFloor += entry.drip.natural
      }
    })

    const flexibleBudget = Math.max(0, capacity - forcedFloor)
    const flexibleIndexes = planNodes
      .map((_, index) => index)
      .filter((index) => !forced[index])
    const candidateSets = flexibleIndexes.map((index) =>
      candidatesFor(planNodes[index].drip, planNodes[index].node, flexibleBudget),
    )

    const chosen = allocate(candidateSets, flexibleBudget)
    flexibleIndexes.forEach((planIndex, flexIndex) => {
      waits[planIndex] = chosen[flexIndex]
    })
  }

  let atMinutes = 0
  const steps: PlanStep[] = planNodes.map((entry, index) => {
    const wait = waits[index]
    const remainingValues = remainingAt(entry.drip, wait)
    const remaining: Partial<Record<IslandItem, number>> = {}
    entry.drip.items.forEach((item, itemIndex) => {
      remaining[item] = remainingValues[itemIndex]
    })

    const effectivelyAvailable: Partial<Record<IslandItem, number>> = {}
    entry.drip.items.forEach((item, itemIndex) => {
      effectivelyAvailable[item] = Math.min(
        entry.drip.counts[itemIndex],
        entry.drip.entered[itemIndex] + entry.drip.pools[itemIndex],
      )
    })

    atMinutes += wait
    const gems = stepGemsAt(entry.drip, entry.node, wait)
    const fullyCollected = remainingValues.every((value) => value <= 0)

    return {
      seq: index + 1,
      node_index: currentIndex + index,
      node_label: entry.node.label,
      // Priced to zero *or* fully collected: nothing has to be bought.
      kind: gems === 0 || fullyCollected ? 'collect' : 'claim',
      at_minutes: atMinutes,
      wait_minutes: wait,
      gems,
      required: { ...entry.node.counts },
      collected: effectivelyAvailable,
      remaining,
    }
  })

  const totalGems = steps.some((step) => step.gems === null)
    ? null
    : steps.reduce((total, step) => total + (step.gems ?? 0), 0)

  return {
    target_index: targetIndex,
    current_index: currentIndex,
    buffer_minutes: bufferMinutes,
    budget_minutes: Math.max(0, budgetMinutes),
    steps,
    total_minutes: waits.reduce((total, wait) => total + wait, 0),
    zero_gem_minutes: zeroGemMinutes,
    total_gems: totalGems,
    reachable,
    first_ping_minutes: steps.length ? steps[0].at_minutes + PING_CUSHION_MINUTES : null,
  }
}

/**
 * Exact integer-minute dynamic program. Returns one chosen wait per candidate
 * set (one set per flexible node, in plan order).
 *
 * It minimises the summed gem cost subject to sum(wait) <= budget. Ties on the
 * total cost are broken towards the smaller wait on the earliest node: the
 * reconstruction walks nodes in order and takes the smallest feasible wait
 * that still allows a cost-optimal completion.
 *
 * Suffix tables answer "is there a completion for the remaining nodes at
 * exactly this cost within t minutes?" in O(1) via a min-time-per-cost map.
 */
function allocate(candidateSets: Candidate[][], budget: number): number[] {
  const nodes = candidateSets.length
  const width = budget + 1
  const INF = Number.POSITIVE_INFINITY

  const prefix: Float64Array[] = []
  for (let i = 0; i <= nodes; i += 1) {
    const row = new Float64Array(width)
    row.fill(INF)
    prefix.push(row)
  }
  prefix[0][0] = 0

  for (let i = 0; i < nodes; i += 1) {
    const row = prefix[i]
    const next = prefix[i + 1]
    for (let t = 0; t <= budget; t += 1) {
      const base = row[t]
      if (base === INF) continue
      for (const candidate of candidateSets[i]) {
        const time = t + candidate.wait
        if (time > budget) continue
        const cost = base + candidate.cost
        if (cost < next[time]) next[time] = cost
      }
    }
  }

  const suffix: Float64Array[] = []
  for (let i = 0; i <= nodes; i += 1) {
    const row = new Float64Array(width)
    row.fill(INF)
    suffix.push(row)
  }
  suffix[nodes][0] = 0

  for (let i = nodes - 1; i >= 0; i -= 1) {
    const row = suffix[i]
    const next = suffix[i + 1]
    for (let t = 0; t <= budget; t += 1) {
      for (const candidate of candidateSets[i]) {
        if (candidate.wait > t) continue
        const rest = next[t - candidate.wait]
        if (rest === INF) continue
        const cost = rest + candidate.cost
        if (cost < row[t]) row[t] = cost
      }
    }
  }

  // min time at which the suffix can hit a given exact cost.
  const suffixBest: Array<Map<number, number>> = []
  for (let i = 0; i <= nodes; i += 1) {
    const best = new Map<number, number>()
    const row = suffix[i]
    for (let t = 0; t <= budget; t += 1) {
      const cost = row[t]
      if (cost === INF) continue
      const seen = best.get(cost)
      if (seen === undefined || t < seen) best.set(cost, t)
    }
    suffixBest.push(best)
  }

  let optimal = INF
  for (let t = 0; t <= budget; t += 1) {
    if (prefix[nodes][t] < optimal) optimal = prefix[nodes][t]
  }

  const chosen = new Array<number>(nodes).fill(0)
  let usedTime = 0
  let spentCost = 0

  for (let i = 0; i < nodes; i += 1) {
    let picked = candidateSets[i][0]
    let found = false
    for (const candidate of candidateSets[i]) {
      if (usedTime + candidate.wait > budget) continue
      const remainingCost = optimal - spentCost - candidate.cost
      if (remainingCost < 0) continue
      const remainingTime = budget - usedTime - candidate.wait
      const minTime = suffixBest[i + 1].get(remainingCost)
      if (minTime === undefined || minTime > remainingTime) continue
      picked = candidate
      found = true
      break
    }
    // The budget-0 candidate (wait 0) is always present, so a feasible
    // completion exists by construction; this is a safety net only.
    if (!found) picked = candidateSets[i][0]
    chosen[i] = picked.wait
    usedTime += picked.wait
    spentCost += picked.cost
  }

  return chosen
}

/**
 * The furthest node a player can still reach without spending a single gem in the
 * remaining window, or null when even the current node needs gems.
 *
 * The planner always schedules the cheapest gem path; this answers the other
 * question a player asks when their gem purse is empty: "what can I still get for
 * free?" It scans from the top of the ladder down so the answer is the best free
 * target, and it never throws: a target that cannot be planned is simply skipped.
 */
export function furthestZeroGemTarget(
  input: {
    ladder: IslandLadder
    windowMinutes: number
    bufferMinutes?: number
    currentIndex?: number
    collected?: Partial<Record<IslandItem, number>>
  },
): number | null {
  const active = (input.ladder.nodes ?? []).filter((node) => !node.ignored)
  const floor = Math.max(1, input.currentIndex ?? 1)
  for (let target = active.length; target >= floor; target -= 1) {
    try {
      const plan = planIsland({ ...input, targetIndex: target })
      if (plan.steps.length === 0) continue
      if (plan.zero_gem_minutes > Math.max(0, plan.budget_minutes)) continue
      if ((plan.total_gems ?? null) !== 0) continue
      return target
    } catch {
      // Unplannable target (window already too short): keep looking lower.
    }
  }
  return null
}
