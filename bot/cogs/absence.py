"""Absence channel: a player posts their absence and the war excuses them.

A server configures one absence channel (``guilds.absence_channel_id``, set
from the dashboard's Server setup). In that channel only, every message is read
as one absence per line::

    sam 19 Nov - 21 Nov
    sam, bob 2026-11-19 18:00 to 2026-11-21 22:00

Each parsed entry is stored in every active war's ``absent_list`` (dated, with
the source message id) and the player is removed from ``missing_list`` so the
attack reminders stop chasing them. Deleting the post revokes the absence, and
editing it replaces the stored period.

Parsing and the entry shape live in :mod:`absence_logic`; this cog only does the
Discord and database plumbing.
"""

from __future__ import annotations

import asyncio
import time
from collections import defaultdict
from datetime import datetime

import discord
from discord.ext import commands

from absence_logic import (
    format_period,
    is_active,
    merge_absence,
    parse_absence_message,
    prune_ended,
    resolve_timezone,
)
from database import (
    check_premium_status,
    feature_denied,
    get_team_by_channel,
    get_team_players,
    has_feature,
    supabase,
)

# How long the configured absence channel id is cached per guild. Watching a
# busy server must not run a database read for every message it sees.
CHANNEL_CACHE_TTL = 60
# The server time zone is read once per absence post and cached like the
# channel id, so a staff change reaches the next post almost immediately.
TIMEZONE_CACHE_TTL = 60


def _entry_dict(entry):
    """One stored list entry as a dict (legacy rows hold plain alias strings)."""
    if isinstance(entry, dict):
        return dict(entry)
    name = str(entry or "").strip()
    return {"name": name} if name else None


def _normalise(entries):
    """Upgrade legacy plain-string list entries to ``{"name": ...}`` dicts."""
    normalised = []
    for entry in entries or []:
        value = _entry_dict(entry)
        if value is not None:
            normalised.append(value)
    return normalised


def _same_player(entry, absence):
    """True when ``entry`` is the player the parsed ``absence`` names."""
    entry_id = str(entry.get("id")).strip() if entry.get("id") is not None else ""
    absence_id = (str(absence.get("id")).strip()
                  if absence.get("id") is not None else "")
    if entry_id and absence_id and entry_id == absence_id:
        return True
    name = str(absence.get("name") or "").strip().lower()
    return bool(name) and str(entry.get("name") or "").strip().lower() == name


class AbsenceWatcher(commands.Cog):
    """Watch the configured absence channel and excuse the players who post."""

    def __init__(self, bot):
        self.bot = bot
        # guild_id -> (monotonic fetch time, configured channel id or None)
        self._channel_cache = {}
        # guild_id -> (monotonic fetch time, stored timezone name or None)
        self._timezone_cache = {}
        self.locks = defaultdict(asyncio.Lock)

    # ------------------------------------------------------------ config
    async def absence_channel_id(self, guild_id):
        """The guild's configured absence channel, cached for ~60 seconds."""
        now = time.monotonic()
        cached = self._channel_cache.get(guild_id)
        if cached is not None and now - cached[0] < CHANNEL_CACHE_TTL:
            return cached[1]
        try:
            res = await asyncio.to_thread(
                lambda: supabase.table("guilds")
                .select("absence_channel_id")
                .eq("guild_id", guild_id).limit(1).execute())
            channel_id = res.data[0].get("absence_channel_id") if res.data else None
        except Exception as e:
            # A transient database failure must not be cached as "no channel":
            # act as unconfigured for this message, retry on the next one.
            print(f"Absence channel lookup failed for guild {guild_id}: {e}")
            return None
        self._channel_cache[guild_id] = (now, channel_id)
        return channel_id

    async def absence_timezone_row(self, guild_id):
        """The guild's stored timezone setting as ``(ok, raw name or None)``.

        Cached like the channel id. A failed read is never cached: the caller
        falls back to UTC for this post and the next one retries the database.
        """
        now = time.monotonic()
        cached = self._timezone_cache.get(guild_id)
        if cached is not None and now - cached[0] < TIMEZONE_CACHE_TTL:
            return True, cached[1]
        try:
            res = await asyncio.to_thread(
                lambda: supabase.table("guilds")
                .select("timezone")
                .eq("guild_id", guild_id).limit(1).execute())
            raw = res.data[0].get("timezone") if res.data else None
        except Exception as e:
            print(f"Absence timezone lookup failed for guild {guild_id}: {e}")
            return False, None
        self._timezone_cache[guild_id] = (now, raw)
        return True, raw

    async def guild_timezone(self, guild_id):
        """The guild's zone as ``tzinfo``; ``None`` means UTC (unset/unreadable)."""
        _ok, raw = await self.absence_timezone_row(guild_id)
        # An unset or unrecognised stored value reads as UTC, like today.
        return resolve_timezone(raw)

    # ------------------------------------------------------------ staff command
    @commands.command(name="absence")
    @commands.guild_only()
    async def absence_group(self, ctx, action: str = None, *, args: str = None):
        """Absence settings. Usage: `!absence timezone [zone|off]`."""
        if not await has_feature(ctx.author, "war"):
            return await ctx.send(feature_denied("war"))
        action = (action or "").lower()
        if action == "help":
            from cogs.help import build_topic

            return await ctx.send(embed=build_topic("absence", True))
        if action in ("timezone", "tz"):
            return await self.absence_timezone(ctx, args)
        return await ctx.send(
            "Usage:\n"
            "`!absence timezone` — show this server's absence time zone.\n"
            "`!absence timezone Asia/Kolkata` — set it.\n"
            "`!absence timezone off` — go back to UTC.")

    async def absence_timezone(self, ctx, args):
        """Show or set the guild's absence time zone (staff only)."""
        guild_id = ctx.guild.id
        raw = (args or "").strip()
        if not raw or raw.lower() in ("show", "status", "?"):
            ok, stored = await self.absence_timezone_row(guild_id)
            if not ok:
                return await ctx.send(
                    "❌ Couldn't read this server's time zone right now. "
                    "Try again in a moment.")
            if stored is None:
                return await ctx.send(
                    "🕒 Absence dates are read in **UTC** (no server time zone "
                    "set).\nSet one with `!absence timezone Asia/Kolkata`.")
            zone = resolve_timezone(stored)
            if zone is None:
                return await ctx.send(
                    f"⚠️ The stored time zone `{stored}` isn't a valid IANA name, "
                    "so absence dates are being read in **UTC**.\n"
                    "Fix it with `!absence timezone Asia/Kolkata`, or reset it "
                    "with `!absence timezone off`.")
            local = datetime.now(zone).strftime("%H:%M")
            return await ctx.send(
                f"🕒 Absence dates are read in **{zone.key}** "
                f"(it is {local} there now).\n"
                "Change it with `!absence timezone <IANA name>`; reset with "
                "`!absence timezone off`.")
        value = (None if raw.lower() in ("off", "none", "utc", "reset", "clear")
                 else raw)
        if value is not None:
            zone = resolve_timezone(value)
            if zone is None:
                return await ctx.send(
                    f"❌ `{value[:60]}` isn't a known IANA time zone.\n"
                    "Use a name like `Asia/Kolkata`, `Europe/London` or "
                    "`America/New_York`; `!absence timezone off` returns to UTC.")
            value = zone.key
        try:
            await asyncio.to_thread(
                lambda: supabase.table("guilds").update({"timezone": value})
                .eq("guild_id", guild_id).execute())
        except Exception as e:
            print(f"Absence timezone save failed for guild {guild_id}: {e}")
            return await ctx.send(
                "❌ Couldn't save the time zone right now. Try again in a moment.")
        # Apply at once: the next absence post re-reads the setting.
        self._timezone_cache.pop(guild_id, None)
        if value is None:
            return await ctx.send("✅ Absence dates are back to **UTC**.")
        return await ctx.send(
            f"✅ Absence dates for this server are now read in **{value}**. "
            "New posts use it; stored absences keep their saved UTC window.")

    # ------------------------------------------------------------ messages
    @commands.Cog.listener()
    async def on_message(self, message):
        if not message.guild or message.author.bot:
            return
        if getattr(message, "webhook_id", None):
            return
        channel_id = await self.absence_channel_id(message.guild.id)
        if channel_id is None or str(message.channel.id) != str(channel_id):
            return
        # This path bypasses the command-level premium gate in main.py.
        if not await asyncio.to_thread(check_premium_status, message.guild.id):
            return
        await self.handle_post(message)

    @commands.Cog.listener()
    async def on_raw_message_delete(self, payload):
        """A deleted absence post revokes the absence it added."""
        if not getattr(payload, "guild_id", None):
            return
        channel_id = await self.absence_channel_id(payload.guild_id)
        if channel_id is None or str(payload.channel_id) != str(channel_id):
            return
        async with self.locks[payload.guild_id]:
            await self._remove_message_entries(payload.guild_id, payload.message_id)

    @commands.Cog.listener()
    async def on_raw_message_edit(self, payload):
        """An edited post replaces its old period with the newly parsed one."""
        if not getattr(payload, "guild_id", None):
            return
        data = getattr(payload, "data", None) or {}
        if not isinstance(data, dict) or "content" not in data:
            # Pins, embeds and other metadata edits are not absence changes.
            return
        author = data.get("author")
        if isinstance(author, dict) and author.get("bot"):
            return
        channel_id = await self.absence_channel_id(payload.guild_id)
        if channel_id is None or str(payload.channel_id) != str(channel_id):
            return
        async with self.locks[payload.guild_id]:
            await self._remove_message_entries(payload.guild_id, payload.message_id)
            content = data.get("content")
            if isinstance(content, str) and content.strip():
                await self._apply_post(
                    payload.guild_id, content, payload.message_id,
                    guild=self.bot.get_guild(payload.guild_id))

    # ------------------------------------------------------------ parsing
    async def handle_post(self, message):
        """Parse one absence post, save it to the active wars, reply once."""
        async with self.locks[message.guild.id]:
            result = await self._apply_post(
                message.guild.id, message.content, message.id,
                guild=message.guild)
        await self._reply(message, result)

    async def _apply_post(self, guild_id, content, message_id, guild=None):
        aliases = await self._aliases(guild_id)
        tz = await self.guild_timezone(guild_id)
        entries, errors = parse_absence_message(content, aliases, tz=tz)
        for entry in entries:
            entry["message_id"] = message_id
        wars, failed = 0, False
        if entries:
            wars, failed = await self._write_entries(guild_id, entries, guild=guild)
        return {
            "entries": entries,
            "errors": errors,
            "wars": wars,
            "failed": failed,
            "timezone": tz,
        }

    async def _aliases(self, guild_id):
        try:
            res = await asyncio.to_thread(
                lambda: supabase.table("aliases")
                .select("alias_name, discord_id")
                .eq("guild_id", guild_id).execute())
            return res.data or []
        except Exception as e:
            print(f"Alias lookup failed for guild {guild_id}: {e}")
            return []

    # ------------------------------------------------------------ database
    async def _active_wars(self, guild_id):
        try:
            res = await asyncio.to_thread(
                lambda: supabase.table("wars")
                .select("channel_id, absent_list, missing_list")
                .eq("guild_id", guild_id).eq("is_active", True).execute())
            return res.data or []
        except Exception as e:
            print(f"Active war lookup failed for guild {guild_id}: {e}")
            return []

    async def _war_scopes(self, guild_id, wars):
        """Resolve how each active war can be scoped to one team.

        Returns ``(scopes, has_teams)`` where each scope is a dict with:

        - ``linked``: the war channel belongs to a team. A channel of a
          multi-team guild that is not linked to one is manual: absences are
          never auto-applied there.
        - ``roster``: that team's configured roster (a set of Discord ids).
        - ``role``: that team's Discord role id, when one is set.

        A legacy guild with no teams at all (``has_teams`` false) is unscoped and
        keeps the old behaviour: an absence applies to its war.
        """
        try:
            res = await asyncio.to_thread(
                lambda: supabase.table("teams").select("id")
                .eq("guild_id", guild_id).limit(1).execute())
            has_teams = bool(res.data)
        except Exception as e:
            print(f"Team lookup failed for guild {guild_id}: {e}")
            has_teams = True  # fail closed: never spray across teams
        scopes = {}
        for war in wars:
            channel_id = war.get("channel_id")
            if not has_teams:
                scopes[channel_id] = {"linked": False, "roster": set(), "role": None}
                continue
            team = await asyncio.to_thread(
                get_team_by_channel, guild_id, channel_id)
            if not team:
                scopes[channel_id] = {"linked": False, "roster": set(), "role": None}
                continue
            roster = await asyncio.to_thread(
                get_team_players, guild_id, team.get("id"))
            # An empty roster means "not configured" (`!team add` never ran),
            # not "nobody is on this team": the attendance sheet and the
            # missing-list reconcile both fall back to every alias then. The
            # team role is the next-best signal, so an absence is never dropped
            # from a war that is clearly running.
            role = team.get("team_role_id")
            scopes[channel_id] = {
                "linked": True,
                "roster": {str(i) for i in roster},
                "role": str(role) if role is not None else None,
            }
        return scopes, has_teams

    @staticmethod
    def _member_role_ids(guild, discord_id):
        """The Discord role ids of one player, when the guild cache has them."""
        if guild is None or discord_id is None:
            return set()
        try:
            member = guild.get_member(int(discord_id))
        except (TypeError, ValueError):
            return set()
        if member is None:
            return set()
        return {str(role.id) for role in getattr(member, "roles", []) or []}

    def _entry_channels(self, entry, wars, scopes, has_teams, guild):
        """Which active war channels should receive one player's absence.

        Roster membership wins; then the team role (for a team whose roster was
        never configured); then the wars that cannot be scoped at all, so the
        absence is still recorded instead of silently lost. A manual channel of
        a multi-team guild never receives one.
        """
        discord_id = entry.get("id")
        wanted = str(discord_id) if discord_id is not None else None
        roster_hits, role_scoped, fallback = [], [], []
        for war in wars:
            channel_id = war.get("channel_id")
            scope = scopes.get(channel_id) or {}
            if not scope.get("linked"):
                if not has_teams:
                    fallback.append(channel_id)  # legacy guild: old behaviour
                continue
            roster = scope.get("roster") or set()
            if roster:
                if wanted is not None and wanted in roster:
                    roster_hits.append(channel_id)
                continue
            if scope.get("role"):
                role_scoped.append(channel_id)
            else:
                fallback.append(channel_id)
        if roster_hits:
            return roster_hits
        roles = self._member_role_ids(guild, discord_id)
        role_hits = [channel_id for channel_id in role_scoped
                     if scopes[channel_id].get("role") in roles]
        if role_hits:
            return role_hits
        return fallback + role_scoped

    async def _write_entries(self, guild_id, entries, guild=None):
        """Save the dated entries to the active war of the player's own team."""
        written, failed = 0, False
        wars = await self._active_wars(guild_id)
        scopes, has_teams = await self._war_scopes(guild_id, wars)
        targets = defaultdict(list)
        for entry in entries:
            for channel_id in self._entry_channels(
                    entry, wars, scopes, has_teams, guild):
                targets[channel_id].append(entry)
        for war in wars:
            mine = targets.get(war.get("channel_id"))
            if not mine:
                continue
            absent = prune_ended(_normalise(war.get("absent_list")))
            missing = _normalise(war.get("missing_list"))
            for entry in mine:
                absent = merge_absence(absent, entry)
                # Only a period that is running excuses the player right now: a
                # future-dated post must not clear them from the current list
                # before it starts (the next sync would just re-add them).
                if is_active(entry):
                    missing = [item for item in missing
                               if not _same_player(item, entry)]
            try:
                await asyncio.to_thread(
                    supabase.table("wars").update({
                        "absent_list": absent,
                        "missing_list": missing,
                    }).eq("channel_id", war.get("channel_id"))
                    .eq("guild_id", guild_id).execute)
                written += 1
            except Exception as e:
                print(f"Absence save failed for war {war.get('channel_id')}: {e}")
                failed = True
        return written, failed

    async def _remove_message_entries(self, guild_id, message_id):
        """Drop entries that came from ``message_id`` from every active war."""
        wanted = str(message_id)
        removed = 0
        for war in await self._active_wars(guild_id):
            absent = _normalise(war.get("absent_list"))
            kept = [entry for entry in absent
                    if str(entry.get("message_id")) != wanted]
            if len(kept) == len(absent):
                continue
            removed += len(absent) - len(kept)
            try:
                await asyncio.to_thread(
                    supabase.table("wars").update({"absent_list": kept})
                    .eq("channel_id", war.get("channel_id"))
                    .eq("guild_id", guild_id).execute)
            except Exception as e:
                print(f"Absence revoke failed for war {war.get('channel_id')}: {e}")
        return removed

    # ------------------------------------------------------------ replies
    async def _reply(self, message, result):
        lines = []
        if result["entries"]:
            if result["wars"]:
                for entry in result["entries"]:
                    name = discord.utils.escape_mentions(
                        str(entry.get("name") or "?"))
                    lines.append(
                        f"🏖️ Excused **{name}**: "
                        f"{format_period(entry, result.get('timezone'))}")
            else:
                lines.append(
                    "ℹ️ No active war for your team right now (or you're not on "
                    "its roster), so this absence wasn't applied yet. It applies "
                    "once your team's war is active; edit the post to retry.")
        if result["failed"]:
            lines.append(
                "❌ Some active wars couldn't be updated — post again or check "
                "the war lists in a moment.")
        lines.extend(result["errors"])
        if not lines:
            return
        text = "\n".join(lines)
        if len(text) > 1900:
            text = text[:1900]
        try:
            await message.reply(text, mention_author=False)
        except (discord.HTTPException, AttributeError):
            try:
                await message.channel.send(text)
            except Exception as e:
                print(f"Could not answer an absence post: {e}")


async def setup(bot):
    await bot.add_cog(AbsenceWatcher(bot))
