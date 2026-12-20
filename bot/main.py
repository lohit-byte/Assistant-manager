import discord
from discord.ext import commands
import os
import asyncio
import traceback
from datetime import datetime, timedelta, timezone
from dotenv import load_dotenv

from database import (
    supabase,
    get_or_create_guild,
    check_premium_status,
    get_creator_ids,
    get_guild_staff_ids,
    replace_guild_members,
    set_guild_display,
    prune_absent_guilds,
    auto_reconcile_aliases,
    get_team_member_scope,
)
from entitlement import player_url
from heartbeat import heartbeat_loop
import approvals

load_dotenv()
TOKEN = os.getenv("DISCORD_TOKEN")

if not TOKEN:
    raise RuntimeError("DISCORD_TOKEN missing from .env")


def _id_set(*names: str) -> set[int]:
    """Parse one or more comma-separated Discord-id env vars into a set."""
    ids: set[int] = set()
    for name in names:
        for part in (os.getenv(name) or "").replace(" ", "").split(","):
            if part.isdigit():
                ids.add(int(part))
    return ids


# Operator/developer accounts: they bypass the premium gate and may run !force.
# Server-side only (.env), never shipped to the dashboard bundle. Unset = nobody
# is a developer, which fails closed instead of shipping one id in the source.
DEVELOPER_IDS = _id_set("DEVELOPER_IDS", "DEVELOPER_ID")
# Back-compat alias for tooling/tests; 0 means "not configured".
DEVELOPER_ID = min(DEVELOPER_IDS) if DEVELOPER_IDS else 0

# Paid plan -> (stored plan id, team limit, paid days). Elite is unlimited via the
# 1,000,000 sentinel shared with the dashboard's lib/plans.ts.
PLAN_TIERS = {
    "starter": ("starter_monthly", 1, 30),
    "pro": ("pro_monthly", 3, 30),
    "elite": ("elite_yearly", 1_000_000, 365),
}

intents = discord.Intents.default()
intents.message_content = True 
intents.members = True         

class MonsterBot(commands.Bot):
    def __init__(self):
        # Discord parses mentions in plain sends by default, and member display
        # names are interpolated into several replies: never let those ping
        # @everyone/@here or a role. Announcement paths that must ping pass their
        # own AllowedMentions explicitly.
        super().__init__(
            command_prefix="!",
            intents=intents,
            allowed_mentions=discord.AllowedMentions(everyone=False, roles=False, users=True),
        )
        self._heartbeat_task: asyncio.Task | None = None

    async def close(self):
        # Stop the heartbeat writer before the event loop goes away, so a
        # shutdown never looks like a crash to the dashboard.
        if self._heartbeat_task is not None:
            self._heartbeat_task.cancel()
            self._heartbeat_task = None
        for task in getattr(self, "_approval_tasks", None) or []:
            task.cancel()
        self._approval_tasks = []
        await super().close()

    async def setup_hook(self):
        cogs_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "cogs")
        if not os.path.exists(cogs_dir):
            os.makedirs(cogs_dir)
            
        for filename in sorted(os.listdir(cogs_dir)):
            if filename.endswith(".py") and not filename.startswith("_"):
                try:
                    await self.load_extension(f"cogs.{filename[:-3]}")
                    print(f"✅ Loaded extension: {filename[:-3]}")
                except Exception as e:
                    print(f"❌ Failed to load {filename}: {e}")

bot = MonsterBot()
bot.remove_command("help")

# ------------------------------------------------- dashboard member sync
# The dashboard talks to Postgres as the signed-in user, so the database must
# know which servers that user belongs to. ``guild_members`` is that list; the
# bot mirrors it from Discord (the dashboard's /api/guild/sync route also records
# the caller, so access works before the first bot sync). Staff = creator, the
# server owner, Discord Administrator / Manage Server, or an appointed guild_staff
# member (Phase 1 owner/staff model).
_member_sigs: dict[int, tuple] = {}
MEMBER_SYNC_SECONDS = 300
# Stale-server sweep: startup, every guild removal, and this slow loop (6 h).
GUILD_RECONCILE_SECONDS = 6 * 60 * 60


def _member_rows(guild) -> list[dict]:
    """The guild_members rows: every member plus whether they are server staff."""
    staff_ids = get_guild_staff_ids(guild.id)
    creator_ids = get_creator_ids()
    owner_id = getattr(guild, "owner_id", None)
    rows = []
    for member in guild.members:
        permissions = member.guild_permissions
        is_staff = bool(
            member.id in creator_ids
            or (owner_id is not None and member.id == owner_id)
            or permissions.administrator
            or permissions.manage_guild
            or member.id in staff_ids
        )
        rows.append({"guild_id": guild.id, "discord_id": member.id, "is_staff": is_staff})
    return rows


_display_sigs: dict[int, tuple] = {}


async def sync_guild_display(guild) -> None:
    """Mirror the Discord server name/icon and owner id for the dashboard.

    The dashboard renders the server picker from these columns (it never holds a
    Discord provider token) and treats guilds.owner_discord_id as the owner mirror.
    Cheap on repeat calls: nothing is written unless name, icon or owner changed.
    """
    try:
        icon = guild.icon.key if guild.icon else None
        owner_id = getattr(guild, "owner_id", None)
        signature = (guild.name, icon, owner_id)
        if _display_sigs.get(guild.id) == signature:
            return
        await asyncio.to_thread(set_guild_display, guild.id, guild.name, icon, owner_id)
        _display_sigs[guild.id] = signature
    except Exception as e:
        print(f"❌ Could not cache the display name for guild {guild.id}: {e}")


async def sync_guild_members(guild, force: bool = False) -> None:
    """Mirror one guild's Discord membership into ``guild_members``.

    Failures are logged, never raised: a dashboard-auth table must not take the
    bot down, and the next periodic pass retries. The signature check keeps the
    five-minute loop from writing the same rows forever.
    """
    try:
        await sync_guild_display(guild)
        rows = await asyncio.to_thread(_member_rows, guild)
        signature = tuple((row["discord_id"], row["is_staff"]) for row in rows)
        if not force and _member_sigs.get(guild.id) == signature:
            return
        await asyncio.to_thread(replace_guild_members, guild.id, rows)
        _member_sigs[guild.id] = signature
    except Exception as e:
        print(f"❌ Could not sync dashboard members for guild {guild.id}: {e}")

# --------------------------------------------------- automatic alias sync
# An alias is a player's war identity: without one they cannot be pinged, and a
# departed member's alias keeps them on war lists / in reminders forever. The
# bot now keeps aliases in step with the team scope staff configure on the
# dashboard (team roles, rosters, captains) instead of waiting for a manual
# !alias sync / !alias prune. A member who holds *any* team's role keeps their
# alias, so multi-team servers reconcile each team without eating the others.
ALIAS_SYNC_SECONDS = 120      # sweep: dashboard role/roster saves, missed events
ALIAS_EVENT_DELAY = 3.0       # coalesce an onboarding wave into one pass
ALIAS_SYNC_TIMEOUT = 60       # a stuck chunk/DB call must not stall the sweep
_alias_locks: dict[int, asyncio.Lock] = {}
_alias_tasks: dict[int, asyncio.Task] = {}
_alias_notices: dict[int, list] = {}
_alias_skip_log: dict[int, str] = {}


def _alias_skip(guild_id: int, reason: str) -> None:
    """Log a skipped automatic pass once per distinct reason."""
    if _alias_skip_log.get(guild_id) == reason:
        return
    _alias_skip_log[guild_id] = reason
    print(f"ℹ️ Auto alias sync skipped for {guild_id}: {reason}")


def _alias_member_rows(guild) -> list[dict]:
    """Member rows the alias planner needs, built from the Discord cache."""
    return [
        {
            "discord_id": member.id,
            "display_name": getattr(member, "display_name", "") or "",
            "username": getattr(member, "name", "") or "",
            "bot": bool(getattr(member, "bot", False)),
            "role_ids": [getattr(role, "id", None)
                         for role in getattr(member, "roles", []) or []],
        }
        for member in guild.members
    ]


async def _alias_member_cache_ready(guild) -> bool:
    """True when the member cache is complete enough for a destructive pass.

    Removing aliases for "members who are gone" is only safe against the full
    member list: a partial cache after a restart would read as "everyone else
    left" and wipe the server's aliases. Chunk once, then require most of
    Discord's reported member_count to be present.
    """
    try:
        if not getattr(guild, "chunked", True):
            await guild.chunk()
    except Exception as e:
        _alias_skip(guild.id, f"could not load the member list ({e})")
        return False
    cached = len(getattr(guild, "members", []) or [])
    total = getattr(guild, "member_count", 0) or 0
    if cached == 0:
        _alias_skip(guild.id, "member cache is empty")
        return False
    # discord.py's chunked is exact (member_count == cached members). An 80%
    # threshold would still delete the aliases of whatever slice is missing.
    if not getattr(guild, "chunked", False):
        _alias_skip(
            guild.id,
            f"member cache incomplete ({cached}/{total}); not changing aliases")
        return False
    return True


def _alias_scope(guild, scope):
    """Sanitise the configured team scope; None aborts the pass.

    A configured team role that no longer exists on Discord must not read as
    "nobody is a player": that would remove every alias. Abort the pass until
    staff re-save team setup; a partially stale role set keeps the live roles.
    """
    if not isinstance(scope, dict):
        _alias_skip(guild.id, "team scope lookup failed")
        return None
    live = {role.id for role in getattr(guild, "roles", []) or []}
    configured = set()
    for role_id in scope.get("role_ids") or ():
        try:
            configured.add(int(role_id))
        except (TypeError, ValueError):
            continue
    if configured and not (configured & live):
        _alias_skip(
            guild.id,
            "the configured team role no longer exists on Discord; "
            "save team setup again")
        return None
    missing = configured - live
    removals_safe = not missing
    if missing:
        # One team's role was deleted while another team's is live: adding is
        # safe, but treating the deleted role's members as non-players would
        # wipe that team's aliases. Skip removals until setup is re-saved.
        _alias_skip(
            guild.id,
            "a configured team role no longer exists on Discord; "
            "adding new aliases only until team setup is saved again")
    return {**scope, "role_ids": configured & live,
            "removals_safe": removals_safe}


def _alias_notice_lines(guild, removed, notices, scope, renamed=None):
    """Plain notice lines for changed aliases, grouped by channel id.

    Only removals that came from a Discord event carry a notice (someone left
    or lost a team role); a sweep cleanup stays silent, so staff never get a
    backlog of stale announcements after downtime. Renames are announced on
    every pass, including the sweep, so an offline name change is not missed.
    """
    by_member = {}
    for notice in notices or []:
        try:
            by_member[int(notice["discord_id"])] = notice
        except (KeyError, TypeError, ValueError):
            continue
    teams = scope.get("teams") or []

    def _team_channel(team):
        channel_id = team.get("war_channel_id") or team.get("race_channel_id")
        try:
            return int(channel_id) if channel_id is not None else None
        except (TypeError, ValueError):
            return None

    def _team_role(team):
        try:
            return int(team.get("team_role_id"))
        except (TypeError, ValueError):
            return None

    def _role_name(role_id):
        role = guild.get_role(role_id)
        return getattr(role, "name", None) or "team"

    def _rename_channels(discord_id):
        """War channels of the teams this member currently belongs to."""
        try:
            member = guild.get_member(discord_id)
        except Exception:
            member = None
        role_ids = set()
        for role in getattr(member, "roles", []) or []:
            try:
                role_ids.add(int(getattr(role, "id", None)))
            except (TypeError, ValueError):
                continue
        # Roster and captain membership carry their team ids; a role alone does
        # not map to one team when several teams share a role (rare) but the
        # normal case is one team per role.
        team_ids = set()
        for key in ("roster_teams", "captain_teams"):
            mapping = scope.get(key) or {}
            for team_id in mapping.get(discord_id, ()) or ():
                try:
                    team_ids.add(int(team_id))
                except (TypeError, ValueError):
                    continue
        channels = []
        for team in teams:
            try:
                team_id = int(team.get("id"))
            except (TypeError, ValueError):
                team_id = None
            if _team_role(team) in role_ids or team_id in team_ids:
                channel_id = _team_channel(team)
                if channel_id is not None:
                    channels.append(channel_id)
        if not channels and len(teams) == 1:
            channel_id = _team_channel(teams[0])
            if channel_id is not None:
                channels.append(channel_id)
        return channels

    grouped = {}
    for entry in removed or []:
        try:
            discord_id = int(entry.get("discord_id"))
        except (TypeError, ValueError):
            continue
        notice = by_member.get(discord_id)
        alias = (entry.get("alias_name") or "").strip()
        if notice is None or not alias:
            continue
        name = notice.get("name") or f"<@{discord_id}>"
        lost_roles = set()
        for role_id in notice.get("lost_role_ids") or ():
            try:
                lost_roles.add(int(role_id))
            except (TypeError, ValueError):
                continue
        held_roles = set()
        for role_id in notice.get("role_ids") or ():
            try:
                held_roles.add(int(role_id))
            except (TypeError, ValueError):
                continue
        # One notice per team the member was actually in: a multi-team leaver
        # is announced in every affected war channel, and a roster/captain-only
        # member is never dropped into an arbitrary team's channel.
        targets = []
        for team in teams:
            role_id = _team_role(team)
            if role_id in lost_roles:
                channel_id = _team_channel(team)
                if channel_id is not None:
                    targets.append((channel_id, _role_name(role_id)))
        if not targets:
            for team in teams:
                role_id = _team_role(team)
                if role_id in held_roles:
                    channel_id = _team_channel(team)
                    if channel_id is not None:
                        targets.append((channel_id, _role_name(role_id)))
        if not targets and len(teams) == 1:
            channel_id = _team_channel(teams[0])
            if channel_id is not None:
                targets.append((channel_id, None))
        if not targets:
            print(f"⚠️ Alias notice for member {discord_id} has no team channel; "
                  "skipped")
            continue
        seen_channels = set()
        for channel_id, role_name in targets:
            if channel_id in seen_channels:
                continue
            seen_channels.add(channel_id)
            if notice.get("kind") == "left":
                line = (f"{name} left the server. Alias `{alias}` removed; "
                        "war lists updated.")
            else:
                line = (f"{name} lost the {role_name or 'team'} role. Alias "
                        f"`{alias}` removed; war lists updated.")
            grouped.setdefault(channel_id, []).append(line)
    for entry in renamed or []:
        try:
            discord_id = int(entry.get("discord_id"))
        except (TypeError, ValueError):
            continue
        old = (entry.get("old") or "").strip()
        new = (entry.get("new") or "").strip()
        if not old or not new:
            continue
        channels = _rename_channels(discord_id)
        if not channels:
            print(f"⚠️ Alias rename for member {discord_id} has no team "
                  "channel; skipped")
            continue
        line = f"{old} renamed to {new}; war lists updated."
        seen_channels = set()
        for channel_id in channels:
            if channel_id in seen_channels:
                continue
            seen_channels.add(channel_id)
            grouped.setdefault(channel_id, []).append(line)
    return grouped


def _plain_batches(lines, limit=1900):
    """Split notice lines into messages under Discord's 2000-char limit."""
    batch = ""
    for line in lines:
        candidate = f"{batch}\n{line}" if batch else line
        if batch and len(candidate) > limit:
            yield batch
            batch = line[:limit]
        else:
            batch = candidate
    if batch:
        yield batch


async def _run_alias_sync(guild, notices=None) -> None:
    """Run one automatic alias pass for a guild, then post notice lines.

    Notices are only cleared after a pass that applied the removals they
    describe: an early abort (cache, plan, scope) leaves them queued, and a
    sweep picks them up together with its own removals.
    """
    lock = _alias_locks.setdefault(guild.id, asyncio.Lock())
    async with lock:
        pending = (list(notices) if notices is not None
                   else list(_alias_notices.get(guild.id, [])))
        if not await _alias_member_cache_ready(guild):
            return
        try:
            premium = await asyncio.to_thread(check_premium_status, guild.id)
        except Exception as e:
            _alias_skip(guild.id, f"premium check failed ({e})")
            return
        if not premium:
            _alias_skip(guild.id, "the server is not on an active plan")
            return
        try:
            scope = await asyncio.to_thread(get_team_member_scope, guild.id)
        except Exception as e:
            _alias_skip(guild.id, f"team scope lookup failed ({e})")
            return
        scope = _alias_scope(guild, scope)
        if scope is None:
            return
        try:
            result = await asyncio.to_thread(
                auto_reconcile_aliases, guild.id, _alias_member_rows(guild),
                scope, scope.get("removals_safe", True))
        except Exception as e:
            print(f"❌ Auto alias sync failed for {guild.id}: {e}")
            return
        if result.get("disabled"):
            _alias_skip(guild.id, result["disabled"])
            return
        if scope.get("removals_safe", True):
            _alias_skip_log.pop(guild.id, None)
        added = result.get("added") or []
        removed = result.get("removed") or []
        renamed = result.get("renamed") or []
        conflicts = result.get("conflicts") or []
        if conflicts:
            print(f"🏷️ Auto alias sync {guild.id}: {len(conflicts)} name "
                  "conflict(s) left; run !alias sync to review")
        if added:
            print(f"🏷️ Auto alias sync {guild.id}: added {len(added)} alias(es)")
        if renamed:
            print(f"🏷️ Auto alias sync {guild.id}: renamed "
                  f"{len(renamed)} alias(es)")
        removed_entries = result.get("removed_entries")
        if removed_entries is None:
            # Older result shape (or a stubbed call): all planned removals count.
            removed_entries = removed if result.get("removed_count") else []

        def _member_ids(entries):
            ids = set()
            for entry in entries or []:
                try:
                    ids.add(int(entry.get("discord_id")))
                except (AttributeError, TypeError, ValueError):
                    continue
            return ids

        planned_ids = _member_ids(removed)
        applied_ids = _member_ids(removed_entries)
        failed_ids = planned_ids - applied_ids
        if notices is None:
            queued = _alias_notices.get(guild.id, [])
            # Keep only notices whose removal was planned but did not apply; the
            # next sweep retries them. Applied removals are announced now, and a
            # stale notice with no matching removal is dropped.
            kept_pending = []
            for notice in pending:
                try:
                    notice_id = int(notice["discord_id"])
                except (KeyError, TypeError, ValueError):
                    notice_id = None
                if notice_id in failed_ids:
                    kept_pending.append(notice)
            queued[:len(pending)] = kept_pending
            if not queued:
                _alias_notices.pop(guild.id, None)
        if not removed_entries and not renamed:
            return
        if removed_entries:
            print(f"🏷️ Auto alias sync {guild.id}: "
                  f"removed {len(removed_entries)} alias(es)")
        for channel_id, lines in _alias_notice_lines(
                guild, removed_entries, pending, scope, renamed).items():
            channel = bot.get_channel(channel_id)
            if channel is None:
                print(f"⚠️ Alias notice channel {channel_id} is not cached; skipped")
                continue
            try:
                for batch in _plain_batches(lines):
                    await channel.send(batch)
            except Exception as e:
                print(f"⚠️ Could not post alias notice in {channel_id}: {e}")


def _schedule_alias_sync(guild, notice=None, delay=ALIAS_EVENT_DELAY) -> None:
    """Queue one coalesced automatic pass for a guild.

    Bulk onboarding fires a role change per player; without this every event
    would run its own pass. Notices are kept and delivered by the single task.
    """
    if notice:
        _alias_notices.setdefault(guild.id, []).append(notice)
    task = _alias_tasks.get(guild.id)
    if task is not None and not task.done():
        return

    async def _runner():
        before = []
        try:
            await asyncio.sleep(delay)
            before = list(_alias_notices.get(guild.id, []))
            await _run_alias_sync(guild)
        except Exception as e:
            print(f"❌ Auto alias task failed for {guild.id}: {e}")
        finally:
            _alias_tasks.pop(guild.id, None)
            # A notice queued while this pass was running must not wait for the
            # next member event or sweep. Notices kept after a failed removal
            # were already queued before the pass; the 120s sweep retries them.
            queued = _alias_notices.get(guild.id) or []
            if any(notice not in before for notice in queued):
                _schedule_alias_sync(guild, delay=1.0)

    try:
        _alias_tasks[guild.id] = asyncio.create_task(_runner())
    except RuntimeError:
        _alias_notices.pop(guild.id, None)


def _clear_alias_guild_state(guild_id: int) -> None:
    """Forget queued work for a guild the bot is no longer in."""
    task = _alias_tasks.pop(guild_id, None)
    if task is not None:
        task.cancel()
    _alias_locks.pop(guild_id, None)
    _alias_notices.pop(guild_id, None)
    _alias_skip_log.pop(guild_id, None)


async def _alias_sync_loop() -> None:
    await bot.wait_until_ready()
    while not bot.is_closed():
        for guild in list(bot.guilds):
            try:
                await asyncio.wait_for(
                    _run_alias_sync(guild), timeout=ALIAS_SYNC_TIMEOUT)
            except asyncio.TimeoutError:
                print(f"⚠️ Auto alias sweep timed out for {guild.id}")
            except Exception as e:
                print(f"❌ Auto alias sweep failed for {guild.id}: {e}")
        await asyncio.sleep(ALIAS_SYNC_SECONDS)


async def reconcile_guild_rows() -> None:
    """Delete rows for servers the bot is no longer a member of.

    A server can disappear while the bot is offline (kicked, deleted), leaving a
    frozen 'guilds' row and stale 'guild_members' access rows behind. The live
    guild list is the only authority; an empty list means Discord has not
    delivered the cache yet, so never treat it as 'every server is gone'.
    """
    if not bot.is_ready() or not bot.guilds:
        return
    try:
        result = await asyncio.to_thread(
            prune_absent_guilds, {guild.id for guild in bot.guilds})
    except Exception as e:
        print(f"❌ Stale-server sweep failed: {e}")
        return
    removed = result.get("guilds_removed") or []
    purged = result.get("members_purged") or []
    if removed:
        print(f"🧹 Removed stale server row(s): {', '.join(str(gid) for gid in removed)}")
    if purged:
        print(f"🧹 Cleared dashboard members for {len(purged)} server(s) the bot left.")


async def _guild_reconcile_loop() -> None:
    await bot.wait_until_ready()
    while not bot.is_closed():
        await asyncio.sleep(GUILD_RECONCILE_SECONDS)
        await reconcile_guild_rows()


async def _member_sync_loop() -> None:
    await bot.wait_until_ready()
    while not bot.is_closed():
        for guild in list(bot.guilds):
            await sync_guild_members(guild)
        await asyncio.sleep(MEMBER_SYNC_SECONDS)


@bot.event
async def on_member_join(member):
    # Queue the alias pass before the dashboard mirror write: the pass reads the
    # live Discord cache, and a slower mirror must not let the 120s sweep remove
    # a fresh join's alias before the event notice/queued pass runs.
    _schedule_alias_sync(member.guild)
    await sync_guild_members(member.guild)


@bot.event
async def on_member_remove(member):
    _schedule_alias_sync(member.guild, {
        "discord_id": member.id,
        "name": getattr(member, "display_name", "") or str(member),
        "kind": "left",
        "role_ids": [getattr(role, "id", None)
                     for role in getattr(member, "roles", []) or []],
    })
    await sync_guild_members(member.guild)


@bot.event
async def on_member_update(before, after):
    roles_changed = before.roles != after.roles
    name_changed = (before.display_name != after.display_name
                    or before.name != after.name)
    before_perms = getattr(before.guild_permissions, "value", None)
    after_perms = getattr(after.guild_permissions, "value", None)
    if before_perms is None and after_perms is None:
        # Lightweight test doubles expose permission flags, not the bitfield.
        before_perms = (
            getattr(before.guild_permissions, "administrator", None),
            getattr(before.guild_permissions, "manage_guild", None),
            getattr(before.guild_permissions, "mention_everyone", None),
        )
        after_perms = (
            getattr(after.guild_permissions, "administrator", None),
            getattr(after.guild_permissions, "manage_guild", None),
            getattr(after.guild_permissions, "mention_everyone", None),
        )
    if not roles_changed and not name_changed and before_perms == after_perms:
        return
    if roles_changed:
        before_ids = {getattr(role, "id", None) for role in before.roles}
        after_ids = {getattr(role, "id", None) for role in after.roles}
        lost = {role_id for role_id in before_ids - after_ids
                if role_id is not None}
        notice = None
        if lost:
            notice = {
                "discord_id": after.id,
                "name": getattr(after, "display_name", "") or str(after),
                "kind": "role",
                "lost_role_ids": sorted(lost),
                "role_ids": sorted(role_id for role_id in after_ids
                                   if role_id is not None),
            }
        _schedule_alias_sync(after.guild, notice)
    elif name_changed:
        # A nickname/username change is the input for automatic alias renames.
        _schedule_alias_sync(after.guild)
    await sync_guild_members(after.guild)


@bot.event
async def on_guild_role_update(before, after):
    # A renamed/deleted role can drop or add staff access; re-check the guild.
    await sync_guild_members(after.guild)


@bot.event
async def on_guild_role_delete(role):
    # If this was a team role, the automatic alias pass must notice (it aborts
    # rather than reading the deleted role as "everyone left the team").
    _schedule_alias_sync(role.guild)


@bot.event
async def on_guild_remove(guild):
    # The bot no longer mirrors this guild, so drop its dashboard membership rows.
    # A stale staff row would otherwise keep RLS write access for a server that
    # removed the bot.
    _clear_alias_guild_state(guild.id)
    try:
        await asyncio.to_thread(replace_guild_members, guild.id, [])
        _member_sigs.pop(guild.id, None)
    except Exception as e:
        print(f"❌ Could not clear dashboard members for guild {guild.id}: {e}")
    # Remove the server row too (premium servers keep theirs, see
    # guild_maintenance.plan_absent_guilds) and any rows left by other lost servers.
    await reconcile_guild_rows()


@bot.event
async def on_ready():
    if getattr(bot, "_ready_once", False):
        return
    bot._ready_once = True
    
    print(f"✅ Logged in as {bot.user} (ID: {bot.user.id})")
    print("🔗 Testing Supabase Connection...")
    
    try:
        await asyncio.to_thread(supabase.table("guilds").select("guild_id").limit(1).execute)
        print("✅ Supabase connection successful!")
    except Exception as e:
        print(f"❌ Supabase connection failed: {e}")
        
    for g in bot.guilds:
        # One bad guild must not abort the backfill for every later guild.
        try:
            await asyncio.to_thread(get_or_create_guild, g.id)
        except Exception as e:
            print(f"❌ Could not initialise guild {g.id}: {e}")
        await sync_guild_members(g, force=True)

    # Role changes made from the dashboard are picked up within one interval.
    bot.loop.create_task(_member_sync_loop())
    # Automatic alias upkeep: member events reconcile immediately; this sweep
    # covers dashboard team-role/roster saves and events missed while offline.
    bot.loop.create_task(_alias_sync_loop())

    # A server that vanished while the bot was offline must not stay in the
    # database forever; sweep once on startup and then on a slow loop.
    await reconcile_guild_rows()
    bot.loop.create_task(_guild_reconcile_loop())

    # Player Pass expiry reminders: one DM per pass, three days before it ends.
    # Started here with the other background work so it runs exactly once and
    # only after the bot is ready; the reminder itself is idempotent in the DB.
    billing = bot.get_cog("BillingManager")
    if billing is not None and not billing.check_pass_expirations.is_running():
        billing.check_pass_expirations.start()

    # Singleton status row for the dashboard's bot panel (best effort, 60s). on_ready can fire
    # again after a reconnect, so only start the writer when no live task exists.
    if bot._heartbeat_task is None or bot._heartbeat_task.done():
        bot._heartbeat_task = bot.loop.create_task(heartbeat_loop(bot, supabase))

    # Owner approval queue: DM the owner about new sensitive actions (30s) and
    # apply accepted ones through the normal code paths (20s). Started once,
    # like the other background loops.
    if getattr(bot, "_approval_tasks", None) is None:
        bot._approval_tasks = [
            bot.loop.create_task(approvals.dispatch_loop(bot)),
            bot.loop.create_task(approvals.apply_loop(bot)),
        ]
    # Buttons in owner DMs sent before this restart must keep working; only a
    # persistent view (custom_ids + no timeout) is dispatched by discord.py.
    try:
        await approvals.register_persistent_views(bot)
    except Exception as e:
        print(f"❌ Could not register approval buttons: {e}")

    print("🚀 Bot is ready.")

@bot.event
async def on_guild_join(guild):
    try:
        await asyncio.to_thread(get_or_create_guild, guild.id)
    except Exception as e:
        print(f"❌ Could not initialise guild {guild.id}: {e}")
    await sync_guild_members(guild, force=True)
    _schedule_alias_sync(guild)


@bot.event
async def on_guild_update(before, after):
    # Rename or new icon: refresh the cached display fields the dashboard renders.
    await sync_guild_display(after)


@bot.event
async def on_command_error(ctx, error):
    if isinstance(error, commands.CommandNotFound):
        return
    if isinstance(error, commands.NoPrivateMessage):
        return await ctx.send(
            "❌ That command works in a server. In a DM I can do `!island status`, "
            f"`!maze status` and `!pass` — or open your dashboard:\n{player_url('/player')}"
        )
    if isinstance(error, commands.CheckFailure):
        return # The check itself already sends a message
    if isinstance(error, commands.UserInputError):
        # Bad arguments, unknown members, missing required arguments, ...
        return await ctx.send(f"❌ {error}")

    print(f"❌ Command Error in {ctx.command}: {error}")
    traceback.print_exception(type(error), error, error.__traceback__)
    try:
        await ctx.send("❌ Something went wrong while running that command. The bot owner has the details.")
    except discord.HTTPException:
        pass

@bot.check
async def premium_gate(ctx):
    # Bypass all checks for the Developer
    if ctx.author.id in DEVELOPER_IDS:
        return True

    # Help and the read-only setup checklist must stay reachable when a trial
    # expires so people can find support or see what needs fixing. That includes
    # the per-cog help pages (`!war help`, `!maze help`).
    if ctx.command is not None:
        name = ctx.command.name
        if name in ("help", "pass", "setup"):
            return True
        if name in ("war", "maze"):
            parts = (getattr(ctx.message, "content", "") or "").split()
            if len(parts) > 1 and parts[1].lower() == "help":
                return True

    if ctx.guild is None:
        # Let the command's own guild-only check raise NoPrivateMessage, which
        # is answered in on_command_error (global checks run before those).
        return True

    # `!island status` is a player command: a Player Pass holder does not need a
    # paid server plan to check their own alerts, so it bypasses the guild gate.
    if ctx.command is not None and getattr(ctx.command, "qualified_name", None) == "island":
        return True

    try:
        ok = await asyncio.to_thread(check_premium_status, ctx.guild.id)
    except Exception as e:
        # A database outage must not kill the command silently: discord.py only
        # routes CommandError to on_command_error.
        print(f"❌ Premium check failed for {ctx.guild.id}: {e}")
        try:
            await ctx.send("❌ I couldn't check this server's subscription right now. Please try again in a minute.")
        except discord.HTTPException:
            pass
        return False
    if not ok:
        base = os.getenv("DASHBOARD_URL", "").rstrip("/")
        link = f"{base}/dashboard/{ctx.guild.id}/billing" if base else "the dashboard"
        await ctx.send(
            "🔒 Commands are locked: this server's free trial has ended (or the server is "
            f"blocked). Upgrade to unlock the bot: {link}")
    return ok

@bot.command(name="force")
@commands.guild_only()
async def force_command(ctx, action: str = None, tier: str = None):
    if ctx.author.id not in DEVELOPER_IDS:
        return await ctx.send("❌ You do not have permission to run this developer command.")

    if action and action.lower() == "premium":
        chosen = PLAN_TIERS.get((tier or "elite").strip().lower())
        if not chosen:
            return await ctx.send("Usage: `!force premium [starter|pro|elite]`")
        plan_id, max_teams, days = chosen
        try:
            # The developer bypass never ran get_or_create_guild; make sure the
            # row exists or the update silently matches nothing.
            await asyncio.to_thread(get_or_create_guild, ctx.guild.id)
            ends_at = datetime.now(timezone.utc) + timedelta(days=days)
            payload = {
                "premium_status": "premium",
                # Paid grants always expire; a lifetime grant stays a manual SQL choice.
                "premium_ends_at": ends_at.isoformat(),
                "plan": plan_id,
                "max_teams": max_teams,
                "last_renewal_ping": 0,
            }
            try:
                res = await asyncio.to_thread(
                    supabase.table("guilds").update(payload).eq("guild_id", ctx.guild.id).execute
                )
            except Exception:
                # Dashboard/bot can be deployed before the 2026-12 migration adds `plan`.
                legacy_payload = {key: value for key, value in payload.items() if key != "plan"}
                res = await asyncio.to_thread(
                    supabase.table("guilds").update(legacy_payload).eq("guild_id", ctx.guild.id).execute
                )
            if not res.data:
                return await ctx.send("❌ Could not upgrade this server (no guild row).")
            await ctx.send(
                f"✅ **Server force-upgraded to {plan_id.replace('_', ' ').title()}** "
                f"until {ends_at.date().isoformat()}. You can now use all commands."
            )
        except Exception as e:
            await ctx.send(f"❌ Error: {e}")
    else:
        await ctx.send("Usage: `!force premium [starter|pro|elite]`")

if __name__ == "__main__":
    bot.run(TOKEN)
