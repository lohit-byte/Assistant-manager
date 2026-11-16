# Progressive Islands — design (v6: skip-schedule ping subscriptions)

Date: 2026-11-12 · Status: **awaiting final review**. Supersedes v1–v5. This is the shape you described from the MLG bot ("Tales R0 No Buffer", "Tales R0 7hr EST" → *get pinged at each skip time, 2 minutes added at each skip to allow for collection*).
Recon: `docs/recon/2026-11-11-guider-algorithm.md` (mechanics + the timing formulas), `…-bot-architecture-patterns.md`, `…-dashboard-schema-patterns.md`.

## Intent

Monster Legends runs Progressive Islands as a fixed ladder of ~15–20 rewards (cells, card packs, chests, avatars, Tales Keys, tokens). Each reward requires collecting six event items; claiming a reward early costs gems; **claiming a reward instantly resets every pool**, so a good player chains claims and gems efficiently. The community bot (MLG Progressive, now dead) solved this with **named skip schedules**: a plan that says *at hour X of the event, gem-skip node Y*, plus a **2-minute cushion** at each skip for collecting. Players picked a schedule (no buffer / 7 h buffer, timezone variants) and got pinged at each skip.

That is the feature. The bot does not run the old Perl and does not need the dead bot: it **generates the schedules itself** from the event's per-node requirements, forms them into named schedules with Discord roles, and pings the subscribers at the right minutes.

## What is established (evidence, not assumption)

| Fact | Evidence |
|---|---|
| Ladder is ordered; rewards mix cells (R0–R5) with Chest / Avatar / Tales Key fillers | live screenshots + archived guides |
| Each node's requirement is shown live as REWARD PROGRESS rows; the bar's denominator = Σ requirements | verified on 7 live screenshots: 9/100, 0/69, 0/55, 0/74, 0/71, 0/101, 0/87 all sum exactly |
| Claim price is displayed per node and falls as items accumulate | live screenshots (348 / 452 / 394 / 608 / 690 / 1067 / 1042 at 0 collected) |
| A node's natural time follows `max over types of (need − pool) × drop interval` | archived guide reproduces exactly: 25 g at 80 min/6 pooled = 25 h 20 m; 49 g = 57 h 20 m; 54 g = 64 h |
| Event window is 96 h (Sun ≈16:30 → Thu ≈16:30 IST) | two timed screenshots 6.5 h apart (`23h26m` → `16h58m`) + archived plans total 88–94 h with buffers |
| Many players reach ~4 nodes naturally; higher targets require skips | your statement + requirement curve |
| Archived guides (2023) do **not** match the current event: different ladder, added Fight/PvP item types, ~2× price per item | cross-check vs yesterday's live prices |

Consequence: schedules must be **generated from the current event's captured requirements**, not replayed from archives. Gem prices are optional input: when absent the schedule still has correct skip *times*, and pings quote the live in-game price.

## Goals

- G1 — Staff enter the event (kind, window, channel) and the ladder (per node: label, cell value, six requirement counts, optional price) in ≤ 2 minutes per event, mostly paste/screenshot-driven.
- G2 — The bot generates **named schedules**: target node × buffer (0 h or 7 h) × optional timezone shift, each a timeline of `skip`/`collect` steps with minute offsets and an optional estimated gem cost.
- G3 — Each schedule is bound to a **Discord role**; members opt in by picking the role, and the bot pings that role in the channel at every skip time **+2 minutes** (the collection cushion), deduplicated across restarts.
- G4 — Staff can preview, regenerate, rename and delete schedules; the dashboard shows subscribers, timeline, and expected gem totals.
- G5 — No dependency on the Perl guider, the dead MLG bot, or the 2023 archive.

## Non-goals

- N1 — Modelling ML's gem price ladders. Prices are captured per node where known; otherwise estimates are labelled.
- N2 — Per-player dynamic targets/pacing (v4). The schedule is shared; players self-select.
- N3 — Automatic screenshots/OCR intake in v1 (the dashboard form is faster and safer). OCR is a later option.
- N4 — Creating Discord roles automatically (needs Manage Roles, which the bot deliberately does not request). Staff create the role once and link it.
- N5 — Other reward kinds beyond the ladder's `event_kind` field.

## Anti-goals

- A schedule generated from incomplete/contradictory data — refuse with the offending node instead.
- Pings without the 2-minute cushion, or pings at the wrong local hour because of a timezone bug.
- Duplicate pings after a restart or a schedule regeneration; phantom pings from a superseded schedule.
- A role mention that fails because the role was deleted or the bot lacks permission — degrade to a plain ping, never crash.
- Building anything that requires the user to run Perl.

## Model

### Ladder input (per event)

```jsonc
{
  "event_kind": "cells",
  "duration_hours": 96,
  "nodes": [
    { "label": "x20",       "cells": 20,  "progress_total": 44,
      "counts": {"gold": 25, "food": 14, "breed": 4},
      "price": null, "ignored": false },
    { "label": "x50",       "cells": 50,  "progress_total": 100,
      "counts": {"gold": 52, "food": 28, "fight": 3, "hatch": 7, "pvp": 10},
      "price": null, "ignored": false }
  ]
}
```

`progress_total` is the REWARD PROGRESS denominator; when present, `Σ counts` must equal it (catch mistyped captures). `price` is the gem price at zero collected items when captured; optional.

### Drop model (per event, defaults from the wiki + archived guides)

```
gold   pool 6, 80 min/item      food  pool 4, 120 min/item
fight  pool 1, 120 min/item     breed pool 1, 480 min/item
hatch  pool 1, 480 min/item     pvp   pool 5, 96 min/item
```

Configuration lives on the event row; the dashboard exposes it behind an "advanced" toggle. `node_natural_minutes(k) = max((count − pool) × interval)` over the types the node requires (0 when all counts are within pool).

### Schedule generation (pure function, no I/O)

Inputs: ladder, `target_index`, `window_minutes = event_end − event_start`, `buffer_hours`, optional `shift_minutes`.

1. **Feasibility**: Σ `node_natural_minutes` for nodes `1..target` must be > 0 and the target ≤ ladder length; if `buffer_hours × 60 ≥ window_minutes` → refuse.
2. **Collected set** — choose which nodes to collect naturally so the timeline fits `available = window − buffer`. Greedy by *items saved per minute*: requirement item total ÷ natural minutes, descending; add a node while `Σ natural ≤ available`. (Rationale: the bot cannot price nodes, so item count is the cost proxy; collecting the most expensive-per-hour nodes naturally saves the most gems.)
3. **Timeline** — walk nodes `1..target` in order, tracking `at`:
   - collected node → step `collect` with `at += natural_minutes`, gem cost 0.
   - skipped node → it gets a share of the leftover minutes (`leftover = available − Σ collected`), split evenly across skipped nodes, capped at its natural completion; step `skip` at `at += share`, with `gems = node.price` when known (else null).
4. **Shift**: `shift_minutes` moves every `at` uniformly (bounded so the last step stays inside the window). Used for timezone-aligned variants.
5. Output: `{name, target, buffer_hours, shift_minutes, steps: [{seq, kind, node_label, at_minutes, gems}], total_skip_gems}`.

The 2-minute cushion is **applied at ping time** (`at_minutes + 2`), not baked into the schedule, so previews stay clean and the constant is one place.

### Discord roles + pings

- Staff create the role (e.g. `island-300-7hr`) and link it: `!island schedule role <name> @role`. No Manage Roles permission needed.
- Ping = channel message: `<@&role_id>` + embed `⏱ Skip node 5 (x300) now — step 7/12 · target 300 · ~608 gems` with `<t:…:R>` time. `AllowedMentions(roles=True)` only for that send; bot default stays deny-all.
- If the role is missing/deleted or the bot cannot mention it → send without the mention and log once (never raise).
- Each schedule row keeps `sent_pings` keys (`<schedule_id>:<seq>`) — 50-entry cap; a regenerated schedule has new steps and a fresh key space, and `expected_revision` guards stale timers.

## Data model

```
progressive_events
  id BIGSERIAL PK, guild_id BIGINT UNIQUE REFERENCES guilds ON DELETE CASCADE,
  event_kind TEXT DEFAULT 'cells', ladder JSONB NOT NULL, drop_config JSONB,
  event_start TIMESTAMPTZ, event_end TIMESTAMPTZ, channel_id BIGINT,
  announce_started BOOLEAN DEFAULT FALSE, announce_ended BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMPTZ DEFAULT NOW()

progressive_schedules
  id BIGSERIAL PK, guild_id BIGINT REFERENCES guilds ON DELETE CASCADE,
  event_id BIGINT REFERENCES progressive_events(id) ON DELETE CASCADE,
  name TEXT NOT NULL, target_index INTEGER, buffer_hours INTEGER DEFAULT 0,
  shift_minutes INTEGER DEFAULT 0, role_id BIGINT, steps JSONB NOT NULL,
  total_skip_gems INTEGER, sent_pings JSONB DEFAULT '[]',
  revision INTEGER DEFAULT 1, created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (event_id, name)
```

Two tables. Subscribers are the Discord role members — no membership table, no per-player state, no DM permission issues.

## Bot surface (`bot/cogs/island.py`)

| action | who | behaviour |
|---|---|---|
| `help` | anyone | `!help island` |
| `schedules` | anyone | the event's schedules with target, buffer, role, expected gems |
| `status` | anyone | event window, channel, and which schedules you hold the role for |
| `start <kind> <end>` | staff | create the event, announce in the channel |
| `ladder` | staff | show/reset the captured ladder (entry in the dashboard) |
| `schedule add <name> <target> <buffer_hours> [shift_minutes]` | staff | generate + store a schedule |
| `schedule role <name> @role` | staff | bind a Discord role |
| `schedule list` / `schedule delete <name>` | staff | manage |
| `schedule preview <name>` | staff | paginated timeline with local times |
| `ping <name>` | staff | fire the next pending step now (test) |
| `stop` | staff | delete the event, all schedules and timers |

Pings are scheduled from `steps` at `event_start + at_minutes + 2 min`; the 300 s sync loop rebuilds them from the DB (same lifecycle as Maze), with signature-based reschedule, per-schedule dedupe, premium re-check, and stale-timer guard.

## Dashboard surface

Route `/dashboard/[guildId]/island`, nav entry in `NAV_GROUPS.Events` after Maze (`components/guild-shell.tsx:92`).

1. **Event** — kind, start/end, announcement channel; save/delete (staff).
2. **Ladder** — editable rows (label, cells, six counts, price, progress total) with live validation (`Σ counts == progress_total`), a paste box for fast entry, and a per-node computed natural time column. This is the core staff screen.
3. **Schedules** — cards per schedule: name, target, buffer, role binding, total estimated gems, timeline preview (minute offsets → local times), regenerate/rename/delete, and a "create role" helper text.
4. **Subscribers** — role name + member count per schedule (read from the role list); no personal data.

## Testing

| Layer | Gate |
|---|---|
| Ladder parse/validate | `tests/test_island_ladder.py` — valid capture, `Σ counts ≠ progress_total`, unknown item, zero nodes, optional price |
| Natural-time model | `tests/test_island_ladder.py` — reproduces the archived guide numbers exactly (25 g→1520 min, 49 g→3440 min, 54 g→3840 min) |
| Schedule generation | `tests/test_island_schedule.py` — fit-in-window, must-skip, collected-set greedy, leftover distribution, shift bounds, target-too-big refusal, empty/one-node ladders |
| Cog commands | `tests/test_progressive.py` — start requires staff, schedule add validation, role binding, preview pagination, premium/help |
| Scheduler | same file — timer creation from steps, +2 min applied, dedupe, stale revision, missing role degrades, expired premium silence |
| Dashboard | `tsc --noEmit`, `check-rating.cjs`, `check-setup.cjs` |
| Whole | existing offline suite stays green (205 tests today) |

## Rollout

**Status: on hold until the next event's capture.** The data procedure and the pre-release gate are in `docs/recon/2026-11-12-island-data-capture-protocol.md`. A schedule built on partial data is exactly the kind of thing that generates a refund while the buyer keeps a month of access, so nothing user-facing ships until the gate passes.

1. **Capture** one full event run: every node's requirement rows + zero-item price; one node sampled at 0 h / 2 h / 4 h to confirm drip rates; Vault/Relics ladders when they run.
2. **Validate**: `Σ counts = progress denominator` per node; natural-time model reproduces archived guide numbers and the measured rates; dry-run one generated schedule against real play.
3. Migration (fresh + idempotent) in the Supabase SQL editor.
4. Deploy bot; staff `!island start cells <end>`; enter the verified ladder.
5. **Pilot**: staff-only schedules for one event, pings compared against actual play by a handful of members.
6. Create `!island schedule add 300-7hr 8 7` → bind role → announce the role to members; pings fire; after the event, schedules and the event row are deleted.

If a node's price was never captured the ping says "claim price shown in game" rather than a number, and if the ladder up to the chosen target is incomplete the bot refuses to generate the schedule and names the missing nodes.

## Decisions

| # | Decision | Why |
|---|---|---|
| D1 | Schedules are shared, not per player | matches MLG; one role, one timeline, no membership table |
| D2 | Roles are created and bound by staff | avoids requesting Manage Roles; keeps the existing invite URL valid |
| D3 | 2-minute cushion applied at ping time | single constant, clean previews |
| D4 | Schedules generated from captured requirements | archive is stale; no external generator exists |
| D5 | Item-count cost proxy for skip selection | prices are not reliably modellable; the player still sees live price |
| D6 | Prices optional per node | enables gem estimates where captured without blocking generation |
| D7 | Generation runs in the bot, config in the dashboard | same pattern as Maze; one source of truth |

## Open questions

1. **Ladder capture for the live event** — the seven screenshots cover nodes 4–10; nodes 1–3 and 11+ need either in-game progress screenshots or the Discord archive of other players. This is the only thing gating a real schedule.
2. **Drop rates** — assumed from the wiki/archives (gold 80 min, food 120, fight 120, breed/hatch 480, PvP 96). If your event feels different, the dashboard's advanced panel changes them; worth one measurement (same node, two screenshots an hour apart) to confirm.
3. **Do you want gem estimates in pings** where a node's price was captured, or always quote "price in game"? (Default: show when known.)
4. **Naming convention** for schedules and roles (`300-7hr`, `tales-r0-7hr`, …) — staff freedom, but the bot will slugify names.
