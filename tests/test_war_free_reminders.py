"""The Free plan sends scheduled war reminders; live-board refreshes stay paid."""

import asyncio
from datetime import datetime, timezone, timedelta

import pytest

from fakes import FakeBot, FakeChannel, FakeGuild, run
from cogs.war import WarTracker
import cogs.war as war_module

GUILD = 100
CHANNEL = 101


def _war(now):
    end = now + timedelta(minutes=30)
    return {
        "channel_id": CHANNEL,
        "guild_id": GUILD,
        "war_start": (end - timedelta(hours=48)).isoformat(),
        "war_end": end.isoformat(),
        "is_active": True,
        "phase": "attack",
        "sent_pings": [],
    }


def _run_one_tick(clean_db, monkeypatch, premium_status, blacklisted=False):
    db = clean_db
    db.reset()
    db.seed("guilds", {
        "guild_id": GUILD,
        "is_blacklisted": blacklisted,
        "premium_status": premium_status,
        "premium_ends_at": None,
        "trial_ends_at": "2020-01-01T00:00:00+00:00",
        "max_teams": 1,
    })
    now = datetime.now(timezone.utc)
    war = _war(now)
    calls = {"reminders": [], "boards": []}

    async def fake_get_war(*args, **kwargs):
        return dict(war)

    async def fake_attach(self, *args, **kwargs):
        return None

    async def fake_sync(self, *args, **kwargs):
        return [], 0, None

    async def fake_send_reminder(self, channel, wardata, start, key, label):
        calls["reminders"].append(key)
        return True

    async def fake_upsert_board(self, *args, **kwargs):
        calls["boards"].append(1)
        return True

    async def fake_update_war(*args, **kwargs):
        return True

    async def stop_sleep(seconds):
        raise asyncio.CancelledError

    monkeypatch.setattr(war_module, "get_war", fake_get_war)
    monkeypatch.setattr(war_module, "update_war", fake_update_war)
    monkeypatch.setattr(WarTracker, "_attach_roster", fake_attach)
    monkeypatch.setattr(WarTracker, "_sync_missing", fake_sync)
    monkeypatch.setattr(WarTracker, "send_reminder", fake_send_reminder)
    monkeypatch.setattr(WarTracker, "upsert_board", fake_upsert_board)
    monkeypatch.setattr(war_module.asyncio, "sleep", stop_sleep)

    tracker = WarTracker(FakeBot())
    channel = FakeChannel(CHANNEL, guild=FakeGuild(GUILD))
    with pytest.raises(asyncio.CancelledError):
        run(tracker.status_updater(CHANNEL, channel))
    return calls


def test_free_server_gets_scheduled_war_reminders_without_live_board(clean_db, monkeypatch):
    calls = _run_one_tick(clean_db, monkeypatch, "expired")
    assert calls["reminders"] == ["minutes_30"]
    assert calls["boards"] == []


def test_paid_server_still_refreshes_the_live_board(clean_db, monkeypatch):
    calls = _run_one_tick(clean_db, monkeypatch, "premium")
    assert calls["reminders"] == ["minutes_30"]
    assert calls["boards"]


def test_blacklisted_server_still_gets_no_war_pings(clean_db, monkeypatch):
    calls = _run_one_tick(clean_db, monkeypatch, "expired", blacklisted=True)
    assert calls["reminders"] == []
    assert calls["boards"] == []
