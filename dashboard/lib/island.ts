export const ISLAND_KINDS = {
  cells: { label: 'Cells', duration_hours: 96 },
  vault: { label: 'Vault', duration_hours: 48 },
  relics: { label: 'Relics', duration_hours: 72 },
} as const

export type IslandKind = keyof typeof ISLAND_KINDS

export const ISLAND_ITEMS = ['gold', 'food', 'fight', 'breed', 'hatch', 'pvp'] as const
export type IslandItem = (typeof ISLAND_ITEMS)[number]

export interface IslandDropRate {
  pool: number
  minutes_per_item: number
}

export type IslandDrop = Record<IslandItem, IslandDropRate>

export const DEFAULT_DROP: IslandDrop = {
  gold: { pool: 6, minutes_per_item: 80 },
  food: { pool: 4, minutes_per_item: 120 },
  fight: { pool: 1, minutes_per_item: 120 },
  breed: { pool: 1, minutes_per_item: 480 },
  hatch: { pool: 1, minutes_per_item: 480 },
  pvp: { pool: 5, minutes_per_item: 96 },
}

export interface IslandLadderNode {
  label: string
  cells: number
  counts: Partial<Record<IslandItem, number>>
  progress_total: number | null
  price: number | null
  ignored: boolean
}

export interface IslandLadder {
  event_kind: IslandKind
  duration_hours: number
  nodes: IslandLadderNode[]
  drop: IslandDrop
}

export interface IslandStep {
  seq: number
  kind: 'collect' | 'skip'
  node_label: string
  at_minutes: number
  gems: number | null
}

export interface IslandSchedule {
  name: string
  target_index: number
  buffer_hours: number
  shift_minutes: number
  steps: IslandStep[]
  total_skip_gems: number | null
}

export type IslandScheduleErrorCode = 'target_out_of_range' | 'buffer_too_large' | 'empty_ladder'

export class IslandScheduleError extends Error {
  code: IslandScheduleErrorCode

  constructor(code: IslandScheduleErrorCode, message: string) {
    super(message)
    this.name = 'IslandScheduleError'
    this.code = code
  }
}

export const PING_CUSHION_MINUTES = 2

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function numberField(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`${label} must be a non-negative number`)
  }
  return Math.floor(value)
}

export function parseLadder(input: unknown): IslandLadder {
  if (!isRecord(input)) throw new Error('Ladder is not an object')

  const kind = String(input.event_kind ?? '')
  if (!Object.hasOwn(ISLAND_KINDS, kind)) throw new Error(`Unknown event kind: ${kind || '(empty)'}`)

  const rawNodes = input.nodes
  if (!Array.isArray(rawNodes) || rawNodes.length === 0) {
    throw new Error('Ladder has no nodes')
  }

  const nodes: IslandLadderNode[] = rawNodes.map((raw, index) => {
    if (!isRecord(raw)) throw new Error(`Node ${index + 1} is not an object`)

    const label = String(raw.label ?? '').trim()
    if (!label) throw new Error(`Node ${index + 1}: label is required`)

    const counts: Partial<Record<IslandItem, number>> = {}
    const rawCounts = raw.counts ?? {}
    if (!isRecord(rawCounts)) throw new Error(`Node ${label}: counts must be an object`)
    for (const [item, value] of Object.entries(rawCounts)) {
      if (!(ISLAND_ITEMS as readonly string[]).includes(item)) {
        throw new Error(`Node ${label}: unknown item "${item}"`)
      }
      counts[item as IslandItem] = numberField(value, `Node ${label}: ${item}`)
    }

    const cells = numberField(raw.cells ?? 0, `Node ${label}: cells`)
    const progressTotal =
      raw.progress_total === null || raw.progress_total === undefined
        ? null
        : numberField(raw.progress_total, `Node ${label}: progress_total`)

    const price =
      raw.price === null || raw.price === undefined
        ? null
        : numberField(raw.price, `Node ${label}: price`)

    if (progressTotal !== null) {
      const sum = Object.values(counts).reduce((total, value) => total + (value ?? 0), 0)
      if (sum !== progressTotal) {
        throw new Error(
          `Node ${label}: progress_total is ${progressTotal} but the item counts add up to ${sum}`,
        )
      }
    }

    return {
      label,
      cells,
      counts,
      progress_total: progressTotal,
      price,
      ignored: Boolean(raw.ignored),
    }
  })

  const drop = { ...DEFAULT_DROP }
  if (input.drop !== undefined) {
    if (!isRecord(input.drop)) throw new Error('drop must be an object')
    for (const [item, rawRate] of Object.entries(input.drop)) {
      if (!(ISLAND_ITEMS as readonly string[]).includes(item)) {
        throw new Error(`Unknown drop item "${item}"`)
      }
      if (!isRecord(rawRate)) throw new Error(`Drop ${item} must be an object`)
      drop[item as IslandItem] = {
        pool: numberField(rawRate.pool, `Drop ${item}: pool`),
        minutes_per_item: numberField(rawRate.minutes_per_item, `Drop ${item}: minutes_per_item`),
      }
    }
  }

  return {
    event_kind: kind as IslandKind,
    duration_hours:
      input.duration_hours === undefined
        ? ISLAND_KINDS[kind as IslandKind].duration_hours
        : numberField(input.duration_hours, 'duration_hours'),
    nodes,
    drop,
  }
}

/**
 * Keep a ladder's own kind and window in step with the event it belongs to.
 *
 * The operator picks the event kind once, on the event form; the ladder JSON
 * stores its own copy so the planner can read it without the event row. A
 * ladder captured for a Cells event (96 h) must not be saved onto a Relics
 * event (72 h), so every write goes through this.
 */
export function normalizeLadderKind(ladder: IslandLadder, kind: IslandKind): IslandLadder {
  return {
    ...ladder,
    event_kind: kind,
    duration_hours: ISLAND_KINDS[kind].duration_hours,
  }
}

export function nodeNaturalMinutes(node: IslandLadderNode, drop: IslandDrop): number {
  let natural = 0
  for (const [item, count] of Object.entries(node.counts) as [IslandItem, number][]) {
    const rate = drop[item]
    if (!rate) continue
    natural = Math.max(natural, Math.max(0, count - rate.pool) * rate.minutes_per_item)
  }
  return natural
}

export function itemTotal(node: IslandLadderNode): number {
  return Object.values(node.counts).reduce((total, value) => total + (value ?? 0), 0)
}

export function generateSchedule(
  ladder: IslandLadder,
  targetIndex: number,
  windowMinutes: number,
  options: { bufferHours?: number; shiftMinutes?: number; name?: string } = {},
): IslandSchedule {
  const bufferHours = options.bufferHours ?? 0
  const requestedShift = options.shiftMinutes ?? 0

  const active = ladder.nodes.filter((node) => !node.ignored)
  if (active.length === 0) {
    throw new IslandScheduleError('empty_ladder', 'The ladder has no usable nodes.')
  }
  if (!Number.isInteger(targetIndex) || targetIndex < 1 || targetIndex > active.length) {
    throw new IslandScheduleError(
      'target_out_of_range',
      `The ladder only has ${active.length} usable nodes; target ${targetIndex} is out of range.`,
    )
  }
  if (bufferHours * 60 >= windowMinutes) {
    throw new IslandScheduleError(
      'buffer_too_large',
      `A ${bufferHours}h buffer does not fit inside a ${Math.round(windowMinutes / 60)}h event window.`,
    )
  }

  const available = windowMinutes - bufferHours * 60
  const nodes = active.slice(0, targetIndex)
  const naturals = nodes.map((node) => nodeNaturalMinutes(node, ladder.drop))
  if (naturals.reduce((total, value) => total + value, 0) <= 0) {
    throw new IslandScheduleError(
      'empty_ladder',
      'The selected nodes finish inside their drop pools, so there is nothing to schedule.',
    )
  }

  const candidates = nodes
    .map((node, index) => ({ index, natural: naturals[index], gain: itemTotal(node) }))
    .filter((candidate) => candidate.natural > 0)
    .sort((a, b) => {
      const density = b.gain / b.natural - a.gain / a.natural
      return density === 0 ? a.index - b.index : density
    })

  const collected = new Set<number>()
  let collectedMinutes = 0
  for (const candidate of candidates) {
    if (collectedMinutes + candidate.natural <= available) {
      collected.add(candidate.index)
      collectedMinutes += candidate.natural
    }
  }

  const skippedCount = nodes.length - collected.size
  const leftover = Math.max(0, available - collectedMinutes)
  const share = skippedCount > 0 ? Math.floor(leftover / skippedCount) : 0

  let at = 0
  const steps: IslandStep[] = nodes.map((node, index) => {
    if (collected.has(index)) {
      at += naturals[index]
      return {
        seq: index + 1,
        kind: 'collect',
        node_label: node.label,
        at_minutes: at,
        gems: 0,
      }
    }
    at += Math.min(share, naturals[index])
    return {
      seq: index + 1,
      kind: 'skip',
      node_label: node.label,
      at_minutes: at,
      gems: node.price,
    }
  })

  const last = steps.length ? steps[steps.length - 1].at_minutes : 0
  const appliedShift = Math.max(
    0,
    Math.min(requestedShift, windowMinutes - last - PING_CUSHION_MINUTES),
  )
  const shiftedSteps = steps.map((step) => ({ ...step, at_minutes: step.at_minutes + appliedShift }))

  const skips = shiftedSteps.filter((step) => step.kind === 'skip')
  const totalSkipGems = skips.length
    ? skips.every((step) => step.gems !== null)
      ? skips.reduce((total, step) => total + (step.gems ?? 0), 0)
      : null
    : 0

  return {
    name: options.name ?? '',
    target_index: targetIndex,
    buffer_hours: bufferHours,
    shift_minutes: appliedShift,
    steps: shiftedSteps,
    total_skip_gems: totalSkipGems,
  }
}

export function stepPingMinutes(step: IslandStep): number {
  return step.at_minutes + PING_CUSHION_MINUTES
}

export function pingTime(eventStart: Date, step: IslandStep): Date {
  return new Date(eventStart.getTime() + stepPingMinutes(step) * 60_000)
}

export function upcomingPings(
  eventStart: Date,
  steps: IslandStep[],
  from: Date,
  limit = 3,
): Array<{ step: IslandStep; at: Date }> {
  return steps
    .map((step) => ({ step, at: pingTime(eventStart, step) }))
    .filter((entry) => entry.at.getTime() > from.getTime())
    .sort((a, b) => a.at.getTime() - b.at.getTime())
    .slice(0, limit)
}
