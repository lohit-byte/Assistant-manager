# War missing list -> persistent warning list

Date: 2026-11-18
Status: approved by the user (pending queue + War page Warnings tab; partial reporters stay
missing until the required attack count).

## Update 2026-11-19

The user revised the missing-list timing: it is now **silent through defence and the first 12h of
attack**, and only the last 12h of the 48h war list players who still owe attacks (they drop off
the moment they report). A war end still computes the final list for the pending-warning forward.
An **absence channel** (`guilds.absence_channel_id`, set in Server setup) now feeds dated excused
entries: a post `alias 19 Nov - 21 Nov` excuses that player only inside the period, keeps them out
of the missing list and attack reminders, and the entry is pruned once the period ends. Manual
`!war absent add` entries stay no-date and always excused.

## Goal

1. The active war's **missing list** contains every aliased player who has not yet reported
   the required number of attacks (button `I attacked`, `attacks done`, staff correction).
   It is auto-filled and kept in sync for the whole war, not just seeded once at war start.
2. When the war ends, every alias still on the missing list is **forwarded to a persistent
   warning list** (status `pending`, one row per player per war).
3. The warning list survives the war and is staff-visible as a table on the War page →
   Warnings tab. Staff can issue a warning for a pending row; the bot then posts the existing
   one-player warning ping in that team's war channel (the ping wording stays as it is).
4. Reminder pings (12 h / 6 h / 3 h / 30 m / attack started / war end) show the missing
   aliases **sorted, de-duplicated and one per line** so a long list is not a messy paragraph.

A player's multiple aliases are folded into one missing/warning row (the same identity the
dashboard attendance table uses). Partial reports stay on the missing list until the
required count is reached (if required = 4 then 4/4 clears them).

## Database

### `warnings` (extended, becomes the persistent warning list)

| column | meaning |
| --- | --- |
| `status` | `pending` = forwarded from a war end, waiting for staff; `warned` = warning issued |
| `source` | `war_end` (auto-forwarded) or `manual` (staff recorded in the dashboard / Discord) |
| `channel_id` | war channel the ping goes to (NULL for legacy manual warnings) |
| `war_start` | the war that produced the row (NULL for legacy manual warnings) |
| `alias_name` | alias snapshot, used by the ping |
| `attacks`, `required` | progress snapshot at war end / issue time |
| `warned_at` | when the warning ping was issued |
| `reason`, `issued_by`, `discord_id`, `created_at` | unchanged |

New unique index `(guild_id, channel_id, war_start, discord_id)` makes the war-end forward
idempotent (NULL columns never collide, so manual warnings stay unlimited). New index
`(guild_id, status, created_at DESC)` for the tab.

### `war_pings` (extended)

`war_start TIMESTAMPTZ` — the warning belongs to that war, so the bot can post the ping even
after the war ended (and uses that war's end in the message instead of a newer war's).

### `wars` (extended)

`missing_excluded JSONB DEFAULT '[]'` — players staff explicitly removed from the missing
list. The auto-sync honours it (otherwise a removed entry would come straight back); a new
war resets it. `!war missing add` removes the name from the exclusions.

## Bot behaviour (`bot/cogs/war.py`)

* `reconcile_missing(...)` (pure): builds the missing list from the team roster aliases (or
  every guild alias when the channel has no team roster), the war's `attack_counts`,
  `absent_list` (only when `exempt_absent`), and `missing_excluded`. One entry per player,
  `{name, id}`, sorted by name. Name-only legacy/manual entries are kept while still short.
* `_sync_missing(...)` reads roster + aliases, calls the pure helper, persists when changed and
  returns it. Called at war start (replaces `_seed_missing`) and on every status-updater tick
  (20 s), before reminders, so late aliases/roster additions are chased and the board never
  shows a stale list.
* `finish_war` forwards the final missing list to `warnings` (`status='pending'`,
  `source='war_end'`, reason `Missed N/M attacks — war ended`). It resolves ids from aliases,
  upserts on the unique key, never raises into the war-end path, and the end embed mentions
  the forwarded count.
* `_send_warning_ping` accepts an ended war when the queued row carries `war_start`; it keeps
  the current ping text for a live war and uses "The war has ended." as the tail for a
  finished one. Only the player is mentioned (unchanged).
* Display helpers sort and de-duplicate aliases; miss roll / reminders print one alias per
  line (`• alias (@user)`), cap well below Discord's 2000-char message limit, and add
  `…and N more`. Board missing/absent fields use the same sorted data.
* `!war missing remove` records an exclusion; `!war missing add` clears one. `absent add`
  already removes a player from missing and keeps them out via the excused rule.

## Dashboard

* `Warning` type gains status/source/channel/war/alias/attacks/required/warned_at.
* `lib/data.ts`: `addWarning` writes `status='warned', source='manual'`; new
  `issueWarning(supabase, guildId, warning, requestedBy)` queues the `war_pings` row with
  `war_start` and flips the row to `warned`; `listWarnings` shows pending first.
* War page → Warnings tab: Status badge (Pending / Warned), Attacks, War-ended columns; staff
  see an **Issue warning** bell on pending rows (works after the war ended, including when the
  channel's war is closed). The existing per-alias bell and "Record warning" flow stay.
* Dashboard removal of a missing entry also appends to `wars.missing_excluded`; adding a
  player removes them from the exclusions, so the bot's auto-sync cannot fight staff.

## Tests

* Bot: `reconcile_missing` (roster scoping, every-alias fallback, excused, excluded,
  partial-vs-required, sorting, legacy entries), sync at war start/updater, war-end forward
  (fields, idempotent, unresolved names skipped), post-war warning ping (sends, same wording,
  ended tail), formatting (sorted, one per line, capped).
* Dashboard: `tsc --noEmit` + existing `check:*` scripts; new pure test for the warning-list
  helper if one is added.

## Update 2026-11-20

Reporting flow revised after user feedback (no DMs):

* A bare `attacks done` (or a ✅ reaction / the ✅ button on a reminder) no longer assumes all
  required attacks.
  The bot posts one short-lived in-channel prompt under the report; its button opens a
  player-private modal asking how many attacks were done, and the answer is recorded. The prompt
  is deleted on submit/timeout so the channel stays clean. No confirmation line is posted; the
  report gets a ✅ reaction (and ❌ for staff undo when it completes the requirement).
* Explicit counts (`attacks done 4`, `4 attacks done`, `attacks done 4/6`) are still logged
  immediately, with no prompt.
* Reports count only from the start of the attack phase (24h left); before that the bot answers
  briefly with an auto-deleting note and records nothing.
* The ✅ I attacked button now appears only on the 12h / 6h / 3h / 30m reminder pings — not on the
  live board or the attack-started announcement. Before the 12h missive window nobody is chased
  individually.
* The war-end lead ping (staff ping) is sent **before** the remaining missing players are forwarded
  to the persistent warning list; the warning count is then appended to that same message by editing
  it (no second ping).

## Update 2026-11-24

* The **✅ I attacked** button is back on the phase-start announcement as well as the
  12h/6h/3h/30m reminders: players who finish an attack right away must be able to report it.
* The raw ✅ reaction is gone. A reaction cannot open an ephemeral reply, so tapping it always
  posted the count question publicly; the button is the only path whose question is private.
  Old messages that still carry the reaction simply do nothing.
