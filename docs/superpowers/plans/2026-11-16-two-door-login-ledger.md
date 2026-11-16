# Ledger — two-door login + individual trial (2026-11-16)

Plan/spec: `docs/superpowers/specs/2026-11-16-two-door-login-and-individual-trial.md`
Base: Player Pass restored from the stash in commit `1a557d6`. All work below is on `main`
for owner review and a final push.

## Tasks

1. **Restore Player Pass** — complete. Stashed implementation ported onto current main:
   `/player*` public pages, hub, operator pages, Paddle checkout/webhook, player data layer,
   bot island/pass logic, player migration; shared modules gained `getDiscordUserId`,
   `createServiceClient`, ReactNode page descriptions.
2. **Login routing + trial** (`auth-routing`) — complete. Two-door callback, `/choose`,
   staff cookie, middleware, one-time 7-day trial via `/api/player/trial`, locked hub after
   expiry, trial badge in the operator pass list.
3. **Landing design** (`landing-design`) — complete. Two-door hero (paper player sheet vs matte
   war board), per-product sections, player pages moved to a calm "alert timeline" identity,
   designed empty states, additive `sheet` tokens only.
4. **Bot Player Pass delivery** (`bot-player`) — complete. New `bot/cogs/player_alerts.py`
   DM loop for the shared confirmed maze calendar + island schedules; trial passes count as
   paid; stops on expiry; `!island status`.
5. **Integration review** — complete (fresh reviewer pass). No critical findings; hardening
   applied for the medium/high items that were in this change's blast radius.

## Rulings

- The individual trial needs **no DDL**: a `player_passes` row with
  `source='manual', external_ref='trial:<discord_id>', expires_at=+7d` uses the existing
  `(source, external_ref)` unique index for exactly-once semantics. Verified by a live insert
  and delete against the project.
- **One maze calendar for both products.** The live `maze_events` is the team calendar shape
  (event_start/event_end/maze_type/status/source/note); player mode reads the same rows and
  treats `status='confirmed'` as published. No second calendar, no DDL. Player drafts are stored
  as `cancelled` so they can never arm team pings.
- No card for the trial and no automatic charge on day 8: the pass simply stops; payment starts
  a paid pass. This matches the owner's wording and avoids uncollected-card billing.
- Staff detection failure is fail-closed to the Player Hub (never a dead end); a no-privilege
  `dsh_staff` cookie keeps `/choose` reachable for a week after a token refresh.
- `supabase-push-5.sql` is provided for the owner to add the anonymous read policy on the shared
  calendar (the live project already has the player tables). Applying DDL needs a DB
  password/PAT, which the service-role key cannot do.

## Verification

- `cd dashboard && npx tsc --noEmit` → exit 0.
- `cd dashboard && npm test` → 19/19 (player pricing, island schedules, maze moments, Paddle
  signatures, trial helpers).
- `cd dashboard && npx next build` → exit 0 with the deployment env vars
  (`NEXT_PUBLIC_SUPABASE_*`, `SUPABASE_SERVICE_ROLE_KEY`); all `/player*`, `/choose`,
  `/api/player/trial` routes present.
- `next start` smoke on :3030 — `/`, `/player`, `/player/maze`, `/player/islands`, `/player/hub`
  200; `/choose`, `/dashboard`, `/player/admin` 307 → `/` when signed out; `/api/player/trial`
  POST unauthenticated → 401; `/auth/callback` without code → auth-error page.
- `python3 -m pytest tests -q` → 24 failed / 211 passed, with the 24 failures byte-identical to a
  clean-HEAD worktree (all in `tests/test_bot.py`, pre-existing). Player logic tests: 30 pass.
- `python3 -m py_compile bot/main.py bot/database.py bot/pass_logic.py bot/island_logic.py bot/maze_logic.py bot/cogs/*.py` → exit 0.
- Headless-chromium screenshots: landing and player pages at 1440 and 390, two doors visible
  above the fold on mobile/desktop, no horizontal overflow.

## Known follow-ups (not blockers)

- `maze_events` still has the legacy "any signed-in user may write" policy from
  `supabase-push-3.sql`; with player DMs that widens the blast radius of a forged event. Move
  team-calendar writes behind a server route / staff-checked RPC, then drop the permissive
  policy.
- Player DMs use the built-in 7-day window table; a team `!maze windows set` override is not yet
  mirrored to the player side.
- Trial lock is enforced in the hub UI; RLS still lets an expired player write subscription rows
  (the bot re-checks the pass, so no DMs). Move entitlement checks into RLS/server routes.
- Paddle guild branch now refuses transactions whose price id is not a known team plan; the
  customData fallback remains only for transactions with no price id.

## Hotfix round (owner report: "doors only open the player page")

- **Server door always fell through to /player/hub.** The server callback tried to run the
  Discord staff check with the OAuth provider token there, and that token is not reliably
  present server-side right after the PKCE exchange — the check returned `unknown/false`, so
  every Server login ended in the Player Hub. Fixed by moving the check to the browser:
  the callback now redirects the Server door to `/choose`, and `/choose` reads the provider
  token from the client session (the same path the existing server picker already uses),
  intersects manageable guilds with the bot's `guilds`, shows both doors to staff, sends a
  definite non-staff visitor to `/player/hub`, and shows both doors plus "Sign in again" when
  the check cannot run. The server-only `staff.ts` and its cookie were removed.
- **Player maze pages ignored the operator's real ladder.** The web player pages and the bot
  player-alert cog used only the hard-coded window table. Both now read
  `maze_settings.windows` (row 1, the same ladder the team maze page and `!maze windows set`
  edit), fall back to the built-in table for NULL/invalid/missing data, and the player pages
  derive their window count and hour span from the active ladder. `/player/admin` now shows
  the active ladder and explains where it is edited.
- **Operator access.** Inserted the owner Discord id (`704623764008075284`) into
  `player_admins` on the live project (the documented setup row), so `/player/admin` is usable.
- **Verified with real data:** seeded a confirmed maze event and a custom 4-window ladder,
  rendered `/player` and `/player/maze` (`40% / 25% / 10% / 15%`, event dates, local times,
  correct "4 discount windows" copy), then removed the seeded event and restored the ladder to
  `NULL`. Gates re-run: tsc 0, node tests 21/21, `next build` 0, player bot tests 35 pass, full
  bot suite unchanged (24 pre-existing), py_compile 0.
- **Unslop pass on the live landing:** removed the decorative blueprint grid, header reduced to
  one quiet "Sign in", one primary CTA per door with a quiet returning-user link, fractional
  type sizes consolidated to an 11/12/13/15/16 scale, headline trailing periods removed, icons
  normalised to 16px.

Still needs the owner: run `supabase-push-5.sql` (adds anonymous read of confirmed maze events
and of the shared ladder so signed-out previews are populated; signed-in players already read
them), and publish a real maze/island event from `/player/admin` or the server maze page.
