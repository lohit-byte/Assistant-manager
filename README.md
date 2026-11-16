# ⚔️ Monster Legends Assistant — team war dashboard + Player Pass

A Discord bot and web dashboard for Monster Legends. Two products, one codebase:

- **Team War** — a server dashboard for alliance staff: 48-hour war phases, missing/attack
  lists, warnings, aliases, teams and captains. Billed per server (7-day trial).
- **Player Pass** — an individual plan for any player: maze discount DMs and Progressive
  Islands skip-time DMs, in their local timezone. **7 days free with full access**, then
  $6/mo or $49/yr (₹299/₹2499) to keep it. No server admin needed.

The landing page has **two front doors** (Player login and Server login). After Discord login,
staff of a bot server choose between the server dashboard and their Player Hub; everyone else
lands in the Player Hub. The individual trial is automatic: full access for 7 days, locked on
day 8 until a pass is paid for.

# ✨ Features

### ⚔️ War Tracker
* **Dynamic Timers:** 48-hour phase timers (Defense & Attack) managed via Discord commands.
* **Compulsory self-reporting:** the bot cannot see in-game attacks, so a new war auto-fills the
  missing list from the team roster: every rostered player starts "missing" until they send a
  plain `attacks done` (or `attacks done 4/6` to report a partial count). A longer message that
  merely mentions the phrase is not counted — the bot tags the player and reacts ❓ so they resend
  it cleanly. Players who already met the requirement are never put back on the missing list.
* **Missing Attack Lists:** Track who missed attacks using an alias mapping system (no accidental `@mentions`).
* **One-tap "I attacked":** A persistent button on the live board, phase announcement and reminders; every tap is recorded in `war_logs` and removes the player from the missing list at the required count.
* **Approval Workflows:** Staff can approve/reject player self-logged attacks.
* **Warning System:** Issue and track warnings with automatic DM notifications to players.

### 👥 Teams & rosters
* **Many teams per server:** a main team plus feeder/recruiting teams, each with its own war channel (set up from the dashboard).
* **Roster:** `!team list`, `!team players <team>`, `!team add @user <team>` (moves a player from their old team and cleans its active war lists) and `!team remove @user`. A rostered player needs an alias first.
* **Per-team war rules:** `!war set attacks <number>` and `!war set exempt on|off` in a team channel store that team's values; global staff values are only the fallback outside a team. Maze stays server-wide.
* `!war missing add` and the 12h reminder validate against the team roster, so players who left a team/servers are flagged instead of pinged.

### 🗺️ Maze Island
* **Clock Syncing:** Sync the bot to the in-game countdown timer.
* **Automated Pings:** Schedule standard discount alerts (10%, 20%, 30%).
* **Manual Overrides:** Trigger immediate pings via Discord (`!maze ping`) or the Web Dashboard.
* **Player Preferences:** Players can opt-in/opt-out of ping notifications.

### 🎫 Player Pass (individual)
* **One pass, two alert streams:** maze discount windows (10 %, 20 %, 30 %, …) and Progressive
  Islands skip-time pings — sent by the bot as DMs, in the player's local time.
* **Public pages before signup:** `/player` shows the live maze timeline and island schedules;
  visitors can pick "my schedule" before creating an account.
* **Player Hub** (`/player/hub`): pass card, free-trial countdown, alert toggles, schedule picker
  and the next pings. **7-day free trial with full access**; after day 8 the hub is locked until
  a monthly/yearly Player Pass is paid for (no card needed for the trial, no auto-charge).
* **Islands schedules** are generated from the captured ladder and stored as steps; each ping
  arrives **2 minutes after** a skip/collect step.
* **Operator pages** (`/player/admin`): publish maze events, island events, ladders and
  schedules, and grant/revoke passes manually for support or comps.

### 📊 Web Dashboard
* **One-stop Overview:** Server settings, teams, captains and the live per-team snapshot on one page.
* **Server setup page:** staff-only **Manage → Server setup** is the single place to link each subteam’s war channel, name the team, assign its captains, and set the **Leader**, **Helper staff (co-lead)** and **Staff** role IDs the bot treats as staff (the Overview and Settings pages link straight to it).
* **Teams & Captains:** Link a war channel, name the team, and assign up to **4 captains per team** (1 leader + 3 co-leads, matching the game) who act as staff for that team only (bot commands + dashboard, never settings, billing or other teams).
* **Current-war attendance:** every rostered alias with attacks reported vs required —
  Done / Partial / Not reported / Excused — visible to members so the team can chase itself;
  staff can still add or remove missing entries, but never add a player who already reported.
* **Activity Rating:** One war score and grade (A+ … D) per player, visible to members; the raw attack log and undo trail stay staff/captain-only.
* **Two-door Discord OAuth2 login:** **Player login** goes straight to the Player Hub;
  **Server login** checks the visitor's Discord roles — staff get a chooser (server dashboard or
  Player Hub), everyone else is led to the Player Hub instead of a dead end. Server selection
  still lists every server you administer.
* **Light & Dark appearance:** a per-browser Light / Dark / Match device switch under **Settings**, applied before first paint (no flash) and remembered on that device.
* **In-context help and confirmations:** every staff control explains what it changes, and every successful save, edit or delete shows a success notification so staff can see it worked.
* **Paywall & Trials:** 7-Day Free Trial system integrated with Cashfree subscriptions.
* **Alias Management:** Player self-service alias creation, inline rename (live war lists move with the name), Staff override tables, and departed-member checks — `!alias list` flags members who left and `!alias prune` removes them from the alias list and active war lists.
* **Local Timezones:** Automatic conversion of Maze discount times to the user's local time.

## 🛠️ Tech Stack
* **Discord Bot:** Python (`discord.py`)
* **Dashboard Frontend:** Next.js (React) + Tailwind CSS
* **Backend & Database:** Supabase (PostgreSQL, Auth, Realtime)
* **Hosting:** Wispbyte (Bot) / Vercel (Dashboard)
* **Billing:** Cashfree (server plan) + Paddle (Player Pass)

## 💼 Subscription & Support
* **Team War** is billed per server. The first 7 days are free (Trial).
* **Player Pass** is individual: 7 days free with full access, then $6/mo or $49/yr
  (₹299/₹2499). The trial needs no card and does not auto-charge; the pass unlocks when paid.
* If you have any billing issues or need to claim a subscription manually, please email
  warbot.support@gmail.com

*  Created by [lohit/lohit-byte]

## ⚙️ Bot environment variables
Set these as process environment variables (Fly secrets / Wispbyte env) or in a
`.env` file at the repo root. The file is gitignored — never commit it.

| Variable | Required | Purpose |
| --- | --- | --- |
| `DISCORD_TOKEN` | yes | Bot login token |
| `SUPABASE_URL` | yes | Supabase project URL |
| `SUPABASE_SECRET_KEY` | yes | Service-role key (server-side only, bypasses RLS) |
| `DASHBOARD_URL` | optional | Link shown in billing notices |

## 🔐 Bot intents and permissions

Enable both **privileged intents** in the Discord Developer Portal (Bot → Privileged
Gateway Intents) before inviting the bot:

| Intent | Why the bot needs it |
| --- | --- |
| **Message Content** | `!commands` and `attacks done` messages |
| **Server Members** | member lists, staff/captain role checks, `!ids members`, `!roles` |

The invite URL lives in `dashboard/lib/constants.ts` and requests the permissions the
bot may use: View Channels, Send Messages, Manage Messages, Embed Links,
Read Message History, Mention Everyone and Add Reactions (`permissions=224320`).
No bot command assigns roles, so **Manage Roles is not required** — `!war set role`
only stores which role the channel's announcements ping.

If a server re-invites the bot with fewer permissions, live boards, embeds and
war/maze pings fail silently; re-invite with that URL after granting the two intents.

## 🚀 Deploying this version

1. **Supabase:** open `shared/schema.sql` and run everything from the
   `MIGRATIONS for existing databases` heading to the end of the file in the SQL editor
   (paste the whole block in one go). It adds the missing columns, creates `teams`,
   `team_captains` and `war_logs`, installs the idempotent RLS policies, and (2026-12 block)
   adds `guilds.plan`, makes Elite unlimited and locks the subscription columns to the
   service role. Safe to re-run.
   The `CREATE TABLE` statements earlier in the file are the fresh-install schema and are
   not part of this migration.
2. **Player Pass migration:** run `shared/migrations/2026-11-16-player-modes.sql` in the same SQL
   editor (safe to re-run). It creates the player tables (`island_events`, `island_schedules`,
   `player_passes`, `maze_subscriptions`, `island_subscriptions`, `player_admins`), the
   `current_discord_id()` / `is_player_admin()` functions and the player RLS policies. The maze
   calendar (`maze_events`) is the shared platform calendar from step 1 — one confirmed event
   drives both the team channel pings and the Player Pass DMs. Then run `supabase-push-5.sql` once
   to let anonymous visitors read confirmed maze events for the public preview pages. The live
   project already has the player tables; push 5 is the only new SQL.
3. **Bot:** redeploy. The bot keeps working without the
   migration, but captain checks, the attack log and Player Pass DMs need the new tables.
4. **Dashboard:** redeploy (Vercel) with the env vars from `dashboard/.env.example`
   (`NEXT_PUBLIC_SUPABASE_*`, `SUPABASE_SERVICE_ROLE_KEY`, and — for Player Pass checkout —
   `PADDLE_*`). Then open **Overview → Setup**, add each team (or import the channels the bot
   already tracks), assign captains, and save.
5. **Player Pass operator:** insert one row into `player_admins` with your Discord user id (the
   live project already has the owner id `704623764008075284`), then publish a maze or island
   event from `/player/admin`. The maze discount ladder itself is shared with the team calendar
   (`maze_settings` row 1, edited from the server maze page or `!maze windows set`); the player
   pages and DMs follow whatever ladder is stored there.

**Security model:** the bot talks to Supabase with the service-role key (it bypasses RLS);
the dashboard uses the anon key with a signed-in Supabase user. Every dashboard table now has
RLS enabled with an `authenticated` policy, so anonymous PostgREST calls cannot read or write
it (including `guilds.premium_status`). Subscription columns (`premium_status`, `plan`,
`max_teams`, `premium_ends_at`, `trial_ends_at`, `last_order_id`, `last_renewal_ping`,
`is_blacklisted`) are writable only by the service role; signed-in users keep UPDATE on the
server-config columns and cannot INSERT/DELETE guild rows. Player tables are keyed by the
immutable Discord identity (`auth.identities.identity_data->>'sub'`), and Player Pass rows are
written only by the service role (Paddle webhook + trial bootstrap). Staff/captain *scoping* is
still enforced by the UI and by the bot's service-role code, not by Postgres — a signed-in user
who crafts API calls can still edit another guild's channels/roles. If that trust model needs
tightening, move dashboard writes behind a server route that verifies Discord permissions
before using the service role.

**Known follow-ups:** the shared `maze_events` calendar still uses the legacy "any signed-in
user may write" policy while player DMs make a forged confirmed event more visible — a
staff-checked RPC/server route for calendar writes is the next hardening step. The trial lock is
a UI gate — the bot re-checks the pass before every DM, but RLS does not yet enforce pass-active
on subscription writes.

## 🧪 Tests
The bot tests run fully offline — no Discord/Supabase keys and no network
access are needed (fake Discord context + in-memory, FK-aware Supabase stand-in).
On a fresh Debian/Ubuntu box install the two test-only system packages first:

```bash
apt install -y python3-pytest python3-discord
python3 -m pytest tests -q
```

Dashboard logic tests (Player Pass pricing, island schedules, maze moments, Paddle
signatures, trial helpers) run with Node's built-in test runner:

```bash
cd dashboard && npm test && npx tsc --noEmit
```
