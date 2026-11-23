'use client'

import { useState } from 'react'
import { Copy, Plus, Trash2, Wand2 } from 'lucide-react'
import {
  DEFAULT_DROP,
  ISLAND_ITEMS,
  ISLAND_KINDS,
  itemTotal,
  nodeNaturalMinutes,
  parseLadder,
  type IslandItem,
  type IslandKind,
  type IslandLadder,
  type IslandLadderNode,
} from '@/lib/island'
import { Alert, Button, Field, TextArea, TextInput } from '@/components/ui'

const EMPTY_NODE: IslandLadderNode = {
  label: '',
  cells: 0,
  counts: {},
  progress_total: null,
  price: null,
  ignored: false,
}

function nodeFromPaste(line: string, rewardLabel: string): IslandLadderNode {
  const parts = line.split(',').map((part) => part.trim())
  if (parts.length < 2) throw new Error(`Expected at least label,${rewardLabel.toLowerCase()}`)
  const counts: Partial<Record<IslandItem, number>> = {}
  parts.slice(2, 2 + ISLAND_ITEMS.length).forEach((value, index) => {
    if (value !== '') counts[ISLAND_ITEMS[index]] = Number(value)
  })
  const progressRaw = parts[2 + ISLAND_ITEMS.length]
  const priceRaw = parts[3 + ISLAND_ITEMS.length]
  const sum = Object.values(counts).reduce((total, value) => total + (value ?? 0), 0)
  return {
    label: parts[0],
    cells: Number(parts[1]) || 0,
    counts,
    progress_total: progressRaw ? Number(progressRaw) : sum || null,
    price: priceRaw ? Number(priceRaw) : null,
    ignored: false,
  }
}

export default function LadderEditor({
  ladder,
  kind = ladder.event_kind,
  onChange,
}: {
  ladder: IslandLadder
  /** The event kind from the event form: the ladder columns follow it. */
  kind?: IslandKind
  onChange: (ladder: IslandLadder) => void
}) {
  const [pasted, setPasted] = useState('')
  const [error, setError] = useState<string | null>(null)
  const kindMeta = ISLAND_KINDS[kind]
  // The ladder's first numeric field is the node's reward count. It reads "Cells"
  // on a Cells event, "Relics" on a Relics event — the field itself is the same.
  const rewardLabel = kindMeta.label

  const updateNode = (index: number, patch: Partial<IslandLadderNode>) => {
    const nodes = ladder.nodes.map((node, i) => (i === index ? { ...node, ...patch } : node))
    onChange({ ...ladder, nodes })
  }

  const updateCount = (index: number, item: IslandItem, value: string) => {
    const node = ladder.nodes[index]
    const counts = { ...node.counts }
    if (value === '') delete counts[item]
    else counts[item] = Math.max(0, Number(value) || 0)
    updateNode(index, { counts })
  }

  const importPaste = () => {
    try {
      const nodes = pasted
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => nodeFromPaste(line, rewardLabel))
      if (nodes.length === 0) throw new Error('Nothing to import')
      const next = { ...ladder, nodes }
      parseLadder(next)
      onChange(next)
      setPasted('')
      setError(null)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not parse the paste')
    }
  }

  return (
    <div className="space-y-4">
      {error ? (
        <Alert tone="red" title="Ladder problem" onDismiss={() => setError(null)}>
          {error}
        </Alert>
      ) : null}

      <p className="text-[11.5px] leading-4 text-slate-500">
        {kindMeta.label} ladder · {kindMeta.duration_hours} h window. The second column is the{' '}
        {rewardLabel.toLowerCase()} count this event awards at that node.
      </p>

      <Field
        label="Paste import"
        hint={`One node per line: label,${rewardLabel.toLowerCase()},gold,food,fight,breed,hatch,pvp,progress_total,price`}
      >
        <TextArea
          value={pasted}
          onChange={(event) => setPasted(event.target.value)}
          rows={4}
          placeholder={'x20,20,25,14,,,4,,43,\nx50,50,52,28,3,,7,10,100,'}
        />
      </Field>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" onClick={importPaste} disabled={!pasted.trim()}>
          <Wand2 className="h-4 w-4" />
          Import nodes
        </Button>
        <Button
          variant="secondary"
          onClick={() => onChange({ ...ladder, nodes: [...ladder.nodes, { ...EMPTY_NODE }] })}
        >
          <Plus className="h-4 w-4" />
          Add node
        </Button>
        <Button
          variant="ghost"
          onClick={() => {
            const last = ladder.nodes[ladder.nodes.length - 1]
            if (!last) return
            onChange({
              ...ladder,
              nodes: [...ladder.nodes, { ...last, counts: { ...last.counts } }],
            })
          }}
          disabled={ladder.nodes.length === 0}
          title="Copy the last row so a long ladder is quick to capture"
        >
          <Copy className="h-4 w-4" />
          Duplicate last
        </Button>
        <span className="ml-auto text-[11.5px] leading-4 text-slate-500">
          {ladder.nodes.length} {ladder.nodes.length === 1 ? 'node' : 'nodes'} captured
        </span>
      </div>

      {ladder.nodes.length === 0 ? (
        <p className="text-[11.5px] leading-4 text-slate-500">
          No nodes yet. Add one row per reward step, or paste the whole ladder above; the player
          can only target the nodes captured here.
        </p>
      ) : null}

      <div className="overflow-x-auto">
        <table className="w-full min-w-[760px] text-left text-xs">
          <thead className="text-[10px] uppercase tracking-wider text-slate-500">
            <tr>
              <th className="px-2 py-2">Label</th>
              <th className="px-2 py-2">{rewardLabel}</th>
              {ISLAND_ITEMS.map((item) => (
                <th key={item} className="px-2 py-2">
                  {item}
                </th>
              ))}
              <th className="px-2 py-2">Total</th>
              <th className="px-2 py-2">Price</th>
              <th className="px-2 py-2">Natural</th>
              <th className="px-2 py-2" />
            </tr>
          </thead>
          <tbody className="divide-y divide-white/[0.04]">
            {ladder.nodes.map((node, index) => (
              <tr key={index}>
                <td className="px-2 py-1.5">
                  <TextInput
                    value={node.label}
                    onChange={(event) => updateNode(index, { label: event.target.value })}
                    className="w-24 px-2 py-1 text-xs"
                  />
                </td>
                <td className="px-2 py-1.5">
                  <TextInput
                    type="number"
                    value={String(node.cells)}
                    onChange={(event) => updateNode(index, { cells: Number(event.target.value) || 0 })}
                    className="w-16 px-2 py-1 text-xs"
                  />
                </td>
                {ISLAND_ITEMS.map((item) => (
                  <td key={item} className="px-2 py-1.5">
                    <TextInput
                      type="number"
                      value={node.counts[item] === undefined ? '' : String(node.counts[item])}
                      onChange={(event) => updateCount(index, item, event.target.value)}
                      className="w-14 px-2 py-1 text-xs"
                    />
                  </td>
                ))}
                <td className="px-2 py-1.5 text-slate-400">{itemTotal(node)}</td>
                <td className="px-2 py-1.5">
                  <TextInput
                    type="number"
                    value={node.price === null ? '' : String(node.price)}
                    onChange={(event) =>
                      updateNode(index, {
                        price: event.target.value === '' ? null : Number(event.target.value),
                      })
                    }
                    className="w-16 px-2 py-1 text-xs"
                  />
                </td>
                <td className="px-2 py-1.5 text-slate-400">
                  {nodeNaturalMinutes(node, ladder.drop ?? DEFAULT_DROP)}m
                </td>
                <td className="px-2 py-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      onChange({ ...ladder, nodes: ladder.nodes.filter((_, i) => i !== index) })
                    }
                    className="rounded p-1 text-slate-500 hover:bg-danger-500/10 hover:text-danger-300"
                    aria-label={`Remove node ${node.label}`}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-slate-500">
        Progress total must equal the sum of the item counts when set. Ignored rows are not yet
        editable here; remove a misread row instead.
      </p>
    </div>
  )
}
