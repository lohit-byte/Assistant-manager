import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import {
  APPROVAL_KINDS,
  APPROVAL_KIND_LABELS,
  APPROVAL_STATUSES,
  APPROVAL_STATUS_LABELS,
  APPROVAL_PAYLOAD_MAX_CHARS,
  approvalPayloadTooLarge,
  canDecideApprovals,
  canRequestApproval,
  isApprovalKind,
  isApprovalStatus,
  needsOwnerApproval,
  parsePendingChange,
  serializeApprovalPayload,
  splitApprovals,
  validateApprovalRequest,
  type ApprovalRequester,
  type PendingChange,
} from '../lib/approvals.ts'

const GUILD = '1322740288678002698'
const OWNER = '111111111111111111'
const CREATOR = '222222222222222222'
const HELPER = '333333333333333333'

function row(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 7,
    guild_id: GUILD,
    actor_discord_id: HELPER,
    kind: 'delete_team',
    payload: { team_id: 3 },
    summary: 'Delete team “Raiders” and its captain slots.',
    status: 'pending',
    created_at: '2026-12-06T10:00:00.000Z',
    notified_at: null,
    decided_at: null,
    decided_by: null,
    applied_at: null,
    error: null,
    ...overrides,
  }
}

function change(overrides: Partial<PendingChange> = {}): PendingChange {
  return {
    id: 1,
    guildId: GUILD,
    actorDiscordId: HELPER,
    kind: 'delete_team',
    payload: {},
    summary: 'Delete team',
    status: 'pending',
    createdAt: '2026-12-06T10:00:00.000Z',
    notifiedAt: null,
    decidedAt: null,
    decidedBy: null,
    appliedAt: null,
    error: null,
    ...overrides,
  }
}

/* --------------------------------------------------- row parsing */

test('parsePendingChange keeps every field of a real pending_changes row', () => {
  const parsed = parsePendingChange(row())
  assert.ok(parsed)
  assert.equal(parsed.id, 7)
  assert.equal(parsed.guildId, GUILD)
  assert.equal(parsed.actorDiscordId, HELPER)
  assert.equal(parsed.kind, 'delete_team')
  assert.deepEqual(parsed.payload, { team_id: 3 })
  assert.equal(parsed.summary, 'Delete team “Raiders” and its captain slots.')
  assert.equal(parsed.status, 'pending')
  assert.equal(parsed.createdAt, '2026-12-06T10:00:00.000Z')
  assert.equal(parsed.notifiedAt, null)
  assert.equal(parsed.decidedAt, null)
  assert.equal(parsed.decidedBy, null)
  assert.equal(parsed.appliedAt, null)
  assert.equal(parsed.error, null)
})

test('parsePendingChange fills sensible defaults for missing optional fields', () => {
  const parsed = parsePendingChange({
    id: 9,
    guild_id: GUILD,
    kind: 'alias_bulk',
    status: 'approved',
  })
  assert.ok(parsed)
  assert.equal(parsed.actorDiscordId, '')
  assert.deepEqual(parsed.payload, {})
  assert.equal(parsed.summary, APPROVAL_KIND_LABELS.alias_bulk)
  assert.equal(parsed.decidedBy, null)
  assert.equal(parsed.createdAt, null)
})

test('parsePendingChange reads the camelCase shape our own route returns', () => {
  // The client parses the API response, which is already PendingChange-shaped.
  const parsed = parsePendingChange({
    id: 11,
    guildId: GUILD,
    actorDiscordId: HELPER,
    kind: 'reset_war_attacks',
    payload: { channel_id: '123' },
    summary: 'Reset war attacks for Bob.',
    status: 'failed',
    createdAt: '2026-12-06T10:00:00.000Z',
    notifiedAt: '2026-12-06T10:00:05.000Z',
    decidedAt: '2026-12-06T10:05:00.000Z',
    decidedBy: OWNER,
    appliedAt: '2026-12-06T10:06:00.000Z',
    error: 'No active war in that channel.',
  })
  assert.ok(parsed)
  assert.equal(parsed.actorDiscordId, HELPER)
  assert.equal(parsed.createdAt, '2026-12-06T10:00:00.000Z')
  assert.equal(parsed.notifiedAt, '2026-12-06T10:00:05.000Z')
  assert.equal(parsed.decidedAt, '2026-12-06T10:05:00.000Z')
  assert.equal(parsed.decidedBy, OWNER)
  assert.equal(parsed.appliedAt, '2026-12-06T10:06:00.000Z')
  assert.equal(parsed.error, 'No active war in that channel.')
  assert.equal(parsed.status, 'failed')
})

test('parsePendingChange drops junk instead of rendering it', () => {
  const bad: unknown[] = [
    null,
    undefined,
    'row',
    42,
    [],
    {},
    row({ guild_id: 'not-a-snowflake' }),
    row({ guild_id: undefined }),
    row({ id: 0 }),
    row({ id: 'abc' }),
    row({ kind: 'sell_the_server' }),
    row({ status: 'maybe' }),
    row({ status: undefined }),
  ]
  for (const value of bad) {
    assert.equal(parsePendingChange(value), null, JSON.stringify(value))
  }
})

test('parsePendingChange normalises numeric ids and non-object payloads', () => {
  // Real snowflakes exceed 2^53 and arrive as TEXT columns in the route; PostgREST
  // JSON numbers are only safe below that, so use small numeric ids here.
  const parsed = parsePendingChange(
    row({
      guild_id: 123456789012345,
      actor_discord_id: 333333333333333,
      decided_by: 444444444444444,
      payload: 'nope',
    }),
  )
  assert.ok(parsed)
  assert.equal(parsed.guildId, '123456789012345')
  assert.equal(parsed.actorDiscordId, '333333333333333')
  assert.equal(parsed.decidedBy, '444444444444444')
  assert.deepEqual(parsed.payload, {})
})

/* --------------------------------------------------- split + statuses */

test('splitApprovals keeps pending oldest-first and history newest-decision-first', () => {
  const changes = [
    change({ id: 1, status: 'pending', createdAt: '2026-12-06T12:00:00.000Z' }),
    change({ id: 2, status: 'approved', createdAt: '2026-12-06T09:00:00.000Z', decidedAt: '2026-12-06T10:00:00.000Z' }),
    change({ id: 3, status: 'pending', createdAt: '2026-12-06T11:00:00.000Z' }),
    change({ id: 4, status: 'rejected', createdAt: '2026-12-06T08:00:00.000Z', decidedAt: '2026-12-06T13:00:00.000Z' }),
    change({ id: 5, status: 'expired', createdAt: '2026-12-05T08:00:00.000Z' }),
  ]
  const { pending, history } = splitApprovals(changes)
  assert.deepEqual(pending.map((entry) => entry.id), [3, 1])
  assert.deepEqual(history.map((entry) => entry.id), [4, 2, 5])
  assert.equal(pending.length + history.length, changes.length)
})

test('splitApprovals tolerates an empty list', () => {
  assert.deepEqual(splitApprovals([]), { pending: [], history: [] })
})

test('the status set is exactly the migration CHECK list', () => {
  assert.deepEqual(APPROVAL_STATUSES.slice(), ['pending', 'approved', 'rejected', 'expired', 'failed'])
  for (const status of APPROVAL_STATUSES) {
    assert.ok(APPROVAL_STATUS_LABELS[status])
    assert.equal(isApprovalStatus(status), true)
  }
  assert.equal(isApprovalStatus('accepted'), false)
  assert.equal(isApprovalStatus(null), false)
})

/* --------------------------------------------------- validation */

test('validateApprovalRequest accepts a well-formed request', () => {
  const result = validateApprovalRequest({
    guildId: GUILD,
    kind: 'change_channels',
    payload: { maze_channel_id: '123456789012345678' },
    summary: '  Change the maze channel.  ',
  })
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.value.guildId, GUILD)
  assert.equal(result.value.kind, 'change_channels')
  assert.deepEqual(result.value.payload, { maze_channel_id: '123456789012345678' })
  assert.equal(result.value.summary, 'Change the maze channel.')
})

test('validateApprovalRequest accepts a numeric guild id and truncates long summaries', () => {
  const longSummary = 'x'.repeat(900)
  const result = validateApprovalRequest({
    guildId: 123456789012345,
    kind: 'delete_team',
    payload: { team_id: 1 },
    summary: longSummary,
  })
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.value.guildId, '123456789012345')
  assert.equal(result.value.summary.length, 400)
})

test('validateApprovalRequest rejects bad input with an actionable error', () => {
  const base = {
    guildId: GUILD,
    kind: 'delete_team' as unknown,
    payload: { team_id: 1 },
    summary: 'Delete team “X”.',
  }
  const rejected: Array<Record<string, unknown>> = [
    { ...base, guildId: undefined },
    { ...base, guildId: 'not-a-guild' },
    { ...base, kind: 'unknown_kind' },
    { ...base, kind: undefined },
    { ...base, payload: undefined },
    { ...base, payload: 'x' },
    { ...base, payload: ['x'] },
    { ...base, payload: null },
    { ...base, summary: undefined },
    { ...base, summary: '   ' },
    { ...base, summary: 42 },
  ]
  for (const input of rejected) {
    const result = validateApprovalRequest(input)
    assert.equal(result.ok, false, JSON.stringify(input))
    if (result.ok) continue
    assert.equal(typeof result.error, 'string')
    assert.ok(result.error.length > 0)
  }
})

/* --------------------------------------------------- request permission */

function requester(overrides: Partial<ApprovalRequester> = {}): ApprovalRequester {
  return { isOwner: false, isCreator: false, features: [], ...overrides }
}

test('owner and creator never queue; their UI applies directly', () => {
  assert.equal(canRequestApproval(requester({ isOwner: true }), 'delete_team', { team_id: 1 }), false)
  assert.equal(canRequestApproval(requester({ isCreator: true }), 'alias_bulk', {}), false)
  assert.equal(canRequestApproval(null, 'delete_team'), false)
  assert.equal(canRequestApproval(undefined, 'delete_team'), false)
})

test('delete_team / roster_wipe / team_mass need the Teams feature or that captaincy', () => {
  assert.equal(canRequestApproval(requester({ features: ['teams'] }), 'delete_team', { team_id: 1 }), true)
  assert.equal(
    canRequestApproval(requester({ captainTeamIds: [4] }), 'delete_team', { team_id: 4 }),
    true,
  )
  assert.equal(
    canRequestApproval(requester({ captainTeamIds: [4] }), 'delete_team', { team_id: 5 }),
    false,
  )
  assert.equal(canRequestApproval(requester(), 'delete_team', { team_id: 4 }), false)
  assert.equal(
    canRequestApproval(requester({ captainTeamIds: [2] }), 'roster_wipe', { team_id: 2 }),
    true,
  )
  assert.equal(
    canRequestApproval(requester({ captainTeamIds: [2] }), 'team_mass', { team_id: 2 }),
    true,
  )
})

test('alias_bulk needs the Aliases feature', () => {
  assert.equal(canRequestApproval(requester({ features: ['aliases'] }), 'alias_bulk', {}), true)
  assert.equal(canRequestApproval(requester({ features: ['war'] }), 'alias_bulk', {}), false)
})

test('reset_war_attacks needs War or a captaincy of the channel-owning team', () => {
  assert.equal(
    canRequestApproval(requester({ features: ['war'] }), 'reset_war_attacks', { channel_id: '123' }),
    true,
  )
  assert.equal(
    canRequestApproval(
      requester({ captainChannelIds: ['123'] }),
      'reset_war_attacks',
      { channel_id: '123' },
    ),
    true,
  )
  assert.equal(
    canRequestApproval(
      requester({ captainChannelIds: ['123'] }),
      'reset_war_attacks',
      { channel_id: '456' },
    ),
    false,
  )
  assert.equal(canRequestApproval(requester(), 'reset_war_attacks', { channel_id: '123' }), false)
})

test('change_channels and change_plan need Server setup', () => {
  assert.equal(canRequestApproval(requester({ features: ['server_setup'] }), 'change_channels', {}), true)
  assert.equal(canRequestApproval(requester({ features: ['server_setup'] }), 'change_plan', {}), true)
  assert.equal(canRequestApproval(requester({ features: ['teams'] }), 'change_channels', {}), false)
  assert.equal(canRequestApproval(requester({ features: ['teams'] }), 'change_plan', {}), false)
})

test('remove_staff is never requestable: owner-only by definition', () => {
  assert.equal(
    canRequestApproval(requester({ features: ['server_setup', 'teams', 'aliases', 'war'] }), 'remove_staff', {}),
    false,
  )
})

test('canDecideApprovals is owner/creator only, needsOwnerApproval is its inverse', () => {
  assert.equal(canDecideApprovals({ isOwner: true, isCreator: false }), true)
  assert.equal(canDecideApprovals({ isOwner: false, isCreator: true }), true)
  assert.equal(canDecideApprovals({ isOwner: false, isCreator: false }), false)
  assert.equal(canDecideApprovals(null), false)
  assert.equal(needsOwnerApproval({ isOwner: true, isCreator: false }), false)
  assert.equal(needsOwnerApproval({ isOwner: false, isCreator: true }), false)
  assert.equal(needsOwnerApproval({ isOwner: false, isCreator: false }), true)
  assert.equal(needsOwnerApproval(null), true)
})

/* --------------------------------------------------- payload guard */

test('approvalPayloadTooLarge accepts small payloads and rejects huge or unserializable ones', () => {
  assert.equal(approvalPayloadTooLarge({ team_id: 1 }), false)
  assert.equal(approvalPayloadTooLarge({ aliases: [{ discord_id: HELPER, alias_name: 'bob' }] }), false)
  assert.equal(approvalPayloadTooLarge({ text: 'x'.repeat(APPROVAL_PAYLOAD_MAX_CHARS) }), true)
  assert.equal(approvalPayloadTooLarge(() => undefined), true)
  const circular: Record<string, unknown> = {}
  circular.self = circular
  assert.equal(approvalPayloadTooLarge(circular), true)
  assert.equal(serializeApprovalPayload({ team_id: 1 }), '{"team_id":1}')
  assert.equal(serializeApprovalPayload(undefined), null)
})

/* --------------------------------------------------- kind parity */

/** The kind strings in the SQL CHECK constraint / the bot's Python KINDS list. */
function kindsFrom(source: string): string[] {
  return Array.from(source.matchAll(/'([a-z_]+)'/g), (match) => match[1]).filter((value) =>
    (APPROVAL_KINDS as readonly string[]).includes(value),
  )
}

test('APPROVAL_KINDS matches the migration CHECK constraint exactly', () => {
  const migration = readFileSync(
    new URL('../../shared/migrations/2026-12-06T16-30-owner-approval-queue.sql', import.meta.url),
    'utf8',
  )
  const inMigration = Array.from(new Set(kindsFrom(migration))).sort()
  assert.deepEqual(inMigration, APPROVAL_KINDS.slice().sort())
})

test('APPROVAL_KINDS matches bot/approvals.py KINDS exactly', { skip: !existsSync(new URL('../../bot/approvals.py', import.meta.url)) ? 'bot/approvals.py not written yet' : false }, () => {
  const source = readFileSync(new URL('../../bot/approvals.py', import.meta.url), 'utf8')
  const declaration = source.match(/^[A-Z_]*KINDS\s*=\s*[\[(]([\s\S]*?)[\])]/m)
  assert.ok(declaration, 'bot/approvals.py should declare a KINDS list')
  const botKinds = Array.from(
    new Set(
      Array.from((declaration as RegExpMatchArray)[1].matchAll(/"([a-z_]+)"/g), (match) => match[1]),
    ),
  ).sort()
  assert.deepEqual(botKinds, APPROVAL_KINDS.slice().sort())
})

test('every kind has a distinct human label', () => {
  const labels = APPROVAL_KINDS.map((kind) => APPROVAL_KIND_LABELS[kind])
  assert.equal(labels.every((label) => typeof label === 'string' && label.length > 0), true)
  assert.equal(new Set(labels).size, labels.length)
  assert.equal(isApprovalKind('delete_team'), true)
  assert.equal(isApprovalKind('drop_database'), false)
})
