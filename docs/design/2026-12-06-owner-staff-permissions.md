# Owner, staff and team permissions — design (draft for approval)

Date: 2026-12-06 · Status: **approved 2026-12-06** (owner decisions at the bottom) · Author: agent (from the user's spec)

## Why

The current Server setup asks for three interchangeable role IDs (Leader / Helper / Staff), which
nobody can explain and which give every holder full server power. The user's model replaces it:
**one owner per server, appointed staff with per-feature checkboxes, team-scoped captains, and a
creator tier keyed by Discord ID.** Paying for premium no longer implies any permission.

## Tiers

| Tier | Decided by | Powers |
| --- | --- | --- |
| Creator | Discord ID allowlist in env (the user) | owner-level override on any server where they are a member; platform work (events, code). Never rendered in Server setup or any staff list |
| Owner | Discord **server owner** column (`guild.owner_id`), mirrored to `guilds.owner_discord_id`; updated on `on_guild_update` and the 5-minute sync | everything on that server: billing, teams, appointments, feature toggles, channels |
| Server staff (Admin / Helper / Staff) | appointed **by the owner** from the alias list | only the features the owner ticks; owner-level by default |
| Team lead / co-lead / helper | 5 captain slots per team, assigned by the owner | that team only: war board, attacks, missing/absent, race board, roster |
| Member | has an alias | read-only dashboard |

Rules
- Paying activates premium only; it never grants staff or owner rights, and never changes the owner.
- Discord ownership transfer changes the owner automatically (bot event + periodic sync).
- Only the owner appoints server staff; team leads are assigned, not self-served.
- The creator always counts as owner-level where present, works without being listed anywhere, and
  may also use normal granted access if the owner gives it.

## Appointing server staff (Server setup → Staff)

1. If the server has no aliases, refuse with a clear message: "Run `!alias sync` in Discord first,
   then come back." (Aliases are the membership source everywhere else; no alias, no appointment.)
2. Owner picks an **alias** from a searchable select (maps to a Discord ID), a **tier**
   (Admin / Helper / Staff) and ticks **features**.
3. Save writes one `guild_staff` row (guild, discord_id, tier, features text[]) and an audit row.
4. Same screen lists staff with their features, with edit/remove. Removing is owner-only.
5. Nothing about the creator appears on this screen or anywhere in Server setup.

## Feature permissions (checkboxes per person)

Derived from the dashboard nav, one checkbox each, enforced in the dashboard **and** in the bot's
command handlers:

| Feature | Covers |
| --- | --- |
| War | war clock, attacks, missing/absent, board, warnings, rating |
| Race | race nodes, DYP targets, pings |
| Maze | maze schedule and pings, manual/test pings |
| Aliases | alias add/remove/sync/prune |
| Teams | create/rename/delete teams, rosters, captain slots |
| Server setup | channels, staff appointments, feature toggles |

Default tick sets: Admin = all; Helper = War, Race, Maze, Aliases; Staff = War, Race.

**Not toggleable — visible to every member:** Overview, Billing (any member may start a payment
on the owner's behalf), premium/plan information, Help & Support. These pages are never gated by a
feature checkbox and are not staff-only.

## Rogue-staff guard (owner approval by DM)

- Sensitive actions are **queued, not applied**. The staff sees "sent to the owner for approval".
- The bot DMs the owner with the action, who did it, and Accept / Reject buttons (48 h expiry;
  reject/expiry discards; a repeat request replaces the old one).
- The change is applied by the bot only after Accept, through the same code path as a normal action,
  and the result is recorded in an audit trail the owner can read.
- Creator actions bypass the queue; the creator can also approve.
- Team leads do normal team work directly. Destructive or mass team actions are queued for the
  owner as well: delete team, wipe or bulk-edit roster, bulk remove players. The owner gets the DM
  and can reject, so a mass change nobody approved never lands.
- Harmful list (approved): delete team; wipe/rename roster; remove server staff; bulk alias
  rename/remove; reset war attacks; change or cancel the plan; change server channels.

## Team level

- Captains stay people-based: 5 slots per team (1 lead, 3 co-leads, 1 helper), assigned from aliases
  on the team editor. Labels become Lead / Co-lead / Helper instead of a flat "captain".
- A team lead/co-lead can manage their own team's war and race only, as today's captain checks do.
- War-end notice mentions **that team's lead and co-leads** (the captains of the channel's team),
  falling back to server staff with the War feature, then the team role / @here. Guild-wide role
  mentions are removed.

## Data model

- `guilds.owner_discord_id BIGINT` (mirrored from Discord; truth is Discord).
- `guild_staff (guild_id, discord_id, tier, features TEXT[], appointed_by, appointed_at)`, unique on
  (guild_id, discord_id); RLS: read for that guild's staff, write service-role only.
- `pending_changes (id, guild_id, actor_discord_id, kind, payload JSONB, status, created_at,
  decided_at, decided_by)` + bot DM buttons.
- Reuse `aliases`, `teams`, `team_captains`. Team labels: rename display only.
- Old columns `leader_role_id / colead_role_id / staff_role_id`: stop reading them in the bot and the
  dashboard, hide the fields; drop them in a later migration once the new model is live.

## Removal of the old model

- Server setup loses the "Roles and channels → Staff roles" block; gains a Staff appointments block
  with the feature matrix.
- `get_staff_role_ids` stops feeding `is_staff_member`; staff becomes owner + appointed staff +
  creators. Discord Administrator / Manage Server stay staff (safety net) unless told otherwise.
- Help library and README/WORKFLOW get the new model; the old explanation is deleted.

## Phases

1. Owner mirror + appointments from aliases + feature checkboxes + permission enforcement + old role
   model removal.
2. Approval queue and owner DMs for sensitive actions.
3. Team-lead labels, team-scope refinement, war-end per-team pings.

Each phase ships through the house pipeline (tests, push, Forkrail, Supabase SQL by hand, bot restart).

## Decisions (owner, 2026-12-06)

1. Overview, Billing, premium information and Help & Support stay visible to every member so anyone
   can help the owner pay; they are not feature toggles. Billing is never owner-only.
2. The approval queue uses exactly the harmful list above (no additions).
3. Team leads act freely on their own team; mass/destructive team actions are queued and DM the
   owner with Accept / Reject, like server-level actions.
4. Default ticks: Admin = all features; Helper = War, Race, Maze, Aliases; Staff = War, Race.
