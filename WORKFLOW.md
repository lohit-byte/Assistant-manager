# Legends Assistant — Current Workflow Backbone

Snapshot: 25 November 2026, Asia/Calcutta. Repository `/root/projects/Assistant-manager`, branch `main`. The code snapshot described here is `6698d0d` (the workflow-improvements pass); this document was added in `4fa8a49`. This document describes the workflows exactly as the code behaves today; it contains no source code. When behaviour changes, update this file in the same change.

Audience: the owner/operator and anyone changing the bot, dashboard, database, pricing or alerts.

How to trust this document: code and the live database are the source of truth, and this file is updated in the same change as the behaviour it describes. Where a gap is still open, the "Known drift" section names it.

---

## 1. Product surfaces

| Surface | Who uses it | How it is reached | What it owns |
| --- | --- | --- | --- |
| Discord bot — server commands | Owner, appointed staff, team captains, players | Prefix commands in guild channels (`!`) | Wars, missing/excused lists, warnings, aliases, teams, maze alerts, server plans |
| Discord bot — DMs | Any player, including players in no server | Direct message to the bot | Player Pass state, maze DM preferences, island status, onboarding link |
| Server dashboard | Staff, captains for their team's war view, and alias members read-only | `/dashboard/<guild id>` and its pages | Setup, teams, war attendance/warnings, aliases, maze subscription, billing |
| Player Hub | Individual players | `/player`, `/player/hub`, `/player/maze`, `/player/islands` | Trial, Player Pass, alert toggles, island plans |
| Operator console | Platform owner allowlist | `/operator`, `/operator/passes` | Shared maze calendar, island events/ladders, manual pass grants |
| Payment webhooks | Paddle and Cashfree | Provider-to-server callbacks | Server plan grants, Player Pass grants, order idempotency |
| Background workers | The bot process | Started when the bot logs in | Reminder schedules, queues, member sync, pass-holder alert reconciliation, one-minute heartbeat |

There is no dashboard background worker. Dashboard pages read and write the database directly on request; the bot is what notices changes and performs Discord actions.

---

## 2. Actors and authorization

### 2.1 Discord-side actors

- **Member** — a Discord account with an **alias**. War tracking requires the alias; team-channel reporting also requires membership of that team (role first, roster fallback). Members with an alias on an active server (trial or paid) get a read-only dashboard and can always open Overview, Billing, plan information and Help & Support.
- **Server staff** — appointed by the owner or creator on **Dashboard → Server setup → Staff**, picked from the server's alias list (run `!alias sync` first when there are no aliases). Each appointee has one tier (Admin / Helper / Staff) and the features the owner or creator ticks (Admin defaults to all; Helper to War, Race, Maze and Aliases; Staff to War and Race). Appointees get only those features, in the dashboard and the bot; Discord Administrator/Manage Server holders get all features unless they are appointed, then the ticks win. Appointing, editing and removing are owner/creator-only; the creator never appears in the list. Sensitive actions (delete team, roster wipe, bulk aliases, war reset, plan or channel changes) are queued for the owner — they never apply directly for staff.
- **Owner** — the Discord server owner, mirrored to `guilds.owner_discord_id` by the bot on startup, the 5-minute sync and `on_guild_update`, so an ownership transfer is picked up automatically. Every feature on that server: billing, teams, appointments, feature toggles, channels. The owner is the approver for sensitive staff actions and bypasses the approval queue for their own actions.
- **Creator** — Discord ids in `CREATOR_DISCORD_IDS` (set on the bot host and on Forkrail). Owner-level on every server where they are a member; never listed in Server setup or any staff list; may also hold normally granted access. Also an approver: creator actions bypass the approval queue.
- **Team lead / co-lead / helper** — the 5 captain slots per team are labelled **Lead / Co-lead / Helper** (1 / 3 / 1), assigned on the team editor by the owner, creator, or staff with the Teams/Server setup feature; every slot is optional. Team-scoped: war board, attacks, missing/absent, race board and roster for that team only. They do **not** get server settings, alias management, maze, billing or other teams, and destructive or mass team actions queue for the owner. The bot's global staff checks still apply where noted.
- **Platform operator** — two separate layers exist:
  - Dashboard operator pages: Discord ids in the database allowlist. Only they can publish shared events/ladders and grant/revoke passes by hand.
  - Bot-wide maze administration: ids configured as maze administrators/developers. Only they can edit the shared maze calendar and the shared discount table, from Discord or the operator dashboard.
- **Developer** — ids configured as developers bypass the server premium gate and may run the force-upgrade command.

Paying for a plan activates premium only: it never grants staff or owner rights and never changes the owner.

### 2.2 Bot command gates

- Every guild command first passes the **server plan gate**:
  - developer ids bypass it;
  - help and the pass command stay reachable;
  - `war help` and `maze help` stay reachable;
  - the island command is exempt because a Player Pass holder may check their own alerts without a paid server plan;
  - DMs are allowed through this gate and handled by the DM/player gate instead.
- The server plan is active when the guild is not blacklisted and either:
  - plan status is premium and the paid end date is in the future (or there is no end date, meaning a manual lifetime grant), or
  - plan status is trial and the trial end date is in the future.
- If the lookup itself fails, the command is refused with a "try again in a minute" message; a database outage never silently unlocks a command.
- If the plan is inactive, the bot replies with a lock message and a link to that server's billing page.
- Player DM commands are separately gated by the Player Pass. A guild command is never gated by the Player Pass, and a DM command is never gated by a server plan.
- Server staff commands are further gated by the actor's granted features: the owner and creator get all features; Discord Administrator/Manage Server holders get all features unless appointed (then the ticks win); appointed staff get only their ticked features. Team-scoped commands use the captain slot for that team.
- Feature rights do not authorise a sensitive action on their own: for non-owners it queues for approval (see 2.4).

### 2.3 Dashboard gates

- Discord OAuth is the only login. The callback accepts local paths only and lands the Player door on the player surface and the Server door on the chooser.
- The chooser reads the visitor's Discord guild list in the browser, records the membership first, then checks whether the visitor is the owner, creator or appointed staff on any server where the bot is installed. Outcomes: staff access (both doors), no staff access (Player Hub), or check unavailable (both doors plus a sign-in-again path; never a dead end).
- The proxy (`dashboard/proxy.ts`, Next.js 16's replacement for `middleware.ts`) requires a signed-in session for dashboard, chooser and operator routes. The Player Hub itself stays public so its sign-in card can render.
- Server pages then rely on the guild-members mirror plus the owner mirror and `guild_staff`: a person is staff in the dashboard only if the bot's member sync marked them a member of that server and they are its `owner_discord_id`, an appointed `guild_staff` row, a creator id, or hold Discord Administrator/Manage Server. The mirror is refreshed immediately on join/leave and on member role/permission changes, including role edits, with the 5-minute loop as a fallback. A first-time staff member is recorded during the login flow so they are not mistaken for a player.
- Approval decisions are owner-level: the approvals API and the `Server setup → Approvals` card are visible only to the server owner and creator; a non-owner request goes through the queue instead of a direct write.
- Database row-level security scopes dashboard reads and staff writes to the caller's servers; the bot uses the service role and bypasses RLS.

### 2.4 Owner approval queue

- Sensitive actions by anyone other than the server owner or creator are **queued, not applied**: the dashboard or bot writes one `pending_changes` row and replies "sent to the server owner for approval". The bot DMs the Discord server owner an Accept / Reject prompt naming the action, the details and who requested it.
- The approval window is **48 hours**. Reject or expiry discards the row and nothing changes. Accept makes the bot apply the change through the same code path as a normal action and record `applied_at`; a failed apply records `failed` with the error.
- Only the Discord server owner (mirrored to `guilds.owner_discord_id`) and the creator ids decide. The server owner and creator also bypass the queue for their own actions. Discord Administrator / Manage Server gets every feature unless appointed (then the ticks win), but is **not** an approval bypass — that is the rogue-staff guard.
- Kinds are exactly the approved harmful list: `delete_team`, `roster_wipe`, `remove_staff` (owner/creator-only, never requestable by others), `alias_bulk`, `reset_war_attacks`, `change_plan`, `change_channels`, `team_mass`. Requesting one still needs the matching feature or team captaincy: Teams/War feature or that team's captaincy for team actions, Aliases for bulk alias changes, Server setup for plan/channel changes.
- The dashboard route validates a request and the bot re-validates the payload before applying it; the browser can never insert a row or record a decision directly.
- **Audit trail:** the owner and creator read `pending_changes` at **Dashboard → Server setup → Approvals** — pending requests first, then the settled history with the requester, decision, decider, applied time and any apply error.

---

## 3. Shared state model

| Object | Written by | Meaning / lifetime |
| --- | --- | --- |
| Guild settings row | Bot on install; dashboard setup/billing; payment webhooks | Server plan, trial/paid dates, team cap, owner mirror (`owner_discord_id`), maze and absence channels |
| Staff appointments (`guild_staff`) | Owner through the dashboard (service role); phase-1 migration | One row per appointed staff member: tier and feature checkboxes. Read by the dashboard and bot feature checks |
| Pending changes (`pending_changes`) | Dashboard routes and bot (service role); phase-2 migration | One row per sensitive action waiting for the owner: kind, payload, requester, status (pending/approved/rejected/expired/failed), decider, applied time and error. The approval queue and audit trail |
| Guild-members mirror | Bot (5-minute sync and Discord events); dashboard login sync | Who belongs to which server; combined with the owner mirror and `guild_staff` it is the dashboard's access source |
| Users and aliases | Dashboard, bot commands | Discord id ↔ in-game alias. The alias table is the membership source for war lists |
| Teams, team players, team captains | Dashboard and bot team commands | Team war channel, roster, up to five captain slots labelled Lead / Co-lead / Helper (1 / 3 / 1; all slots optional) |
| War settings | Dashboard and bot commands | Required attacks and whether absences are excused; per-team override, server default fallback |
| War row | Bot during the war; dashboard for attendance actions | One row per war channel: timeline, phase, active flag, missing list, excused list, attack counts, suppressed names, sent reminders, board message |
| Attack log | Bot | Signed per-report rows: self-reports positive, staff corrections and undo can be negative; the raw trail behind ratings and audit |
| Warnings | Bot at war end; dashboard and bot manual commands | Persistent list; war-end rows start pending, manual rows are already warned; issued pings carry a delivery trace (queued/sent/skipped/failed) |
| War ping queue | Dashboard inserts; bot drains and deletes | "Issue this warning in the channel" requests, so the dashboard never needs a bot token; dashboard-issued rows carry the warning id so the bot writes the delivery outcome back |
| Maze events | Bot calendar commands and operator console | One shared platform calendar; predicted, confirmed or cancelled; one event drives every server |
| Maze settings | Platform operator (Discord or operator dashboard) | Optional replacement for the built-in discount table |
| Maze server subscription | Dashboard and bot maze commands | Which channel receives discount posts, mention mode, on/off, already-sent windows |
| Maze player preference | Player command/dashboard | Per server: channel mention, DM, or off |
| Maze player subscription | Player Hub/bot | Per-player shared-event alert subscription with sent-moment progress |
| Maze ping queue | Dashboard inserts; bot drains and deletes | "Ping now" requests |
| Island events and schedules | Operator console | Published event, captured ladder, optional reference schedules |
| Island player plans | Player Hub API | Target node, computed steps, revision, ping progress, pings on/off |
| Player passes | Trial route, payment webhooks, operator console | One entitlement across maze and islands; monthly/yearly/trial rows |
| Processed orders | Payment webhooks | Provider order id claim that makes every webhook retry idempotent |
| Bot heartbeat | Bot, once a minute | Singleton row: last seen, process start, deployed commit, guild count, latency; read by the dashboard health route and operator page |
| Player admins | Manual/operator setup | Dashboard operator allowlist |

---

## 4. End-to-end workflows

## 4.1 Server onboarding

1. **Invite the bot.** Both privileged intents must be enabled (message content and server members). The invite requests the permissions the bot actually uses; the dashboard's per-server invite pins the guild id so the bot cannot land in the wrong server. A re-invite with fewer permissions makes boards, embeds and pings fail silently.
2. **Bot install creates the server row.** The bot creates a guild row and gives it a 14-day trial only when neither the guild id nor its Discord owner has claimed a trial before (history lives in `guild_trials` / `owner_trials`, migration `2026-12-26-trial-abuse-protection.sql`; otherwise the server starts on Free). It also mirrors the member list and starts its background loops. If the row already exists, the original trial dates are kept. On join the bot DMs the owner a four-step setup guide with a link to **Server setup**; if the owner's DMs are closed it posts the guide in the system channel, or the first writable text channel.
3. **First dashboard login.** The owner signs in through the Server door. The chooser checks owner/creator/appointed-staff access, the membership sync runs, and staff choose between the server dashboard and the Player Hub. `!setup` in Discord gives the same live prerequisites (plan, team/war-channel access, aliases, roster, optional channels and staff) and links here; it only reads setup and stays available after the trial ends.
4. **Server setup page.** Apply the pending permission migrations first (`2026-12-06T15-30-owner-staff-permissions.sql` owner mirror + `guild_staff`; `2026-12-06T16-30-owner-approval-queue.sql` `pending_changes`; `2026-12-06T17-00-team-captain-slots.sql` captain slot labels). The owner or creator sets the Maze channel and Absence channel, then appoints staff under **Staff**: run `!alias sync` in Discord first when there are no aliases, pick an alias, choose a tier and tick the features. Admins default to every feature, Helpers to War, Race, Maze and Aliases, Staff to War and Race. Appointments are owner/creator-only; the Discord owner and creator ids keep full access without being listed; Administrator/Manage Server holders get full access unless appointed (then the ticks win). The owner/creator **Approvals** card on the same page shows the sensitive-action queue and its audit trail.
5. **Create teams.** Each team gets a name, a war channel, an announcement/team role, a required-attack value (1–6) and an excused-absence rule. Up to five captain slots can be assigned per team (1 Lead, 3 Co-leads, 1 Helper; none of the slots is mandatory). The team cap comes from the plan: trial and Team = 1 team, Alliance = unlimited.
6. **Aliases and roster.** Add each player's alias first; a roster cannot accept a player without an alias. Add players to the team roster, then assign captains.
7. **First war.** Staff run the war clock in that team's war channel. The war row is created for that channel, and the rest of the lifecycle in section 4.4 begins.

The setup checklist on the Overview measures: teams, Maze channel, Absence channel. The bot being installed is counted as the base step. `!setup` in Discord adds the bot-side prerequisites: live plan state, aliases, roster, staff, and whether the bot can actually post in the linked war, Maze and Absence channels.

## 4.2 Player identity, trial and aliases

### Identity

- Discord OAuth is the login. The Discord id is the permanent identity; the dashboard and the bot read the same id.
- The alias is the in-game identity for war tracking. One Discord account may hold more than one alias (for example across teams); attack reports prefer the alias already present on the current war's missing list or attack counts, so a report lands on one identity.
- Aliases are required before: war attack logging, team roster membership, manual warnings through the bot, and warning rows at war end.
- Alias changes:
  - **Add** binds an alias to a mentioned player.
  - **Rename** moves live war counts and list entries to the new name; warning rows keep the alias snapshot they were created with.
  - **Delete** removes the player from live war lists instead of chasing them; history rows that snapshot the alias stay.
  - **List** flags members who left the server.
  - **Prune** removes departed members from the alias table and active war lists.
- The alias table is authoritative. A name deleted from the table (bot, dashboard or direct database edit) stops being chased; a rename made outside the dashboard is folded onto the current name when the bot next reconciles.

### Player trial

1. Opening `/player` as a signed-in player with no pass history shows a **Start my free trial** button. The page render itself never starts the trial, so link previews and crawlers cannot consume it.
2. Pressing the button POSTs the session-scoped trial route. It checks the account blacklist first (`users.is_blacklisted` blocks trials and checkout), then looks for any pass row for that Discord id; no history means it inserts a 14-day trial pass starting now, referenced as a trial. Blacklisted servers are likewise blocked from new trials and plan purchases by the dashboard checkout routes.
3. The operation is idempotent: a second tab or a retry finds the existing trial or the unique reference and reports "already started" instead of creating a second trial.
4. Any pass history — including an expired paid pass — blocks another trial. Blacklisted accounts cannot start a trial or buy or upgrade a Player Pass (dashboard `lib/blacklist.ts`).
5. The Player Hub starts the trial on a signed-in player's first client visit, and saving an island plan still ensures it; both are POSTs, not page renders. The trial grants exactly the same individual features as a paid pass. It involves no card and no automatic charge.

## 4.3 Team rosters and team scope

- A team owns one war channel and one announcement role.
- Adding a player moves them out of their previous team and scrubs them from that team's active war lists.
- Removing a player clears them from the team's active missing and excused lists.
- Team captains are scoped by channel: the bot maps the channel to the team's captain set. Captains can perform team war operations in that channel but cannot manage server settings, billing, aliases, or another team.
- A rostered player who leaves the Discord server is shown as departed; the bot's roster validation prevents pinging them and flags them instead.

## 4.4 War lifecycle

### Timeline

Attack is always the last 24 hours of a war. Standard wars are 48 hours (24h defence + 24h attack); Legendary League runs a 48-hour preparation (defence) day, so those wars are 72 hours. The real end is stored in `wars.war_end`; rows written before that column existed fall back to `war_start + 48h`.

Write `W` for the war end (T+48h normally, T+72h in Legendary):

| Moment | What happens |
| --- | --- |
| T+0 | Defence phase begins |
| W−24h30m | Defence-ends reminder to the team |
| W−24h | Attack phase begins; the bot posts the attack-start announcement with reporting instructions and the private "I attacked" flow |
| W−12h | Last 12 hours begin; the missing list becomes visible and fills automatically |
| W−6h | 6-hours-left attack reminder |
| W−3h | 3-hours-left attack reminder |
| W−30m | 30-minutes-left attack reminder |
| W | War ends: final list, per-team Lead/Co-lead notice (fallback War-feature staff, then team role/@here), then pending warning rows |

The clock is not wall-clock-dependent on the bot staying online: the war start and war end timestamps are stored, and a restarted bot computes the phase from them.

### Starting

- Staff start in a team's war channel with the time left in the current phase, for example defence ends in a stated duration or attack ends in a stated duration. Times accept days, hours and minutes (`2d`, `1d1h`, `20h`); defence can be up to 48h and attack up to 24h.
- The bot stores the real war end (`defence: now + time left + 24h`, `attack: now + time left`) and back-dates the war start for display. Starting during attack with a stated time left is supported.
- Starting inside a phase that has already passed its missing-window opening leaves the missing list open immediately; reminders whose moment has already passed by more than the grace window are marked as sent rather than fired late.
- Starting a war requires team staff permission in that channel and is subject to the plan's team cap. The cap counts **active war channels**, not rows in the team table. Trial and Team allow one active war channel, Alliance allows unlimited.
- One war row exists per channel. A channel cannot be shared by two guilds; if another server owns the channel id, the start is refused.
- If an old war row is still marked active but its war end already elapsed, the bot closes it first (including its final list and warnings) before starting the new war.
- A newly started war never seeds the missing list with the whole roster. The list stays deliberately empty until the last 12 hours.

### Defence and attack phases

- The status worker checks every 20 seconds.
- At the defence-to-attack boundary the bot records the phase change and posts the attack-start announcement.
- Scheduled reminders are fired once and recorded in the war row; a duplicate worker cannot fire the same reminder twice.
- If a reminder fails repeatedly (up to ten attempts), it is skipped; if it is more than one hour late, it is marked sent without being delivered, so the queue cannot loop forever.
- The live board, if staff created one, is refreshed roughly once a minute. It uses Discord relative timestamps so countdowns tick client-side without constant edits.
- Scheduled war activity is paused on a server whose plan is not active; it resumes if the server upgrades, because nothing was marked as sent while paused.

### Missing list

The missing list is a **last-12-hours chase list**, not a live record of everyone who has not reported.

- Before T+36h the stored list is kept empty and every stale row is cleared. The board and the missing-list command explain when the list opens.
- At T+36h it fills with every currently rostered alias (or every alias in the server when no team is linked) whose reported total is below the requirement.
- A player drops off the moment their recorded total reaches the requirement. A downward correction puts them back.
- A player added to the roster mid-window is chased automatically.
- A player who already met the requirement is never put back on the list by a reconciliation.
- Manual removal is remembered as a suppression, so the automatic sync does not re-add that player. Adding them back manually clears the suppression.
- An active dated absence excuses the player only while the period is running, and only if the server/team rule says absences are excused.
- Deleting an alias drops that player from live lists; renaming folds counts and entries onto the new name.
- At war end the same reconciliation runs in forced mode to produce the final list for the warning forward, even though the live window has closed.
- A failed alias read never rewrites the list; the bot keeps the previous stored list rather than stripping identities.

### Attack reporting paths

The bot cannot see in-game attacks. Every count is self-reported or staff-corrected. The accepted count is always capped at the requirement, never assumed.

**Accepted typed forms:** a whole message that is exactly "attacks done", "attacks done 4", "attacks done 4/6", or "4 attacks done", optionally with trailing punctuation or reaction-style decoration. The count must be 1–6; above six is refused because a war only allows six. A longer message that merely contains the phrase is not a report. Attack counts are never requested or recorded by DM: prompts are ephemeral, or one public line with a private pop-up.

1. **Typed count.** The bot checks the server plan, that a war exists, that it is active and in attack phase, that the author belongs to that team's channel, and that the author has an alias. It then records the total, logs the positive delta, adds a quiet check reaction, and adds an undo reaction when the report completed the requirement and removed the player from missing. No confirmation line is posted.
2. **Bare "attacks done".** The bot does not assume all attacks. It posts a one-line question in the channel (the only public part), with a button only the reporting player can use. That player gets a private count pop-up. Nothing is recorded until the count is submitted. Repeating the bare report deletes the previous prompt and posts a fresh one.
3. **Chat that mentions the phrase.** The bot replies only if that player still owes attacks, tags them, marks the message with a question reaction, and records nothing. It asks for a clean whole-message report.
4. **Reminder buttons.** Attack-phase pings carry the "I attacked" and "Custom" buttons. A press produces an ephemeral question only the presser sees, then the same private count pop-up. Pressing a button on an old or superseded reminder is refused with "check the latest message" so a count cannot land in the wrong war.
5. **Wrong phase/channel.** Before attack phase the bot refuses with the attack-start time. After the war ended it says to wait for staff to start a new war. A player reporting in another team's channel, or a player not on the roster, is refused by the channel/roster check.
6. **No alias.** The bot tells the player to ask staff for an alias; nothing is logged.
7. **Staff undo.** Staff can react with a cross to a report that is still in the bot's recent-report map for the current war. The undo writes a negative log entry and, while the missing window is open, puts the player back on missing.
8. **Staff exact correction.** Staff can set a player's total exactly in the war channel. The value is capped at the requirement; a change is written to the attack log with its signed difference, so a correction down records a negative staff delta.
9. **Dashboard reset.** Staff can reset a player from the war attendance row while the war is active. This zeroes every alias count for that player, removes the suppression, and adds them back to the missing list while the war is active (the list only has effect inside the last-12-hours window). A finished war cannot be reset. The reset then appends one negative attack-log row per alias key that had a positive count (staff source), so ratings and attendance fold back to zero instead of diverging from the live counts. If the audit insert fails, the previous counts and lists are restored and the error is shown.

Pop-up timing: the question view lasts 15 minutes; the count modal lasts 5 minutes. Only the reporting player can open or submit it. The channel prompt is deleted when answered or when the view expires.

### War end

1. At T+48h the status worker claims the close. The claim is atomic, so a deploy overlap cannot post two war-end pings or create duplicate warning rows.
2. The bot reconciles the final missing list against the current alias table.
3. It posts the war-end notice to that team's Lead and Co-leads (the captains of the channel's team), naming the still-missing players. With no captains in those slots it falls back to server staff appointed with the War feature, then to the team role or `@here`; it never uses a guild-wide role mention.
4. Only after that lead message, every still-missing player with a live Discord id becomes one pending warning row for that war. A player whose alias was deleted is skipped because they cannot be warned. Rows are idempotent per server/channel/war/player.
5. The board is edited to its ended state; the same war-end message is edited to report how many warning rows were forwarded, so nobody is pinged twice.
6. A transient database failure leaves the war active and the worker retries every 60 seconds instead of dropping the ending.

### Cancelling

- Team staff can cancel a war. Cancellation deletes the war row, clears counts/lists, deletes queued war pings, stops the watcher, and wipes the board's live state.
- Cancellation forwards **no** warnings and pings nobody. It is a clean reset, not a war end.
- Starting a new war afterwards is allowed.

### Dashboard war actions

- View current-war attendance per rostered alias: done, partial, not reported, excused.
- Add or remove a missing entry; the bot respects suppressions.
- Reset a player's attacks while the war is active; the reset writes the matching negative attack-log rows. For staff and team leads this is a sensitive action, so it queues for the owner's approval first.
- Review the persistent warning list and issue pending warnings; the Delivery column shows each issued ping's outcome and offers Retry.
- View the raw attack log and undo trail (staff/captain view).
- View activity ratings and grades.
- These writes go straight to the database; the bot notices them at its next sync or queue drain, typically within 20–60 seconds.

## 4.5 Absences

- Absences are posted in the configured Absence channel. One absence per line: alias (or several comma-separated aliases, or a mention) followed by a date range. Times are optional; a missing time means the whole day. Dates without a year resolve to the nearest sensible year.
- The bot parses each line against the server's aliases. Unknown aliases and unreadable or impossible dates are reported per line, and the valid lines are still applied.
- An absence is written into the player's own team's active war (the war whose roster or team role matches the player). On legacy or unscoped servers it falls back to the channels that cannot be scoped; it never writes to another team's war when a roster match exists.
- Only a currently running absence excuses the player. A future-dated post does not clear the player from the current missing list; the player is excused when the period starts.
- When the period ends, the entry is pruned, and the bot chases the player again if they still owe attacks.
- Deleting the absence post revokes its entries. Editing the post replaces the old period with the newly parsed one. Edits that do not change the post content (pins, embeds) are ignored.
- Manual entries via the war command have no dates and always count as excused while present.
- The team/server excused-absence rule controls whether an absence actually removes the player from chasing. If the rule is off, the absence is displayed but the player is still counted as missing.
- Staff can set the server's time zone with `!absence timezone <IANA name>` (alias `!absence tz`), print it with `!absence timezone`/`show`, and reset it to UTC with `off`/`none`/`utc`/`reset`/`clear`. Unknown zone names are rejected without saving; an unset or invalid zone falls back to UTC.

## 4.6 Warnings

Two warning sources share one persistent table:

1. **War-end pending rows** — created automatically after the war-end notice, one per still-missing player, with a snapshot of alias, attacks, requirement, channel and war start. They survive the war and start as pending.
2. **Manual warnings** — created from the dashboard or by staff command with a reason and issuer. They start as already warned. The dashboard has two manual actions: the War page bell records the warning **and** queues its one-player ping in one transaction, while the drawer's **Record warning** stores the row with no ping at all.

Lifecycle:

- Pending → staff choose **Issue warning** on the dashboard. Issuing runs one database function (`issue_warning`) in one transaction: it marks the row warned with a timestamp and delivery status `queued`, and inserts the warning-ping queue row carrying the warning id. An already-issued row is refused, and so is a row with no war channel or war start.
- The War page bell (**Warn player** beside a player who still owes) runs one database function (`issue_manual_warning`) in one transaction: it writes the warning with its channel/war-start snapshot, inserts the queue row carrying the warning id, and sets `ping_status='queued'`. A second ping for the same player and war is refused (`already_issued`), and a war without a start is refused (`missing_war`), so a half-saved warning or a duplicate @mention is impossible. The drawer's **Record warning** remains a plain insert with no queue row.
- The bot drains the queue every 20 seconds, up to five rows per pass. It claims a row by deleting it before sending, so two workers cannot post the same warning and a crash cannot leave it queued.
- A queued warning posts in the named war channel, mentioning only the player — never the team role or everyone. It still posts after the war has ended, with an "war has ended" tail. The text names the war start as a full Discord timestamp (`<t:…:f>`) so players can tell which war the warning belongs to; scheduled attack reminders are built elsewhere and never carry that line.
- The bot records the outcome back on the warning row: **sent** (with the time), **skipped** with a reason when the channel no longer exists, is in another server, the plan is inactive, the channel has no war, the war start is missing, or the queue row is malformed, and **failed** when Discord rejects the message or an unexpected send error occurs. The queue row is still deleted after every attempt, so one stale warning cannot block the queue.
- A skipped or failed row keeps its warned status; its delivery trace says what happened. The dashboard War page shows a **Delivery** column with that chip and reason, and a **Retry** action for skipped or failed rows. Retry re-queues the ping in the same one-transaction pattern; any other state is refused.
- The manual bot warning command additionally DMs the warned player. Closed DMs do not break the command. It requires an alias and global staff permission.
- Staff can list and remove warnings by id; the dashboard can delete manual rows. Warning history is intentionally kept after a war.

## 4.7 Maze Island

### Event model

- There is **one shared maze event** for the whole platform. Every server's pings derive from the same start time, so a correction reaches everyone in one step.
- The shared calendar can hold predicted, confirmed and cancelled events. The bot uses the live event, or the next event when none is live, considering events that ended less than six hours ago as still current.
- Operators may add predicted dates. A platform operator confirms or corrects the real start; the bot finds the nearest event within 24 hours and moves it. A move of more than 60 seconds is announced as a schedule correction and every server is re-armed.
- The shared calendar supports 7-day and 3-day events. The default discount ladder is seven days; a 3-day event uses the windows that fall inside it.
- Statuses: scheduled, confirmed, cancelled. A cancelled event is ignored by pings and reports.

### Discount windows

- The built-in table, measured from event start, is: 50% at 0–5 hours, 20% at 5–13 hours, 10% at 24–36 hours, 10% at 72–84 hours, 10% at 120–132 hours, 20% at 164–168 hours. There are real gaps with no discount between windows.
- This replaces the older guide-based table. The current code does not fire a 30% window.
- Platform operators may replace the table. The replacement is validated: windows must be ordered, non-overlapping, end inside the seven days, and use whole percentages from 1 to 100. Resetting restores the built-in table.
- The table is platform-wide: server staff cannot change it.

### Server subscription and arming

- A server has one maze subscription row: destination channel, mention mode (here, everyone, a role, or none), enabled flag, and sent-window history.
- Staff can start/confirm the event from Discord, which ensures the server subscription and arms timers; or configure the channel and mention mode from the dashboard. Stopping turns the server's alerts off without deleting the shared event.
- The sync loop runs every 60 seconds. It re-arms each server when the event, channel, mention mode, enabled flag or discount table changes. This is also how a restart recovers the schedule.
- Each window start produces a timer. A window is armed when its start is in the future or within the five-minute restart grace. A window already recorded as sent is skipped.
- When a timer fires, the bot re-reads the event and subscription. If the event moved, the server turned alerts off, the plan lapsed, or the window was already sent, it does nothing. Otherwise it posts the discount embed to the channel and records the window.
- Server DMs: if a player set their per-server maze preference to DM, the bot also DMs them the discount. The default is channel mention, not DM.

### Manual pings

- Staff can ping a percentage immediately from Discord or the dashboard.
- The dashboard route inserts a queue row; the bot drains up to five every 20 seconds and deletes each row. The Discord command posts immediately and also DMs players who chose DM.
- A manual ping is not recorded in the sent-window history, so it does not suppress a scheduled window.

### Player Pass maze DMs

This is a second, independent stream from the server channel alerts:

- Every active Player Pass holder is subscribed to each live confirmed shared event. A missing subscription means alerts are on; the hub only writes a row when the player changes the toggle.
- The player-alert worker reconciles every 60 seconds. It sends each due discount moment as a DM, records the sent moment, and tolerates a 60-minute catch-up window. A ping older than that is dropped.
- The DM is in the player's local time via Discord timestamps. The player can turn these DMs off from the hub or with the DM alert command, and can check the live maze and their toggle with the DM status command.

## 4.8 Player Pass and billing

### Entitlement states

For a Discord id, the pass is classified as:

- **unlinked** — no pass rows at all: the player is pointed to the dashboard to start the trial;
- **active** — at least one active monthly/yearly/trial row: full individual features;
- **ended** — rows exist but none is active: the player is asked to visit the dashboard to subscribe;
- **unknown** — the lookup failed: the player is asked to retry, never told to pay.

A row is active when its status is active, its kind is monthly or yearly, it has started, and it has not expired. Trial rows use the same kinds and are recognized by a trial reference. The DM gate re-reads the pass on every command, so paying restores DM commands immediately without a bot restart.

### Pricing and providers

| Product | USD (Paddle) | INR (Cashfree) |
| --- | --- | --- |
| Player Pass monthly | $1.99 | ₹99 |
| Player Pass yearly | $14.99 | ₹699 |
| Server Team monthly (1 team) | $3.99 | ₹299 |
| Server Team yearly (1 team) | $34 | ₹2,499 |
| Server Alliance monthly (unlimited teams) | $5.99 | ₹449 |
| Server Alliance yearly (unlimited teams) | $49 | ₹3,499 |

- Currency is a real switch: USD opens Paddle, INR opens Cashfree. Prices are computed from one plan table, never typed into copy.
- Paddle price ids are resolved server-side by plan key. There is no client-supplied product id.
- A Player Pass lasts 30 days monthly or 365 days yearly, from the grant time. A server plan adds 30 or 365 days to the later of now and the current paid end, so renewals stack instead of truncating.
- Server plans store plan id, team cap and paid end. Alliance's unlimited cap is the large numeric sentinel used by both bot and dashboard.
- Team and Alliance are the only server plans on sale. Starter, Pro and Elite are retired legacy ids kept in `LEGACY_PRICING_PLANS` so grandfathered subscriptions keep resolving; do not advertise them.

### Payment flow

1. The buyer chooses a plan and currency; the dashboard creates a provider checkout.
2. The provider sends a signed webhook.
3. The webhook verifies the signature and, for Paddle, the paid price id is authoritative: a price-bearing transaction must map to a configured plan and carry a staff-checked guild intent, otherwise it is ignored; only a transaction with no price id at all may fall back to custom data.
4. The webhook claims the provider order id in the processed-orders table. A duplicate delivery is recognized and treated as already handled.
5. It grants the product:
   - server: upsert the guild's plan, cap, premium status and paid end;
   - player: insert an active pass row with the provider order as its external reference. The unique provider/reference index makes the grant idempotent.
6. If the grant fails, the order claim is released so the provider's retry can grant the paid order instead of losing it.
7. Manual support grants/revocations from the operator page use the same pass table with a manual source.
8. A settled refund or chargeback reverses the paid entitlement: a Paddle adjustment (`adjustment.created`/`adjustment.updated` with action refund/chargeback and an approved/completed status) or a successful Cashfree refund (`REFUND_STATUS_WEBHOOK`, status SUCCESS) revokes the matching Player Pass and expires a charged-back server plan. The event id is claimed in `processed_orders` first, so a retried delivery is a no-op; the Cashfree order must already exist there, which is what stops a forged order id from matching anything.
9. A Paddle `subscription.canceled` never cuts the paid period: the guild's `premium_ends_at` is shortened to the earlier of the paid end and the current billing period's end (never extended), and the existing expiry path ends access on that date. The guild is found through the subscription→guild mapping claimed at grant time, with a signed staff intent as the fallback.

Expiry is computed from timestamps. There is no background expiry job; the next access check simply stops passing after the end date. A bot loop DMs Player Pass holders three days before expiry (one DM per pass, marked by `player_passes.reminded_at`, failed DMs retried on the next six-hour sweep).

## 4.9 Progressive Islands

1. **Operator publishes an event.** They create an island event (kind, title, start/end, captured ladder with node drops/prices, fetch window) and may publish reference schedules. Only allowlisted operators can do this. The public event gets a slug for the player page.
2. **Player opens an island page.** A signed-in player sees live published events. Without any pass history, saving the plan (a POST) still ensures the one-time trial; the page render does not start it. Without an active pass the plan API refuses with the subscribe message.
3. **Player picks a target node.** The request includes target, current node, already-collected items, optional buffer and an optional corrected time-left window. The corrected window is clamped to the server's remaining event time.
4. **The server computes the plan.** The plan is always recomputed from the event's ladder, never trusted from the browser. It is an exact least-gem optimiser over the captured drops/claim prices: it chooses waits versus gem claims to reach the target, reports total gems, total minutes, whether the target is reachable inside the budget, and the first ping time.
5. **The plan is saved.** Saving bumps the revision, resets the sent-ping history, and sets the plan start to now. Pings default on; the player can turn them off.
6. **The bot announces and pings.** The player-alert worker sees a revision it has not announced and sends one "plan saved/updated" DM. It then sends each due step as a DM at the step's claim/collect moment plus two minutes. It records delivered pings per revision and tolerates a 60-minute catch-up window.
7. **A missed collection is corrected by re-planning.** The player re-enters the time left and what they collected; the plan is rebuilt from that moment to the same target. The gem cost rises only as far as it must. The new revision is announced and the old ping history is discarded.
8. **Only active pass holders get pings.** Plans are skipped when the pass is inactive or the plan has pings off. Island data is read-only for normal players; the operator owns the ladder.

## 4.10 Dashboard pages

- **Landing** — two doors, Player and Server; a signed-in visitor still sees the landing page.
- **Choose** — post-login staff chooser; non-staff go to the Player Hub; an unavailable check shows both doors plus a fresh sign-in path.
- **Player** — individual page and post-login landing; shows the explicit **Start my free trial** button for a signed-in player with no pass history (the page GET no longer starts it), plus pass state and links.
- **Player Hub** — pass card, trial countdown, alert toggles, island plan summary and next pings; locks after expiry until a pass is paid.
- **Player maze / islands** — live/predicted maze, discount timeline, island events, target picker, plan builder and correction form.
- **Server selector** — every server the visitor can manage.
- **Server Overview** — setup checklist and live per-team snapshot.
- **Server setup** — the single place for staff appointments (tier + feature checkboxes, owner/creator only), the owner/creator Approvals card (queue and audit), maze channel, absence channel, teams, war channels, captains and per-team rules.
- **War** — attendance, warnings, attack log and ratings for the current war; missing add/remove, attack reset (queued for non-owners), warning issue.
- **Aliases, Settings, Billing** — alias management, appearance/war defaults, plan and checkout.
- **Operator** — shared maze calendar, island events/ladders, manual pass grants/revocations, plus a compact bot status row (heartbeat: online/stale, last seen, bot commit against the dashboard commit). Non-allowlisted users get an allowlist card; legacy player-admin URLs redirect here.

## 4.11 Bot startup and background work

Startup order:

1. Read the token; fail fast if it is missing.
2. Load every cog alphabetically; every file in the cogs folder is auto-discovered.
3. Register the persistent attack buttons so buttons on old reminders still resolve after a restart.
4. Wait for Discord readiness, test the database connection, and ensure a guild row exists for every installed server.
5. Mirror members for every guild, then start the five-minute member-sync loop.
6. Restore every active war from the database; close any whose war end already elapsed; otherwise start a status worker for it.
7. Re-arm maze timers from the shared event and each server's subscription; start the maze sync and queue workers.
8. Start the player-alert worker for pass holders.
9. Start the heartbeat writer: one upsert to the singleton heartbeat row now, then every 60 seconds, carrying the process start, the commit detected on the host (or `BOT_COMMIT_SHA`/`GIT_COMMIT`), guild count and write latency.
10. Print the ready line. This line is the host's deploy signal.

Background loops:

| Loop | Interval | Purpose |
| --- | --- | --- |
| Member sync | 5 minutes, plus join/leave/role events | Keep the dashboard's guild-members mirror current |
| War status | 20 seconds per active war | Phase switch, reminders, missing sync (once a minute); board refresh (~once a minute) is paid-only |
| War warning queue | 20 seconds | Drain dashboard-issued warning pings |
| Maze sync | 60 seconds | Re-arm timers after event/settings changes; recover after restart |
| Maze manual-ping queue | 20 seconds | Drain dashboard "ping now" requests |
| Player alerts | 60 seconds | Maze and island DMs for active pass holders |
| Bot heartbeat | 60 seconds | Upsert the singleton heartbeat row that the dashboard health route and operator page read |

`GET /api/health` also returns a best-effort `bot` block (last seen, start, commit, stale after 180 seconds) and keeps `ok: true` even when the heartbeat table or database is unavailable. The operator page shows online/stale, last seen, both the bot and dashboard commits, and an amber alert when the heartbeat is stale or the two commits differ (split deploy).

The dashboard has no equivalent loop. If it needs the bot to do something, it writes a queue row and the bot drains it.

---

## 5. Timing and time-zone semantics

- War times are stored and computed in UTC. Discord relative timestamps display each viewer's local time.
- Maze event starts are anchored in UTC (a date-only entry defaults to 11:00 UTC, the usual event start). Discounts are offsets from that start, so late joiners see the same absolute times.
- Island steps are minutes from the plan start, with a two-minute cushion after the claim moment. Both dashboard and bot use the same conversion.
- Player-facing times are rendered with Discord timestamps, so each player sees their own timezone. The only server-side time-zone setting is the absence zone (below).
- Absence dates are interpreted as wall-clock dates in the server's configured IANA time zone when set (`!absence timezone <zone>`, staff), otherwise UTC; a missing time means the whole local day. The stored window stays a UTC instant. The war board's absence column still renders those stored instants in UTC.

---

## 6. Failure behaviour and guarantees

- **Bot restart:** active wars resume from stored starts; expired wars close; reminders already sent stay sent; missed reminders within the grace window can still fire; missed maze windows are re-derived and scheduled if still in the future; buttons survive because their ids are persistent.
- **Database outage:** command gates fail closed with a retry message; a failed alias read never rewrites war lists; a failed war close leaves the war active and retries; warning queue rows are claimed by deletion so a crash cannot double-post.
- **Duplicate workers:** war close uses an atomic claim; war warning queue rows are claimed by deletion before sending; maze queue rows are deleted after processing; payment orders use a unique claim; trial and pass inserts rely on unique references.
- **Bot heartbeat:** a failed heartbeat write is printed as one line and retried on the next minute; it never stops the bot. A missing or stale heartbeat makes the dashboard show the bot as stale, not make the dashboard unhealthy.
- **Warning delivery:** a failed delivery-outcome write is printed only; the queue row was already claimed, so it never blocks the next warning. A skipped or failed row stays warned and can be retried.
- **Dashboard attack reset:** the live counts are cleared first; if the negative attack-log rows cannot be inserted, the previous counts and lists are restored and staff see the error.
- **Late work:** war reminders more than one hour late are marked sent, not delivered. Player maze/island DMs more than 60 minutes late are dropped. This is deliberate to avoid stale alerts; each deliberate drop is printed as one line instead of disappearing silently.
- **Dashboard freshness:** dashboard pages reflect the database on request. Bot-side changes appear only on the next page load; there is no realtime push.
- **Refund or chargeback:** the provider event is claimed in `processed_orders`, the matching Player Pass is revoked and a charged-back server plan expires. A failed write releases the claim and fails the delivery, so the provider's retry finishes the revocation instead of leaving a refunded entitlement live.
- **Subscription cancellation:** access continues to the paid period end; the plan is never cut off at the moment of cancellation.
- **Pass expiry reminder:** a failed DM prints one line and leaves the marker unset (retried on the next six-hour sweep); if the marker write fails after a delivered DM, the next sweep can send the reminder once more.
- **Plan lapse:** scheduled war and maze activity pauses when the server plan is inactive; nothing is marked sent, so it resumes after an upgrade. A war still ends on schedule while the plan is lapsed (final list, war-end notice, pending warning rows); queued warning and maze pings do not post until the plan is active again. Player DMs require an active Player Pass at send time.

---

## 7. Known drift and current gaps

These are current-state facts worth knowing before changing anything:

- **Schema migrations are runner-applied:** `shared/apply-migrations.sh` applies every file in `shared/migrations/` that is not yet recorded in `public.schema_migrations`, in filename order, and stops at the first error. `--dry-run` lists pending files; `--bootstrap` marks a hand-migrated database as current once. The health endpoint reports `schema.version` (from `public.schema_version()`) against the version the deploy expects (`dashboard/lib/schema.ts`), and the operator console warns on a mismatch, so a deploy that lands before its migration is visible instead of silent. The app still has fallbacks for a missing column, but the database is upgraded by the runner, not by hand.
- **Deploy is split:** pushing `main` auto-deploys the dashboard, but the bot host must be restarted to pull the push. Restarting without pushing re-runs the old commit; the operator page flags a bot/dashboard commit mismatch.
- **One war length:** the 48-hour, 24-hour-phase model is hard-coded. There is no configuration for a different war length.
- **One shared maze:** per-server maze schedules are subscriptions to one shared event; there is no per-server event start or per-server discount table.
- **Alias prerequisite:** a player without an alias cannot be tracked, warned through the bot, or rostered. This is intentional but is the most common onboarding failure.
- **Captains are not global staff:** captains act on their own team only and cannot manage aliases or manual warnings unless the owner also appoints them as server staff with the matching feature. Their destructive or mass team actions queue for the owner.

---

## 8. Change checklist

When changing any flow, keep these invariants or update this document deliberately:

1. **War identity** — one row per war channel; aliases are the player identity; a player can hold several aliases and counts must fold across them.
2. **Missing list window** — silent before the last 12 hours; never add a player who met the requirement; never assume all attacks from a bare report; cap at the 1–6 requirement.
3. **War clock** — attack is always the last 24h; the war end is stored in `wars.war_end` (48h standard, 72h Legendary); reminders are offsets from the end; a missed reminder is marked sent after the grace window.
4. **War end** — final reconcile, per-team Lead/Co-lead notice (fallback War-feature staff, then team role/`@here`; never a guild-wide role), then warning rows; cancellation forwards nothing; a transient failure must not strand an active war.
5. **Absence** — only a currently running period excuses; future absence waits; delete/edit revokes/replaces; the exempt rule decides whether it actually removes the player.
6. **Warnings** — pending rows come from war end; issuing marks warned and queues in one transaction; manual warnings are already warned; the delivery outcome is recorded; the queue deletes before sending.
7. **Maze** — one shared event and one shared discount table; corrections re-arm every server; sent windows are recorded; player DMs are a separate pass-holder stream.
8. **Player Pass** — trial is one per Discord id, starts only on an explicit action (button, hub visit, island-plan POST — never a page GET), and needs no card; paid rows grant 30/365 days; the gate re-reads on every DM command; expired and unknown states have different copy.
9. **Pricing and reversals** — one plan table per product; provider choice follows currency; paid price id is authoritative in the webhook; order claims are idempotent; a refund/chargeback revokes, a cancellation keeps the paid period, and an expiry reminder is sent once per pass.
10. **Islands** — the ladder is operator-owned; the plan is recomputed server-side; saving bumps the revision and restarts pings; a correction rebuilds from the player's entered progress.
11. **Access** — dashboard access comes from the guild-members mirror plus the owner mirror, `guild_staff` appointments and the creator ids; features are enforced per appointment; Discord Administrator/Manage Server holders get full access unless appointed (then the ticks win); captains are team-scoped; operators are allowlisted. Sensitive actions are approval-gated for non-owners (12).
12. **Approvals** — non-owner sensitive actions queue in `pending_changes`; the owner gets a DM Accept / Reject with a 48-hour window; only the server owner and creator decide and bypass; Discord Administrator/Manage Server does not; every decision and apply result stays in the audit trail.
13. **Deployment** — only necessary files; local tests and build; apply pending migrations (`shared/apply-migrations.sh`); push `main`; verify the dashboard health commit and schema version; restart the bot; verify the ready line and the bot heartbeat commit; re-check the chain.

---

## Appendix A — Command surface (user-facing)

**Guild — war (staff/captain where noted):**

- Start the clock: defence ends in a time, or attack ends in a time.
- View status (numbers only), the final report, or the list of players below the requirement.
- Missing list: list, add, remove (staff/captain).
- Excused list: list, add, remove (staff/captain); dated absences come from the Absence channel.
- Show, set or clear the server's absence time zone (staff, `!absence timezone ...`).
- Set required attacks (1–6), excused-absence rule, or the announcement role; team-scoped when used in a team channel.
- Create/stop the live board.
- Correct a player's exact attack count.
- Add, list or remove manual warnings; pending war-end warnings are issued from the dashboard.
- Cancel the war.
- Help pages.

**Guild — teams and aliases:**

- Team list, team players, add a player, remove a player.
- Alias add, remove, rename, list, prune.
- Staff helpers to print role ids, member ids, and members holding a role.

**Guild — maze:**

- Status, start/confirm the shared maze (platform operator only), stop this server's alerts, ping a percentage now.
- Alert preference per player (channel here, DM, off).
- Server ping mention mode (here, everyone, role, none).
- Discount table show/set/reset (platform operator only), shared calendar list/add/remove (platform operator only).

**DMs:**

- Pass state and trial days.
- Island status and next pings.
- Maze status and personal DM alert on/off.
- A plain DM gets one onboarding or lock reply per hour.

**Dashboard:** server setup (staff appointments + owner approvals), teams/captains, war attendance and warnings, aliases, maze subscription, billing, player hub and island planner, operator console.

---

## Appendix B — Environment and deployment map

Runtime configuration (names only):

- Bot: Discord token, Supabase URL, Supabase service-role key, dashboard URL, developer ids, maze administrator ids, `CREATOR_DISCORD_IDS` (falls back to developer ids), optional bot-commit override (`BOT_COMMIT_SHA`/`GIT_COMMIT`).
- Dashboard: public Supabase URL/key, service-role key, `CREATOR_DISCORD_IDS`, Paddle keys/price ids/environment, Paddle webhook secret, Cashfree app id/secret/environment, site URL.
- Secrets live in the host environment, never in the repository.

Deployment order:

1. Run the affected bot tests and dashboard logic tests/type-check/build.
2. Stage only the necessary files and push `main`.
3. Forkrail auto-deploys the dashboard; the health endpoint must report the pushed commit.
4. Apply the schema/migration files by hand in filename order if SQL changed; verify the effects. This pass adds the owner/staff permissions, owner-approval queue and team-captain-slots migrations (`2026-12-06T15-30`, `16-30`, `17-00`); apply them before the bot restart.
5. Restart the bot host so it pulls the push; wait for the ready line; read a changed file on the host to prove the commit arrived.
6. Re-check the whole chain: health commit, database, bot console.
7. Record what changed, where, the evidence, and the deploy state for the next session.

Bot host invite requirements: both privileged intents (message content and server members) and the permission set requested by the generated invite. Missing permissions make live boards and pings fail silently.

---

## Appendix C — Snapshot evidence

- Repository: branch `main`; snapshot date 25 November 2026; code snapshot `6698d0d` (the workflow-improvements commit described here); the document was added in `4fa8a49`, the workflow-improvements pass added 2026-11-25 and the document refreshed in the commit that follows `6698d0d`.
- Live dashboard health: `ok: true`, production; the dashboard commit and the bot heartbeat commit should match the snapshot once the pass is deployed.
- Latest behaviour at this snapshot: bot heartbeat/health, warning delivery trace with retry, dashboard-reset attack-log rows, and the trial starting only on an explicit action.
- Dashboard test suite and bot test suite are the local gates; no test counts are asserted here because they change independently of this document.

Maintenance rule: this file is the working backbone, not marketing copy. If a flow changes and this file is not updated, the change is incomplete.
