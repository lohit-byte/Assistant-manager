/**
 * Help & guides library — schema, categories and search.
 *
 * The guide copy lives in ./help-guides. Keep this file free of React and of any
 * browser-only code so the search can be unit-tested with `node --test`.
 */

export type HelpCategoryId =
  | 'start'
  | 'permissions'
  | 'war'
  | 'race'
  | 'maze'
  | 'player-pass'
  | 'dashboard'
  | 'billing'
  | 'support'

export interface HelpCategory {
  id: HelpCategoryId
  label: string
  /** One line shown under the category name on the help home. */
  blurb: string
}

export const HELP_CATEGORIES: HelpCategory[] = [
  { id: 'start', label: 'Getting started', blurb: 'Invite the bot, sign in and run a first setup.' },
  {
    id: 'permissions',
    label: 'Permissions & troubleshooting',
    blurb: 'Why a ping, command or channel is not working, and how to fix it.',
  },
  { id: 'war', label: 'War', blurb: 'War clock, attack reports, missing lists, attendance and warnings.' },
  { id: 'race', label: 'Race', blurb: 'Race nodes, DYP / OFA targets and pending-player pings.' },
  { id: 'maze', label: 'Maze Island', blurb: 'Discount windows, scheduled pings and alert preferences.' },
  { id: 'player-pass', label: 'Player Pass', blurb: 'Trial, pass, island plans and DM alerts.' },
  { id: 'dashboard', label: 'Dashboard', blurb: 'Every page in the server dashboard and what it does.' },
  { id: 'billing', label: 'Billing & plans', blurb: 'Trial days, prices, payment methods and expired plans.' },
  {
    id: 'support',
    label: 'Contact & support',
    blurb: 'Reach a human, and what to include so we can fix it fast.',
  },
]

export function categoryById(id: HelpCategoryId): HelpCategory {
  return HELP_CATEGORIES.find((category) => category.id === id) ?? HELP_CATEGORIES[0]
}

export type HelpNoteTone = 'info' | 'tip' | 'warning'

export type HelpBlock =
  | { kind: 'text'; text: string }
  | { kind: 'list'; items: string[]; ordered?: boolean }
  | { kind: 'commands'; items: HelpCommand[] }
  | { kind: 'note'; tone?: HelpNoteTone; title?: string; text: string }

export interface HelpCommand {
  /** Exact thing to type, e.g. `!war missing list`. */
  syntax: string
  description: string
  /** Who can run it; omitted means everyone. */
  audience?: 'everyone' | 'staff' | 'captain' | 'operator'
}

export interface HelpSection {
  heading: string
  blocks: HelpBlock[]
}

export interface HelpLink {
  label: string
  href: string
  /** Opens in a new tab and is marked as external. */
  external?: boolean
}

export interface HelpGuide {
  /** URL segment: /help/<slug>. Lower-case kebab-case, unique. */
  slug: string
  title: string
  category: HelpCategoryId
  /** One or two sentences shown on the card and under the page title. */
  summary: string
  /** Words someone might search for that do not appear in the copy. */
  keywords: string[]
  sections: HelpSection[]
  /** Slugs of guides to link at the bottom. */
  related?: string[]
  links?: HelpLink[]
  /** ISO date of the last content review. */
  updated?: string
}

/* ------------------------------------------------------------------ search -- */

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'but', 'by', 'can', 'do', 'does', 'for',
  'from', 'how', 'i', 'if', 'in', 'is', 'it', 'me', 'my', 'no', 'not', 'of', 'on',
  'or', 'so', 'that', 'the', 'then', 'there', 'this', 'to', 'was', 'what', 'when',
  'where', 'which', 'why', 'with', 'you', 'your',
])

function normalize(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9%]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function searchTokens(query: string): string[] {
  return normalize(query)
    .split(' ')
    .filter((token) => token.length > 1 || token === '%')
    .filter((token) => !STOP_WORDS.has(token))
}

/** Every searchable field of a guide, weighted. Kept exported so tests can inspect it. */
export function guideSearchFields(guide: HelpGuide): Array<{ text: string; weight: number }> {
  const fields: Array<{ text: string; weight: number }> = [
    { text: guide.title, weight: 9 },
    { text: guide.keywords.join(' '), weight: 7 },
    { text: guide.summary, weight: 5 },
    { text: guide.slug.replace(/-/g, ' '), weight: 4 },
  ]

  for (const section of guide.sections) {
    fields.push({ text: section.heading, weight: 4 })
    for (const block of section.blocks) {
      if (block.kind === 'text' || block.kind === 'note') {
        fields.push({ text: block.text, weight: 2 })
        if (block.kind === 'note' && block.title) fields.push({ text: block.title, weight: 3 })
      } else if (block.kind === 'list') {
        fields.push({ text: block.items.join(' '), weight: 2 })
      } else {
        for (const command of block.items) {
          fields.push({ text: command.syntax + ' ' + command.description, weight: 3 })
        }
      }
    }
  }

  return fields
}

function countMatches(haystack: string, token: string): number {
  if (!token) return 0
  let count = 0
  let index = haystack.indexOf(token)
  while (index !== -1 && count < 4) {
    count += 1
    index = haystack.indexOf(token, index + token.length)
  }
  return count
}

/**
 * Score a guide against a query. Returns 0 when it should not be shown: every
 * token must be found somewhere (search is AND, which keeps long symptom
 * queries precise), and at least one token must match the title, summary or
 * keywords so generic words do not pull in unrelated guides.
 */
export function scoreGuide(guide: HelpGuide, tokens: string[]): number {
  if (tokens.length === 0) return 0

  const fields = guideSearchFields(guide).map((field) => ({
    ...field,
    text: normalize(field.text),
  }))
  const title = normalize(guide.title)
  const summary = normalize(guide.summary)
  const keywords = normalize(guide.keywords.join(' '))
  const everything = fields.map((field) => field.text).join(' ')

  let score = 0
  let strongMatches = 0

  for (const token of tokens) {
    if (!everything.includes(token)) return 0

    const titleMatches = countMatches(title, token)
    const keywordMatches = countMatches(keywords, token)
    const summaryMatches = countMatches(summary, token)
    if (titleMatches + keywordMatches + summaryMatches > 0) strongMatches += 1

    score += titleMatches * 30 + keywordMatches * 20 + summaryMatches * 12

    for (const field of fields) {
      const hits = countMatches(field.text, token)
      if (hits) score += hits * field.weight
    }
  }

  if (strongMatches === 0) return 0
  // Reward guides that match every token, and phrase hits in the title.
  if (strongMatches === tokens.length) score += 40
  if (tokens.length > 1 && title.includes(tokens.join(' '))) score += 60
  if (title.startsWith(tokens[0])) score += 25
  return score
}

export interface HelpSearchResult {
  guide: HelpGuide
  score: number
}

/** Ranked guides for a query, best first. An empty query lists every guide alphabetically. */
export function searchGuides(guides: HelpGuide[], query: string): HelpSearchResult[] {
  const tokens = searchTokens(query)
  if (tokens.length === 0) {
    return [...guides]
      .sort((a, b) => a.title.localeCompare(b.title))
      .map((guide) => ({ guide, score: 0 }))
  }

  return guides
    .map((guide) => ({ guide, score: scoreGuide(guide, tokens) }))
    .filter((result) => result.score > 0)
    .sort((a, b) => b.score - a.score || a.guide.title.localeCompare(b.guide.title))
}

export function guidesByCategory(guides: HelpGuide[], category: HelpCategoryId): HelpGuide[] {
  return guides.filter((guide) => guide.category === category)
}

export function guideBySlug(guides: HelpGuide[], slug: string): HelpGuide | undefined {
  return guides.find((guide) => guide.slug === slug)
}

/** The guides linked from a guide's "Related" block, ignoring missing/self references. */
export function relatedGuides(guides: HelpGuide[], guide: HelpGuide): HelpGuide[] {
  const wanted = new Set(guide.related ?? [])
  return guides.filter((candidate) => candidate.slug !== guide.slug && wanted.has(candidate.slug))
}
