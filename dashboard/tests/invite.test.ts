import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BOT_CLIENT_ID, BOT_INVITE_URL, botInviteUrl } from '../lib/constants.ts'

const AUTHORIZE = 'https://discord.com/oauth2/authorize'

test('generic invite keeps the bot scope and permissions', () => {
  assert.equal(
    BOT_INVITE_URL,
    `${AUTHORIZE}?client_id=${BOT_CLIENT_ID}&permissions=224320&integration_type=0&scope=bot`,
  )
  assert.equal(botInviteUrl(), BOT_INVITE_URL)
})

test('a guild id preselects the server and hides the picker', () => {
  const url = botInviteUrl('1460296213005074432')
  assert.ok(url.startsWith(BOT_INVITE_URL))
  assert.ok(url.includes('&guild_id=1460296213005074432'))
  assert.ok(url.includes('&disable_guild_select=true'))
})

test('the guild id is URL-encoded', () => {
  assert.ok(botInviteUrl('1 2&scope=bot').includes('&guild_id=1%202%26scope%3Dbot&'))
})

test('null/empty guild ids fall back to the generic invite', () => {
  assert.equal(botInviteUrl(null), BOT_INVITE_URL)
  assert.equal(botInviteUrl(''), BOT_INVITE_URL)
})
