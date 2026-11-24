"""Singleton bot heartbeat for the dashboard's bot-status panel.

The bot upserts one row (public.bot_heartbeat id = 1) once a minute so the
dashboard can tell "the bot process is down" apart from "the dashboard is
broken". A row older than STALE_AFTER_SECONDS means the bot is considered
offline.

Everything here is best effort: a failed write is printed as one line and the
loop just tries again on the next tick. A heartbeat failure must never take
the bot down, and nothing else in the process waits on it.
"""

import asyncio
import json
import os
import platform
import subprocess
import time
from datetime import datetime, timezone

# How often the singleton row is refreshed, and when the dashboard treats the
# last write as stale (three missed beats).
HEARTBEAT_INTERVAL = 60
STALE_AFTER_SECONDS = 180

# The bot repo root: bot/heartbeat.py -> bot/ -> repo root.
REPO_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
COMMIT_TIMEOUT_SECONDS = 5


def _as_utc(value):
    """An aware UTC datetime; a naive value is assumed to already be UTC."""
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def _iso(value):
    """ISO 8601 UTC text (Supabase timestamptz), or None for a missing value."""
    value = _as_utc(value)
    return value.isoformat() if value is not None else None


def detect_commit(repo_dir=REPO_DIR):
    """The deployed commit: env override first, then "git rev-parse HEAD".

    Never raises. The host may have no git binary, the checkout may be an
    archive, or the command may hang past the timeout; a missing commit only
    makes the dashboard show "unknown".
    """
    for name in ("BOT_COMMIT_SHA", "GIT_COMMIT"):
        value = (os.getenv(name) or "").strip()
        if value:
            return value
    try:
        result = subprocess.run(
            ["git", "-C", str(repo_dir), "rev-parse", "HEAD"],
            capture_output=True,
            text=True,
            timeout=COMMIT_TIMEOUT_SECONDS,
        )
    except Exception:  # missing git, timeout, permissions, ... - all "unknown"
        return None
    if result.returncode != 0:
        return None
    sha = (result.stdout or "").strip()
    return sha or None


def _json_safe(value):
    try:
        json.dumps(value)
    except (TypeError, ValueError):
        return False
    return True


def heartbeat_payload(now, started_at, commit, guild_count, detail=None):
    """The row written to bot_heartbeat (pure, unit-testable offline).

    detail is an optional bag of extra facts: latency_ms is rounded to an
    integer and cogs coerced to an integer, and any value that is not
    JSON-safe is dropped so one odd value can never break the upsert. Python
    version is always included.
    """
    extra = detail or {}
    out_detail = {"python": platform.python_version()}

    latency = extra.get("latency_ms")
    if latency is not None:
        try:
            out_detail["latency_ms"] = int(round(float(latency)))
        except (TypeError, ValueError):
            pass

    cogs = extra.get("cogs")
    if cogs is not None:
        try:
            out_detail["cogs"] = int(cogs)
        except (TypeError, ValueError):
            pass

    for key, value in extra.items():
        if key in ("latency_ms", "cogs"):
            continue
        if _json_safe(value):
            out_detail[key] = value

    return {
        "id": 1,
        "last_seen_at": _iso(now) or _iso(datetime.now(timezone.utc)),
        "started_at": _iso(started_at),
        "commit_sha": commit,
        "guild_count": guild_count,
        "detail": out_detail,
    }


def _one_line(error):
    """A short single-line description for a printed failure."""
    text = " ".join(str(error).split()) or error.__class__.__name__
    return text[:200]


def _guild_count(bot):
    try:
        return len(getattr(bot, "guilds", None) or [])
    except Exception:
        return None


def _cog_count(bot):
    try:
        return len(getattr(bot, "cogs", None) or {})
    except Exception:
        return None


async def _write_heartbeat(bot, supabase, started_at, commit, latency_ms):
    """Upsert the singleton row off the event loop; raise on a real failure."""
    row = heartbeat_payload(
        datetime.now(timezone.utc),
        started_at,
        commit,
        _guild_count(bot),
        {"latency_ms": latency_ms, "cogs": _cog_count(bot)},
    )

    def write():
        supabase.table("bot_heartbeat").upsert(row, on_conflict="id").execute()

    await asyncio.to_thread(write)
    return row


async def heartbeat_loop(bot, supabase):
    """Write the heartbeat once, then every HEARTBEAT_INTERVAL seconds.

    A failed write (Supabase down, migration not applied yet, ...) is printed
    as one line and retried next tick: the dashboard showing a stale heartbeat
    is better than the bot dying because its status write failed. Cancellation
    propagates so the task can be shut down cleanly.
    """
    await bot.wait_until_ready()
    started_at = datetime.now(timezone.utc)
    commit = await asyncio.to_thread(detect_commit)
    latency_ms = None  # previous write's round-trip, reported on the next beat
    while True:
        started = time.monotonic()
        try:
            await _write_heartbeat(bot, supabase, started_at, commit, latency_ms)
            latency_ms = (time.monotonic() - started) * 1000.0
        except asyncio.CancelledError:
            raise
        except Exception as error:
            print(f"Bot heartbeat failed: {_one_line(error)}")
        await asyncio.sleep(HEARTBEAT_INTERVAL)
