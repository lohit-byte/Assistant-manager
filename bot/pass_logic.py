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
