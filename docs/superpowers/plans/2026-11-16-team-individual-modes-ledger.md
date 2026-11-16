# Ledger — Team + Individual Modes implementation

Plan: `docs/superpowers/plans/2026-11-16-team-individual-modes.md`
Spec: `docs/superpowers/specs/2026-11-16-team-individual-modes-design.md`
Mode: Native execution (owner-approved). No per-task commits; see ruling 1.

Task 1: complete — race removed from bot, dashboard, schema, README; migration `2026-11-16-remove-race.sql`; gates `tsc` exit 0, `py_compile` exit 0, race grep clean.
Task 2: complete — team dashboard war-only, maze page/data removed, Player Hub entry in shell/server picker/landing, team price $4/$35 · ₹199/₹1,799; `tsc` exit 0.
Task 3: complete — `lib/island.ts`, `lib/maze.ts`, `lib/player-pricing.ts`, fixture ladder, 10 node tests; `npm test` 13/13 pass.
Task 4: complete — player tables + RLS migration and schema mirror; 10 policies, partial unique external-ref index, RPC `player_is_admin`.
Task 5: complete — `lib/player-data.ts`, `lib/paddle.ts`, `createServiceClient`; paddle tests 3/3.
Task 6: complete — `/api/paddle/checkout` and `/api/paddle/webhook` with HMAC verification, idempotent activation.
Task 7: complete — public `/player`, `/player/maze`, `/player/islands`, `/player/islands/[slug]`; pre-login schedule picker + local times + bundle anchor + renewal timeline.
Task 8: complete — `/player/hub` with pass card, onboarding checklist (20% baseline), maze/island toggles, schedule picker, next pings; middleware protects hub/admin.
Task 9: complete — `/player/admin` maze event CRUD, fixture ladder loader, ladder editor/paste import, schedule generator/preview/publish.
Task 10: complete — `/player/admin/passes` grant/revoke for monthly/yearly Player Pass.
Task 11: complete — `bot/maze_logic.py`, `bot/pass_logic.py`, maze cog rewritten to DM Player Pass holders, dedupe + grace + last_error; 4 unittest cases pass.
Task 12: complete — `bot/island_logic.py`, island cog with DM pings + `!island status`, premium gate exemption; 3 unittest cases pass.
Task 13: complete — README/runbook, `.env.example`; full gate: `npm test` 13/13, `tsc` 0, `next build` 0 (routes present), `unittest` 7/7, `py_compile` 0, race grep clean.

## Rulings

- Ruling: do not create git commits — the working tree already contains the owner's large uncommitted dashboard refactor, and `git add <file>` would capture unrelated changes under an agent commit. All work stays in the working tree for owner review. Cost if wrong: owner must commit manually; no history per task.
- Ruling: `race_channel_id` is dropped by the remove-race migration (not just ignored) to honour "delete race everywhere". Cost if wrong: column/values lost unless a backup exists; re-addable via SQL.
- Ruling: legacy `maze_schedules` and `player_ping_settings` tables are left intact but unused instead of dropped. Cost if wrong: two dead tables; no live data loss.
- Ruling: team billing stays on the existing manual flow; Paddle is wired for the Player Pass only, as approved. Cost if wrong: team customers still need manual activation.
- Ruling: Player Pass cancellation/management points at the Paddle receipt-email link; no customer-portal-session API in v1. Cost if wrong: one extra step for players; `external_customer_id` is already stored for a future portal route.
- Ruling: `!maze` commands were removed entirely (maze is now alert-only); `!island status` remains for players. Cost if wrong: no manual `!maze ping` test path; the admin page + sandbox event covers testing.
- Ruling: Node test imports use explicit `.ts` extensions with `allowImportingTsExtensions`; Next build accepts this. Cost if wrong: test-only syntax; no production impact.
- Ruling: `isPlayerAdmin` returns false on RPC error, so a DB without the migration shows the "not an operator" card rather than crashing. Cost if wrong: a transient DB error looks like denial; retry/refresh fixes.

## Fresh-context review (round 1) and fixes

Reviewer gates: npm test 13/13, tsc 0, unittest 7/7. Findings addressed:

- CRITICAL identity forgeability: new SQL `current_discord_id()` reads `auth.identities.identity_data->>'sub'` (immutable, provider-scoped) instead of `user_metadata.provider_id`; every player RLS policy and `is_player_admin()` now use it. `getDiscordUserId` prefers the identity `sub` too. Files: both SQL files, `dashboard/lib/discord.ts`.
- CRITICAL paying path never subscribed: hub now persists the pre-login schedule pick (or first published variant) as `island_subscriptions` once a pass is active, so the bot has something to DM. `app/player/hub/page.tsx`.
- Maze alert default mismatch: hub toggle now defaults to on when no `maze_subscriptions` row exists, matching the bot.
- Island DM copy now distinguishes `Collect` vs `Skip` and never says "gems ~0" for collect steps.
- Renewal copy no longer promises a reminder DM; timeline says Paddle emails the receipt; added the "about 2 taps after login" effort line.
- Signed-out hub no longer redirects to the team landing: `/player/hub` dropped from the middleware matcher and renders a Discord sign-in card with `next=/player/hub`.
- Local-time rendering: new `LocalDate` client component used on all public server pages; PlanPicker and SchedulePreview detect currency after mount, removing hydration/timezone mismatches.
- Webhook: expiry starts from the transaction `created_at`; webhook needs only `PADDLE_WEBHOOK_SECRET` (`paddleConfig` no longer requires the API key); price ID is validated against the plan before activation.
- Checkout polling now retries up to six times (30 s) and shows an explicit "contact support with receipt" message instead of one 5 s reload.
- Minor cleanups: dead `NAV_ITEMS` removed, landing mock nav/data updated, `Object.hasOwn` for kind checks, schedule preview invalidates on input edits, admin pass counts ignore expired rows, island shift clamps 2 minutes before the event end so its ping is not dropped.

Deferred with ledger entries (not blocking):
- Paddle customer portal route (cancellation stays on the receipt link).
- Revision-bump re-sends inside the grace window if an operator regenerates a schedule mid-event.
- No route-level webhook test (helper signature/mapping tests exist; Paddle/Discord are offline in this sandbox).
- Legacy `maze_schedules`/`player_ping_settings` tables retained unused.

## Round 2 — runtime bug on the public player pages + live-project state

Found because the Task 13 gate (`next build`) cannot catch it: every public `/player*`
page is `force-dynamic`, so the build never renders them.

- CRITICAL runtime 500 on `/player`, `/player/maze`, `/player/islands`, `/player/islands/[slug]`:
  those pages are server components and called `buttonClass()` imported from
  `components/ui.tsx`, which is marked `'use client'`. Importing a plain function from a client
  module into a server component yields a client reference, not the function, so SSR died with
  `TypeError: buttonClass is not a function`. Fix: new server-safe module
  `dashboard/lib/styles.ts` holds `buttonClass` + `ButtonVariant`/`ButtonSize`; `ui.tsx`
  re-exports it for client consumers; the four server pages import it from `@/lib/styles`.
- Verified after fix (`next dev` on :3001, clean `.next`): `/` 200, `/player` 200,
  `/player/maze` 200, `/player/islands` 200, `/player/islands/<unknown>` 404,
  `/player/hub` 200, `/player/admin` 307, zero server errors.
  Gates re-run: `tsc` 0, `npm run build` 0 (all `/player*` routes present), `npm test` 13/13,
  `unittest` 7/7, `py_compile` 0.
- Do not run `npm run build` while `next dev` is running: both share `.next` and the dev server
  then 500s with `Cannot find module './vendor-chunks/@supabase.js'` until `.next` is cleared.
- Live Supabase project `htsujoalhtyofskrrwec`: connection works, but the migrations from the
  README Setup step have NOT been applied. `GET /rest/v1/` (service-role key) lists 18 tables:
  `aliases guilds maze_events maze_pings maze_schedules maze_settings player_ping_settings
  race_logs race_sheets race_state team_captains team_players teams users war_logs war_settings
  warnings wars`. Missing: `player_admins`, `island_events`, `island_schedules`, `player_passes`,
  `maze_subscriptions`, `island_subscriptions`, plus `current_discord_id()`,
  `is_player_admin()`, `player_is_admin()` and all 10 player policies. `race_*` still present.
  Consequence: the individual landing pages render their "nothing published yet" empty states.
  Applying DDL needs the project DB password or a Supabase PAT; the service-role key cannot run DDL.
- Local dev on this machine needed a DNS override: the ISP DNS hijacks `*.supabase.co` to
  `106.51.255.28` (an ACT broadband address) and the connection hangs. `/etc/hosts` now maps
  `htsujoalhtyofskrrwec.supabase.co -> 104.18.38.10` (the real Cloudflare edge).

## Round 3 — live Supabase migrations applied

Connection path: `db.htsujoalhtyofskrrwec.supabase.co` is **IPv6-only** (AAAA
`2406:da14:1d4f:7400:...`, Tokyo) and this machine has no IPv6, so the direct host is unusable.
The working IPv4 route is the Supavisor pooler
`aws-0-ap-northeast-1.pooler.supabase.com:6543` with user `postgres.htsujoalhtyofskrrwec`
(project region Tokyo = ap-northeast-1). `psql` was installed with `apt install postgresql-client`.

Applied on 2026-11-16, one transaction, `-v ON_ERROR_STOP=1 -1`:

1. `2026-11-16-remove-race.sql` — `race_state` dropped, `guilds.race_channel_id` dropped.
   Backups first in `/tmp/supabase-backup/before-{maze_events,race_state,guilds}.sql`
   (race_state had 1 row; guild `1322740288678002698` was the only non-null race_channel_id).
2. `2026-11-16-player-modes.sql` — 6 tables, 3 functions, 10 policies, grants.

Blocker found and fixed inside the migration: the live DB still had the **retired** `maze_events`
shape (`status/source/note/confirmed_by_*`, no `title/moments/published`). `CREATE TABLE IF NOT
EXISTS` would have silently kept it, leaving every player page querying columns that do not exist.
The table had 0 rows, 0 foreign keys and 0 dependent objects, so it was dropped and recreated from
the migration. To stop the next environment repeating this, the migration now starts with a guarded
`DO $$` block: drop only when the retired shape is present **and** the table is empty, otherwise
`RAISE EXCEPTION` so nobody loses real rows. Re-running the file end-to-end exits 0 (idempotent).

Verification after apply:

- `information_schema`: 24 public tables (18 before + 6 player tables); `maze_events` columns are
  `id, title, event_start, event_end, maze_type, moments, published, created_at, updated_at`.
- functions `current_discord_id()`, `is_player_admin()`, `player_is_admin()` present; the 10 player
  policies listed in `pg_policies`.
- anon REST `GET /rest/v1/<each player table>` → 200 `[]`; `rpc/player_is_admin` → 200 `false`.
- Next dev server on :3001: `/player`, `/player/maze`, `/player/islands`, `/player/hub` all 200,
  zero server errors.

Still open (needs the owner, not code):

- README Setup step 2 — the first `player_admins` row needs the owner's Discord user id.
  Until then `/player/admin` has no operator and the public pages have no published event.
- `race_logs` and `race_sheets` still exist (0 rows each); the remove-race migration only drops
  `race_state` + `race_channel_id`. Decide whether to drop them too.
