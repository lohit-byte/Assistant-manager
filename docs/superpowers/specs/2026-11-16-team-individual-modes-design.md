# Team + Individual Modes — design (single Player Pass)

**Date:** 2026-11-16 · **Status:** awaiting owner approval
**Sources:** `docs/superpowers/specs/2026-11-11-progressive-islands-design.md` (ladder/generation model),
`/mnt/sdcard/Download/UX Psychology & Conversion Design Guide.pdf` (behavioral UX rules applied below).

## Product split

Two products, two doors.

| Mode | Who buys | What they get | Where |
|---|---|---|---|
| **Team — War** | Discord server admins | War timers, missing/excused lists, attack counts, warnings, aliases, roster | `/dashboard/*` |
| **Individual — Player Pass** | Any player, no server admin needed | Maze discount DMs **and** Progressive Islands skip-time DMs, all live events, one renewal date, alert toggles, schedule picker | `/player/*` |

Race is removed everywhere. Maze leaves the team product (the bot stops channel pings and DMs paid players
instead). Islands keeps the generated skip schedules and DMs them per player. Clubbing maze + islands into one
pass is deliberate: one purchase decision, one entitlement, one renewal date, and a bundle price lower than
buying them separately.

## Flows

**Team admin:** login → `/dashboard` server picker → war dashboard. Player Hub link always visible; a user with
no manageable servers sees an empty state with a Player Pass CTA, never an access-denied dead end.

**Individual:** public preview (`/player`, `/player/maze`, `/player/islands`, `/player/islands/[slug]`) where the
visitor can already see live countdowns, the next discount moments, and a configurable schedule preview with
local ping times. They pick a plan and a schedule variant, then sign in with Discord, then pay through Paddle
hosted checkout. `/player/hub` shows the pass, toggles, chosen schedule, next pings, and a "connect Discord"
step. If the bot shares no guild with them, the hub explains how DMs will start once they join.

**Operator:** `/player/admin` (Discord-ID allowlist via `player_admins`, RLS-enforced) manages the platform-level
maze event, island events/ladders/schedules, publishing, and manual pass grants/revokes for support or comps.

## UX rules applied (from the guide)

1. **Reduce cognitive burden.** One plan, one price, one CTA; no feature-matrix decision. Schedule variant is a
   single smart default (recommended target + 7 h buffer) that the player can change, not a blank form.
2. **Single exact figures.** Prices are exact ($6/mo, $49/yr, ₹299/mo, ₹2,499/yr). The primary CTA contains the
   exact amount it will charge ("Start my pass — $49/year"). No ranges, no arithmetic.
3. **Eliminate arithmetic.** Yearly is shown as "billed $49/year (≈$4.08/mo)" and the savings versus 12 monthly
   charges is computed on screen; strike-through anchor shows what maze + islands would cost separately ($10/mo).
4. **Transparent risk reversal.** A timeline sits next to the CTA: "Today — instant access · Day 6 — renewal
   reminder · Day 7 — card charged · Cancel anytime before renewal, keep access to the end." Exact next-charge
   date shown for signed-in players; no hidden fees.
5. **Reciprocity before the wall.** Live maze timeline, island event windows, and next-three ping times are
   visible before signup. The schedule variant picker works before login and is preserved through signup.
6. **Endowment / IKEA effect.** Visitors build "my schedule" (target, buffer, timezone shift) on the public
   event page; the selection is saved locally and restored after login so they finish something they started.
7. **Goal-gradient onboarding.** After login the hub shows a three-step checklist: Choose schedule → Connect
   Discord → Alerts on, arriving pre-filled with completed steps (never 0%), so the first session starts mid-way.
8. **Ownership microcopy.** "Start my pass", "Keep my schedule", "My alerts", "Manage my pass" — no "Subscribe"
   or "Sign up" on primary actions.
9. **Quantified effort.** "Takes about 2 taps after Discord login", "DM setup: one tap to join the Discord
   server", instead of vague "quick setup".
10. **Ethical loss aversion.** "Next 10% window closes in 2 h 14 m" and "Pings stop when the event ends" are
    factual and time-derived; no fake scarcity, countdown resets or invented deadlines.

## Pricing (calculated, awaiting confirmation)

Inputs: fixed domain+server **$21/yr** ($1.75/mo); Paddle USD fee **5% + $0.50** (merchant of record, tax
handled); Cashfree INR **1.95% + 18% GST** on the fee, displayed GST-inclusive; AI/dev reserve **$20/mo**;
growth infrastructure reserve **$45/mo** (Supabase Pro + Vercel Pro when needed). Project AI spend to date is
≈ **$0.75** (¥5.36 over 8 sessions), so there is no debt to recover — the reserve funds future work.

| Product | USD | INR | Net after fees/tax |
|---|---|---|---|
| Team War — monthly | $4 | ₹199 | $3.30 / ₹164.7 |
| Team War — yearly | $35 | ₹1,799 | $32.75 / ₹1,488 |
| Player Pass — monthly | $6 | ₹299 | $5.20 / ₹247.3 |
| Player Pass — yearly | $49 | ₹2,499 | $46.05 / ₹2,067 (≈$3.84/mo) |

Anchor: maze alone $3 + islands season $7 = $10/mo; the pass is $6/mo. Yearly anchor: 12 × $6 = $72 → $49.
Economics: 20 teams (15 monthly, 5 yearly) + 70 player passes (55 monthly, 15 yearly) ≈ **$407 net/mo**;
growth Opex $66.75/mo → **~$340/mo profit (84%)**, break-even ≈ **15 paying units**. Lean Opex $11.75/mo →
break-even ≈ 2.6 units. Annual passes are the margin product; micro-tickets are avoided entirely.
Prices are exact and tax-inclusive; adjust in one constants file before launch.

## Data model

Platform-scoped (no `guild_id`):

- `player_admins(discord_id PK, created_at)` — operator allowlist; bootstrap with one SQL insert.
- `maze_events(id, title, event_start, event_end, maze_type '7d'|'3d', moments JSONB, published, created_at,
  updated_at)` — `moments` is the precomputed `[{percent, at}]` timeline, so the bot never re-derives maze maths.
- `maze_subscriptions(discord_id, event_id, alerts_enabled, sent_moments JSONB, last_error, created_at)`.
- `island_events(id, slug UNIQUE, kind, title, event_start, event_end, ladder JSONB, is_fixture, published,
  created_at, updated_at)`.
- `island_schedules(id, event_id FK CASCADE, name, target_index, buffer_hours, shift_minutes, steps JSONB,
  total_skip_gems, revision, published, created_at, UNIQUE(event_id,name))`.
- `island_subscriptions(discord_id, event_id, schedule_id, pings_enabled, sent_pings JSONB, last_error,
  created_at, UNIQUE(discord_id,event_id))`.
- `player_passes(id, discord_id, kind 'player_monthly'|'player_yearly', status 'active'|'expired'|'revoked',
  source 'manual'|'paddle'|'cashfree', external_ref, external_customer_id, starts_at, expires_at, created_at)`.

Entitlement: any active `player_monthly`/`player_yearly` pass covers **both** maze alerts and islands pings.
The bot re-checks on every delivery attempt. Expiry: monthly +30 d, yearly +365 d from purchase; renewal
transactions create a new pass row (idempotent by `(source, external_ref)`), so the effective access is the
latest expiry. No event-specific passes in v1.

## Payments

Paddle Billing hosted checkout now; Cashfree next milestone (same `player_passes` table, `source='cashfree'`).
- `POST /api/paddle/checkout` — `{planKey: 'player_monthly'|'player_yearly'|'team_monthly'|'team_yearly'?}`;
  v1 checkout covers the **Player Pass only** (team remains the existing manual billing flow). Requires a
  signed-in Discord session; Discord ID goes into `custom_data`; returns `checkout.url`.
- `POST /api/paddle/webhook` — verifies `Paddle-Signature` HMAC-SHA256 over `ts:rawBody`; on
  `transaction.completed` inserts a `player_passes` row via the service-role client, idempotently; unknown
  product returns 200 ignored. Renewal transactions extend access via a new row; Paddle handles cancellation.
  "Manage my pass" points to the Paddle receipt email's subscription-management link (customer-portal API is a
  follow-up).
Env: `PADDLE_API_KEY`, `PADDLE_WEBHOOK_SECRET`, `PADDLE_ENV` (`sandbox`|`production`),
`PADDLE_PRICE_PLAYER_MONTHLY`, `PADDLE_PRICE_PLAYER_YEARLY`, `SUPABASE_SERVICE_ROLE_KEY` (server-only),
`NEXT_PUBLIC_ISLANDS_DISCORD_INVITE`. Missing Paddle env → checkout returns "sales not configured" and the
operator can grant manually.

## Bot changes

- Maze cog rewritten: no guild channel pings, no per-guild schedule. Reconcile loop reads published
  `maze_events`, computes due moments (grace 60 min), DMs every active Player Pass holder with alerts enabled,
  deduping in `maze_subscriptions.sent_moments`.
- Islands cog new: reconcile loop reads published events/schedules/subscriptions, DMs due steps (+2 min
  cushion), deduping by `"<schedule.revision>:<seq>"` in `island_subscriptions.sent_pings`.
- `!island status` and `!maze status`: public, work in DM or guild, show live events, pass state, chosen
  schedule and next pings in Discord-local timestamps.
- Global premium gate: team war commands require team premium; player commands and DM deliveries use the
  Player Pass. Entitlement failures are explicit, never silent.
- Both loops: 60 s reconcile, DM failures store `last_error` and never crash, stale pings older than the grace
  window are skipped.

## UI map

Public: `/player` (single plan, anchor, previews, transparent renewal timeline), `/player/maze` (live discount
timeline), `/player/islands` (event list), `/player/islands/[slug]` (schedule variants with local ping times and
a pre-login picker).
Authenticated: `/player/hub` (pass card + next-charge date, onboarding checklist, maze alerts toggle, islands
schedule picker and ping toggle, next pings, DM/join guidance, admin link).
Operator: `/player/admin` (maze event, island events/ladder/schedule generator/publish, pass grant/revoke).
Team dashboard loses Maze/Race pages and gains a Player Hub entry; overview becomes war-only with a Player Pass
promo.

## Security / RLS

`player_admins` gates operator writes via `is_player_admin()` (SECURITY DEFINER, fails closed on missing JWT).
Published maze/island rows are readable by `anon`; pass/subscription rows are scoped to the JWT Discord ID;
operator policies allow full management. Dashboard uses the anon key; only the Paddle webhook uses a
server-only service-role key.

**Known pre-existing risk (out of scope, flagged):** the working-tree `shared/schema.sql` has an RLS block for
war/maze/alias tables whose `discord_guild_admins` mapping no code writes. Applying that block to the live DB
would lock out the team dashboard. This build adds only new migrations; fixing guild-admin sync is a separate
follow-up. Do not re-run the full schema on the live project yet.

## Testing

- `dashboard/tests/island.test.ts` — drop maths, ladder validation, generation, shift/errors, ping cushion.
- `dashboard/tests/maze.test.ts` — discount moments from window/type, ordering.
- `dashboard/tests/paddle.test.ts` — webhook signature accept/reject, plan mapping, pass expiry.
- `tests/test_island_logic.py`, `tests/test_maze_logic.py`, `tests/test_pass_logic.py` — pure stdlib unittest.
- Gates: `npm test`, `tsc --noEmit`, `next build`, `python3 -m py_compile`, race grep empty.
- No live Supabase/Paddle/Discord from this sandbox; the runbook carries the manual end-to-end checklist.
