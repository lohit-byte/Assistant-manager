import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AttendanceRow, AttendanceSummary } from '../lib/attendance.ts'
import type { WarLog } from '../lib/types.ts'
import {
  attackProgress,
  absenceBands,
  buildRibbonRows,
} from '../lib/overview.ts'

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

function log(patch: Partial<WarLog> = {}): WarLog {
  return {
    id: 1,
    guild_id: 'g1',
    channel_id: 'c1',
    war_start: '2026-11-20T00:00:00Z',
    discord_id: null,
    player_name: 'Rexx',
    attacks: 1,
    source: 'message',
    created_at: '2026-11-20T12:00:00Z',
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

/* ------------------------------------------------------------- ribbon rows */

const START = Date.parse('2026-11-20T00:00:00Z')

test('buildRibbonRows places each logged report at its minute in the 48 h war', () => {
  const rows = [row({ alias: 'Rexx', attacks: 2, status: 'partial', required: 6 })]
  const logs = [
    log({ created_at: '2026-11-20T12:30:00Z', attacks: 2 }),
    log({ id: 2, created_at: '2026-11-21T00:00:00Z', attacks: 1 }),
  ]

  const [ribbon] = buildRibbonRows(rows, logs, START, 6)

  assert.equal(ribbon.pips.length, 2)
  assert.equal(ribbon.pips[0].atMin, 750)
  assert.equal(ribbon.pips[0].count, 2)
  assert.equal(ribbon.pips[1].atMin, 1440)
})

test('buildRibbonRows matches a renamed alias by Discord id', () => {
  const rows = [
    row({ alias: 'Rexx', discordId: '555', attacks: 6, status: 'done', required: 6 }),
  ]
  const logs = [log({ player_name: 'Old Name', discord_id: '555', attacks: 6 })]

  const [ribbon] = buildRibbonRows(rows, logs, START, 6)

  assert.equal(ribbon.pips.length, 1)
  assert.equal(ribbon.pips[0].count, 6)
})

test('buildRibbonRows matches a legacy name when the log has no Discord id', () => {
  const rows = [row({ alias: 'ReXX', attacks: 3, status: 'partial' })]
  const logs = [log({ player_name: 'rexx', attacks: 3 })]

  const [ribbon] = buildRibbonRows(rows, logs, START, 6)

  assert.equal(ribbon.pips.length, 1)
})

test('buildRibbonRows ignores logs that fall outside the war window', () => {
  const rows = [row({ alias: 'Rexx' })]
  const logs = [
    log({ created_at: '2026-11-19T23:59:00Z' }),
    log({ id: 2, created_at: '2026-11-22T00:01:00Z' }),
    log({ id: 3, created_at: 'not a date' }),
  ]

  const [ribbon] = buildRibbonRows(rows, logs, START, 6)

  assert.deepEqual(ribbon.pips, [])
})

test('buildRibbonRows keeps unlogged players with an empty pip list', () => {
  const rows = [
    row({ alias: 'Rexx', attacks: 6, status: 'done' }),
    row({ alias: 'Nyx', attacks: 0, status: 'none' }),
  ]

  const ribbons = buildRibbonRows(rows, [log({ attacks: 6 })], START, 6)

  assert.equal(ribbons.length, 2)
  assert.equal(ribbons[1].alias, 'Nyx')
  assert.equal(ribbons[1].attacks, 0)
  assert.equal(ribbons[1].pips.length, 0)
})

/* ----------------------------------------------------------- absence bands */

test('absenceBands converts dated absences into clamped war minutes', () => {
  const bands = absenceBands(
    [
      { name: 'Grimm', start: '2026-11-20T06:00:00Z', end: '2026-11-20T18:00:00Z' },
      { name: 'Onyx', start: '2026-11-19T00:00:00Z', end: '2026-11-22T00:00:00Z' },
    ],
    START,
  )

  assert.equal(bands.length, 2)
  assert.equal(bands[0].fromMin, 360)
  assert.equal(bands[0].toMin, 1080)
  assert.equal(bands[1].fromMin, 0)
  assert.equal(bands[1].toMin, 2880)
})

test('absenceBands skips entries without a usable period and inverts a bad period', () => {
  const bands = absenceBands(
    [
      { name: 'Manual' },
      { name: 'Backwards', start: '2026-11-20T18:00:00Z', end: '2026-11-20T06:00:00Z' },
    ],
    START,
  )

  assert.equal(bands.length, 1)
  assert.equal(bands[0].name, 'Backwards')
  assert.equal(bands[0].fromMin, 360)
  assert.equal(bands[0].toMin, 1080)
})

/* -------------------------------------------------- ribbon absence bands */

test('buildRibbonRows attaches dated absences to the matching player row', () => {
  const rows = [
    row({ alias: 'Rexx', discordId: '555', status: 'excused', required: 6 }),
    row({ alias: 'Nyx', status: 'none', required: 6 }),
    row({ alias: 'Torch', status: 'done', attacks: 6, required: 6 }),
  ]
  const absentList = [
    { name: 'Renamed', id: '555', start: '2026-11-20T06:00:00Z', end: '2026-11-20T12:00:00Z' },
    { name: 'nyx', start: '2026-11-20T18:00:00Z', end: '2026-11-20T20:00:00Z' },
  ]

  const ribbons = buildRibbonRows(rows, [], START, 6, absentList)

  assert.equal(ribbons[0].absences.length, 1) // matched by Discord id, not the stale name
  assert.equal(ribbons[0].absences[0].fromMin, 360)
  assert.equal(ribbons[1].absences.length, 1) // matched by name
  assert.equal(ribbons[1].absences[0].fromMin, 1080)
  assert.equal(ribbons[2].absences.length, 0)
})

