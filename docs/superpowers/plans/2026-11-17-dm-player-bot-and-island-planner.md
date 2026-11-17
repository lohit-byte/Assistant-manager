# DM-first Player Pass bot + per-player island planner — Implementation Plan

> **For agentic workers:** Execute task-by-task with the checkbox steps. This plan is executed natively in-session (execution method supplied by the user).

**Goal:** Let any player DM the bot, gate the individual features on a Player Pass tied to the dashboard account (7-day trial → paid), and replace operator-published island schedules with a per-player, least-gem island plan that the player configures on a redesigned island page and can re-plan after a missed collection.

**Architecture:** Two thin new layers over existing data: (1) `bot/entitlement.py` + a DM-aware player cog that gate DM commands on `player_passes`; (2) a pure planner (`dashboard/lib/island-plan.ts`) that turns a ladder + target node + remaining time + a collected snapshot into an exact least-gem step plan, stored per player in a new `island_player_plans` table which the bot's existing 60 s reconcile loop pings from. No new third-party dependencies, no new services.

**Tech Stack:** discord.py 2.x (prefix commands, cog listeners), Python 3.14 stdlib, Supabase PostgREST via `bot/database.py`; Next.js 14 App Router, TypeScript, Supabase JS; tests: Python `pytest`-style plain functions with `tests/fakes.py`, TS `node --test`.

**Spec:**
- `docs/design/2026-11-17-dm-first-player-bot.md` (approved: DM scope, linking, landing, plans)
- This plan §"Island planner model" (approved answers: linear-in-remaining-items gem cost, per-player computed plan, re-plan + DM, full remaining window with an optional configurable buffer)
- `docs/recon/2026-11-11-guider-algorithm.md` §1.3–1.4, §7.2–7.4 (drop/pool mechanics, `(count − pool) × rate` natural time, gem cost decays with collected items)

## Global Constraints

- No new npm or pip dependencies.
- Bot commands: prefix `!`; cogs auto-load from `bot/cogs/*.py`; every cog module imports `database` at import time, so tests stub it (`tests/conftest.py`).
- Dashboard URL: `DASHBOARD_URL` env in the bot, fallback `https://drlohithealth.com` (public site constant is `dashboard/lib/marketing.ts` `site.url`).
- Trial: 7 days (`TRIAL_DAYS`), one per Discord id via `player_passes` unique index `(source, external_ref)` with `external_ref = 'trial:<id>'`.
- Individual plans: `player_monthly` and `player_yearly` grant identical access; entitlement is `status='active'` with `starts_at <= now < expires_at`.
- Ping cushion: `PING_CUSHION_MINUTES = 2`; dedupe key `"<revision>:<seq>"`; grace 60 minutes; `sent` capped at 200.
- Time always stored UTC (ISO), displayed in the viewer's local timezone.
- Copy: retry/lock messages use the dashboard link; dashboard lock copy is "Please subscribe to enable premium features".

## Island planner model (decisions the code must encode)

- Per node: `count_j` required, `pool_j` cap, `r_j` minutes/item. Effective already-available at plan start = `min(count_j, collected_j + pool_j)` (pool assumed collectable; `collected_j = 0` for nodes after the current one).
- `remaining_j(0) = count_j − min(count_j, collected_j + pool_j)`; natural wait `T = max_j remaining_j(0)·r_j`.
- At wait `w`: `remaining_j(w) = max(0, remaining_j(0) − floor(w / r_j))`.
- Gem cost at wait w: `0` if nothing remains; `null` when `price` is unknown (node must be waited out); else `ceil(price · Σremaining / Σcount)`.
- Budget = remaining event minutes − buffer (buffer default 0, configurable; answered "both": full window by default, buffer available). Exact DP allocation over integer minutes with item-arrival breakpoints; no greedy.
- Plan is per `(discord_id, event_id)`; re-plan replaces steps, bumps `revision`, resets `sent_pings`, `plan_started_at = now`, and the bot DMs the new plan once (`notified_revision`).

## Review Focus

1. DM from a user with no pass history → onboarding copy with the dashboard link, command not executed.
2. Expired/revoked trial → lock copy; a live paid pass → command runs, including after payment without a bot restart.
3. Re-plan after a missed collection → higher gem total than the original plan for the same target, but still minimal; pings restart at the new times and the prior `sent_pings` do not suppress them (revision bump).
4. A node with an unknown gem price → never quoted a number; plan still produced; `total_gems` is null.
5. Event window shorter than the natural time → plan never exceeds the budget except the documented single-node natural floor, and says how many gems are unavoidable.

---

### Task 1: DM entitlement module

**Files:** create `bot/entitlement.py`; create `tests/test_dm_entitlement.py`.
**Interfaces:**
- `dashboard_base() -> str` (env `DASHBOARD_URL`, fallback `https://drlohithealth.com`)
- `player_url(path: str = "/player") -> str`
- `player_state(discord_id, now, fetch=None) -> dict` with keys `state` (`"unlinked"|"active"|"ended"`), `kind`, `expires_at`, `days_left`, `is_trial`, `rows`
- `link_message()`, `subscribe_message()`, `active_line(state) -> str`
- `player_pass_required()` — command decorator; no-op in a guild; in a DM raises `commands.CheckFailure` after sending the right copy

- [ ] Step 1: write tests for the three states, `days_left`, trial detection, decorator guild no-op / DM refusal.
- [ ] Step 2: run `python -m pytest tests/test_dm_entitlement.py -q`, expect failure.
- [ ] Step 3: implement the module (stdlib + `database.supabase`, tolerates fetch failures as `ended` with a logged error).
- [ ] Step 4: rerun; expect pass.

### Task 2: DM player commands and onboarding

**Files:** create `bot/cogs/player.py`; modify `bot/cogs/island.py`, `bot/cogs/maze.py`, `bot/cogs/help.py`, `bot/main.py`; create `tests/test_dm_commands.py`; modify `tests/fakes.py` (DM ctx support).
**Interfaces:**
- `!pass` (`!mypass`) always answers, all states, DM and guild.
- `!island` keeps its current output in a guild; in a DM it is gated by `player_pass_required`.
- `!maze` loses `@commands.guild_only()`; with `ctx.guild is None` only `status` and `alerts on|off` run, server paths untouched; other DM subcommands answer "works in a server" + link.
- `!help` loses `@commands.guild_only()`; DM build lists player topics only.
- `on_message` listener in `player.py`: plain DM text (not a command) from an unlinked/ended user gets one onboarding/lock reply per user per hour (in-memory dict).
- `bot/main.py`: `on_command_error` appends the dashboard link to the `NoPrivateMessage` reply; `premium_gate` exempts `pass` like `help`.

- [ ] Step 1: tests for each state × command, guild behaviour unchanged, onboarding rate limit.
- [ ] Step 2: run new tests, expect failure; implement; rerun green.
- [ ] Step 3: run `python -m pytest tests/ -q` to prove no regression.

### Task 3: Landing hero → individual page

**Files:** modify `dashboard/lib/auth-actions.ts`, `dashboard/components/landing.tsx`, `dashboard/app/player/page.tsx`; create `dashboard/lib/player-trial-server.ts`.
**Interfaces:**
- `beginDiscordSignIn(mode, next?: string)`; hero player door passes `'/player'`.
- `ensurePlayerTrial(supabase, discordId) -> {started: boolean, pass: PlayerPassRow | null}` (service client; same idempotency as `/api/player/trial`).
- `/player` server component: anonymous unchanged; signed-in shows trial countdown / "Please subscribe to enable premium features" / paid plan + expiry, plus a link to `/player/hub`.

- [ ] Step 1: modify the two small functions; run `cd dashboard && node --test tests/*.test.ts`.
- [ ] Step 2: update the page; run `cd dashboard && npx tsc --noEmit` (or `npm run build` if configured) to verify types.

### Task 4: `island_player_plans` migration

**Files:** create `shared/migrations/2026-11-17-island-player-plans.sql`.
**Interfaces:** table columns `id, discord_id, event_id, target_index, current_index, buffer_minutes, plan_started_at, steps JSONB, snapshot JSONB, total_gems, revision, pings_enabled, sent_pings JSONB, notified_revision, last_error, created_at, updated_at`, `UNIQUE (discord_id, event_id)`; RLS self read/write + operator write; grants.

- [ ] Step 1: write the migration with the repo's header/idempotent style.
- [ ] Step 2: verify with `grep` that it creates the table once and no destructive statement; check `psql` availability (skip apply if no connection; note it in the commit message).

### Task 5: Exact least-gem planner (pure module)

**Files:** create `dashboard/lib/island-plan.ts`, `dashboard/tests/island-plan.test.ts` (delegated to a subagent; reviewed by the Lead).
**Interfaces:** `planIsland({ladder,targetIndex,windowMinutes,bufferMinutes?,currentIndex?,collected?}) -> IslandPlan`; `estimateGems(node, waitMinutes, drop)`; `IslandPlanError`.
- [ ] Step 1: run `cd dashboard && node --test tests/island-plan.test.ts` — expect pass (author-approved by review).
- [ ] Step 2: Lead reviews the DP for exactness and no input mutation.

### Task 6: Plan persistence + API

**Files:** modify `dashboard/lib/player-data.ts`; create `dashboard/app/api/player/plan/route.ts`.
**Interfaces:**
- `IslandPlanRow`, `getMyIslandPlan(supabase, discordId, eventId)`, `saveIslandPlan(supabase, input)` (revision bump, reset `sent_pings`, `notified_revision` untouched), `setMyIslandPlanPings(supabase, eventId, discordId, enabled)`.
- `POST /api/player/plan` body `{eventId, targetIndex, currentIndex, collected, bufferHours, windowMinutes?}` → computes with `planIsland` from the event's ladder + `event_end - now`, upserts, returns the plan JSON. Discord id from the session only; 401 without a session; 403 without an active pass.

- [ ] Step 1: write the data functions; unit-test the pure parts if extractable.
- [ ] Step 2: write the route; run `npx tsc --noEmit`.

### Task 7: Redesigned island page

**Files:** create `dashboard/components/player/island-planner.tsx`, `dashboard/components/player/event-countdown.tsx`; modify `dashboard/app/player/islands/[slug]/page.tsx`.
**Interfaces:** client component props `{eventId, eventStart, eventEnd, ladder, initialPlan}`; renders Step 1 target-node picker (label + per-resource requirement + gem price), live countdown "Time left", the computed plan (per node: local claim time, gems, remaining items), Start/Update plan button, and the "Missed a collection?" form (current node, per-resource required vs collected inputs, prefilled time left, Re-plan button). All numbers formatted in the viewer's timezone.

- [ ] Step 1: build the components; run `npx tsc --noEmit` and `node --test tests/*.test.ts`.
- [ ] Step 2: wire the page; keep anonymous/public visibility of the event.

### Task 8: Bot pings from plans

**Files:** modify `bot/cogs/player_alerts.py`, `bot/cogs/island.py`, `bot/island_logic.py` (only if a helper is needed); modify `tests/test_island_logic.py` / add `tests/test_island_plans.py`.
**Interfaces:** `_reconcile_islands` loads published live events + `island_player_plans` + active passes; due steps use `plan_started_at` as the baseline and `revision` for the dedupe key; DM text includes node label, seq/total, target, gem estimate; a plan whose `revision > notified_revision` gets one "plan updated" DM (next ping, total gems) and the row is marked. `!island status` reads the plan (target, total gems, next 3 pings) and falls back to the old message when no plan exists.

- [ ] Step 1: tests for ping-from-plan, revision restart, plan-update DM once, expiry/pass gate.
- [ ] Step 2: implement; run `python -m pytest tests/ -q`.

### Task 9: Hub + paywall copy

**Files:** modify `dashboard/app/player/hub/page.tsx` (island card → plan summary + pings toggle + "Open island page" link; locked copy), `dashboard/app/player/islands/page.tsx` (copy: pick target/plan), `README.md`.
**Interfaces:** hub loads `getMyIslandPlan` per live event; toggle calls `setMyIslandPlanPings`; no `island_subscriptions` writes for islands any more (maze unchanged).

- [ ] Step 1: edit; run `npx tsc --noEmit`.

### Task 10: Verification, docs, commit, push

- [ ] Step 1: `python -m pytest tests/ -q` → all pass.
- [ ] Step 2: `cd dashboard && node --test tests/*.test.ts` → all pass; `npx tsc --noEmit` → clean.
- [ ] Step 3: update `README.md` (DM usage, island planner); no new env var is required (`DASHBOARD_URL` keeps its fallback).
- [ ] Step 4: `git add -A && git commit` with a descriptive message; `git push origin main` (report if the SSH remote refuses).
