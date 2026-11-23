import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AttendanceRow, AttendanceSummary } from '../lib/attendance.ts'
import { attackProgress } from '../lib/overview.ts'

function row(patch: Partial<AttendanceRow> = {}): AttendanceRow {
  return {
    alias: 'Rexx',
    discordId: null,
    attacks: 0,
    required: 6,
    status: 'none',
    onMissingList: true,
    ...patch,
  }
}

/* --------------------------------------------------------- attack progress */

test('attackProgress counts reported attacks against the non-excused cap', () => {
  const rows = [
    row({ alias: 'Rexx', attacks: 6, status: 'done' }),
    row({ alias: 'Nyx', attacks: 3, status: 'partial' }),
    row({ alias: 'Torch', attacks: 0, status: 'none' }),
    row({ alias: 'Grimm', attacks: 0, status: 'excused' }),
  ]
  const summary: AttendanceSummary = { total: 4, done: 1, partial: 1, none: 1, excused: 1 }

  const progress = attackProgress(summary, rows, 6)

  assert.equal(progress.expected, 18) // three non-excused players x 6
  assert.equal(progress.reported, 9)
  assert.equal(progress.owed, 9)
  assert.equal(progress.percent, 50)
  assert.equal(progress.playersOwing, 2)
})

test('attackProgress treats a clean board as 100 percent', () => {
  const rows = [row({ alias: 'Rexx', attacks: 6, status: 'done' })]
  const summary: AttendanceSummary = { total: 1, done: 1, partial: 0, none: 0, excused: 0 }

  const progress = attackProgress(summary, rows, 6)

  assert.equal(progress.expected, 6)
  assert.equal(progress.reported, 6)
  assert.equal(progress.owed, 0)
  assert.equal(progress.percent, 100)
  assert.equal(progress.playersOwing, 0)
})

test('attackProgress never reports negative owed or over 100 percent', () => {
  const rows = [row({ alias: 'Rexx', attacks: 8, status: 'done' })]
  const summary: AttendanceSummary = { total: 1, done: 1, partial: 0, none: 0, excused: 0 }

  const progress = attackProgress(summary, rows, 6)

  assert.equal(progress.owed, 0)
  assert.equal(progress.percent, 100)
})

test('attackProgress on an empty roster is zero, not NaN', () => {
  const progress = attackProgress(
    { total: 0, done: 0, partial: 0, none: 0, excused: 0 },
    [],
    6,
  )
  assert.equal(progress.percent, 0)
  assert.equal(progress.expected, 0)
  assert.equal(progress.owed, 0)
})
