import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  FEATURES,
  buildGuildAccess,
  canManageStaff,
  canUseFeature,
  defaultFeaturesFor,
  isAppointedStaff,
  normalizeFeatureList,
  parseGuildAccess,
  parseGuildStaffList,
  parseGuildStaffRow,
  parseStaffTier,
  validateAppointmentInput,
  visibleGuildStaff,
  type GuildStaffMember,
  type StaffTier,
} from '../lib/permissions.ts'
import { parseCreatorDiscordIds } from '../lib/permissions-server.ts'
import { readFileSync } from 'node:fs'

const GUILD = '1322740288678002698'
const OTHER_GUILD = '1466162319833829601'
const OWNER = '111111111111111111'
const CREATOR = '222222222222222222'
const HELPER = '333333333333333333'
const ADMIN = '444444444444444444'
const STAFF = '555555555555555555'

/* --------------------------------------------------------- access matrix */

test('the server owner holds every feature and may manage staff', () => {
  const access = buildGuildAccess({
    guildId: GUILD,
    discordId: OWNER,
    ownerDiscordId: OWNER,
    creatorIds: [],
    staffFeatures: [],
  })

  assert.equal(access.isOwner, true)
  assert.equal(access.isCreator, false)
  assert.deepEqual(access.features, [...FEATURES])
  assert.equal(canUseFeature(access, 'server_setup'), true)
  assert.equal(canManageStaff(access), true)
  assert.equal(isAppointedStaff(access), false)
})

test('a creator is owner-level everywhere, without a tier or being listed', () => {
  const access = buildGuildAccess({
    guildId: OTHER_GUILD,
    discordId: CREATOR,
    ownerDiscordId: OWNER,
    creatorIds: [CREATOR],
    staffFeatures: ['war'],
  })

  assert.equal(access.isOwner, false)
  assert.equal(access.isCreator, true)
  assert.equal(access.tier, null)
  assert.deepEqual(access.features, [...FEATURES])
  assert.equal(canUseFeature(access, 'aliases'), true)
  assert.equal(canManageStaff(access), true)
})

test('Discord Manage Server is a full-feature safety net but cannot appoint staff', () => {
  const access = buildGuildAccess({
    guildId: GUILD,
    discordId: HELPER,
    ownerDiscordId: OWNER,
    creatorIds: [],
    staffFeatures: [],
    hasDiscordManage: true,
  })

  assert.equal(access.hasDiscordManage, true)
  assert.deepEqual(access.features, [...FEATURES])
  assert.equal(canManageStaff(access), false)
})

test('an appointed staff member gets exactly the ticked features', () => {
  const access = buildGuildAccess({
    guildId: GUILD,
    discordId: HELPER,
    ownerDiscordId: OWNER,
    creatorIds: [CREATOR],
    tier: 'helper',
    staffFeatures: ['war', 'maze', 'not-a-feature'],
  })

  assert.equal(access.tier, 'helper')
  assert.deepEqual(access.features, ['war', 'maze'])
  assert.equal(canUseFeature(access, 'war'), true)
  assert.equal(canUseFeature(access, 'race'), false)
  assert.equal(canManageStaff(access), false)
  assert.equal(isAppointedStaff(access), true)
})

test('an appointment overrides the Discord safety net: the ticked features win', () => {
  // guild_members.is_staff mirrors appointees too, so the permissions API cannot
  // use it to mean "Discord Administrator". Without this precedence every
  // appointment would silently receive all six features.
  const access = buildGuildAccess({
    guildId: GUILD,
    discordId: HELPER,
    ownerDiscordId: OWNER,
    creatorIds: [],
    tier: 'staff',
    staffFeatures: ['war', 'race'],
    hasDiscordManage: true,
  })

  assert.equal(access.hasDiscordManage, true)
  assert.deepEqual(access.features, ['war', 'race'])
  assert.equal(canUseFeature(access, 'war'), true)
  assert.equal(canUseFeature(access, 'server_setup'), false)
  assert.equal(canUseFeature(access, 'aliases'), false)
})

test('an Admin keeps whatever the owner ticked, even below the default set', () => {
  const access = buildGuildAccess({
    guildId: GUILD,
    discordId: ADMIN,
    ownerDiscordId: OWNER,
    creatorIds: [],
    tier: 'admin',
    staffFeatures: ['war'],
  })

  assert.deepEqual(access.features, ['war'])
  assert.equal(canUseFeature(access, 'server_setup'), false)
})

test('the approved default tick sets are the design decisions', () => {
  assert.deepEqual(defaultFeaturesFor('admin'), [...FEATURES])
  assert.deepEqual(defaultFeaturesFor('helper'), ['war', 'race', 'maze', 'aliases'])
  assert.deepEqual(defaultFeaturesFor('staff'), ['war', 'race'])
})

/* ----------------------------------------------------- feature parsing */

test('unknown and malformed feature values are dropped, order follows FEATURES', () => {
  assert.deepEqual(normalizeFeatureList(['race', 'nuke', 42, 'war', 'war', null]), ['war', 'race'])
  assert.deepEqual(normalizeFeatureList('war'), [])
  assert.deepEqual(normalizeFeatureList(null), [])
  assert.equal(parseStaffTier('admin'), 'admin')
  assert.equal(parseStaffTier('Admin'), null)
  assert.equal(parseStaffTier('boss'), null)
})

/* --------------------------------------------------------- access JSON */

test('a malformed access payload can only hide features, never grant them', () => {
  assert.equal(parseGuildAccess(null), null)
  assert.equal(parseGuildAccess('nope'), null)
  assert.equal(parseGuildAccess({ guildId: 'not-a-snowflake' }), null)

  const sneaky = parseGuildAccess({
    guildId: GUILD,
    discordId: OWNER,
    isOwner: 'true',
    isCreator: 1,
    hasDiscordManage: 'yes',
    tier: 'admin',
    features: 'server_setup',
  })
  assert.ok(sneaky)
  assert.equal(sneaky?.isOwner, false)
  assert.equal(sneaky?.isCreator, false)
  assert.equal(sneaky?.hasDiscordManage, false)
  assert.deepEqual(sneaky?.features, [])
  assert.equal(canUseFeature(sneaky, 'war'), false)
  assert.equal(canManageStaff(sneaky), false)
})

test('a valid access payload round-trips', () => {
  const access = parseGuildAccess({
    guildId: GUILD,
    discordId: HELPER,
    isOwner: false,
    isCreator: false,
    tier: 'helper',
    features: ['war', 'nonsense'],
    hasDiscordManage: true,
  })
  assert.deepEqual(access, {
    guildId: GUILD,
    discordId: HELPER,
    isOwner: false,
    isCreator: false,
    tier: 'helper',
    features: ['war'],
    hasDiscordManage: true,
  })
})

/* -------------------------------------------------- appointment input */

test('validateAppointmentInput accepts a clean appointment and trims the alias', () => {
  const result = validateAppointmentInput({
    guildId: GUILD,
    aliasName: '  Bob  ',
    tier: 'helper',
    features: ['race', 'war', 'nonsense', 'war'],
  })
  assert.deepEqual(result, {
    ok: true,
    value: { guildId: GUILD, aliasName: 'Bob', tier: 'helper', features: ['war', 'race'] },
  })
})

test('validateAppointmentInput rejects each bad field with a readable message', () => {
  const base = { guildId: GUILD, aliasName: 'Bob', tier: 'helper', features: ['war'] }

  const noGuild = validateAppointmentInput({ ...base, guildId: '' })
  assert.equal(noGuild.ok, false)
  assert.equal(noGuild.ok === false && noGuild.error, 'Missing server id.')

  const noAlias = validateAppointmentInput({ ...base, aliasName: '   ' })
  assert.equal(noAlias.ok === false && noAlias.error, 'Pick a member from the alias list.')

  const longAlias = validateAppointmentInput({ ...base, aliasName: 'x'.repeat(65) })
  assert.equal(longAlias.ok === false && longAlias.error, 'That alias is too long.')

  const badTier = validateAppointmentInput({ ...base, tier: 'boss' })
  assert.equal(badTier.ok === false && badTier.error, 'Pick a tier: Admin, Helper or Staff.')

  const noFeatures = validateAppointmentInput({ ...base, features: [] })
  assert.equal(noFeatures.ok === false && noFeatures.error, 'Tick at least one feature.')

  const junkFeatures = validateAppointmentInput({ ...base, features: ['nuke'] })
  assert.equal(junkFeatures.ok === false && junkFeatures.error, 'Tick at least one feature.')
})

/* ----------------------------------------------------- creator env var */

test('the creator env parser trims, drops junk and dedupes', () => {
  assert.deepEqual(
    parseCreatorDiscordIds(` ${OWNER} , ${CREATOR} ,nope,, ${OWNER} `),
    [OWNER, CREATOR],
  )
})

test('the creator env parser fails closed on an empty or malformed value', () => {
  assert.deepEqual(parseCreatorDiscordIds(''), [])
  assert.deepEqual(parseCreatorDiscordIds('   ,  ,'), [])
  assert.deepEqual(parseCreatorDiscordIds(undefined), [])
  assert.deepEqual(parseCreatorDiscordIds(null), [])
  assert.deepEqual(parseCreatorDiscordIds('1234'), [])
  assert.deepEqual(parseCreatorDiscordIds('abc'), [])
})

/* --------------------------------------------------------- setup fields */

test('setup no longer carries the staff role ids', () => {
  // lib/setup.ts imports runtime helpers (plans/format) that are not ESM-resolvable
  // from the test runner, so guard the removal at the source level here; the
  // behaviour itself is covered by scripts/check-setup.cjs (npm run check:setup).
  const source = readFileSync(new URL('../lib/setup.ts', import.meta.url), 'utf8')
  for (const removed of ['leader_role_id', 'colead_role_id', 'staff_role_id', 'leaderRoleId', 'coleadRoleId', 'staffRoleId']) {
    assert.equal(source.includes(removed), false, `removed role field survived: ${removed}`)
  }
  const fields = source.match(/GUILD_SETUP_FIELDS[^=]*=\s*\[([^\]]*)\]/)
  assert.ok(fields, 'GUILD_SETUP_FIELDS declaration not found')
  const names = (fields?.[1] ?? '')
    .split(',')
    .map((entry) => entry.trim().replace(/['"]/g, ''))
    .filter(Boolean)
  assert.deepEqual(names, ['maze_channel_id', 'absence_channel_id'])
})

test('the setup summary input no longer mentions role ids', () => {
  const source = readFileSync(new URL('../lib/setup.ts', import.meta.url), 'utf8')
  assert.equal(/leaderRoleId|coleadRoleId|staffRoleId/.test(source), false)
})

/* ---------------------------------------------------------- staff rows */

test('staff rows parse into the shape the dashboard uses', () => {
  assert.deepEqual(
    parseGuildStaffRow({
      id: 7,
      guild_id: GUILD,
      discord_id: HELPER,
      tier: 'helper',
      features: ['maze', 'war', 'nope'],
      appointed_by: OWNER,
      appointed_at: '2026-12-06T10:00:00.000Z',
      alias_name: '  Bob ',
    }),
    {
      id: 7,
      guildId: GUILD,
      discordId: HELPER,
      tier: 'helper',
      features: ['war', 'maze'],
      appointedBy: OWNER,
      appointedAt: '2026-12-06T10:00:00.000Z',
      aliasName: 'Bob',
    },
  )

  assert.equal(parseGuildStaffRow({ guild_id: GUILD, discord_id: HELPER, tier: 'boss' }), null)
  assert.equal(parseGuildStaffRow({ guild_id: '', discord_id: HELPER, tier: 'staff' }), null)
  assert.equal(parseGuildStaffRow(null), null)
})

test('a staff row serialised by our own staff route parses back (camelCase)', () => {
  // POST/PATCH /api/guild/staff answer with the GuildStaffMember shape, not the
  // raw PostgREST row. The browser parses that answer with this same function,
  // so a snake_case-only parser made every save report "saved, but the response
  // could not be read" and the saved list render empty.
  const routeMember: GuildStaffMember = {
    id: 12,
    guildId: GUILD,
    discordId: HELPER,
    tier: 'helper',
    features: ['war', 'maze'],
    appointedBy: OWNER,
    appointedAt: '2026-12-06T10:00:00.000Z',
    aliasName: 'fbw oofer',
  }
  assert.deepEqual(parseGuildStaffRow(routeMember), routeMember)
  assert.deepEqual(parseGuildStaffList([routeMember]).map((member) => member.discordId), [HELPER])
  // Optional fields may arrive as null in the same camelCase shape.
  const minimal = parseGuildStaffRow({
    id: 13,
    guildId: GUILD,
    discordId: STAFF,
    tier: 'staff',
    features: ['war'],
    appointedBy: null,
    appointedAt: null,
    aliasName: null,
  })
  assert.equal(minimal?.appointedBy, null)
  assert.equal(minimal?.appointedAt, null)
  assert.equal(minimal?.aliasName, null)
})

test('the staff list parser drops malformed rows', () => {
  const rows = [
    { id: 1, guild_id: GUILD, discord_id: HELPER, tier: 'staff', features: [] },
    { id: 2, guild_id: GUILD, discord_id: ADMIN, tier: 'nonsense', features: [] },
    null,
    { id: 3, guild_id: GUILD, discord_id: STAFF, tier: 'admin', features: ['war'] },
  ]
  assert.deepEqual(
    parseGuildStaffList(rows).map((member) => member.discordId),
    [HELPER, STAFF],
  )
  assert.deepEqual(parseGuildStaffList('nope'), [])
})

test('the visible staff list hides owner and creators and sorts by tier then alias', () => {
  const member = (
    discordId: string,
    tier: StaffTier,
    aliasName: string | null,
  ): GuildStaffMember => ({
    id: 1,
    guildId: GUILD,
    discordId,
    tier,
    features: [...FEATURES],
    appointedBy: OWNER,
    appointedAt: null,
    aliasName,
  })

  const members = [
    member(HELPER, 'helper', 'zed'),
    member(OWNER, 'admin', 'owner'),
    member(STAFF, 'staff', 'amy'),
    member(ADMIN, 'admin', 'alice'),
    member(CREATOR, 'admin', 'creator'),
    member('666666666666666666', 'helper', 'Bob'),
  ]

  const visible = visibleGuildStaff(members, [OWNER, CREATOR])
  assert.deepEqual(
    visible.map((entry) => entry.discordId),
    [ADMIN, '666666666666666666', HELPER, STAFF],
  )
})
