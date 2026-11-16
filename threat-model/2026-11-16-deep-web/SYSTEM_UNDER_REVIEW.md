# SYSTEM_UNDER_REVIEW

Bundle: Monster Legends Assistant (Next.js dashboard + Discord bot + Supabase), revision `c1ceeda74fef433411c6f081e30b1d3fb6ccf621`. The working tree was clean when evidence was collected; a parallel teammate's UI edits appeared in seven dashboard files during the run and were not read. An earlier local dirty tree was stashed by the caller and was not read.
Run: mode `deep`, review scope `security`, safe root label `Assistant-manager`, library `grim-prompter` (installed profile), selected prompts `deep/web/00..05`, no methods, no privacy profiles. Run parent `threat-model/`.
Purpose: decide which security vulnerabilities must be fixed before pushing the c1ceeda tree. Primary architecture: `web`.
Scope: dashboard App Router + middleware + lib + components + API routes, bot DB/DM/staff paths, Supabase schema/migrations, payment webhooks.
Out of scope: privacy analysis, live exploitation, production secrets/deployment, dependency/build trees, bot game logic.

## Evidence

E-001 — Schema comment states the Python bot uses the service-role key and the dashboard uses the anon key, and that staff and captain scoping is enforced by the UI, not by Postgres.
Locator: `shared/schema.sql:268-272`. Kind: repository. Revision: c1ceeda. Access: read.

E-002 — teams, team_captains and team_players enable RLS with FOR ALL TO authenticated USING (true) WITH CHECK (true) policies.
Locator: `shared/schema.sql:273-286`. Kind: repository. Revision: c1ceeda. Access: read.

E-003 — guilds, users, aliases, warnings, war_settings, wars, maze_schedules, maze_settings, maze_pings, maze_events and player_ping_settings all receive permissive FOR ALL/SELECT true policies for the authenticated role.
Locator: `shared/schema.sql:302-355`. Kind: repository. Revision: c1ceeda. Access: read.

E-004 — The 2026-12 block revokes UPDATE/INSERT/DELETE on guilds from authenticated and anon, then grants UPDATE only on the server-config columns (war/maze/absence channels and role ids).
Locator: `shared/schema.sql:382-388`. Kind: repository. Revision: c1ceeda. Access: read.

E-005 — Post-premium-lock write policy for guild-keyed tables is FOR ALL gated by guild_is_active(guild_id); the predicate checks plan/blacklist state only and never the caller's guild membership or role.
Locator: `shared/migrations/2026-11-16-lock-writes-without-premium.sql:41-60`. Kind: repository. Revision: c1ceeda. Access: read.

E-006 — guilds read policy stays USING (true) and guilds UPDATE is gated only by guild_is_active; there is no ownership predicate.
Locator: `shared/migrations/2026-11-16-lock-writes-without-premium.sql:80-87`. Kind: repository. Revision: c1ceeda. Access: read.

E-007 — Migration comment deliberately leaves users, maze_events and maze_settings unlocked: 'Intentionally NOT locked'.
Locator: `shared/migrations/2026-11-16-lock-writes-without-premium.sql:89-90`. Kind: repository. Revision: c1ceeda. Access: read.

E-008 — The browser Supabase client is created with NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY, so all client-side queries use the publicly shipped anon key plus the user's own JWT.
Locator: `dashboard/lib/supabase/client.ts:7-16`. Kind: repository. Revision: c1ceeda. Access: read.

E-009 — getGuild selects '*' from guilds filtered only by guild_id; no owner/member predicate is possible in the query.
Locator: `dashboard/lib/data.ts:39-49`. Kind: repository. Revision: c1ceeda. Access: read.

E-010 — deleteAlias deletes from aliases by primary key id only.
Locator: `dashboard/lib/data.ts:422-425`. Kind: repository. Revision: c1ceeda. Access: read.

E-011 — deleteWarning deletes from warnings by id plus the guild_id argument supplied by the caller; the guild id is not derived from an authenticated context.
Locator: `dashboard/lib/data.ts:941-952`. Kind: repository. Revision: c1ceeda. Access: read.

E-012 — updateWar updates a wars row by channel_id with an arbitrary patch and no guild/team ownership condition.
Locator: `dashboard/lib/data.ts:104-111`. Kind: repository. Revision: c1ceeda. Access: read.

E-013 — addTeamCaptain upserts a team_captains row for any team_id and discord_id; no check that the caller is staff of the team's guild.
Locator: `dashboard/lib/data.ts:710-743`. Kind: repository. Revision: c1ceeda. Access: read.

E-014 — isAliasMember treats an aliases row as the membership proof that grants read-only access to a premium server.
Locator: `dashboard/lib/data.ts:365-389`. Kind: repository. Revision: c1ceeda. Access: read.

E-015 — saveMazeWindows upserts the single global maze_settings row (id=1) that every server reads for its discount ladder.
Locator: `dashboard/lib/data.ts:281-297`. Kind: repository. Revision: c1ceeda. Access: read.

E-016 — addMazeEvent and confirmMazeEvent write the platform-wide maze_events calendar; confirmMazeEvent records the acting guild/user but applies to all tenants.
Locator: `dashboard/lib/data.ts:167-239`. Kind: repository. Revision: c1ceeda. Access: read.

E-017 — GuildShell loads the guild row with getGuild() before any Discord permission check, then derives captain status from readable team_captains rows.
Locator: `dashboard/components/guild-shell.tsx:205-217`. Kind: repository. Revision: c1ceeda. Access: read.

E-018 — Guild access is decided in the browser by matching the guild in the Discord users/@me/guilds response and testing owner/Administrator/Manage Server.
Locator: `dashboard/components/guild-shell.tsx:284-322`. Kind: repository. Revision: c1ceeda. Access: read.

E-019 — A premium server's alias member is granted read-only dashboard access client-side via allowReadOnly/isAliasMember.
Locator: `dashboard/components/guild-shell.tsx:260-265`. Kind: repository. Revision: c1ceeda. Access: read.

E-020 — Server setup saves guild role/channel columns with a browser Supabase update filtered only by guild_id.
Locator: `dashboard/components/team-setup.tsx:184-212`. Kind: repository. Revision: c1ceeda. Access: read.

E-021 — saveLadder/resetLadder call saveMazeWindows for the global discount ladder from a page that is gated only by isStaff (line 467); they are not gated by isPlatformAdmin (line 265/734).
Locator: `dashboard/app/dashboard/[guildId]/maze/page.tsx:411-443`. Kind: repository. Revision: c1ceeda. Access: read.

E-022 — The platform-admin check is computed in the browser from discordIdFromSession(session) and the PLATFORM_ADMIN_IDS constant.
Locator: `dashboard/app/dashboard/[guildId]/maze/page.tsx:229-265`. Kind: repository. Revision: c1ceeda. Access: read.

E-023 — PLATFORM_ADMIN_IDS = ['704623764008075284'] is a hardcoded Discord id shipped in the client bundle with the comment that only they may edit the shared calendar.
Locator: `dashboard/lib/constants.ts:47-48`. Kind: repository. Revision: c1ceeda. Access: read.

E-024 — discordIdFromSession prefers user_metadata.provider_id and metadata.sub, then the Discord provider identity id; user_metadata is user-updatable in Supabase.
Locator: `dashboard/lib/discord.ts:55-71`. Kind: repository. Revision: c1ceeda. Access: read.

E-025 — POST handler has no session/auth check, parses guildId/planId/currency from the request body and accepts any digit-string guildId.
Locator: `dashboard/app/api/cashfree/create-order/route.ts:6-24`. Kind: repository. Revision: c1ceeda. Access: read.

E-026 — The order id embeds the client-supplied guild id (g<guildId>_<planCode>_<random>) and the amount comes from the server-side plan price for the validated planId.
Locator: `dashboard/app/api/cashfree/create-order/route.ts:27-37`. Kind: repository. Revision: c1ceeda. Access: read.

E-027 — Cashfree webhook verifies HMAC-SHA256 over x-webhook-timestamp + raw body with a timing-safe compare, but never checks how old the timestamp is.
Locator: `dashboard/app/api/cashfree/webhook/route.ts:19-38`. Kind: repository. Revision: c1ceeda. Access: read.

E-028 — Idempotency compares the incoming order id against the single guilds.last_order_id value and otherwise applies buildSubscriptionUpsert.
Locator: `dashboard/app/api/cashfree/webhook/route.ts:62-74`. Kind: repository. Revision: c1ceeda. Access: read.

E-029 — buildSubscriptionUpsert stacks a new paid term on top of an existing future premium_ends_at, so a replayed valid webhook extends entitlement again.
Locator: `dashboard/lib/plans.ts:131-152`. Kind: repository. Revision: c1ceeda. Access: read.

E-030 — Paddle webhook calls paddle.webhooks.unmarshal(rawBody, secret, signature) before processing, i.e. SDK signature verification is enforced.
Locator: `dashboard/app/api/paddle/webhook/route.ts:22-26`. Kind: repository. Revision: c1ceeda. Access: read.

E-031 — When the paid price id is not in PRICING_PLANS, planId falls back to browser-supplied transaction.customData.planId, then to starter_monthly.
Locator: `dashboard/app/api/paddle/webhook/route.ts:38-49`. Kind: repository. Revision: c1ceeda. Access: read.

E-032 — guilds.last_order_id is documented as 'last processed payment order (webhook idempotency)' and stores a single order id.
Locator: `shared/schema.sql:13-15`. Kind: repository. Revision: c1ceeda. Access: read.

E-033 — Middleware refreshes the Supabase session and redirects unauthenticated users, but its matcher covers only /dashboard and /dashboard/:path*; API routes are not gated.
Locator: `dashboard/middleware.ts:4-42`. Kind: repository. Revision: c1ceeda. Access: read.

E-034 — The OAuth callback requires code, accepts a caller-supplied 'next' parameter and only rejects it when it does not start with '/', then redirects to origin+next.
Locator: `dashboard/app/auth/callback/route.ts:5-42`. Kind: repository. Revision: c1ceeda. Access: read.

E-035 — The bot loads .env and creates the Supabase client with SUPABASE_SECRET_KEY (service role) in server-side Python only.
Locator: `bot/database.py:8-18`. Kind: repository. Revision: c1ceeda. Access: read.

E-036 — The bot hardcodes DEVELOPER_ID = 704623764008075284 and bypasses the global premium check for that id.
Locator: `bot/main.py:17-18`. Kind: repository. Revision: c1ceeda. Access: read.

E-037 — Bot allowed_mentions disables @everyone and role pings while allowing user mentions for normal sends.
Locator: `bot/main.py:38-42`. Kind: repository. Revision: c1ceeda. Access: read.

E-038 — A global bot.check enforces the premium gate via check_premium_status and exempts only help and the hardcoded developer id.
Locator: `bot/main.py:110-149`. Kind: repository. Revision: c1ceeda. Access: read.

E-039 — is_staff_member grants staff to Discord Administrator/Manage Server or a member holding one of the guild's configured staff/leader/colead role ids.
Locator: `bot/database.py:108-114`. Kind: repository. Revision: c1ceeda. Access: read.

E-040 — is_team_staff additionally treats a row in team_captains for the channel's team as team staff.
Locator: `bot/database.py:117-171`. Kind: repository. Revision: c1ceeda. Access: read.

E-041 — The bot's PLATFORM_ADMIN_IDS defaults to the hardcoded id 704623764008075284 when MAZE_ADMIN_IDS is unset.
Locator: `bot/cogs/maze.py:38-44`. Kind: repository. Revision: c1ceeda. Access: read.

E-042 — Any guild staff member may run !maze windows set/reset, which rewrites the single global maze_settings row for every server.
Locator: `bot/cogs/maze.py:691-692`. Kind: repository. Revision: c1ceeda. Access: read.

E-043 — Only PLATFORM_ADMIN_IDS may edit the shared maze calendar from the bot.
Locator: `bot/cogs/maze.py:935-937`. Kind: repository. Revision: c1ceeda. Access: read.

E-044 — Next config defines only reactStrictMode; no security headers (CSP, HSTS, frame-ancestors, Referrer-Policy) are configured in the repository.
Locator: `dashboard/next.config.mjs:1-6`. Kind: repository. Revision: c1ceeda. Access: read.

E-045 — Runtime dependencies include @paddle/paddle-js, @paddle/paddle-node-sdk, @supabase/ssr, @supabase/supabase-js 2.45.0, next 14.2.28, cashfree-pg and @cashfreepayments/cashfree-js.
Locator: `dashboard/package.json:18-29`. Kind: repository. Revision: c1ceeda. Access: read.

E-046 — Server components build a Supabase SSR client with the anon key and cookie-based session handling.
Locator: `dashboard/lib/supabase/server.ts:6-30`. Kind: repository. Revision: c1ceeda. Access: read.

E-047 — guilds holds subscription, blacklist, channel and role configuration protected only by the policies noted elsewhere.
Locator: `shared/schema.sql:7-30`. Kind: repository. Revision: c1ceeda. Access: read.

E-048 — war_logs has an audit-style table with RLS enabled and only a SELECT policy for authenticated; there is no INSERT/UPDATE policy.
Locator: `shared/schema.sql:253-291`. Kind: repository. Revision: c1ceeda. Access: read.

E-049 — The /dashboard server page checks supabase.auth.getUser() and redirects anonymous users to /.
Locator: `dashboard/app/dashboard/page.tsx:7-16`. Kind: repository. Revision: c1ceeda. Access: read.

E-050 — The !alias command rejects non-staff callers through is_staff_member before any action.
Locator: `bot/cogs/admin.py:21-26`. Kind: repository. Revision: c1ceeda. Access: read.

E-051 — Team management is allowed for global staff or the captain of that team's channel.
Locator: `bot/cogs/team.py:47-53`. Kind: repository. Revision: c1ceeda. Access: read.

E-052 — War configuration actions require is_team_staff for team scope and is_staff_member for server scope.
Locator: `bot/cogs/war.py:480-538`. Kind: repository. Revision: c1ceeda. Access: read.

E-053 — Staff-only pages render a client-side panel instead of content; the decision comes from the client context.
Locator: `dashboard/components/staff-only.tsx:5-27`. Kind: repository. Revision: c1ceeda. Access: read.

E-054 — Billing returns StaffOnlyPanel when the client-derived isStaff is false; the checkout call at lines 154-190 then passes the page's guildId in Paddle customData.
Locator: `dashboard/app/dashboard/[guildId]/billing/page.tsx:49-53`. Kind: repository. Revision: c1ceeda. Access: read.

E-055 — getGuildSummary counts aliases and warnings by guild_id with no caller-authorization predicate.
Locator: `dashboard/lib/data.ts:965-993`. Kind: repository. Revision: c1ceeda. Access: read.

E-056 — hasActiveAccess/effectiveTeamLimit compute plan access in JavaScript from the guild row, used for UI gating.
Locator: `dashboard/lib/plans.ts:76-90`. Kind: repository. Revision: c1ceeda. Access: read.

E-057 — guild_is_active/team_guild_is_active are SECURITY DEFINER SQL functions that read guilds state; they implement the server-side premium write lock.
Locator: `shared/migrations/2026-11-16-lock-writes-without-premium.sql:13-39`. Kind: repository. Revision: c1ceeda. Access: read.

E-058 — The only dangerouslySetInnerHTML uses are a static theme script and JSON-LD with '<' escaped; no user data is injected.
Locator: `dashboard/app/layout.tsx:43-73`. Kind: repository. Revision: c1ceeda. Access: read.

E-059 — Settings reads the account name from the Supabase session user metadata.
Locator: `dashboard/app/dashboard/[guildId]/settings/page.tsx:57-74`. Kind: repository. Revision: c1ceeda. Access: read.

E-060 — createTeam inserts a teams row with the caller-supplied guild_id; saveTeam updates by team.id.
Locator: `dashboard/lib/data.ts:587-637`. Kind: repository. Revision: c1ceeda. Access: read.

E-061 — deleteTeam deletes a teams row by id only.
Locator: `dashboard/lib/data.ts:667-670`. Kind: repository. Revision: c1ceeda. Access: read.

E-062 — listWarLogs reads war_logs by channel_id, which is a Discord snowflake not bound to the caller.
Locator: `dashboard/lib/data.ts:795-812`. Kind: repository. Revision: c1ceeda. Access: read.

E-063 — getGuild uses select('*'), so the browser receives subscription columns including last_order_id, premium_ends_at and trial_ends_at for the guild.
Locator: `dashboard/lib/data.ts:39-48`. Kind: repository. Revision: c1ceeda. Access: read.

E-064 — README documents the product as a Discord bot plus dashboard backed by Supabase, with a 7-day trial and paid plans.
Locator: `README.md:1-125`. Kind: repository. Revision: c1ceeda. Access: read.

E-065 — README's 'Security model' paragraph states that staff/captain scoping is enforced by the UI and the bot's service-role code, not by Postgres, and that a signed-in user who crafts API calls can still edit another guild's channels/roles; it names moving dashboard writes behind a server route as the fix.
Locator: `README.md:104-114`. Kind: repository. Revision: c1ceeda. Access: read.

## Gaps

G-01 — Unknown: Whether the committed RLS/GRANT/premium-lock migrations are actually applied to the live Supabase project is unknown; the review saw only repository SQL. Needed: Read-only export of pg_policies, table grants and the applied migration history from the project (SQL editor output supplied by the caller).
G-02 — Unknown: No live exploit execution was performed: no raw PostgREST request with a session JWT, no webhook replay, no browser test. All findings are code/migration observations. Needed: Caller-authorised synthetic-account verification (see V-01..V-11) and a replay test against a staging webhook endpoint.
G-03 — Unknown: Whether this Supabase/GoTrue version lets a user overwrite reserved user_metadata fields (provider_id/sub) is unverified; the SDK and hosted project were not exercised. Needed: Documentation or a synthetic account test showing updateUser({data:{provider_id|sub}}) behaviour and what the Discord identity object returns afterwards.
G-04 — Unknown: Paddle SDK webhook unmarshal was not inspected for timestamp tolerance or replay cache; only the call site was read. Needed: Read the installed @paddle/paddle-node-sdk verification code or Paddle documentation on signature timestamp tolerance.
G-05 — Unknown: The caller brief named unauthenticated /player public pages, /player/admin and an /api/paddle/create-order route; none exist at c1ceeda (only /api/cashfree/create-order and /api/paddle/webhook). Those focus areas could not be assessed on this revision. Needed: Confirm the intended revision/branch if those routes exist elsewhere; otherwise treat this item as answered by their absence.
G-06 — Unknown: In-scope files were not all fully read: war page, most UI components and lib utilities, large parts of bot war.py/maze.py and all tests/scripts/docs. Needed: Targeted follow-up reads if the caller wants rendered-content, war-workflow or bot-DM conclusions beyond the inspected paths.
G-07 — Unknown: The review assumes standard Supabase default table privileges for the anon/authenticated roles; repository SQL does not show the baseline GRANT statements, only the guilds REVOKE/GRANT. Needed: Supabase default-privileges output or documentation for this project.
G-08 — Unknown: The live Paddle price catalogue is unknown; the customData fallback only matters if the account can complete a transaction with a price id not in PRICING_PLANS. Needed: Paddle dashboard price/product list (IDs only) to confirm whether any unmapped price exists.
G-09 — Unknown: Production environment configuration and secrets were excluded from evidence (root .env, dashboard/.env.local); deployment headers and provider modes are unknown. Needed: Sanitised deployment settings (no secret values) if header/rate-limit conclusions are to be confirmed.

## Inspection coverage

Discovery: `find` over the repository excluding node_modules, .git, .next, __pycache__, threat-model; 47 porcelain entries reported 0 at c1ceeda. Listing and searches are not full reads.

### Files inspected (full or stated ranges)

- `README.md` — full read.
- `shared/schema.sql` — full read.
- `shared/migrations/2026-11-11-guild-roles-and-channels.sql` — full read.
- `shared/migrations/2026-11-16-lock-writes-without-premium.sql` — full read.
- `dashboard/middleware.ts` — full read.
- `dashboard/next.config.mjs` — full read.
- `dashboard/package.json` — full read.
- `dashboard/lib/supabase/client.ts` — full read.
- `dashboard/lib/supabase/server.ts` — full read.
- `dashboard/lib/supabase/safe-fetch.ts` — full read.
- `dashboard/lib/data.ts` — full read.
- `dashboard/lib/discord.ts` — full read.
- `dashboard/lib/plans.ts` — full read.
- `dashboard/lib/pricing.ts` — full read.
- `dashboard/lib/subscription.ts` — full read.
- `dashboard/lib/constants.ts` — full read.
- `dashboard/lib/setup.ts` — full read.
- `dashboard/app/layout.tsx` — full read.
- `dashboard/app/page.tsx` — full read.
- `dashboard/app/dashboard/page.tsx` — full read.
- `dashboard/app/dashboard/[guildId]/layout.tsx` — full read.
- `dashboard/app/dashboard/[guildId]/page.tsx` — full read.
- `dashboard/app/dashboard/[guildId]/billing/page.tsx` — full read.
- `dashboard/app/dashboard/[guildId]/settings/page.tsx` — full read.
- `dashboard/app/dashboard/[guildId]/setup/page.tsx` — full read.
- `dashboard/app/auth/callback/route.ts` — full read.
- `dashboard/app/api/cashfree/create-order/route.ts` — full read.
- `dashboard/app/api/cashfree/webhook/route.ts` — full read.
- `dashboard/app/api/paddle/webhook/route.ts` — full read.
- `dashboard/components/guild-shell.tsx` — full read.
- `dashboard/components/server-picker.tsx` — full read.
- `dashboard/components/landing.tsx` — full read.
- `dashboard/components/staff-only.tsx` — full read.
- `bot/database.py` — full read.
- `bot/main.py` — full read.
- `bot/cogs/billing.py` — full read.
- `dashboard/app/dashboard/[guildId]/maze/page.tsx` — partial: lines 180-519 and 690-819 of 929; unread 1-179, 520-689, 820-929.
- `dashboard/app/dashboard/[guildId]/aliases/page.tsx` — partial: lines 1-120 of 243.
- `dashboard/components/team-setup.tsx` — partial: lines 150-329 of 701.
- `bot/cogs/maze.py` — partial: lines 30-79, 620-739, 920-999 of 1115.
- `bot/cogs/team.py` — partial: lines 1-120 of 201.
- `bot/cogs/admin.py` — partial: lines 1-60 of 266.
- `bot/cogs/war.py` — partial: lines 440-559 and 1965-2044 of 2044; balance unread.

### Files or areas not inspected

- `dashboard/app/dashboard/[guildId]/war/page.tsx` — searched for guards only; full file not read.
- `dashboard/app/dashboard/[guildId]/layout.tsx (depth)` — guild shell read; page-level layout only.
- `dashboard/components/ui.tsx` — not read.
- `dashboard/components/war-board.tsx` — not read.
- `dashboard/components/war-row-actions.tsx` — not read.
- `dashboard/components/war-spine.tsx` — not read.
- `dashboard/components/wheel-picker.tsx` — not read.
- `dashboard/components/brand.tsx` — not read.
- `dashboard/lib/attendance.ts` — not read.
- `dashboard/lib/format.ts` — not read.
- `dashboard/lib/hooks.ts` — not read.
- `dashboard/lib/marketing.ts` — not read.
- `dashboard/lib/rating.ts` — not read.
- `dashboard/lib/roadmap.ts` — not read.
- `dashboard/lib/theme.tsx` — not read.
- `dashboard/lib/toast.tsx` — not read.
- `dashboard/lib/types.ts` — not read.
- `dashboard/lib/wheel-math.ts` — not read.
- `dashboard/app/error.tsx` — not read.
- `dashboard/app/not-found.tsx` — not read.
- `dashboard/app/legal/page.tsx` — not read.
- `dashboard/app/robots.ts` — not read.
- `dashboard/app/sitemap.ts` — not read.
- `dashboard/app/fonts.ts` — not read.
- `dashboard/app/auth/auth-code-error/page.tsx` — not read.
- `bot/cogs/help.py` — not read.
- `bot/maze_timing.py` — not read.
- `bot/tests/test_maze_timing.py` — not read.
- `bot/tests/test_maze_cog_smoke.py` — not read.
- `tests/conftest.py` — not read.
- `tests/fakes.py` — not read.
- `tests/test_bot.py` — not read.
- `dashboard/scripts/*.cjs` — not read (offline check scripts).
- `docs/` — not read (design/plan documents).
- `dashboard/design/` — not read (visual audit assets).
- `dashboard/DESIGN.md` — not read.
- `dashboard/.next/` — excluded build output.
- `dashboard/dashboard.log` — excluded log file; may contain personal data.
- `dashboard/.env.local` — excluded secret file per boundary.
- `.env` — excluded secret file per boundary (untracked, gitignored).
- `dashboard/package-lock.json` — not read (dependency lock).
- `dashboard/tsconfig.json` — not read.
- `dashboard/tsconfig.tsbuildinfo` — excluded generated build cache.

## Unmapped trust boundaries

- Deployed RLS/GRANT state (B-02): suspected crossing from any authenticated user to every tenant; evidence is repository SQL only; missing trace is the live policy export (G-01).
- Paddle webhook replay window (B-04): verification call site read, SDK internals not read (G-04).
- Edge/CDN headers and rate limits (B-01): not observable from repo (G-09).

## Redactions

No secret values are carried. The untracked root `.env` was excluded from evidence; a key-name-only listing was produced with values replaced in the command pipeline before output and no value entered this bundle or any artifact. `dashboard/.env.local`, build output and `dashboard/dashboard.log` were excluded.
