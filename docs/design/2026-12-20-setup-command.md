# Server setup command and join welcome (2026-12-20)

## Problem

A new server owner installs the bot and gets no in-Discord guidance. The
dashboard already owns every setup write (teams, war channels, captains, staff,
Maze/Absence channels, approvals and billing), but the owner has to discover it,
then work through a multi-surface order where aliases must exist before
rostering or appointing staff. Nothing checks whether the bot can actually post
in the linked channels.

## Options considered

1. **Write-capable setup wizard in Discord** — would rebuild team creation,
   channel validation, staff appointments and the owner approval queue in chat.
   It risks a second permission/validation path and drift from the dashboard,
   for a flow that still needs the dashboard for the plan and team setup.
   Rejected.
2. **Read-only `!setup` checklist plus join welcome** — keeps the dashboard as
   the single writer, adds an in-Discord entry point, reports live progress and
   permission problems, and links to the page that can fix each gap. Chosen.
3. **Dashboard-only improvements** — cheaper, but leaves the join moment silent;
   the owner still has no prompt or next step inside Discord. Rejected as the
   only fix.

## Design

- `!setup` is guild-only and available to the owner, creator, or appointed staff
  with the Teams or Server setup feature (matching the dashboard page gate).
  It bypasses the premium gate so an expired trial can still see what to fix.
- It reads the guild row (without creating one), teams, rosters, captains,
  aliases and staff appointments, then checks resolved Discord channels for view
  and send access (plus embed access for the war and Maze channels) and team
  roles for existence and mentionability. Writes: none.
- The four core steps are: active plan, a team with a usable war channel,
  aliases, and at least one rostered player. Maze/Absence channels, staff,
  captains and the team role stay optional and are shown as warnings/advice.
- When the plan is inactive the only next step is to pick a plan (or contact
  support for a blacklisted server); the gated setup commands are not suggested
  until the plan is active.
- The checklist shows Teams, Aliases & roster, Maze & absence, Staff, and
  Next steps, with an "Open Server setup" link button.
- On join, the bot DMs the owner a four-step guide with the same link; if DMs
  fail it falls back to the system channel or the first writable text channel
  and pings the owner.
- `!help setup` documents the order; the help overview lists `!setup`.

## Non-goals

- No bot-side writes, no new tables, no approval-queue changes.
- No channel/role select menus or slash commands in this pass.
- The dashboard's Overview checklist is unchanged.

## Verification

- `tests/test_setup.py` (26 tests) covers plan states, checklist next steps,
  permission and channel diagnostics, read-only behaviour, the owner DM and
  channel fallbacks, the premium-gate bypass, and the help page.
- Full bot suite: **939 passed**; dashboard unchanged.
