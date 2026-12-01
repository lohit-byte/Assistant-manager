"""Player Pass entitlement helpers shared by the bot cogs (stdlib only)."""

from datetime import datetime, timezone
from typing import Any, Iterable

ACTIVE_KINDS = {"player_monthly", "player_yearly"}


def _parse(value: Any) -> datetime | None:
    if value in (None, ""):
        return None
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    text = str(value).strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    parsed = datetime.fromisoformat(text)
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def pass_active(passes: Iterable[dict], now: datetime) -> bool:
    """True when any Player Pass row is active at `now`."""
    for row in passes or []:
        if row.get("status") != "active":
            continue
        if row.get("kind") not in ACTIVE_KINDS:
            continue
        try:
            starts = _parse(row.get("starts_at"))
            expires = _parse(row.get("expires_at"))
        except (TypeError, ValueError):
            continue
        if starts and starts > now:
            continue
        if expires and expires <= now:
            continue
        return True
    return False


def compact_discord_id(value: Any) -> int | None:
    """Parse a stored Discord id (BIGINT or string) into an int, else None."""
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def active_holder_ids(passes: Iterable[dict], now: datetime) -> set[int]:
    """Discord ids that may receive player DMs at `now`.

    A paid pass and the 14-day trial (``external_ref='trial:<id>'``) are the same
    entitlement: any row that ``pass_active`` accepts makes its Discord id a
    holder. Rows with no usable Discord id are ignored.
    """
    grouped: dict[int, list[dict]] = {}
    for row in passes or []:
        discord_id = compact_discord_id(row.get("discord_id"))
        if discord_id is None:
            continue
        grouped.setdefault(discord_id, []).append(row)
    return {
        discord_id
        for discord_id, rows in grouped.items()
        if pass_active(rows, now)
    }
