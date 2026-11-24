"""Pure Progressive Islands ping timing helpers (stdlib only, unit-testable offline)."""

from datetime import datetime, timedelta, timezone
from typing import Any, Iterable

PING_CUSHION_MINUTES = 2
DEFAULT_GRACE_MINUTES = 60


def parse_time(value: Any) -> datetime:
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    text = str(value or "").strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    parsed = datetime.fromisoformat(text)
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def ping_key(revision: int, seq: int) -> str:
    return f"{revision}:{seq}"


def target_label(ladder: Any, target_index: Any) -> str:
    """The label of a plan's target node, from the event ladder."""
    nodes = [node for node in (ladder or {}).get("nodes") or [] if not node.get("ignored")]
    try:
        return nodes[int(target_index) - 1].get("label") or "target"
    except (AttributeError, IndexError, TypeError, ValueError):
        return "target"


def ping_at(step: dict, event_start: datetime) -> datetime:
    return event_start + timedelta(minutes=float(step.get("at_minutes", 0)) + PING_CUSHION_MINUTES)


def due_steps(
    steps: Iterable[dict],
    event_start: datetime,
    revision: int,
    now: datetime,
    sent: Iterable[str],
    grace_minutes: int = DEFAULT_GRACE_MINUTES,
) -> list[dict]:
    sent_set = set(sent or [])
    grace = timedelta(minutes=grace_minutes)
    due: list[dict] = []
    for step in steps or []:
        at = ping_at(step, event_start)
        if at > now or (now - at) > grace:
            continue
        if ping_key(revision, int(step.get("seq", 0))) in sent_set:
            continue
        due.append(step)
    return due


def stale_steps(
    steps: Iterable[dict],
    event_start: datetime,
    revision: int,
    now: datetime,
    sent: Iterable[str],
    grace_minutes: int = DEFAULT_GRACE_MINUTES,
) -> list[tuple[dict, int]]:
    """Steps already too old to send: (step, minutes_late) pairs.

    The steps due_steps deliberately drops after downtime. Kept pure so the
    caller can log the drop without re-deriving the timing rules.
    """
    sent_set = set(sent or [])
    grace = timedelta(minutes=grace_minutes)
    stale: list[tuple[dict, int]] = []
    for step in steps or []:
        at = ping_at(step, event_start)
        late = now - at
        if late <= grace:
            continue
        if ping_key(revision, int(step.get("seq", 0))) in sent_set:
            continue
        stale.append((step, int(late.total_seconds() // 60)))
    return stale


def next_pings(
    steps: Iterable[dict], event_start: datetime, now: datetime, limit: int = 3
) -> list[tuple[dict, datetime]]:
    future: list[tuple[dict, datetime]] = []
    for step in steps or []:
        at = ping_at(step, event_start)
        if at > now:
            future.append((step, at))
    future.sort(key=lambda item: item[1])
    return future[:limit]
