"""Absence channel: a player posts their absence and the war excuses them.

A server configures one absence channel (``guilds.absence_channel_id``, set
from the dashboard's Server setup). In that channel only, every message is read
as one absence per line::

    sam 19 Nov - 21 Nov
    sam, bob 2026-11-19 18:00 to 2026-11-21 22:00

Each parsed entry is stored in every war row of the player's team, active or
not (dated, with the source message id). A running absence is removed from an
active war's ``missing_list`` so the attack reminders stop chasing them; an
inactive row keeps the entry pending, and ``war.start_timer`` carries it into the
next war. Deleting the post revokes the absence from every row, and editing it
replaces the stored period.

On startup the cog backfills recent absence-channel posts from the last 30
days (oldest first, bots/webhooks skipped) so requests posted while the bot was
offline are tracked too.

Parsing and the entry shape live in :mod:`absence_logic`; this cog only does the
Discord and database plumbing.
"""

from __future__ import annotations

import asyncio
import time
from collections import defaultdict
from datetime import datetime, timedelta, timezone

import discord
from discord.ext import commands

from absence_logic import (
    entry_identity,
    format_period,
    is_active,
    merge_absence,
    parse_absence_message,
    period_days,
    prune_ended,
    resolve_timezone,
    to_datetime,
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
# Startup backfill window: how far back to scan, how many messages to fetch,
# and how recent a post must be to get a reply on startup.
BACKFILL_DAYS = 30
BACKFILL_LIMIT = 200
BACKFILL_REPLY_HOURS = 24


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


def _message_order(value):
    """The numeric Discord snowflake of a stored message id, or None.

    Snowflakes grow with time, so a larger id is a newer post. An entry without
    a numeric id (manual `!war absent add`, legacy data) cannot be ordered; it
    does not block a channel post from replacing it.
    """
    if value is None or isinstance(value, bool):
        return None
    try:
        return int(str(value).strip())
    except (TypeError, ValueError):
        return None


def _ordered_merge(absent, entry, preserve_unordered=False):
    """Merge one entry unless the player's stored one should win.

    Returns ``(entries, merged)``. An older message (smaller snowflake) is
    ignored when the same player already has an entry from a newer message, so
    a startup backfill cannot roll back a leave posted after it. During the
    backfill (preserve_unordered), an existing manual or dashboard entry without
    a message id also wins: a historical replay cannot prove it is newer than a
    current absence that was never posted in Discord.
    """
    identity = entry_identity(entry)
    for existing in absent:
        if entry_identity(existing) != identity:
            continue
        old_order = _message_order(existing.get("message_id"))
        new_order = _message_order(entry.get("message_id"))
        if old_order is not None and new_order is not None:
            if new_order < old_order:
                return absent, False
        elif preserve_unordered and old_order is None:
            return absent, False
        break
    return merge_absence(absent, entry), True


def _entry_status(entry, now):
    """'active', 'future' or 'ended' for a dated entry; 'undated' for manual."""
    if not isinstance(entry, dict):
        return "ended"
    start, end = entry.get("start"), entry.get("end")
    if not start or not end:
        return "undated"
    try:
        start_dt, end_dt = to_datetime(start), to_datetime(end)
    except (TypeError, ValueError):
        return "undated"
    if end_dt < now:
        return "ended"
    if start_dt > now:
        return "future"
    return "active"


def _start_label(entry, tz=None):
    """The day an entry begins, rendered in the server's zone (e.g. 18 Dec)."""
    try:
        start = to_datetime(entry.get("start"))
    except (TypeError, ValueError):
        return ""
    zone = tz if tz is not None else timezone.utc
    return start.astimezone(zone).strftime("%-d %b")


class AbsenceWatcher(commands.Cog):
    """Watch the configured absence channel and excuse the players who post."""

    def __init__(self, bot):
        self.bot = bot
        # guild_id -> (monotonic fetch time, configured channel id or None)
        self._channel_cache = {}
        # guild_id -> (monotonic fetch time, stored timezone name or None)
        self._timezone_cache = {}
        self.locks = defaultdict(asyncio.Lock)
        # One-shot startup backfill (see cog_load).
        self._backfill_started = False
        self._backfill_task = None

    # ------------------------------------------------------------ lifecycle
    async def cog_load(self):
        """Start the one-shot startup backfill without blocking startup."""
        if self._backfill_started:
            return
        self._backfill_started = True
        try:
            self._backfill_task = asyncio.create_task(self._run_backfill())
        except Exception as e:
            print(f"Absence backfill could not start: {e}")

    async def cog_unload(self):
        task = self._backfill_task
        self._backfill_task = None
        if task is not None and not task.done():
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass
            except Exception:
                pass

    async def _run_backfill(self):
        try:
            await self.bot.wait_until_ready()
            await self.backfill()
        except asyncio.CancelledError:
            raise
        except Exception as e:
            print(f"Absence backfill stopped: {e}")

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
        content = data.get("content")
        if not isinstance(content, str):
            return
        message = await self._edited_message(payload)
        if getattr(getattr(message, "author", None), "bot", False):
            return
        author_id = author.get("id") if isinstance(author, dict) else None
        if author_id is None and message is not None:
            author_id = getattr(getattr(message, "author", None), "id", None)
        guild = self.bot.get_guild(payload.guild_id)
        if not content.strip():
            # Clearing the post retracts the absence.
            async with self.locks[payload.guild_id]:
                await self._remove_message_entries(
                    payload.guild_id, payload.message_id)
            return
        async with self.locks[payload.guild_id]:
            # Validate the new text before touching the old entry: a non-blank
            # edit that cannot be parsed must not erase a tracked absence.
            entries, _errors, _tz = await self._parse_post(
                payload.guild_id, content, payload.message_id,
                author_id=author_id)
            if entries:
                await self._remove_message_entries(
                    payload.guild_id, payload.message_id)
            result = await self._apply_post(
                payload.guild_id, content, payload.message_id,
                guild=guild, author_id=author_id)
        if message is not None:
            await self._reply(message, result)

    async def _edited_message(self, payload):
        """The edited message from cache, or a best-effort fetch for reply/author."""
        cached = getattr(payload, "cached_message", None)
        if cached is not None:
            return cached
        try:
            guild = self.bot.get_guild(payload.guild_id)
            channel = (guild.get_channel(payload.channel_id) if guild
                       else None) or self.bot.get_channel(payload.channel_id)
            if channel is None:
                print(f"Absence edit fetch failed for message "
                      f"{payload.message_id}: channel not found")
                return None
            return await channel.fetch_message(payload.message_id)
        except Exception as e:
            print(f"Absence edit fetch failed for message "
                  f"{payload.message_id}: {e}")
            return None

    # ------------------------------------------------------------ parsing
    async def handle_post(self, message):
        """Parse one absence post, save it to the team's wars, reply once."""
        async with self.locks[message.guild.id]:
            result = await self._apply_post(
                message.guild.id, message.content, message.id,
                guild=message.guild,
                author_id=getattr(message.author, "id", None),
                # A backfilled/live race must not apply or answer twice.
                skip_tracked=True)
        if result is not None:
            await self._reply(message, result)

    async def _parse_post(self, guild_id, content, message_id,
                          author_id=None, now=None):
        """Parse one post and stamp its message id; no database writes."""
        aliases = await self._aliases(guild_id)
        tz = await self.guild_timezone(guild_id)
        entries, errors = parse_absence_message(
            content, aliases, now=now, tz=tz, author_id=author_id)
        for entry in entries:
            entry["message_id"] = message_id
        return entries, errors, tz

    async def _apply_post(self, guild_id, content, message_id, guild=None,
                          author_id=None, now=None, skip_tracked=False,
                          from_backfill=False):
        entries, errors, tz = await self._parse_post(
            guild_id, content, message_id, author_id=author_id, now=now)
        active_written = pending_written = 0
        failed = False
        outcomes = []
        saved = 0
        if entries:
            wars = await self._all_wars(guild_id)
            if skip_tracked and str(message_id) in self._tracked_ids(wars):
                return None
            (active_written, pending_written, failed,
             outcomes) = await self._write_entries(
                guild_id, entries, guild=guild, wars=wars,
                preserve_unordered=from_backfill)
            saved = sum(1 for outcome in outcomes if outcome["saved"])
        return {
            "entries": entries,
            "errors": errors,
            "wars": active_written,
            "pending": pending_written,
            "saved": saved,
            "failed": failed,
            "outcomes": outcomes,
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
    async def _all_wars(self, guild_id):
        """Every war row of the guild, active or ended (pending storage)."""
        try:
            res = await asyncio.to_thread(
                lambda: supabase.table("wars")
                .select("channel_id, absent_list, missing_list, is_active")
                .eq("guild_id", guild_id).execute())
            return res.data or []
        except Exception as e:
            print(f"War lookup failed for guild {guild_id}: {e}")
            return []

    @staticmethod
    def _tracked_ids(wars):
        """Message ids already stored in any war row's absent_list."""
        tracked = set()
        for war in wars:
            for entry in _normalise(war.get("absent_list")):
                if entry.get("message_id") is not None:
                    tracked.add(str(entry["message_id"]))
        return tracked

    async def _war_scopes(self, guild_id, wars):
        """Resolve how each war row can be scoped to one team.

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
        """Which war channels should receive one player's absence.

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

    async def _write_entries(self, guild_id, entries, guild=None, wars=None,
                             preserve_unordered=False):
        """Save dated entries to every war row of the player's own team.

        An ended period is never stored. Active rows also excuse a running
        absence from ``missing_list``; inactive rows keep the entry pending so
        the next war carries it over. A message never replaces a same-player
        entry that came from a newer message (see ``_ordered_merge``). Returns
        ``(active_rows, pending_rows, failed, outcomes)`` where each outcome
        holds that entry's status and how many rows stored it.
        """
        if wars is None:
            wars = await self._all_wars(guild_id)
        scopes, has_teams = await self._war_scopes(guild_id, wars)
        targets = defaultdict(list)
        for index, entry in enumerate(entries):
            for channel_id in self._entry_channels(
                    entry, wars, scopes, has_teams, guild):
                targets[channel_id].append((index, entry))
        now = datetime.now(timezone.utc)
        statuses = [_entry_status(entry, now) for entry in entries]
        outcomes = [{
            "status": statuses[index],
            "active_rows": 0,
            "pending_rows": 0,
            "failed": False,
            "blocked": False,
            "saved": False,
        } for index in range(len(entries))]
        active_written = pending_written = 0
        failed = False
        for war in wars:
            mine = targets.get(war.get("channel_id"))
            if not mine:
                continue
            is_active_war = bool(war.get("is_active"))
            absent = prune_ended(_normalise(war.get("absent_list")))
            merged = []
            for index, entry in mine:
                if statuses[index] == "ended":
                    continue
                absent, allowed = _ordered_merge(
                    absent, entry, preserve_unordered=preserve_unordered)
                if not allowed:
                    outcomes[index]["blocked"] = True
                    continue
                merged.append((index, entry))
            if not merged:
                continue
            if is_active_war:
                missing = _normalise(war.get("missing_list"))
                for _index, entry in merged:
                    # Only a period that is running excuses the player right
                    # now: a future-dated post must not clear them from the
                    # current list before it starts (the next sync would just
                    # re-add them).
                    if is_active(entry, now):
                        missing = [item for item in missing
                                   if not _same_player(item, entry)]
                update = {"absent_list": absent, "missing_list": missing}
            else:
                # An inactive row is the team's storage slot between wars: keep
                # the entry in absent_list only (never touch a stale missing
                # list) so start_timer can carry it into the next war.
                update = {"absent_list": absent}
            try:
                await asyncio.to_thread(
                    lambda: supabase.table("wars").update(update)
                    .eq("channel_id", war.get("channel_id"))
                    .eq("guild_id", guild_id).execute())
            except Exception as e:
                print(f"Absence save failed for war {war.get('channel_id')}: {e}")
                failed = True
                for index, _entry in merged:
                    outcomes[index]["failed"] = True
                continue
            if is_active_war:
                active_written += 1
            else:
                pending_written += 1
            for index, _entry in merged:
                if is_active_war:
                    outcomes[index]["active_rows"] += 1
                else:
                    outcomes[index]["pending_rows"] += 1
                outcomes[index]["saved"] = True
        return active_written, pending_written, failed, outcomes

    async def _remove_message_entries(self, guild_id, message_id):
        """Drop entries from ``message_id`` from every war row (active or not)."""
        wanted = str(message_id)
        removed = 0
        for war in await self._all_wars(guild_id):
            absent = _normalise(war.get("absent_list"))
            kept = [entry for entry in absent
                    if str(entry.get("message_id")) != wanted]
            if len(kept) == len(absent):
                continue
            removed += len(absent) - len(kept)
            try:
                await asyncio.to_thread(
                    lambda: supabase.table("wars").update({"absent_list": kept})
                    .eq("channel_id", war.get("channel_id"))
                    .eq("guild_id", guild_id).execute())
            except Exception as e:
                print(f"Absence revoke failed for war {war.get('channel_id')}: {e}")
        return removed

    # ------------------------------------------------------------ backfill
    async def backfill(self, now=None):
        """One-shot startup scan of recent absence posts.

        Scans the configured absence channel of every premium guild for the
        last 30 days, oldest first. Existing posts are saved silently; only
        newly-applied posts from the last 24 hours get a reply.
        """
        now = now or datetime.now(timezone.utc)
        totals = {"scanned": 0, "saved": 0, "replied": 0}
        for guild in list(getattr(self.bot, "guilds", None) or []):
            try:
                counts = await self._backfill_guild(guild, now)
            except Exception as e:
                print(f"Absence backfill guild {guild.id}: stopped: {e}")
                continue
            for key in totals:
                totals[key] += counts.get(key, 0)
        return totals

    async def _backfill_guild(self, guild, now):
        empty = {"scanned": 0, "saved": 0, "replied": 0}
        channel_id = await self.absence_channel_id(guild.id)
        if channel_id is None:
            return empty
        if not await asyncio.to_thread(check_premium_status, guild.id):
            return empty
        try:
            channel = guild.get_channel(int(channel_id))
        except (TypeError, ValueError):
            channel = None
        if channel is None:
            print(f"Absence backfill guild {guild.id}: absence channel "
                  f"{channel_id} not found — skipping")
            return empty
        return await self.backfill_channel(channel, guild, now=now)

    @staticmethod
    def _history_allowed(channel, guild):
        """False only when Discord says the bot cannot read this history."""
        me = getattr(guild, "me", None)
        if me is None:
            return True  # no member to check against; let history() decide
        try:
            perms = channel.permissions_for(me)
        except Exception:
            return True
        return bool(getattr(perms, "read_message_history", True))

    async def backfill_channel(self, channel, guild, now=None):
        """Backfill one absence channel from its recent history."""
        now = now or datetime.now(timezone.utc)
        counts = {"scanned": 0, "saved": 0, "replied": 0}
        skipped = {"bot": 0, "old": 0, "tracked": 0, "ignored": 0, "error": 0}
        cutoff = now - timedelta(days=BACKFILL_DAYS)
        reply_cutoff = now - timedelta(hours=BACKFILL_REPLY_HOURS)
        if not self._history_allowed(channel, guild):
            print(f"Absence backfill guild {guild.id}: cannot read message "
                  "history (missing read_message_history permission) — skipping")
            return counts
        try:
            iterator = channel.history(
                limit=BACKFILL_LIMIT, after=cutoff, oldest_first=True)
        except Exception as e:
            print(f"Absence backfill guild {guild.id}: cannot read message "
                  f"history ({e}) — skipping")
            return counts
        messages = []
        try:
            async for message in iterator:
                messages.append(message)
        except discord.Forbidden:
            print(f"Absence backfill guild {guild.id}: cannot read message "
                  "history (missing read_message_history permission) — skipping")
            return counts
        except Exception as e:
            print(f"Absence backfill guild {guild.id}: history scan failed "
                  f"({e}) — skipping")
            return counts
        for message in messages:
            counts["scanned"] += 1
            created_at = getattr(message, "created_at", None)
            if not isinstance(created_at, datetime):
                skipped["ignored"] += 1
                continue
            if created_at < cutoff:
                skipped["old"] += 1
                continue
            author = getattr(message, "author", None)
            if author is None:
                skipped["ignored"] += 1
                continue
            if getattr(author, "bot", False) or getattr(
                    message, "webhook_id", None):
                skipped["bot"] += 1
                continue
            content = getattr(message, "content", None) or ""
            author_id = getattr(author, "id", None)
            try:
                async with self.locks[guild.id]:
                    result = await self._apply_post(
                        guild.id, content, message.id, guild=guild,
                        author_id=author_id, now=created_at,
                        skip_tracked=True, from_backfill=True)
            except Exception as e:
                skipped["error"] += 1
                if skipped["error"] <= 3:
                    print(f"Absence backfill guild {guild.id}: message "
                          f"{getattr(message, 'id', '?')} failed: {e}")
                continue
            if result is None:
                skipped["tracked"] += 1
                continue
            if not result["entries"] or not result["saved"]:
                skipped["ignored"] += 1
                continue
            counts["saved"] += 1
            if created_at >= reply_cutoff:
                counts["replied"] += 1
                await self._reply(message, result, only_saved=True)
        print(
            f"Absence backfill guild {guild.id}: scanned {counts['scanned']}, "
            f"saved {counts['saved']}, replied {counts['replied']} "
            f"(skipped tracked {skipped['tracked']}, bot/webhook {skipped['bot']}, "
            f"old {skipped['old']}, ignored {skipped['ignored']}, "
            f"errors {skipped['error']})")
        return counts

    # ------------------------------------------------------------ replies
    async def _reply(self, message, result, only_saved=False):
        """Answer one post. Backfill passes ``only_saved=True`` so old/ignored
        entries stay silent and only entries actually saved are reported."""
        lines = []
        tz = result.get("timezone")
        outcomes = result.get("outcomes") or []
        if result["entries"]:
            for index, entry in enumerate(result["entries"]):
                outcome = (outcomes[index] if index < len(outcomes)
                           else {"status": None, "active_rows": 0,
                                 "pending_rows": 0, "failed": False,
                                 "blocked": False, "saved": False})
                saved = bool(outcome.get("saved"))
                if only_saved and not saved:
                    continue
                if outcome.get("blocked") and not saved:
                    continue
                name = discord.utils.escape_mentions(
                    str(entry.get("name") or "?"))
                period = format_period(entry, tz)
                days = period_days(entry, tz)
                detail = f"**{name}**"
                if period:
                    detail += f" — {period}"
                if days is not None:
                    detail += f", {days} {'day' if days == 1 else 'days'}"
                status = outcome.get("status")
                active_rows = outcome.get("active_rows", 0)
                if status == "ended":
                    lines.append(
                        f"⌛ That period has already ended, so it wasn't "
                        f"saved: {detail}.")
                elif saved and status == "future":
                    starts = _start_label(entry, tz)
                    line = f"ℹ️ Saved {detail}."
                    if starts:
                        line += (f" It starts {starts}; you'll be excused from "
                                 "then.")
                    if not active_rows:
                        line += (" No active war right now; it will apply when "
                                 "your team's next war starts.")
                    lines.append(line)
                elif saved and active_rows:
                    lines.append(f"🏖️ Excused {detail}.")
                elif saved:
                    lines.append(
                        f"ℹ️ Saved {detail}. No active war right now; it will "
                        "apply when your team's next war starts.")
                elif outcome.get("failed"):
                    lines.append(
                        f"❌ Couldn't save {detail} — the war update failed. "
                        "Try again in a moment.")
                else:
                    lines.append(
                        f"❌ Couldn't save {detail} — no war row exists for "
                        "your team's channel yet. Ask staff to start the war "
                        "with `!war defence ends <time>` or link the team's "
                        "war channel.")
        any_saved = any(outcome.get("saved") for outcome in outcomes)
        if result["failed"] and (any_saved or not result["entries"]):
            lines.append(
                "❌ Some wars couldn't be updated — post again or check "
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
