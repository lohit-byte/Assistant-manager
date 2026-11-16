# Stage 00 — TM_CONTEXT

Run: `threat-model/2026-11-16-deep-web/` · model `monster-legends-assistant-web` revision `r00` (parent `None`)

Mode `deep` · architecture `web` · review scope `security` · methods `[]` · privacy profiles `[]` · project revision `c1ceeda`

> **Inspection coverage (required).** Project revision c1ceeda, working tree clean. Read fully: schema + both migrations, middleware, Next config, auth callback, all three API routes, supabase/data/plans/pricing/discord/setup/constants libs, guild shell, server picker, landing, app layout, overview/billing/settings/setup/aliases pages, bot database/main/billing. Read partially: maze page, team-setup, aliases page, bot maze/team/admin/war. Not read: war page (search only), most UI components and lib utilities, tests, scripts, docs. Secret files (`.env`, `dashboard/.env.local`) and build/log output excluded. No live exploit, authenticated request, webhook replay or browser test was executed. Unmapped/unknown: deployed RLS/grant state, Paddle SDK replay window, GoTrue metadata-write behaviour, edge headers. Full ledger: `processed_inputs` / `unprocessed_inputs` in `00-context.json` (carried in every envelope) and `SYSTEM_UNDER_REVIEW.md`.

## Scope and evidence

Deep web security threat model of the Monster Legends Assistant: Next.js 14 App Router dashboard, Discord bot and Supabase Postgres backend, reviewed at commit c1ceeda (working tree clean).

**In scope:**
- Next.js App Router routes under dashboard/app/ (landing, auth callback, /dashboard, /dashboard/[guildId]/*)
- dashboard/middleware.ts and dashboard/next.config.mjs
- dashboard/lib/ (supabase clients, safe-fetch, data access, discord OAuth helpers, plans/pricing/subscription)
- dashboard/components/ (guild shell, server picker, team setup, staff-only, landing)
- API routes /api/cashfree/create-order, /api/cashfree/webhook, /api/paddle/webhook
- bot/ where it touches the database, Discord DMs and staff/captain authorization
- shared/schema.sql and shared/migrations/*.sql (RLS, grants, premium write lock)

**Out of scope:**
- Privacy/GDPR/CCPA analysis: REVIEW_SCOPE is security, and no methods or privacy profiles were requested.
- Live exploit execution, authenticated attack attempts and destructive testing.
- Production deployment configuration, .env secret values and payment-provider dashboards.
- Third-party dependency source (node_modules), Next build output (.next) and generated assets.
- Discord bot game logic unrelated to DB/DM/authorization paths (maze timing math, war parsers).

**Run configuration:** MODE=deep, REVIEW_SCOPE=security, ARCHITECTURE=web, METHODS=[], PRIVACY_PROFILES=[], stage schedule 00-05 with no method fragments.

## Evidence register

| ID | Locator | Statement |
| --- | --- | --- |
| E-001 | `shared/schema.sql:268-272` | Schema comment states the Python bot uses the service-role key and the dashboard uses the anon key, and that staff and captain scoping is enforced by the UI, not by Postgres. |
| E-002 | `shared/schema.sql:273-286` | teams, team_captains and team_players enable RLS with FOR ALL TO authenticated USING (true) WITH CHECK (true) policies. |
| E-003 | `shared/schema.sql:302-355` | guilds, users, aliases, warnings, war_settings, wars, maze_schedules, maze_settings, maze_pings, maze_events and player_ping_settings all receive permissive FOR ALL/SELECT true policies for the authenticated role. |
| E-004 | `shared/schema.sql:382-388` | The 2026-12 block revokes UPDATE/INSERT/DELETE on guilds from authenticated and anon, then grants UPDATE only on the server-config columns (war/maze/absence channels and role ids). |
| E-005 | `shared/migrations/2026-11-16-lock-writes-without-premium.sql:41-60` | Post-premium-lock write policy for guild-keyed tables is FOR ALL gated by guild_is_active(guild_id); the predicate checks plan/blacklist state only and never the caller's guild membership or role. |
| E-006 | `shared/migrations/2026-11-16-lock-writes-without-premium.sql:80-87` | guilds read policy stays USING (true) and guilds UPDATE is gated only by guild_is_active; there is no ownership predicate. |
| E-007 | `shared/migrations/2026-11-16-lock-writes-without-premium.sql:89-90` | Migration comment deliberately leaves users, maze_events and maze_settings unlocked: 'Intentionally NOT locked'. |
| E-008 | `dashboard/lib/supabase/client.ts:7-16` | The browser Supabase client is created with NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY, so all client-side queries use the publicly shipped anon key plus the user's own JWT. |
| E-009 | `dashboard/lib/data.ts:39-49` | getGuild selects '*' from guilds filtered only by guild_id; no owner/member predicate is possible in the query. |
| E-010 | `dashboard/lib/data.ts:422-425` | deleteAlias deletes from aliases by primary key id only. |
| E-011 | `dashboard/lib/data.ts:941-952` | deleteWarning deletes from warnings by id plus the guild_id argument supplied by the caller; the guild id is not derived from an authenticated context. |
| E-012 | `dashboard/lib/data.ts:104-111` | updateWar updates a wars row by channel_id with an arbitrary patch and no guild/team ownership condition. |
| E-013 | `dashboard/lib/data.ts:710-743` | addTeamCaptain upserts a team_captains row for any team_id and discord_id; no check that the caller is staff of the team's guild. |
| E-014 | `dashboard/lib/data.ts:365-389` | isAliasMember treats an aliases row as the membership proof that grants read-only access to a premium server. |
| E-015 | `dashboard/lib/data.ts:281-297` | saveMazeWindows upserts the single global maze_settings row (id=1) that every server reads for its discount ladder. |
| E-016 | `dashboard/lib/data.ts:167-239` | addMazeEvent and confirmMazeEvent write the platform-wide maze_events calendar; confirmMazeEvent records the acting guild/user but applies to all tenants. |
| E-017 | `dashboard/components/guild-shell.tsx:205-217` | GuildShell loads the guild row with getGuild() before any Discord permission check, then derives captain status from readable team_captains rows. |
| E-018 | `dashboard/components/guild-shell.tsx:284-322` | Guild access is decided in the browser by matching the guild in the Discord users/@me/guilds response and testing owner/Administrator/Manage Server. |
| E-019 | `dashboard/components/guild-shell.tsx:260-265` | A premium server's alias member is granted read-only dashboard access client-side via allowReadOnly/isAliasMember. |
| E-020 | `dashboard/components/team-setup.tsx:184-212` | Server setup saves guild role/channel columns with a browser Supabase update filtered only by guild_id. |
| E-021 | `dashboard/app/dashboard/[guildId]/maze/page.tsx:411-443` | saveLadder/resetLadder call saveMazeWindows for the global discount ladder from a page that is gated only by isStaff (line 467); they are not gated by isPlatformAdmin (line 265/734). |
| E-022 | `dashboard/app/dashboard/[guildId]/maze/page.tsx:229-265` | The platform-admin check is computed in the browser from discordIdFromSession(session) and the PLATFORM_ADMIN_IDS constant. |
| E-023 | `dashboard/lib/constants.ts:47-48` | PLATFORM_ADMIN_IDS = ['704623764008075284'] is a hardcoded Discord id shipped in the client bundle with the comment that only they may edit the shared calendar. |
| E-024 | `dashboard/lib/discord.ts:55-71` | discordIdFromSession prefers user_metadata.provider_id and metadata.sub, then the Discord provider identity id; user_metadata is user-updatable in Supabase. |
| E-025 | `dashboard/app/api/cashfree/create-order/route.ts:6-24` | POST handler has no session/auth check, parses guildId/planId/currency from the request body and accepts any digit-string guildId. |
| E-026 | `dashboard/app/api/cashfree/create-order/route.ts:27-37` | The order id embeds the client-supplied guild id (g<guildId>_<planCode>_<random>) and the amount comes from the server-side plan price for the validated planId. |
| E-027 | `dashboard/app/api/cashfree/webhook/route.ts:19-38` | Cashfree webhook verifies HMAC-SHA256 over x-webhook-timestamp + raw body with a timing-safe compare, but never checks how old the timestamp is. |
| E-028 | `dashboard/app/api/cashfree/webhook/route.ts:62-74` | Idempotency compares the incoming order id against the single guilds.last_order_id value and otherwise applies buildSubscriptionUpsert. |
| E-029 | `dashboard/lib/plans.ts:131-152` | buildSubscriptionUpsert stacks a new paid term on top of an existing future premium_ends_at, so a replayed valid webhook extends entitlement again. |
| E-030 | `dashboard/app/api/paddle/webhook/route.ts:22-26` | Paddle webhook calls paddle.webhooks.unmarshal(rawBody, secret, signature) before processing, i.e. SDK signature verification is enforced. |
| E-031 | `dashboard/app/api/paddle/webhook/route.ts:38-49` | When the paid price id is not in PRICING_PLANS, planId falls back to browser-supplied transaction.customData.planId, then to starter_monthly. |
| E-032 | `shared/schema.sql:13-15` | guilds.last_order_id is documented as 'last processed payment order (webhook idempotency)' and stores a single order id. |
| E-033 | `dashboard/middleware.ts:4-42` | Middleware refreshes the Supabase session and redirects unauthenticated users, but its matcher covers only /dashboard and /dashboard/:path*; API routes are not gated. |
| E-034 | `dashboard/app/auth/callback/route.ts:5-42` | The OAuth callback requires code, accepts a caller-supplied 'next' parameter and only rejects it when it does not start with '/', then redirects to origin+next. |
| E-035 | `bot/database.py:8-18` | The bot loads .env and creates the Supabase client with SUPABASE_SECRET_KEY (service role) in server-side Python only. |
| E-036 | `bot/main.py:17-18` | The bot hardcodes DEVELOPER_ID = 704623764008075284 and bypasses the global premium check for that id. |
| E-037 | `bot/main.py:38-42` | Bot allowed_mentions disables @everyone and role pings while allowing user mentions for normal sends. |
| E-038 | `bot/main.py:110-149` | A global bot.check enforces the premium gate via check_premium_status and exempts only help and the hardcoded developer id. |
| E-039 | `bot/database.py:108-114` | is_staff_member grants staff to Discord Administrator/Manage Server or a member holding one of the guild's configured staff/leader/colead role ids. |
| E-040 | `bot/database.py:117-171` | is_team_staff additionally treats a row in team_captains for the channel's team as team staff. |
| E-041 | `bot/cogs/maze.py:38-44` | The bot's PLATFORM_ADMIN_IDS defaults to the hardcoded id 704623764008075284 when MAZE_ADMIN_IDS is unset. |
| E-042 | `bot/cogs/maze.py:691-692` | Any guild staff member may run !maze windows set/reset, which rewrites the single global maze_settings row for every server. |
| E-043 | `bot/cogs/maze.py:935-937` | Only PLATFORM_ADMIN_IDS may edit the shared maze calendar from the bot. |
| E-044 | `dashboard/next.config.mjs:1-6` | Next config defines only reactStrictMode; no security headers (CSP, HSTS, frame-ancestors, Referrer-Policy) are configured in the repository. |
| E-045 | `dashboard/package.json:18-29` | Runtime dependencies include @paddle/paddle-js, @paddle/paddle-node-sdk, @supabase/ssr, @supabase/supabase-js 2.45.0, next 14.2.28, cashfree-pg and @cashfreepayments/cashfree-js. |
| E-046 | `dashboard/lib/supabase/server.ts:6-30` | Server components build a Supabase SSR client with the anon key and cookie-based session handling. |
| E-047 | `shared/schema.sql:7-30` | guilds holds subscription, blacklist, channel and role configuration protected only by the policies noted elsewhere. |
| E-048 | `shared/schema.sql:253-291` | war_logs has an audit-style table with RLS enabled and only a SELECT policy for authenticated; there is no INSERT/UPDATE policy. |
| E-049 | `dashboard/app/dashboard/page.tsx:7-16` | The /dashboard server page checks supabase.auth.getUser() and redirects anonymous users to /. |
| E-050 | `bot/cogs/admin.py:21-26` | The !alias command rejects non-staff callers through is_staff_member before any action. |
| E-051 | `bot/cogs/team.py:47-53` | Team management is allowed for global staff or the captain of that team's channel. |
| E-052 | `bot/cogs/war.py:480-538` | War configuration actions require is_team_staff for team scope and is_staff_member for server scope. |
| E-053 | `dashboard/components/staff-only.tsx:5-27` | Staff-only pages render a client-side panel instead of content; the decision comes from the client context. |
| E-054 | `dashboard/app/dashboard/[guildId]/billing/page.tsx:49-53` | Billing returns StaffOnlyPanel when the client-derived isStaff is false; the checkout call at lines 154-190 then passes the page's guildId in Paddle customData. |
| E-055 | `dashboard/lib/data.ts:965-993` | getGuildSummary counts aliases and warnings by guild_id with no caller-authorization predicate. |
| E-056 | `dashboard/lib/plans.ts:76-90` | hasActiveAccess/effectiveTeamLimit compute plan access in JavaScript from the guild row, used for UI gating. |
| E-057 | `shared/migrations/2026-11-16-lock-writes-without-premium.sql:13-39` | guild_is_active/team_guild_is_active are SECURITY DEFINER SQL functions that read guilds state; they implement the server-side premium write lock. |
| E-058 | `dashboard/app/layout.tsx:43-73` | The only dangerouslySetInnerHTML uses are a static theme script and JSON-LD with '<' escaped; no user data is injected. |
| E-059 | `dashboard/app/dashboard/[guildId]/settings/page.tsx:57-74` | Settings reads the account name from the Supabase session user metadata. |
| E-060 | `dashboard/lib/data.ts:587-637` | createTeam inserts a teams row with the caller-supplied guild_id; saveTeam updates by team.id. |
| E-061 | `dashboard/lib/data.ts:667-670` | deleteTeam deletes a teams row by id only. |
| E-062 | `dashboard/lib/data.ts:795-812` | listWarLogs reads war_logs by channel_id, which is a Discord snowflake not bound to the caller. |
| E-063 | `dashboard/lib/data.ts:39-48` | getGuild uses select('*'), so the browser receives subscription columns including last_order_id, premium_ends_at and trial_ends_at for the guild. |
| E-064 | `README.md:1-125` | README documents the product as a Discord bot plus dashboard backed by Supabase, with a 7-day trial and paid plans. |
| E-065 | `README.md:104-114` | README's 'Security model' paragraph states that staff/captain scoping is enforced by the UI and the bot's service-role code, not by Postgres, and that a signed-in user who crafts API calls can still edit another guild's channels/roles; it names moving dashboard writes behind a server route as the fix. |

## What this stage did not do

No system reconstruction or threat analysis was performed here (stages 01-02); see envelope `limitations` and `unprocessed_inputs`.
