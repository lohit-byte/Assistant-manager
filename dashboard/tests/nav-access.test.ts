import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildGuildAccess, FEATURES, type GuildAccess } from '../lib/permissions.ts'
import {
  canSeeSegment,
  FEATURE_SEGMENTS,
  filterNavGroups,
  MEMBER_SEGMENTS,
  navViewer,
} from '../lib/nav-access.ts'

const GUILD = '123456789012345678'
const VIEWER = '223456789012345678'
const OWNER = '323456789012345678'
const CREATOR = '423456789012345678'

function access(input: {
  tier?: 'admin' | 'helper' | 'staff' | null
  staffFeatures?: string[]
  hasDiscordManage?: boolean
  discordId?: string
}): GuildAccess {
  return buildGuildAccess({
    guildId: GUILD,
    discordId: input.discordId ?? VIEWER,
    ownerDiscordId: OWNER,
    creatorIds: [CREATOR],
    tier: input.tier ?? null,
    staffFeatures: input.staffFeatures ?? [],
    hasDiscordManage: input.hasDiscordManage ?? false,
  })
}

const MEMBER = navViewer(access({}), [])

/* ---------------------------------------------------------- member pages */

test('a plain member sees only Overview, Settings, Billing and Help', () => {
  for (const segment of ['', '/settings', '/billing', '/help']) {
    assert.equal(canSeeSegment(segment, MEMBER), true, `${segment} should be visible`)
  }
  for (const segment of ['/war', '/absences', '/race', '/maze', '/aliases', '/setup']) {
    assert.equal(canSeeSegment(segment, MEMBER), false, `${segment} should be hidden`)
  }
})

test('the member pages are exactly the four always-visible segments', () => {
  assert.deepEqual([...MEMBER_SEGMENTS], ['', '/settings', '/billing', '/help'])
})

/* ------------------------------------------------------- feature reveals */

test('each feature reveals its own nav item', () => {
  for (const feature of FEATURES) {
    const segments = Object.entries(FEATURE_SEGMENTS)
      .filter(([, features]) => features.includes(feature))
      .map(([segment]) => segment)
    assert.ok(segments.length > 0, `no segment maps to ${feature}`)
    const viewer = navViewer(access({ tier: 'staff', staffFeatures: [feature] }), [])
    for (const segment of segments) {
      assert.equal(canSeeSegment(segment, viewer), true, `${feature} should reveal ${segment}`)
    }
  }
})

test('an appointed Admin with every feature sees every page', () => {
  const viewer = navViewer(access({ tier: 'admin', staffFeatures: [...FEATURES] }), [])
  for (const segment of Object.keys(FEATURE_SEGMENTS)) {
    assert.equal(canSeeSegment(segment, viewer), true, `${segment} should be visible`)
  }
})

test('Teams alone opens Server setup because teams live inside it', () => {
  const viewer = navViewer(access({ tier: 'staff', staffFeatures: ['teams'] }), [])
  assert.equal(canSeeSegment('/setup', viewer), true)
  assert.equal(canSeeSegment('/aliases', viewer), false)
})

test('Aliases alone does not open Server setup', () => {
  const viewer = navViewer(access({ tier: 'staff', staffFeatures: ['aliases'] }), [])
  assert.equal(canSeeSegment('/aliases', viewer), true)
  assert.equal(canSeeSegment('/setup', viewer), false)
})

/* ------------------------------------------------------------- owner tier */

test('the server owner sees everything', () => {
  const viewer = navViewer(access({ discordId: OWNER }), [])
  assert.equal(viewer.access?.isOwner, true)
  for (const segment of ['', ...Object.keys(FEATURE_SEGMENTS)]) {
    assert.equal(canSeeSegment(segment, viewer), true, `${segment} should be visible`)
  }
})

test('a platform creator sees everything', () => {
  const viewer = navViewer(access({ discordId: CREATOR }), [])
  assert.equal(viewer.access?.isCreator, true)
  for (const segment of ['', ...Object.keys(FEATURE_SEGMENTS)]) {
    assert.equal(canSeeSegment(segment, viewer), true, `${segment} should be visible`)
  }
})

test('Discord Manage Server still reveals every page', () => {
  const viewer = navViewer(access({ hasDiscordManage: true }), [])
  for (const segment of ['', ...Object.keys(FEATURE_SEGMENTS)]) {
    assert.equal(canSeeSegment(segment, viewer), true, `${segment} should be visible`)
  }
})

/* --------------------------------------------------------------- captains */

test('a captain keeps War, Absences and Race for their own team only', () => {
  const viewer = navViewer(access({}), [7])
  assert.equal(viewer.isCaptain, true)
  assert.equal(canSeeSegment('/war', viewer), true)
  assert.equal(canSeeSegment('/absences', viewer), true)
  assert.equal(canSeeSegment('/race', viewer), true)
  assert.equal(canSeeSegment('/maze', viewer), false)
  assert.equal(canSeeSegment('/aliases', viewer), false)
  assert.equal(canSeeSegment('/setup', viewer), false)
})

test('a captain without teams has no team-scoped access', () => {
  const viewer = navViewer(access({}), [])
  assert.equal(canSeeSegment('/war', viewer), false)
})

/* ------------------------------------------------------------- filtering */

test('filterNavGroups drops hidden items and empty groups but keeps order', () => {
  const groups = [
    {
      label: 'Workspace',
      items: [
        { name: 'Overview', segment: '' },
        { name: 'War', segment: '/war' },
      ],
    },
    { label: 'Manage', items: [{ name: 'Setup', segment: '/setup' }] },
    {
      label: 'Account',
      items: [
        { name: 'Settings', segment: '/settings' },
        { name: 'Billing', segment: '/billing' },
      ],
    },
  ]

  assert.deepEqual(
    filterNavGroups(groups, MEMBER).map((group) => group.label),
    ['Workspace', 'Account'],
  )
  assert.deepEqual(
    filterNavGroups(groups, MEMBER)[0].items.map((item) => item.name),
    ['Overview'],
  )

  const owner = navViewer(access({ discordId: OWNER }), [])
  assert.deepEqual(filterNavGroups(groups, owner), groups)

  const captain = navViewer(access({}), [7])
  assert.deepEqual(
    filterNavGroups(groups, captain).flatMap((group) => group.items.map((item) => item.name)),
    ['Overview', 'War', 'Settings', 'Billing'],
  )
})

test('unknown segments stay hidden and a missing access grants only member pages', () => {
  const viewer = navViewer(null, [])
  assert.equal(canSeeSegment('/war', viewer), false)
  assert.equal(canSeeSegment('/billing', viewer), true)
  assert.equal(canSeeSegment('/not-a-page', viewer), false)
})
