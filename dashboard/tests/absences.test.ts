import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  absenceStatus,
  addAbsenceEntry,
  dateRangeToUtc,
  effectiveTimezone,
  formatAbsencePeriod,
  listAbsences,
  normaliseAbsenceEntries,
  periodDays,
  removeAbsenceEntry,
  sameAbsencePlayer,
  todayInZone,
} from '../lib/absences.ts'
import type { Team, War, WarEntry } from '../lib/types.ts'

const NOW = '2026-12-18T12:00:00.000Z'

function war(channelId: string, absentList: WarEntry[] | null): War {
  return {
    guild_id: 'g1',
    channel_id: channelId,
    war_start: null,
    phase: null,
    missing_list: null,
    missing_excluded: null,
    absent_list: absentList,
    attack_counts: null,
    is_active: false,
    status_message_id: null,
    team_role_id: null,
    name: null,
    name_war_start: null,
  }
}

const TEAM: Team = {
  id: 1,
  guild_id: 'g1',
  name: 'Alpha',
  war_channel_id: '100',
  team_role_id: null,
  created_at: null,
}

/* ------------------------------------------------------------ timezones */

test('effectiveTimezone keeps a valid IANA zone and falls back to UTC', () => {
  assert.equal(effectiveTimezone('Asia/Kolkata'), 'Asia/Kolkata')
  assert.equal(effectiveTimezone(' America/New_York '), 'America/New_York')
  assert.equal(effectiveTimezone('UTC'), 'UTC')
  assert.equal(effectiveTimezone('Mars/Olympus'), 'UTC')
  assert.equal(effectiveTimezone('not a zone'), 'UTC')
  assert.equal(effectiveTimezone(''), 'UTC')
  assert.equal(effectiveTimezone(null), 'UTC')
  assert.equal(effectiveTimezone(undefined), 'UTC')
})

test('todayInZone returns the local calendar date, not the UTC date', () => {
  assert.equal(todayInZone('UTC', '2026-12-17T20:00:00.000Z'), '2026-12-17')
  assert.equal(todayInZone('Asia/Kolkata', '2026-12-17T20:00:00.000Z'), '2026-12-18')
  assert.equal(todayInZone('Asia/Kolkata', '2026-12-17T18:29:59.000Z'), '2026-12-17')
  assert.equal(todayInZone('Asia/Kolkata', '2026-12-17T18:30:00.000Z'), '2026-12-18')
  assert.equal(todayInZone('America/New_York', '2026-12-18T02:00:00.000Z'), '2026-12-17')
  assert.equal(todayInZone('Not/AZone', '2026-12-17T20:00:00.000Z'), '2026-12-17')
  assert.equal(todayInZone('UTC', new Date('2026-12-18T00:00:00.000Z')), '2026-12-18')
})

/* -------------------------------------------------------- date windows */

test('dateRangeToUtc covers whole days in UTC', () => {
  assert.deepEqual(dateRangeToUtc('2026-12-18', '2026-12-21', 'UTC'), {
    start: '2026-12-18T00:00:00.000Z',
    end: '2026-12-21T23:59:59.000Z',
    days: 4,
  })
})

test('dateRangeToUtc reads dates in a half-hour zone (Asia/Kolkata)', () => {
  assert.deepEqual(dateRangeToUtc('2026-12-18', '2026-12-21', 'Asia/Kolkata'), {
    start: '2026-12-17T18:30:00.000Z',
    end: '2026-12-21T18:29:59.000Z',
    days: 4,
  })
  assert.deepEqual(dateRangeToUtc('2026-12-18', '2026-12-18', 'Asia/Kolkata'), {
    start: '2026-12-17T18:30:00.000Z',
    end: '2026-12-18T18:29:59.000Z',
    days: 1,
  })
})

test('dateRangeToUtc follows DST for spring-forward and fall-back days', () => {
  // 2026-03-08 02:00 New York jumps from EST (-5) to EDT (-4).
  assert.deepEqual(dateRangeToUtc('2026-03-07', '2026-03-09', 'America/New_York'), {
    start: '2026-03-07T05:00:00.000Z',
    end: '2026-03-10T03:59:59.000Z',
    days: 3,
  })
  // 2026-11-01 02:00 New York falls back from EDT (-4) to EST (-5).
  assert.deepEqual(dateRangeToUtc('2026-10-31', '2026-11-02', 'America/New_York'), {
    start: '2026-10-31T04:00:00.000Z',
    end: '2026-11-03T04:59:59.000Z',
    days: 3,
  })
})

test('dateRangeToUtc starts on the day when local midnight is skipped by DST', () => {
  // Santiago jumps from 2026-09-05 24:00 (-4) to 2026-09-06 01:00 (-3):
  // the first real instant of 6 Sep is 04:00Z, not an hour before the day.
  const range = dateRangeToUtc('2026-09-06', '2026-09-06', 'America/Santiago')
  assert.deepEqual(range, {
    start: '2026-09-06T04:00:00.000Z',
    end: '2026-09-07T02:59:59.000Z',
    days: 1,
  })
})

test('dateRangeToUtc rejects empty, malformed, impossible, and reversed dates', () => {
  assert.equal(dateRangeToUtc('', '', 'UTC'), null)
  assert.equal(dateRangeToUtc('2026-12-18', '', 'UTC'), null)
  assert.equal(dateRangeToUtc('18/12/2026', '2026-12-21', 'UTC'), null)
  assert.equal(dateRangeToUtc('2026-02-30', '2026-03-01', 'UTC'), null)
  assert.equal(dateRangeToUtc('2026-13-01', '2026-13-02', 'UTC'), null)
  assert.equal(dateRangeToUtc('2026-12-21', '2026-12-18', 'UTC'), null)
})

/* --------------------------------------------------- days and formatting */

test('periodDays counts inclusive local calendar days', () => {
  // 18 Dec 00:00 → 21 Dec 23:59:59 in Kolkata is four local days.
  assert.equal(periodDays('2026-12-17T18:30:00.000Z', '2026-12-21T18:29:59.000Z', 'Asia/Kolkata'), 4)
  // The same stored window is 17 Dec → 21 Dec in UTC: five days.
  assert.equal(periodDays('2026-12-17T18:30:00.000Z', '2026-12-21T18:29:59.000Z', 'UTC'), 5)
  // A three-hour window that crosses UTC midnight spans two days there, one in India.
  assert.equal(periodDays('2026-12-18T23:00:00.000Z', '2026-12-19T01:00:00.000Z', 'UTC'), 2)
  assert.equal(periodDays('2026-12-18T23:00:00.000Z', '2026-12-19T01:00:00.000Z', 'Asia/Kolkata'), 1)
  assert.equal(periodDays('2026-12-17T18:30:00.000Z', '2026-12-17T18:29:59.000Z', 'Asia/Kolkata'), null)
  assert.equal(periodDays('not-a-date', '2026-12-18T00:00:00.000Z', 'UTC'), null)
  assert.equal(periodDays(null, null, 'UTC'), null)
})

test('formatAbsencePeriod prints whole-day and timed windows in the local zone', () => {
  assert.equal(
    formatAbsencePeriod('2026-12-17T18:30:00.000Z', '2026-12-21T18:29:59.000Z', 'Asia/Kolkata'),
    '18 Dec → 21 Dec 2026',
  )
  // 18 Dec 18:00 → 21 Dec 22:00 in Kolkata, stored as UTC.
  assert.equal(
    formatAbsencePeriod('2026-12-18T12:30:00.000Z', '2026-12-21T16:30:00.000Z', 'Asia/Kolkata'),
    '18 Dec 18:00 → 21 Dec 22:00 2026',
  )
  assert.equal(
    formatAbsencePeriod('2026-12-30T00:00:00.000Z', '2027-01-02T23:59:59.000Z', 'UTC'),
    '30 Dec 2026 → 2 Jan 2027',
  )
  assert.equal(
    formatAbsencePeriod('2026-12-30T12:00:00.000Z', '2027-01-02T16:30:00.000Z', 'UTC'),
    '30 Dec 2026 12:00 → 2 Jan 2027 16:30',
  )
  // The same stored window is a timed range in UTC (17 Dec 18:30 → 21 Dec 18:29).
  assert.equal(
    formatAbsencePeriod('2026-12-17T18:30:00.000Z', '2026-12-21T18:29:59.000Z', 'UTC'),
    '17 Dec 18:30 → 21 Dec 18:29 2026',
  )
  assert.equal(formatAbsencePeriod('nope', '2026-12-20T18:29:59.000Z', 'UTC'), '')
  assert.equal(formatAbsencePeriod('2026-12-21T00:00:00.000Z', '2026-12-20T00:00:00.000Z', 'UTC'), '')
})

/* ---------------------------------------------------------------- status */

test('absenceStatus marks active, upcoming, ended, and manual entries', () => {
  assert.equal(
    absenceStatus({ name: 'sam', start: '2026-12-17T00:00:00.000Z', end: '2026-12-19T00:00:00.000Z' }, NOW),
    'active',
  )
  assert.equal(
    absenceStatus({ name: 'sam', start: '2026-12-19T00:00:00.000Z', end: '2026-12-20T00:00:00.000Z' }, NOW),
    'upcoming',
  )
  assert.equal(
    absenceStatus({ name: 'sam', start: '2026-12-10T00:00:00.000Z', end: '2026-12-11T00:00:00.000Z' }, NOW),
    'ended',
  )
  assert.equal(absenceStatus({ name: 'sam' }, NOW), 'manual')
  assert.equal(absenceStatus({ name: 'sam', start: null, end: null }, NOW), 'manual')
  assert.equal(absenceStatus({ name: 'sam', start: 'not-a-date', end: '' }, NOW), 'manual')
  assert.equal(absenceStatus(null, NOW), 'manual')
})

test('absenceStatus treats the window edges as inside the absence', () => {
  assert.equal(
    absenceStatus({ name: 'sam', start: NOW, end: '2026-12-19T00:00:00.000Z' }, NOW),
    'active',
  )
  assert.equal(
    absenceStatus({ name: 'sam', start: '2026-12-17T00:00:00.000Z', end: NOW }, NOW),
    'active',
  )
  assert.equal(
    absenceStatus({ name: 'sam', start: '2026-12-18T12:00:01.000Z', end: '2026-12-19T00:00:00.000Z' }, NOW),
    'upcoming',
  )
  assert.equal(
    absenceStatus({ name: 'sam', start: '2026-12-17T00:00:00.000Z', end: '2026-12-18T11:59:59.000Z' }, NOW),
    'ended',
  )
  assert.equal(
    absenceStatus({ name: 'sam', start: '2026-12-17T00:00:00.000Z', end: '2026-12-19T00:00:00.000Z' }, new Date(NOW)),
    'active',
  )
})

/* ------------------------------------------------------------ normalising */

test('normaliseAbsenceEntries keeps usable entries, trims names, and drops junk', () => {
  assert.deepEqual(normaliseAbsenceEntries(null), [])
  assert.deepEqual(normaliseAbsenceEntries('nope'), [])
  assert.deepEqual(normaliseAbsenceEntries([null, 42, { name: '  ' }, { id: 3 }]), [])
  assert.deepEqual(
    normaliseAbsenceEntries([
      null,
      42,
      {
        name: '  Sam ',
        id: 7,
        start: '2026-12-18T00:00:00.000Z',
        end: '2026-12-19T00:00:00.000Z',
        raw: 'sam 18-19 Dec',
        message_id: 55,
      },
      { name: '   ' },
      { id: 3 },
      'bob',
      { name: 'cara', start: null, end: null, message_id: null },
    ]),
    [
      {
        name: 'Sam',
        id: 7,
        start: '2026-12-18T00:00:00.000Z',
        end: '2026-12-19T00:00:00.000Z',
        raw: 'sam 18-19 Dec',
        message_id: 55,
      },
      { name: 'bob' },
      { name: 'cara' },
    ],
  )
})

test('sameAbsencePlayer matches by Discord id first, then lower-case alias', () => {
  assert.equal(sameAbsencePlayer({ name: 'sam', id: 1 }, { name: 'samuel', id: 1 }), true)
  assert.equal(sameAbsencePlayer({ name: 'sam', id: 1 }, { name: 'sam', id: 2 }), false)
  assert.equal(sameAbsencePlayer({ name: 'Sam' }, { name: ' sam ' }), true)
  assert.equal(sameAbsencePlayer({ name: 'Sam', id: 1 }, { name: 'sam' }), true)
  assert.equal(sameAbsencePlayer({ name: 'Sam' }, { name: 'Bob' }), false)
  assert.equal(sameAbsencePlayer({ name: '' }, { name: '' }), false)
  assert.equal(sameAbsencePlayer(null, { name: 'sam' }), false)
})

/* ------------------------------------------------------- add and remove */

test('addAbsenceEntry replaces the same player and appends the new entry last', () => {
  const existing: WarEntry[] = [
    { name: 'sam', id: 1, start: '2026-12-01T00:00:00.000Z', end: '2026-12-02T00:00:00.000Z', message_id: 10 },
    { name: 'bob', id: 2 },
  ]
  const entry: WarEntry = {
    name: 'sam',
    id: 1,
    start: '2026-12-20T00:00:00.000Z',
    end: '2026-12-22T00:00:00.000Z',
    raw: 'Added in dashboard',
  }
  const next = addAbsenceEntry(existing, entry)
  assert.equal(next.length, 2)
  assert.deepEqual(next[0], existing[1])
  assert.deepEqual(next[1], entry)
  // A name-only legacy entry is replaced when the new entry carries the alias and id.
  assert.deepEqual(addAbsenceEntry([{ name: 'Sam' }], { name: 'sam', id: 9 }), [{ name: 'sam', id: 9 }])
  // Same id under a different alias is still the same player.
  assert.equal(addAbsenceEntry([{ name: 'old', id: 9 }], { name: 'new', id: 9 }).length, 1)
  // Same alias with a different Discord id is a different player: both stay.
  assert.equal(addAbsenceEntry([{ name: 'sam', id: 1 }], { name: 'sam', id: 2 }).length, 2)
  // A brand-new player is appended.
  assert.deepEqual(addAbsenceEntry([{ name: 'bob' }], { name: 'eve' }).map((e) => e.name), ['bob', 'eve'])
  assert.deepEqual(addAbsenceEntry(null, { name: 'eve' }), [{ name: 'eve' }])
})

test('removeAbsenceEntry removes by Discord id or by alias and keeps everyone else', () => {
  const entries: WarEntry[] = [
    { name: 'sam', id: 1 },
    { name: 'bob', id: 2 },
    { name: 'sam', id: 3 },
  ]
  assert.deepEqual(removeAbsenceEntry(entries, { name: 'sam', id: 1 }).map((e) => e.id), [2, 3])
  assert.deepEqual(removeAbsenceEntry(entries, { name: 'bob' }).map((e) => e.name), ['sam', 'sam'])
  // No id on the target: the alias label removes every entry with that name.
  assert.deepEqual(removeAbsenceEntry(entries, { name: 'sam' }).map((e) => e.name), ['bob'])
  // An id target never removes a different id that shares the alias.
  assert.deepEqual(removeAbsenceEntry(entries, { name: 'sam', id: 9 }).map((e) => e.id), [1, 2, 3])
  assert.deepEqual(removeAbsenceEntry(entries, { name: 'nobody' }).length, 3)
  assert.deepEqual(removeAbsenceEntry(null, { name: 'sam' }), [])
})

/* ------------------------------------------------------------ list rows */

test('listAbsences flattens war rows, limits sources, hides ended entries, and orders them', () => {
  const wars: War[] = [
    war('100', [
      {
        name: 'sam',
        id: 1,
        start: '2026-12-17T18:30:00.000Z',
        end: '2026-12-21T18:29:59.000Z',
        raw: 'sam 18 Dec - 21 Dec',
        message_id: 900,
      },
      {
        name: 'bob',
        id: 2,
        start: '2026-12-18T00:00:00.000Z',
        end: '2026-12-18T23:59:59.000Z',
        raw: 'bob 18 Dec',
      },
      {
        name: 'cara',
        id: 3,
        start: '2026-12-20T18:30:00.000Z',
        end: '2026-12-23T18:29:59.000Z',
        message_id: 901,
      },
      { name: 'dan' },
      {
        name: 'eve',
        id: 5,
        start: '2026-12-10T00:00:00.000Z',
        end: '2026-12-11T23:59:59.000Z',
      },
    ]),
    war('200', [
      {
        name: 'ann',
        id: 4,
        start: '2026-12-18T06:00:00.000Z',
        end: '2026-12-19T06:00:00.000Z',
      },
      { name: 'frank' },
    ]),
  ]

  const rows = listAbsences({ wars, teams: [TEAM], now: NOW, tz: 'Asia/Kolkata' })

  assert.deepEqual(rows.map((row) => row.name), ['sam', 'bob', 'ann', 'cara', 'dan', 'frank'])
  assert.deepEqual(rows.map((row) => row.status), [
    'active',
    'active',
    'active',
    'upcoming',
    'manual',
    'manual',
  ])
  assert.equal(rows.some((row) => row.name === 'eve'), false, 'ended entries are hidden')

  const sam = rows[0]
  assert.equal(sam.channelId, '100')
  assert.equal(sam.teamName, 'Alpha')
  assert.equal(sam.discordId, 1)
  assert.equal(sam.start, '2026-12-17T18:30:00.000Z')
  assert.equal(sam.end, '2026-12-21T18:29:59.000Z')
  assert.equal(sam.days, 4)
  assert.equal(sam.status, 'active')
  assert.equal(sam.source, 'discord')
  assert.equal(sam.period, '18 Dec → 21 Dec 2026')

  const bob = rows[1]
  assert.equal(bob.source, 'dashboard')
  assert.equal(bob.days, 2)
  // 00:00Z → 23:59:59Z is a timed window in Kolkata (05:30 → 05:29 the next day).
  assert.equal(bob.period, '18 Dec 05:30 → 19 Dec 05:29 2026')

  // War rows without a matching team fall back to their channel label.
  const ann = rows[2]
  assert.equal(ann.teamName, 'War channel 200')
  assert.equal(ann.channelId, '200')
  assert.equal(ann.source, 'dashboard')

  const cara = rows[3]
  assert.equal(cara.status, 'upcoming')
  assert.equal(cara.source, 'discord')
  assert.equal(cara.days, 3)
  assert.equal(cara.period, '21 Dec → 23 Dec 2026')

  const dan = rows[4]
  assert.equal(dan.status, 'manual')
  assert.equal(dan.source, 'manual')
  assert.equal(dan.days, null)
  assert.equal(dan.start, null)
  assert.equal(dan.end, null)
  assert.equal(dan.period, '')
  assert.equal(dan.discordId, null)
})

test('listAbsences labels the source from dates and message_id', () => {
  const start = '2026-12-17T00:00:00.000Z'
  const end = '2026-12-19T00:00:00.000Z'
  const rows = listAbsences({
    wars: [
      war('100', [
        { name: 'posted', id: 1, start, end, message_id: 42 },
        { name: 'typed', id: 2, start, end },
        { name: 'null-message', id: 3, start, end, message_id: null },
        { name: 'manual', id: 4 },
        { name: 'manual-with-message', id: 5, message_id: 43 },
      ]),
    ],
    teams: [],
    now: NOW,
    tz: 'UTC',
  })
  assert.deepEqual(
    rows.map((row) => [row.name, row.source, row.status]),
    [
      // Active entries share a start, so they sort by alias name.
      ['null-message', 'dashboard', 'active'],
      ['posted', 'discord', 'active'],
      ['typed', 'dashboard', 'active'],
      ['manual', 'manual', 'manual'],
      ['manual-with-message', 'manual', 'manual'],
    ],
  )
})

test('listAbsences sorts active and upcoming by start, then alias name; manual entries by name', () => {
  const early = { name: 'zeta', start: '2026-12-18T00:00:00.000Z', end: '2026-12-18T12:00:00.000Z' }
  const late = { name: 'alpha', start: '2026-12-18T06:00:00.000Z', end: '2026-12-18T12:00:00.000Z' }
  const rows = listAbsences({
    wars: [
      war('100', [
        late,
        { name: 'zoe' },
        { name: 'amy' },
        early,
        { name: 'future-b', start: '2026-12-21T00:00:00.000Z', end: '2026-12-22T00:00:00.000Z' },
        { name: 'future-a', start: '2026-12-20T00:00:00.000Z', end: '2026-12-21T00:00:00.000Z' },
      ]),
    ],
    teams: [TEAM],
    now: NOW,
    tz: 'UTC',
  })
  assert.deepEqual(
    rows.map((row) => row.name),
    ['zeta', 'alpha', 'future-a', 'future-b', 'amy', 'zoe'],
  )
})

test('listAbsences reads the same stored entries differently per timezone', () => {
  const wars = [
    war('100', [
      {
        name: 'sam',
        id: 1,
        start: '2026-12-17T18:30:00.000Z',
        end: '2026-12-21T18:29:59.000Z',
        message_id: 900,
      },
    ]),
  ]
  const kolkata = listAbsences({ wars, teams: [TEAM], now: NOW, tz: 'Asia/Kolkata' })
  const utc = listAbsences({ wars, teams: [TEAM], now: NOW, tz: 'UTC' })
  assert.equal(kolkata[0].days, 4)
  assert.equal(kolkata[0].period, '18 Dec → 21 Dec 2026')
  assert.equal(utc[0].days, 5)
  assert.equal(utc[0].period, '17 Dec 18:30 → 21 Dec 18:29 2026')
  // An invalid zone behaves like UTC.
  const fallback = listAbsences({ wars, teams: [TEAM], now: NOW, tz: 'Mars/Olympus' })
  assert.equal(fallback[0].days, 5)
})
