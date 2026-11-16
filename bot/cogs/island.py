"""`!island status` — a player's Player Pass state and next island pings.

DM delivery lives in ``cogs/player_alerts.py``; this command only reads. It
works in a server or a DM and never needs a guild channel.
"""

import asyncio
from datetime import datetime, timezone

import discord
from discord.ext import commands

from database import supabase
from island_logic import next_pings, parse_time
from pass_logic import pass_active


def _epoch(value: datetime) -> int:
    return int(value.timestamp())


class ProgressiveIslands(commands.Cog):
    def __init__(self, bot: commands.Bot):
        self.bot = bot

    @staticmethod
    def _fetch_published_events():
        return (
            supabase.table("island_events")
            .select("*")
            .eq("published", True)
            .execute()
            .data
            or []
        )

    @commands.command(name="island", aliases=["pi", "progressive"])
    async def island(self, ctx: commands.Context, action: str = None):
        """Show your Player Pass state and your next island pings."""
        action = (action or "status").lower()
        if action not in ("status", "help"):
            return await ctx.send("Usage: `!island status`")

        now = datetime.now(timezone.utc)
        user_id = str(ctx.author.id)

        def fetch_my_passes():
            return (
                supabase.table("player_passes")
                .select("*")
                .eq("discord_id", user_id)
                .execute()
                .data
            )

        def fetch_my_subscriptions():
            return (
                supabase.table("island_subscriptions")
                .select("*")
                .eq("discord_id", user_id)
                .execute()
                .data
            )

        try:
            my_passes = await asyncio.to_thread(fetch_my_passes)
            events = await asyncio.to_thread(self._fetch_published_events)
            my_subs = await asyncio.to_thread(fetch_my_subscriptions)
        except Exception as error:
            return await ctx.send(f"❌ Could not read your pass: {error}")

        active = pass_active(my_passes or [], now)
        live = [
            event
            for event in events or []
            if parse_time(event.get("event_end")) > now
        ]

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
            sub = next(
                (row for row in my_subs or [] if row.get("event_id") == event["id"]), None
            )
            if not sub:
                embed.add_field(
                    name=event.get("title", "Event"),
                    value="No schedule chosen yet — pick one at /player/hub",
                    inline=False,
                )
                continue

            def fetch_schedule(schedule_id=sub.get("schedule_id")):
                return (
                    supabase.table("island_schedules")
                    .select("*")
                    .eq("id", schedule_id)
                    .limit(1)
                    .execute()
                    .data
                )

            rows = await asyncio.to_thread(fetch_schedule)
            schedule = rows[0] if rows else None
            if not schedule:
                embed.add_field(
                    name=event.get("title", "Event"),
                    value="Your schedule was replaced — pick a new one at /player/hub",
                    inline=False,
                )
                continue

            upcoming = next_pings(
                schedule.get("steps") or [], parse_time(event["event_start"]), now, 3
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
                name=event.get("title", "Event"),
                value="\n".join(lines)[:1024],
                inline=False,
            )

        await ctx.send(embed=embed)


async def setup(bot: commands.Bot):
    await bot.add_cog(ProgressiveIslands(bot))
