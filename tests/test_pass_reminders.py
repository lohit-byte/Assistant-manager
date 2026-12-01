"""Player Pass expiry reminders: who is selected, one DM, and the DB marker.

The reminder must survive bot restarts: the `reminded_at` marker is written only
after a successful DM, so a failed DM is retried on the next sweep instead of
being silently consumed.
"""

from datetime import datetime, timedelta, timezone

from cogs.billing import BillingManager, pass_reminder_embed, passes_due_for_reminder
from fakes import FakeBot, FakeMember, run

NOW = datetime(2030, 1, 1, tzinfo=timezone.utc)
PLAYER = 7


def _pass(**overrides):
    row = {
        "id": 1,
        "discord_id": PLAYER,
        "kind": "player_monthly",
        "status": "active",
        "source": "paddle",
        "starts_at": (NOW - timedelta(days=27)).isoformat(),
        "expires_at": (NOW + timedelta(days=2)).isoformat(),
        "reminded_at": None,
    }
    row.update(overrides)
    return row


class _ReminderBot(FakeBot):
    """Fake bot whose get_user/fetch_user both resolve one fixed target."""

    def __init__(self, target):
        super().__init__()
        self.target = target

    def get_user(self, user_id):
        if self.target is not None and self.target.id == user_id:
            return self.target
        return None

    async def fetch_user(self, user_id):
        return self.get_user(user_id)


class _ClosedDMs:
    id = PLAYER

    async def send(self, *args, **kwargs):
        raise RuntimeError("Cannot send messages to this user")


def _manager(bot):
    # object.__new__ skips the periodic task loops; only the sweep is exercised.
    manager = object.__new__(BillingManager)
    manager.bot = bot
    return manager


def test_reminder_window_selects_only_unreminded_passes_inside_three_days():
    rows = [
        _pass(id=1),
        _pass(id=2, expires_at=(NOW + timedelta(hours=70)).isoformat()),
        _pass(id=3, expires_at=(NOW + timedelta(days=5)).isoformat()),
        _pass(id=4, expires_at=(NOW - timedelta(minutes=1)).isoformat()),
        _pass(id=5, status="revoked"),
        _pass(id=6, reminded_at="2029-12-31T00:00:00+00:00"),
        _pass(id=7, expires_at=None),
        _pass(id=8, expires_at="not-a-date"),
        _pass(id=9, kind="something_else"),
        # The 14-day trial is an active Player Pass and gets the same reminder.
        _pass(id=10, external_ref="trial:7"),
    ]

    due = passes_due_for_reminder(rows, NOW)

    assert [row["id"] for row in due] == [1, 2, 10]


def test_each_due_pass_is_dmed_once_and_marked(clean_db):
    db = clean_db
    db.seed("player_passes", _pass())
    player = FakeMember(PLAYER, "Player")
    bot = _ReminderBot(player)

    run(_manager(bot).remind_expiring_passes(now=NOW))

    assert len(player.dms) == 1
    _content, embed = player.dms[0]
    assert "Player Pass" in embed.title
    assert db.one("player_passes", id=1)["reminded_at"]

    # A restart (or a second sweep) must not send the reminder again.
    run(_manager(bot).remind_expiring_passes(now=NOW))
    assert len(player.dms) == 1


def test_failed_dm_prints_one_line_and_leaves_the_marker_unset(clean_db, capsys):
    db = clean_db
    db.seed("player_passes", _pass())

    run(_manager(_ReminderBot(_ClosedDMs())).remind_expiring_passes(now=NOW))

    assert db.one("player_passes", id=1)["reminded_at"] is None
    out = capsys.readouterr().out
    assert out.count("Player pass reminder DM failed") == 1


def test_reminder_copy_has_the_localized_deadline_and_a_renew_link():
    embed = pass_reminder_embed(_pass(), NOW)
    joined = f"{embed.title} {embed.description}"

    assert "<t:" in joined
    assert "https://dashboard.test/player" in joined
