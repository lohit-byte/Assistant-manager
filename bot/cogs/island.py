"""`!island status` — a player's island plan and next pings.

The plan is created on the island page (target node + the least-gem path); this
command only reads it. DM delivery lives in ``cogs/player_alerts.py``. It works
in a server or a DM and never needs a guild channel; in a DM a Player Pass is
required (``entitlement.player_pass_required``).
"""

import asyncio
from datetime import datetime, timezone

import discord
from discord.ext import commands

import entitlement
from database import supabase
from island_logic import next_pings, parse_time, target_label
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

    @staticmethod
    def _fetch_my_passes(discord_id: str):
        return (
            supabase.table("player_passes")
            .select("*")
            .eq("discord_id", discord_id)
            .execute()
            .data
            or []
        )

    @staticmethod
    def _fetch_my_plans(discord_id: str):
        return (
            supabase.table("island_player_plans")
            .select("*")
            .eq("discord_id", discord_id)
            .execute()
            .data
            or []
        )

    @commands.command(name="island", aliases=["pi", "progressive"])
    @entitlement.player_pass_required()
    async def island(self, ctx: commands.Context, action: str = None):
        """Show your island target and your next pings."""
        action = (action or "status").lower()
        if action == "help":
            from cogs.help import build_dm_topic

            return await ctx.send(embed=build_dm_topic("island"))
        if action != "status":
            return await ctx.send("Usage: `!island status`")

        now = datetime.now(timezone.utc)
        user_id = str(ctx.author.id)

        try:
            my_passes = await asyncio.to_thread(self._fetch_my_passes, user_id)
            events = await asyncio.to_thread(self._fetch_published_events)
            my_plans = await asyncio.to_thread(self._fetch_my_plans, user_id)
        except Exception as error:
            return await ctx.send(f"❌ Could not read your island plan: {error}")

        active = pass_active(my_passes or [], now)
        live = [
            event for event in events or [] if parse_time(event.get("event_end")) > now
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
            plan = next(
                (row for row in my_plans or [] if str(row.get("event_id")) == str(event["id"])),
                None,
            )
            name = event.get("title", "Event")
            if not plan:
                slug = event.get("slug") or ""
                link = entitlement.player_url("/player/islands/" + slug)
                embed.add_field(
                    name=name,
                    value=f"No plan yet — set your target node at\n{link}",
                    inline=False,
                )
                continue

            target = target_label(event.get("ladder"), plan.get("target_index"))
            gems = plan.get("total_gems")
            gem_line = f"~{gems} gems" if isinstance(gems, int) else "gem price not captured"
            try:
                upcoming = next_pings(
                    plan.get("steps") or [], parse_time(plan.get("plan_started_at")), now, 3
                )
            except (TypeError, ValueError):
                upcoming = []

            lines = [
                f"Target **{target}** (node {plan.get('target_index')}) · {gem_line}"
                f" · revision {plan.get('revision') or 1}"
                + ("" if plan.get("pings_enabled", True) else " · pings off")
            ]
            for step, at in upcoming:
                lines.append(
                    f"• {step.get('node_label')} at <t:{_epoch(at)}:R> (<t:{_epoch(at)}:t>)"
                )
            if not upcoming:
                lines.append("• No upcoming pings — rebuild the plan on the dashboard.")
            embed.add_field(name=name, value="\n".join(lines)[:1024], inline=False)

        await ctx.send(embed=embed)


async def setup(bot: commands.Bot):
    await bot.add_cog(ProgressiveIslands(bot))
