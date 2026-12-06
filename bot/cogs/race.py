"""Race (DYP-first) tracker cog.

Revived from the pre-0f8eaf8 race feature for the v1 local preview. The bot
cannot read the game: staff advance nodes and set the worksheet tasks, players
say "!dyp done", and a 60 s loop nudges awake, not-ignored players until the
node target is reached. No OCR, no CSV, no new dependencies.

Premium gate: every command and every tick calls check_premium_status. A locked
server gets one short reply and the loop writes nothing.
"""

import asyncio
import json
import math
import re
from datetime import datetime, timedelta, timezone

import discord
from discord.ext import commands, tasks

from database import (
    supabase,
    check_premium_status,
    feature_denied,
    has_feature,
    is_staff_member,
    is_team_staff,
    get_team_by_channel,
    get_team_players,
    get_team_role_id,
)
from node_sheet import bundled_sheet, normalise_node

NODES_PER_LAP = 5
DYP_PING_LIMIT = 8
MAX_PINGS_PER_NODE = 2
# A dashboard "ping this player" request older than this is dropped, never fired late.
PING_REQUEST_MAX_AGE_SECONDS = 30 * 60
PING_LOOP_SECONDS = 60

TIMEZONE_ROLE_RE = re.compile(
    r"(?:UTC|GMT)\s*([+-])\s*(\d{1,2})(?::?(\d{2}))?", re.IGNORECASE)
PLAIN_UTC_RE = re.compile(r"^(?:UTC|GMT)$", re.IGNORECASE)
AMOUNT_RE = re.compile(r"([\d][\d.,]*)\s*([KMB](?![A-Za-z]))?", re.IGNORECASE)
NUMBER_UNITS = {"K": 1_000, "M": 1_000_000, "B": 1_000_000_000}
IGNORE_RE = re.compile(r"^\s*(\d+)\s*([mhd])\s*$", re.IGNORECASE)
IGNORE_UNITS = {"m": 60, "h": 3_600, "d": 86_400}

_DEFAULTS = {
    "team_id": None,
    "is_active": False,
    "lap": 0,
    "node": 0,
    "node_started_at": None,
    "sheet_name": None,
    "ofa_task": None,
    "ofa_target": None,
    "ofa_holder_id": None,
    "ofa_done": False,
    "dyp_task": None,
    "dyp_target": 0,
    "dyp_progress": 0,
    "dyp_contributors": [],
    "je_task": None,
    "je_target": None,
    "je_progress": "0",
    "je_done": False,
    "ping_enabled": True,
    "ping_interval_minutes": 60,
    "quiet_start_hour": 8,
    "quiet_end_hour": 23,
    "ping_ofa": False,
    "ping_je": False,
    "timezone_roles": {},
    "ping_requested_at": None,
}


# --------------------------------------------------------------------- helpers


def state_value(state, key):
    """One race_state field with its v1 default when NULL/missing."""
    value = (state or {}).get(key)
    if value is None:
        return _DEFAULTS.get(key)
    return value


def node_key(lap, node):
    """The canonical node key, e.g. 3.2."""
    return f"{int(lap)}.{int(node)}"


def next_node(lap, node):
    """Next node: 5 nodes per lap, node 1..5; 5.5 -> 6.1; 0.0 -> 1.1."""
    lap, node = int(lap), int(node)
    if node == 0:
        return {"lap": lap + 1, "node": 1}
    node += 1
    if node > NODES_PER_LAP:
        return {"lap": lap + 1, "node": 1}
    return {"lap": lap, "node": node}


def parse_node_ref(text):
    """2.3 -> (2, 3); None when it is not a valid lap.node."""
    match = re.fullmatch(r"\s*(\d+)\s*[.,]\s*(\d+)\s*", str(text or ""))
    if not match:
        return None
    lap, node = int(match.group(1)), int(match.group(2))
    if node < 1 or node > NODES_PER_LAP:
        return None
    return lap, node


def _parse_number(raw):
    """20,000 -> 20000.0, 1.5 -> 1.5, 1,5 -> 1.5."""
    if raw is None:
        return None
    text = str(raw).strip()
    if not text:
        return None
    if "," in text and "." in text:
        text = text.replace(",", "")
    elif "," in text:
        parts = text.split(",")
        text = "".join(parts) if all(len(p) == 3 for p in parts[1:]) else text.replace(",", ".")
    try:
        value = float(text)
    except ValueError:
        return None
    if not math.isfinite(value) or abs(value) > 1e15:
        return None
    return value


def parse_sheet_target(text):
    """Leading number in a DYP worksheet line -> integer target.

    "15 breed" -> 15, "1.5K members" -> 1500, "20,000 food" -> 20000.
    Returns None when there is no number.
    """
    if text is None:
        return None
    match = AMOUNT_RE.search(str(text))
    if not match:
        return None
    value = _parse_number(match.group(1))
    if value is None:
        return None
    return int(value * NUMBER_UNITS.get((match.group(2) or "").upper(), 1))


def parse_timezone_offset(name):
    """Discord role name -> UTC offset in minutes; None when unknown.

    "UTC+5:30" -> 330, "GMT-3" -> -180, "UTC" -> 0.
    """
    text = str(name or "").strip()
    if not text:
        return None
    if PLAIN_UTC_RE.fullmatch(text):
        return 0
    match = TIMEZONE_ROLE_RE.search(text)
    if not match:
        return None
    hours = int(match.group(2))
    minutes = int(match.group(3) or 0)
    if hours > 14 or minutes > 59:
        return None
    offset = hours * 60 + minutes
    return -offset if match.group(1) == "-" else offset


def member_timezone_offset(member, overrides=None):
    """A member's UTC offset: race_state map first, then UTC/GMT role names."""
    overrides = overrides or {}
    roles = list(getattr(member, "roles", None) or [])
    for role in roles:
        role_id = getattr(role, "id", None)
        for key in (str(role_id), role_id):
            if key in overrides:
                try:
                    return int(overrides[key])
                except (TypeError, ValueError):
                    break
    for role in roles:
        offset = parse_timezone_offset(getattr(role, "name", ""))
        if offset is not None:
            return offset
    return None


def local_hour(utc_offset_minutes, at=None):
    """Player's local hour (0-23) for a UTC offset in minutes."""
    at = at or datetime.now(timezone.utc)
    if at.tzinfo is None:
        at = at.replace(tzinfo=timezone.utc)
    utc = at.astimezone(timezone.utc)
    minutes = utc.hour * 60 + utc.minute + int(utc_offset_minutes)
    return (minutes // 60) % 24


def is_awake(hour, start, end):
    """Awake window, wrap-around aware (22 -> 6 keeps 23:00 awake)."""
    hour, start, end = int(hour) % 24, int(start) % 24, int(end) % 24
    if start == end:
        return True
    if start < end:
        return start <= hour < end
    return hour >= start or hour < end


def is_player_awake(offset, start, end, at=None):
    """Unknown timezone => always eligible (the player uses !ignore to mute)."""
    if offset is None:
        return True
    return is_awake(local_hour(offset, at), start, end)


def quiet_window_label(start, end):
    return f"{int(start) % 24:02d}:00\u2013{int(end) % 24:02d}:00"


def parse_ignore_duration(text):
    """30m / 90m / 2h / 3h / 1d -> seconds; None if invalid."""
    match = IGNORE_RE.fullmatch(str(text or ""))
    if not match:
        return None
    amount = int(match.group(1))
    if amount <= 0:
        return None
    return amount * IGNORE_UNITS[match.group(2).lower()]


def ignore_label(seconds):
    seconds = int(seconds)
    if seconds % IGNORE_UNITS["d"] == 0:
        return f"{seconds // IGNORE_UNITS['d']}d"
    if seconds % IGNORE_UNITS["h"] == 0:
        return f"{seconds // IGNORE_UNITS['h']}h"
    return f"{seconds // IGNORE_UNITS['m']}m"


def parse_timestamp(value):
    """Supabase timestamptz / datetime -> aware UTC datetime (None if invalid)."""
    if not value:
        return None
    if isinstance(value, datetime):
        moment = value
    else:
        try:
            moment = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        except (TypeError, ValueError):
            return None
    return moment if moment.tzinfo else moment.replace(tzinfo=timezone.utc)


def _now_iso():
    return datetime.now(timezone.utc).isoformat()


def pending_player_ids(players, contributors=()):
    """Roster ids that are not DYP contributors (unknown ids kept)."""
    contributors = {int(x) for x in contributors or ()}
    pending = []
    for entry in players or ():
        discord_id = int(entry[0]) if isinstance(entry, (tuple, list)) else int(entry)
        if discord_id not in contributors:
            pending.append(discord_id)
    return pending


def select_candidates(players, *, contributors=(), ignored=(), ping_rows=None,
                      quiet_start=8, quiet_end=23, now=None,
                      limit=DYP_PING_LIMIT, max_pings=MAX_PINGS_PER_NODE,
                      cooldown_minutes=0):
    """Pick who to ping: awake, not ignored/done, never-pinged first then oldest.

    players is an iterable of ids or (discord_id, utc_offset_minutes) pairs.
    ping_rows maps discord_id -> race_ping_state row for this node.
    cooldown_minutes also skips players pinged inside the current wave interval;
    force pings pass 0 to ignore it.
    """
    now = now or datetime.now(timezone.utc)
    contributors = {int(x) for x in contributors or ()}
    ignored = {int(x) for x in ignored or ()}
    rows = ping_rows or {}
    cooldown = max(0.0, float(cooldown_minutes or 0)) * 60
    ordered = []
    for entry in players or ():
        if isinstance(entry, (tuple, list)):
            discord_id, offset = int(entry[0]), entry[1]
        else:
            discord_id, offset = int(entry), None
        if discord_id in contributors or discord_id in ignored:
            continue
        row = rows.get(discord_id) or rows.get(str(discord_id))
        if row is not None and int(row.get("ping_count") or 0) >= max_pings:
            continue
        if not is_player_awake(offset, quiet_start, quiet_end, now):
            continue
        last = parse_timestamp((row or {}).get("last_ping_at"))
        if last is not None and cooldown and (now - last).total_seconds() < cooldown:
            continue
        ordered.append((0 if row is None else 1,
                        last.timestamp() if last else 0.0, discord_id))
    ordered.sort()
    return [discord_id for _never, _last, discord_id in ordered[:max(0, int(limit))]]


def dyp_ping_content(state, mentions):
    """The exact v1 DYP ping line."""
    task = state_value(state, "dyp_task") or "DYP task"
    target = int(state_value(state, "dyp_target") or 0)
    progress = int(state_value(state, "dyp_progress") or 0)
    body = f"DYP \u2014 {task} \u00b7 {progress}/{target}."
    who = " ".join(mentions or ())
    if who:
        body += f" {who}"
    return f"{body} reply !dyp done when your part is done."


def ofa_ping_content(state, mention):
    task = state_value(state, "ofa_task") or state_value(state, "ofa_target") or "OFA"
    target = state_value(state, "ofa_target")
    text = task if not target or str(target) == str(task) else f"{task} \u00b7 {target}"
    return f"OFA \u2014 {text}. {mention} reply !ofa done when it is done."


def je_ping_content(state, mentions):
    task = state_value(state, "je_task") or state_value(state, "je_target") or "JE"
    target = state_value(state, "je_target")
    progress = state_value(state, "je_progress") or "0"
    text = task if not target or str(target) == str(task) else f"{task} \u00b7 {target}"
    who = " ".join(mentions or ())
    body = f"JE \u2014 {text} \u00b7 {progress} done."
    if who:
        body += f" {who}"
    return f"{body} please help finish the joint effort."


# ------------------------------------------------------------------ DB helpers


async def get_race_state(guild_id, channel_id):
    """One channel's race_state row (guild-scoped read)."""
    try:
        res = await asyncio.to_thread(
            lambda: supabase.table("race_state").select("*")
            .eq("guild_id", int(guild_id)).eq("channel_id", int(channel_id))
            .limit(1).execute())
    except Exception as e:
        print(f"Race state lookup failed for {channel_id}: {e}")
        return None
    return res.data[0] if res.data else None


async def list_active_race_states():
    try:
        res = await asyncio.to_thread(
            lambda: supabase.table("race_state").select("*")
            .eq("is_active", True).execute())
    except Exception as e:
        print(f"Race state scan failed: {e}")
        return []
    return res.data or []


async def save_race_state(guild_id, channel_id, patch):
    """Upsert one channel's race_state row (partial patch is enough)."""
    def _write():
        payload = dict(patch)
        payload["guild_id"] = int(guild_id)
        payload["channel_id"] = int(channel_id)
        payload.setdefault("updated_at", _now_iso())
        return supabase.table("race_state").upsert(
            payload, on_conflict="channel_id").execute()
    return await asyncio.to_thread(_write)


async def get_race_sheet(guild_id, name):
    if not name:
        return None
    try:
        res = await asyncio.to_thread(
            lambda: supabase.table("race_sheets").select("*")
            .eq("guild_id", int(guild_id)).eq("name", name).limit(1).execute())
    except Exception as e:
        print(f"Race sheet lookup failed for {name}: {e}")
        return None
    return res.data[0] if res.data else None


async def list_race_ignores(guild_id):
    try:
        res = await asyncio.to_thread(
            lambda: supabase.table("race_ignores").select("*")
            .eq("guild_id", int(guild_id)).execute())
    except Exception as e:
        print(f"Race ignore lookup failed: {e}")
        return []
    return res.data or []


async def list_race_ping_state(channel_id):
    try:
        res = await asyncio.to_thread(
            lambda: supabase.table("race_ping_state").select("*")
            .eq("channel_id", int(channel_id)).execute())
    except Exception as e:
        print(f"Race ping state lookup failed for {channel_id}: {e}")
        return []
    return res.data or []


async def record_race_pings(guild_id, channel_id, node_key_, discord_ids,
                            existing_by_id=None, now=None):
    """Upsert one race_ping_state row per pinged player (cap accounting)."""
    now = now or datetime.now(timezone.utc)
    existing_by_id = existing_by_id or {}
    stamp = now.isoformat()

    def _write():
        for discord_id in discord_ids:
            row = existing_by_id.get(int(discord_id)) or {}
            count = int(row.get("ping_count") or 0) + 1
            supabase.table("race_ping_state").upsert({
                "guild_id": int(guild_id),
                "channel_id": int(channel_id),
                "discord_id": int(discord_id),
                "node_key": str(node_key_),
                "last_ping_at": stamp,
                "ping_count": count,
            }, on_conflict="channel_id,discord_id,node_key").execute()
    await asyncio.to_thread(_write)


def get_race_team(guild_id, channel_id, team_id=None):
    """The teams row behind a race state.

    Resolution order: the state's ``team_id``, the team's race channel
    (``teams.race_channel_id``), then the team's war channel
    (``teams.war_channel_id``). Returns None when no team owns this race.
    """
    guild_id = int(guild_id)

    def _lookup(column, value):
        return (supabase.table("teams").select("*").eq("guild_id", guild_id)
                .eq(column, int(value)).limit(1).execute())

    if team_id is not None:
        try:
            res = _lookup("id", team_id)
            if res.data:
                return res.data[0]
        except Exception as e:
            print(f"Race team lookup by id failed: {e}")
    for column in ("race_channel_id", "war_channel_id"):
        try:
            res = _lookup(column, channel_id)
        except Exception as e:
            print(f"Race team lookup by {column} failed: {e}")
            continue
        if res.data:
            return res.data[0]
    return None


def channel_matches_guild(channel, guild_id):
    """True when the resolved channel really belongs to the guild we act for.

    A staff write can name any channel id (RLS only checks the row's guild_id), so the
    tick must never post into another server's channel just because the bot is in both.
    """
    channel_guild = getattr(channel, "guild", None)
    if channel_guild is None:
        return False
    try:
        return int(channel_guild.id) == int(guild_id)
    except (TypeError, ValueError, AttributeError):
        return False


def queued_for_guild(rows, guild_id):
    """Filter queued ping rows to this guild (defence in depth for race_pings)."""
    out = []
    for row in rows or ():
        try:
            row_guild = row.get("guild_id")
        except AttributeError:
            continue
        if row_guild is None:
            out.append(row)
            continue
        try:
            if int(row_guild) == int(guild_id):
                out.append(row)
        except (TypeError, ValueError):
            continue
    return out


def is_stale_ping_request(row, now, max_age_seconds=PING_REQUEST_MAX_AGE_SECONDS):
    """A queued staff ping older than the max age is dropped instead of fired late.

    A race that is paused for hours (or a row written before the bot restarted) must
    not surprise a player with a ping days later.
    """
    created = parse_timestamp(row.get("created_at"))
    if created is None:
        return False
    try:
        return (now - created).total_seconds() > max_age_seconds
    except TypeError:
        return False


async def list_race_pings(channel_id):
    """Staff-requested pings queued for one race channel (oldest first)."""
    try:
        res = await asyncio.to_thread(
            lambda: supabase.table("race_pings").select("*")
            .eq("channel_id", int(channel_id)).execute())
    except Exception as e:
        print(f"Race ping queue lookup failed for {channel_id}: {e}")
        return []
    rows = list(res.data or [])
    if rows and all(row.get("created_at") for row in rows):
        rows.sort(key=lambda row: str(row.get("created_at")))
    return rows


async def delete_race_pings(row_ids):
    """Forget queued rows that were handled or must not be pinged."""
    ids = [row_id for row_id in row_ids or () if row_id is not None]
    if not ids:
        return

    def _delete():
        for row_id in ids:
            try:
                supabase.table("race_pings").delete().eq("id", row_id).execute()
            except Exception as e:
                print(f"Race ping queue delete failed for {row_id}: {e}")

    await asyncio.to_thread(_delete)


# ------------------------------------------------------------- activity feed

FEED_COMMAND_MAX = 200
FEED_REPLY_MAX = 400


def _feed_text(value, limit):
    """One line of feed text: whitespace (newlines included) collapsed and capped."""
    return " ".join(str(value or "").split())[:max(0, int(limit))]


def typed_command(ctx):
    """The message the player typed, bot prefix stripped (capped for the feed)."""
    content = str(getattr(getattr(ctx, "message", None), "content", "") or "").strip()
    prefix = getattr(ctx, "prefix", None)
    if prefix and content.startswith(prefix):
        content = content[len(prefix):]
    elif content.startswith("!"):
        content = content[1:]
    return _feed_text(content, FEED_COMMAND_MAX)


async def log_race_event(ctx, *, command=None, reply=None):
    """Append one human-facing race command to the dashboard feed.

    Best effort by design: a missing race_events table (SQL not applied yet) or a
    network error must never break the command that is being answered.
    """
    guild = getattr(ctx, "guild", None)
    channel = getattr(ctx, "channel", None)
    if guild is None or channel is None:
        return
    author = getattr(ctx, "author", None)
    try:
        discord_id = int(getattr(author, "id", 0) or 0) or None
    except (TypeError, ValueError):
        discord_id = None
    player_name = _feed_text(
        getattr(author, "display_name", None) or author or "Unknown", FEED_COMMAND_MAX)
    payload = {
        "guild_id": int(guild.id),
        "channel_id": int(channel.id),
        "discord_id": discord_id,
        "player_name": player_name or "Unknown",
        "command": _feed_text(
            command if command is not None else typed_command(ctx), FEED_COMMAND_MAX),
        "reply": _feed_text(reply, FEED_REPLY_MAX) or None,
    }
    try:
        await asyncio.to_thread(
            lambda: supabase.table("race_events").insert(payload).execute())
    except Exception as e:
        print(f"Race feed log failed: {e}")


# ------------------------------------------------------------------- the cog


class RaceTracker(commands.Cog):
    def __init__(self, bot):
        self.bot = bot
        self._announced = set()
        self._warned = set()

    async def cog_load(self):
        self.ping_loop.start()

    def cog_unload(self):
        self.ping_loop.cancel()

    @tasks.loop(seconds=PING_LOOP_SECONDS)
    async def ping_loop(self):
        try:
            await self.tick()
        except asyncio.CancelledError:
            raise
        except Exception as e:
            print(f"Race ping loop error: {e}")

    @ping_loop.before_loop
    async def _before_ping_loop(self):
        await self.bot.wait_until_ready()

    def _warn_once(self, key, message):
        if key in self._warned:
            return
        self._warned.add(key)
        print(message)

    # -------------------------------------------------------------- premium

    async def _premium_ok(self, guild_id):
        try:
            return bool(await asyncio.to_thread(check_premium_status, int(guild_id)))
        except Exception as e:
            print(f"Race premium check failed for {guild_id}: {e}")
            return False

    async def _gate(self, ctx, *, staff=False):
        """Premium on every command, then the staff check when required."""
        guild = getattr(ctx, "guild", None)
        if guild is None:
            await ctx.send("\u274c Race commands only work inside a server.")
            return False
        if not await self._premium_ok(guild.id):
            await ctx.send("\U0001f512 Race is a premium feature.")
            return False
        if staff:
            try:
                allowed = await is_team_staff(ctx.author, ctx.channel.id, "race")
            except Exception:
                allowed = False
            if not allowed:
                await ctx.send(feature_denied("race"))
                return False
        return True

    async def _state(self, ctx):
        return await get_race_state(ctx.guild.id, ctx.channel.id)

    async def _say(self, ctx, text, *, feed=False):
        """Send one command reply; ``feed=True`` also logs it to the dashboard feed."""
        await ctx.send(text)
        if feed:
            await log_race_event(ctx, command=typed_command(ctx), reply=text)

    # ----------------------------------------------------------------- status

    async def _status_embed(self, guild, channel, state):
        lap = int(state_value(state, "lap") or 0)
        node = int(state_value(state, "node") or 0)
        active = bool(state_value(state, "is_active"))
        embed = discord.Embed(
            title=f"\U0001f3c1 Race \u2014 lap {lap} \u00b7 node {node}",
            description="Active" if active else "Paused",
            colour=discord.Colour.green() if active else discord.Colour.greyple(),
        )
        ofa = state_value(state, "ofa_task") or state_value(state, "ofa_target") or "\u2014"
        embed.add_field(
            name="OFA",
            value=f"{ofa}\nDone: {'yes' if state_value(state, 'ofa_done') else 'no'}",
            inline=True)
        embed.add_field(
            name="DYP",
            value=(f"{state_value(state, 'dyp_task') or '\u2014'}\n"
                   f"{int(state_value(state, 'dyp_progress') or 0)}/"
                   f"{int(state_value(state, 'dyp_target') or 0)}"),
            inline=True)
        je = state_value(state, "je_task") or state_value(state, "je_target") or "\u2014"
        embed.add_field(
            name="JE",
            value=(f"{je}\n{state_value(state, 'je_progress') or '0'} done"
                   f"{' (complete)' if state_value(state, 'je_done') else ''}"),
            inline=True)
        try:
            roster = await self._channel_roster(guild, channel.id, state)
        except Exception:
            roster = set()
        pending = pending_player_ids(sorted(roster),
                                     state_value(state, "dyp_contributors") or [])
        mentions = []
        for discord_id in pending[:20]:
            member = guild.get_member(discord_id)
            if member is not None:
                mentions.append(member.mention)
        embed.add_field(
            name=f"DYP pending ({len(pending)})",
            value=" ".join(mentions) or "\u2014",
            inline=False)
        if state_value(state, "ping_enabled"):
            ping_line = (
                f"on \u2014 every {int(state_value(state, 'ping_interval_minutes') or 60)} min "
                f"\u00b7 awake {quiet_window_label(state_value(state, 'quiet_start_hour'), state_value(state, 'quiet_end_hour'))}")
            if state_value(state, "ping_ofa"):
                ping_line += " \u00b7 OFA"
            if state_value(state, "ping_je"):
                ping_line += " \u00b7 JE"
        else:
            ping_line = "off"
        embed.add_field(name="Pings", value=ping_line, inline=False)
        embed.add_field(
            name="Sheet",
            value=state_value(state, "sheet_name") or "bundled fallback",
            inline=True)
        embed.set_footer(text="Players: reply !dyp done \u00b7 !ignore 90m to mute")
        return embed

    async def show_status(self, ctx):
        state = await self._state(ctx)
        if not state:
            return await ctx.send(
                "\u2139\ufe0f No race is set up in this channel yet. "
                "Staff can start it with !race newnode.")
        embed = await self._status_embed(ctx.guild, ctx.channel, state)
        await ctx.send(embed=embed, allowed_mentions=discord.AllowedMentions.none())

    # ------------------------------------------------------------ roster/pings

    @staticmethod
    def _role_member_ids(guild, role_id):
        """Ids of the members holding one guild role (empty when it is gone)."""
        try:
            role = guild.get_role(int(role_id)) if role_id else None
        except (TypeError, ValueError):
            role = None
        if role is None:
            return set()
        members = getattr(role, "members", None)
        if members:
            return {int(m.id) for m in members}
        return {int(m.id) for m in getattr(guild, "members", None) or ()
                if role in (getattr(m, "roles", None) or [])}

    async def _channel_roster(self, guild, channel_id, state):
        """Team players UNION the race role; falls back to the war channel/role."""
        guild_id = int(guild.id)
        team = await asyncio.to_thread(get_race_team, guild_id, int(channel_id),
                                       state_value(state, "team_id"))
        ids = set()
        role_id = None
        if team is not None:
            team_id = team.get("id")
            if team_id is not None:
                ids = await asyncio.to_thread(get_team_players, guild_id, int(team_id))
            role_id = team.get("race_role_id") or team.get("team_role_id")
        else:
            # Legacy fallback: the war channel's team, else its team role.
            team = await asyncio.to_thread(get_team_by_channel, guild_id, int(channel_id))
            if team is not None:
                team_id = team.get("id")
                if team_id is not None:
                    ids = await asyncio.to_thread(
                        get_team_players, guild_id, int(team_id))
                role_id = team.get("team_role_id")
            else:
                role_id = await asyncio.to_thread(
                    get_team_role_id, guild_id, int(channel_id))
        return {int(x) for x in (set(ids) | self._role_member_ids(guild, role_id)) or ()}

    def _players_with_offsets(self, guild, roster, overrides):
        players = []
        for discord_id in sorted(roster):
            member = guild.get_member(discord_id)
            if member is None or getattr(member, "bot", False):
                continue
            players.append((discord_id, member_timezone_offset(member, overrides)))
        return players

    async def _ignored_ids(self, guild_id, now):
        rows = await list_race_ignores(guild_id)
        ignored = set()
        for row in rows:
            until = parse_timestamp(row.get("until"))
            if until is not None and until > now:
                try:
                    ignored.add(int(row.get("discord_id")))
                except (TypeError, ValueError):
                    continue
        return ignored

    @staticmethod
    def _rows_by_id(rows):
        by_id = {}
        for row in rows or ():
            try:
                by_id[int(row.get("discord_id"))] = row
            except (TypeError, ValueError):
                continue
        return by_id

    @staticmethod
    def _latest_ping(rows):
        moments = [parse_timestamp(row.get("last_ping_at")) for row in rows or ()]
        moments = [moment for moment in moments if moment is not None]
        return max(moments) if moments else None

    async def _interval_due(self, rows, state, now):
        last = self._latest_ping(rows)
        if last is None:
            return True
        interval = max(1, int(state_value(state, "ping_interval_minutes") or 60))
        return (now - last).total_seconds() >= interval * 60

    async def _dyp_ping(self, guild, channel, state, *, force=False, now=None):
        """Send one DYP ping; returns the pinged ids."""
        now = now or datetime.now(timezone.utc)
        target = int(state_value(state, "dyp_target") or 0)
        progress = int(state_value(state, "dyp_progress") or 0)
        if target <= 0 or progress >= target:
            return []
        key = node_key(state_value(state, "lap"), state_value(state, "node"))
        rows = await list_race_ping_state(channel.id)
        relevant = [row for row in rows if str(row.get("node_key")) == key]
        if not force and not await self._interval_due(relevant, state, now):
            return []
        roster = await self._channel_roster(guild, channel.id, state)
        if not roster:
            return []
        players = self._players_with_offsets(
            guild, roster, state_value(state, "timezone_roles") or {})
        picks = select_candidates(
            players,
            contributors=state_value(state, "dyp_contributors") or [],
            ignored=await self._ignored_ids(guild.id, now),
            ping_rows=self._rows_by_id(relevant),
            quiet_start=state_value(state, "quiet_start_hour"),
            quiet_end=state_value(state, "quiet_end_hour"),
            now=now,
            limit=min(target - progress, DYP_PING_LIMIT),
            cooldown_minutes=(0 if force else
                              int(state_value(state, "ping_interval_minutes") or 60)),
        )
        mentions = []
        for discord_id in picks:
            member = guild.get_member(discord_id)
            if member is not None:
                mentions.append(member.mention)
        if not mentions:
            return []
        content = dyp_ping_content(state, mentions)
        await channel.send(
            content=content,
            allowed_mentions=discord.AllowedMentions(users=True))
        await record_race_pings(guild.id, channel.id, key, picks,
                                self._rows_by_id(relevant), now)
        return picks

    async def _ofa_ping(self, guild, channel, state, *, force=False, now=None):
        if not state_value(state, "ping_ofa") or state_value(state, "ofa_done"):
            return []
        holder = state_value(state, "ofa_holder_id")
        member = guild.get_member(int(holder)) if holder else None
        if member is None:
            return []
        now = now or datetime.now(timezone.utc)
        key = f"{node_key(state_value(state, 'lap'), state_value(state, 'node'))}:ofa"
        relevant = [row for row in await list_race_ping_state(channel.id)
                    if str(row.get("node_key")) == key]
        if not force and not await self._interval_due(relevant, state, now):
            return []
        await channel.send(
            content=ofa_ping_content(state, member.mention),
            allowed_mentions=discord.AllowedMentions(users=True))
        await record_race_pings(guild.id, channel.id, key, [member.id],
                                self._rows_by_id(relevant), now)
        return [member.id]

    async def _je_ping(self, guild, channel, state, *, force=False, now=None):
        if not state_value(state, "ping_je") or state_value(state, "je_done"):
            return []
        now = now or datetime.now(timezone.utc)
        key = f"{node_key(state_value(state, 'lap'), state_value(state, 'node'))}:je"
        relevant = [row for row in await list_race_ping_state(channel.id)
                    if str(row.get("node_key")) == key]
        if not force and not await self._interval_due(relevant, state, now):
            return []
        roster = await self._channel_roster(guild, channel.id, state)
        if not roster:
            return []
        players = self._players_with_offsets(
            guild, roster, state_value(state, "timezone_roles") or {})
        picks = select_candidates(
            players,
            ignored=await self._ignored_ids(guild.id, now),
            ping_rows=self._rows_by_id(relevant),
            quiet_start=state_value(state, "quiet_start_hour"),
            quiet_end=state_value(state, "quiet_end_hour"),
            now=now,
            limit=DYP_PING_LIMIT,
            cooldown_minutes=(0 if force else
                              int(state_value(state, "ping_interval_minutes") or 60)),
        )
        mentions = []
        for discord_id in picks:
            member = guild.get_member(discord_id)
            if member is not None:
                mentions.append(member.mention)
        if not mentions:
            return []
        await channel.send(
            content=je_ping_content(state, mentions),
            allowed_mentions=discord.AllowedMentions(users=True))
        await record_race_pings(guild.id, channel.id, key, picks,
                                self._rows_by_id(relevant), now)
        return picks

    async def _drain_race_pings(self, guild, channel, state, now):
        """Send the staff-requested DYP pings queued for this channel.

        A staff click is explicit: it bypasses quiet hours, the ignore list and
        the wave interval. Rows that can no longer fire (target reached, player
        already counted, member gone or a bot) are dropped without a ping.
        """
        queued = queued_for_guild(await list_race_pings(channel.id), guild.id)
        if not queued:
            return []
        target = int(state_value(state, "dyp_target") or 0)
        progress = int(state_value(state, "dyp_progress") or 0)
        contributors = {int(x) for x in state_value(state, "dyp_contributors") or []}
        key = node_key(state_value(state, "lap"), state_value(state, "node"))
        existing = self._rows_by_id(
            [row for row in await list_race_ping_state(channel.id)
             if str(row.get("node_key")) == key])
        handled = []
        pinged = []
        for row in queued:
            row_id = row.get("id")
            if is_stale_ping_request(row, now):
                handled.append(row_id)
                continue
            try:
                discord_id = int(row.get("discord_id"))
            except (TypeError, ValueError):
                handled.append(row_id)
                continue
            if (target > 0 and progress >= target) or discord_id in contributors:
                handled.append(row_id)
                continue
            member = guild.get_member(discord_id)
            if member is None or getattr(member, "bot", False):
                handled.append(row_id)
                continue
            try:
                await channel.send(
                    content=dyp_ping_content(state, [member.mention]),
                    allowed_mentions=discord.AllowedMentions(users=True))
            except Exception as e:
                # Drop it so a broken channel is not retried every 60 s.
                print(f"Race queued ping failed for {discord_id} in {channel.id}: {e}")
                handled.append(row_id)
                continue
            try:
                await record_race_pings(guild.id, channel.id, key, [discord_id],
                                        existing, now)
                seen = existing.get(discord_id) or {}
                existing[discord_id] = {
                    "ping_count": int(seen.get("ping_count") or 0) + 1,
                    "last_ping_at": now.isoformat(),
                }
            except Exception as e:
                print(f"Race queued ping record failed for {discord_id}: {e}")
            handled.append(row_id)
            pinged.append(discord_id)
        await delete_race_pings(handled)
        return pinged

    async def _drop_queued_pings(self, channel_id):
        """Throw away queued pings (premium-locked servers never send them later)."""
        queued = await list_race_pings(channel_id)
        await delete_race_pings([row.get("id") for row in queued])

    # ------------------------------------------------------------------- tick

    async def tick(self, now=None):
        """One ping pass over every active race channel the bot can see."""
        now = now or datetime.now(timezone.utc)
        states = await list_active_race_states()
        premium = {}
        for state in states:
            try:
                guild_id = int(state.get("guild_id"))
                channel_id = int(state.get("channel_id"))
            except (TypeError, ValueError):
                continue
            guild = self.bot.get_guild(guild_id)
            channel = self.bot.get_channel(channel_id)
            if channel is None and guild is not None:
                channel = guild.get_channel(channel_id)
            if guild is None or channel is None:
                continue
            if not channel_matches_guild(channel, guild_id):
                self._warn_once(
                    ("tenant", channel_id),
                    f"Race state for guild {guild_id} names channel {channel_id} owned by another guild; skipping.",
                )
                continue
            if guild_id not in premium:
                premium[guild_id] = await self._premium_ok(guild_id)
            if not premium[guild_id]:
                # A locked server drops the queue instead of pinging later.
                try:
                    await self._drop_queued_pings(channel_id)
                except asyncio.CancelledError:
                    raise
                except Exception as e:
                    self._warn_once(("premium-queue", channel_id),
                                    f"Race queue drop failed in {channel_id}: {e}")
                continue
            try:
                await self._tick_channel(guild, channel, state, now)
            except asyncio.CancelledError:
                raise
            except Exception as e:
                self._warn_once(("tick", channel_id),
                                f"Race tick failed in {channel_id}: {e}")

    async def _tick_channel(self, guild, channel, state, now):
        # Staff-requested pings drain first and ignore the pause switch: they
        # were asked for explicitly. A failure must not stop the wave below.
        try:
            await self._drain_race_pings(guild, channel, state, now)
        except asyncio.CancelledError:
            raise
        except Exception as e:
            self._warn_once(("queue", int(channel.id)),
                            f"Race ping queue failed in {channel.id}: {e}")
        if not state_value(state, "ping_enabled"):
            return
        forced = bool(state.get("ping_requested_at"))
        await self._dyp_ping(guild, channel, state, force=forced, now=now)
        await self._ofa_ping(guild, channel, state, force=forced, now=now)
        await self._je_ping(guild, channel, state, force=forced, now=now)
        if forced:
            await save_race_state(guild.id, channel.id, {"ping_requested_at": None})

    # --------------------------------------------------------------- commands

    @commands.group(name="race", invoke_without_command=True)
    @commands.guild_only()
    async def race_group(self, ctx, action: str = None, subaction: str = None,
                         *, args: str = None):
        action = (action or "").lower()
        if action == "help":
            from cogs.help import build_topic

            is_staff = await is_staff_member(ctx.author)
            return await ctx.send(embed=build_topic("race", is_staff))
        if not action:
            if not await self._gate(ctx):
                return
            return await self.show_status(ctx)
        if action == "newnode":
            if not await self._gate(ctx, staff=True):
                return
            return await self.cmd_newnode(ctx)
        if action == "set":
            if not await self._gate(ctx, staff=True):
                return
            return await self.cmd_set(ctx, (subaction or "").lower(), args)
        if action == "clear":
            if not await self._gate(ctx, staff=True):
                return
            return await self.cmd_clear(ctx)
        if action == "ping":
            if not await self._gate(ctx, staff=True):
                return
            return await self.cmd_ping(ctx)
        if not await self._gate(ctx):
            return
        await ctx.send("Usage: !race, !race newnode, "
                       "!race set dyp|progress|task|node <value>, "
                       "!race clear, !race ping.")

    async def cmd_newnode(self, ctx):
        state = await self._state(ctx)
        lap = int(state_value(state, "lap") or 0)
        node = int(state_value(state, "node") or 0)
        nxt = next_node(lap, node)
        key = node_key(nxt["lap"], nxt["node"])
        patch = {
            "lap": nxt["lap"],
            "node": nxt["node"],
            "is_active": True,
            "node_started_at": _now_iso(),
            "ping_enabled": True,
            "dyp_contributors": [],
            "dyp_progress": 0,
            "dyp_target": 0,
            "dyp_task": None,
            "ofa_task": None,
            "ofa_target": None,
            "ofa_holder_id": None,
            "ofa_done": False,
            "je_task": None,
            "je_target": None,
            "je_progress": "0",
            "je_done": False,
            "ping_requested_at": None,
        }
        sheet_name = state_value(state, "sheet_name")
        tasks = await self._resolve_node_tasks(ctx.guild.id, sheet_name, key)
        if tasks:
            ofa_text = tasks.get("ofa") or None
            dyp_text = tasks.get("dyp") or None
            je_text = tasks.get("je") or None
            patch.update({"ofa_task": ofa_text, "ofa_target": ofa_text,
                          "dyp_task": dyp_text, "je_task": je_text,
                          "je_target": je_text})
            target = parse_sheet_target(dyp_text)
            if target is not None:
                patch["dyp_target"] = target
        if state_value(state, "team_id") is None:
            team = await asyncio.to_thread(get_team_by_channel,
                                           ctx.guild.id, ctx.channel.id)
            if team and team.get("id") is not None:
                patch["team_id"] = team.get("id")
        await save_race_state(ctx.guild.id, ctx.channel.id, patch)
        dyp = patch.get("dyp_task") or "not in the sheet"
        summary = (f"\U0001f3c1 Node {key} started \u2014 "
                   f"DYP: {dyp} ({patch['dyp_target']}). "
                   f"OFA: {patch.get('ofa_task') or '\u2014'} \u00b7 "
                   f"JE: {patch.get('je_task') or '\u2014'}.")
        if not tasks:
            summary += " No sheet tasks found; set them with !race set task."
        await self._say(ctx, summary, feed=True)

    async def _resolve_node_tasks(self, guild_id, sheet_name, key):
        if sheet_name:
            sheet = await get_race_sheet(guild_id, sheet_name)
            nodes = (sheet or {}).get("nodes") or {}
            if isinstance(nodes, str):
                try:
                    nodes = json.loads(nodes)
                except (TypeError, ValueError):
                    nodes = {}
            if isinstance(nodes, dict) and key in nodes:
                node = normalise_node(nodes.get(key))
                if node:
                    return node
        sheet = await asyncio.to_thread(bundled_sheet)
        if sheet and key in sheet:
            return sheet[key]
        return None

    async def cmd_set(self, ctx, subaction, args):
        state = await self._state(ctx)
        if not state:
            return await ctx.send("\u2139\ufe0f No race is set up in this channel yet.")
        raw = (args or "").strip()
        if subaction == "dyp":
            value = parse_sheet_target(raw)
            if value is None or value < 0:
                return await ctx.send("Usage: !race set dyp <n> (e.g. 15, 1.5K).")
            await save_race_state(ctx.guild.id, ctx.channel.id, {"dyp_target": value})
            return await self._say(ctx, f"\u2705 DYP target set to {value}.", feed=True)
        if subaction == "progress":
            target = int(state_value(state, "dyp_target") or 0)
            if target <= 0:
                return await ctx.send("Set a DYP target first with !race set dyp <n>.")
            value = parse_sheet_target(raw)
            if value is None:
                return await ctx.send("Usage: !race set progress <n>.")
            before = int(state_value(state, "dyp_progress") or 0)
            after = max(0, min(int(value), target))
            await save_race_state(ctx.guild.id, ctx.channel.id, {"dyp_progress": after})
            await self._maybe_announce_progress(ctx, state, before, after)
            return await self._say(ctx, f"\u2705 DYP progress set to {after}/{target}.", feed=True)
        if subaction == "task":
            if not raw:
                return await ctx.send("Usage: !race set task <text>.")
            await save_race_state(ctx.guild.id, ctx.channel.id, {"dyp_task": raw})
            return await self._say(ctx, "\u2705 DYP task updated.", feed=True)
        if subaction == "node":
            parsed = parse_node_ref(raw)
            if parsed is None:
                return await ctx.send("Usage: !race set node <lap.node> (e.g. 2.3).")
            lap, node = parsed
            await save_race_state(ctx.guild.id, ctx.channel.id, {
                "lap": lap, "node": node, "is_active": True,
                "node_started_at": _now_iso()})
            return await self._say(ctx, f"\u2705 Jumped to node {node_key(lap, node)}.", feed=True)
        await ctx.send("Usage: !race set dyp|progress|task|node <value>.")

    async def cmd_clear(self, ctx):
        state = await self._state(ctx)
        if not state:
            return await ctx.send("\u2139\ufe0f No race is set up in this channel yet.")
        await save_race_state(ctx.guild.id, ctx.channel.id, {"ping_enabled": False})
        return await self._say(ctx, "\U0001f507 Pings stopped for this node (lap/node kept).", feed=True)

    async def cmd_ping(self, ctx):
        state = await self._state(ctx)
        if not state:
            return await ctx.send("\u2139\ufe0f No race is set up in this channel yet.")
        if not state_value(state, "is_active"):
            return await ctx.send("\u2139\ufe0f The race is not active.")
        picked = await self._dyp_ping(ctx.guild, ctx.channel, state, force=True)
        if not picked:
            return await ctx.send("\u2139\ufe0f No pending players to ping right now.")
        return await self._say(ctx, f"\U0001f4e3 DYP ping sent to {len(picked)} player(s).", feed=True)

    def _announce_once(self, channel_id, key):
        token = (int(channel_id), str(key))
        if token in self._announced:
            return False
        self._announced.add(token)
        return True

    async def _maybe_announce_progress(self, ctx, state, before, after):
        target = int(state_value(state, "dyp_target") or 0)
        if target <= 0 or before >= target or after < target:
            return
        key = node_key(state_value(state, "lap"), state_value(state, "node"))
        if not self._announce_once(ctx.channel.id, key):
            return
        await ctx.channel.send(
            f"\u2705 DYP complete for node {key} \u2014 {after}/{target}.")

    @commands.group(name="dyp", aliases=["dmp"], invoke_without_command=True)
    @commands.guild_only()
    async def dyp_group(self, ctx, action: str = None, *, args: str = None):
        if not await self._gate(ctx):
            return
        if (action or "").lower() != "done":
            return await ctx.send("Usage: !dyp done (alias !dmp done).")
        state = await self._state(ctx)
        if not state:
            return await ctx.send("\u2139\ufe0f No race is set up in this channel yet.")
        contributors = [str(x) for x in (state_value(state, "dyp_contributors") or [])]
        if str(ctx.author.id) in contributors:
            return await self._say(
                ctx,
                f"\u2705 You are already counted for this node "
                f"({state_value(state, 'dyp_progress')}/{state_value(state, 'dyp_target')}).",
                feed=True)
        contributors.append(str(ctx.author.id))
        target = int(state_value(state, "dyp_target") or 0)
        before = int(state_value(state, "dyp_progress") or 0)
        after = min(len(contributors), target) if target > 0 else len(contributors)
        await save_race_state(ctx.guild.id, ctx.channel.id, {
            "dyp_contributors": contributors, "dyp_progress": after})
        await self._maybe_announce_progress(ctx, state, before, after)
        pending = max(target - after, 0) if target > 0 else 0
        return await self._say(
            ctx,
            f"\u2705 {ctx.author.mention} counted for DYP \u2014 {after}/{target}. "
            f"{pending} still pending.",
            feed=True)

    @commands.group(name="ofa", invoke_without_command=True)
    @commands.guild_only()
    async def ofa_group(self, ctx, action: str = None, *, args: str = None):
        if not await self._gate(ctx, staff=False):
            return
        if (action or "").lower() != "done":
            return await ctx.send("Usage: !ofa done.")
        state = await self._state(ctx)
        if not state:
            return await ctx.send("\u2139\ufe0f No race is set up in this channel yet.")
        holder = state_value(state, "ofa_holder_id")
        try:
            is_staff = await has_feature(ctx.author, "race")
        except Exception:
            is_staff = False
        if not is_staff and str(holder) != str(ctx.author.id):
            return await ctx.send(
                "\u274c Only race staff or the OFA holder can mark it done.")
        await save_race_state(ctx.guild.id, ctx.channel.id, {"ofa_done": True})
        return await self._say(ctx, "\u2705 OFA marked done for this node.", feed=True)

    @commands.group(name="je", invoke_without_command=True)
    @commands.guild_only()
    async def je_group(self, ctx, action: str = None, *, args: str = None):
        if not await self._gate(ctx, staff=True):
            return
        state = await self._state(ctx)
        if not state:
            return await ctx.send("\u2139\ufe0f No race is set up in this channel yet.")
        action = (action or "").lower()
        if action == "done":
            await save_race_state(ctx.guild.id, ctx.channel.id, {"je_done": True})
            return await self._say(ctx, "\u2705 JE marked done for this node.", feed=True)
        if action == "progress":
            raw = (args or "").strip()
            if not raw:
                return await ctx.send("Usage: !je progress <n>.")
            await save_race_state(ctx.guild.id, ctx.channel.id, {"je_progress": raw})
            return await self._say(ctx, f"\u2705 JE progress set to {raw}.", feed=True)
        await ctx.send("Usage: !je done or !je progress <n>.")

    @commands.command(name="ignore")
    @commands.guild_only()
    async def ignore_command(self, ctx, duration: str = None):
        if not await self._gate(ctx):
            return
        seconds = parse_ignore_duration(duration)
        if seconds is None:
            return await ctx.send("Usage: !ignore <time> (30m, 90m, 2h, 3h, 1d).")
        until = datetime.now(timezone.utc) + timedelta(seconds=seconds)

        def _write():
            return supabase.table("race_ignores").upsert({
                "guild_id": int(ctx.guild.id),
                "discord_id": int(ctx.author.id),
                "until": until.isoformat(),
            }, on_conflict="guild_id,discord_id").execute()
        try:
            await asyncio.to_thread(_write)
        except Exception as e:
            print(f"Race ignore write failed: {e}")
            return await ctx.send("\u274c Could not save that ignore right now.")
        return await self._say(
            ctx, f"\U0001f507 {ctx.author.mention} muted for {ignore_label(seconds)}.",
            feed=True)

    @commands.command(name="unignore")
    @commands.guild_only()
    async def unignore_command(self, ctx):
        if not await self._gate(ctx):
            return

        def _delete():
            return supabase.table("race_ignores").delete().eq(
                "guild_id", int(ctx.guild.id)).eq(
                "discord_id", int(ctx.author.id)).execute()
        try:
            await asyncio.to_thread(_delete)
        except Exception as e:
            print(f"Race unignore failed: {e}")
            return await ctx.send("\u274c Could not clear that ignore right now.")
        return await self._say(ctx, f"\U0001f50a {ctx.author.mention} unmuted.", feed=True)


async def setup(bot):
    await bot.add_cog(RaceTracker(bot))
