"""Offline tests for per-player island plans: bot pings, plan messages, status."""

import asyncio
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bot"))

from cogs.island import ProgressiveIslands  # noqa: E402
from cogs.player_alerts import PlayerAlerts  # noqa: E402
from fakes import FakeBot, FakeCtx, FakeMember, call  # noqa: E402
from island_logic import ping_key  # noqa: E402


def _iso(value):
    return value.astimezone(timezone.utc).isoformat()


LADDER = {
    "event_kind": "cells",
    "duration_hours": 96,
    "nodes": [
        {
            "label": "x20",
            "cells": 20,
            "counts": {"gold": 25},
            "progress_total": 25,
            "price": 82,
            "ignored": False,
        },
        {
            "label": "x50",
            "cells": 50,
            "counts": {"gold": 52, "food": 28},
            "progress_total": 80,
            "price": 120,
            "ignored": False,
        },
    ],
    "drop": {
        "gold": {"pool": 6, "minutes_per_item": 80},
        "food": {"pool": 4, "minutes_per_item": 120},
    },
}


class _DmBot(FakeBot):
    """A bot whose users are reachable even with no shared guild (DM only)."""

    def __init__(self, members=()):
        super().__init__()
        self._users = {int(member.id): member for member in members}

    def get_user(self, user_id):
        return self._users.get(int(user_id))

    async def fetch_user(self, user_id):
        return self._users.get(int(user_id))


class _BrokenMember(FakeMember):
    async def send(self, *args, **kwargs):
        raise RuntimeError("DMs are closed")


def _seed(
    db,
    now,
    *,
    pass_overrides=None,
    plan=None,
    published=True,
    revision=1,
    pings_enabled=True,
    ping_minutes=1,
    notified_revision=None,
    sent_pings=None,
):
    """Seed a live event and a plan whose first step pinged ``ping_minutes`` ago."""
    start = now - timedelta(minutes=62 + ping_minutes)
    db.seed(
        "island_events",
        {
            "id": 9,
            "slug": "maze-island",
            "kind": "cells",
            "title": "Progressive Islands",
            "event_start": _iso(start),
            "event_end": _iso(now + timedelta(days=5)),
            "ladder": LADDER,
            "published": published,
        },
    )
    pass_row = {
        "discord_id": 42,
        "kind": "player_monthly",
        "status": "active",
        "source": "manual",
        "external_ref": "trial:42",
        "starts_at": _iso(now - timedelta(hours=1)),
        "expires_at": _iso(now + timedelta(days=6)),
    }
    if pass_overrides:
        pass_row.update(pass_overrides)
    db.seed("player_passes", pass_row)

    plan_row = {
        "id": 3,
        "discord_id": 42,
        "event_id": 9,
        "target_index": 2,
        "current_index": 1,
        "buffer_minutes": 0,
        "plan_started_at": _iso(start),
        "steps": [
            {
                "seq": 1,
                "node_index": 2,
                "node_label": "x50",
                "kind": "claim",
                "at_minutes": 60,
                "wait_minutes": 60,
                "gems": 120,
                "required": {"gold": 52, "food": 28},
                "collected": {"gold": 6, "food": 4},
                "remaining": {"gold": 46, "food": 24},
            }
        ],
        "snapshot": {"current_index": 1, "collected": {}, "window_minutes": 5760},
        "total_gems": 120,
        "reachable": False,
        "revision": revision,
        # Default: the plan message was already delivered.
        "notified_revision": revision if notified_revision is None else notified_revision,
        "pings_enabled": pings_enabled,
        "sent_pings": list(sent_pings or []),
        "last_error": None,
    }
    if plan:
        plan_row.update(plan)
    db.seed("island_player_plans", plan_row)
    return start


# ------------------------------------------------------------------- pings


def test_plan_ping_reaches_a_trial_holder_without_a_guild(clean_db):
    now = datetime.now(timezone.utc)
    player = FakeMember(42, "Trial Player")
    _seed(clean_db, now)

    asyncio.run(PlayerAlerts(_DmBot([player]))._reconcile())

    assert len(player.dms) == 1
    text = player.dms[0][0] or ""
    assert "Claim 1/1" in text and "x50" in text
    assert "120" in text
    assert clean_db.one("island_player_plans", discord_id=42)["sent_pings"] == [ping_key(1, 1)]


def test_plan_ping_is_not_repeated_on_the_next_reconcile(clean_db):
    now = datetime.now(timezone.utc)
    player = FakeMember(42, "Trial Player")
    _seed(clean_db, now)
    cog = PlayerAlerts(_DmBot([player]))

    asyncio.run(cog._reconcile())
    asyncio.run(cog._reconcile())

    assert len(player.dms) == 1


def test_plan_ping_respects_the_two_minute_cushion(clean_db):
    now = datetime.now(timezone.utc)
    player = FakeMember(42, "Trial Player")
    # Step at 60 min fired at -62 min; now sits one minute before the +2 ping.
    _seed(clean_db, now, ping_minutes=-2)

    asyncio.run(PlayerAlerts(_DmBot([player]))._reconcile())

    assert player.dms == []


def test_plan_ping_resends_after_a_revision_bump(clean_db):
    now = datetime.now(timezone.utc)
    player = FakeMember(42, "Trial Player")
    _seed(clean_db, now, revision=2, sent_pings=[ping_key(1, 1)])

    asyncio.run(PlayerAlerts(_DmBot([player]))._reconcile())

    assert len(player.dms) == 1
    assert clean_db.one("island_player_plans", discord_id=42)["sent_pings"] == [
        ping_key(1, 1),
        ping_key(2, 1),
    ]


def test_plan_ping_skips_when_pings_were_turned_off(clean_db):
    now = datetime.now(timezone.utc)
    player = FakeMember(42, "Trial Player")
    _seed(clean_db, now, pings_enabled=False)

    asyncio.run(PlayerAlerts(_DmBot([player]))._reconcile())

    assert player.dms == []


def test_plan_ping_stops_after_the_pass_expires(clean_db):
    now = datetime.now(timezone.utc)
    player = FakeMember(42, "Trial Player")
    _seed(clean_db, now, pass_overrides={"expires_at": _iso(now - timedelta(seconds=1))})

    asyncio.run(PlayerAlerts(_DmBot([player]))._reconcile())

    assert player.dms == []
    assert clean_db.one("island_player_plans", discord_id=42)["sent_pings"] == []


def test_plan_ping_ignores_unpublished_events(clean_db):
    now = datetime.now(timezone.utc)
    player = FakeMember(42, "Trial Player")
    _seed(clean_db, now, published=False)

    asyncio.run(PlayerAlerts(_DmBot([player]))._reconcile())

    assert player.dms == []


def test_plan_ping_records_last_error_when_discord_rejects_it(clean_db):
    now = datetime.now(timezone.utc)
    blocked = _BrokenMember(42, "Blocked Player")
    _seed(clean_db, now)

    asyncio.run(PlayerAlerts(_DmBot([blocked]))._reconcile())

    plan = clean_db.one("island_player_plans", discord_id=42)
    assert plan["sent_pings"] == []
    assert "DMs are closed" in plan["last_error"]


# ----------------------------------------------------------- plan messages


def test_a_new_plan_is_announced_once(clean_db):
    now = datetime.now(timezone.utc)
    player = FakeMember(42, "Trial Player")
    _seed(clean_db, now, notified_revision=0, revision=1)
    cog = PlayerAlerts(_DmBot([player]))

    asyncio.run(cog._reconcile())
    asyncio.run(cog._reconcile())

    texts = [text for text, _embed in player.dms]
    updates = [text for text in texts if "Island plan" in text]
    assert len(updates) == 1
    assert "plan ready" in updates[0]
    assert "x50" in updates[0]
    assert clean_db.one("island_player_plans", discord_id=42)["notified_revision"] == 1


def test_a_rebuilt_plan_is_announced_as_an_update(clean_db):
    now = datetime.now(timezone.utc)
    player = FakeMember(42, "Trial Player")
    _seed(clean_db, now, revision=3, notified_revision=2, sent_pings=[ping_key(2, 1)])

    asyncio.run(PlayerAlerts(_DmBot([player]))._reconcile())

    texts = [text for text, _embed in player.dms]
    assert any("plan updated" in text for text in texts)
    assert clean_db.one("island_player_plans", discord_id=42)["notified_revision"] == 3


def test_no_plan_message_for_an_expired_pass(clean_db):
    now = datetime.now(timezone.utc)
    player = FakeMember(42, "Trial Player")
    _seed(
        clean_db,
        now,
        notified_revision=0,
        pass_overrides={"expires_at": _iso(now - timedelta(hours=1))},
    )

    asyncio.run(PlayerAlerts(_DmBot([player]))._reconcile())

    assert player.dms == []


# -------------------------------------------------------------- !island status


def test_island_status_reports_the_plan_and_next_ping(clean_db):
    now = datetime.now(timezone.utc)
    _seed(clean_db, now, plan={"plan_started_at": _iso(now - timedelta(minutes=30))})
    # A step 60 minutes in is still ahead of `now`.
    clean_db.tables["island_player_plans"][0]["steps"] = [
        {"seq": 1, "node_label": "x50", "kind": "claim", "at_minutes": 60, "gems": 120}
    ]

    ctx = FakeCtx(author=FakeMember(42, "Trial Player"))
    cog = ProgressiveIslands(ctx.bot)
    asyncio.run(call(ProgressiveIslands.island, cog, ctx))

    embed = ctx.sent[0][1]
    text = "\n".join(field.value for field in embed.fields)
    assert "Active" in text
    assert "Target **x50**" in text
    assert "120" in text
    assert "upcoming" not in text.lower()


def test_island_status_asks_for_a_plan_when_none_exists(clean_db, monkeypatch):
    monkeypatch.setenv("DASHBOARD_URL", "https://dashboard.test")
    now = datetime.now(timezone.utc)
    db = clean_db
    db.seed(
        "island_events",
        {
            "id": 9,
            "slug": "maze-island",
            "kind": "cells",
            "title": "Progressive Islands",
            "event_start": _iso(now - timedelta(hours=1)),
            "event_end": _iso(now + timedelta(days=5)),
            "ladder": LADDER,
            "published": True,
        },
    )
    db.seed(
        "player_passes",
        {
            "discord_id": 42,
            "kind": "player_monthly",
            "status": "active",
            "source": "manual",
            "external_ref": "trial:42",
            "starts_at": _iso(now - timedelta(hours=2)),
            "expires_at": _iso(now + timedelta(days=6)),
        },
    )

    ctx = FakeCtx(author=FakeMember(42, "Trial Player"))
    asyncio.run(call(ProgressiveIslands.island, ProgressiveIslands(ctx.bot), ctx))

    text = "\n".join(field.value for field in ctx.sent[0][1].fields)
    assert "No plan yet" in text
    assert "dashboard.test/player/islands/maze-island" in text
