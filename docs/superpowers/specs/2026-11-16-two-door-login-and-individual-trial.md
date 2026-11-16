# Two-door login + individual 7-day trial — design

**Date:** 2026-11-16
**Status:** approved by owner in chat (build and push to main)
**Builds on:** restored Player Pass feature (commit `1a557d6`) + the current team dashboard.

## Goal

The product has two buyers: a **server staff team** (war dashboard, per-server plan) and an
**individual player** (maze discount DMs + Progressive Islands skip-time DMs, Player Pass).
The landing page must offer both doors, route each visitor to the right place, and the
individual product must start with a **7-day free trial with full access**, locked on day 8
until payment.

## Flows

| Where | Who | Result |
| --- | --- | --- |
| Landing hero → **Player login** (`mode=player`) | anyone | OAuth → `/player/hub` |
| Landing hero → **Server login** (`mode=server`) | Discord admin/staff in a bot server | OAuth → `/choose` |
| Same, no admin/staff role | regular player | OAuth → `/player/hub` |
| `/choose` | staff only | two cards: Server dashboard → `/dashboard`; Player Hub → `/player/hub` |
| `/choose` | not staff | redirect `/player/hub` |
| `/dashboard` | no session | redirect `/` (existing behaviour) |
| `/player/admin` | no session or not platform operator | redirect `/` (existing behaviour) |
| `/player/hub` | no session | sign-in card (stays public) |

Staff check: Discord `GET /users/@me/guilds` with the OAuth provider token obtained at the
callback, intersected with the bot's `guilds` table; staff = guild owner or has
`ADMINISTRATOR`/`MANAGE_GUILD` (`canManageGuild`). No token/API failure → treat as player
(safe default, never a dead end).

## Individual 7-day trial

- A signed-in player with **no pass history** gets a trial automatically on first opening the
  Player Hub: a `player_passes` row with `kind='player_monthly'`, `status='active'`,
  `source='manual'`, `external_ref='trial:<discord_id>'`, `starts_at=now`,
  `expires_at=now + 7 days`. The `(source, external_ref)` unique index makes it exactly once
  per player (no DDL needed).
- During the 7 days access is **identical to a paid pass**: maze + islands DMs, alert toggles,
  schedule picker, hub. Show "Free trial · N days left" in the hub.
- After expiry the hub is **locked**: pass card becomes a paywall ("Your trial ended — unlock
  with a Player Pass"), toggles and schedule saving disabled, bot DMs stop (bot already only
  delivers to a pass whose `expires_at` is in the future). Paddle checkout starts a paid pass
  (`kind=player_monthly|player_yearly`); the trial row stays as history.
- Pricing copy: trial free for 7 days, then $6/mo or $49/yr (₹299/₹2499). No card required for
  the trial, no automatic charge on day 8 — the player pays to continue.

## Landing design direction

One brand, two doors. The main hero becomes a split "choose your side" composition:
- **Players** door: warm/playful, "Never miss a maze discount or an island skip again",
  7-day-free-trial CTA, "Player login".
- **Server staff** door: the existing war-board identity, "Run your alliance's war board",
  "Server login" + start-trial link.
Both must be unmistakably one product (shared type, palette, chrome) while each door has its
own character. Below the hero, a section per product (war board / player pass) and a short
"how it works" strip. Individual `/player` landing gets a distinct, calmer "alert timeline"
feel (not a copy of the war console).

## Constraints

- Keep the current dashboard tokens/classes working; any CSS/tailwind additions must be
  additive and namespaced (no token renames, no global resets).
- Server Components stay server-only; client helpers live in `'use client'` modules.
- No new npm dependencies unless strictly needed (ask Lead first).
- Do not run `next build` or `next dev` in the repo working tree while other agents write
  (they share `.next`); use `npx tsc --noEmit`, `npm test`, and a `/tmp` copy for screenshots.
- Do not edit `shared/schema.sql` or add DDL; the trial uses existing columns.
