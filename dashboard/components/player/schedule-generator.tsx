'use client'

import { useMemo, useState } from 'react'
import { Layers, Trash2, Wand2 } from 'lucide-react'
import {
  generateSchedule,
  IslandScheduleError,
  parseLadder,
  type IslandLadder,
  type IslandSchedule,
} from '@/lib/island'
import {
  deleteIslandSchedule,
  saveIslandSchedule,
  setIslandSchedulePublished,
  type IslandEventRow,
  type IslandScheduleRow,
} from '@/lib/player-data'
import { createClient } from '@/lib/supabase/client'
import { formatDateTime, formatRelative } from '@/lib/format'
import { Badge, Button, Card, CardBody, CardHeader, Field, Select, TextInput } from '@/components/ui'

export default function ScheduleGenerator({
  event,
  schedules,
  onChanged,
}: {
  event: IslandEventRow
  schedules: IslandScheduleRow[]
  onChanged: () => void
}) {
  const [name, setName] = useState('')
  const [targetIndex, setTargetIndex] = useState(1)
  const [bufferHours, setBufferHours] = useState(7)
  const [shiftMinutes, setShiftMinutes] = useState(0)
  const [published, setPublished] = useState(false)
  const [preview, setPreview] = useState<IslandSchedule | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const ladder: IslandLadder = event.ladder
  const activeNodes = useMemo(
    () => (ladder?.nodes ?? []).filter((node) => !node.ignored),
    [ladder],
  )
  const windowMinutes = useMemo(
    () =>
      Math.max(
        1,
        Math.round(
          (new Date(event.event_end).getTime() - new Date(event.event_start).getTime()) / 60_000,
        ),
      ),
    [event.event_start, event.event_end],
  )

  const build = (): IslandSchedule | null => {
    setError(null)
    try {
      const parsed = parseLadder(ladder)
      const schedule = generateSchedule(parsed, targetIndex, windowMinutes, {
        bufferHours,
        shiftMinutes,
        name: name.trim() || `target-${targetIndex}`,
      })
      setPreview(schedule)
      return schedule
    } catch (caught) {
      if (caught instanceof IslandScheduleError) setError(caught.message)
      else setError(caught instanceof Error ? caught.message : 'Could not generate the schedule')
      setPreview(null)
      return null
    }
  }

  const save = async () => {
    const schedule = build()
    if (!schedule) return
    setBusy('save')
    try {
      await saveIslandSchedule(createClient(), {
        event_id: event.id,
        name: schedule.name,
        target_index: schedule.target_index,
        buffer_hours: schedule.buffer_hours,
        shift_minutes: schedule.shift_minutes,
        steps: schedule.steps,
        total_skip_gems: schedule.total_skip_gems,
        published,
      })
      setName('')
      setPreview(null)
      onChanged()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not save the schedule')
    } finally {
      setBusy(null)
    }
  }

  const togglePublished = async (schedule: IslandScheduleRow) => {
    setBusy(`publish-${schedule.id}`)
    try {
      await setIslandSchedulePublished(createClient(), schedule.id, !schedule.published)
      onChanged()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not update publishing')
    } finally {
      setBusy(null)
    }
  }

  const remove = async (schedule: IslandScheduleRow) => {
    if (!window.confirm(`Delete schedule “${schedule.name}”?`)) return
    setBusy(`delete-${schedule.id}`)
    try {
      await deleteIslandSchedule(createClient(), schedule.id)
      onChanged()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not delete the schedule')
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="grid gap-5 xl:grid-cols-2">
      <Card>
        <CardHeader
          title="Generate a schedule"
          description="Pure preview first; save when the timeline looks right"
          icon={<Wand2 className="h-4 w-4" />}
        />
        <CardBody className="space-y-3">
          {error ? <p className="text-sm text-rose-300">{error}</p> : null}
          <Field label="Name" hint="Unique per event, e.g. 300-7hr">
            <TextInput
              value={name}
              onChange={(event) => {
                setName(event.target.value)
                setPreview(null)
              }}
            />
          </Field>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Target node">
              <Select
                value={String(targetIndex)}
                onChange={(change) => {
                  setTargetIndex(Number(change.target.value))
                  setPreview(null)
                }}
              >
                {activeNodes.map((node, index) => (
                  <option key={`${node.label}-${index}`} value={index + 1}>
                    {index + 1}. {node.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Buffer (h)">
              <TextInput
                type="number"
                value={String(bufferHours)}
                onChange={(change) => {
                  setBufferHours(Number(change.target.value) || 0)
                  setPreview(null)
                }}
              />
            </Field>
            <Field label="Shift (min)">
              <TextInput
                type="number"
                value={String(shiftMinutes)}
                onChange={(change) => {
                  setShiftMinutes(Number(change.target.value) || 0)
                  setPreview(null)
                }}
              />
            </Field>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" onClick={build}>
              <Wand2 className="h-4 w-4" />
              Preview
            </Button>
            <label className="flex items-center gap-1.5 text-xs text-slate-400">
              <input
                type="checkbox"
                checked={published}
                onChange={(change) => setPublished(change.target.checked)}
              />
              Publish to /player
            </label>
            <Button onClick={save} loading={busy === 'save'} disabled={!preview}>
              Save schedule
            </Button>
          </div>

          {preview ? (
            <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-3 text-xs">
              <p className="mb-2 flex flex-wrap items-center gap-1.5 text-slate-300">
                <Badge tone="purple">{preview.steps.length} steps</Badge>
                <Badge tone="slate">
                  {preview.total_skip_gems === null
                    ? 'gems in game'
                    : `~${preview.total_skip_gems} gems`}
                </Badge>
                <span>
                  {preview.steps.filter((step) => step.kind === 'skip').length} skips ·{' '}
                  {preview.steps.filter((step) => step.kind === 'collect').length} collects
                </span>
              </p>
              <ul className="max-h-40 space-y-1 overflow-y-auto">
                {preview.steps.map((step) => (
                  <li key={step.seq} className="flex justify-between gap-3 text-slate-500">
                    <span>
                      {step.kind} {step.seq} · {step.node_label}
                    </span>
                    <span className="text-slate-400">
                      +{step.at_minutes}m ·{' '}
                      {formatDateTime(new Date(new Date(event.event_start).getTime() + step.at_minutes * 60_000))}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </CardBody>
      </Card>

      <Card>
        <CardHeader
          title="Schedules"
          description={`${schedules.length} saved for this event`}
          icon={<Layers className="h-4 w-4" />}
        />
        <CardBody className="space-y-3">
          {schedules.length === 0 ? (
            <p className="text-sm text-slate-500">No schedules yet. Generate one on the left.</p>
          ) : (
            schedules.map((schedule) => (
              <div
                key={schedule.id}
                className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold text-white">{schedule.name}</p>
                    <p className="text-xs text-slate-500">
                      target {schedule.target_index} · {schedule.buffer_hours}h buffer ·{' '}
                      {schedule.shift_minutes}m shift · rev {schedule.revision}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge tone={schedule.published ? 'green' : 'slate'}>
                      {schedule.published ? 'Published' : 'Draft'}
                    </Badge>
                    <Button
                      size="sm"
                      variant="secondary"
                      loading={busy === `publish-${schedule.id}`}
                      onClick={() => void togglePublished(schedule)}
                    >
                      {schedule.published ? 'Unpublish' : 'Publish'}
                    </Button>
                    <button
                      type="button"
                      onClick={() => void remove(schedule)}
                      disabled={busy === `delete-${schedule.id}`}
                      className="rounded p-1.5 text-slate-500 hover:bg-red-500/10 hover:text-red-300 disabled:opacity-50"
                      aria-label={`Delete ${schedule.name}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
                <p className="mt-1.5 text-[11px] text-slate-600">
                  {schedule.steps.length} steps ·{' '}
                  {schedule.total_skip_gems === null
                    ? 'gem prices in game'
                    : `~${schedule.total_skip_gems} gems`}
                  ; first ping{' '}
                  {schedule.steps[0]
                    ? formatRelative(
                        new Date(
                          new Date(event.event_start).getTime() +
                            (schedule.steps[0].at_minutes + 2) * 60_000,
                        ),
                        new Date(),
                      )
                    : '—'}
                </p>
              </div>
            ))
          )}
        </CardBody>
      </Card>
    </div>
  )
}
