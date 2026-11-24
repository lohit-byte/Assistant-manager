"""Offline tests for the bot heartbeat and the warning delivery outcome.

The heartbeat is a pure payload builder plus a tiny asyncio loop; the commit
detection must never raise when the host has no git. The warning outcome
builder is the pure half of the dashboard-visible ping status.
"""

import asyncio
import subprocess
from datetime import datetime, timezone
from types import SimpleNamespace

from fakes import FakeBot

import heartbeat
from cogs.war import (
    WARNING_DISCORD_FAILURE,
    WARNING_SKIP_REASONS,
    warning_outcome_payload,
)


def _iso(value):
    return datetime.fromisoformat(value)


# ------------------------------------------------------------------ payload


def test_heartbeat_constants():
    assert heartbeat.HEARTBEAT_INTERVAL == 60
    assert heartbeat.STALE_AFTER_SECONDS == 180


def test_heartbeat_payload_shape_and_iso_utc():
    now = datetime(2026, 1, 2, 3, 4, 5, tzinfo=timezone.utc)
    started = datetime(2026, 1, 2, 2, 0, 0, tzinfo=timezone.utc)
    row = heartbeat.heartbeat_payload(now, started, "abc123", 7)

    assert row["id"] == 1
    assert row["commit_sha"] == "abc123"
    assert row["guild_count"] == 7
    assert _iso(row["last_seen_at"]) == now
    assert _iso(row["started_at"]) == started
    assert row["last_seen_at"].endswith("+00:00")
    assert row["started_at"].endswith("+00:00")
    assert "python" in row["detail"]


def test_heartbeat_payload_treats_naive_time_as_utc_and_allows_missing_fields():
    row = heartbeat.heartbeat_payload(
        datetime(2026, 1, 2, 3, 4, 5), None, None, None)
    assert row["last_seen_at"] == "2026-01-02T03:04:05+00:00"
    assert row["started_at"] is None
    assert row["commit_sha"] is None
    assert row["guild_count"] is None


def test_heartbeat_payload_detail_rounds_latency_and_drops_bad_values():
    now = datetime(2026, 1, 2, tzinfo=timezone.utc)
    row = heartbeat.heartbeat_payload(
        now, now, "abc", 1,
        {"latency_ms": 12.6, "cogs": "5", "extra": {"a": 1}, "bad": object()},
    )
    assert row["detail"]["latency_ms"] == 13
    assert row["detail"]["cogs"] == 5
    assert row["detail"]["extra"] == {"a": 1}
    assert "bad" not in row["detail"]


# ------------------------------------------------------------ commit lookup


def _no_env(monkeypatch):
    monkeypatch.delenv("BOT_COMMIT_SHA", raising=False)
    monkeypatch.delenv("GIT_COMMIT", raising=False)


def test_detect_commit_prefers_env_over_git(monkeypatch, tmp_path):
    monkeypatch.setenv("BOT_COMMIT_SHA", "env-sha")
    monkeypatch.setenv("GIT_COMMIT", "git-env-sha")
    called = []
    monkeypatch.setattr(heartbeat.subprocess, "run",
                        lambda *a, **k: called.append(a) or SimpleNamespace(
                            returncode=0, stdout="from-git\n"))
    assert heartbeat.detect_commit(tmp_path) == "env-sha"
    assert called == [], "env commit must skip the git call"


def test_detect_commit_uses_git_commit_env_when_bot_sha_unset(monkeypatch, tmp_path):
    _no_env(monkeypatch)
    monkeypatch.setenv("GIT_COMMIT", "git-env-sha")
    assert heartbeat.detect_commit(tmp_path) == "git-env-sha"


def test_detect_commit_falls_back_to_git_rev_parse(monkeypatch, tmp_path):
    _no_env(monkeypatch)
    calls = []

    def fake_run(args, **kwargs):
        calls.append((args, kwargs))
        return SimpleNamespace(returncode=0, stdout="deadbeef\n")

    monkeypatch.setattr(heartbeat.subprocess, "run", fake_run)
    assert heartbeat.detect_commit(tmp_path) == "deadbeef"
    args, kwargs = calls[0]
    assert args[:3] == ["git", "-C", str(tmp_path)]
    assert args[3:] == ["rev-parse", "HEAD"]
    assert kwargs["timeout"] == heartbeat.COMMIT_TIMEOUT_SECONDS


def test_detect_commit_returns_none_when_git_is_unavailable(monkeypatch, tmp_path):
    _no_env(monkeypatch)

    def missing(*args, **kwargs):
        raise FileNotFoundError("git not installed")

    monkeypatch.setattr(heartbeat.subprocess, "run", missing)
    assert heartbeat.detect_commit(tmp_path) is None


def test_detect_commit_returns_none_on_timeout_or_error(monkeypatch, tmp_path):
    _no_env(monkeypatch)

    def timeout(*args, **kwargs):
        raise subprocess.TimeoutExpired("git", heartbeat.COMMIT_TIMEOUT_SECONDS)

    monkeypatch.setattr(heartbeat.subprocess, "run", timeout)
    assert heartbeat.detect_commit(tmp_path) is None

    monkeypatch.setattr(heartbeat.subprocess, "run",
                        lambda *a, **k: SimpleNamespace(returncode=128, stdout=""))
    assert heartbeat.detect_commit(tmp_path) is None


# -------------------------------------------------------------------- loop


def test_heartbeat_loop_writes_once_then_waits_for_cancel(monkeypatch, clean_db):
    """One row is written before the interval sleep, and the loop stays alive."""
    bot = FakeBot()
    bot.guilds = [object()]
    bot.cogs = {"war": object(), "maze": object()}
    monkeypatch.setattr(heartbeat, "detect_commit", lambda repo_dir=None: "feedface")
    monkeypatch.setattr(heartbeat, "HEARTBEAT_INTERVAL", 3600)

    async def scenario():
        task = asyncio.create_task(heartbeat.heartbeat_loop(bot, clean_db))
        try:
            for _ in range(200):
                if clean_db.rows("bot_heartbeat"):
                    break
                await asyncio.sleep(0.01)
            assert not task.done(), "heartbeat loop must keep running"
        finally:
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass

    asyncio.run(scenario())
    rows = clean_db.rows("bot_heartbeat")
    assert len(rows) == 1, "the singleton row is written once per interval"
    row = rows[0]
    assert row["id"] == 1
    assert row["commit_sha"] == "feedface"
    assert row["guild_count"] == 1
    assert row["detail"]["cogs"] == 2
    assert _iso(row["last_seen_at"]).tzinfo is not None


# ------------------------------------------------- warning outcome payload


def test_warning_outcome_payload_marks_sent_and_stamps_time():
    now = datetime(2026, 1, 2, 3, 4, 5, tzinfo=timezone.utc)
    assert warning_outcome_payload(True, None, now=now) == {
        "ping_status": "sent",
        "pinged_at": "2026-01-02T03:04:05+00:00",
        "ping_status_reason": None,
    }


def test_warning_outcome_payload_marks_known_skip_reasons_as_skipped():
    assert WARNING_SKIP_REASONS, "the skip reason set must not be empty"
    for reason in WARNING_SKIP_REASONS:
        assert warning_outcome_payload(False, reason) == {
            "ping_status": "skipped",
            "ping_status_reason": reason,
        }


def test_warning_outcome_payload_marks_a_discord_rejection_as_failed():
    payload = warning_outcome_payload(False, WARNING_DISCORD_FAILURE)
    assert payload == {
        "ping_status": "failed",
        "ping_status_reason": WARNING_DISCORD_FAILURE,
    }
    assert warning_outcome_payload(False, "Send failed: boom")["ping_status"] == "failed"
