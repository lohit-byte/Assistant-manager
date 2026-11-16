"""DM Progressive Islands skip-time pings to Player Pass holders.

Schedules are generated in the web app and stored as steps on
`island_schedules`; this cog only reads them, so there is one algorithm.
"""

import asyncio
from datetime import datetime, timezone

import discord
from discord.ext import commands

from database import supabase
from island_logic import due_steps, next_pings, parse_time, ping_key
from pass_logic import pass_active

RECONCILE_SECONDS = 60


def _epoch(value: datetime) -> int:
    return int(value.timestamp())


class ProgressiveIslands(commands.Cog):
    def __init__(self, bot: commands.Bot):
        self.bot = bot
        self._task: asyncio.Task | None = None

    async def cog_load(self):
        self._task = asyncio.create_task(self._loop())

    async def cog_unload(self):
        if self._task:
            self._task.cancel()

    async def _loop(self):
        await self.bot.wait_until_ready()
        while True:
            try:
                await self._reconcile()
            except asyncio.CancelledError:
                raise
            except Exception as error:  # never kill the loop
                print(f"Island reconcile failed: {error!r}")
            await asyncio.sleep(RECONCILE_SECONDS)

    # ------------------------------------------------------------- queries

    def _fetch_events(self):
        return (
            supabase.table("island_events")
            .select("*")
            .eq("published", True)
            .execute()
            .data
        )

    def _fetch_schedules(self, event_ids):
        return (
            supabase.table("island_schedules")
            .select("*")
            .eq("published", True)
            .in_("event_id", event_ids)
            .execute()
            .data
        )

    def _fetch_subscriptions(self, event_ids):
        return (
            supabase.table("island_subscriptions")
            .select("*")
            .in_("event_id", event_ids)
            .execute()
            .data
        )

    def _fetch_passes(self):
        return (
            supabase.table("player_passes")
            .select("*")
            .eq("status", "active")
            .in_("kind", ["player_monthly", "player_yearly"])
            .execute()
            .data
        )

    def _save_progress(self, sub, sent, last_error):
        supabase.table("island_subscriptions").update(
            {"sent_pings": sent[-200:], "last_error": last_error}
        ).eq("id", sub["id"]).execute()

    # ----------------------------------------------------------- delivery

    async def _deliver(self, discord_id, text: str) -> tuple[bool, str | None]:
        try:
            user = self.bot.get_user(int(discord_id))
            if user is None:
                user = await self.bot.fetch_user(int(discord_id))
        except discord.HTTPException as error:
            return False, f"could not fetch user: {error}"
        try:
            await user.send(text)
        except discord.HTTPException as error:
            return False, f"DM failed: {error}"
        return True, None

    @staticmethod
    def _message(event, schedule, step, total: int) -> str:
        is_skip = step.get("kind") == "skip"
        action = "Skip" if is_skip else "Collect"
        gems = step.get("gems")
        if is_skip and isinstance(gems, int):
            gem_line = f"Expected gems: ~{gems}\n"
        elif is_skip:
            gem_line = "Claim price shown in game.\n"
        else:
            gem_line = "Collect now — no gems required.\n"
        return (
            f"⏱ **{action} {step.get('seq')}/{total} — {step.get('node_label')}** "
            f"({schedule.get('name')}, target {schedule.get('target_index')})\n"
            f"{event.get('title', 'Progressive Islands')} · {gem_line}"
            "Pings arrive ~2 minutes after the collection window."
        )

    # ---------------------------------------------------------- reconcile

    async def _reconcile(self):
        now = datetime.now(timezone.utc)
        events = await asyncio.to_thread(self._fetch_events)
        events = [
            event
            for event in events
            if parse_time(event["event_end"]) > now
        ]
        if not events:
            return

        passes = await asyncio.to_thread(self._fetch_passes)
        if not passes:
            return
        by_user: dict[str, list[dict]] = {}
        for row in passes:
            by_user.setdefault(str(row["discord_id"]), []).append(row)

        event_ids = [event["id"] for event in events]
        schedule_rows, subscription_rows = await asyncio.gather(
            asyncio.to_thread(self._fetch_schedules, event_ids),
            asyncio.to_thread(self._fetch_subscriptions, event_ids),
        )
        schedules_by_id = {row["id"]: row for row in schedule_rows}

        for sub in subscription_rows:
            if sub.get("pings_enabled") is False:
                continue
            event = next((item for item in events if item["id"] == sub["event_id"]), None)
            if event is None:
                continue
            if not pass_active(by_user.get(str(sub["discord_id"]), []), now):
                continue

            schedule = schedules_by_id.get(sub.get("schedule_id"))
            if schedule is None:
                continue

            sent = list(sub.get("sent_pings") or [])
            due = due_steps(
                schedule.get("steps") or [],
                parse_time(event["event_start"]),
                int(schedule.get("revision") or 1),
                now,
                sent,
            )
            if not due:
                continue

            steps = schedule.get("steps") or []
            new_keys: list[str] = []
            last_error = None
            for step in due:
                ok, error = await self._deliver(
                    sub["discord_id"],
                    self._message(event, schedule, step, len(steps)),
                )
                if ok:
                    new_keys.append(
                        ping_key(int(schedule.get("revision") or 1), int(step.get("seq") or 0))
                    )
                else:
                    last_error = (error or "DM failed")[:200]

            if new_keys or last_error:
                await asyncio.to_thread(self._save_progress, sub, sent + new_keys, last_error)

    # ------------------------------------------------------------- command

    @commands.command(name="island", aliases=["pi", "progressive"])
    async def island(self, ctx: commands.Context, action: str = None):
        """Show your Player Pass state and your next island pings."""
        action = (action or "status").lower()
        if action not in ("status", "help"):
            return await ctx.send("Usage: `!island status`")

        now = datetime.now(timezone.utc)
        user_id = str(ctx.author.id)

        try:
            my_passes = await asyncio.to_thread(
                lambda: supabase.table("player_passes")
                .select("*")
                .eq("discord_id", user_id)
                .execute()
                .data
            )
            events = await asyncio.to_thread(self._fetch_events)
            my_subs = await asyncio.to_thread(
                lambda: supabase.table("island_subscriptions")
                .select("*")
                .eq("discord_id", user_id)
                .execute()
                .data
            )
        except Exception as error:
            return await ctx.send(f"❌ Could not read your pass: {error}")

        active = pass_active(my_passes or [], now)
        live = [event for event in events or [] if parse_time(event["event_end"]) > now]

        embed = discord.Embed(
            title="🏝️ Progressive Islands",
            color=discord.Color.green() if active else discord.Color.light_grey(),
        )
        embed.add_field(
            name="Player Pass",
            value="✅ Active" if active else "❌ Not active — start one at /player",
            inline=False,
        )

        if not live:
            embed.add_field(name="Event", value="No island event is live right now.", inline=False)
            return await ctx.send(embed=embed)

        for event in live[:3]:
            sub = next((row for row in my_subs or [] if row["event_id"] == event["id"]), None)
            if not sub:
                embed.add_field(
                    name=event.get("title", "Event"),
                    value="No schedule chosen yet — pick one at /player/hub",
                    inline=False,
                )
                continue
            schedule = await asyncio.to_thread(
                lambda sid=sub.get("schedule_id"): supabase.table("island_schedules")
                .select("*")
                .eq("id", sid)
                .limit(1)
                .execute()
                .data
            )
            schedule = (schedule or [None])[0]
            if not schedule:
                embed.add_field(
                    name=event.get("title", "Event"),
                    value="Your schedule was replaced — pick a new one at /player/hub",
                    inline=False,
                )
                continue
            upcoming = next_pings(
                schedule.get("steps") or [],
                parse_time(event["event_start"]),
                now,
                3,
            )
            lines = [
                f"Schedule **{schedule.get('name')}** · {len(upcoming)} upcoming pings"
                if upcoming
                else f"Schedule **{schedule.get('name')}** · no upcoming pings"
            ]
            for step, at in upcoming:
                lines.append(
                    f"• {step.get('node_label')} at <t:{_epoch(at)}:R> (<t:{_epoch(at)}:t>)"
                )
            embed.add_field(
                name=event.get("title", "Event"), value="\n".join(lines)[:1024], inline=False
            )

        await ctx.send(embed=embed)


async def setup(bot: commands.Bot):
    await bot.add_cog(ProgressiveIslands(bot))
