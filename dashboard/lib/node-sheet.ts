/**
 * Node-sheet validation for the dashboard's race sheet paste box.
 *
 * Accepts the current dashboard sheet (plain task strings) and the older
 * Helper-bot sheet (each field is `{ task, target }`): the task text is kept
 * verbatim and the target is parsed from that text later by
 * `parseSheetTarget()` in lib/race.ts.
 *
 * Mirrors the rejection rules of the bot's `parse_nodesheet`:
 * - the whole payload is rejected only when it (or the optional `nodes`
 *   wrapper) is not an object;
 * - a single malformed node is skipped with a warning and the remaining nodes
 *   stay usable;
 * - node keys are `lap.node` strings (a key without a dot has no lap context).
 */
import type { RaceSheetNode } from './types.ts'

export const NODE_FIELDS = ['ofa', 'dyp', 'je'] as const

export interface ParsedNodeSheet {
  nodes: Record<string, RaceSheetNode>
  warnings: string[]
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** One task text: a plain string, or the task from a `{ task, target }` object. */
function taskText(value: unknown): string | null {
  if (typeof value === 'string') return value
  if (isPlainObject(value) && typeof value.task === 'string') return value.task
  return null
}

export function parseNodeSheet(payload: unknown): ParsedNodeSheet {
  if (!isPlainObject(payload)) {
    throw new Error('Invalid sheet: expected an object keyed by `lap.node`.')
  }
  const wrapper = payload.nodes ?? payload
  if (!isPlainObject(wrapper)) {
    throw new Error("Invalid sheet: expected 'nodes' to be an object keyed by `lap.node`.")
  }

  const nodes: Record<string, RaceSheetNode> = {}
  const warnings: string[] = []

  for (const [rawKey, rawNode] of Object.entries(wrapper)) {
    const key = String(rawKey).trim()
    if (!key || !key.includes('.')) {
      warnings.push(`node \`${rawKey}\` skipped: expected a \`lap.node\` key`)
      continue
    }
    if (!isPlainObject(rawNode)) {
      warnings.push(`node \`${key}\` skipped: task must be an object`)
      continue
    }
    const missing = NODE_FIELDS.filter((field) => !(field in rawNode))
    if (missing.length > 0) {
      warnings.push(`node \`${key}\` skipped: missing ${missing.join(', ')}`)
      continue
    }
    const texts = NODE_FIELDS.map((field) => taskText(rawNode[field]))
    if (texts.some((text) => text === null)) {
      warnings.push(
        `node \`${key}\` skipped: ofa, dyp and je must be strings or {task, target} objects`,
      )
      continue
    }
    const [ofa, dyp, je] = texts as [string, string, string]
    nodes[key] = { ofa, dyp, je }
  }

  return { nodes, warnings }
}
