# DM-first Player Pass bot

Date: 2026-11-17
Status: awaiting approval

## Goal

Anyone who shares a Discord server with the bot can DM it and use the **individual**
player features. A first-time user is told to link their Discord on the dashboard
(`https://drlohithealth.com`) by signing in with the same Discord account. Signing in
starts the one-time 7-day full-access trial. After the trial ends, DM commands stop and
reply "please visit the dashboard to continue" with the link. Paying restores access
immediately, for as long as the paid plan is valid.

## Non-goals (this change)

- Server (guild) commands keep their current behaviour, including the per-guild premium gate.
- War / team / admin commands stay server-only; no guild picker in DMs.
- No new plan tiers: `player_monthly` and `player_yearly` keep identical features.
- No new "link" table or verification code — Discord OAuth already proves identity.
- Island ladder capture, schedule generation and DM ping timing are unchanged.

## Decisions (from the design Q&A)

1. **DM scope** = individual surface only: `!island`, `!maze status|alerts`, `!pass`, `!help`.
2. **Linking** = dashboard Discord OAuth. The bot trusts `ctx.author.id` and looks up
   `player_passes`; no code to type, no new table.
3. **Post-login landing** = `/player` (the individual page). `/player/hub` stays the
   schedule/alert console.
4. **Plans** = monthly and yearly both unlock every individual feature; "according to the
   plan" means "while the plan's timestamps are valid".

## Current behaviour this design must preserve

- **One DM command exists today**: `!island status` (`!pi`, `!progressive`), exempted from
  the guild gate at `bot/main.py:236`.
- Every other command is `@commands.guild_only()` and answers "This command only works in
  a server." via `on_command_error`.
- The premium gate is per guild (`check_premium_status(guild.id)`); it returns `True` in
  DMs so each command's own guild-only check can answer.
- Entitlement already exists as data: `player_passes` rows checked by
  `pass_logic.pass_active()`; `bot/cogs/player_alerts.py` re-checks it every 60 s, so a
  lapsed pass already stops island and maze DMs.
- The trial already exists: `/api/player/trial` inserts one `player_monthly` row with
  `external_ref = 'trial:<discord_id>'`, unique-indexed, so one trial per Discord account.
  It is triggered today on the first `/player/hub` visit.
- The dashboard proves the Discord id from the OAuth identity
  (`dashboard/lib/discord.ts:62`); `player_passes` is the only entitlement source.
- Discord only delivers DMs to users who share a server with the bot, so the first-time
  prompt must live on the dashboard (and the community invite in
  `NEXT_PUBLIC_ISLANDS_DISCORD_INVITE` is what gets them in).

## Design

### 1. `bot/entitlement.py` (new)

Pure-ish module, one Supabase read per call, no new tables.

```
PLAYER_URL      = f"{dashboard_base()}/player"
dashboard_base() -> env DASHBOARD_URL, else "https://drlohithealth.com"
player_state(discord_id, now, fetch=None) -> {
    state: "unlinked" | "active" | "ended",
    kind, expires_at, days_left, is_trial,
}
```

- `unlinked` — zero rows in `player_passes` for that Discord id.
- `active` — `pass_active(rows, now)` is true.
- `ended` — rows exist but none is active (expired, revoked or trial over).

Also holds the exact copy (single source, testable):

| State | Bot reply |
|---|---|
| unlinked | "👋 First time here? Link your Discord on the dashboard — signing in with this same Discord account starts your 7-day free trial: <PLAYER_URL>" |
| ended | "🔒 Your trial has ended. Please visit the dashboard to continue: <PLAYER_URL>" |
| lookup failed | "❌ I couldn't check your Player Pass right now. Please try again in a minute." (never reads as expired) |
| active | (no refusal) |

### 2. DM commands

- **`!pass`** (aliases `!mypass`): never gated, in DM or server. Shows Active / trial days
  left / "trial ended — subscribe", plan kind, exact expiry, and the dashboard link.
- **`!island …`**: keep the current behaviour for a valid pass; add the gate for DMs:
  unlinked → onboarding copy, ended → subscribe copy, both without running the command.
  Server behaviour is unchanged (it still reports pass state for support).
- **`!maze` in DMs**: drop `guild_only` from the group and branch on `ctx.guild is None`:
  - `!maze status` — live maze event, next 3 discount moments, your DM toggle;
  - `!maze alerts on|off` — upsert `maze_subscriptions.alerts_enabled` for the live event
    (the per-player stream `player_alerts` already reads).
  - Any other subcommand in a DM answers "that one works in a server" plus the link.
  - All guild paths are untouched.
- **`!help` in DMs**: DM-aware topic list (player topics only; no staff sections).
- **Plain DM text** (not a command): one onboarding reply per user per hour (in-memory
  dict), so "anyone can talk to the bot" gets a useful answer without spam.
- **Guild-only command in a DM**: keep "❌ This command only works in a server." and append
  the dashboard link.

Gate mechanism: a `player_pass_required` decorator in `bot/entitlement.py` used by the
DM-reachable commands. It returns early (sending the copy) only when
`ctx.guild is None`; in a guild it is a no-op, so the existing per-guild gate stays the
single server-side rule. `main.py`'s global `premium_gate` is not modified except to
allow `!pass` (like `!help`) so an expired trial can still read its own state.

### 3. Dashboard

- `beginDiscordSignIn(mode, next?)` gains an optional destination; existing callers keep
  their current target. The landing hero's player door passes `/player`.
- `/player` (server component) becomes trial-aware and personalised:
  - anonymous: unchanged public overview;
  - signed in with no pass rows: start the trial (service client, same idempotency rule as
    `/api/player/trial`) and show "Free trial · N days left";
  - signed in with an ended trial: "Please subscribe to enable premium features" + plan
    picker;
  - signed in with a paid pass: plan, expiry, link to `/player/hub`.
- `/player/hub` locked copy changes to "Please subscribe to enable premium features";
  saved schedule picks stay, as today.
- No migration, no new env var required (`PLAYER_INVITE_URL` is optional for the bot).

### 4. Testing

- Python, offline, with the existing `FakeDB`/`FakeCtx` (`tests/fakes.py` needs a DM
  context — `FakeCtx` currently defaults `guild` to a fake guild):
  - unlinked DM → onboarding copy, command not executed;
  - ended pass → subscribe copy; active pass → command runs;
  - `!pass` in all three states and in a server;
  - `!maze status` / `!maze alerts off` in a DM write `maze_subscriptions`;
  - plain DM text → exactly one onboarding reply per hour;
  - a guild command in a DM still answers with the link.
- Existing suites (`tests/test_island_logic.py`, `test_pass_logic.py`, `test_maze_logic.py`,
  `test_bot.py`) stay green; `dashboard/tests/*` unaffected.

### 5. Follow-ups (not in this change)

- The hub's "Join Discord" setup step is hardcoded `false`; it could become a real
  shared-server check.
- No DM notice when a payment activates (the dashboard polls; the bot just starts working).
- The island ladder is still the placeholder fixture.

## Risks

- **DM reachability**: a player who never joins a shared server cannot be DM'd at all. The
  invite link is the mitigation; the onboarding copy and `/player` must both show it.
- **Trial timing moves**: the trial now starts on the first signed-in `/player` visit
  instead of the first `/player/hub` visit. Same rule (no pass history), one day earlier at
  most.
- **Two `on_message` listeners**: `war.on_message` returns early when there is no guild,
  so a DM onboarding listener does not interfere with attack logging.

## Implemented (2026-11-17)

- `bot/entitlement.py` (state machine, copy, DM check) — `tests/test_dm_entitlement.py` (18 tests).
- `bot/cogs/player.py` (`!pass` + one onboarding reply per DM per hour),
  `bot/cogs/island.py` (DM gate), `bot/cogs/maze.py` + `bot/cogs/help.py` (DM branches),
  `bot/main.py` (exempts `!pass`; DM pointer for guild-only commands) — `tests/test_dm_commands.py` (20 tests).
- Landing hero / every player sign-in now lands on `/player`; `/player` starts the trial
  server-side and shows the pass state; hub copy is "Please subscribe to enable premium features".
- Per-player island plans replace the old shared subscriber flow: see
  `docs/superpowers/plans/2026-11-17-dm-player-bot-and-island-planner.md` §"Island planner model"
  and `shared/migrations/2026-11-17-island-player-plans.sql`.
- No `PLAYER_INVITE_URL`: Discord only delivers DMs to users who share a server, and the hub
  already prints `NEXT_PUBLIC_ISLANDS_DISCORD_INVITE`.
