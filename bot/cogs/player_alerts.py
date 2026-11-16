"""Per-player DM alerts for the Player Pass (maze + Progressive Islands).

One entitlement covers both products: any active ``player_passes`` row of kind
``player_monthly``/``player_yearly``, including the 7-day individual trial
(``external_ref = 'trial:<discord_id>'``). The pass is re-checked on every
delivery attempt, so DMs stop the moment it expires or is revoked.

Everything here is a DM: no guild channel and no server plan is required.
Maze delivery shares the one platform calendar with the team product: only
`status='confirmed'` `maze_events` rows are alerted, and their discount moments
are derived from the built-in `maze_timing.windows` ladder (the calendar has no
per-event moments). Island delivery reads the dashboard-generated
`island_schedules.steps`. Dedupe lives in `maze_subscriptions.sent_moments` /
`island_subscriptions.sent_pings` so a bot restart never sends twice.
"""

import asyncio
from datetime import datetime, timezone

from discord.ext import commands

from database import supabase
from island_logic import due_steps, parse_time, ping_key
from maze_logic import due_moments, moment_key, parse_time as parse_discount_time
from maze_timing import WINDOWS_7D, parse_windows, validate_windows, windows
from pass_logic import active_holder_ids, pass_active

RECONCILE_SECONDS = 60
GRACE_MINUTES = 60
SENT_CAP = 200


def _epoch(value: datetime) -> int:
    return int(value.timestamp())


def _short_error(error: BaseException | str) -> str:
    text = str(error) or error.__class__.__name__
    return text[:200]


def _live_event(event: dict, now: datetime) -> bool:
    """An event still inside (or within the grace of) its window."""
    try:
        return parse_time(event.get("event_end")) > now
    except (TypeError, ValueError):
        return False


class PlayerAlerts(commands.Cog):
    """DM discount moments and skip-time pings to active Player Pass holders."""

    def __init__(self, bot: commands.Bot):
        self.bot = bot
        self._task: asyncio.Task | None = None

    async def cog_load(self):
        self._task = asyncio.create_task(self._loop())

    async def cog_unload(self):
        if self._task:
            self._task.cancel()
            self._task = None

    async def _loop(self):
        await self.bot.wait_until_ready()
        while True:
            try:
                await self._reconcile()
            except asyncio.CancelledError:
                raise
            except Exception as error:  # a bad row must never kill the loop
                print(f"Player alert reconcile failed: {error!r}")
            await asyncio.sleep(RECONCILE_SECONDS)

    # -------------------------------------------------------------- queries

    @staticmethod
    def _fetch_published(table: str) -> list[dict]:
        return (
            supabase.table(table).select("*").eq("published", True).execute().data or []
        )

    @staticmethod
    def _fetch_confirmed_maze_events() -> list[dict]:
        """The shared platform calendar: scheduled predictions and cancelled rows skipped."""
        return (
            supabase.table("maze_events")
            .select("*")
            .eq("status", "confirmed")
            .execute()
            .data
            or []
        )

    @staticmethod
    def _fetch_windows_spec():
        """The operator's discount ladder from ``maze_settings`` row id=1.

        Same source the team ``MazeTracker`` uses: staff edit it from the
        dashboard / `!maze windows set`, and NULL or an invalid table means the
        built-in ``WINDOWS_7D``. A missing table (deploy before the migration)
        also falls back instead of breaking alerts.
        """
        try:
            rows = (
                supabase.table("maze_settings")
                .select("windows")
                .eq("id", 1)
                .limit(1)
                .execute()
                .data
                or []
            )
        except Exception as error:
            print(f"Maze settings lookup failed ({error!r}); using the built-in schedule.")
            return WINDOWS_7D
        spec = parse_windows(rows[0].get("windows")) if rows else None
        if spec is None:
            return WINDOWS_7D
        problem = validate_windows(spec)
        if problem:
            print(f"Ignoring the edited maze windows ({problem}); using the built-in schedule.")
            return WINDOWS_7D
        return spec

    @staticmethod
    def _fetch_passes() -> list[dict]:
        return (
            supabase.table("player_passes")
            .select("*")
            .eq("status", "active")
            .execute()
            .data
            or []
        )

    @staticmethod
    def _fetch_rows(table: str, column: str, values: list) -> list[dict]:
        return (
            supabase.table(table).select("*").in_(column, list(values)).execute().data
            or []
        )

    @staticmethod
    def _ensure_maze_subscription(event_id: int, discord_id: int):
        """The player's maze subscription for the event, created on first delivery.

        A missing row means "alerts on": the Player Pass includes maze DMs, and
        the hub only writes rows when the player changes a toggle. Creating it
        here also gives the delivery a place to record `sent_moments`.
        """
        def read():
            return (
                supabase.table("maze_subscriptions")
                .select("*")
                .eq("event_id", event_id)
                .eq("discord_id", discord_id)
                .limit(1)
                .execute()
                .data
            )

        rows = read()
        if rows:
            return rows[0]
        try:
            inserted = (
                supabase.table("maze_subscriptions")
                .insert(
                    {
                        "discord_id": discord_id,
                        "event_id": event_id,
                        "alerts_enabled": True,
                        "sent_moments": [],
                    }
                )
                .execute()
                .data
            )
        except Exception as error:
            print(f"Could not create maze subscription for {discord_id}: {error!r}")
            inserted = None
        if inserted:
            return inserted[0]
        rows = read()
        return rows[0] if rows else None

    @staticmethod
    def _save_maze_progress(event_id: int, discord_id: int, sent: list, last_error):
        supabase.table("maze_subscriptions").update(
            {"sent_moments": list(sent)[-SENT_CAP:], "last_error": last_error}
        ).eq("event_id", event_id).eq("discord_id", discord_id).execute()

    @staticmethod
    def _save_island_progress(event_id: int, discord_id: int, sent: list, last_error):
        supabase.table("island_subscriptions").update(
            {"sent_pings": list(sent)[-SENT_CAP:], "last_error": last_error}
        ).eq("event_id", event_id).eq("discord_id", discord_id).execute()

    # ------------------------------------------------------------- delivery

    async def _deliver(self, discord_id, text: str) -> tuple[bool, str | None]:
        """DM one player; failures become a short `last_error`, never an exception."""
        try:
            user_id = int(discord_id)
            user = self.bot.get_user(user_id)
            if user is None:
                user = await self.bot.fetch_user(user_id)
            if user is None:
                return False, "Discord user not found"
            await user.send(text)
            return True, None
        except Exception as error:  # blocked DMs, missing user, Discord outage
            return False, _short_error(error)

    @staticmethod
    def _maze_name(event: dict) -> str:
        """Human name for the shared calendar row: its note, else type + date."""
        note = (event.get("note") or "").strip()
        if note:
            return note
        label = "3-day" if str(event.get("maze_type") or "7d").lower() == "3d" else "7-day"
        try:
            started = parse_discount_time(event.get("event_start"))
            return f"{label} maze · {started:%d %b %Y}"
        except (TypeError, ValueError):
            return f"{label} maze"

    @staticmethod
    def _maze_moments(event: dict, spec=None) -> list[dict]:
        """Discount moments of a calendar event, from the operator's ladder or the built-in one."""
        try:
            start = parse_time(event.get("event_start"))
        except (TypeError, ValueError):
            return []
        return [
            {"percent": window.percent, "at": window.start.isoformat()}
            for window in windows(start, spec or WINDOWS_7D)
        ]

    @staticmethod
    def _maze_message(event: dict, moment: dict) -> str:
        percent = moment.get("percent", "?")
        title = PlayerAlerts._maze_name(event)
        try:
            when = _epoch(parse_discount_time(moment.get("at")))
            timing = f" (started <t:{when}:t>)"
        except (TypeError, ValueError):
            timing = ""
        return (
            f"🗺️ **Maze {percent} discount** — {title}\n"
            f"The discount is live now{timing}.\n"
            "Spend your Maze Coins before it ends."
        )

    @staticmethod
    def _island_message(event: dict, schedule: dict, step: dict, total: int) -> str:
        action = "Skip" if step.get("kind") == "skip" else "Collect"
        gems = step.get("gems")
        if step.get("kind") == "skip" and isinstance(gems, int):
            gem_line = f"Expected gems: ~{gems}"
        elif step.get("kind") == "skip":
            gem_line = "Claim price shown in game."
        else:
            gem_line = "Collect now — no gems required."
        return (
            f"⏱ **{action} {step.get('seq')}/{total} — {step.get('node_label')}** "
            f"({schedule.get('name')}, target {schedule.get('target_index')})\n"
            f"{event.get('title') or 'Progressive Islands'} · {gem_line}\n"
            "Pings arrive ~2 minutes after the collection window."
        )

    # ------------------------------------------------------------ reconcilers

    async def _reconcile(self):
        now = datetime.now(timezone.utc)
        await self._reconcile_maze(now)
        await self._reconcile_islands(now)

    async def _reconcile_maze(self, now: datetime):
        events, spec = await asyncio.gather(
            asyncio.to_thread(self._fetch_confirmed_maze_events),
            asyncio.to_thread(self._fetch_windows_spec),
        )
        events = [event for event in events if _live_event(event, now)]
        if not events:
            return

        passes = await asyncio.to_thread(self._fetch_passes)
        holders = active_holder_ids(passes, now)
        if not holders:
            return

        event_ids = [event["id"] for event in events]
        subscriptions = await asyncio.to_thread(
            self._fetch_rows, "maze_subscriptions", "event_id", event_ids
        )
        by_key = {
            (str(row.get("event_id")), str(row.get("discord_id"))): row
            for row in subscriptions
        }

        for event in events:
            event_id = int(event["id"])
            due = due_moments(
                self._maze_moments(event, spec), now, [], GRACE_MINUTES, event_id
            )
            if not due:
                continue
            for discord_id in sorted(holders):
                key = (str(event_id), str(discord_id))
                sub = by_key.get(key)
                if sub is None:
                    sub = await asyncio.to_thread(
                        self._ensure_maze_subscription, event_id, discord_id
                    )
                    if sub is None:
                        continue
                    by_key[key] = sub
                if sub.get("alerts_enabled") is False:
                    continue

                sent = list(sub.get("sent_moments") or [])
                already = set(sent)
                pending = [
                    moment
                    for moment in due
                    if moment_key(
                        event_id, str(moment.get("percent", "")), str(moment.get("at", ""))
                    )
                    not in already
                ]
                if not pending:
                    continue

                delivered: list[str] = []
                last_error = None
                for moment in pending:
                    ok, error = await self._deliver(
                        discord_id, self._maze_message(event, moment)
                    )
                    if ok:
                        delivered.append(
                            moment_key(
                                event_id,
                                str(moment.get("percent", "")),
                                str(moment.get("at", "")),
                            )
                        )
                    else:
                        last_error = error
                if not delivered and not last_error:
                    continue
                sent = sent + delivered
                await asyncio.to_thread(
                    self._save_maze_progress, event_id, discord_id, sent, last_error
                )
                sub["sent_moments"] = sent[-SENT_CAP:]
                sub["last_error"] = last_error

    async def _reconcile_islands(self, now: datetime):
        events = [
            event
            for event in await asyncio.to_thread(self._fetch_published, "island_events")
            if _live_event(event, now)
        ]
        if not events:
            return

        event_ids = [event["id"] for event in events]
        schedules, subscriptions, passes = await asyncio.gather(
            asyncio.to_thread(self._fetch_rows, "island_schedules", "event_id", event_ids),
            asyncio.to_thread(
                self._fetch_rows, "island_subscriptions", "event_id", event_ids
            ),
            asyncio.to_thread(self._fetch_passes),
        )
        if not subscriptions:
            return

        schedules_by_id = {
            str(row.get("id")): row for row in schedules if row.get("published")
        }
        events_by_id = {str(event["id"]): event for event in events}

        by_user: dict[int, list[dict]] = {}
        for row in passes:
            try:
                user_id = int(row.get("discord_id"))
            except (TypeError, ValueError):
                continue
            by_user.setdefault(user_id, []).append(row)
        if not by_user:
            return

        for sub in subscriptions:
            if sub.get("pings_enabled") is False:
                continue
            try:
                discord_id = int(sub.get("discord_id"))
                event_id = int(sub.get("event_id"))
            except (TypeError, ValueError):
                continue
            if not pass_active(by_user.get(discord_id, []), now):
                continue

            event = events_by_id.get(str(event_id))
            schedule = schedules_by_id.get(str(sub.get("schedule_id")))
            if event is None or schedule is None:
                continue

            sent = list(sub.get("sent_pings") or [])
            revision = int(schedule.get("revision") or 1)
            due = due_steps(
                schedule.get("steps") or [],
                parse_time(event.get("event_start")),
                revision,
                now,
                sent,
                GRACE_MINUTES,
            )
            if not due:
                continue

            steps = schedule.get("steps") or []
            delivered: list[str] = []
            last_error = None
            for step in due:
                ok, error = await self._deliver(
                    discord_id, self._island_message(event, schedule, step, len(steps))
                )
                if ok:
                    delivered.append(ping_key(revision, int(step.get("seq") or 0)))
                else:
                    last_error = error
            if not delivered and not last_error:
                continue
            sent = sent + delivered
            await asyncio.to_thread(
                self._save_island_progress, event_id, discord_id, sent, last_error
            )
            sub["sent_pings"] = sent[-SENT_CAP:]
            sub["last_error"] = last_error


async def setup(bot: commands.Bot):
    await bot.add_cog(PlayerAlerts(bot))
