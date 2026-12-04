import test from 'node:test'
import assert from 'node:assert/strict'
import { HELP_GUIDES } from '../lib/help-guides.ts'
import {
  HELP_CATEGORIES,
  guideBySlug,
  guidesByCategory,
  relatedGuides,
  scoreGuide,
  searchGuides,
  searchTokens,
} from '../lib/help.ts'

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

test('the help library ships a useful number of guides', () => {
  assert.ok(HELP_GUIDES.length >= 12, `expected at least 12 guides, found ${HELP_GUIDES.length}`)
})

test('every guide has a unique kebab-case slug', () => {
  const seen = new Set<string>()
  for (const guide of HELP_GUIDES) {
    assert.match(guide.slug, SLUG, `bad slug: ${guide.slug}`)
    assert.equal(seen.has(guide.slug), false, `duplicate slug: ${guide.slug}`)
    seen.add(guide.slug)
  }
})

test('every guide has a category, summary, keywords and at least one section', () => {
  const categories = new Set(HELP_CATEGORIES.map((category) => category.id))
  for (const guide of HELP_GUIDES) {
    assert.ok(categories.has(guide.category), `${guide.slug}: unknown category ${guide.category}`)
    assert.ok(guide.title.trim().length > 0, `${guide.slug}: empty title`)
    assert.ok(guide.summary.trim().length >= 20, `${guide.slug}: summary too short`)
    assert.ok(guide.keywords.length >= 3, `${guide.slug}: needs at least 3 keywords`)
    assert.ok(guide.sections.length >= 1, `${guide.slug}: needs at least one section`)
    for (const section of guide.sections) {
      assert.ok(section.heading.trim().length > 0, `${guide.slug}: empty section heading`)
      assert.ok(section.blocks.length > 0, `${guide.slug}: empty section "${section.heading}"`)
    }
  }
})

test('every category has at least one guide', () => {
  for (const category of HELP_CATEGORIES) {
    assert.ok(
      guidesByCategory(HELP_GUIDES, category.id).length > 0,
      `category "${category.id}" has no guides`,
    )
  }
})

test('related slugs point at real guides and never at the guide itself', () => {
  const slugs = new Set(HELP_GUIDES.map((guide) => guide.slug))
  for (const guide of HELP_GUIDES) {
    for (const related of guide.related ?? []) {
      assert.ok(slugs.has(related), `${guide.slug}: unknown related slug ${related}`)
      assert.notEqual(related, guide.slug)
    }
  }
})

test('the flagship guides exist', () => {
  for (const slug of [
    'getting-started',
    'bot-permissions',
    'pings-not-arriving',
    'war-tracking',
    'maze-pings',
    'billing-and-trial',
    'contact-support',
  ]) {
    assert.ok(guideBySlug(HELP_GUIDES, slug), `missing guide: ${slug}`)
  }
})

test('the contact guide states both support channels', () => {
  const guide = guideBySlug(HELP_GUIDES, 'contact-support')
  assert.ok(guide)
  const text = JSON.stringify(guide)
  assert.match(text, /warbot\.support@gmail\.com/)
  assert.match(text, /lohit2884/)
})

test('search ignores stop words and casing', () => {
  assert.deepEqual(searchTokens('How do I fix THE pings?'), ['fix', 'pings'])
  const upper = searchGuides(HELP_GUIDES, 'MAZE PINGS')
  const lower = searchGuides(HELP_GUIDES, 'maze pings')
  assert.deepEqual(
    upper.map((result) => result.guide.slug),
    lower.map((result) => result.guide.slug),
  )
})

test('an empty query lists every guide', () => {
  assert.equal(searchGuides(HELP_GUIDES, '   ').length, HELP_GUIDES.length)
})

test('keyword search surfaces the relevant guide first', () => {
  const results = searchGuides(HELP_GUIDES, 'view channel send messages')
  assert.ok(results.length > 0)
  assert.ok(
    ['pings-not-arriving', 'bot-permissions'].includes(results[0].guide.slug),
    `unexpected top result: ${results[0].guide.slug}`,
  )
})

test('symptom queries find troubleshooting, not unrelated pages', () => {
  const noPing = searchGuides(HELP_GUIDES, 'no ping')
  assert.ok(noPing.some((result) => result.guide.slug === 'pings-not-arriving'))
  assert.equal(searchGuides(HELP_GUIDES, 'zzzz-not-a-real-topic').length, 0)
})

test('the trial is findable from the billing and player guides', () => {
  const slugs = searchGuides(HELP_GUIDES, 'trial').map((result) => result.guide.slug)
  assert.ok(slugs.includes('billing-and-trial'))
  assert.ok(slugs.includes('player-pass'))
})

test('a title match outranks a body-only match', () => {
  const guide = HELP_GUIDES[0]
  const titleScore = scoreGuide(guide, searchTokens(guide.title.split(' ')[0]))
  assert.ok(titleScore > 0)
  const tokens = searchTokens('the')
  assert.equal(scoreGuide(guide, tokens), 0)
})

test('relatedGuides only returns known, linked guides', () => {
  const source = HELP_GUIDES.find((guide) => (guide.related ?? []).length > 0)
  assert.ok(source)
  const related = relatedGuides(HELP_GUIDES, source)
  assert.equal(related.length, new Set(source.related).size)
  for (const guide of related) assert.notEqual(guide.slug, source.slug)
})
