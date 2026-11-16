import asyncio
import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bot"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from cogs.player_alerts import PlayerAlerts  # noqa: E402
from fakes import FakeBot, FakeMember  # noqa: E402
from island_logic import due_steps, next_pings, ping_key  # noqa: E402


class IslandLogicTests(unittest.TestCase):
    def test_cushion_due_and_grace(self):
        start = datetime(2030, 1, 1, tzinfo=timezone.utc)
        steps = [{"seq": 1, "kind": "skip", "node_label": "x50", "at_minutes": 60, "gems": 500}]
        self.assertEqual(due_steps(steps, start, 3, start + timedelta(minutes=62), []), steps)
        self.assertEqual(due_steps(steps, start, 3, start + timedelta(minutes=61), []), [])
        self.assertEqual(due_steps(steps, start, 3, start + timedelta(minutes=200), []), [])

    def test_revision_dedupe(self):
        start = datetime(2030, 1, 1, tzinfo=timezone.utc)
        steps = [{"seq": 1, "kind": "collect", "node_label": "x20", "at_minutes": 80, "gems": 0}]
        sent = [ping_key(3, 1)]
        self.assertEqual(due_steps(steps, start, 3, start + timedelta(minutes=82), sent), [])
        self.assertEqual(due_steps(steps, start, 4, start + timedelta(minutes=82), sent), steps)

    def test_next_pings_are_future_and_limited(self):
        start = datetime(2030, 1, 1, tzinfo=timezone.utc)
        steps = [
            {"seq": i, "kind": "skip", "node_label": f"n{i}", "at_minutes": i * 60, "gems": None}
            for i in range(1, 6)
        ]
        nxt = next_pings(steps, start, start + timedelta(minutes=130), 3)
        self.assertEqual([step["seq"] for step, _ in nxt], [3, 4, 5])


# --------------------------------------------------------------------------
# Player Pass DM delivery for published island schedules.
# --------------------------------------------------------------------------


def _iso(value):
    return value.astimezone(timezone.utc).isoformat()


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


def _seed_island(db, now, *, pass_overrides=None, sub=None, published=True,
                 revision=1, pings_enabled=True, ping_minutes=1):
    """An event started ``62 + ping_minutes`` minutes ago whose step pings ``now - ping_minutes``."""
    start = now - timedelta(minutes=62 + ping_minutes)
    db.seed("island_events", {
        "id": 9,
        "slug": "maze-island",
        "kind": "cells",
        "title": "Progressive Islands",
        "event_start": _iso(start),
        "event_end": _iso(now + timedelta(days=5)),
        "ladder": {},
        "published": published,
    })
    db.seed("island_schedules", {
        "id": 7,
        "event_id": 9,
        "name": "Balanced",
        "target_index": 2,
        "buffer_hours": 7,
        "shift_minutes": 0,
        "steps": [{"seq": 1, "kind": "skip", "node_label": "x50",
                   "at_minutes": 60, "gems": 500}],
        "total_skip_gems": 500,
        "revision": revision,
        "published": True,
    })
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
    if sub is not None:
        db.seed("island_subscriptions", sub)
    return start


def _subscription(**overrides):
    row = {
        "id": 3, "discord_id": 42, "event_id": 9, "schedule_id": 7,
        "pings_enabled": True, "sent_pings": [], "last_error": None,
    }
    row.update(overrides)
    return row


def test_island_player_ping_reaches_a_trial_holder_without_a_guild(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    player = FakeMember(42, "Trial Player")
    _seed_island(db, now, sub=_subscription())

    asyncio.run(PlayerAlerts(_DmBot([player]))._reconcile())

    assert len(player.dms) == 1
    text = player.dms[0][0] or ""
    assert "Skip 1/1" in text and "x50" in text
    assert db.one("island_subscriptions", discord_id=42)["sent_pings"] == [ping_key(1, 1)]


def test_island_player_ping_is_not_repeated_on_the_next_reconcile(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    player = FakeMember(42, "Trial Player")
    _seed_island(db, now, sub=_subscription())
    cog = PlayerAlerts(_DmBot([player]))

    asyncio.run(cog._reconcile())
    asyncio.run(cog._reconcile())

    assert len(player.dms) == 1


def test_island_player_ping_respects_the_two_minute_cushion(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    player = FakeMember(42, "Trial Player")
    # Step at 60 min fired at -62 min; now sits one minute before the +2 ping.
    _seed_island(db, now, sub=_subscription(), ping_minutes=-2)

    asyncio.run(PlayerAlerts(_DmBot([player]))._reconcile())

    assert player.dms == []


def test_island_player_ping_resends_after_a_schedule_revision_bump(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    player = FakeMember(42, "Trial Player")
    _seed_island(db, now, sub=_subscription(sent_pings=[ping_key(1, 1)]), revision=2)

    asyncio.run(PlayerAlerts(_DmBot([player]))._reconcile())

    assert len(player.dms) == 1
    assert db.one("island_subscriptions", discord_id=42)["sent_pings"] == [
        ping_key(1, 1), ping_key(2, 1)
    ]


def test_island_player_ping_skips_when_pings_were_turned_off(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    player = FakeMember(42, "Trial Player")
    _seed_island(db, now, sub=_subscription(pings_enabled=False))

    asyncio.run(PlayerAlerts(_DmBot([player]))._reconcile())

    assert player.dms == []


def test_island_player_ping_stops_after_the_pass_expires(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    player = FakeMember(42, "Trial Player")
    _seed_island(
        db, now,
        sub=_subscription(),
        pass_overrides={"expires_at": _iso(now - timedelta(seconds=1))},
    )

    asyncio.run(PlayerAlerts(_DmBot([player]))._reconcile())

    assert player.dms == []
    assert db.one("island_subscriptions", discord_id=42)["sent_pings"] == []


def test_island_player_ping_ignores_unpublished_events(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    player = FakeMember(42, "Trial Player")
    _seed_island(db, now, sub=_subscription(), published=False)

    asyncio.run(PlayerAlerts(_DmBot([player]))._reconcile())

    assert player.dms == []


def test_island_player_ping_records_last_error_when_discord_rejects_it(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    blocked = _BrokenMember(42, "Blocked Player")
    _seed_island(db, now, sub=_subscription())

    asyncio.run(PlayerAlerts(_DmBot([blocked]))._reconcile())

    sub = db.one("island_subscriptions", discord_id=42)
    assert sub["sent_pings"] == []
    assert "DMs are closed" in sub["last_error"]


def test_island_status_command_reports_the_pass_and_the_next_ping(clean_db):
    db = clean_db
    from cogs.island import ProgressiveIslands
    from fakes import FakeCtx, call

    now = datetime.now(timezone.utc)
    start = now - timedelta(minutes=30)
    db.seed("island_events", {
        "id": 9, "slug": "maze-island", "kind": "cells", "title": "Progressive Islands",
        "event_start": _iso(start), "event_end": _iso(now + timedelta(days=5)),
        "ladder": {}, "published": True,
    })
    db.seed("island_schedules", {
        "id": 7, "event_id": 9, "name": "Balanced", "target_index": 2,
        "buffer_hours": 7, "shift_minutes": 0,
        "steps": [{"seq": 1, "kind": "skip", "node_label": "x50",
                   "at_minutes": 60, "gems": 500}],
        "total_skip_gems": 500, "revision": 1, "published": True,
    })
    db.seed("player_passes", {
        "discord_id": 42, "kind": "player_monthly", "status": "active",
        "source": "manual", "external_ref": "trial:42",
        "starts_at": _iso(now - timedelta(hours=1)),
        "expires_at": _iso(now + timedelta(days=6)),
    })
    db.seed("island_subscriptions", _subscription())

    ctx = FakeCtx(author=FakeMember(42, "Trial Player"))
    cog = ProgressiveIslands(ctx.bot)
    asyncio.run(call(ProgressiveIslands.island, cog, ctx))

    embed = ctx.sent[0][1]
    text = "\n".join(field.value for field in embed.fields)
    assert "Active" in text
    assert "Balanced" in text and "upcoming pings" in text


if __name__ == "__main__":
    unittest.main()
