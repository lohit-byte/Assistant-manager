# Team + Individual Modes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Split the product into a war-only team dashboard and an individual player portal selling maze DM alerts and Progressive Islands DM pings through Paddle, while deleting race from the repository.

**Architecture:** Two route families share one Supabase project. Team tables stay guild-scoped (`/dashboard/*`). Individual data is platform-scoped: `maze_events` + `island_events`/`island_schedules` (generated in TypeScript by the operator UI), `player_passes` entitlements written by the Paddle webhook, and per-user subscription rows. Two bot reconcile loops read stored moments/steps and DM paid players; the bot never re-derives schedule maths.

**Tech Stack:** Next.js 14 client/server components + Tailwind (existing), Supabase Postgres/RLS, discord.py 2.6, Paddle Billing API + hosted checkout, Node 24 built-in test runner (native TS), Python stdlib `unittest`.

**Spec:** `docs/superpowers/specs/2026-11-16-team-individual-modes-design.md` (read it with this plan).

## Global Constraints

- Node ≥ 22.18 for `node --test` on `.ts` files (local Node is 24.22.1); do not add new npm dependencies.
- Do not add new Python dependencies; bot verifies with `python3 -m py_compile` and stdlib `unittest` (discord.py/supabase are not installed in this sandbox).
- Money as integers in display currency; do not implement tax/fee maths in UI (prices are set values).
- All timestamps stored as `TIMESTAMPTZ` UTC; all displayed times are the viewer's local time.
- Pings are `at_minutes + 2`, grace window 60 minutes, reconcile interval 60 s, dedupe key `"<revision>:<seq>"` (islands) or `"<event_id>:<percent>:<at>"` (maze).
- Entitlement is one **Player Pass**: `player_monthly` or `player_yearly` covers both maze and islands. No per-event or per-product individual pass exists in v1.
- Prices (single source, `dashboard/lib/player-pricing.ts` + `dashboard/lib/pricing.ts`): team $4/$35 · ₹199/₹1,799; Player Pass $6/$49 · ₹299/₹2,499.
- UX rules from the owner's Behavioral UX guide are requirements, not polish: one plan decision; exact CTA totals; computed yearly equivalence and strike-through anchor; transparent renewal timeline; pre-login preview + schedule picks preserved through signup; onboarding checklist starts pre-filled (never 0%); ownership microcopy ("Start my pass", not "Subscribe"); factual, time-derived urgency only.
- The dashboard uses only the anon key; the service-role key is read **only** inside `app/api/paddle/webhook/route.ts`.
- Baseline note: the working tree already contains an uncommitted dashboard refactor. Do not revert or reformat unrelated files; commit per task.
- Do not apply `shared/schema.sql` to the live database as part of this build; run `shared/migrations/2026-11-16-player-modes.sql` only (see Task 4 risk note).

## Review Focus

1. **A DM fails** because the player shares no guild with the bot or blocked DMs — the loop must not crash, must store `last_error`, and the hub must tell the player to join the Discord server.
2. **Bot restart / schedule regeneration** — a step must never DM twice, and a regenerated schedule (revision bump) must produce new pings, not replayed old ones.
3. **Expired, revoked, wrong-event or missing pass** — no ping may be sent, even if a subscription row still exists.
4. **Timezone/local-time display** — ping times must render in the viewer's local zone from UTC event data and survive a browser in a different zone than the operator.
5. **Invalid or incomplete ladder** (mismatched `progress_total`, unknown item, non-numeric, target out of range, buffer ≥ window) — the UI must refuse to save with the offending node, never publish a broken schedule.
6. **Empty/public data** — pages with no published event must show an honest empty state; checkout with missing Paddle env must fail with a clear message, never a crash or a fake "paid" state.
7. **Decision fatigue and arithmetic** — every buy surface must present exactly one plan with the exact charge in its CTA, a computed yearly equivalence, and the bundle anchor; a second choice (target/buffer) must arrive pre-filled and pre-viewed before login.

---

### Task 1: Remove race from the repository

**Files:**
- Delete: `bot/cogs/race.py`, `bot/ocr_engine.py`, `dashboard/app/dashboard/[guildId]/race/page.tsx`
- Create: `shared/migrations/2026-11-16-remove-race.sql`
- Modify: `shared/schema.sql`, `dashboard/lib/types.ts`, `dashboard/lib/data.ts`, `dashboard/lib/constants.ts`, `dashboard/app/dashboard/[guildId]/page.tsx`, `dashboard/components/guild-shell.tsx`, `dashboard/components/landing.tsx`, `dashboard/components/ui.tsx`, `dashboard/app/layout.tsx`, `dashboard/app/dashboard/[guildId]/aliases/page.tsx`, `dashboard/app/dashboard/[guildId]/billing/page.tsx`, `dashboard/lib/pricing.ts`, `dashboard/lib/roadmap.ts`, `bot/database.py`, `requirements.txt`, `README.md`
- Test: repository grep gate (Step 4)

**Interfaces:**
- Produces: a repo with zero race references in `bot/`, `dashboard/app/`, `dashboard/components/`, `dashboard/lib/`, `shared/schema.sql`, `README.md` (archived files under `docs/` may keep historical mentions).

- [ ] **Step 1: Delete the race implementation**
  - `git rm bot/cogs/race.py bot/ocr_engine.py dashboard/app/dashboard/'[guildId]'/race/page.tsx`
  - In `requirements.txt` remove `Pillow`; remove `aiohttp` only if `grep -rn "aiohttp" bot` has no other hits.
  - Write `shared/migrations/2026-11-16-remove-race.sql`:
    ```sql
    -- Removes the retired race tracker. Safe to run repeatedly.
    DROP TABLE IF EXISTS race_state CASCADE;
    ```
  - In `shared/schema.sql`: delete section `-- 7. RACE_STATE`, the `race_state` trigger block, the `race_state` entry in the `ALTER TABLE … ENABLE ROW LEVEL SECURITY` list, and the `race_state_admin_all` policy block.
  - In `bot/database.py`: the comment `!war`/`!race`/`!maze` becomes `!war`/`!maze`.

- [ ] **Step 2: Strip race from the dashboard**
  - `lib/types.ts`: delete `RaceState`.
  - `lib/data.ts`: delete `getRaceState`/`saveRaceState`; remove `race` from `GuildSummary` and its `Promise.allSettled` entry.
  - `lib/constants.ts`: delete `NODES_PER_LAP`.
  - `app/dashboard/[guildId]/page.tsx`: remove the Race `Stat`, the Race `Card`, the `race*`/`dyp*` derivations, and now-unused imports.
  - `components/guild-shell.tsx`: remove the Race nav entry and the `Trophy` import; copy becomes "war and maze"→"war".
  - `components/landing.tsx`, `components/ui.tsx` (Ring comment), `app/layout.tsx` metadata, `app/dashboard/[guildId]/aliases/page.tsx` description, `app/dashboard/[guildId]/billing/page.tsx` feature list, `lib/pricing.ts` `PLAN_FEATURES`, `lib/roadmap.ts`: remove race mentions.
  - `README.md`: remove the Race Tracker section and "Races" from the intro/features/tech wording.

- [ ] **Step 3: Verify the bot and dashboard still type-check**

Run:
```bash
cd dashboard && ./node_modules/.bin/tsc --noEmit
cd .. && python3 -m py_compile bot/main.py bot/database.py bot/cogs/war.py bot/cogs/maze.py bot/cogs/admin.py
```
Expected: tsc exit 0; py_compile exit 0.

- [ ] **Step 4: Race grep gate**

Run (must print nothing):
```bash
grep -rniE "race|ocr_engine" bot dashboard/app dashboard/components dashboard/lib shared/schema.sql README.md --include=*.py --include=*.ts --include=*.tsx --include=*.sql --include=*.md
```
Expected: no output.

- [ ] **Step 5: Commit**
```bash
git add -A bot dashboard shared README.md requirements.txt
git commit -m "refactor: remove race tracker and OCR pipeline"
```

---

### Task 2: Make the team dashboard war-only with a Player Hub door

**Files:**
- Delete: `dashboard/app/dashboard/[guildId]/maze/page.tsx`
- Modify: `dashboard/components/guild-shell.tsx`, `dashboard/app/dashboard/[guildId]/page.tsx`, `dashboard/components/server-picker.tsx`, `dashboard/components/landing.tsx`, `dashboard/app/page.tsx`, `dashboard/lib/pricing.ts`, `dashboard/app/dashboard/[guildId]/pricing/page.tsx`, `dashboard/app/dashboard/[guildId]/billing/page.tsx`, `dashboard/app/dashboard/[guildId]/aliases/page.tsx`, `dashboard/lib/data.ts`, `dashboard/lib/types.ts`, `dashboard/lib/roadmap.ts`, `dashboard/app/layout.tsx`

**Interfaces:**
- Consumes: existing `useGuild`, `getGuild`, `GuildSummary`.
- Produces: `GuildSummary` is `{ war, aliasCount, warningCount }`; nav supports an item with an absolute `href`; `/player/hub` is the Player Hub URL used by every CTA.

- [ ] **Step 1: Shrink the guild data layer**
  - `lib/data.ts`: remove `getMazeSchedule`/`saveMazeSchedule`/`deleteMazeSchedule`; `GuildSummary` loses `maze`; `getGuildSummary` runs only war + alias count + warning count.
  - `lib/types.ts`: remove `MazeSchedule` (`Alias`, `Warning`, `War`, `WarSettings`, `Guild`, `User` stay).
  - Delete the maze page.

- [ ] **Step 2: Update navigation and shell**
  - `guild-shell.tsx`: `NAV_GROUPS` Events group = War only. Add an `href?: string` field to nav items and render `href ?? \`/dashboard/${guildId}${segment}\``; add `{ name: 'Player Hub', href: '/player/hub', icon: Sparkles }` to the Account group (before Pricing).
  - Remove `Map`, `Trophy` imports if unused; trial copy becomes "Keep war tracking running after the trial."
  - Add a small external-link icon for the item with an absolute `href`.

- [ ] **Step 3: Rebuild the overview around war + player promotion**
  - `[guildId]/page.tsx`: keep Plan and War stat cards plus War, Roster & discipline cards; delete the Race and Maze cards/stat; add one card titled "Player alerts" linking `/player` with copy "Maze discount alerts and Progressive Islands pings are sold per player — no server plan needed."
  - `getGuildSummary` consumers updated; no maze imports remain.

- [ ] **Step 4: Add the Player Hub door to the server picker and landing**
  - `server-picker.tsx`: header adds a `Player Hub` secondary button to `/player/hub`; the empty state (no manageable servers) shows title "No team servers" and a primary CTA "Open Player Hub" plus the bot invite secondary; description "Team servers you manage. Individual maze and islands alerts live in the Player Hub."
  - `components/landing.tsx` / `app/page.tsx`: team features = war tracking, warnings, aliases, roster; add a second CTA "Individual alerts →" linking `/player`; HIGHLIGHTS drop maze/race.
  - Root metadata description: "Team war tracker and individual maze/islands alerts for Monster Legends."

- [ ] **Step 5: Fix pricing/billing copy**
  - `lib/pricing.ts`: `PRICING_PLANS` monthly `$4/₹199`, yearly `$35/₹1,799`; `PLAN_FEATURES` = war tracking, missing/excused lists, warnings, aliases, roster, 7-day trial; remove maze/race lines.
  - `[guildId]/pricing/page.tsx` and `billing/page.tsx`: remove maze/race FAQ or feature copy; state "Maze and Islands are included in the individual Player Pass — maze discounts and island pings in one plan."

- [ ] **Step 6: Verify and commit**

Run: `cd dashboard && ./node_modules/.bin/tsc --noEmit && npm run build` — expected exit 0.
```bash
git add dashboard && git commit -m "refactor(team): war-only dashboard with player hub entry"
```

---

### Task 3: Player domain core — islands generator, maze moments, pricing catalogue

**Files:**
- Create: `dashboard/lib/island.ts`, `dashboard/lib/island-fixture.ts`, `dashboard/lib/maze.ts`, `dashboard/lib/player-pricing.ts`
- Create: `dashboard/tests/island.test.ts`, `dashboard/tests/maze.test.ts`
- Modify: `dashboard/package.json` (add `"test": "node --test tests/*.test.ts"`), `dashboard/tsconfig.json` (add `"allowImportingTsExtensions": true`)

**Interfaces:**
- Produces (used by Tasks 5–12):
  - `island.ts`: `ISLAND_KINDS`, `ISLAND_ITEMS`, `DEFAULT_DROP`, `parseLadder(input): IslandLadder`, `nodeNaturalMinutes(node, drop)`, `itemTotal(node)`, `generateSchedule(ladder, targetIndex, windowMinutes, opts?): IslandSchedule`, `stepPingMinutes(step)`, `pingTime(eventStart, step)`, `upcomingPings(eventStart, steps, from, limit)`, `IslandScheduleError` with `code`.
  - `maze.ts`: `MAZE_DISCOUNT_OFFSETS`, `buildMazeMoments(eventStart, eventEnd, type): MazeMoment[]`, `upcomingMazeMoments(moments, now, limit)`.
  - `player-pricing.ts`: `PlayerPlanKey`, `PLAYER_PLANS`, `PLAYER_PLAN_KEYS`, `playerPlanPrice(key, currency)`, `PLAYER_PASS_KINDS`. Two plans only: `player_monthly` ($6/₹299) and `player_yearly` ($49/₹2,499, computed monthly equivalent ≈$4.08/₹208). Also export `SEPARATE_ANCHOR = { USD: 10, INR: 478 }` (maze $3/₹129 + islands season $7/₹349) for the strike-through anchor.
  - `island-fixture.ts`: `FIXTURE_LADDER: IslandLadder` (10 nodes, valid, `price: null`, `is_fixture` handled by the event row).
- Data shapes are snake_case in JSON so the Python bot reads the same stored JSONB: `IslandSchedule.steps[i] = { seq, kind: 'collect'|'skip', node_label, at_minutes, gems }`; ladder nodes use `label, cells, counts, progress_total, price, ignored`.

- [ ] **Step 1: Write the failing tests**

`dashboard/tests/island.test.ts` (node:test + assert/strict):
```ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_DROP, generateSchedule, nodeNaturalMinutes, parseLadder, stepPingMinutes, upcomingPings, type IslandLadder, type IslandLadderNode } from '../lib/island.ts'

function node(label: string, gold: number, extra: Partial<IslandLadderNode> = {}): IslandLadderNode {
  return { label, cells: 10, counts: { gold }, progress_total: gold, price: null, ignored: false, ...extra }
}
function ladder(...nodes: IslandLadderNode[]): IslandLadder {
  return { event_kind: 'cells', duration_hours: 96, nodes, drop: DEFAULT_DROP }
}

test('natural minutes use the drop pool and are zero below it', () => {
  assert.equal(nodeNaturalMinutes(node('a', 6), DEFAULT_DROP), 0)
  assert.equal(nodeNaturalMinutes(node('a', 25), DEFAULT_DROP), (25 - 6) * 80)
  assert.equal(nodeNaturalMinutes({ ...node('a', 1), counts: { food: 10 } }, DEFAULT_DROP), (10 - 4) * 120)
})

test('parseLadder rejects a mismatched progress total and unknown items', () => {
  assert.throws(() => parseLadder({ ...ladder(node('a', 7)), nodes: [{ ...node('a', 7), progress_total: 99 }] }), /progress_total/)
  assert.throws(() => parseLadder({ ...ladder(node('a', 7)), nodes: [{ ...node('a', 7), counts: { gems: 3 } }] }), /unknown item/)
  assert.throws(() => parseLadder({ ...ladder(node('a', 7)), nodes: [] }), /no nodes/)
})

test('small ladder is collected without skips', () => {
  const sched = generateSchedule(ladder(node('a', 7), node('b', 7), node('c', 7)), 3, 96 * 60, { bufferHours: 7 })
  assert.deepEqual(sched.steps.map(s => s.kind), ['collect', 'collect', 'collect'])
  assert.deepEqual(sched.steps.map(s => s.at_minutes), [80, 160, 240])
  assert.equal(sched.total_skip_gems, 0)
})

test('heavy ladder skips the leftover hours', () => {
  const sched = generateSchedule(ladder(node('a', 54), node('b', 54), node('c', 54)), 3, 96 * 60, { bufferHours: 7 })
  assert.ok(sched.steps.some(s => s.kind === 'skip'))
  assert.equal(sched.steps.at(-1)!.at_minutes, 96 * 60 - 7 * 60)
})

test('target and buffer errors are explicit', () => {
  assert.throws(() => generateSchedule(ladder(node('a', 7)), 2, 96 * 60), (e: any) => e.code === 'target_out_of_range')
  assert.throws(() => generateSchedule(ladder(node('a', 7)), 1, 60, { bufferHours: 7 }), (e: any) => e.code === 'buffer_too_large')
})

test('gem totals are null unless every skip is priced', () => {
  const priced = generateSchedule(ladder(node('a', 54, { price: 600 }), node('b', 54, { price: 500 })), 2, 96 * 60, { bufferHours: 7 })
  assert.equal(priced.total_skip_gems, 500)
  const missing = generateSchedule(ladder(node('a', 54, { price: 500 }), node('b', 54, { price: null })), 2, 96 * 60, { bufferHours: 7 })
  assert.equal(missing.total_skip_gems, null)
})

test('shift moves steps and clamps inside the window', () => {
  const base = generateSchedule(ladder(node('a', 54), node('b', 54)), 2, 96 * 60, { bufferHours: 7 })
  const shifted = generateSchedule(ladder(node('a', 54), node('b', 54)), 2, 96 * 60, { bufferHours: 7, shiftMinutes: 120 })
  assert.deepEqual(shifted.steps.map(s => s.at_minutes), base.steps.map(s => s.at_minutes + 120))
  const clamped = generateSchedule(ladder(node('a', 54), node('b', 54)), 2, 96 * 60, { bufferHours: 7, shiftMinutes: 99999 })
  assert.ok(clamped.steps.at(-1)!.at_minutes <= 96 * 60)
})

test('ping time is step time plus two minutes', () => {
  const sched = generateSchedule(ladder(node('a', 7)), 1, 96 * 60)
  assert.equal(stepPingMinutes(sched.steps[0]), 82)
  assert.equal(pingTime(new Date('2030-01-01T00:00:00Z'), sched.steps[0]).toISOString(), '2030-01-01T01:22:00.000Z')
  const from = new Date('2030-01-01T02:00:00Z')
  assert.equal(upcomingPings(new Date('2030-01-01T00:00:00Z'), [sched.steps[0], { ...sched.steps[0], seq: 2, at_minutes: 180 }], from, 1).length, 1)
})
```
`dashboard/tests/maze.test.ts`:
```ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildMazeMoments, upcomingMazeMoments } from '../lib/maze.ts'

test('7d maze has the eight published discount moments before the end', () => {
  const moments = buildMazeMoments('2030-01-01T00:00:00Z', '2030-01-08T00:00:00Z', '7d')
  assert.deepEqual(moments.map(m => m.percent), ['20%', '10%', '30%', '10%', '10%', '10%', '10%', '20%'])
  assert.ok(moments.every(m => new Date(m.at) <= new Date('2030-01-08T00:00:00Z')))
  assert.equal(moments[0].at, '2030-01-01T02:00:00.000Z')
})

test('ordering and limit', () => {
  const moments = buildMazeMoments('2030-01-01T00:00:00Z', '2030-01-04T00:00:00Z', '3d')
  const up = upcomingMazeMoments(moments, new Date('2030-01-01T00:00:00Z'), 2)
  assert.equal(up.length, 2)
  assert.ok(new Date(up[0].at) <= new Date(up[1].at))
})
```

- [ ] **Step 2: Run to verify failure**

Run: `cd dashboard && npm test` — expected: FAIL, cannot find `../lib/island.ts`.

- [ ] **Step 3: Implement the domain modules**
  - `island.ts`: validators/parser (known items only, integers ≥ 0, `progress_total` equals Σ counts when set, non-empty nodes, known kind); `nodeNaturalMinutes` = max over counts of `(count - pool) * minutes_per_item` floored at 0; generator exactly per spec §Schedule generation (greedy by `itemTotal/natural` desc, tie lower index; leftover split evenly over skipped nodes capped at natural; shift clamped so last step ≤ window; `total_skip_gems` = known sum only when every skip is priced, else `null`; no skips → `0`); `targetIndex` is 1-based over non-ignored nodes; `upcomingPings` filters `pingTime > from`, sorted, limited.
  - `maze.ts`: offsets from `MAZE_SCHEDULES` in `lib/constants.ts` (`at = eventEnd - offset`); exclude moments after event end; sort ascending.
  - `island-fixture.ts`: 10 valid nodes labelled `x20 … x300` with plausible counts and `progress_total = Σ counts`, all `price: null`.
  - `player-pricing.ts`: the two plan rows and labels from Global Constraints; `cadence` values `'month' | 'year'`; `playerPlanPrice` formats currency and computes the exact yearly monthly-equivalent ("≈$4.08/mo"); `SEPARATE_ANCHOR` supplies the strike-through comparison.

- [ ] **Step 4: Run to verify pass**

Run: `cd dashboard && npm test` — expected PASS (island + maze), then `./node_modules/.bin/tsc --noEmit` exit 0.

- [ ] **Step 5: Commit**
```bash
git add dashboard/lib dashboard/tests dashboard/package.json dashboard/tsconfig.json
git commit -m "feat(player): islands generator, maze moments and product pricing"
```

---

### Task 4: Player-modes schema and RLS migration

**Files:**
- Create: `shared/migrations/2026-11-16-player-modes.sql`
- Modify: `shared/schema.sql` (fresh-install blocks + RLS + grants)

**Interfaces:**
- Produces tables read by Tasks 5–12: exact columns are in the migration below. The bot and dashboard agree on JSONB shapes: `island_events.ladder` = `IslandLadder`; `island_schedules.steps` = `IslandStep[]`; `maze_events.moments` = `{percent, at}[]`; `sent_pings`/`sent_moments` = `string[]`.

- [ ] **Step 1: Write the migration**

```sql
-- Player modes: platform maze events, islands events/schedules, passes.
-- Safe to run repeatedly. Run this file only; do not re-run the full schema on a live DB.

CREATE TABLE IF NOT EXISTS player_admins (
    discord_id BIGINT PRIMARY KEY,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS maze_events (
    id BIGSERIAL PRIMARY KEY,
    title TEXT NOT NULL,
    event_start TIMESTAMPTZ NOT NULL,
    event_end TIMESTAMPTZ NOT NULL,
    maze_type TEXT NOT NULL DEFAULT '7d' CHECK (maze_type IN ('7d','3d')),
    moments JSONB NOT NULL DEFAULT '[]'::jsonb,
    published BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS island_events (
    id BIGSERIAL PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL DEFAULT 'cells' CHECK (kind IN ('cells','vault','relics')),
    title TEXT NOT NULL,
    event_start TIMESTAMPTZ NOT NULL,
    event_end TIMESTAMPTZ NOT NULL,
    ladder JSONB NOT NULL,
    is_fixture BOOLEAN NOT NULL DEFAULT FALSE,
    published BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS island_schedules (
    id BIGSERIAL PRIMARY KEY,
    event_id BIGINT NOT NULL REFERENCES island_events(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    target_index INTEGER NOT NULL,
    buffer_hours INTEGER NOT NULL DEFAULT 0,
    shift_minutes INTEGER NOT NULL DEFAULT 0,
    steps JSONB NOT NULL,
    total_skip_gems INTEGER,
    revision INTEGER NOT NULL DEFAULT 1,
    published BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (event_id, name)
);

CREATE TABLE IF NOT EXISTS player_passes (
    id BIGSERIAL PRIMARY KEY,
    discord_id BIGINT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('player_monthly','player_yearly')),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','expired','revoked')),
    source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','paddle','cashfree')),
    external_ref TEXT,
    external_customer_id TEXT,
    starts_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS player_passes_external_ref
    ON player_passes (source, external_ref) WHERE external_ref IS NOT NULL;
CREATE INDEX IF NOT EXISTS player_passes_discord_idx ON player_passes (discord_id);

CREATE TABLE IF NOT EXISTS maze_subscriptions (
    id BIGSERIAL PRIMARY KEY,
    discord_id BIGINT NOT NULL,
    event_id BIGINT NOT NULL REFERENCES maze_events(id) ON DELETE CASCADE,
    alerts_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    sent_moments JSONB NOT NULL DEFAULT '[]'::jsonb,
    last_error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (discord_id, event_id)
);

CREATE TABLE IF NOT EXISTS island_subscriptions (
    id BIGSERIAL PRIMARY KEY,
    discord_id BIGINT NOT NULL,
    event_id BIGINT NOT NULL REFERENCES island_events(id) ON DELETE CASCADE,
    schedule_id BIGINT NOT NULL REFERENCES island_schedules(id) ON DELETE CASCADE,
    pings_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    sent_pings JSONB NOT NULL DEFAULT '[]'::jsonb,
    last_error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (discord_id, event_id)
);

CREATE OR REPLACE FUNCTION is_player_admin() RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT COALESCE((
        SELECT EXISTS (
            SELECT 1 FROM player_admins
            WHERE discord_id = NULLIF(auth.jwt() -> 'user_metadata' ->> 'provider_id','')::BIGINT
        )
    ), FALSE);
$$;

ALTER TABLE player_admins        ENABLE ROW LEVEL SECURITY;
ALTER TABLE maze_events          ENABLE ROW LEVEL SECURITY;
ALTER TABLE island_events        ENABLE ROW LEVEL SECURITY;
ALTER TABLE island_schedules     ENABLE ROW LEVEL SECURITY;
ALTER TABLE player_passes        ENABLE ROW LEVEL SECURITY;
ALTER TABLE maze_subscriptions   ENABLE ROW LEVEL SECURITY;
ALTER TABLE island_subscriptions ENABLE ROW LEVEL SECURITY;

-- No policy on player_admins = nobody reads it except through is_player_admin();
-- the admin page learns access from is_player_admin() via this RPC:
CREATE OR REPLACE FUNCTION player_is_admin() RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$ SELECT is_player_admin(); $$;
GRANT EXECUTE ON FUNCTION player_is_admin() TO authenticated, anon;

DROP POLICY IF EXISTS maze_events_public_read ON maze_events;
CREATE POLICY maze_events_public_read ON maze_events
    FOR SELECT TO anon, authenticated USING (published OR is_player_admin());
DROP POLICY IF EXISTS maze_events_admin_write ON maze_events;
CREATE POLICY maze_events_admin_write ON maze_events
    FOR ALL TO authenticated USING (is_player_admin()) WITH CHECK (is_player_admin());

DROP POLICY IF EXISTS island_events_public_read ON island_events;
CREATE POLICY island_events_public_read ON island_events
    FOR SELECT TO anon, authenticated USING (published OR is_player_admin());
DROP POLICY IF EXISTS island_events_admin_write ON island_events;
CREATE POLICY island_events_admin_write ON island_events
    FOR ALL TO authenticated USING (is_player_admin()) WITH CHECK (is_player_admin());

DROP POLICY IF EXISTS island_schedules_public_read ON island_schedules;
CREATE POLICY island_schedules_public_read ON island_schedules
    FOR SELECT TO anon, authenticated USING (
        is_player_admin() OR (published AND EXISTS (
            SELECT 1 FROM island_events e WHERE e.id = event_id AND e.published
        ))
    );
DROP POLICY IF EXISTS island_schedules_admin_write ON island_schedules;
CREATE POLICY island_schedules_admin_write ON island_schedules
    FOR ALL TO authenticated USING (is_player_admin()) WITH CHECK (is_player_admin());

DROP POLICY IF EXISTS player_passes_self_read ON player_passes;
CREATE POLICY player_passes_self_read ON player_passes
    FOR SELECT TO authenticated USING (
        is_player_admin() OR discord_id = NULLIF(auth.jwt() -> 'user_metadata' ->> 'provider_id','')::BIGINT
    );
DROP POLICY IF EXISTS player_passes_admin_write ON player_passes;
CREATE POLICY player_passes_admin_write ON player_passes
    FOR ALL TO authenticated USING (is_player_admin()) WITH CHECK (is_player_admin());

-- Self-service subscription rows; entitlement is re-checked by the bot on every send.
DROP POLICY IF EXISTS maze_subscriptions_self ON maze_subscriptions;
CREATE POLICY maze_subscriptions_self ON maze_subscriptions
    FOR ALL TO authenticated USING (
        is_player_admin() OR discord_id = NULLIF(auth.jwt() -> 'user_metadata' ->> 'provider_id','')::BIGINT
    ) WITH CHECK (
        is_player_admin() OR discord_id = NULLIF(auth.jwt() -> 'user_metadata' ->> 'provider_id','')::BIGINT
    );

DROP POLICY IF EXISTS island_subscriptions_self ON island_subscriptions;
CREATE POLICY island_subscriptions_self ON island_subscriptions
    FOR ALL TO authenticated USING (
        is_player_admin() OR discord_id = NULLIF(auth.jwt() -> 'user_metadata' ->> 'provider_id','')::BIGINT
    ) WITH CHECK (
        is_player_admin() OR discord_id = NULLIF(auth.jwt() -> 'user_metadata' ->> 'provider_id','')::BIGINT
    );

GRANT SELECT ON maze_events, island_events, island_schedules TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON maze_events, island_events, island_schedules,
    player_passes, maze_subscriptions, island_subscriptions TO authenticated;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO authenticated;

-- First operator (replace the id, run once):
-- INSERT INTO player_admins (discord_id) VALUES (123456789012345678) ON CONFLICT DO NOTHING;
```

- [ ] **Step 2: Mirror into `shared/schema.sql`**
  Add the same DDL as a fresh-install section (`-- 11. PLAYER MODES`) before the RLS section, add
  `is_player_admin()`/`player_is_admin()` and the policies there, and keep the migration file self-contained.
  Add `player_passes`/`maze_subscriptions`/`island_subscriptions` indexes to the schema's index area.

- [ ] **Step 3: Verify by review checklist**
  - Every `CREATE TABLE` has `IF NOT EXISTS`; every policy has `DROP POLICY IF EXISTS` first.
  - RLS is enabled on all seven tables; no policy grants `anon` anything except published events/schedules.
  - No `USING (true)` policy on passes/subscriptions.
  - `player_passes_external_ref` is a partial unique index.
  - JSONB shapes match Task 3's TypeScript types field-for-field.
  
  Run: `grep -c "CREATE POLICY" shared/migrations/2026-11-16-player-modes.sql` (expected 10) and inspect with fresh eyes.

- [ ] **Step 4: Commit**
```bash
git add shared/schema.sql shared/migrations/2026-11-16-player-modes.sql
git commit -m "feat(db): player passes, maze events and island schedules with RLS"
```

---

### Task 5: Player data helpers and Paddle client

**Files:**
- Create: `dashboard/lib/player-data.ts`, `dashboard/lib/paddle.ts`, `dashboard/tests/paddle.test.ts`
- Modify: `dashboard/lib/supabase/server.ts` (add `createServiceClient`)

**Interfaces:**
- `player-data.ts` row types and helpers:
  - Types: `MazeEventRow`, `MazeMoment`, `IslandEventRow`, `IslandScheduleRow`, `PlayerPassRow`, `MazeSubscriptionRow`, `IslandSubscriptionRow`.
  - Reads: `listPublishedMazeEvents(supabase)`, `listAllMazeEvents(supabase)`, `listPublishedIslandEvents(supabase)`, `listAllIslandEvents(supabase)`, `getIslandEventBySlug(supabase, slug)`, `listPublishedIslandSchedules(supabase, eventId)`, `listIslandSchedules(supabase, eventId)`, `listMyPasses(supabase, discordId)`, `listMyMazeSubscriptions(supabase, discordId)`, `listMyIslandSubscriptions(supabase, discordId)`, `listAllPasses(supabase)`, `isPlayerAdmin(supabase): Promise<boolean>` (RPC `player_is_admin`).
  - Writes: `saveMazeEvent`, `deleteMazeEvent`, `saveIslandEvent`, `deleteIslandEvent`, `setIslandEventPublished`, `saveIslandSchedule` (increments `revision` on update), `deleteIslandSchedule`, `setIslandSchedulePublished`, `upsertMazeSubscription`, `upsertIslandSubscription`, `grantPass`, `revokePass`.
  - `grantPass(supabase, {discordId, kind, expiresAt})` computes expiry when omitted: `player_monthly` +30 d, `player_yearly` +365 d.
- `paddle.ts` (plain server module: no `next/*` imports and no `server-only` package, so Node's test runner can import it):
  - `paddleConfig(): { apiKey, webhookSecret, env, priceIds: Partial<Record<PlayerPlanKey,string>> } | null`
  - `verifyPaddleSignature(rawBody: string, signatureHeader: string | null, secret: string): boolean`
  - `paddlePlanFromCustomData(customData: Record<string, unknown>): { planKey: PlayerPlanKey; discordId: string } | null`
  - `createPaddleCheckout(input: { planKey: PlayerPlanKey; discordId: string; returnUrl: string }): Promise<{ url: string }>`
  - `passExpiry(planKey, startsAt: Date): Date` (30/365 days)
- `createServiceClient()` in `lib/supabase/server.ts` returns `createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY!)` from `@supabase/supabase-js`; throws when the key is missing.

- [ ] **Step 1: Write failing signature tests** (`dashboard/tests/paddle.test.ts`)
```ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { verifyPaddleSignature, paddlePlanFromCustomData, passExpiry } from '../lib/paddle.ts'

test('accepts a valid signature and rejects tampering/stale shape', () => {
  const body = '{"event_type":"transaction.completed"}'
  const ts = '1700000000'
  const secret = 'test_secret'
  const h1 = createHmac('sha256', secret).update(`${ts}:${body}`).digest('hex')
  assert.equal(verifyPaddleSignature(body, `ts=${ts};h1=${h1}`, secret), true)
  assert.equal(verifyPaddleSignature(body, `ts=${ts};h1=${'0'.repeat(64)}`, secret), false)
  assert.equal(verifyPaddleSignature(body, null, secret), false)
})

test('custom_data maps a plan and discord id', () => {
  assert.deepEqual(paddlePlanFromCustomData({ plan_key: 'player_yearly', discord_id: '123456789012345678' }),
    { planKey: 'player_yearly', discordId: '123456789012345678' })
  assert.equal(paddlePlanFromCustomData({ plan_key: 'nope', discord_id: '1' }), null)
  assert.equal(paddlePlanFromCustomData({ plan_key: 'player_monthly' }), null)
})

test('pass expiry follows the plan rules', () => {
  const start = new Date('2030-01-01T00:00:00Z')
  assert.equal(passExpiry('player_monthly', start).toISOString(), '2030-01-31T00:00:00.000Z')
  assert.equal(passExpiry('player_yearly', start).toISOString(), '2031-01-01T00:00:00.000Z')
})
```

- [ ] **Step 2: Run to verify failure** — `cd dashboard && node --test tests/paddle.test.ts` → FAIL module not found.

- [ ] **Step 3: Implement `player-data.ts` and `paddle.ts`**
  - Follow `lib/data.ts` conventions (`throwIfError`, `maybeSingle`, snake_case rows).
  - `paddle.ts`: `PADDLE_ENV === 'sandbox' ? 'https://sandbox-api.paddle.com' : 'https://api.paddle.com'`; create transaction with `items: [{ price_id, quantity: 1 }]`, `custom_data: { plan_key, discord_id }`, `checkout: { url: returnUrl }`; return `data.checkout.url`; throw a descriptive `Error` on non-2xx. Price ID env names: `PADDLE_PRICE_PLAYER_MONTHLY`, `PADDLE_PRICE_PLAYER_YEARLY`.
  - Signature: parse `ts=` and `h1=`, recompute HMAC-SHA256 of `` `${ts}:${rawBody}` ``, compare with `timingSafeEqual`, reject missing/malformed.
  - `createServiceClient` uses `SUPABASE_SERVICE_ROLE_KEY`; never import it from a client component.

- [ ] **Step 4: Verify** — `cd dashboard && node --test tests/paddle.test.ts && ./node_modules/.bin/tsc --noEmit` → PASS/exit 0.

- [ ] **Step 5: Commit**
```bash
git add dashboard/lib dashboard/tests
git commit -m "feat(player): supabase data helpers and paddle client"
```

---

### Task 6: Paddle checkout and webhook routes

**Files:**
- Create: `dashboard/app/api/paddle/checkout/route.ts`, `dashboard/app/api/paddle/webhook/route.ts`
- Modify: `dashboard/lib/supabase/server.ts` (only if Task 5 changed the helper signature)

**Interfaces:**
- Consumes: `createPaddleCheckout`, `paddlePlanFromCustomData`, `passExpiry`, `verifyPaddleSignature`, `createServiceClient`.
- Produces: `POST /api/paddle/checkout` → `{url}` or `{error}`; `POST /api/paddle/webhook` → 200 for handled/ignored, 400 for bad signature, 500 only for DB errors (so Paddle retries).

- [ ] **Step 1: Implement checkout route**
  - `export const runtime = 'nodejs'`; parse JSON `{planKey}`; validate against `PLAYER_PLAN_KEYS` (Player Pass only — team billing stays manual); read the signed-in user with `createClient()` (server, cookies) and `getDiscordUserId(user)`; 401 when absent.
  - When `paddleConfig()` is null → 503 `{error: 'Sales are not configured yet. Contact support and we will activate your pass manually.'}`.
  - `createPaddleCheckout({planKey, discordId, returnUrl: \`${origin}/player/hub?checkout=success\`})`; return `{url}`.

- [ ] **Step 2: Implement webhook route**
  - `export const runtime = 'nodejs'`; `const raw = await request.text()`; verify signature (`Paddle-Signature` header + `PADDLE_WEBHOOK_SECRET`); 400 on failure.
  - Parse JSON. Only `event_type === 'transaction.completed'` is handled; everything else returns 200 `{ok:true}` (renewals arrive as new completed transactions and extend access).
  - Extract `data.custom_data` → `paddlePlanFromCustomData`; null → 200 ignored. Extract `data.id` as `external_ref` and `data.customer_id` into `external_customer_id`.
  - Insert into `player_passes` via `createServiceClient()` with `source: 'paddle'`, `external_ref`, `external_customer_id`, `kind: planKey`, `expires_at: passExpiry(planKey, now)`. On unique-violation (`23505`) return 200 (idempotent). A renewal transaction is a new row, so effective access is the latest expiry.
  - Never log secrets; log only event type, transaction id and plan key.

- [ ] **Step 3: Verify build**

Run: `cd dashboard && ./node_modules/.bin/tsc --noEmit && npm run build` — expected exit 0. Confirm both routes appear in the build output.
Manual (documented, not runnable here): with sandbox env set, `curl -X POST` checkout as a signed-in session returns a Paddle checkout URL; Paddle webhook simulator delivers to `/api/paddle/webhook` and a pass row appears.

- [ ] **Step 4: Commit**
```bash
git add dashboard/app/api dashboard/lib/supabase
git commit -m "feat(payments): paddle checkout and webhook entitlement activation"
```

---

### Task 7: Public player pages

**Files:**
- Create: `dashboard/app/player/layout.tsx`, `dashboard/app/player/page.tsx`, `dashboard/app/player/maze/page.tsx`, `dashboard/app/player/islands/page.tsx`, `dashboard/app/player/islands/[slug]/page.tsx`
- Create: `dashboard/components/player/player-nav.tsx`, `dashboard/components/player/sign-in-button.tsx`, `dashboard/components/player/buy-button.tsx`, `dashboard/components/player/maze-timeline.tsx`, `dashboard/components/player/island-schedule-list.tsx`
- Modify: `dashboard/components/landing.tsx` (link "Individual alerts" already added in Task 2)

**Interfaces:**
- Consumes: `listPublishedMazeEvents`, `listPublishedIslandEvents`, `getIslandEventBySlug`, `listPublishedIslandSchedules`, `buildMazeMoments`, `upcomingMazeMoments`, `upcomingPings`, `PLAYER_PLANS`, `playerPlanPrice`, `SEPARATE_ANCHOR`.
- Produces: public routes `/player`, `/player/maze`, `/player/islands`, `/player/islands/[slug]`; sign-in redirects to `/auth/callback?next=/player/hub`; `BuyButton` posts to `/api/paddle/checkout` and redirects to `url`; on 401 it starts the Discord sign-in flow, on 503 it shows the "sales not configured" message inline.

- [ ] **Step 1: Build the shell and nav**
  - `player/layout.tsx` wraps children in the existing visual language (ink-950, blueprint background) and renders `PlayerNav` (links Overview/Maze/Islands, sign-in/sign-out, "Player Hub" when signed in, "Team dashboard" link).
  - `sign-in-button.tsx`: `signInWithOAuth({ provider: 'discord', options: { redirectTo: \`${origin}/auth/callback?next=/player/hub\` } })`.

- [ ] **Step 2: Build `/player` (one decision, exact numbers)**
  - Hero states the single offer: maze discount DMs + island skip pings, one pass. Live strip: next maze discount countdown and next island event title/window (value before the wall).
  - Pricing block: one plan, monthly/yearly switch defaulting to **yearly**; yearly card shows "billed $49/year · ≈$4.08/mo" and the computed saving vs 12 × $6; both cards show the strike-through separate-cost anchor (`SEPARATE_ANCHOR` — maze + islands separately would be $10/mo).
  - CTA microcopy and exact totals: "Start my pass — $49/year" / "Start my pass — $6/month" (no "Subscribe").
  - Risk-reversal timeline directly beside the CTA: "Today: instant access → Day 6: renewal reminder DM → Day 7: card charged → Cancel anytime before renewal; access stays to the end." Show the exact next-charge date once signed in.
  - Feature bullets: what arrives when (maze discount moments; island skip times +2 min; local time; one DM channel), and "Takes about 2 taps after Discord login".
  - Empty states when no events are published.

- [ ] **Step 3: Build `/player/maze`**
  - Server component reads the next published maze event; `MazeTimeline` client component renders all moments with `formatDateTime` (local) and marks next/past; a "next window closes in …" line is computed from data (factual).
  - The same single `PlanPicker`/`BuyButton` component as `/player` (no second pricing UI). FAQ one-liners: when DMs arrive, how to stop them, cancellation.

- [ ] **Step 4: Build `/player/islands` and `/player/islands/[slug]` with pre-login configuration**
  - List page: published events (title, kind, window, published schedule count) → detail links; empty state.
  - Detail page: `notFound()` when missing/unpublished. `island-schedule-list.tsx` shows published variants (name, target node, buffer, shift, steps count, total gems) and their local ping times. A variant selector defaults to the recommended variant (lowest buffer / closest target) and persists the choice in `localStorage` (`player:island-schedule:<eventId>`), so the visitor configures "my schedule" before login; `BuyButton` reuses that selection after signup and the hub restores it.
  - One buy surface (the Player Pass) — no event pass.

- [ ] **Step 5: Verify and commit**

Run: `cd dashboard && ./node_modules/.bin/tsc --noEmit && npm run build` — expected exit 0.
```bash
git add dashboard/app/player dashboard/components/player
git commit -m "feat(player): public maze and islands landing pages with pre-login schedule preview"
```

---

### Task 8: Player Hub and auth routing

**Files:**
- Create: `dashboard/app/player/hub/page.tsx`
- Modify: `dashboard/middleware.ts`, `dashboard/components/server-picker.tsx` (Player Hub link already added in Task 2), `dashboard/components/guild-shell.tsx` (Player Hub nav already added in Task 2)

**Interfaces:**
- Consumes: session + `getDiscordUserId`, `listMyPasses`, `listMyMazeSubscriptions`, `listMyIslandSubscriptions`, `listPublishedMazeEvents`, `listPublishedIslandEvents`, `listPublishedIslandSchedules`, `upsertMazeSubscription`, `upsertIslandSubscription`, `upcomingMazeMoments`, `upcomingPings`, `isPlayerAdmin`, `PLAYER_PLANS`, `playerPlanPrice`.
- Produces: `/player/hub` protected by middleware; `/player/admin*` protected by middleware and additionally gated by `isPlayerAdmin()` in the page.

- [ ] **Step 1: Protect the authenticated routes**
  - `middleware.ts` matcher becomes `['/dashboard', '/dashboard/:path*', '/player/hub', '/player/admin', '/player/admin/:path*']`, same behavior (no session → redirect `/`).

- [ ] **Step 2: Build the hub**
  - Header: account name, sign out, "Team dashboard" link, "Admin" link when `isPlayerAdmin()`.
  - **Onboarding checklist (goal gradient):** three steps "Choose schedule", "Connect Discord", "Alerts on", pre-filled from what already exists so a first visit starts at ≥33% (schedule selection or server sharing), never 0%. Completing a step animates the bar and the next step is highlighted. "Connect Discord" uses `NEXT_PUBLIC_ISLANDS_DISCORD_INVITE` and states exactly why: "The bot must share a server with you to DM you."
  - **My pass card:** plan label, status, "Next charge" exact date, "Manage my pass" (Paddle receipt email's subscription link, explained in one line), and an upsell to yearly only when on monthly (computed saving). Empty state: one CTA "Start my pass" with the exact price — no plan-table decision.
  - **Maze section:** next 3 discount moments (local time) from the published event; "My alerts" `Toggle` bound to `maze_subscriptions.alerts_enabled` (create row on first toggle); if no active pass show the same single `BuyButton`.
  - **Islands section:** per published event, a `<select>` of published variants defaulting to the recommendation or the pre-login `localStorage` pick (restored and cleared after save); saved via `upsertIslandSubscription`; "My pings" toggle; next 3 ping times from `upcomingPings`; if no active pass show the same single `BuyButton`.
  - `?checkout=success` shows "Payment received — activating your pass (usually under a minute)" and refetches once after 5 s; the exact charge and plan are shown, never a fake success when no pass appears (after refetch, show "Still activating — contact support if this persists").

- [ ] **Step 3: Verify and commit**

Run: `cd dashboard && ./node_modules/.bin/tsc --noEmit && npm run build` — expected exit 0.
```bash
git add dashboard/app/player/hub dashboard/middleware.ts
git commit -m "feat(player): player hub with pass card, onboarding checklist and alert controls"
```

---

### Task 9: Player admin — maze events, island events, ladders, schedules

**Files:**
- Create: `dashboard/app/player/admin/page.tsx`, `dashboard/components/player/admin-guard.tsx`, `dashboard/components/player/ladder-editor.tsx`, `dashboard/components/player/schedule-generator.tsx`
- Modify: `dashboard/app/player/hub/page.tsx` (Admin link already added in Task 8)

**Interfaces:**
- Consumes: `isPlayerAdmin`, `listAllMazeEvents`, `saveMazeEvent`, `deleteMazeEvent`, `listPublishedIslandEvents`/`listAllIslandEvents`, `saveIslandEvent`, `deleteIslandEvent`, `setIslandEventPublished`, `listIslandSchedules`, `saveIslandSchedule`, `deleteIslandSchedule`, `setIslandSchedulePublished`, `FIXTURE_LADDER`, `parseLadder`, `generateSchedule`, `buildMazeMoments`, `formatDateTime`.
- Produces: admin UI at `/player/admin` with three sections. A non-admin sees a "Not an operator account" card (no data fetches beyond the guard).

- [ ] **Step 1: Build the admin guard and page skeleton**
  - `admin-guard.tsx`: client component that resolves the session, calls `isPlayerAdmin`, renders `children` or a locked card with the bootstrap SQL hint (`INSERT INTO player_admins …`).
  - Admin page: tabs "Maze event", "Island events", "Schedules" (local state), with refresh-on-write and feedback alerts.

- [ ] **Step 2: Maze event editor**
  - Fields: title, type select (7d/3d), start/end (`datetime-local`), published toggle.
  - On save: `buildMazeMoments(start, end, type)` → store `moments` with the row; show the resulting timeline; delete with confirm.

- [ ] **Step 3: Island event editor**
  - Fields: title, kind (`cells`/`vault`/`relics`), slug (auto-slug from title, editable, uniqueness error surfaced), start/end, published toggle, "Load fixture ladder" button.
  - `LadderEditor`: table rows (label, cells, 6 counts, progress_total, price, ignored), add/remove row, paste import textarea accepting one node per line `label,cells,gold,food,fight,breed,hatch,pvp,progress_total,price`; validation via `parseLadder` with inline error naming the node; natural-time column via `nodeNaturalMinutes`; Save ladder writes the event row.

- [ ] **Step 4: Schedule generator**
  - Inputs: name, target node select (non-ignored nodes), buffer hours (0/7/custom), shift minutes; Preview calls `generateSchedule` with `window_minutes = (end-start)/60000` and shows each step with local ping time; Save upserts (`revision` increments) with `published` toggle.
  - List existing schedules with target/buffer/shift/steps/gems, publish toggle, delete. Copy explaining that publishing exposes it on `/player/islands/[slug]`.

- [ ] **Step 5: Verify and commit**

Run: `cd dashboard && ./node_modules/.bin/tsc --noEmit && npm run build` — expected exit 0.
```bash
git add dashboard/app/player/admin dashboard/components/player
git commit -m "feat(player): operator admin for maze events, ladders and schedules"
```

---

### Task 10: Player admin — pass grant/revoke

**Files:**
- Create: `dashboard/app/player/admin/passes/page.tsx`
- Modify: `dashboard/app/player/admin/page.tsx` (link to passes tab)

**Interfaces:**
- Consumes: `listAllPasses`, `grantPass`, `revokePass`, admin guard, `PLAYER_PLANS`.
- Produces: `/player/admin/passes` for comps, support and manual Paddle-missing sales.

- [ ] **Step 1: Build the page**
  - Grant form: Discord user ID (validate `isSnowflake`), plan select (`PLAYER_PLAN_KEYS`: monthly/yearly), optional expiry date (defaults: +30 d / +365 d); submit via `grantPass`, refresh list.
  - Pass table: discord ID, plan label, status, source, starts/expires, next-charge/expiry, revoke button with confirm.
  - Tabs: Active vs Expired/Revoked.

- [ ] **Step 2: Verify and commit**

Run: `cd dashboard && ./node_modules/.bin/tsc --noEmit && npm run build` — expected exit 0.
```bash
git add dashboard/app/player/admin/passes
git commit -m "feat(player): operator pass grant and revoke"
```

---

### Task 11: Bot maze DM alerts

**Files:**
- Create: `bot/maze_logic.py`, `bot/pass_logic.py`, `tests/__init__.py`, `tests/test_maze_logic.py`, `tests/test_pass_logic.py`
- Modify: `bot/cogs/maze.py` (full rewrite)

**Interfaces:**
- `maze_logic.py`:
  - `moment_key(event_id: int, percent: str, at_iso: str) -> str`
  - `due_moments(moments: list[dict], now: datetime, sent: list[str], grace_minutes: int = 60) -> list[dict]`
  - `next_moments(moments: list[dict], now: datetime, limit: int = 3) -> list[tuple[dict, datetime]]`
  - pure stdlib only (datetime), imported by the cog and by unittest.
- `pass_logic.py`:
  - `pass_active(passes: list[dict], now: datetime) -> bool`
  - One Player Pass covers both products: true when any pass has `status == 'active'`, `starts_at <= now`, and `expires_at is None or expires_at > now`, with `kind` in `('player_monthly','player_yearly')`. Pure stdlib, shared by both cogs.
- `cogs/maze.py`: `class MazeAlerts(commands.Cog)` with `cog_load`/`cog_unload`/`_reconcile_loop`/`_reconcile`, no chat commands, no per-guild scheduling.

- [ ] **Step 1: Write failing unittest**
  Both test files begin with:
  ```python
  import sys
  from pathlib import Path
  sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bot"))
  ```
  so `maze_logic`/`pass_logic` import from the repo root.
  `tests/test_maze_logic.py`:
```python
import unittest
from datetime import datetime, timezone, timedelta
from maze_logic import moment_key, due_moments, next_moments

class MazeLogicTests(unittest.TestCase):
    def test_due_and_grace(self):
        now = datetime(2030, 1, 1, tzinfo=timezone.utc)
        moments = [{"percent": "10%", "at": (now - timedelta(minutes=5)).isoformat()}]
        self.assertEqual(len(due_moments(moments, now, [])), 1)
        old = [{"percent": "10%", "at": (now - timedelta(minutes=90)).isoformat()}]
        self.assertEqual(due_moments(old, now, []), [])

    def test_dedupe_and_next(self):
        now = datetime(2030, 1, 1, tzinfo=timezone.utc)
        at = (now - timedelta(minutes=1)).isoformat()
        moments = [{"percent": "20%", "at": at}]
        key = moment_key(7, "20%", at)
        self.assertEqual(due_moments(moments, now, [key]), [])
        future = [{"percent": "20%", "at": (now + timedelta(minutes=30)).isoformat()}]
        self.assertEqual(len(next_moments(future, now)), 1)
```
`tests/test_pass_logic.py`:
```python
import unittest
from datetime import datetime, timezone, timedelta
from pass_logic import pass_active

NOW = datetime(2030, 1, 1, tzinfo=timezone.utc)

class PassLogicTests(unittest.TestCase):
    def test_active_window(self):
        p = {"kind": "player_monthly", "status": "active", "starts_at": (NOW - timedelta(days=1)).isoformat(), "expires_at": (NOW + timedelta(days=1)).isoformat()}
        self.assertTrue(pass_active([p], NOW))
        self.assertTrue(pass_active([{**p, "kind": "player_yearly"}], NOW))
        self.assertFalse(pass_active([{**p, "status": "revoked"}], NOW))
        self.assertFalse(pass_active([{**p, "expires_at": (NOW - timedelta(seconds=1)).isoformat()}], NOW))
        self.assertFalse(pass_active([], NOW))

    def test_one_pass_covers_everything(self):
        p = {"kind": "player_yearly", "status": "active", "starts_at": NOW.isoformat(), "expires_at": None}
        self.assertTrue(pass_active([p], NOW))
        self.assertFalse(pass_active([{**p, "kind": "something_else"}], NOW))
```

- [ ] **Step 2: Run to verify failure** — `python3 -m unittest tests.test_maze_logic -v` → ImportError.

- [ ] **Step 3: Implement the cog reconcile**
  - Every 60 s: select published `maze_events`; for each, `due_moments`; if none continue.
  - Fetch candidate passes (status `active`, kind `player_monthly`/`player_yearly`, not expired) → group by `discord_id`; for each candidate use `pass_active(passes_for_user, now)` before sending.
  - For each active pass holder with a due moment: fetch/insert `maze_subscriptions` row for that event (`alerts_enabled` default true); skip when disabled; skip when key in `sent_moments`; `user = bot.get_user(id) or await bot.fetch_user(id)`; `await user.send(...)`; then append key (cap 200) and clear `last_error`; on `discord.HTTPException`/`Forbidden` store a short `last_error` and continue.
  - Message copy: `🗺️ **Maze 20% discount** now — ends <t:…:R>. Claim before the next reset.` plus event title; all DB calls in `asyncio.to_thread`.
  - Delete the old command surface (`!maze start/status/stop/ping`) and guild schedule code; the platform event now owns that timeline. Leave the legacy `maze_schedules` table untouched (unused, no data loss).

- [ ] **Step 4: Verify** — `python3 -m unittest tests.test_maze_logic tests.test_pass_logic -v` PASS; `python3 -m py_compile bot/cogs/maze.py bot/maze_logic.py bot/pass_logic.py` exit 0.

- [ ] **Step 5: Commit**
```bash
git add bot/cogs/maze.py bot/maze_logic.py bot/pass_logic.py tests
git commit -m "feat(bot): DM maze discount alerts to player pass holders"
```

---

### Task 12: Bot islands DM pings and `!island status`

**Files:**
- Create: `bot/island_logic.py`, `bot/cogs/island.py`, `tests/test_island_logic.py`
- Modify: `bot/main.py` (premium gate exemption)

**Interfaces:**
- Consumes: `pass_logic.pass_active` for entitlement checks; `island_events`/`island_schedules`/`island_subscriptions` JSON shapes from Task 4.
- `island_logic.py`:
  - `PING_CUSHION_MINUTES = 2`
  - `ping_key(revision: int, seq: int) -> str` → `f"{revision}:{seq}"`
  - `due_steps(steps, event_start: datetime, revision: int, now: datetime, sent: list[str], grace_minutes: int = 60) -> list[dict]`
  - `next_pings(steps, event_start: datetime, now: datetime, limit: int = 3) -> list[tuple[dict, datetime]]`
- `cogs/island.py`: `class ProgressiveIslands(commands.Cog)` with `cog_load`, `_reconcile_loop`, `_reconcile`, `_deliver`, `@commands.command(name="island")` status.
- `bot/main.py`: `premium_gate` returns `True` when `ctx.command is not None and ctx.command.qualified_name == "island"` (after the developer and DM branches).

- [ ] **Step 1: Write failing unittest** (`tests/test_island_logic.py`; start it with the same `sys.path.insert(0, …/bot)` preamble as Task 11)
```python
import unittest
from datetime import datetime, timezone, timedelta
from island_logic import ping_key, due_steps, next_pings

class IslandLogicTests(unittest.TestCase):
    def test_cushion_due_and_grace(self):
        start = datetime(2030, 1, 1, tzinfo=timezone.utc)
        steps = [{"seq": 1, "kind": "skip", "node_label": "x50", "at_minutes": 60, "gems": 500}]
        self.assertEqual(due_steps(steps, start, 3, start + timedelta(minutes=62), []), steps)
        self.assertEqual(due_steps(steps, start, 3, start + timedelta(minutes=61), []), [])
        self.assertEqual(due_steps(steps, start, 3, start + timedelta(minutes=200), []), [])

    def test_revision_dedupe(self):
        start = datetime(2030, 1, 1, tzinfo=timezone.utc)
        steps = [{"seq": 1, "kind": "collect", "node_label": "x20", "at_minutes": 80, "gems": 0}]
        sent = [ping_key(3, 1)]
        self.assertEqual(due_steps(steps, start, 3, start + timedelta(minutes=82), sent), [])
        self.assertEqual(due_steps(steps, start, 4, start + timedelta(minutes=82), sent), steps)

    def test_next_pings_are_future_and_limited(self):
        start = datetime(2030, 1, 1, tzinfo=timezone.utc)
        steps = [{"seq": i, "kind": "skip", "node_label": f"n{i}", "at_minutes": i * 60, "gems": None} for i in range(1, 6)]
        nxt = next_pings(steps, start, start + timedelta(minutes=130), 3)
        self.assertEqual([s["seq"] for s, _ in nxt], [3, 4, 5])
```

- [ ] **Step 2: Run to verify failure** — `python3 -m unittest tests.test_island_logic -v` → ImportError.

- [ ] **Step 3: Implement cog**
  - Reconcile every 60 s: select published `island_events`; for each select published `island_schedules` with `steps`, and `island_subscriptions` for the event; fetch candidate passes with `status='active'` into a dict by `discord_id`.
  - Entitlement: `pass_active(passes_for_user, now)` — the one Player Pass covers both island pings and maze alerts.
  - Skip `pings_enabled=false`; due via `due_steps`; DM: `⏱ **Skip {seq}/{total} — {node_label}** — now. Expected gems: {gems or 'shown in game'}. Pings are ~2 min after the collection window.`; append `ping_key(revision, seq)` capped at 200 on success; store `last_error` on failure; never crash the loop (`except Exception` logs).
  - `!island status` (no `guild_only`): show live published events, the caller's pass state, chosen schedule name, and `next_pings` rendered `<t:{epoch}:R>`; if no pass, a line explaining the dashboard URL.
  - Import `database.supabase`; all DB calls inside `asyncio.to_thread`.

- [ ] **Step 4: Verify** — `python3 -m unittest tests.test_island_logic -v` PASS; `python3 -m py_compile bot/cogs/island.py bot/island_logic.py bot/main.py` exit 0; `python3 -m unittest discover -s tests -v` PASS.

- [ ] **Step 5: Commit**
```bash
git add bot/cogs/island.py bot/island_logic.py bot/main.py tests
git commit -m "feat(bot): DM island skip-time pings and island status command"
```

---

### Task 13: README, runbook and full verification

**Files:**
- Create: `dashboard/.env.example`
- Modify: `README.md`

**Interfaces:**
- Produces: operator runbook covering migration, admin bootstrap, Paddle product/price setup, webhook URL, deploy envs, and the end-to-end manual checklist.

- [ ] **Step 1: Write `dashboard/.env.example`**
```
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
SUPABASE_SERVICE_ROLE_KEY=
PADDLE_ENV=sandbox
PADDLE_API_KEY=
PADDLE_WEBHOOK_SECRET=
PADDLE_PRICE_PLAYER_MONTHLY=
PADDLE_PRICE_PLAYER_YEARLY=
NEXT_PUBLIC_ISLANDS_DISCORD_INVITE=
```

- [ ] **Step 2: Rewrite README sections**
  - Features: Team War; Individual Player Pass (maze alerts + islands pings). No race, no per-product passes.
  - Setup order: (1) run `shared/migrations/2026-11-16-remove-race.sql`, (2) run `shared/migrations/2026-11-16-player-modes.sql`, (3) insert the operator row into `player_admins`, (4) set envs. Warning: do **not** re-run `shared/schema.sql` on a live DB until the guild-admin sync follow-up lands.
  - Paddle runbook: create **two** prices on one Player Pass product (monthly $6/₹299, yearly $49/₹2,499), copy price IDs into env, set webhook to `https://<domain>/api/paddle/webhook`, test with sandbox simulator; manual grant path when sales are not configured. Cancellation/renewal is managed from Paddle's receipt email.
  - Operator workflow: `/player/admin` → create maze event (moments auto-built) → create island event → load fixture ladder → generate schedules → publish → verify `/player` and `/player/islands/[slug]` (pre-login preview + schedule picker + exact CTA totals) → buy in sandbox → confirm pass and next-charge date in `/player/hub` → confirm bot DM in a shared guild.
  - UX acceptance checklist (from the Behavioral UX guide): one offer only; exact figure in every CTA; computed yearly equivalence; strike-through separate-price anchor; renewal timeline beside the CTA; previews before login; schedule pick survives signup; checklist never starts at 0%; ownership microcopy; urgency text strictly data-derived.
  - Bot deployment: existing bot env (`DISCORD_TOKEN`, `SUPABASE_URL`, `SUPABASE_SECRET_KEY`) unchanged; cogs auto-load.
  - Pricing table from Global Constraints + note that prices are constants in `player-pricing.ts`/`pricing.ts`.

- [ ] **Step 3: Full verification gate**

Run, from the repo root:
```bash
cd dashboard && npm test && ./node_modules/.bin/tsc --noEmit && npm run build
cd ..
python3 -m unittest discover -s tests -v
python3 -m py_compile bot/main.py bot/database.py bot/maze_logic.py bot/pass_logic.py bot/cogs/maze.py bot/island_logic.py bot/cogs/island.py bot/cogs/war.py bot/cogs/admin.py
grep -rniE "race|ocr_engine" bot dashboard/app dashboard/components dashboard/lib shared/schema.sql README.md --include=*.py --include=*.ts --include=*.tsx --include=*.sql --include=*.md || echo "race-free"
git status --short
```
Expected: npm test PASS; tsc exit 0; build exit 0 (routes `/player*`, `/api/paddle/*` present); unittest PASS; py_compile exit 0; `race-free`; only intentional files changed.

- [ ] **Step 4: Commit**
```bash
git add README.md dashboard/.env.example
git commit -m "docs: team/individual modes runbook, pricing and deploy notes"
```

---

## Execution notes

- Tasks 1–2 are independent of the new product; start there so the dashboard is coherent before player pages exist.
- Tasks 3–5 define all shared interfaces; do not start 6–12 until they compile.
- Tasks 7–10 depend on Task 5's helpers; Task 6 depends on Task 5's `paddle.ts`.
- Tasks 11–12 are independent of each other but both depend on Task 4's schema and the JSON shapes fixed in Task 3.
- Paddle and Discord cannot be exercised in this sandbox (network blocked, no keys). Manual checks belong to the runbook; automated verification is the test/type/build gate above.
- Payment activation is idempotent by `(source, external_ref)`; when adding Cashfree later, reuse the same `player_passes` table with `source='cashfree'`.
