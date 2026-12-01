import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TRIAL_DAYS, TRIAL_REMINDER_DAY, trialReminderAt } from '../lib/constants.ts'

const DAY_MS = 24 * 60 * 60 * 1000

test('the trial is 14 days and the reminder fires two days before it ends', () => {
  assert.equal(TRIAL_DAYS, 14)
  assert.equal(TRIAL_REMINDER_DAY, 12)
})

test('trialReminderAt is day 12 of a 14-day trial', () => {
  const start = new Date('2030-01-01T00:00:00Z')
  const reminder = trialReminderAt(start)
  const end = new Date(start.getTime() + TRIAL_DAYS * DAY_MS)
  assert.equal(reminder.toISOString(), '2030-01-13T00:00:00.000Z')
  assert.equal(end.getTime() - reminder.getTime(), 2 * DAY_MS)
})
