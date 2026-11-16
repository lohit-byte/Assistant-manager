# Stage 01 — TM_SYSTEM_MODEL

Run: `threat-model/2026-11-16-deep-web/` · model `monster-legends-assistant-web` revision `r01` (parent `r00`)

Mode `deep` · architecture `web` · review scope `security` · methods `[]` · privacy profiles `[]` · project revision `c1ceeda`

> **Inspection coverage (required).** Project revision c1ceeda, working tree clean. Read fully: schema + both migrations, middleware, Next config, auth callback, all three API routes, supabase/data/plans/pricing/discord/setup/constants libs, guild shell, server picker, landing, app layout, overview/billing/settings/setup/aliases pages, bot database/main/billing. Read partially: maze page, team-setup, aliases page, bot maze/team/admin/war. Not read: war page (search only), most UI components and lib utilities, tests, scripts, docs. Secret files (`.env`, `dashboard/.env.local`) and build/log output excluded. No live exploit, authenticated request, webhook replay or browser test was executed. Unmapped/unknown: deployed RLS/grant state, Paddle SDK replay window, GoTrue metadata-write behaviour, edge headers. Full ledger: `processed_inputs` / `unprocessed_inputs` in `00-context.json` (carried in every envelope) and `SYSTEM_UNDER_REVIEW.md`.

## System model

### Assets

| ID | Description |
| --- | --- |
| A-01 | Per-guild subscription and configuration row (guilds): plan, premium_status/ends_at, trial, blacklist, channels, staff role ids. |
| A-02 | Per-guild teams and captain grants (teams, team_captains, team_players). |
| A-03 | War state and audit log (wars, war_settings, war_logs). |
| A-04 | Aliases and warnings (aliases, warnings, users) mapping in-game names to Discord ids. |
| A-05 | Shared platform maze calendar and settings (maze_events, maze_settings) plus per-server maze subscriptions. |
| A-06 | Payment order and entitlement state (last_order_id, premium_ends_at, plan) written by webhooks with the service role. |
| A-07 | Supabase session (JWT in cookies/local storage) and the Discord OAuth provider token held in the Supabase session. |

### Actors

| ID | Description |
| --- | --- |
| AC-01 | Anonymous internet user with no Discord session. |
| AC-02 | Any authenticated Discord user with a Supabase session; no guild membership is required to sign in. |
| AC-03 | Guild manager holding Discord Administrator or Manage Server. |
| AC-04 | Guild staff member holding a configured staff/leader/colead role id. |
| AC-05 | Team captain with a team_captains row for one team. |
| AC-06 | Hardcoded platform owner/developer Discord id 704623764008075284. |
| AC-07 | Payment providers Cashfree and Paddle delivering signed webhooks. |
| AC-08 | Discord API providing OAuth identity, guild list and bot events. |

### Zones and boundaries

| ID | Description | Owner |
| --- | --- | --- |
| Z-01 | Browser running the dashboard bundle, including third-party payment SDK code. | web |
| Z-02 | Next.js origin (App Router, middleware, route handlers). | web |
| Z-03 | Supabase PostgREST + Postgres with RLS. | web |
| Z-04 | Discord API and Discord bot process. | web |
| Z-05 | Cashfree and Paddle payment providers. | web |
| B-01 | Browser <-> Next.js origin over HTTPS. | web |
| B-02 | Browser <-> Supabase PostgREST directly with the public anon key and the user's JWT; bypasses the Next.js origin entirely. | web |
| B-03 | Next.js route handlers <-> Supabase with the service-role key. | web |
| B-04 | Payment providers <-> Next.js webhook endpoints (signed deliveries, no caller session). | web |
| B-05 | Discord bot process <-> Supabase with the service role. | web |
| B-06 | Discord bot <-> Discord guild channels and member DMs. | web |
| B-07 | Browser <-> Discord API using the OAuth provider token (users/@me/guilds). | web |

### Entry points

| ID | Description |
| --- | --- |
| EP-01 | GET / landing page with Discord OAuth sign-in. |
| EP-02 | GET /auth/callback code exchange and post-login redirect. |
| EP-03 | GET /dashboard server page guarded by auth.getUser. |
| EP-04 | GET /dashboard/[guildId]/* client pages (overview, war, maze, aliases, setup, billing, settings). |
| EP-05 | POST /api/cashfree/create-order (unauthenticated). |
| EP-06 | POST /api/cashfree/webhook and /api/paddle/webhook. |
| EP-07 | Supabase PostgREST endpoint reachable with the public anon key and a user JWT. |
| EP-08 | Discord bot commands and component/reaction interactions. |

### Flows

| ID | Flow |
| --- | --- |
| F-01 | Browser starts Supabase Discord OAuth with scopes identify guilds and redirectTo /auth/callback. |
| F-02 | Callback exchanges the code for a session and redirects to origin+next. |
| F-03 | Browser reads guilds/teams/aliases/wars and writes config directly to PostgREST with the anon key and user JWT. |
| F-04 | Browser fetches the user's Discord guild list with the provider token to decide dashboard access. |
| F-05 | Payment provider delivers a signed webhook; the route handler writes entitlement with the service role. |
| F-06 | Browser asks the origin to create a Cashfree order for a client-supplied guild/plan. |
| F-07 | Bot reads/writes guild, team, war, alias and maze rows with the service role. |
| F-08 | Bot posts war/maze announcements and billing notices to channels and member DMs. |
| F-09 | Browser opens Paddle checkout with priceId and customData {guildId, planId}. |
| F-10 | Platform-wide maze rows are read by every tenant's dashboard and bot timer, and written from any guild staff dashboard or the bot. |

### States and dependencies

- `S-01` Anonymous (no Supabase session).
- `S-02` Authenticated Discord user with no tenant role.
- `S-03` Guild manager/staff/captain/read-only alias member (tenant authority).
- `S-04` Plan state: trial, premium, expired, blacklisted (controls writes via guild_is_active).
- `DEP-01` Supabase (Postgres + PostgREST + GoTrue OAuth).
- `DEP-02` Discord OAuth and Bot API.
- `DEP-03` Cashfree payment gateway (INR).
- `DEP-04` Paddle billing (USD) via browser SDK and node SDK.
- `DEP-05` Next.js 14.2.28 runtime hosting the App Router and middleware.

The key structural fact: the browser talks to Supabase PostgREST directly (boundary B-02), so the Next.js origin is not the only data path and cannot enforce authorization.
