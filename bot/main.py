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
    await sync_guild_members(member.guild)


@bot.event
async def on_member_remove(member):
    await sync_guild_members(member.guild)


@bot.event
async def on_member_update(before, after):
    if (
        before.roles != after.roles
        or before.guild_permissions.value != after.guild_permissions.value
    ):
        await sync_guild_members(after.guild)


@bot.event
async def on_guild_role_update(before, after):
    # A renamed/deleted role can drop or add staff access; re-check the guild.
    await sync_guild_members(after.guild)


@bot.event
async def on_guild_remove(guild):
    # The bot no longer mirrors this guild, so drop its dashboard membership rows.
    # A stale staff row would otherwise keep RLS write access for a server that
    # removed the bot.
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

    # Help must stay reachable when a trial expires so people can find support.
    # That includes the per-cog help pages (`!war help`, `!maze help`).
    if ctx.command is not None:
        name = ctx.command.name
        if name in ("help", "pass"):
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
