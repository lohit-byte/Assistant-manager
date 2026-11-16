# Progressive Islands — dashboard page & database conventions (recon)

**Task:** shared task `task-3` · **Date:** 2026-11-11 · **Scope:** dashboard + database only (bot is another teammate's task)
**Repo state:** `/root/work/am-main` @ `246d48e` ("Remove the 3D war table experiment"), working tree clean except this file.
**Method:** read-only source inspection + repo graph orientation. Every claim below cites `file:line`; commands that were actually executed are marked ✅ with their result in §6.

> New game mode is greenfield: a case-insensitive grep for `progressive|island` finds **only** the existing Maze Island copy (`bot/cogs/maze.py:184`, `dashboard/lib/marketing.ts:14`) — no `progressive_*` table, type, route or nav entry exists yet.

---

## 0. TL;DR — the 8 files a Progressive Islands page touches

| # | File | Change |
|---|------|--------|
| 1 | `shared/schema.sql` | new `CREATE TABLE` block (fresh install) + idempotent block in the "MIGRATIONS for existing databases" section (`shared/schema.sql:149-331`) |
| 2 | `shared/migrations/2026-11-11-progressive-islands.sql` | new standalone, re-runnable, dated migration (pattern: `shared/migrations/2026-11-11-guild-roles-and-channels.sql:1-25`) |
| 3 | `dashboard/lib/types.ts` | row interfaces (`types.ts:1`, `74-85`) |
| 4 | `dashboard/lib/data.ts` | `getProgressive…` / `saveProgressive…` helpers (patterns: `data.ts:152-203`) |
| 5 | `dashboard/lib/constants.ts` | discount windows / node metadata (pattern: `MAZE_SCHEDULES` `constants.ts:32-49`) + optional optimiser constants |
| 6 | `dashboard/app/dashboard/[guildId]/progressive/page.tsx` | new client page (pattern: `maze/page.tsx`, `race/page.tsx`) |
| 7 | `dashboard/components/guild-shell.tsx` | nav entry in `NAV_GROUPS` (`guild-shell.tsx:77-121`) + visibility sets if needed (`:125`, `:129`) |
| 8 | optional `dashboard/lib/progressive.ts` + `dashboard/scripts/check-progressive.cjs` + `package.json` script | pure optimiser logic + offline check (pattern: `lib/setup.ts`, `scripts/check-setup.cjs`) |

Optional 9th: `dashboard/app/dashboard/[guildId]/page.tsx` (Overview snapshot cards, `:183-233`) and `README.md` features/deploy sections (`README.md:27-42`, `:111-123`).

---

## 1. Page conventions

### 1.1 Every guild-scoped page is a client component

- All seven guild pages start with `'use client'`: `maze/page.tsx:1`, `race/page.tsx:1`, `war/page.tsx:1`, `aliases/page.tsx:1`, `setup/page.tsx:1`, `settings/page.tsx:1`, `billing/page.tsx:1`.
- Server components are used **only** for auth-gate redirects: `app/page.tsx:1-15` (redirect signed-in users to `/dashboard`), `app/dashboard/page.tsx:1-25` (server picker; `export const dynamic = 'force-dynamic'` at `:5`). Both read Supabase with the **server** client (`lib/supabase/server.ts:6-30`, cookie-based).
- The guild layout is a thin server component; it does **not** render subnav and passes only `guildId`:

```tsx
// dashboard/app/dashboard/[guildId]/layout.tsx:1-15
import GuildShell from '@/components/guild-shell'
export default function DashboardLayout({ children, params }: { children: React.ReactNode; params: { guildId: string } }) {
  return <GuildShell key={params.guildId} guildId={params.guildId}>{children}</GuildShell>
}
```

  The `key={params.guildId}` forces a full remount of the shell (and therefore of every page's `useGuild()`) when the guild changes (`layout.tsx:11`).
- Event pages do **not** receive props. They read guild state from React context:

```tsx
// dashboard/app/dashboard/[guildId]/maze/page.tsx:73
const { guildId, isStaff, readOnly } = useGuild()
```

  Context type + hook: `components/guild-shell.tsx:49-75` (`guildId`, `guild`, `isStaff`, `readOnly`, `teams`, `captainTeamIds`, `canManageChannel`, `refresh`).
- Route params are only read directly where the page needs the guild before the shell context (server picker). `billing/page.tsx:3` is the one page that uses `useParams()` in addition to context. A new event page should use **only** `useGuild()`.

### 1.2 Auth / permission gating chain (inherited automatically by a new page)

1. `middleware.ts` refreshes the Supabase session and redirects unauthenticated `/dashboard*` requests to `/` — matcher at `middleware.ts:40-42`, gate at `middleware.ts:30-35`.
2. `GuildShell.load()` then establishes identity/role (`components/guild-shell.tsx:176-336`):
   - no session → `router.replace('/')` (`:185-193`);
   - guild row missing → "Bot not added" error screen (`:204-212`);
   - `listTeams` / `listTeamCaptains` failures are swallowed so a pre-migration DB still opens (`:217-245`);
   - Discord `Manage Server`/`Administrator` → `isStaff=true` (`:297-303`, `canManageGuild` import `:40`);
   - captain rows → `isCaptain` and per-channel rights (`:246-247`, `canManageChannel` `:437-449`);
   - premium server + alias row → `readOnly=true` (`:257-262`, `:310-313`);
   - otherwise "Access denied" (`:315-319`).
3. Page-level gate: return `<StaffOnlyPanel area="…" />` instead of the page body.
   - `maze/page.tsx:163-165` — `if (!isStaff && !readOnly) return <StaffOnlyPanel area="Maze scheduling" />` (staff manage, read-only alias members may view).
   - `aliases/page.tsx:28`, `billing/page.tsx:32`, `setup/page.tsx:27` — plain `if (!isStaff)`.
   - `race/page.tsx:46-53` — no page gate; per-channel write gate `canManageChannel(channelId)`, used at `race/page.tsx:314` to hide the automation card.
   - Component: `components/staff-only.tsx:11-32`.
4. **Premium/trial is not a per-page paywall.** `guild.premium_status` drives display only: `PLAN_META` (`constants.ts:56-75`), shell plan badge (`guild-shell.tsx:486`, `:699-701`), trial/upsell card (`:621-637`), Overview plan stat + trial progress (`[guildId]/page.tsx:184-199`), Settings plan summary (`settings/page.tsx:79-89`). There is no `premium_status === 'expired'` block on any page; the bot enforces plans, the dashboard only reports (`README.md:124-130`). A new event page therefore **works on expired plans unless we add an explicit gate** (§7 #3).

### 1.3 Page skeleton actually used (`maze/page.tsx`)

| Concern | Citation | Notes |
|---|---|---|
| Draft/form state type | `maze/page.tsx:27-35` | local `Draft` interface, all strings for inputs |
| Defaults | `:37-50` | `defaultDraft()` seeds `datetime-local` values via `toDateTimeLocal` |
| Row → draft | `:52-70` | `draftFromRow(row)` normalises DB nulls/enums |
| Load | `:82-93` | `load('initial' \| 'refresh')`, `useCallback([guildId])`, `useEffect` at `:93`, catch → inline `Alert` |
| Derived values | `:95-100` | `useMemo(discountMoments…)`, `nextDiscount` |
| Save | `:120-146` | client validation first (`:123-128`), `setBusy('save')`, data fn, **refetch** `:138`, `toast.success` `:139-142`, catch → red `Alert` |
| Delete | `:148-161` | `window.confirm` then data fn, reset draft, toast |
| Staff gate | `:163-165` | before the loading branch |
| Loading branch | `:167` | `<PageHeader title="Maze" /><Spinner label="Loading…" />` |
| Header + actions | `:171-181` | `eyebrow`, `title`, `description`, `actions` = Refresh / Delete buttons |
| Error banner | `:183` | `<Alert tone="red" className="mb-6" onDismiss…>` |
| Layout grid | `:185` | `grid gap-6 xl:grid-cols-[0.95fr_1.05fr]` |
| Card + header + body | `:186-188` | `Card`, `CardHeader(title, description, icon)`, `CardBody className="space-y-5"` |
| Fields | `:189-233` | `Field(label, hint)` + `TextInput`, `Select`, `Toggle` |
| Empty state | `:267-268` | `<EmptyState icon title description />` |
| read-only handling | `:192`, `:201`, `:218`, `:222`, `:236`, `:248-260` | `disabled={readOnly}`, delete hidden, copy changes, save block replaced by explanation |

### 1.4 Race page differences (`race/page.tsx`)

- Keyed by **channel**, not guild. Channel comes from query string: `const channelId = searchParams.get('channel')` (`:51`); write gate `canManage(channelId)` (`:53`); available channels loaded straight from `race_state` and the URL is redirected to the first one (`:71-83`); channel switcher rendered inside `PageHeader.actions` (`:246-253`).
- Loads several resources in parallel in one effect (`:85-114`) and **polls every 15 s** (`:116-119`), showing "Auto-refreshes every 15 seconds / Updated {time}" (`:414-418`).
- Empty state instead of a hard gate when there is no channel/row (`:226-227`).
- Two blocks bypass `lib/data.ts` and query Supabase inline: `race_sheets` list (`:94`) and upload upsert (`:172-176`). This is tolerated for page-specific JSONB work; `lib/data.ts` is still the default home for reusable helpers.
- Writes are gated by `canManage` around the automation card (`:314-377`), while the read-only live board stays visible.
- Upload validation lives in the pure helper `lib/node-sheet.ts:27-65` (mirrors `bot/node_sheet.py`), which is what makes it testable offline (§6).

---

## 2. Nav registration

### 2.1 There are TWO nav definitions — only one is live

- `dashboard/lib/constants.ts:80-87` exports `NAV_ITEMS`, but **nothing renders it** (grep for `NAV_ITEMS` across `dashboard/` matches only its own definition). Treat it as dead data; do not add the page only there.
- The live sidebar is `NAV_GROUPS` inside `components/guild-shell.tsx:77-121`:

```ts
// components/guild-shell.tsx:77-121 (abridged)
const NAV_GROUPS = [
  { label: 'Workspace', items: [{ name: 'Overview', segment: '', icon: LayoutDashboard, hint: '…' }] },
  { label: 'Events', items: [
      { name: 'War',   segment: '/war',   icon: Swords, hint: '…' },
      { name: 'Race',  segment: '/race',  icon: Trophy, hint: '…' },
      { name: 'Maze',  segment: '/maze',  icon: Map,    hint: '…' },
  ]},
  { label: 'Manage',  items: [ … '/setup', '/aliases' … ] },
  { label: 'Account', items: [ … '/settings', '/billing' … ] },
]
```

**Step 1:** add `{ name: 'Progressive Islands', segment: '/progressive', icon: <LucideIcon>, hint: '…' }` to the `Events` group after Maze (`guild-shell.tsx:94`). Icons are imported from `lucide-react` at `:15-38` (e.g. `Layers`, `Gem`, `MapPinned`).

**Step 2:** decide visibility. The nav is filtered per role (`guild-shell.tsx:496-507`):

- staff (`isStaff`) → all groups unfiltered (`:498-499`);
- captain → only segments in `CAPTAIN_SEGMENTS = new Set(['', '/war', '/race', '/settings'])` (`:129`);
- other authenticated viewers (read-only alias members) → every segment **not** in `STAFF_ONLY_SEGMENTS = new Set(['/aliases', '/billing', '/setup'])` (`:125`), i.e. they *do* see `/maze`.

  So: a new event page is visible to read-only members by default; add `/progressive` to `STAFF_ONLY_SEGMENTS` (`:125`) for staff-only, or to `CAPTAIN_SEGMENTS` (`:129`) if captains may use it.

**Step 3 (free):** active state, breadcrumb and mobile title are derived from `pathname`/`guildId` automatically: `activeItem` (`:492-494`), active link tick/icon (`:587-611`), desktop breadcrumb (`:682-688`), mobile header (`:722-727`). Href is built as `/dashboard/${guildId}${item.segment}` (`:588`).

### 2.2 Layout/subnav

`app/dashboard/[guildId]/layout.tsx:1-15` adds **no** tab strip or subnav — the sidebar is the only navigation. Do not expect a nested progressive subnav to exist; the established pattern for a multi-view event is internal tabs/`?channel=` selection inside the page (race: `race/page.tsx:246-253`) or side-by-side cards (maze: `maze/page.tsx:185`).

### 2.3 Mobile behaviour (already solved by the shell — no work per page)

- Sidebar drawer: `fixed … w-[268px] … -translate-x-full` / `translate-x-0` (`guild-shell.tsx:523-528`); overlay `:514-521`; desktop pin at `lg` (`:526`), body scroll lock + focus trap + Escape (`:350-388`), `inert` when closed (`:350-352`), auto-close on pathname change (`:338-340`), hamburger header (`:713-721`), breakpoint from `matchMedia('(min-width: 1024px)')` (`:342-348`).
- Content area: `lg:pl-[268px]` (`:679`), `main` = `mx-auto max-w-7xl px-4 py-7 sm:px-6 lg:px-10 lg:py-9` (`:731`).
- Role banners render above `{children}`: read-only (`:732-744`), captain (`:745-758`). A new page inherits them.

---

## 3. Data-layer cookbook

### 3.1 Shape of `lib/data.ts`

- It is a **plain client-agnostic module**: no `'use client'`, no React, no Supabase client creation — every function takes `SupabaseClient` as its first argument and returns domain types (`data.ts:1-16`). Imported by client pages, which create the browser client themselves (`lib/supabase/client.ts:7-16`, a memoised `createBrowserClient` using `NEXT_PUBLIC_SUPABASE_URL`/`NEXT_PUBLIC_SUPABASE_ANON_KEY` and `safeFetch`).
- **There are no server actions and no revalidation.** Grep for `'use server'`, `revalidatePath`, `revalidateTag` over `dashboard/` returns nothing; the only route handlers are billing webhooks (`app/api/cashfree…`, `app/api/paddle…`). "Refresh" means re-running the load function in the browser: `maze/page.tsx:138` refetches after save; `race/page.tsx:116-119` polls.
- Caching: none in the data layer. Server pages opt out with `export const dynamic = 'force-dynamic'` (`app/page.tsx:5`, `app/dashboard/page.tsx:5`); the `next build` route table marks every `/dashboard/[guildId]/*` page as `ƒ` (dynamic) — there is no ISR/cache to invalidate.

### 3.2 Helpers and patterns to copy

| Pattern | Citation |
|---|---|
| `throwIfError(error, context)` → throws `"<context>: <message>"` | `data.ts:18-20` |
| Discord snowflake cleanup (`trim`, empty → `null`) | `data.ts:22-26` |
| Single row read: `.select('*').eq(k,v).limit(1).maybeSingle()` + `as Type \| null` | `getGuild` `data.ts:30-40`; `getMazeSchedule` `:152-165`; `getRaceState` `:122-135` |
| List read: `.order(…).select('*')` → `[]` fallback | `listAliases` `:233-242`; `listTeams` `:422-431` |
| Upsert by natural key: `{ onConflict: 'guild_id' }` / `'channel_id'` / `'guild_id,name'` | `saveMazeSchedule` `:180-193`; `saveRaceState` `:143-146`; `race_sheets` `race/page.tsx:173-176` |
| Delete by key | `deleteMazeSchedule` `:197-203`; `deleteWarning` `:808-819` |
| Errors that must not break the page → return default, don't throw | `isAliasMember` `:228-230`; `listCaptainTeams` `:586`, `:601` |
| Parallel/tolerant aggregate (`Promise.allSettled`) | `getTeamsOverview` `:682-704`; `getGuildSummary` `:845-859` |
| Friendly Postgres error mapping (`23505` unique violation) | `:373-401` |
| Domain defaults when the row is absent | `getWarSettings` `:57-63` |

Typed-row conventions: `lib/types.ts` is hand-written and mirrors snake_case columns exactly; `Id = string \| number` (`types.ts:1`) because Supabase bigints can come back either way (`safeFetch` turns 16+ digit JSON numbers into strings — `lib/supabase/safe-fetch.ts:1-18`). Nullable DB columns are `| null` in types (`MazeSchedule` `types.ts:74-85`, `RaceState` `:49-69`). No codegen, no `Database` generic.

### 3.3 Complete maze flow, end-to-end

```
bot writes/reads  maze_schedules            shared/schema.sql:126-138 ; bot/cogs/maze.py:81,162,219,486
        │
getMazeSchedule(supabase, guildId)          dashboard/lib/data.ts:152-165
        │  .from('maze_schedules').select('*').eq('guild_id', guildId).limit(1).maybeSingle()
        ▼
MazePage.load() → getMazeSchedule(createClient(), guildId)
        │  dashboard/app/dashboard/[guildId]/maze/page.tsx:82-93
        │  createClient() = browser anon-key client  lib/supabase/client.ts:7-16
        ▼
setExisting(row); setDraft(draftFromRow(row))  maze/page.tsx:86-87, 52-70
        │
user edits Draft (local state)              maze/page.tsx:102-118, 189-237
        ▼
saveMazeSchedule(supabase, guildId, values) dashboard/lib/data.ts:167-195
        │  .from('maze_schedules').upsert({…}, { onConflict: 'guild_id' })
        │  ping_role_id nulled unless ping_mention === 'role'   data.ts:189-190
        ▼
refetch getMazeSchedule                      maze/page.tsx:138
toast.success('Maze schedule saved.', …)     maze/page.tsx:139-142
        ▼
bot sees the row on its next poll            bot/cogs/maze.py:81
```

Delete is the same minus upsert: `deleteMazeSchedule` `data.ts:197-203`, called at `maze/page.tsx:152`.

### 3.4 Race flow differences

`getRaceState`/`saveRaceState` are keyed by **`channel_id`** (PK) with `guild_id` stored alongside (`data.ts:122-148`, `schema.sql:82-83`); `saveRaceState` merges a partial patch (`data.ts:141`, `:143-145`), which is how the page saves one control at a time (`race/page.tsx:139`, `:208`, `:215`). Additional page-specific tables (`race_sheets`) are queried inline, and validation is a pure helper (`lib/node-sheet.ts:27-65`).

### 3.5 Skeleton for a new event (copy-ready)

```ts
// dashboard/lib/types.ts — add (mirror columns 1:1; see types.ts:74-85 for style)
export interface ProgressiveEvent {
  id: Id
  guild_id: Id
  event_start: string | null          // timestamptz → ISO string
  event_end: string | null
  island: string | null               // e.g. 'volcanic'
  discount_schedule: unknown | null   // jsonb, optional override of the default windows
  gem_budget: number | null
  is_active: boolean | null
}
export interface ProgressiveNode {
  id: Id
  guild_id: Id
  event_id: Id
  lap: number
  node: number
  item_cost: number | null
  gem_cost: number | null
  reward: string | null
}
export interface ProgressivePlan {
  id: Id
  guild_id: Id
  event_id: Id
  name: string
  strategy: Record<string, number> | null   // jsonb; e.g. { "3.2": 2 } gems per node
  total_gems: number | null
  created_at: string | null
}
```

```ts
// dashboard/lib/data.ts — append a new section header like line 150 / 205
export async function getProgressiveEvent(
  supabase: SupabaseClient,
  guildId: string,
): Promise<ProgressiveEvent | null> {
  const { data, error } = await supabase
    .from('progressive_events')
    .select('*')
    .eq('guild_id', guildId)
    .limit(1)
    .maybeSingle()

  throwIfError(error, 'Could not load the Progressive Islands event')
  return (data as ProgressiveEvent | null) ?? null
}

export async function listProgressiveNodes(
  supabase: SupabaseClient,
  eventId: string | number,
): Promise<ProgressiveNode[]> {
  const { data, error } = await supabase
    .from('progressive_nodes')
    .select('*')
    .eq('event_id', eventId)
    .order('lap', { ascending: true })
    .order('node', { ascending: true })

  throwIfError(error, 'Could not load Progressive Islands nodes')
  return (data as ProgressiveNode[] | null) ?? []
}

/** Upsert the one event per guild. Mirrors saveMazeSchedule (data.ts:167-195). */
export async function saveProgressiveEvent(
  supabase: SupabaseClient,
  guildId: string,
  values: Pick<ProgressiveEvent, 'event_start' | 'event_end' | 'island' | 'gem_budget'>,
): Promise<void> {
  const { error } = await supabase.from('progressive_events').upsert(
    { guild_id: guildId, ...values },
    { onConflict: 'guild_id' },
  )
  throwIfError(error, 'Could not save the Progressive Islands event')
}
```

```tsx
// dashboard/app/dashboard/[guildId]/progressive/page.tsx
'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Gem, RefreshCw, Save, Trash2 } from 'lucide-react'
import { useGuild } from '@/components/guild-shell'
import { StaffOnlyPanel } from '@/components/staff-only'
import { Alert, Button, Card, CardBody, CardHeader, EmptyState, Field, PageHeader, Spinner, Stat, TextInput, Toggle } from '@/components/ui'
import { getProgressiveEvent, listProgressiveNodes, saveProgressiveEvent } from '@/lib/data'
import { createClient } from '@/lib/supabase/client'
import { formatDateTime, fromDateTimeLocal, toDateTimeLocal } from '@/lib/format'
import { useNow } from '@/lib/hooks'
import { useToast } from '@/lib/toast'
import type { ProgressiveEvent, ProgressiveNode } from '@/lib/types'

export default function ProgressivePage() {
  const { guildId, isStaff, readOnly } = useGuild()
  const toast = useToast()
  const now = useNow(30_000)
  const [draft, setDraft] = useState<{ event_start: string; event_end: string; gem_budget: string }>({ event_start: '', event_end: '', gem_budget: '' })
  const [existing, setExisting] = useState<ProgressiveEvent | null>(null)
  const [nodes, setNodes] = useState<ProgressiveNode[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<{ tone: 'red' | 'amber'; text: string } | null>(null)

  const load = useCallback(async (mode: 'initial' | 'refresh' = 'initial') => {
    if (mode === 'initial') setLoading(true)
    try {
      const supabase = createClient()
      const row = await getProgressiveEvent(supabase, guildId)
      const nodes = row ? await listProgressiveNodes(supabase, row.id) : []
      setExisting(row)
      setNodes(nodes)
      setDraft({
        event_start: row?.event_start ? toDateTimeLocal(row.event_start) : '',
        event_end: row?.event_end ? toDateTimeLocal(row.event_end) : '',
        gem_budget: row?.gem_budget != null ? String(row.gem_budget) : '',
      })
    } catch {
      setFeedback({ tone: 'red', text: 'Could not load Progressive Islands.' })
    } finally { setLoading(false) }
  }, [guildId])

  useEffect(() => { void load() }, [load])

  const save = async () => {
    const isoStart = fromDateTimeLocal(draft.event_start)
    const isoEnd = fromDateTimeLocal(draft.event_end)
    if (!isoStart || !isoEnd) return setFeedback({ tone: 'red', text: 'Choose a valid start and end time.' })
    setBusy('save'); setFeedback(null)
    try {
      await saveProgressiveEvent(createClient(), guildId, {
        event_start: isoStart, event_end: isoEnd, island: null,
        gem_budget: Number(draft.gem_budget) || 0,
      })
      await load('refresh')
      toast.success('Progressive Islands event saved.', 'The optimiser reads this window and budget.')
    } catch { setFeedback({ tone: 'red', text: 'Could not save the event.' }) } finally { setBusy(null) }
  }

  if (!isStaff && !readOnly) return <StaffOnlyPanel area="Progressive Islands" />
  if (loading) return <div><PageHeader title="Progressive Islands" /><Spinner label="Loading…" /></div>

  return (
    <div>
      <PageHeader
        eyebrow="Progressive Islands"
        title="Progressive Islands"
        description="Set the event window and gem budget. The optimiser recommends the cheapest strategy from this page."
        actions={<Button variant="secondary" onClick={() => load('refresh')}><RefreshCw className="h-4 w-4" /> Refresh</Button>}
      />
      {feedback && <Alert tone={feedback.tone} className="mb-6" onDismiss={() => setFeedback(null)}>{feedback.text}</Alert>}
      <div className="grid gap-6 xl:grid-cols-[1fr_1fr]">
        <Card>
          <CardHeader title="Event" description="Window and budget." icon={<Gem className="h-5 w-5" />} />
          <CardBody className="space-y-5">
            <Field label="Event start" hint="Your local timezone.">
              <TextInput type="datetime-local" value={draft.event_start} disabled={readOnly} onChange={(e) => setDraft((c) => ({ ...c, event_start: e.target.value }))} />
            </Field>
            <Field label="Event end" hint="Discount windows count back from this moment.">
              <TextInput type="datetime-local" value={draft.event_end} disabled={readOnly} onChange={(e) => setDraft((c) => ({ ...c, event_end: e.target.value }))} />
            </Field>
            <Field label="Gem budget" hint="Gems you are willing to spend on this event.">
              <TextInput type="number" value={draft.gem_budget} disabled={readOnly} onChange={(e) => setDraft((c) => ({ ...c, gem_budget: e.target.value }))} />
            </Field>
            {readOnly ? <p className="text-xs text-slate-500">Only staff can change this event.</p>
              : <Button onClick={save} loading={busy === 'save'} className="w-full"><Save className="h-4 w-4" /> Save event</Button>}
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Optimiser" description="Cheapest gem strategy." icon={<Gem className="h-5 w-5" />} />
          <CardBody>
            {!existing ? <EmptyState icon={<Gem className="h-7 w-7" />} title="No event yet" description="Save a window to compute a plan." />
              : <Stat label="Window" value={formatDateTime(existing.event_end)} hint={`Budget ${existing.gem_budget ?? 0} gems · ${nodes.length} nodes`} />}
          </CardBody>
        </Card>
      </div>
      <p className="mt-6 text-xs text-slate-600">Updated {now.toLocaleTimeString()}</p>
    </div>
  )
}
```

### 3.6 If a server action is ever needed

No precedent exists. If the plan wants writes behind a server boundary (e.g. to use the service-role key and tighten RLS), the existing precedent is a **route handler**, not a server action: `app/api/cashfree/create-order/route.ts`, `app/api/paddle/webhook/route.ts`, with the cookie server client `lib/supabase/server.ts:6-30`. Otherwise stay with the client + anon-key + RLS pattern so the new page behaves exactly like Maze/Race.

---

## 4. Design-system primitives inventory

### 4.1 Tokens & rules

- All colours resolve through CSS variables (`dashboard/app/globals.css:14-102` dark, `:105-185` light `[data-theme='light']`), mapped into Tailwind (`dashboard/tailwind.config.ts:17` token helper, `:20-27` content globs incl. `lib/**`, `:29-91` colours, `:92-96` fonts, `:98-105` radii). Adding a colour means adding it in **both** theme blocks and the Tailwind mapping — components never hardcode hex (`globals.css:10-11`).
- Colour roles: `ink-*` surfaces, `slate-*` warm bone text, `accent-*` = signal orange, `steel-*` defence/cool, `sage/danger/warn` semantic, `accent-ink` = text on solid fills, `paper` = always-light knob (`tailwind.config.ts:29-91`; role table `dashboard/DESIGN.md:62-78`).
- Shape: one radius rule, 3 px panels/inputs, 2 px tags (`tailwind.config.ts:98-105`, `DESIGN.md:100`). Hairlines are `border-white/[…]`, never heavy shadows (`globals.css:251-255`).
- Component classes to reuse instead of inventing: `.surface` (card face, `globals.css:251-255`), `.frame` (`:257`), `.mono-label` (uppercase mono eyebrow, `:264-271`), `.display` (page/section display type, `:273-280`), `.rule` (`:287`), `.live-dot` (`:304-311`), `.toast-in` (`:337-350`), `.skip-link` (`:604-622`).
- Global a11y: `:focus-visible` outline (`:624-627`), reduced-motion kill switch (`:629-638`), `#main` landmark (`guild-shell.tsx:731`).
- Typography: Archivo (`display`/sans) + JetBrains Mono (`data`/labels) via `next/font/google` (`app/fonts.ts:1-19`); page title `display text-[28px] sm:text-[36px]` (`ui.tsx:127`); card title `text-[15px] font-semibold` (`ui.tsx:92`); body `text-sm text-slate-500` hints (`ui.tsx:93`).

### 4.2 Primitives (`dashboard/components/ui.tsx`)

| Primitive | Signature highlights | Line |
|---|---|---|
| `Tone` type | `'purple' \| 'green' \| 'red' \| 'amber' \| 'blue' \| 'slate'` — maps to accent/sage/danger/warn/steel/slate | `ui.tsx:13-53` |
| `Card` | `children`, `className` (renders `.surface`) | `:55-63` |
| `CardHeader` | `title`, `description`, `action`, `icon`, `className` | `:65-99` |
| `CardBody` | `className` (default `px-5 py-5 sm:px-6`) | `:101-109` |
| `PageHeader` | `title`, `description`, `actions`, `eyebrow` | `:111-136` |
| `buttonClass` | for `<Link>`/`<a>` styled as buttons: `(variant,size,className)` | `:141-172` |
| `Button` | `variant='primary' \| secondary \| danger \| success \| ghost`, `size='sm'\|'md'\|'lg'`, `loading` | `:174-197` |
| `Badge` | `tone`, `dot`, `className` | `:199-223` |
| `Alert` | `tone`, `title`, `onDismiss` | `:225-273` |
| `Field` | `label`, `hint`, `error`, `htmlFor` | `:275-303` |
| `TextInput` / `TextArea` / `Select` | native props + `inputClass` | `:305-322` |
| `Toggle` | `checked`, `onChange`, `label`, `description`, `disabled` (role=switch) | `:324-364` |
| `ProgressBar` | `value`, `max`, `tone`, `label`, `size` | `:366-405` |
| `Ring` | donut progress | `:411-461` |
| `Stat` | `label`, `value`, `hint`, `icon`, `tone`, `footer` | `:463-495` |
| `Spinner` | `label` | `:497-504` |
| `EmptyState` | `icon`, `title`, `description`, `action` | `:506-525` |
| `Divider` | — | `:527-529` |
| `InlineCode` | — | `:531-537` |

A Progressive Islands page should reuse: `PageHeader`, `Card`/`CardHeader`/`CardBody`, `Stat` (budget / cheapest plan / next discount), `Field`+`TextInput`/`Select`/`Toggle`, `Button` (+`buttonClass` for links), `Badge` (discount window / strategy), `Alert` (inline errors), `EmptyState` (no event/plan), `Spinner`, `ProgressBar` (items collected), `Divider`, `InlineCode` (strategy summary), `Tone` for plan tones. Do **not** import icons as text; pass lucide icons like `maze/page.tsx:187` does.

### 4.3 Light/dark

`lib/theme.tsx`: preference `light|dark|system` stored per browser (`THEME_STORAGE_KEY 'legends-theme'`, `:15`), pre-paint application via `applyTheme` setting `document.documentElement.dataset.theme` (`:44-53`), hook `useTheme` (`:55-86`), chrome colours `THEME_COLORS` (`:18-21`). Pages need **zero** theme code — token classes flip automatically. Settings UI toggles it and confirms via toast (`settings/page.tsx:91-99`).

### 4.4 Toasts

`lib/toast.tsx`: `ToastProvider` mounted once inside `GuildShell` (`guild-shell.tsx:511`), `useToast()` → `{ success(message, detail?), dismiss }` (`toast.tsx:28-42`), auto-dismiss 6 s (`:33`), max 3 stacked (`:34`), polite live region (`:82-85`). Convention (documented `:15-21`): **validation and load errors stay inline** in an `Alert`; **successful writes** confirm with `toast.success` (`maze/page.tsx:139-142`, `race/page.tsx:142-148`).

### 4.5 Hooks & live data

Only `useNow(intervalMs)` exists (`lib/hooks.ts:5-13`), used for countdowns (`maze/page.tsx:75`, `race/page.tsx:57`). Polling is hand-rolled (`race/page.tsx:116-119`). No SWR/React Query.

### 4.6 Spacing / responsive pattern

- Page shell is mobile-first: single column, then `sm:`, `xl:` (`md:` is barely used). Examples: stats `grid gap-4 sm:grid-cols-2 xl:grid-cols-3` (`[guildId]/page.tsx:183`); two-pane event page `grid gap-6 xl:grid-cols-[0.95fr_1.05fr]` (`maze/page.tsx:185`); main+rail `grid gap-6 xl:grid-cols-[1fr_350px]` (`race/page.tsx:273`); inner form rows `grid grid-cols-1 gap-4 2xl:grid-cols-2` (`maze/page.tsx:199`); list rows `flex flex-col gap-2 sm:flex-row` (`war/page.tsx:446`).
- Add `min-w-0` to grid children that contain long text/IDs (recent commit `5ececaf` fixed exactly this on the war page; see `maze/page.tsx:200`, `:203`).
- Card rhythm: `space-y-5` inside `CardBody` (`maze/page.tsx:188`), `gap-6` between cards, `mb-8` under `PageHeader` (`ui.tsx:123`).

---

## 5. Schema + migration + RLS recipe

### 5.1 Table style observed in `shared/schema.sql`

| Convention | Evidence |
|---|---|
| Row PK `BIGSERIAL PRIMARY KEY` | `aliases` `:42`, `warnings` `:51`, `race_sheets` `:105`, `race_logs` `:113`, `maze_schedules` `:126`, `teams` `:185`, `war_logs` `:226` |
| Guild scope `BIGINT REFERENCES guilds(guild_id) ON DELETE CASCADE` | `aliases` `:43`, `warnings` `:52`, `wars` `:69`, `race_state` `:84`, `maze_schedules` `:128` |
| One-per-guild tables use `guild_id ... UNIQUE ... REFERENCES` (no surrogate need) | `war_settings` `:61`, `maze_schedules` `:128` |
| One-per-channel tables use the channel as PK | `wars` `:68`, `race_state` `:83` |
| Natural unique keys for named config | `aliases UNIQUE(guild_id, alias_name)` `:46`, `race_sheets UNIQUE(guild_id, name)` `:110`, `teams UNIQUE(guild_id, name)` `:194` |
| Timestamps: `TIMESTAMP WITH TIME ZONE DEFAULT NOW()` | `guilds.created_at` `:30`, `race_logs.created_at` `:122`, `maze_schedules` window columns `:129-130` |
| Flexible lists/maps as `JSONB` with defaults | `wars.missing_list/absent_list/attack_counts/sent_pings` `:72-76`, `race_state.dyp_contributors` `:94`, `race_sheets.data` `:109`, `maze_schedules.discount_schedule/sent_pings` `:133`, `:137` |
| Enums as `TEXT` + inline comment listing values (no `CHECK`, no PG enums) | `guilds.premium_status` `:10`, `wars.phase` `:71`, `maze_schedules.maze_type/ping_mention` `:131`, `:135` |
| Discord ids `BIGINT` (never `BIGINT[]`; arrays live in jsonb) | `guilds.*_channel_id/role_id` `:19-28`, `wars.channel_id` `:68` |
| Indexes are declared in the **migration** section with `CREATE INDEX IF NOT EXISTS`, not in the fresh `CREATE TABLE` block | `:171`, `:198-201`, `:214`, `:236-237` |
| No `NOT NULL` on columns that may be backfilled by bot/dashboard unless a default exists | `wars` `:68-79`, `race_state` `:83-102` |

### 5.2 The "MIGRATIONS for existing databases" contract

`schema.sql` has two halves:

1. **Fresh install** — plain `CREATE TABLE` blocks, numbered 1–10, lines `:6-147`. **Not idempotent**: `CREATE TABLE` without `IF NOT EXISTS`, so the whole file must not be re-run on an existing DB.
2. **Migrations** — from the banner `-- MIGRATIONS for existing databases (safe to run repeatedly)` (`:149-151`) to EOF (`:331`). Contract, enforced by style:
   - every DDL is idempotent: `ADD COLUMN IF NOT EXISTS` (`:155-170`), `CREATE TABLE IF NOT EXISTS` (`:184`, `:207`, `:217`, `:225`), `CREATE INDEX IF NOT EXISTS` (`:171`, `:198-201`, `:214`, `:236-237`);
   - policies are dropped before creation: `DROP POLICY IF EXISTS x ON t;` then `CREATE POLICY x ON t …` (`:245-247`, `:274-276`, …);
   - data backfill is guarded so re-running is harmless (`UPDATE player_ping_settings …` `:172-174`);
   - security fixes get their own commented sub-section (`:264-272`).
3. **Shipping**: the deploy docs tell operators to paste from the `MIGRATIONS for existing databases` heading to EOF (`README.md:111-118`), and `security model` is documented right after (`README.md:124-130`).
4. **Standalone dated migration files** exist for a single concern: `shared/migrations/2026-11-11-guild-roles-and-channels.sql:1-25` — header comment states date, why, "Safe to run repeatedly", "Run this once in the Supabase SQL editor. No data is touched or dropped." (`:1-11`), then idempotent `ADD COLUMN IF NOT EXISTS` (`:13-18`) and a pointer to the larger block (`:20-25`).

**Two deliverables per schema change:** fresh-install block in `schema.sql` **and** idempotent migration (in `schema.sql`'s migration section *and/or* a dated file under `shared/migrations/`). Follow both, as the guild-roles change already did.

### 5.3 RLS pattern

Every dashboard-facing table gets RLS enabled plus an `authenticated` policy. The trust model is explicit in the source:

```sql
-- shared/schema.sql:239-243
-- Security: the Python bot uses the service role key (bypasses RLS). The dashboard reads
-- and writes with the anon key, so the dashboard-facing tables need permissive RLS policies
-- for signed-in users (the same trust model the existing dashboard tables use: staff and
-- captain scoping is enforced by the UI, not by Postgres).
```

- Read/write tables: `FOR ALL TO authenticated USING (true) WITH CHECK (true)` — e.g. `teams` `:244-247`, `guilds` `:273-276`, `maze_schedules` `:318-321`.
- Append-only feed: `war_logs` gets `FOR SELECT` only (`:259-262`) — the dashboard never deletes log rows.
- Anonymous PostgREST access is denied by default (RLS on + no `anon` policy) — that is what keeps `guilds.premium_status` unreadable without a session (`README.md:124-130`).
- No `service_role` policy is needed (bot key bypasses RLS).

### 5.4 Skeleton: `progressive_*` schema + idempotent migration

Add to the **fresh-install** section of `shared/schema.sql` (after `player_ping_settings`, i.e. after `:147`, numbered `-- 11.`):

```sql
-- 11. PROGRESSIVE ISLANDS (one event window per server; nodes and saved plans per event)
CREATE TABLE progressive_events (
    id BIGSERIAL PRIMARY KEY,
    guild_id BIGINT UNIQUE REFERENCES guilds(guild_id) ON DELETE CASCADE,
    event_start TIMESTAMP WITH TIME ZONE,
    event_end TIMESTAMP WITH TIME ZONE,
    island TEXT,                          -- island id/name shown in the dashboard
    discount_schedule JSONB,              -- optional [[hours, minutes, "pct"], ...] override
    gem_budget INTEGER DEFAULT 0,         -- gems the staff are willing to spend
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE progressive_nodes (
    id BIGSERIAL PRIMARY KEY,
    guild_id BIGINT REFERENCES guilds(guild_id) ON DELETE CASCADE,
    event_id BIGINT REFERENCES progressive_events(id) ON DELETE CASCADE,
    lap INTEGER NOT NULL,
    node INTEGER NOT NULL,
    item_name TEXT,                       -- item that clears the node (free path)
    item_cost INTEGER DEFAULT 0,          -- total items needed for the free path
    gem_cost INTEGER DEFAULT 0,           -- gems to skip/buy out the node
    reward TEXT,
    UNIQUE (event_id, lap, node)
);

CREATE TABLE progressive_plans (
    id BIGSERIAL PRIMARY KEY,
    guild_id BIGINT REFERENCES guilds(guild_id) ON DELETE CASCADE,
    event_id BIGINT REFERENCES progressive_events(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    strategy JSONB,                       -- { "lap.node": gemsSpent, ... } from the optimiser
    total_gems INTEGER DEFAULT 0,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    UNIQUE (event_id, name)
);
```

Add to the **migration** section (append after `:326`, before the trailing comment block, with its own banner like `:176-181`):

```sql
-- ----------------------------------------------------------------------------
-- MIGRATION 2026-11: Progressive Islands event, its nodes and saved plans.
-- Existing servers keep working without this block. Every statement below is
-- idempotent, so the whole block can be re-run (see README "Deploying").
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS progressive_events (
    id BIGSERIAL PRIMARY KEY,
    guild_id BIGINT UNIQUE REFERENCES guilds(guild_id) ON DELETE CASCADE,
    event_start TIMESTAMP WITH TIME ZONE,
    event_end TIMESTAMP WITH TIME ZONE,
    island TEXT,
    discount_schedule JSONB,
    gem_budget INTEGER DEFAULT 0,
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
ALTER TABLE progressive_events ADD COLUMN IF NOT EXISTS gem_budget INTEGER DEFAULT 0;
ALTER TABLE progressive_events ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT TRUE;

CREATE TABLE IF NOT EXISTS progressive_nodes (
    id BIGSERIAL PRIMARY KEY,
    guild_id BIGINT REFERENCES guilds(guild_id) ON DELETE CASCADE,
    event_id BIGINT REFERENCES progressive_events(id) ON DELETE CASCADE,
    lap INTEGER NOT NULL,
    node INTEGER NOT NULL,
    item_name TEXT,
    item_cost INTEGER DEFAULT 0,
    gem_cost INTEGER DEFAULT 0,
    reward TEXT,
    UNIQUE (event_id, lap, node)
);
ALTER TABLE progressive_nodes ADD COLUMN IF NOT EXISTS item_cost INTEGER DEFAULT 0;
CREATE INDEX IF NOT EXISTS progressive_nodes_event_idx ON progressive_nodes (event_id, lap, node);

CREATE TABLE IF NOT EXISTS progressive_plans (
    id BIGSERIAL PRIMARY KEY,
    guild_id BIGINT REFERENCES guilds(guild_id) ON DELETE CASCADE,
    event_id BIGINT REFERENCES progressive_events(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    strategy JSONB,
    total_gems INTEGER DEFAULT 0,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    UNIQUE (event_id, name)
);
CREATE INDEX IF NOT EXISTS progressive_plans_event_idx ON progressive_plans (event_id, created_at DESC);

ALTER TABLE progressive_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS progressive_events_authenticated ON progressive_events;
CREATE POLICY progressive_events_authenticated ON progressive_events
    FOR ALL TO authenticated USING (true) WITH CHECK (true);

ALTER TABLE progressive_nodes ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS progressive_nodes_authenticated ON progressive_nodes;
CREATE POLICY progressive_nodes_authenticated ON progressive_nodes
    FOR ALL TO authenticated USING (true) WITH CHECK (true);

ALTER TABLE progressive_plans ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS progressive_plans_authenticated ON progressive_plans;
CREATE POLICY progressive_plans_authenticated ON progressive_plans
    FOR ALL TO authenticated USING (true) WITH CHECK (true);
```

And ship the same DDL as `shared/migrations/2026-11-11-progressive-islands.sql` with the header style of `shared/migrations/2026-11-11-guild-roles-and-channels.sql:1-11`.

### 5.5 Exact checklist for a new table

1. `shared/schema.sql` fresh-install block: `CREATE TABLE` with `guild_id … REFERENCES guilds(guild_id) ON DELETE CASCADE`, `TIMESTAMP WITH TIME ZONE`, `JSONB` for schedules/strategy, natural `UNIQUE` key (§5.1).
2. `shared/schema.sql` migration section: `CREATE TABLE IF NOT EXISTS` + `ADD COLUMN IF NOT EXISTS` for every late column + `CREATE INDEX IF NOT EXISTS` + RLS enable + `DROP POLICY IF EXISTS`/`CREATE POLICY` (§5.2, §5.3).
3. `shared/migrations/<date>-<name>.sql`: same DDL, dated header, "safe to run repeatedly", run-in-SQL-editor instructions.
4. `dashboard/lib/types.ts`: interfaces mirroring columns, `Id` for ids, `| null` for nullable.
5. `dashboard/lib/data.ts`: read/write helpers per §3.2; throw with `throwIfError`, default-tolerate optional lookups.
6. `dashboard/lib/constants.ts`: pure metadata (schedule windows, labels) — the page imports it, not inline magic numbers (`MAZE_SCHEDULES` `constants.ts:32-49`).
7. Optional pure optimiser: `dashboard/lib/progressive.ts` (no Supabase/React imports) + `dashboard/scripts/check-progressive.cjs` cloned from `scripts/check-setup.cjs` (compiles the TS entry to a temp dir and asserts fixtures, `check-setup.cjs:1-14`, `:18`, `:25`) + `package.json` script.
8. `README.md`: features bullet (pattern `:27-42`) and deploy step referencing the migration (pattern `:111-123`).
9. Run §6 verification.

---

## 6. Build / verify commands (what is and isn't possible)

### 6.1 Environment facts

- `node v24.22.1`, `npm 11.19.1`; `dashboard/node_modules/` **is present** (next 14.2.28, typescript 5.9.3, @supabase/supabase-js 2.45.0, tailwind 3, lucide-react).
- `dashboard/.env.local` exists (gitignored via `dashboard/.gitignore`, `*.env*.local`) and contains `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` plus build-only placeholders (`SUPABASE_SERVICE_ROLE_KEY`, Cashfree/Paddle keys). A new page needs **no new env vars** if it uses the browser client.
- `dashboard/package.json:5-12` scripts: `dev`, `build`, `start`, `lint` (`next lint`), `check:rating`, `check:setup`. **No test runner and no eslint config file** exist in `dashboard/` — `next lint` would prompt to create a config, so it is not a usable CI gate today. The only automated dashboard checks are the two offline `.cjs` scripts.
- Fonts: `next/font/google` (`app/fonts.ts:1-19`) downloads Archivo/JetBrains Mono at build time, so a **cold-cache `next build` needs network**.

### 6.2 Verified in this session ✅

| Command (from repo root) | Result |
|---|---|
| `cd dashboard && ./node_modules/.bin/tsc --noEmit` | exit 0 — strict typecheck passes (uses `dashboard/tsconfig.json`, strict, `@/*` paths) |
| `cd dashboard && node scripts/check-rating.cjs` | `check:rating passed` |
| `cd dashboard && node scripts/check-setup.cjs` | `check:setup passed` |
| `cd dashboard && ./node_modules/.bin/next build` | **exit 0**; 14 routes generated; every `/dashboard/[guildId]/*` route is `ƒ` (dynamic); Maze 4.38 kB, Race 7.84 kB, War 8.08 kB first-load ~148–151 kB. Build wrote `.next/` + `tsconfig.tsbuildinfo` (both gitignored) — `git status` clean afterwards. |
| `python3 -m pytest tests -q` (bot tests, offline by design) | not run here (bot is another teammate's scope); documented as fully offline in `README.md:133-141` |

### 6.3 Verification story for the new feature

- **Can verify offline (after implementing):** `tsc --noEmit`; `next build` **if** node_modules + font cache/network are available (here they were); any new pure-helper check script; SQL migration idempotency **by reading** (no local Postgres/Supabase CLI in repo — no `supabase/` directory, no docker compose, no migration runner script; migrations are applied manually in the Supabase SQL editor per `README.md:113-116`).
- **Cannot verify offline:** runtime data flow — needs a real Supabase project with the anon key, a signed-in Supabase user (Discord OAuth provider, `middleware.ts:30-35`), a `guilds` row, `Manage Server` permission, and the migration applied. RLS behaviour likewise needs a live project. There is no dashboard test harness, no mocked Supabase, and no Playwright config (only `playwright-core` transitively in node_modules).
- Suggested pre-merge gate: `tsc --noEmit` + `npm run check:rating` + `npm run check:setup` + (new) `npm run check:progressive` + `next build`, then a manual smoke test on a real guild.

---

## 7. Risks & gotchas

1. **Two nav definitions.** `NAV_ITEMS` (`constants.ts:80-87`) is dead; only `NAV_GROUPS` in `guild-shell.tsx:77-121` renders. Adding the page to the wrong one silently does nothing.
2. **Nav visibility is role-filtered.** Read-only members see any non-`STAFF_ONLY_SEGMENTS` page by default (`guild-shell.tsx:496-507`); captains see only `CAPTAIN_SEGMENTS` (`:129`). Decide deliberately where `/progressive` belongs and mirror the page-level guard (`StaffOnlyPanel`) to match — a nav filter is not a security boundary.
3. **Premium gating is display-only.** No page blocks `expired` guilds; only the bot enforces plans (`README.md:124-130`, `guild-shell.tsx:621-637`). If Progressive Islands is a premium feature, add an explicit `guild.premium_status` check (plus a `PLAN_META`/upsell pattern) or it ships free to expired servers.
4. **`guildId` comes from context, not props.** Pages use `useGuild()` (`guild-shell.tsx:71-75`); the layout only passes `guildId` into the shell and remounts on change (`layout.tsx:11`). Don't add a `params` prop to a page.
5. **No server actions, no revalidation.** Writes happen straight from the browser with the anon key; after a mutation you must refetch (`maze/page.tsx:138`) or poll (`race/page.tsx:116-119`). `router.refresh()`/`revalidatePath` are not used and won't behave like the rest of the app.
6. **RLS is permissive by design.** `authenticated USING (true)` means any signed-in user can write the new tables via PostgREST; staff scoping is UI-only (`schema.sql:239-243`, `README.md:124-130`). Don't put anything secret or billing-critical in `progressive_plans`.
7. **Idempotency is mandatory** in the migration half of `schema.sql`: `IF NOT EXISTS` everywhere, `DROP POLICY IF EXISTS` before `CREATE POLICY`, and no `ALTER TYPE`/enum churn. The fresh-install half is **not** re-runnable (`CREATE TABLE` without `IF NOT EXISTS`, `schema.sql:6-147`) — never paste the whole file into an existing project.
8. **Natural keys decide `onConflict`.** Maze upserts on `guild_id` (`data.ts:192`), Race on `channel_id` (`:145`), aliases on `guild_id,alias_name` (`:259`). Pick the key in the schema first, then mirror it exactly in the upsert or writes fail at runtime.
9. **Bigints and JS precision.** Discord ids are `BIGINT`; the browser client wraps `fetch` to stringify 16+ digit JSON numbers (`lib/supabase/safe-fetch.ts:1-18`), types use `Id = string | number` (`types.ts:1`), and pages compare with `String(...)` (`maze/page.tsx:65`, `race/page.tsx:76`). Never `Number()` a Discord id or a large node id.
10. **Timezone handling is deliberate.** Store `TIMESTAMP WITH TIME ZONE`; the dashboard converts with `toDateTimeLocal`/`fromDateTimeLocal` (`format.ts:36-53`) and renders with `formatDateTime`/`formatRelative` (`:14-21`, `:68-73`); discount windows are pure functions of the end time (`format.ts:150-163`, constants `constants.ts:32-49`). Reuse these rather than `new Date(input)` inline — the Maze page's window maths is the reference.
11. **Optimiser logic belongs in a pure helper.** The only offline-testable dashboard code is pure `lib/*.ts` compiled by `scripts/check-*.cjs` (`lib/setup.ts:5-12`, `lib/rating.ts`, `lib/node-sheet.ts:1-9`). Put "cheapest gem strategy" in `lib/progressive.ts` so it gets the same offline test treatment; keep Supabase access in `lib/data.ts`.
12. **Mobile grids.** Follow `grid gap-6 xl:grid-cols-[…]` + `min-w-0` on children; the war page needed a dedicated fix commit (`5ececaf`) for a 3-column table overflow. Keep `PageHeader.actions` wrap-friendly (`ui.tsx:132`).
13. **`useToast` requires `ToastProvider`** — present once in `GuildShell` (`guild-shell.tsx:511`). Don't mount a second provider or the toasts render twice.
14. **`next build` needs network for fonts** on a cold cache (`app/fonts.ts:1-19`); `tsc` does not. There is no eslint config file in `dashboard/`, so `npm run lint` is not a reliable check.
15. **Route naming is not fixed.** Existing segments are `/war`, `/race`, `/maze` (singular, no prefix). Either `/progressive` or `/islands` works; whatever is chosen must match `segment` in `NAV_GROUPS` (`guild-shell.tsx:92-94`), the folder name under `app/dashboard/[guildId]/`, and the `STAFF_ONLY_SEGMENTS`/`CAPTAIN_SEGMENTS` entries.

---

## 8. Bot-side touchpoints (for coordination with the bot teammate)

- The bot and dashboard share one Supabase project; the bot uses the **service-role key** and bypasses RLS (`README.md:124-128`).
- Precedent for a shared event table: `maze_schedules` is written by both sides — dashboard `data.ts:167-195`, bot `bot/cogs/maze.py:486` (upsert), read at `bot/cogs/maze.py:81`, ping state at `:162`, `:219`, `:354`, delete at `:435`.
- Cache/refresh: the bot writes events and the dashboard reads them on page load / poll; there is no realtime subscription anywhere in `dashboard/` (no `.channel(`/`postgres_changes` usage).
- If the bot owns node data, agree on one canonical shape: eager rows (`progressive_nodes`) is queryable and indexable; a single JSONB blob on `progressive_events` matches `race_sheets.data` (`schema.sql:109`) and `maze_schedules.discount_schedule` (`:133`) and is simpler to ship. Pick one before both sides code.
