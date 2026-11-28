import { test } from 'node:test'
import assert from 'node:assert/strict'
import { WAR_NAME_MAX, normaliseWarName, warDisplayName } from '../lib/war-name.ts'

/* ------------------------------------------------------------ normalise */

test('normaliseWarName trims and returns the typed label', () => {
  assert.equal(normaliseWarName('  War vs Phoenix  '), 'War vs Phoenix')
})

test('normaliseWarName turns an empty name into null', () => {
  assert.equal(normaliseWarName(''), null)
  assert.equal(normaliseWarName('   '), null)
})

test('normaliseWarName caps the label at the column limit', () => {
  const long = 'x'.repeat(WAR_NAME_MAX + 20)
  assert.equal(normaliseWarName(long)?.length, WAR_NAME_MAX)
})

/* -------------------------------------------------------------- display */

const start = '2026-11-28T10:00:00+00:00'

function war(patch: Record<string, unknown> = {}) {
  return {
    name: 'War vs Phoenix',
    name_war_start: start,
    war_start: start,
    ...patch,
  }
}

test('warDisplayName shows a name set for the current war', () => {
  assert.equal(warDisplayName(war()), 'War vs Phoenix')
})

test('warDisplayName hides a name when the Discord clock rebased the war', () => {
  // A fresh war on the same channel keeps the row, so the name must not follow it.
  assert.equal(warDisplayName(war({ war_start: '2026-11-30T10:00:00+00:00' })), null)
})

test('warDisplayName hides a name that was never bound to a war start', () => {
  assert.equal(warDisplayName(war({ name_war_start: null })), null)
})

test('warDisplayName hides a war without a name', () => {
  assert.equal(warDisplayName(war({ name: null })), null)
})

test('warDisplayName compares instants, not spelling', () => {
  assert.equal(
    warDisplayName(war({ name_war_start: '2026-11-28T10:00:00Z' })),
    'War vs Phoenix',
  )
})
