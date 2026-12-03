import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseMyGuilds } from '../lib/guild-access.ts'

test('parses the guild list with names, icons and staff flags', () => {
  const guilds = parseMyGuilds({
    guilds: [
      { id: '1322740288678002698', name: 'Monster Legends', icon: 'abc123', is_staff: true },
      { id: '1466162319833829601', name: 'Second', icon: null, is_staff: false },
    ],
  })

  assert.deepEqual(guilds, [
    { id: '1322740288678002698', name: 'Monster Legends', icon: 'abc123', is_staff: true },
    { id: '1466162319833829601', name: 'Second', icon: null, is_staff: false },
  ])
})

test('drops malformed rows instead of inventing access', () => {
  const guilds = parseMyGuilds({
    guilds: [
      { id: 'not-a-snowflake', name: 'Evil', is_staff: true },
      { id: 1466162319833829601, name: 'Numeric id', is_staff: true },
      { id: '1322740288678002698', name: '  ', is_staff: 'yes' },
      null,
      'nope',
    ],
  })

  assert.deepEqual(guilds, [
    { id: '1322740288678002698', name: 'Server 1322740288678002698', icon: null, is_staff: false },
  ])
})

test('anything that is not a guild list becomes an empty list', () => {
  assert.deepEqual(parseMyGuilds(null), [])
  assert.deepEqual(parseMyGuilds({}), [])
  assert.deepEqual(parseMyGuilds({ guilds: 'oops' }), [])
})
