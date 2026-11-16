# Bot-side architecture patterns — how a new "Progressive Islands" cog must imitate the existing ones

**Status:** recon only. Read-only on all project code; this file is the only write.
**Repo snapshot:** `/root/work/am-main` @ `246d48e` ("Remove the 3D war table experiment"), 2026-11-11.
**Verified locally:** `python3 -m pytest tests -q` → **205 passed, 298 warnings in 7.53s** (offline, no network).
**Runtime:** Python 3.14.4 · discord.py 2.6.4 · pytest 9.0.2.

Every claim below cites `file:line`. Behaviour I did not read is not asserted.

---

## 0. TL;DR verdict

| Question | Answer |
| --- | --- |
| Where does a new cog go? | `bot/cogs/progressive.py` — auto-discovered, no registration in `main.py` (main.py:35–46). |
| What does it touch outside its own file? | `bot/cogs/help.py` (overview + topic), `bot/main.py:113` (help bypass tuple), `shared/schema.sql` (new table(s) + RLS), `tests/test_progressive.py`, and optionally `bot/database.py` + `tests/fakes.py` + `tests/conftest.py`. |
| Premium gate: decorator or cog_check? | **`@bot.check` global check** in `main.py:101–136`. Applies to every prefix command in every cog automatically. It does **not** cover listeners, buttons or timer callbacks — those must call `check_premium_status` themselves. |
| Command shape? | One `@commands.command(name="progressive")` + `@commands.guild_only()` with an `if action == ...` dispatch chain. No `commands.group`, no slash commands anywhere in `bot/`. |
| Supabase access? | Sync singleton `database.supabase`, every call wrapped in `asyncio.to_thread(...)`, `.execute` passed un-called (maze.py:81) or a `lambda` for multi-line chains (team.py:78). |
| Scheduler reuse for a 2nd event family? | **Separate cog class + separate table, copy the ~120-line timer loop.** Do not share one cog's `timers` dict: `_cancel(guild_id)` and the "seen" sweep would cancel a sibling event (maze.py:130, 110–113). |
| Test approach? | One file `tests/test_progressive.py`, offline, uses the autouse `clean_db` fixture (conftest.py:71–80), `fakes.py` Discord doubles, `run(call(ProgressiveIslands.<cmd>, cog, ctx, ...))` for commands, `run(cog.restore_schedules())` for timers, never `cog_load()` in tests. `asyncio.to_thread` is **not** faked — the real one runs the sync FakeDB. |

---

## 1. Extension points

### 1.1 Bot construction — prefix, intents, default mentions

`bot/main.py:19–33`

- Intents: `discord.Intents.default()` + `message_content = True` + `members = True` (main.py:19–21). A new cog needs no intent changes; it only needs `message_content` if it listens to raw messages like war does.
- Command prefix: `"!"` (main.py:30).
- Bot-wide `allowed_mentions=discord.AllowedMentions(everyone=False, roles=False, users=True)` (main.py:32) with the rationale comment at main.py:25–28: plain sends must never ping `@everyone`/role; announcement paths pass their own `AllowedMentions`. A new cog that pings **must** build its own payload — see §5.3.
- `bot = MonsterBot()` at import time (main.py:48) and `bot.remove_command("help")` (main.py:49), so the built-in help is replaced by `cogs/help.py`.

### 1.2 Cog auto-loading (`setup_hook`)

`bot/main.py:35–46`

```python
async def setup_hook(self):
    cogs_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "cogs")
    ...
    for filename in sorted(os.listdir(cogs_dir)):
        if filename.endswith(".py") and not filename.startswith("_"):
            await self.load_extension(f"cogs.{filename[:-3]}")
```

Consequences for a new file:

1. Any `bot/cogs/*.py` whose name does not start with `_` is loaded **alphabetically** on startup; a load failure is printed and swallowed (main.py:45–46), so the bot still runs — but the cog is silently absent. Watch the `✅ Loaded extension:` log line (main.py:44).
2. The module must expose `async def setup(bot)` that calls `add_cog` — identical in every cog: `async def setup(bot): await bot.add_cog(X(bot))` (maze.py:545–546, race.py:677–678, war.py:1595–1596, team.py:206–207, help.py:179–180, admin.py:264, billing.py:192).
3. Imports inside cogs are **flat**, not package-qualified: `from database import supabase, ...` (maze.py:6, war.py:7–19). This works because the bot is started as `python3 bot/main.py`, which puts `bot/` on `sys.path`. `bot/cogs/__init__.py` exists (content is a legal one-line `{}`), so `cogs` is a package; `bot/` itself is **not** a package and there is no `bot/__init__.py`.
4. `database.py` is imported at module import time by every cog, and it raises if `SUPABASE_URL` / `SUPABASE_SECRET_KEY` are missing (database.py:15–18). Tests stub this (§6).
5. Shared state lives on `self` in `__init__(self, bot)`; nothing is registered centrally for a new mode.

### 1.3 The global premium gate — **`@bot.check`, not a decorator or cog_check**

`bot/main.py:101–136`

```python
@bot.check
async def premium_gate(ctx):
    if ctx.author.id == DEVELOPER_ID: return True          # main.py:104–105
    ... help bypass ...                                     # main.py:107–116
    if ctx.guild is None: return True                      # main.py:118–121
    ok = await asyncio.to_thread(check_premium_status, ctx.guild.id)   # main.py:124
    if not ok:
        await ctx.send("❌ This server's 7-day trial has expired ...") # main.py:135
    return ok
```

Facts a plan must record:

- `@bot.check` runs for **every command of every cog** before the callback, so a new `!progressive` command is premium-gated for free — no per-cog code.
- `DEVELOPER_IDS` (main.py: parsed from the `DEVELOPER_IDS` env var) bypasses all gate checks (main.py:104–105). The `!force premium` developer command is the companion (main.py:138–164) and explicitly re-creates the guild row first (main.py:146–148) — a comment worth copying if a new mode ever writes guild rows directly.
- **Help stays reachable while expired**, including per-cog help pages. The bypass list is a hardcoded tuple `("war", "race", "maze")` at **main.py:113**, checked against `ctx.message.content.split()[1] == "help"`. A new cog that implements `!progressive help` **must be added to this tuple**, or that page dies with the trial.
- The guild row may not exist yet when the gate runs; `check_premium_status` → `get_or_create_guild` creates it (database.py:45–56, 58–59).
- A DB outage is not swallowed: it prints and sends a user-facing "try again" message, returning `False` (main.py:123–133). The comment explains discord.py only routes `CommandError` to `on_command_error`.
- Commands that are not prefix commands are **not** gated. Existing manual re-checks:
  - timer callback — `maze.py:170–174` (`ping_discount_at_time`, with the comment "Scheduled pings are not commands, so the command-level premium gate in main.py never sees them").
  - `on_message` — `war.py:1452–1454` ("This path bypasses the command-level premium gate").
  - button press — `war.py:1083–1085`.
  - reaction handler — `race.py:635–636`.
  A Progressive Islands cog with discount timers/DM pings needs the same check inside every non-command path.

### 1.4 Guild bootstrap and lifecycle events

- `on_ready` (main.py:51–73): one-shot guard `bot._ready_once` (main.py:53–55); Supabase smoke test via `asyncio.to_thread(supabase.table("guilds").select("guild_id").limit(1).execute)` (main.py:61); then `get_or_create_guild` for every guild, each in its own try/except so one failure does not abort the rest (main.py:66–71).
- `on_guild_join` (main.py:75–80): creates the guild row.
- **A new event's first write must therefore either happen after startup or call `get_or_create_guild` itself** — rows FK `guilds(guild_id)` (schema.sql:43, 84, 128, 142).

### 1.5 Global error handling — what cog code may raise

`bot/main.py:82–99`

| Error | Behaviour |
| --- | --- |
| `commands.CommandNotFound` | silently ignored (main.py:84–85) |
| `commands.NoPrivateMessage` | `❌ This command only works in a server.` (main.py:86–87) |
| `commands.CheckFailure` | silently ignored — "the check itself already sends a message" (main.py:88–89) |
| `commands.UserInputError` | `❌ {error}` (main.py:90–92) |
| anything else | printed with traceback + generic "Something went wrong…" message (main.py:94–99) |

So: usage/argument errors can be raised or (as the repo does) sent directly; DB failures are handled **locally** with `❌ Database error: {e}` (§3.5); unexpected crashes fall through to the generic handler. Tests pin that internals never leak: `test_command_error_handler_tells_the_user` (tests/test_bot.py:440–451).

---

## 2. Command & cog conventions

### 2.1 Class shape

Every game-mode cog is:

```python
class MazeTracker(commands.Cog):          # maze.py:28
    def __init__(self, bot):
        self.bot = bot
        self.timers = {}
        self.schedule_signatures = {}
        self._sync_task = None
```

- `RaceTracker` also holds `self.locks = {}` per channel (race.py:185–193); `WarTracker` holds `status_tasks`, `ping_tasks`, `done_replies`, `locks = defaultdict(asyncio.Lock)`, `board_updated`, and a lazily built persistent `ui.View` (war.py:265–288).
- No `commands.Group`, no `app_commands`, no hybrids anywhere — verified by grep: only `@commands.command` (help.py:168, admin.py:21,161,202, billing has none, maze.py:364, race.py:195, team.py:55, war.py:323,1440).
- No class inherits a shared base; each cog duplicates its small helpers (`to_utc` at maze.py:18–21, war.py:95–98, billing.py:18–21).

### 2.2 One command, action-dispatch

Pattern (all four game cogs): a single lower-case command named after the mode, `@commands.guild_only()`, first positional is the action, then sub-action and a keyword-only remainder:

```python
@commands.command(name="maze")                                    # maze.py:364
@commands.guild_only()                                            # maze.py:365
async def maze_group(self, ctx, action: str = None, arg1: str = None, *, arg2: str = None):
    action = (action or "").lower()
    if not action:
        return await ctx.send("Usage: `!maze help`, `!maze status`, ...")   # maze.py:368–369
```

Variants to imitate:

| Cog | Decorator / signature | file:line |
| --- | --- | --- |
| maze | `(ctx, action=None, arg1=None, *, arg2=None)` | maze.py:364–366 |
| race | `(ctx, action=None, *, args=None)` then `subaction = args.split()[0]` | race.py:195–202 |
| war | `(ctx, action=None, subaction=None, *, args=None)`, lower-cases subaction | war.py:323–327 |
| team | `(ctx, action=None, *, args=None)`, `action` defaults to `"list"` | team.py:55–59 |
| warning | separate `@commands.command(name="warning")` on the war cog | war.py:1440 |
| help | separate `@commands.command(name="help")` | help.py:168–170 |

Terminal branches:

- no action → `Usage: ...` one-liner (maze.py:369, race.py:201, war.py:328);
- unknown action → `❌ Unknown action. Use ...` (maze.py:543) or `❌ Unknown war action. Use \`!war help\`.` (war.py:406);
- help subcommand → either `ctx.invoke(self.bot.get_command("help"), topic="maze")` (maze.py:371–372) **or** a locally built embed (war.py:1579 `show_help`, race.py:595 `show_help`). Both exist; maze is the newer pattern and keeps help text in one place.

### 2.3 Cog lifecycle hooks

| Hook | Convention | file:line |
| --- | --- | --- |
| `cog_load` | create background work: `self._sync_task = asyncio.create_task(self._sync_loop())` | maze.py:35–36 |
| `cog_load` (war) | register persistent views, then `self.bot.loop.create_task(self.restore_events())` | war.py:289–291 |
| `cog_unload` | cancel every task/loop | maze.py:38–42, war.py:293–294, billing.py:27–28 |
| periodic loop | `@tasks.loop(hours=12)` started in `__init__`, cancelled in `cog_unload` | billing.py:28–31 |
| sync loop | plain `while True` + `asyncio.sleep(300)` (not `tasks.loop`, so it can `await`/re-read) | maze.py:49–59 |

Tests must **not** call `cog_load()` (it spawns the infinite loop); background-task cogs that start a loop in `__init__` are built with `object.__new__(BillingManager)` in tests (tests/test_bot.py:2693, 2712).

### 2.4 Permissions: global staff vs team staff

- `is_staff_member(member)` — admin/manage_guild OR a configured staff/leader/co-lead role (database.py:108–114).
- `is_team_staff(member, channel_id)` — global staff OR a captain of the team that owns that war/race channel (database.py:162–173).
- Command convention: **informational/player commands are public; anything that changes shared state is staff-gated inside the dispatch**, not via decorator. Maze keeps `alerts` (personal prefs) and `status` public and checks staff for everything else:

```python
if action != "status" and not await is_staff_member(ctx.author):   # maze.py:380
    return await ctx.send("❌ You must be an Admin or Staff to use Maze commands.")
```

- Team-scoped commands use `is_team_staff(ctx.author, ctx.channel.id)` and reply `❌ Staff only.` (war.py:348–349, 401–402; team.py:43–51; race.py:213–214).
- Default reply strings: `❌ Staff only.`, `❌ You must be an Admin or Staff to use <Mode> commands.`

### 2.5 Reply style: embeds vs text; ephemeral vs channel

- `ctx.send(embed=...)` for status/help/summary screens; `ctx.send("...")` for one-line confirmations and errors. Maze is the purest model: status/start/ping = embeds (maze.py:420–429, 505–509, 531–539), confirmations = text (maze.py:362, 437).
- **Ephemeral is used only for component interactions**, never for prefix commands — the single occurrence in `bot/` is `interaction.response.send_message(content, ephemeral=True)` (war.py:1070, wrapped in `_reply_ephemeral` war.py:1068–1072). Everything else goes to the channel.
- No `ctx.reply` in the game cogs for command output; `message.reply` is used by the war `on_message` path (war.py:1466+).
- Errors are never rendered as raw Python exceptions in embeds; they are `❌ Database error: {e}` text replies (maze.py:322, 360, 431, 439, 495).
- Long text is clipped before being put in an embed: race's `_clip` (race.py:556, 571, 588–590) and war's `_short` (war.py:137). Discord limits are enforced by a test for help pages: total embed ≤ 6000 chars, field name ≤ 256, field value ≤ 1024 (tests/test_bot.py:2329–2341).

### 2.6 Colours, titles, emoji

| Surface | Colour | Title convention | file:line |
| --- | --- | --- | --- |
| Maze event / discount / status | `discord.Color.purple()` | `🗺️ Maze Event Scheduled`, `🗺️ Maze Island Discount!`, `🗺️ Maze Event Status` | maze.py:183–187, 420, 505, 531–535 |
| War status/start | `Color.blue()` / phase-dependent | `🛡️ War ...`, `📌 Live war board`, `⚔️ Attack phase started!` | war.py:478, 836–844, 1579 |
| War warnings / final report | `Color.red()` | `⚠️ Warnings (...)`, `🏁 Final War Report` | war.py:1014, 1388, 1419, 1433 |
| Race | `Color.green()` | `🏁 Race Commands` | race.py:597 |
| Teams | `Color.teal()` | `👥 Teams (n)`, `👥 <name> roster (n)` | team.py:110–115, 145–148 |
| Help topics | blurple/blue/green/purple/orange/red/teal/gold | per topic | help.py:12, 53, 76, 94, 106, 120, 127, 133, 147, 158 |

Emoji vocabulary: `✅` success, `❌` error/denied, `ℹ️` info/no-data (maze.py:389, team.py:75), `🛑` cancelled (maze.py:437), `🧹` removed (team.py:203), `🔔` alert prefs (maze.py:306, 324–327), `⏰/⏱️` reminders (war.py:695–733), `🚨` live discount (maze.py:185, 533), `📌` pinned board (war.py:528).
Time rendering: Discord timestamps, never raw datetimes — `<t:{int(ts)}:F>` absolute (maze.py:395–396, 507–508) and `<t:{int(ts)}:R>` relative countdown (maze.py:409, war.py:714–715).

### 2.7 Help wiring — **two places**

`bot/cogs/help.py` is a hand-written registry, not generated from cogs:

1. Overview list of topics: hardcoded string `` topics = "`war`, `race`, `maze`, `team`, `alias`" `` (help.py:9), then one `add_field` per mode in `build_overview` (help.py:14–29). A new mode needs a bullet here.
2. Per-topic builder: `build_topic(topic, is_staff)` with `if topic == "maze":` branch (help.py:93–104) showing "Everyone" commands and a staff-only block. Add a `"progressive"` branch.
3. Unknown-topic reply lists valid topics by hand — update it too (help.py:176).
4. The command itself is `!help` with `@commands.guild_only()` (help.py:168–177); it calls `is_staff_member(ctx.author)` (help.py:171) and prints the staff-only sections conditionally.
5. `!progressive help` via `ctx.invoke(self.bot.get_command("help"), topic="progressive")` (maze.py:371–372 pattern) only works once (1) and (2) exist, and only survives an expired trial once the name is in main.py:113.
6. A test enforces every help page's embed size (tests/test_bot.py:2329–2341) — add the new topic to its `topics` tuple.

---

## 3. Database access idioms

### 3.1 Client

`bot/database.py:1–18`

- Module loads `.env` from the **repo root** (database.py:8–10), reads `SUPABASE_URL` + `SUPABASE_SECRET_KEY` (database.py:12–13), raises at import if either is missing (database.py:15–16), and creates a **sync** `supabase` client singleton (database.py:18). The bot uses the service-role key and therefore bypasses RLS (schema.sql:239–243, README "Security model").
- Cogs import the singleton: `from database import supabase, check_premium_status, is_staff_member, ensure_user` (maze.py:6).
- Note the `.strip().rstrip('/')` URL normalisation (database.py:18) — keep it if the new code ever builds a second client (don't).

### 3.2 The `asyncio.to_thread` rule

Supabase is synchronous; **every** call in the bot goes through `asyncio.to_thread`. Two idiomatic forms:

```python
# (a) bind the .execute method itself (no call parens) — one-liners
res = await asyncio.to_thread(supabase.table("maze_schedules").select("*").execute)      # maze.py:81
res = await asyncio.to_thread(
    supabase.table("maze_schedules").select("ping_enabled_global, event_end, ...")
    .eq("guild_id", guild_id).limit(1).execute)                                          # maze.py:161–167

# (b) lambda for multi-line chains that need .order()/.in_()
res = await asyncio.to_thread(
    lambda: supabase.table("teams").select("*")
    .eq("guild_id", ctx.guild.id).order("name").execute())                               # team.py:78–82
```

Both are accepted; pick one style per file. Also used to offload **sync helper functions**:
`await asyncio.to_thread(get_or_create_guild, g.id)` (main.py:69), `await asyncio.to_thread(check_premium_status, ctx.guild.id)` (main.py:124), `await asyncio.to_thread(get_team_captain_map, m.guild.id)` (database.py:168), `await asyncio.to_thread(ensure_user, ctx.author.id)` (maze.py:312).

### 3.3 Query vocabulary actually used

| Build | Where |
| --- | --- |
| `select("*").eq(col, val).limit(1).execute` → `res.data[0] if res.data else None` | maze.py:159–168, war.py:156 |
| `select("col1, col2").eq(...).execute` then `for row in res.data` | database.py:134–145 |
| `.order("alias_name")` | database.py:384–386, admin.py:36 |
| `.in_("team_id", team_ids)` | database.py:140–141, 243–244 |
| `upsert(payload, on_conflict="guild_id").execute` | maze.py:486–492 (`maze_schedules`, one row per guild) |
| `upsert(payload, on_conflict="guild_id,discord_id").execute` | maze.py:314–319 (composite-PK prefs table) |
| `upsert(..., on_conflict="discord_id", ignore_duplicates=True)` | database.py:38–42 (`ensure_user`, idempotent) |
| `update(payload).eq(...).execute` | maze.py:353–358, 218–222 |
| `delete().eq(...).execute` | maze.py:435 (`!maze stop`), database.py:336–337, 356–357 |
| `insert(payload).execute` | database.py:344–346, war.py:224–233 (`log_attack`) |

Normalisation of JSONB: `sent_pings` is read as a list and rewritten as a full list via `update({"sent_pings": seen[-50:]})` (maze.py:215–224) — no partial append. War list entries are normalised through `_normalise_entries` (war.py:126–130, 155–163) because legacy rows hold plain strings.

### 3.4 Identity and FK discipline

- `ensure_user(discord_id)` must run before any insert whose row FKs `users(discord_id)` — aliases, warnings, `team_players`, `team_captains`, `player_ping_settings` (database.py:32–42; docstring states why). Maze does it at maze.py:312.
- `get_or_create_guild(guild_id)` is the only creator of `guilds` rows (database.py:45–56); called from `on_ready`/`on_guild_join` (main.py:66–80) and defensively in `!force premium` (main.py:146–148).
- Player identity for war/race is the **alias**, not the display name: `get_player_alias` (database.py:381–390), `alias_name` unique per guild (schema.sql:41–47). Progressive Islands is an individual-player event; decide early whether identity is the Discord user directly or the alias — the repo's precedent is alias for anything another player is judged on, Discord id for per-player preferences (`player_ping_settings`).
- Helper naming: verbs returning rows, `get_*`/`is_*`/`ensure_*`/`clear_*`; user-facing error strings returned (not raised) from helpers that validate input — `rename_alias` returns `str | None` (database.py:537–557).

### 3.5 Error printing / swallowing convention

Three tiers, consistently used:

1. **Lookup helpers swallow and default** — `print(f"... lookup failed: {e}")` then return `None`/`{}`/`set()` (database.py:101–104, 154–157, 184–187, 249–251, 375–377, 387–389; war.py:762). A missing table must not break a command.
2. **Command paths catch and tell the user** — `except Exception as e: return await ctx.send(f"❌ Database error: {e}")` (maze.py:311–322, 346–360, 430–431, 438–439, 494–495; team.py:83).
3. **Background paths log and continue** — timers print and return (maze.py:179–181, 213–214, 223–224); the sync loop catches per-guild (maze.py:107–108) and per-cycle (maze.py:57–58), always re-raising `asyncio.CancelledError` (maze.py:55–56; war.py:683–684).
   A logging write must never break its feature: `log_attack` catches internally (war.py:222–236) and callers wrap again (`_log_attack_safely`, war.py:238–244).

### 3.6 Caching

- `_role_cache` — guild_id → `(timestamp, set(role_ids))`, 60s TTL (database.py:79–106); deliberately does **not** cache a missing guild row or a failed lookup (comments at database.py:93–95, 102).
- `_team_cache` — guild_id → channel→captain-ids map, 60s TTL (database.py:117–159), same no-negative-cache rule.
- `_roster_cache` — guild_id → team_id→player-ids, 60s TTL (database.py:232–253).
- Invalidation: `clear_team_cache(guild_id=None)` (database.py:256–262), called after team mutations (database.py:347, 361).
- Tests clear the caches between tests in the autouse fixture (conftest.py:77–79). **Any new module-level cache in `database.py` must be cleared there** or tests leak state.

---

## 4. Scheduler lifecycle (Maze) — step by step, and how a second event family reuses it

This is the most transferable piece for Progressive Islands' "timed discount windows".

### 4.1 State (all per-cog, in-memory)

`bot/cogs/maze.py:28–33`

```python
self.timers = {}                 # guild_id -> list[asyncio.Task]
self.schedule_signatures = {}    # guild_id -> tuple of everything that affects timers
self._sync_task = None           # the periodic reload loop
```

The durable state is one row per guild in `maze_schedules` (schema.sql:126–138, `guild_id BIGINT UNIQUE`): `event_start`, `event_end`, `maze_type` (`7d`/`3d`), `channel_id`, `discount_schedule` JSONB `[[hours, minutes, "pct"], ...]`, `ping_enabled_global`, `ping_mention`, `ping_role_id`, `sent_pings` JSONB.

### 4.2 The lifecycle, numbered

1. **Startup** — `cog_load` creates the sync task (maze.py:35–36).
2. **Sync loop** — `_sync_loop` (maze.py:49–59): `await self.bot.wait_until_ready()` then forever `restore_schedules()`; `CancelledError` re-raised; any other exception printed as `Maze schedule sync failed: {e}`; `await asyncio.sleep(300)`. 300s is the staleness ceiling for dashboard edits.
3. **Restore** — `restore_schedules` (maze.py:79–113):
   1. `wait_until_ready()` + `select("*")` from `maze_schedules` (80–81).
   2. For each row: resolve the target channel via `_resolve_channel` (61–77) — schedule row's `channel_id` → `guilds.maze_channel_id` → `guild.system_channel`.
   3. Build the **signature** tuple `(event_start, event_end, maze_type, channel.id, ping_enabled_global, repr(discount_schedule))` (92–96). Equal to the stored one → `continue` and leave the running timers alone (97–98).
   4. Missing channel or `event_end <= now` → `_cancel(guild_id)` (99–101).
   5. Otherwise `schedule_pings(...)` and store the signature (102–106). A bad row prints and does not abort other guilds (107–108).
   6. After the loop, cancel timers for any guild id that no longer has a row ("A dashboard delete/stop removes the row", 110–113).
4. **Arm timers** — `schedule_pings` (maze.py:129–152): `self._cancel(guild_id)` first (130), then for each `(hours, minutes, pct)` in the schedule compute `discount_time = end_time - timedelta(hours=..., minutes=...)` and `delay`. `delay > 0` → create a task; `-300 < delay <= 0` → create with delay 0 (5-minute catch-up window so a bot started just after a discount still fires it) (143–152). Custom schedule from the dashboard is validated by `_normalise_schedule` (115–127) and falls back to `SCHEDULE_7D`/`SCHEDULE_3D` (8–16, 133–135).
5. **Fire** — `ping_discount_at_time(guild_id, channel, pct, delay, expected_end=None, dedupe_key=None)` (maze.py:154–227):
   1. `await asyncio.sleep(delay)` if positive (156–157).
   2. **Re-read the row** because the event may have been cancelled/rescheduled while sleeping (159–168).
   3. Bail if row missing or `ping_enabled_global is False` (169–170).
   4. **Premium re-check** — `check_premium_status` via `to_thread`; an expired server stays silent (171–174).
   5. Bail if `dedupe_key in sent_pings` (175–176) — restart/reschedule safety.
   6. Bail if `expected_end` differs from the stored `event_end` — "schedule changed; the sync loop owns the new timers" (177–178). Any read failure prints and returns (179–181).
   7. Build the embed (183–187); re-resolve a configured channel and override (190–199); build mention payload (§5.3) and send with `allowed_mentions` (201–211); HTTP/attribute/type errors print, do not raise (206–214).
   8. On delivery, append the dedupe key to `sent_pings`, keeping the **last 50** (215–224).
   9. DM the opted-in players (226–227).
6. **Dedupe key** — `_discount_key(pct, discount_time) = f"{pct}@{int(discount_time.timestamp())}"` (maze.py:24–26), "stable identity of one discount so a restart cannot ping it twice".
7. **Cancellation** — `cog_unload` cancels the sync task then every guild's timers (38–42); `_cancel` pops the timer list and signature (44–47); `!maze stop` deletes the row and calls `_cancel` immediately (433–439). A timer that survives races on its row re-read and returns.
8. **Eager reload after `!maze start`** — the command writes the row then calls `restore_schedules()` directly rather than waiting for the 300s loop, wrapped so a reload failure does not turn a saved start into an error (497–503).
9. **Status read-back** — `!maze status` lists upcoming discounts from the same schedule (398–428), which is why `_normalise_schedule` is a `@staticmethod` on the cog (115).

### 4.3 Verdict for a second event family (Progressive Islands)

**Recommended: a new cog class in a new file, with its own timer dicts and its own table; copy the loop.**

| Concern | Why separate cog + table is correct |
| --- | --- |
| Timer isolation | `self.timers` / `self.schedule_signatures` / `self._sync_task` are instance attributes (maze.py:31–33). A second cog gets independent dicts, so the same `guild_id` key cannot collide. |
| No cross-cancel | `schedule_pings` calls `self._cancel(guild_id)` (maze.py:130) and `restore_schedules` cancels any guild not present in **its own** table (maze.py:110–113). A single shared cog would let one event family wipe the other's timers whenever a guild had one event and not the other. If a reviewer insists on one cog for both, the fix is to key everything by `(family, guild_id)` and filter the "seen" sweep by family — more invasive than a second file. |
| Storage | `maze_schedules.guild_id` is `UNIQUE` (schema.sql:128) — one event per guild. A second family needs its own table (e.g. `progressive_schedules` with the same columns) rather than columns on the maze row; that also lets `ping_enabled_global`/`ping_mention`/`sent_pings` be per-family, which players will expect. |
| Player prefs | `player_ping_settings` currently holds **maze-specific** columns `maze_pings_enabled` / `maze_alert_mode` (schema.sql:141–147). Reusing them for a second family silently couples the two alert toggles. Either add parallel `progressive_*` columns (idempotent `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`, schema.sql:162–174 style) or a `(guild_id, discord_id, event_family)` table — decide in the plan; the schema conventions support both. |
| What to duplicate | `to_utc` (maze.py:18–21), a `_discount_key`-style stable key, `_resolve_channel` (61–77), `restore_schedules` (79–113), `_normalise_schedule` (115–127), `schedule_pings` (129–152), `ping_discount_at_time` (154–227), the 300s loop (49–59), `cog_load`/`cog_unload` (35–42). ~120 lines. |
| What changes | Schedule definition (Progressive Islands' discount windows and node clear times come from the mechanics reverse-engineering), the state table (per-node item/gem progress needs its own rows — the mechanics teammate owns that shape), the embed copy/branding, and per-event ping mode if the product wants separate channel config (`guilds.progressive_channel_id`, mirroring `maze_channel_id` schema.sql:21). |
| Do not forget | `check_premium_status` inside the timer (maze.py:171–174), the `expected_end` guard (177–178), dedupe with a capped list (215–224), the eager `restore_schedules()` after start (497–503), and adding `!progressive` to help + the main.py:113 bypass. |

An alternative — extracting a shared `EventScheduler` base class — is *possible* but has no precedent in this repo (no cog shares a base class; helpers are duplicated instead), so it would be a style break and a riskier review. Follow the repo.

---

## 5. Player-facing preferences & pings

### 5.1 Storage

`player_ping_settings` (schema.sql:141–147): `PRIMARY KEY (guild_id, discord_id)`, `maze_alert_mode TEXT DEFAULT 'here'` with values `here` | `dm` | `off`, plus the legacy boolean mirror `maze_pings_enabled` (schema.sql:144, backfilled at schema.sql:172–174). FKs to `guilds` and `users`.

### 5.2 Read / write paths (copy these)

- **Read** — `_get_alert_mode(guild_id, discord_id)` (maze.py:241–251): select `maze_alert_mode` by both keys, `limit(1)`, default `"here"` when no row **or on any error** (the error is printed).
- **Write** — `alerts_command` (maze.py:300–328): no argument → show current preference plus how to change it (305–308); validate against `("here", "dm", "off")` (309–310); `await asyncio.to_thread(ensure_user, ctx.author.id)` first (312); `upsert(..., on_conflict="guild_id,discord_id")` writing **both** columns (`maze_pings_enabled = mode != "off"`, 313–320); then a per-mode confirmation string via a dict lookup (323–328).
- **Count for status** — `_alert_count(guild_id)` counts dm-mode rows (maze.py:253–261).

### 5.3 Mention payload and `AllowedMentions` handling

`_mention_payload(channel, mode, role_id=None)` (maze.py:229–239):

```python
me = getattr(getattr(channel, "guild", None), "me", None)
can_mention = bool(me and channel.permissions_for(me).mention_everyone)
if mode == "everyone" and can_mention: return "@everyone", AllowedMentions(everyone=True)
if mode == "here"     and can_mention: return "@here",     AllowedMentions(everyone=True)
if mode == "role"     and role_id:     return f"<@&{role_id}>", AllowedMentions(roles=True)
return None, discord.AllowedMentions.none()
```

Rules encoded here, which a Progressive cog must repeat:

1. Check the **bot's own permission** before choosing `@here`/`@everyone`; fall back to no mention (`AllowedMentions.none()`) rather than a doomed send.
2. Always pass `allowed_mentions=` explicitly on announcement sends (maze.py:207–211) because the bot-wide default denies everyone/roles (main.py:32).
3. Send pattern: if there is mention content, `channel.send(content=content, embed=embed, allowed_mentions=allowed)`; otherwise `channel.send(embed=embed)` with no content (maze.py:207–211).
4. War's richer analogue: `_announcement_mentions` prefers the configured team role, then `@here` if permitted; `allow_users` lets the 12h reminder put player mentions in the content without prefixing a channel ping (war.py:543–566); `_send_ping` returns a **delivered boolean** so callers can record `sent_pings` only on success (war.py:568–578). Copy the boolean-returning helper pattern — Maze's inline send does the same bookkeeping with a local `delivered` flag (maze.py:206–224).
5. Config is stored **on the event row** (`ping_mention`, `ping_role_id`), set with a staff command `!maze set ping here|everyone|role @role|none` (maze.py:330–362), not on the guild row.

### 5.4 DM alerts and rate limiting

`_dm_alert_players(guild_id, pct)` (maze.py:263–298):

- Select up to 1000 dm-mode users for the guild (266–269); failure prints and returns (270–272).
- Resolve each user by ladder: `guild.get_member` → `bot.get_user` → `await bot.fetch_user` (274–289), skip if all fail.
- `await user.send(embed=...)` with a plain-text fallback shape, then **`await asyncio.sleep(0.5)` between sends** — the comment says "kept well below DM rate limits" (maze.py:296).
- Per-user `except (discord.HTTPException, AttributeError, TypeError)` swallowed (297–298) — closed DMs must not abort the loop.
- Called from both the scheduled ping (maze.py:226–227) and the manual ping command (maze.py:540).

---

## 6. Test harness cookbook

### 6.1 Command, environment, layout

- Run from the repo root: **`python3 -m pytest tests -q`** (README.md:133–140; also in tests/test_bot.py:3–4 with a Termux-specific interpreter path).
- System deps for a fresh box: `apt install -y python3-pytest python3-discord` (README.md:139). Everything else is stubbed.
- Verified now: **205 passed in 7.53s**, no network, no keys.
- This box: Python 3.14.4, discord.py 2.6.4, pytest 9.0.2.
- Layout is **one mega-file**: `tests/conftest.py` (81 lines), `tests/fakes.py` (482 lines), `tests/test_bot.py` (3067 lines / 109 KB, 205 tests). There is no `pytest.ini`/`pyproject` config; pytest's default `test_*.py` discovery applies, so **`tests/test_progressive.py` is auto-collected** and inherits the autouse `clean_db` fixture from `tests/conftest.py`.

### 6.2 Bootstrap (`tests/conftest.py`)

1. `sys.path.insert(0, ROOT/"bot")` and `ROOT/"tests"` (conftest.py:15–17) → tests import bot code **flat**: `import database`, `from cogs.maze import MazeTracker`, `import main as botmain`, `from fakes import ...` (test_bot.py:18–40).
2. Env defaults so `main`/`database` import cleanly: `DISCORD_TOKEN`, `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `DASHBOARD_URL` (conftest.py:19–22).
3. `DB = FakeDB()` (conftest.py:24–26) and a fake `supabase` module whose `create_client` returns it (conftest.py:28–37). Because `database.py:18` calls `create_client(...)`, **every** `from database import supabase` in bot code is the fake. `_Client` is provided only for the type annotation.
4. `dotenv` stub whose `load_dotenv` is a no-op (conftest.py:39–41); `PIL` stub whose `Image.open` raises (conftest.py:43–53).
5. `seed_guild()` (conftest.py:56–68) seeds guild 100 as **premium/lifetime** with `trial_ends_at = 2099`.
6. **Autouse fixture `clean_db`** (conftest.py:71–80): `DB.reset()` → `seed_guild()` → clears `database._role_cache` and `database._team_cache` → `yield DB`. Every test can take `clean_db` to get the DB handle; it is already applied.

### 6.3 The fakes (`tests/fakes.py`)

**`FakeDB`** (fakes.py:34–201)

- Tables known for `reset()`: `guilds, users, aliases, warnings, war_settings, wars, race_state, race_sheets, race_logs, maze_schedules, player_ping_settings, teams, team_captains, team_players, war_logs` (fakes.py:35–39).
- `.table(name)` → `_Query`, and it `setdefault`s unknown tables (fakes.py:50–52), so a brand-new table like `progressive_schedules` **works without editing fakes.py**; `reset()` rebuilds from `TABLES` each test, so unknown tables are dropped between tests anyway. Still, add the new table to `TABLES` for clarity/reset fidelity.
- Chainable query surface: `select/insert/update/upsert/delete` + `eq/in_/order/limit` + `execute` (fakes.py:86–127, 148–201). `execute` returns `_Resp(list_of_rows)` with `select` column projection (162–165), upsert honours `on_conflict` + `ignore_duplicates` (178–194), delete removes matched rows (196–199).
- **FK enforcement is partial**: only `aliases.discord_id→users`, `warnings.discord_id→users`, `team_captains.team_id→teams`, `team_captains.discord_id→users` raise on violation (fakes.py:130–147). Tests rely on this (`test_fake_db_team_captains_enforces_foreign_keys`, tests/test_bot.py:1152). If Progressive tables have FKs that must be caught in tests, extend `_check_fk` and add a test for the fake itself (mirroring test_bot.py:1143–1157).
- Assertion helpers: `.rows(table)`, `.seed(table, *rows)`, `.one(table, **filters)`, `.ops(table)`, `.calls` (fakes.py:55–68). Tests use `.one(...)` to mutate a row and simulate a dashboard edit (test_bot.py:350–353) and `len(db.calls)` to prove caching (test_bot.py:1261–1263).

**Discord doubles**

| Fake | What it provides | fakes.py |
| --- | --- | --- |
| `FakePerms` | `administrator`, `manage_guild`, `mention_everyone` | 207–212 |
| `FakeRole` | id/name/mention | 214–219 |
| `FakeMember` | id, display_name, mention, guild, `roles=[]`, `dms=[]`, `guild_permissions`; async `send` appends to `dms` | 221–240 |
| `FakeMessage` | id, content, author, mentions, role_mentions, attachments, guild/channel, `replies`, `edited`; async `reply`/`edit`/`add_reaction` | 243–274 |
| `FakeChannel` | id, guild, `mention`, `messages`, `sent_messages`, `sent_kwargs`, `last_text()`, `texts()`, `permissions_for()` (returns `mention_everyone` flag) | 277–313 |
| `FakeGuild` | id, name, `me`, owner, members, text_channels, system_channel, roles, `get_channel/get_role/get_member/get_member_named/query_members`, `add_channel` | 316–359 |
| `FakeBot` | user, guilds, views, `get_guild/get_channel/get_user`, async `fetch_user`, **`wait_until_ready()` returns immediately** | 362–395 |
| `FakeCtx` | guild/channel/bot/author/message, `sent`, `texts`, async `send` | 398–415 |
| `make_ctx(guild_id=100, channel_id=10, author_id=1, ..., administrator=True)` | builds a ready ctx where author is administrator of guild 100 and channel 10 | 418–426 |
| `FakeInteraction/FakeInteractionResponse` | captures `send_message` content, embed, `ephemeral` flag | 429–451 |
| `FakeReactionPayload` | guild_id/channel_id/message_id/user_id/emoji | 454–460 |
| `call(command, instance, *args, **kwargs)` | invokes `command.callback(instance, ...)` — how commands are called | 463–465 |
| `run(coro)` | `asyncio.run(coro)` | 468–469 |
| `FakeAttachment` | filename/size/async `read()` | 472–482 |

### 6.4 How async / `asyncio.to_thread` is handled

- No `pytest-asyncio` anywhere. Each test defines an `async def scenario(): ...` and calls `run(scenario())`, or passes the coroutine straight to `run(...)` (test_bot.py:306, 326, 475).
- **`asyncio.to_thread` is not mocked.** The real one runs on `asyncio.run`'s loop and executes the synchronous `FakeDB` in a worker thread. It works because `FakeDB` is pure CPU/in-memory and tests are sequential; there is no thread-safety problem in practice because only one call is in flight per command.
- Consequence for a new test module: **do not** patch `asyncio.to_thread`; just let it run. Seed the DB first, then `run(coro)`.
- Time: there is **no clock patching** (no freezegun, no `monkeypatch` of `datetime`). Tests choose far-future dates (`2099-...`) or call the timer body with `delay=0`.

### 6.5 How commands, timers and premium are tested (recipes)

**Command** — invoke the underlying callback through `call`, with the `Command` object taken off the class:

```python
run(call(MazeTracker.maze_group, MazeTracker(FakeBot()), ctx, "start", "7d", arg2="6d12h"))   # tests/test_bot.py:475
```
Positional args fill `action`, `arg1`; keyword-only `arg2`/`args` are passed by keyword (test_bot.py:125, 475, 702).

**Timer / scheduler** — build a guild with the bot member cached, seed the row, call `restore_schedules()` inside one `run()`, assert on `cog.timers`/`cog.schedule_signatures`, and cancel every task before leaving (test_bot.py:322–341). To test one ping in isolation, call the timer body directly with delay 0 (test_bot.py:306–312, 2666–2680) or with a stale `expected_end` (test_bot.py:387–397). To simulate a dashboard edit, mutate the row in place with `db.one("maze_schedules", guild_id=GUILD)["event_end"] = ...` then `restore_schedules()` again (test_bot.py:342–365). `test_maze_start_schedules_and_signature` shows the cleanup dance after a real `!maze start` (test_bot.py:468–486).

**Premium state** — default is premium (conftest.py:56–68). For an expired server: `db.reset(); db.seed("guilds", {"guild_id": GUILD, "premium_status": "expired", "trial_ends_at": "2020-01-01T00:00:00+00:00"})` (test_bot.py:2667–2672). To exercise the gate itself, import `main` and fabricate `ctx.command`:

```python
import main as botmain
ctx = make_ctx()
ctx.command = types.SimpleNamespace(name="race")
ctx.message.content = "!race help"
assert run(botmain.premium_gate(ctx)) is True      # tests/test_bot.py:2719–2733; also 453–464
```

**Failure injection** — `monkeypatch.setattr("cogs.war.supabase", _BrokenTableDB(db, "war_logs"))` (test_bot.py:2119–2147), `monkeypatch.setattr("cogs.war.log_attack", broken)` (2087), `monkeypatch.setattr(database, "supabase", BrokenClient())` (1246). `_BrokenTableDB` is a test-local class (test_bot.py:2119–2127) — copy it into the new module or move it to `fakes.py`.

**Output capture** — `capsys` is used to assert a swallowed log line was not printed (test_bot.py:563–573).

**Background-task cogs** — never call `cog_load()`; for a cog that starts a `tasks.loop` in `__init__`, do `object.__new__(BillingManager); manager.bot = bot` (test_bot.py:2693, 2712).

### 6.6 Skeleton for `tests/test_progressive.py`

Offline, fake-based, no network. Note that `clean_db` is autouse — take it as a parameter when you need the DB handle.

```python
"""Offline tests for the Progressive Islands cog (no network, no keys).

Run with:  python3 -m pytest tests -q
"""

import types
from datetime import datetime, timedelta, timezone

import pytest

import database
from fakes import (
    FakeBot,
    FakeChannel,
    FakeGuild,
    FakeMember,
    FakeMessage,
    call,
    make_ctx,
    run,
)

from cogs.progressive import ProgressiveIslands, _discount_key

GUILD = 100
CHANNEL = 10
FUTURE = "2099-01-01T00:00:00+00:00"


def _bot_with_channel():
    """FakeBot + guild whose `me` is cached + one text channel."""
    bot = FakeBot()
    guild = FakeGuild(GUILD, me=FakeMember(999, "Bot", administrator=False))
    bot.guilds.append(guild)
    channel = guild.add_channel(FakeChannel(CHANNEL, guild=guild))
    return bot, guild, channel


def seed_event(db, **overrides):
    row = {
        "guild_id": GUILD,
        "event_start": "2026-01-01T00:00:00+00:00",
        "event_end": FUTURE,
        "channel_id": CHANNEL,
        "ping_enabled_global": True,
        "ping_mention": "here",
        "ping_role_id": None,
        "discount_schedule": None,
        "sent_pings": [],
        "is_active": True,
    }
    row.update(overrides)
    db.seed("progressive_schedules", row)
    return row


# ---------------------------------------------------------------- commands

def test_status_is_public_and_renders_an_embed(clean_db):
    seed_event(clean_db)
    ctx = make_ctx(channel_id=CHANNEL, administrator=False)
    run(call(ProgressiveIslands.progressive_group,
             ProgressiveIslands(FakeBot()), ctx, "status"))
    assert any(embed is not None for _content, embed in ctx.sent)


def test_non_staff_cannot_change_server_state(clean_db):
    seed_event(clean_db)
    ctx = make_ctx(channel_id=CHANNEL, administrator=False)
    run(call(ProgressiveIslands.progressive_group,
             ProgressiveIslands(FakeBot()), ctx, "stop"))
    assert any("Staff" in text for text in ctx.texts)


# ---------------------------------------------------------------- scheduler

def test_restore_schedules_arms_timers(clean_db):
    seed_event(clean_db)
    bot, _guild, _channel = _bot_with_channel()
    cog = ProgressiveIslands(bot)

    async def scenario():
        await cog.restore_schedules()
        assert cog.timers.get(GUILD), "timers should be armed for the event"
        assert cog.schedule_signatures.get(GUILD) is not None
        for task in cog.timers[GUILD]:
            task.cancel()

    run(scenario())


def test_sync_reschedules_after_a_dashboard_edit(clean_db):
    seed_event(clean_db)
    bot, _guild, _channel = _bot_with_channel()
    cog = ProgressiveIslands(bot)

    async def scenario():
        await cog.restore_schedules()
        first = cog.schedule_signatures[GUILD]
        await cog.restore_schedules()                    # unchanged row
        assert cog.schedule_signatures[GUILD] == first
        clean_db.one("progressive_schedules", guild_id=GUILD)["event_end"] = "2099-02-01T00:00:00+00:00"
        await cog.restore_schedules()                    # dashboard edit
        assert cog.schedule_signatures[GUILD] != first
        for task in cog.timers.get(GUILD, []):
            task.cancel()

    run(scenario())


def test_discount_ping_is_deduped_after_a_restart(clean_db):
    end = datetime(2099, 1, 1, tzinfo=timezone.utc)
    key = _discount_key("20%", end)                      # stable key, same idea as maze.py:24
    seed_event(clean_db, event_end=end.isoformat(), sent_pings=[key])
    bot, _guild, channel = _bot_with_channel()

    run(ProgressiveIslands(bot).ping_discount_at_time(GUILD, channel, "20%", 0, end, key))

    assert channel.messages == []


def test_stale_timer_does_not_ping_after_reschedule(clean_db):
    seed_event(clean_db)
    _bot, _guild, channel = _bot_with_channel()
    stale_end = datetime(2099, 2, 1, tzinfo=timezone.utc)

    run(ProgressiveIslands(FakeBot()).ping_discount_at_time(
        GUILD, channel, "20%", 0, stale_end))

    assert channel.messages == []


# ---------------------------------------------------------------- premium

def test_pings_stop_for_an_expired_server(clean_db):
    clean_db.reset()
    clean_db.seed("guilds", {"guild_id": GUILD, "premium_status": "expired",
                             "trial_ends_at": "2020-01-01T00:00:00+00:00"})
    seed_event(clean_db)
    bot, _guild, channel = _bot_with_channel()

    run(ProgressiveIslands(bot).ping_discount_at_time(GUILD, channel, "20%", 0))

    assert channel.messages == []
```

Notes when writing it for real:

- Redefine `seed_alias`/`seed_war`-style helpers locally (test_bot.py:65–111) or move them into `fakes.py` — prefer `fakes.py` if both modules need them, but that file is shared with another teammate's scope.
- Keep tests sequential (module-global `FakeDB`); never let a `restore_schedules()` task outlive the test — cancel it (test_bot.py:339–340, 484–485).
- If `ProgressiveIslands.__init__` starts anything, either guard it behind `cog_load` (preferred) or use `object.__new__` in tests (test_bot.py:2690).
- Add the new mode's help topic to `test_every_help_page_stays_within_discord_embed_limits`'s `topics` tuple (test_bot.py:2330) once help.py knows about it.

---

## 7. Conventions checklist for a new cog (turn into plan tasks)

**Files and exact touch points**

| # | File | What to do |
| --- | --- | --- |
| 1 | `bot/cogs/progressive.py` (new) | `class ProgressiveIslands(commands.Cog)`; `__init__(self, bot)`; `async def cog_load()` → sync loop; `cog_unload()` cancels; `@commands.command(name="progressive")` + `@commands.guild_only()` dispatch; `async def setup(bot): await bot.add_cog(...)`. Auto-loaded (main.py:35–46). |
| 2 | `shared/schema.sql` | New `progressive_schedules` (mirror `maze_schedules`, schema.sql:126–138) + node/item state table(s) from the mechanics work + RLS `authenticated` policies (pattern schema.sql:318–326) + idempotent `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` migration block (schema.sql:149–174 style). |
| 3 | `bot/cogs/help.py` | Add topic to the list string (help.py:9), an overview `add_field` (help.py:14–29), a `build_topic` branch (pattern help.py:93–104), and the unknown-topic hint string (help.py:176). |
| 4 | `bot/main.py:113` | Add `"progressive"` to the `("war", "race", "maze")` help-bypass tuple. |
| 5 | `bot/database.py` (if helpers are shared) | Add `get_*`/`ensure_*` helpers in the existing style; **if you add a module-level cache, clear it in `tests/conftest.py:77–79`**. |
| 6 | `tests/test_progressive.py` (new) | Auto-collected; uses `clean_db` + `fakes.py`; skeleton in §6.6. |
| 7 | `tests/fakes.py` | Add new tables to `FakeDB.TABLES` (fakes.py:35–39) and to `_check_fk` if FK fidelity is wanted (fakes.py:130–147). |
| 8 | `tests/conftest.py` | Clear any new DB cache in `clean_db` (conftest.py:77–79). |
| 9 | `README.md` | Optional: document `!progressive` and any migration step (README.md:111–130 is the deploy checklist). |
| 10 | `dashboard/` (other owner) | The dashboard mirrors maze config in `dashboard/app/dashboard/[guildId]/maze/page.tsx` and `dashboard/lib/data.ts`; a progressive setup page would follow it. Out of scope for the bot recon. |

**Style checklist**

- [ ] Command name lower-case, single-word, `!` prefix, dispatch on `action.lower()`.
- [ ] Player commands public (`status`, personal alerts); state-changing commands gated with `is_staff_member`, team-channel ones with `is_team_staff`.
- [ ] Reply with an embed for status/help, plain text for one-liners; `✅`/`❌`/`ℹ️`/`🛑`/`🔔` emoji; per-mode colour; `<t:...:F>`/`<t:...:R>` for times.
- [ ] Every Supabase call via `asyncio.to_thread`; guard `res.data[0] if res.data else None`.
- [ ] Lookup failures swallowed with `print`, user writes report `❌ Database error: {e}`; `CancelledError` always re-raised in loops.
- [ ] `ensure_user` before `player_ping_settings` writes; `get_or_create_guild` before writes FK-ing `guilds`.
- [ ] Timer body re-reads its row, re-checks premium, honours a dedupe key and an `expected_end`, caps `sent_pings` (maze.py:159–224).
- [ ] Eager `restore_schedules()` after `start` (maze.py:497–503); `_cancel(guild_id)` on stop.
- [ ] `AllowedMentions` built explicitly from the bot's actual permissions; DM loop sleeps 0.5s and swallows closed DMs.
- [ ] Help page fits: ≤ 6000 total, field name ≤ 256, value ≤ 1024.
- [ ] Tests exist for: command happy path, staff denial, restore, reschedule-after-edit, dedupe, stale timer, expired-premium silence.
- [ ] `python3 -m pytest tests -q` green before handing off.

---

## 8. Risks & gotchas

1. **The premium gate does not reach non-command paths.** Timers, listeners, buttons and reaction handlers bypass `@bot.check` (main.py:101–136). Existing code re-checks manually (maze.py:171–174, war.py:1452–1454, war.py:1083–1085, race.py:635–636). Missing this ships a paywall hole.
2. **`!progressive help` will be blocked on expired trials** unless `"progressive"` is added to main.py:113 — the tuple is hardcoded, not derived from cog names.
3. **Help text lives in three hardcoded places** (overview topics help.py:9, `build_topic` branch, unknown-topic hint help.py:176) — easy to add the cog and forget `!help`.
4. **300-second sync staleness.** Dashboard or command edits only reach a running bot on the next `restore_schedules()`; always reload eagerly after `start` (maze.py:497–503).
5. **Restart double-pings.** Without the stable `_discount_key` dedupe (maze.py:24–26, 175–176) and the `sent_pings` write-after-delivery (215–224), a bot restart re-announces discounts. The list is capped at 50 — enough for one event, not for a long-running family without trimming more carefully.
6. **Stale timers after a reschedule.** `ping_discount_at_time` compares `expected_end` against the stored `event_end` (maze.py:177–178). Copying the timers without copying this guard produces phantom pings from the old schedule.
7. **Sharing one cog/timer dict across two event families cancels the sibling**: `schedule_pings` calls `_cancel(guild_id)` (maze.py:130) and the restore sweep cancels guilds absent from its own table (maze.py:110–113). Use a separate cog (or key by family).
8. **One row per guild (`UNIQUE (guild_id)`, schema.sql:128) cannot represent concurrent events**, and Progressive Islands needs per-node state; the event's node/item/gem schema is a separate design decision owned by the mechanics work — do not cram it into the maze-shaped row.
9. **`player_ping_settings` columns are maze-specific** (`maze_alert_mode`, schema.sql:145). Reusing them for a second family couples the toggles; add parallel columns or an `(guild_id, discord_id, event_family)` table. The legacy mirror `maze_pings_enabled` (schema.sql:144) must stay consistent if you touch the maze columns.
10. **Bot-wide mention policy is deny-by-default** (`AllowedMentions(everyone=False, roles=False, users=True)`, main.py:32); a forgotten explicit payload means silent no-ping. Also check `permissions_for(me).mention_everyone` before choosing `@here` (maze.py:231–236) — and note the bot member may be uncached after a restart; maze's test pins that it must still send without `@here` (test_bot.py:302–312).
11. **DM rate limits / closed DMs.** Keep the 0.5s sleep (maze.py:296) and the per-user exception swallow (297–298); `fetch_user` fallbacks cost API calls, keep the dm list bounded (`.limit(1000)`, maze.py:268).
12. **`FakeDB` only enforces four FKs** (fakes.py:130–147), so real constraint errors only appear against live Supabase. Seed `users`/`guilds` rows in tests and call `ensure_user`/`get_or_create_guild` in code.
13. **New module-level caches leak across tests** unless added to `clean_db` (conftest.py:77–79). The existing caches are cleared by name.
14. **Never call `cog_load()` in a test** — it spawns the infinite sync loop. Call `restore_schedules()` directly and cancel the tasks you create (test_bot.py:326–341).
15. **`ctx.invoke(self.bot.get_command("help"), ...)` returns `None` if the help cog failed to load** (maze.py:371–372); a bare invoke then raises. War/race sidestep this by building their own help embeds. If reusing the maze pattern, guard for `None`.
16. **discord.py 2.6 + persistent views**: `ui.View` must be created on a running loop, hence WarTracker's lazy `attack_view` property and comment (war.py:277–283), registered in `cog_load` (war.py:289–291). If Progressive gets persistent buttons, copy the lazy-property pattern; tests build cogs synchronously, so eager `View()` construction in `__init__` will break them.
17. **Timezone discipline**: always `datetime.now(timezone.utc)` and parse with a local `to_utc` (maze.py:18–21, war.py:95–98); each cog duplicates it rather than importing across cogs — follow that.
18. **Embed size limits are tested only for help pages** (test_bot.py:2329–2341) but Discord enforces them globally; clip user-supplied text (`_clip` race.py, `_short` war.py:137).
19. **`database.py` raises at import when env vars are missing** (database.py:15–18) — any new test module must rely on `conftest.py`'s env defaults; do not import bot modules before pytest collects `conftest.py`.
20. **Deprecation noise**: Python 3.14 + discord.py 2.6.4 emit `asyncio.iscoroutinefunction` warnings (298 warnings); not failures, do not "fix" the library.

---

## Appendix — one-screen file map

```
bot/main.py                Bot class, setup_hook auto-load, intents/prefix, @bot.check premium gate,
                           DEVELOPER_ID, on_ready/on_guild_join, on_command_error, !force
bot/database.py            sync supabase client, ensure_user, get_or_create_guild, check_premium_status,
                           staff/team-staff lookups, 60s caches, alias helpers
bot/cogs/maze.py           ← the scheduler blueprint (cog_load/_sync_loop/restore_schedules/
                           schedule_pings/ping_discount_at_time/dedupe) + player alert prefs + DMs
bot/cogs/war.py            persistent view + per-channel status_updater loop + reminder dedupe +
                           AllowedMentions announcement helper + on_message/button/reaction paths
bot/cogs/race.py           action dispatch, per-channel asyncio.Lock, on_raw_reaction_add premium check
bot/cogs/team.py           cleanest small cog: helpers via to_thread + is_team_staff
bot/cogs/help.py           hand-written help registry — must be edited for a new mode
bot/cogs/admin.py          alias/ids/roles commands (staff-only style)
bot/cogs/billing.py        tasks.loop(12h) premium-expiry DM loop
shared/schema.sql          all tables incl. maze_schedules, player_ping_settings, RLS + migrations
tests/conftest.py          sys.path/env bootstrap, supabase/dotenv/PIL stubs, autouse clean_db
tests/fakes.py             FakeDB (FK-aware), FakeBot/Guild/Channel/Member/Ctx/Interaction, call(), run()
tests/test_bot.py          single 3067-line suite (205 tests); maze scheduler tests at ~299–397
```
