# Individual Progressive Islands — design

**Date:** 2026-11-16 · **Status:** awaiting owner approval
**Supersedes:** `2026-11-11-progressive-islands-design.md` for the individual-player product (that document's ladder/generation model is reused; its role-ping, guild-scoped, bot-command surface is not).

## Goal

Sell Progressive Islands skip-time pings to **individual players**, independent of any alliance server's
subscription. A player logs in with Discord on a public landing page, picks a schedule for the live event,
pays (manually at first, Paddle/Cashfree later), and receives a **DM** at every skip time +2 minutes.

## Decisions already made with the owner

| # | Decision |
|---|---|
| 1 | Race is removed from the repo everywhere — bot cog, OCR module, dashboard page, schema, nav, copy. Never planned again. |
| 2 | Scope of this build: the Islands feature, including the individual landing pages, entitlements and manual fulfilment. No general "player hub" for war/maze. |
| 3 | Players paid individually receive **DM** pings from the bot. No role pings in v1. |
| 4 | Sales are **one-time per event** passes **and** a **season pass** (30-day, manually renewed). |
| 5 | Schedules come from a **fixture ladder first**; real per-event ladder capture replaces it later. The old plan's Task 0 live-data gate is therefore not blocking this build. |
| 6 | Payments start **manual**: player requests access, owner approves in the admin page, then invoicing happens over Paddle/Cashfree out-of-band. Gateway code is a follow-up. |

## Personas

- **Player** (individual, may or may not admin any server): public landing → Discord login → request a pass →
  choose a published schedule → toggle pings → copy local skip times. Sees only their own passes/requests.
- **Operator** (the owner; a small allowlist of Discord IDs): creates islands events, enters the ladder,
  generates/publishes schedules, approves/rejects access requests, revokes passes.

## Product surface

Public (no login):
- `/islands` — marketing page: what skip schedules are, live event card, pricing for event + season passes,
  schedule variants with local times, "Sign in with Discord" CTA.
- `/islands/[slug]` — event detail: window, ladder summary, every published schedule variant (target, buffer,
  timezone shift, step count, estimated gems), pass choices, CTA.

Authenticated players:
- `/islands/me` — my passes (active/pending/expired), my access requests, schedule picker for each live event,
  ping on/off, next 3 ping times in local time, "join the Discord server" guidance when DMs cannot be delivered.

Operator:
- `/islands/admin` — event CRUD, fixture-ladder loader, ladder editor + paste import, schedule generator
  (name, target node, buffer hours, shift minutes) with a live preview, publish/unpublish.
- `/islands/admin/requests` — pending access requests (approve → event or season pass, set duration;
  reject), active passes with revoke.

Admin access is enforced in two independent places: the page checks the signed-in Discord ID against
`island_admins`, and PostgREST RLS enforces the same via `is_island_admin()`.

## Data model (new tables; see migration for exact DDL)

- `island_admins(discord_id PK, created_at)` — operator allowlist. Bootstrap by one SQL insert (documented).
- `island_events(id, slug UNIQUE, kind, title, event_start, event_end, ladder JSONB, published,
  is_fixture, created_at, updated_at)`.
- `island_schedules(id, event_id FK CASCADE, name, target_index, buffer_hours, shift_minutes, steps JSONB,
  total_skip_gems, revision, published, created_at, UNIQUE(event_id, name))`.
- `island_passes(id, discord_id, kind 'event'|'season', event_id NULL, status 'active'|'expired'|'revoked',
  starts_at, expires_at, source 'manual'|'paddle'|'cashfree', external_ref, created_at)`.
- `island_subscriptions(id, discord_id, event_id, schedule_id, pings_enabled, sent_pings JSONB DEFAULT '[]',
  last_error, created_at, UNIQUE(discord_id, event_id))`.
- `island_access_requests(id, discord_id, pass_kind, event_id NULL, note, status 'pending'|'approved'|'rejected',
  reviewed_by, created_at, reviewed_at)`.

Entitlement rules: an event pass is active for its event until `expires_at` (set to the event end); a season
pass is active for any event while `expires_at > now()`. The bot re-checks entitlement on every ping attempt.
`sent_pings` dedupe keys are `"<schedule.revision>:<step.seq>"`, capped at the last 200.

## Schedule model (reused from the old design, now TypeScript-owned)

The generator is implemented once in TypeScript (`dashboard/lib/island.ts`) and used by the operator UI.
The bot never regenerates schedules; it reads stored `steps`, so there is no second algorithm to drift.

Ladder node: label, cells, six requirement counts (`gold, food, fight, breed, hatch, pvp`), optional
`progress_total` (must equal Σ counts when present), optional gem `price`, `ignored`.

Natural minutes per node = `max((count - pool) * minutes_per_item)` over the required item types.
Default drop rates: gold `(6, 80)`, food `(4, 120)`, fight `(1, 120)`, breed `(1, 480)`, hatch `(1, 480)`,
pvp `(5, 96)`.

Generation: greedy collected set by items-saved-per-minute while natural time fits `window - buffer`;
skipped nodes split the leftover minutes evenly (capped at their natural time); `shift_minutes` moves every
step uniformly and is clamped so the last step stays in the window. Validation and generation errors are
explicit and block saving a schedule (`target_out_of_range`, `buffer_too_large`, `empty_ladder`, ladder
validation messages). Pings are `at_minutes + 2` — the cushion is applied at send time only.

## Bot behaviour

`bot/cogs/island.py` (auto-loaded by the existing cog loader) runs a 60 s reconcile loop:
for each published event, for each published schedule, for each subscription:
- skip when the subscription has pings off, the pass is not active, or the step is not due;
- due = `event_start + at_minutes + 2min` in the past (within a 60 min grace window) and its revision key is
  not in `sent_pings`;
- send a DM (`⏱ Skip {seq}/{total} — {node_label}` plus local `<t:…:R>` time and expected gems if known);
- append the key only after a successful send; on failure store a short `last_error` and never crash.
DM is the delivery channel; if the player shares no guild with the bot the DM fails and the hub tells them
to join the Discord server (`NEXT_PUBLIC_ISLANDS_DISCORD_INVITE`).

`!island` (`!island status`) prints the live event, your pass state, your schedule and your next pings.
The bot's global premium gate is exempted for `!island` because entitlement is per-user, not per-guild.

## Pricing (placeholders, confirm before launch)

`dashboard/lib/island-pricing.ts`: event pass `$2 / ₹99`; season pass `$5 / ₹299` per 30 days. Manual
approval means these are display-only until Paddle/Cashfree integration; the owner can adjust before launch.

## Security / RLS

New tables get RLS in the same migration, with explicit grants:
- events/schedules: `SELECT` to `anon, authenticated` only when `published`; writes `is_island_admin()`.
- passes/subscriptions/requests: each user sees and writes only rows whose `discord_id` equals their JWT
  `provider_id`; `is_island_admin()` can manage all. Requests may be inserted by the requesting user.
- `island_admins`: select own row only (used by the admin page to decide access).
The dashboard keeps using the anon key; no service-role key is added to the web app.

**Known pre-existing risk (out of scope, flagged):** `shared/schema.sql` in the working tree contains an RLS
block for the war/maze/alias tables whose `discord_guild_admins` mapping is never written by any code path.
If that block is applied to the live project, the existing guild dashboard locks itself out. This build adds
only the islands migration; the guild-admin sync fix is a separate follow-up.

## Non-goals

Paddle/Cashfree checkout and webhooks (schema carries `source`/`external_ref` for later); automated renewals;
role/channel pings for servers; per-player custom targets beyond choosing a variant; OCR intake; multi-event
bundles; refunds; any race functionality.

## Testing strategy

- `dashboard/tests/island.test.ts` with Node's built-in test runner (Node 24 executes TypeScript natively):
  drop maths, ladder validation, generation (collect/skip/order/shift/errors), ping cushion, upcoming pings.
- `tests/test_island_logic.py` (unittest): due-step selection, grace window, revision dedupe keys, next pings.
- `tsc --noEmit`, `next build`, `python3 -m py_compile` on bot files, and a repo-wide race-reference grep.
- No live Supabase access from this environment (DNS blocked); DB/RLS verified by SQL review + runbook steps.
