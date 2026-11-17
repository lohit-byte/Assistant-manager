"""Individual player commands that work in a direct message.

`!pass` is the entry point: anyone can DM it and it names the pass state plus the
dashboard link. A plain DM (no command prefix) gets one onboarding/lock reply per
hour, so "anyone can talk to the bot" always receives a useful answer without
spamming a player who keeps chatting.

This cog is deliberately thin: entitlement truth lives in ``entitlement.py`` and
the DM ping delivery lives in ``cogs/player_alerts.py``.
"""

import asyncio
import time
from datetime import datetime, timezone

import discord
from discord.ext import commands

import entitlement

ONBOARD_INTERVAL_SECONDS = 3600

# One reply per player per hour, in memory: the process restarting is harmless.
_last_reply: dict[int, float] = {}

HELP_HINT = (
    "💬 I work in DMs. Try `!island status`, `!maze status` or `!pass` — "
    "or open your dashboard:\n"
)


class PlayerPass(commands.Cog):
    def __init__(self, bot: commands.Bot):
        self.bot = bot

    @commands.command(name="pass", aliases=["mypass", "trial"])
    async def pass_command(self, ctx: commands.Context):
        """Your Player Pass: state, days left and the dashboard link."""
        state = await asyncio.to_thread(
            entitlement.player_state, str(ctx.author.id), datetime.now(timezone.utc)
        )
        active = state["state"] == entitlement.ACTIVE
        embed = discord.Embed(
            title="🎫 Player Pass",
            color=discord.Color.green() if active else discord.Color.light_grey(),
        )
        if active:
            embed.description = entitlement.active_line(state)
            if state.get("expires_at"):
                embed.add_field(name="Expiry", value=_stamp(state["expires_at"]), inline=True)
            embed.add_field(
                name="Plan",
                value="trial" if state.get("is_trial") else (state.get("kind") or "—"),
                inline=True,
            )
        elif state["state"] == entitlement.UNLINKED:
            embed.description = entitlement.link_message()
        elif state["state"] == entitlement.ENDED:
            embed.description = entitlement.subscribe_message()
        else:
            embed.description = entitlement.fail_message()
        embed.set_footer(text="One pass covers maze discount DMs and every island event.")
        await ctx.send(embed=embed)

    @commands.Cog.listener()
    async def on_message(self, message: discord.Message):
        """A plain DM (not a command) gets one helpful reply per hour."""
        if message.author.bot or message.guild is not None:
            return
        text = (message.content or "").strip()
        if not text or text.startswith("!"):
            return

        now = time.monotonic()
        if now - _last_reply.get(message.author.id, 0.0) < ONBOARD_INTERVAL_SECONDS:
            return

        state = await asyncio.to_thread(
            entitlement.player_state, str(message.author.id), datetime.now(timezone.utc)
        )
        if state["state"] == entitlement.ACTIVE:
            reply = HELP_HINT + entitlement.player_url("/player/hub")
        else:
            reply = entitlement.state_message(state)

        try:
            await message.channel.send(reply)
        except discord.HTTPException:
            return
        _last_reply[message.author.id] = now


def _stamp(value) -> str:
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return f"<t:{int(parsed.timestamp())}:D>"
    except (TypeError, ValueError):
        return "—"


async def setup(bot: commands.Bot):
    await bot.add_cog(PlayerPass(bot))
