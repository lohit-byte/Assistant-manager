# ⚔️ Monster Legends Assistant — team war dashboard + Player Pass

A Discord bot and web dashboard for Monster Legends. Two products, one codebase:

- **Team War** — a server dashboard for alliance staff: 48-hour war phases, missing/attack
  lists, warnings, aliases, teams and captains. Billed per server (14-day trial).
- **Player Pass** — an individual plan for any player: maze discount DMs and Progressive
  Islands skip-time DMs, in their local timezone. **14 days free with full access**, then
  $1.99/mo or $14.99/yr (₹99/₹699) to keep it. No server admin needed.

The landing page has **two front doors** (Player login and Server login). After Discord login,
the server owner and appointed staff choose between the server dashboard and their Player Hub;
everyone else lands in the Player Hub. The individual trial starts from the **Start my free trial** button on
the player page: one click, no card, one trial per Discord id, full access for 14 days,
then locked until a pass is paid for.

**The bot also works in DMs.** Anyone can message it: first-time players are pointed at the
dashboard to link their Discord (signing in with the same account lets you start the trial),
then they can use `!pass`, `!island status` and `!maze status` right in the DM. When the trial
ends or the pass lapses, the bot answers "please visit the dashboard to continue" and the
dashboard asks them to subscribe; paying restores the DM commands immediately (the gate re-reads
the pass on every command).

# ✨ Features

### ⚔️ War Tracker
* **Dynamic Timers:** 48-hour phase timers (Defense & Attack) managed via Discord commands.
* **Compulsory self-reporting (last 12h):** the bot cannot see in-game attacks. The missing list is
  deliberately **silent through defence and the first 12h of attack** — a fresh war no longer starts
  with the whole roster on it. Reporting counts **from the start of the attack phase**: a bare
  `attacks done` never assumes "all done" — the bot asks that player how many attacks they did, and
  nothing is recorded until they enter the number in the player-private modal; `attacks done 4`
  (or `4 attacks done`) logs 4 straight away. Reports are only accepted in the player's own
  sub-team war channel (checked by the team role, roster fallback) and only while the attack phase
  is running; after a war has ended the bot answers "wait for staff to start a new war". The
  requirement is 1–6 attacks per player (a war only allows 6), and `!war status` is the at-a-glance
  view in numbers only — no alias lists, pings, buttons or reactions. The message is acknowledged
  with a ✅ on
  the player's own message; no confirmation line is posted, so the channel stays clean.
  In the
  **last 12h of the war** the missing list auto-fills with every aliased player on the team roster
  (or every alias in the server when no team is linked) who is still short of the required count, and
  a player drops off the moment they report their required count. A downward correction puts them
  back. A player added to the roster mid-window starts being chased automatically, and a longer
  message that merely mentions the phrase is not counted — the bot tags the player and reacts ❓ so
  they resend it cleanly. Players who already met the requirement are never put back on the missing
  list. Before the window the board says when the list opens and `!war missing` explains there is
  nothing to add yet. Staff can still remove a player by hand; the removal is remembered so the sync
  does not re-add them (use the absence channel for a player who is away). The alias table is the
  membership source: deleting an alias (from the dashboard, `!alias prune`, or the Supabase table
  editor) drops that player from the live war lists instead of chasing them, and an alias renamed
  outside the dashboard is relabelled with its attack counts folded onto the new name, so pings and
  the war-end warning list always match the current team.
* **Absence channel (excused):** link an **Absence channel ID** in Server setup. Members (or staff)
  post one absence per line as `alias 19 Nov - 21 Nov` — times are optional
  (`sam 19 Nov 18:00 to 21 Nov 22:00`), aliases may contain spaces, several aliases can share a
  period (`sam, bob 19-21 Nov`), and a bare `@mention` works too. The bot excuses the player only
  while that period is running: they are left out of the last-12h missing list and every attack
  reminder, the board and `!war absent list` show the period, they are chased again when it ends,
  and deleting or editing the post revokes/replaces the excuse. `!war absent add|remove` still works
  for a manual, no-date excuse (the `exempt_absent` team/server rule still controls whether absences
  are excused at all).
* **Missing Attack Lists:** Track who missed attacks using an alias mapping system (no accidental
  `@mentions`). Reminder pings list the aliases alphabetically, one per line, so a long list stays
  readable on a phone. Attack reminders mention **only the players who still owe attacks** — the
  team role is not pinged, and a stale list row for a player who already reported is filtered out
  before the ping goes out.
* **Persistent warning list:** when a war ends every alias still missing becomes a **Pending**
  row in the server's warning list (War page → Warnings tab). The final list is computed at war end
  even though the live missing window has closed, so the forward still works. The list survives the
  war; staff click **Issue warning** on a row and the bot posts the existing one-player warning ping
  in that team's war channel — even after the war clock has ended. The row then shows as **Warned**.
  Manual warnings recorded from the dashboard or `!warning add` keep working alongside it.
* **One-tap "I attacked":** the attack-phase start ping and every 12h/6h/3h/30m attack reminder
  carry the **✅ I attacked** button — except when everyone has finished, where the reminder is
  just the "everyone is done 🎉" line with no button. Pressing the button
  (or
  **✏️ Custom**) shows that player an **ephemeral** "how many attacks have you done?" question only
  they can see; the answer is recorded in `war_logs` and the player drops off the missing list at the
  required count. Tapping a button on an **old** reminder (an earlier war, or a reminder superseded
  by a newer one) replies "check the latest message" instead of asking a count that cannot be
  recorded. There is no reaction fallback: a raw ✅ reaction cannot carry an ephemeral reply in
  Discord, so it would have to post the question publicly. A typed report cannot be ephemeral
  either, so a bare `attacks done` posts the same one-line question in the war channel — only the
  number stays private in the modal. The question auto-deletes after
  15 minutes; only the reporting player can answer it. A bare `attacks done` asks the same question:
  the bot never assumes the maximum. Staff undo a typed report with ❌ (it stays visible in the
  channel), correct exactly with `!war attacks <alias> <count>`, or **Reset attacks** on that player
  from the dashboard's War → Attendance row actions (for falsely reported/abused entries; a reset
  puts the player back on missing so the bot chases them again).
* **Warning forward after the war-end ping:** the missing list is closed out and every still-missing
  player is moved to the persistent **Pending** warning list only after the war-end notice has gone
  out. That notice pings that team's Lead and Co-leads first, falls back to server staff with the War
  feature, then to the team role or `@here`, and never uses a guild-wide role mention — so staff are
  told first and the warning rows appear right after. `!war cancel` is different:
  it clears the whole war (counts, missing/excused lists, queued pings and the live board) and
  forwards **no** warnings.
* **Staff corrections and owner approvals:** self-reported attacks are recorded immediately, and staff undo a typed report with ❌ or correct the count with `!war attacks <alias> <count>`. A full **Reset attacks** from the dashboard is a sensitive action: for staff and team leads it is queued for the server owner's approval first; the owner and creator apply it directly.
* **Warning System:** Issue and track persistent warnings. Only the bot's manual `!warning add` command also DMs the player; a warning recorded manually in the dashboard does not DM, and war-end warnings are channel pings issued from the dashboard queue.

### 👥 Teams & rosters
* **Many teams per server:** a main team plus feeder/recruiting teams, each with its own war channel (set up from the dashboard).
* **Roster:** `!team list`, `!team players <team>`, `!team add @user <team>` (moves a player from their old team and cleans its active war lists) and `!team remove @user`. A rostered player needs an alias first.
* **Per-team war rules:** `!war set attacks <1-6>` and `!war set exempt on|off` in a team channel store that team's values; global staff values are only the fallback outside a team. Maze stays server-wide. A requirement above 6 is refused — a war only allows 6 attacks per player.
* `!war missing add` and the 12h reminder validate against the team roster, so players who left a team/servers are flagged instead of pinged.

### 🗺️ Maze Island
* **Clock Syncing:** Sync the bot to the in-game countdown timer.
* **Automated Pings:** Schedule the real discount windows measured from event start (50% at 0–5h, 20% at 5–13h, 10% at 24–36h, 72–84h and 120–132h, 20% at 164–168h).
* **Manual Overrides:** Trigger immediate pings via Discord (`!maze ping`) or the Web Dashboard.
* **Player Preferences:** Players can opt-in/opt-out of ping notifications.

### 🎫 Player Pass (individual)
* **DM-first:** `!pass` shows the pass and trial days left, `!island status` the target node and
  the next pings, `!maze status` the live maze and the player's own alert toggle. First-time DMs
  get one onboarding reply (the dashboard link); the 14-day trial starts on the dashboard.
* **One pass, two alert streams:** maze discount windows (50 %, 20 %, 10 %, …) and Progressive
  Islands claim/collect pings — sent by the bot as DMs, in the player's local time.
* **Public pages before signup:** `/player` is the individual page (and the post-login landing)
  where the trial is started (explicit button), and the page the bot's DM onboarding points at;
  it shows the pass state and links to the hub. `/player/islands/<slug>` sets the target node.
* **Player Hub** (`/player/hub`): pass card, free-trial countdown, alert toggles, island plan
  summary and the next pings. After the trial the hub is locked ("Please subscribe to enable
  premium features") until a monthly/yearly Player Pass is paid for. The plan picker has the same
  **INR / USD switch** as server billing: INR opens the Cashfree checkout (₹99/₹699), USD
  opens Paddle ($1.99/$14.99).
* **Per-player island plans:** the player picks a target node on the island page; the dashboard
  runs an **exact least-gem optimiser** over the captured ladder (drop rates + claim prices) and
  stores the steps. Each ping arrives **2 minutes after** its claim/collect moment and quotes the
  gem estimate. If a collection is missed the player re-enters the time left and what they have
  collected per resource; the plan is rebuilt from that moment to the same target — the gem cost
  rises only as far as it must. The full event window is used by default (a safety buffer is
  configurable), because the item pools keep filling until the event ends.
* **Operator pages** (`/operator`, not part of the player product): publish the game's maze and
  island events once (title, window, captured ladder), and grant/revoke passes manually for
  support or comps. Only Discord ids in `player_admins` can open it; normal players never see a
  link and get an "operator allowlist" card if they guess the URL. The old `/player/admin` URLs
  redirect there.

### 📊 Web Dashboard
* **One-stop Overview:** Server settings, teams, captains and the live per-team snapshot on one page. Overview, Billing, plan information and Help & Support are open to every member, so any member can start a payment for the owner; paying activates premium only and never grants staff or owner rights.
* **Owner & staff permissions:** the Discord server owner has every feature on that server, and ownership transfers are picked up automatically. Everyone else gets only the features the owner ticks when appointing staff (Admin defaults to all; Helper to War, Race, Maze and Aliases; Staff to War and Race); Discord Administrator/Manage Server holders keep full access. The creator tier (`CREATOR_DISCORD_IDS`, set on the bot host and Forkrail) is owner-level where present and never appears in Server setup or a staff list. Captains are team-scoped; members with an alias are read-only.
* **Owner approvals:** sensitive non-owner actions are queued instead of applied — delete team, wipe or rename roster, bulk alias rename/remove, reset war attacks, change or cancel the plan, change server/team channels, and mass roster edits. The bot DMs the Discord server owner Accept / Reject (48-hour window; reject or expiry changes nothing) and applies the change only after Accept. The server owner and creator bypass the queue; Discord Administrator/Manage Server does not. Pending requests and the settled audit trail live in **Server setup → Approvals** for the owner and creator.
* **Server setup page:** **Manage → Server setup** is the single place to link each subteam’s war channel, name the team, assign its captains, set the **Maze channel** and **Absence channel**, and appoint server staff. Only the owner appoints staff, and only from the server’s alias list (run `!alias sync` in Discord first when it is empty): pick a tier — **Admin**, **Helper** or **Staff** — and tick the features that person may use. Defaults: Admin = War, Race, Maze, Aliases, Teams and Server setup; Helper = War, Race, Maze and Aliases; Staff = War and Race. Appointees are listed with their features; editing and removal are owner-only. The old Leader / Helper / Staff role-ID fields are gone. For the owner and creator the page also shows **Approvals**, the sensitive-action queue and its audit history. The Overview and Settings pages link straight to it.
* **Teams & Captains:** Link a war channel, name the team, and assign up to **5 captain slots per team** — 1 **Lead**, 3 **Co-leads** and 1 **Helper** (matching the game; every slot is optional). They act on that team only — war board, attacks, missing/absent, race board and roster, in the bot and on the dashboard — and never on server settings, billing, aliases, maze or another team. The owner assigns them on the team editor, and the war-end notice names that team's Lead and Co-leads.
* **Current-war attendance:** every rostered alias with attacks reported vs required —
  Done / Partial / Not reported / Excused — visible to members so the team can chase itself;
  staff can still add or remove missing entries, but never add a player who already reported.
* **Warning list:** the Warnings tab is persistent across wars — pending war-end forwards and
  already-issued warnings, with an **Issue warning** action per pending row that queues the bot's
  channel ping (works for a finished war too).
* **Activity Rating:** One war score and grade (A+ … D) per player, visible to members; the raw attack log and undo trail stay staff/captain-only.
* **Two-door Discord OAuth2 login:** **Player login** goes straight to the Player Hub;
  **Server login** checks the visitor's access — the server owner and appointed staff get a chooser
  (server dashboard or Player Hub), everyone else is led to the Player Hub instead of a dead end.
  Server selection still lists every server you administer.
* **Light & Dark appearance:** a per-browser Light / Dark / Match device switch under **Settings**, applied before first paint (no flash) and remembered on that device.
* **In-context help and confirmations:** every staff control explains what it changes, and every successful save, edit or delete shows a success notification so staff can see it worked.
* **Paywall & Trials:** 14-Day Free Trial system integrated with Cashfree and Paddle subscriptions.
* **Alias Management:** Player self-service alias creation, inline rename (live war lists move with the name), Staff override tables, and member import — `!alias list` flags members who left, `!alias sync` imports team players only (visitors with no team role or roster are skipped, and it refuses rather than importing everyone when no team scope is configured), `!alias sync @role @user` imports exactly the mentioned members, `!alias sync all` imports everyone deliberately, and `!alias prune @role` removes exactly that role's aliases, and `!alias prune` removes aliases of departed members and non-players from the alias list and active war lists. Every sync is two-step: the bot first lists the aliases it would add in alphabetical order and writes nothing until staff press ✅ Confirm.
* **Local Timezones:** Automatic conversion of Maze discount times to the user's local time.

## 🛠️ Tech Stack
* **Discord Bot:** Python (`discord.py`)
* **Dashboard Frontend:** Next.js (React) + Tailwind CSS
* **Backend & Database:** Supabase (PostgreSQL, Auth, Realtime)
* **Hosting:** Wispbyte (Bot) / Forkrail (Dashboard)
* **Billing:** Cashfree (server plans and the INR Player Pass) + Paddle (server plans in USD and
  the USD Player Pass)

## 💼 Subscription & Support
* **Server plans** (Team, Alliance) are billed per server. The first 14 days are free (Trial).
  - Team: $3.99/mo · ₹299/mo · $34/yr · ₹2,499/yr — 1 team (up to 30 players)
  - Alliance: $5.99/mo · ₹449/mo · $49/yr · ₹3,499/yr — unlimited teams and alert channels
  - Both unlock every feature; they differ only in tracked teams/channels per server.
* **Individual Pass** is personal: 14 days free with full access, then $1.99/mo or $14.99/yr
  (₹99/₹699). The trial needs no card and does not auto-charge; the pass unlocks when paid.
* If you have any billing issues or need to claim a subscription manually, please email
  warbot.support@gmail.com

**If a server plan lapses while a war is running,** the war still ends on schedule: the bot
records the final list, posts the war-end notice and creates the pending warning rows. Only
scheduled activity pauses while the plan is inactive — phase announcements, attack reminders
and live-board refreshes are not sent (nothing is marked as sent, so anything still in its
window resumes after an upgrade), and queued maze or warning pings do not post while the plan
is inactive.

*  Created by [lohit/lohit-byte]

## ⚙️ Bot environment variables
Set these as process environment variables (Fly secrets / Wispbyte env) or in a
`.env` file at the repo root. The file is gitignored — never commit it.

| Variable | Required | Purpose |
| --- | --- | --- |
| `DISCORD_TOKEN` | yes | Bot login token |
| `SUPABASE_URL` | yes | Supabase project URL |
| `SUPABASE_SECRET_KEY` | yes | Service-role key (server-side only, bypasses RLS) |
| `DASHBOARD_URL` | optional | Links shown in billing notices and in the DM player surfaces (falls back to `https://drlohithealth.com`) |
| `CREATOR_DISCORD_IDS` | optional | Comma-separated Discord ids with owner-level access on every server where they are members. Never shown in Server setup or a staff list; the bot falls back to `DEVELOPER_IDS` when unset. Set it on the bot host **and** on Forkrail (server-side only). |

## 🔐 Bot intents and permissions

Enable both **privileged intents** in the Discord Developer Portal (Bot → Privileged
Gateway Intents) before inviting the bot:

| Intent | Why the bot needs it |
| --- | --- |
| **Message Content** | `!commands` and `attacks done` messages |
| **Server Members** | member lists, staff/captain role checks, `!ids members`, `!roles` |

The invite URL is built by `botInviteUrl()` in `dashboard/lib/constants.ts` and requests
the permissions the bot may use: View Channels, Send Messages, Manage Messages, Embed
Links, Read Message History, Mention Everyone and Add Reactions (`permissions=224320`).
Dashboard invites started from a server pass that `guild_id` (plus
`disable_guild_select=true`), so Discord skips the server picker and the bot can never
land in the wrong server; the landing page uses the generic URL because no server is
known there. No bot command assigns roles, so **Manage Roles is not required** —
`!war set role` only stores which role the channel's announcements ping.

If a server re-invites the bot with fewer permissions, live boards, embeds and
war/maze pings fail silently; re-invite with that URL after granting the two intents.

## 🚀 Deploying this version

1. **Supabase:** the single SQL source of truth is `shared/schema.sql` (fresh install) plus
   every file in `shared/migrations/`, applied in filename/date order after it. Run them with
   `shared/apply-migrations.sh` — it applies every file not yet recorded in the
   `schema_migrations` ledger, in filename order, and refuses to continue past the first error.
   `--dry-run` lists pending files and `--bootstrap` marks an existing hand-migrated database as
   current once. Files are idempotent and safe to re-run, so the SQL editor still works as a
   fallback. The schema file creates
   the base tables (`guilds`, `teams`, `team_captains`, `war_logs`, …) and the idempotent
   column/RLS blocks. The migrations then add, in filename order: guild roles/channels, the
   premium write locks, the Player Pass tables and policies, the race-condition fix, war
   warning pings and the persistent warning list
   (`shared/migrations/2026-11-18-war-warning-list.sql`: `warnings.status/source/...`,
   `war_pings.war_start`, `wars.missing_excluded`). `2026-11-17-tenant-rls.sql` (run before the
   2026-11-18 file) replaces the coarse policies with tenant-scoped RLS; the warning-list
   migration only adds columns/indexes, so it needs no new policies. The phase-1 permission
   migration (`shared/migrations/2026-12-06T15-30-owner-staff-permissions.sql`) adds
   `guilds.owner_discord_id` (the Discord owner mirror), the `guild_staff` appointment table and
   the staff-recognition helper, replacing the old leader/co-lead/staff role columns. Phases 2 and 3 add
   `shared/migrations/2026-12-06T16-30-owner-approval-queue.sql` (`pending_changes`: the owner
   approval queue and audit trail) and `shared/migrations/2026-12-06T17-00-team-captain-slots.sql`
   (`team_captains.slot` labels Lead / Co-lead / Helper, with a backfill).
2. **Player Pass migration detail:** `shared/migrations/2026-11-16-player-modes.sql` creates the
   player tables (`island_events`, `island_schedules`, `player_passes`, `maze_subscriptions`,
   `island_subscriptions`, `player_admins`), the `current_discord_id()` / `is_player_admin()`
   functions and the player policies. `shared/migrations/2026-11-17-island-player-plans.sql`
   adds `island_player_plans` (one per player+event: target node, steps, revision, sent pings),
   which is what the bot now pings from. The maze calendar (`maze_events`) is the shared platform
   calendar — one confirmed event drives both the team channel pings and the Player Pass DMs.
   The final `2026-11-17-tenant-rls.sql` migration adds the tenant-scoped RLS: a `guild_members`
   table (kept in sync by the bot) maps Discord identities to the guilds they belong to, and
   `processed_orders` gives Paddle webhooks idempotency. Anonymous visitors can read confirmed
   maze events for the public preview pages.
3. **Bot:** redeploy and set the operator ids in `.env` (nothing is hardcoded in the
   source any more): `DEVELOPER_IDS` — comma-separated Discord ids that bypass the
   premium gate and may run `!force` — plus optional `MAZE_ADMIN_IDS` for accounts
   allowed to edit the shared maze calendar and discount ladder (unset falls back to
   `DEVELOPER_IDS`). On startup the bot fills `guild_members` from Discord so tenant
   RLS knows who belongs to each server; it re-syncs every five minutes and on
   member/role changes. The bot keeps working without the migration, but captain
   checks, the attack log and Player Pass DMs need the new tables.
4. **Dashboard:** redeploy on Forkrail with the env vars from `dashboard/.env.example`:
   `NEXT_PUBLIC_SUPABASE_*`, `SUPABASE_SERVICE_ROLE_KEY`, `CASHFREE_*` (server plans and the
   INR Player Pass checkout), `PADDLE_*` + `NEXT_PUBLIC_PADDLE_*` (server plans in USD and
   the USD Player Pass checkout) and `CREATOR_DISCORD_IDS` (owner-level ids, server-side only;
   set the same ids on the bot host). The Cashfree and Paddle server/client pairs must point at
   the same environment (both production or both sandbox); team Paddle price ids are production
   ids in `dashboard/lib/pricing.ts`. Apply the phase-1 permission migration first, then run
   `!alias sync` in the server, open **Overview → Setup**, add each team (or import the channels
   the bot already tracks), appoint staff under **Server setup → Staff**, assign captains, and
   save.
5. **Player Pass operator:** insert one row into `player_admins` with the operator's Discord user
   id (taken from server-side config/env, not hardcoded in the repo), then publish a maze or
   island event from `/operator`. The maze discount ladder itself is shared with the team
   calendar (`maze_settings` row 1); it is platform-operator-owned and edited once from the
   server maze page or `!maze windows set`, and the player pages and DMs follow whatever ladder
   is stored there.

**Security model:** the bot talks to Supabase with the service-role key (it bypasses RLS);
the dashboard uses the anon key with a signed-in Supabase user. Every dashboard table has RLS
enabled with an `authenticated` policy, so anonymous PostgREST calls cannot read or write it
(including `guilds.premium_status`). The tenant-scoped policies installed by
`2026-11-17-tenant-rls.sql` restrict signed-in reads and writes to the guilds listed for that
identity in `guild_members`, which the bot keeps in sync (and `/api/guild/sync` records on
first dashboard load), so a signed-in user can no longer reach another guild's rows by crafting
API calls — including update/delete by a bare row id. Within that guild, writes additionally
require the identity to be guild staff (the Discord server owner, the creator ids, Discord
Administrator/Manage Server, or an appointed `guild_staff` row) **and** the server's plan to be
active; per-feature checks then gate individual pages and actions, and reads also cover captains.
The shared maze calendar and discount ladder are writable only by platform operators
(`player_admins`), so staff of one server can no longer change every server's schedule.
Subscription columns (`premium_status`, `plan`, `max_teams`, `premium_ends_at`, `trial_ends_at`,
`last_order_id`, `last_renewal_ping`, `is_blacklisted`) are writable only by the service role;
signed-in users keep UPDATE on the server-config columns and cannot INSERT/DELETE guild rows.
Player tables are keyed by the immutable Discord identity
(`auth.identities.identity_data->>'sub'`), and Player Pass rows are written only by the service
role (Paddle/Cashfree webhooks + trial bootstrap); `processed_orders` makes the payment webhooks
replay-safe and the Cashfree handler also enforces a timestamp window and a plan-price match.
Per-team *captain* write scope and the premium read-only UI are still enforced by the UI and the
bot's service-role code.

**Known follow-ups:** the owner-approval queue (phase 2) and the per-team war-end pings (phase 3)
are in place. The trial lock is a UI gate — the bot re-checks the pass before every DM, but RLS
does not yet enforce pass-active on subscription writes.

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
