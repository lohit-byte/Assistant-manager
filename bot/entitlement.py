"""Player Pass entitlement for the commands a player uses in a direct message.

One entitlement covers the individual product: any active ``player_passes`` row
— a paid ``player_monthly`` / ``player_yearly`` or the one-time 14-day trial,
whose ``external_ref`` starts with ``trial:``. The Discord account *is* the
identity: the dashboard proves ownership with Discord OAuth and
``current_discord_id()`` maps it to the same id the bot sees in a DM, so the bot
only has to look up rows for ``ctx.author.id``. There is no separate link code.

A guild command is never gated here. Servers keep their own plan gate in
``bot/main.py``; this module only guards DM usage, which is the DM-first
product's paywall.
"""

import asyncio
import os
from datetime import datetime, timezone

from discord.ext import commands

from database import supabase
from island_logic import parse_time
from pass_logic import pass_active

DEFAULT_DASHBOARD_URL = "https://drlohithealth.com"
TRIAL_REF_PREFIX = "trial:"
DAY_SECONDS = 86_400

# ``player_state`` outcomes.
UNLINKED = "unlinked"
ACTIVE = "active"
ENDED = "ended"
UNKNOWN = "unknown"


def dashboard_base() -> str:
    """The public dashboard base URL, without a trailing slash."""
    base = (os.getenv("DASHBOARD_URL") or "").strip().rstrip("/")
    return base or DEFAULT_DASHBOARD_URL


def player_url(path: str = "/player") -> str:
    if not path.startswith("/"):
        path = "/" + path
    return f"{dashboard_base()}{path}"


def _fetch_rows(discord_id) -> list[dict]:
    return (
        supabase.table("player_passes")
        .select("*")
        .eq("discord_id", str(discord_id))
        .execute()
        .data
        or []
    )


def _expiry(row: dict) -> datetime | None:
    try:
        return parse_time(row.get("expires_at"))
    except (TypeError, ValueError):
        return None


def _pick_row(rows: list[dict], now: datetime) -> dict:
    """The most useful row: the active one with the furthest expiry, else the newest."""
    active_rows = [row for row in rows if _is_single_active(row, now)]
    pool = active_rows or rows
    return max(
        pool,
        key=lambda row: (_expiry(row) or datetime.min.replace(tzinfo=timezone.utc), row.get("id") or 0),
    )


def _is_single_active(row: dict, now: datetime) -> bool:
    return pass_active([row], now)


def _days_left(row: dict, now: datetime) -> int | None:
    expires = _expiry(row)
    if expires is None:
        return None
    return max(0, -(-int((expires - now).total_seconds()) // DAY_SECONDS))


def player_state(discord_id, now: datetime | None = None, fetch=None) -> dict:
    """Classify a Discord id's Player Pass at ``now``.

    Returns ``state`` in {unlinked, active, ended, unknown} plus the chosen row's
    kind/expiry/days_left/is_trial for the copy. ``fetch`` is injectable for tests.
    A database failure is reported as ``unknown`` (never as an expired pass) so the
    player is told to retry instead of being told to pay.
    """
    now = now or datetime.now(timezone.utc)
    loader = fetch or _fetch_rows
    try:
        rows = loader(discord_id) or []
    except Exception as error:  # a bad lookup must not read as "trial over"
        print(f"Player pass lookup failed for {discord_id}: {error!r}")
        return _empty(UNKNOWN, rows=[])

    if not rows:
        return _empty(UNLINKED, rows=[])

    row = _pick_row(rows, now)
    is_active = pass_active(rows, now)
    return {
        "state": ACTIVE if is_active else ENDED,
        "kind": row.get("kind"),
        "expires_at": row.get("expires_at"),
        "days_left": _days_left(row, now) if is_active else 0,
        "is_trial": is_trial_row(row),
        "rows": rows,
    }


def _empty(state: str, rows: list[dict]) -> dict:
    return {
        "state": state,
        "kind": None,
        "expires_at": None,
        "days_left": None,
        "is_trial": False,
        "rows": rows,
    }


def is_trial_row(row: dict) -> bool:
    """True for the one-time 14-day trial row (``source='manual'`` + ``trial:<id>``)."""
    return (
        row.get("source") == "manual"
        and isinstance(row.get("external_ref"), str)
        and row["external_ref"].startswith(TRIAL_REF_PREFIX)
    )


def link_message() -> str:
    return (
        "👋 First time here? Link your Discord on the dashboard — signing in with "
        "this same Discord account lets you start your 14-day free trial (press Start my free trial):\n"
        f"{player_url('/player')}"
    )


def subscribe_message() -> str:
    return (
        "🔒 Your trial has ended. Please visit the dashboard to continue:\n"
        f"{player_url('/player')}"
    )


def fail_message() -> str:
    return "❌ I couldn't check your Player Pass right now. Please try again in a minute."


def state_message(state: dict) -> str:
    """The single reply for a blocked DM command."""
    kind = state.get("state")
    if kind == UNLINKED:
        return link_message()
    if kind == ENDED:
        return subscribe_message()
    return fail_message()


def active_line(state: dict) -> str:
    """One line describing an active pass, for ``!pass`` and ``!island`` embeds."""
    if state.get("state") != ACTIVE:
        return "❌ No active Player Pass"
    kind = state.get("kind")
    label = "trial" if state.get("is_trial") else (
        "yearly" if kind == "player_yearly" else "monthly" if kind == "player_monthly" else kind
    )
    days = state.get("days_left")
    left = f"{days} day{'s' if days != 1 else ''} left" if days is not None else "no expiry"
    return f"✅ Player Pass active ({label}) · {left}"


async def player_pass_predicate(ctx) -> bool:
    """Guild commands pass straight through; DM commands need an active pass."""
    if ctx.guild is not None:
        return True

    state = await asyncio.to_thread(
        player_state, str(ctx.author.id), datetime.now(timezone.utc)
    )
    if state["state"] == ACTIVE:
        return True

    await ctx.send(state_message(state))
    raise commands.CheckFailure("player pass required")


async def dm_pass_allows(ctx) -> bool:
    """Non-raising form of the gate, for a command that gates only its DM branch.

    Sends the refusal copy itself (exactly like the decorator) and returns False,
    so a group command can keep free subcommands such as ``help``.
    """
    try:
        return await player_pass_predicate(ctx)
    except commands.CheckFailure:
        return False


def player_pass_required():
    """Check decorator for a command that must also work in a DM."""
    return commands.check(player_pass_predicate)
