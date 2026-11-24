"""Pure maze alert timing helpers (stdlib only, unit-testable offline)."""

from datetime import datetime, timedelta, timezone
from typing import Any, Iterable


def parse_time(value: Any) -> datetime:
    """Parse an ISO timestamp (with or without Z) into an aware UTC datetime."""
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    text = str(value or "").strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    parsed = datetime.fromisoformat(text)
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def moment_key(event_id: int, percent: str, at_iso: str) -> str:
    return f"{event_id}:{percent}:{at_iso}"


def due_moments(
    moments: Iterable[dict],
    now: datetime,
    sent: Iterable[str],
    grace_minutes: int = 60,
    event_id: int = 0,
) -> list[dict]:
    """Moments whose time has passed (inside the grace window) and not yet sent."""
    sent_set = set(sent or [])
    grace = timedelta(minutes=grace_minutes)
    due: list[dict] = []
    for moment in moments or []:
        try:
            at = parse_time(moment.get("at"))
        except (TypeError, ValueError):
            continue
        if at > now or (now - at) > grace:
            continue
        if moment_key(event_id, str(moment.get("percent", "")), str(moment.get("at", ""))) in sent_set:
            continue
        due.append(moment)
    return due


def stale_moments(
    moments: Iterable[dict],
    now: datetime,
    sent: Iterable[str] = (),
    grace_minutes: int = 60,
    event_id: int = 0,
) -> list[tuple[dict, int]]:
    """Moments already too old to send: (moment, minutes_late) pairs.

    These are the moments due_moments deliberately drops (a bot restart or one
    long reconcile gap loses anything older than the grace window). Kept pure
    and separate so the caller can log the drop without duplicating the timing
    rules.
    """
    sent_set = set(sent or [])
    grace = timedelta(minutes=grace_minutes)
    stale: list[tuple[dict, int]] = []
    for moment in moments or []:
        try:
            at = parse_time(moment.get("at"))
        except (TypeError, ValueError):
            continue
        late = now - at
        if late <= grace:
            continue
        key = moment_key(
            event_id, str(moment.get("percent", "")), str(moment.get("at", ""))
        )
        if key in sent_set:
            continue
        stale.append((moment, int(late.total_seconds() // 60)))
    return stale


def next_moments(
    moments: Iterable[dict], now: datetime, limit: int = 3
) -> list[tuple[dict, datetime]]:
    future: list[tuple[dict, datetime]] = []
    for moment in moments or []:
        try:
            at = parse_time(moment.get("at"))
        except (TypeError, ValueError):
            continue
        if at > now:
            future.append((moment, at))
    future.sort(key=lambda item: item[1])
    return future[:limit]
