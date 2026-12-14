# Alias import: role targeting and dashboard role preview

Date: 2026-12-04
Status: Phase 1 shipped; Phase 2 rejected (see Outcome). A follow-up policy fix
(no silent import-everyone, `!alias sync all`, `!alias prune @role`) shipped
after a live report that a team-less server imported every member.

## Problem

`!alias sync` (`131207b`) already imports only war players: members holding a
configured team role, sitting on a team roster, or captaining a team. That fixed
the visitor-ping bug. What is still missing is **explicit control**:

- a role that is not wired into team setup (e.g. a second squad, a feeder role)
  cannot be imported on its own;
- staff cannot see *who* a role contains before importing, and the dashboard
  Aliases page can only add aliases one Discord id at a time.

## Phase 1 (shipped) — bot targeting

`!alias sync [@role | @user ...]` imports exactly the mentioned members. It
replaces, not combines with, the team-role auto-scope. `@everyone` means every
member. Without a mention the command behaves exactly as before.

- `bot/cogs/admin.py`: mention detection, targeted selection, scoped replies.
- Additive only; `!alias prune` stays the cleanup path.
- No schema change.

## Phase 2 (proposed) — dashboard role preview + bulk add

### Data model (new migration `shared/migrations/2026-12-04T21-00-alias-role-import.sql`)

1. `guild_members` gains display data:
   - `display_name TEXT`
   - `username TEXT`
   - `roles TEXT[] NOT NULL DEFAULT '{}'` — **text ids**, because PostgREST
     serialises `BIGINT[]` as JSON numbers and 18-digit role ids lose precision
     above 2^53 in the browser.
2. New `guild_roles`:
   ```sql
   CREATE TABLE public.guild_roles (
     guild_id BIGINT NOT NULL REFERENCES guilds(guild_id) ON DELETE CASCADE,
     role_id BIGINT NOT NULL,
     name TEXT NOT NULL,
     position INT NOT NULL DEFAULT 0,
     managed BOOLEAN NOT NULL DEFAULT FALSE,
     PRIMARY KEY (guild_id, role_id)
   );
   ALTER TABLE public.guild_roles ENABLE ROW LEVEL SECURITY;
   REVOKE ALL ON public.guild_roles FROM anon, authenticated;
   ```
   No browser policy: it is deny-all, read only through the service-role API route.
3. Replace `mla_sync_guild_members` to carry `display_name`, `username`,
   `roles`; grants stay service-role only.
4. Bot keeps `guild_roles` current with a plain delete-then-insert per guild
   (few rows, service role, no RPC needed).

### Bot

- `bot/main.py` `_member_rows`: add `display_name`, `username`,
  `roles=[str(role.id) ...]`; include them in the change signature so role and
  nickname changes trigger a sync.
- `bot/database.py`: `replace_guild_members` sends the new fields;
  new `replace_guild_roles(guild_id, rows)` (delete + insert), called from the
  same five-minute/join/role-change pass.
- Backfill happens on the next bot restart — Phase 2 is not useful before that.

### Dashboard

- New route `GET /api/guild/role-members?guildId=...` (node runtime):
  - Discord id from the Supabase session, rate-limited;
  - service client checks `guild_members.is_staff` for (guild, caller);
  - returns `roles` (id as text, name, position, member count) and
    `members` (discord id as text, display name, username, role ids as text);
  - `Cache-Control: no-store`.
- Aliases page (`dashboard/app/dashboard/[guildId]/aliases/page.tsx`):
  - "Import from role" button (staff-only page already) opens a modal;
  - role picker excludes `@everyone` and managed/integration roles, ordered by
    position; selecting one lists its members, marking those who already have an
    alias and those whose suggested name collides;
  - suggested alias = normalised display name, falling back to the username,
    mirroring `bot/alias_logic`; new `dashboard/lib/alias-names.ts` +
    `dashboard/tests/alias-names.test.ts`;
  - aliases are added one by one through the existing `addAlias` client mutator
    (same RLS path as the manual Add dialog), so there is no new write surface;
  - unaliased, collision-free members are checked by default; conflicts are
    disabled with an inline "name taken" reason.
- Empty state when `guild_members.display_name` is null everywhere: "Restart the
  bot to sync member names, then reopen this."

### Security

- No new browser-readable table; `guild_roles` and the member display columns
  stay service-role only.
- The API route authorises with the existing `is_staff` mirror (same source the
  RLS helpers use) and never accepts a Discord id from the browser.

### Rollout

1. Apply the SQL by hand in the Supabase SQL Editor (single transaction).
2. Push + Forkrail deploy (the modal shows the empty state until step 3).
3. Restart the bot (pipeline) so members/roles are mirrored.
4. Verify: role list non-empty, import a role, aliases appear; `!alias prune`
   still classifies correctly.

### Deferred

- Server-side bulk-add endpoint (client loop is enough for tens of rows).
- Role-targeted `!alias sync` from the dashboard preview (bot command covers it).

## Outcome (2026-12-04)

Phase 2 was rejected: duplicated naming rules, non-atomic bulk writes, a racy
client-side conflict check, a stale mirror window, migration/backfill coupling,
full-roster service-role exposure, and low value versus the bot command.

A live report (“`!alias sync` in a team channel pulled everyone in”) exposed a
different gap: a premium server with no dashboard `teams` rows fell through to
the legacy import-every-member fallback, and `!alias prune` could not identify
its visitors. Fix:

- plain `!alias sync` now refuses when no team role/roster/captain exists and
  explains the safe options;
- `!alias sync all` is the deliberate import-everyone;
- `!alias prune @role` / `@user` removes exactly those members' aliases, which
  is how an older import's visitor aliases get cleaned on a team-less server.
