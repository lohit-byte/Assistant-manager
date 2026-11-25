"""Offline tests for the dashboard -> bot war warning ping queue.

The dashboard's War section inserts a ``war_pings`` row for an alias that still
owes attacks; the bot drains the queue, posts one warning in that team's war
channel and deletes the row. These tests use the offline fakes from
``tests/fakes.py`` (no Discord, no Supabase).
"""

from datetime import datetime, timedelta, timezone

from fakes import FakeChannel, FakeGuild, FakeRole, make_ctx, run

from cogs.war import WarTracker

GUILD = 100
CHANNEL = 10
DISCORD_ID = 200


def seed_war(db, **overrides):
    """An active war that started two hours ago (current-relative, never a date)."""
    row = {
        "channel_id": CHANNEL,
        "guild_id": GUILD,
        "war_start": (datetime.now(timezone.utc) - timedelta(hours=2)).isoformat(),
        "phase": "attack",
        "missing_list": [{"name": "sam", "id": DISCORD_ID}],
        "absent_list": [],
        "attack_counts": {"sam": 2},
        "is_active": True,
    }
    row.update(overrides)
    db.seed("wars", row)
    return row


def seed_ping(db, **overrides):
    row = {
        "id": 1,
        "guild_id": GUILD,
        "channel_id": CHANNEL,
        "discord_id": DISCORD_ID,
        "alias_name": "sam",
        "attacks": 2,
        "required": 6,
        "reason": "still owes attacks",
        "requested_by": 1,
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
    row.update(overrides)
    db.seed("war_pings", row)
    return row


def test_active_war_posts_one_player_warning_and_clears_the_queue(clean_db):
    db = clean_db
    db.seed("users", {"discord_id": DISCORD_ID})
    seed_war(db)
    seed_ping(db)
    ctx = make_ctx(channel_id=CHANNEL)

    run(WarTracker(ctx.bot)._drain_warning_pings())

    assert len(ctx.channel.sent_messages) == 1, "one queued row = one warning"
    content, _embed = ctx.channel.messages[0]
    assert f"<@{DISCORD_ID}>" in content, "the player must be mentioned"
    assert "attacks" in content
    assert "2/6" in content
    assert "<t:" in content and ":R>" in content, "war end must be a relative timestamp"
    assert "War started" in content and ":f>" in content, (
        "a staff-issued warning must name the war start as a full timestamp")
    assert "@here" not in content and "@everyone" not in content

    # Only the named player may be pinged: not @here and not the team role.
    allowed = ctx.channel.sent_kwargs[0]["allowed_mentions"]
    assert allowed.users is True
    assert allowed.everyone is False
    assert allowed.roles is False

    assert db.rows("war_pings") == [], "the drained row must be deleted"


def test_ended_war_still_posts_the_warning_from_the_persistent_list(clean_db):
    """A warning issued after the war ended must still ping the player."""
    db = clean_db
    db.seed("users", {"discord_id": DISCORD_ID})
    start = (datetime.now(timezone.utc) - timedelta(hours=50)).isoformat()
    seed_war(db, war_start=start, is_active=False)
    seed_ping(db, war_start=start)
    ctx = make_ctx(channel_id=CHANNEL)

    run(WarTracker(ctx.bot)._drain_warning_pings())

    assert len(ctx.channel.sent_messages) == 1
    content, _embed = ctx.channel.messages[0]
    assert f"<@{DISCORD_ID}>" in content
    assert "war has ended" in content.lower()
    assert "War started" in content and ":f>" in content, (
        "the warning must still name which war it belongs to after the war ended")
    assert db.rows("war_pings") == []


def test_channel_without_any_war_skips_but_deletes_the_row(clean_db):
    db = clean_db
    db.seed("users", {"discord_id": DISCORD_ID})
    seed_ping(db)
    ctx = make_ctx(channel_id=CHANNEL)

    run(WarTracker(ctx.bot)._drain_warning_pings())

    assert ctx.channel.messages == [], "no war row in the channel means no warning"
    assert db.rows("war_pings") == [], "a skipped warning must not stay queued"


def test_expired_server_is_skipped_but_the_row_is_deleted(clean_db):
    db = clean_db
    db.reset()
    db.seed("guilds", {"guild_id": GUILD, "premium_status": "trial",
                       "trial_ends_at": "2020-01-01T00:00:00+00:00"})
    db.seed("users", {"discord_id": DISCORD_ID})
    seed_war(db)
    seed_ping(db)
    ctx = make_ctx(channel_id=CHANNEL)

    run(WarTracker(ctx.bot)._drain_warning_pings())

    assert ctx.channel.messages == [], "an unpaid server gets no warning ping"
    assert db.rows("war_pings") == []


def test_missing_channel_is_skipped_but_the_row_is_deleted(clean_db):
    db = clean_db
    db.seed("users", {"discord_id": DISCORD_ID})
    seed_war(db)
    seed_ping(db, channel_id=999)
    ctx = make_ctx(channel_id=CHANNEL)

    run(WarTracker(ctx.bot)._drain_warning_pings())

    assert ctx.channel.messages == []
    assert db.rows("war_pings") == []


def test_warning_uses_only_the_player_mention_even_with_a_team_role(clean_db):
    """A configured team role must not be pinged by a personal warning."""
    db = clean_db
    db.seed("users", {"discord_id": DISCORD_ID})
    seed_war(db, team_role_id=777)
    seed_ping(db)
    ctx = make_ctx(channel_id=CHANNEL)
    ctx.guild.roles.append(FakeRole(777, "Team"))

    run(WarTracker(ctx.bot)._drain_warning_pings())

    content, _embed = ctx.channel.messages[0]
    assert f"<@{DISCORD_ID}>" in content
    assert "<@&777>" not in content
    allowed = ctx.channel.sent_kwargs[0]["allowed_mentions"]
    assert allowed.roles is False


def test_ping_cannot_target_another_servers_channel(clean_db):
    """A row queued by guild A must not post into a channel owned by guild B."""
    db = clean_db
    db.seed("users", {"discord_id": DISCORD_ID})
    seed_war(db)  # guild A, channel CHANNEL
    other_guild_id, other_channel_id = 300, 30
    seed_ping(db, channel_id=other_channel_id)  # the dashboard row names B's channel
    # Guild B even has a war in that channel, so only the tenant check can stop it.
    db.seed(
        "wars",
        {
            "channel_id": other_channel_id,
            "guild_id": other_guild_id,
            "war_start": (datetime.now(timezone.utc) - timedelta(hours=2)).isoformat(),
            "is_active": True,
        },
    )

    ctx = make_ctx(channel_id=CHANNEL)
    other_guild = FakeGuild(other_guild_id)
    other_channel = other_guild.add_channel(FakeChannel(other_channel_id, guild=other_guild))
    ctx.bot.guilds.append(other_guild)

    run(WarTracker(ctx.bot)._drain_warning_pings())

    assert other_channel.messages == [], "a warning ping must never cross into another server"
    assert ctx.channel.messages == []
    assert db.rows("war_pings") == [], "the rejected row is still drained"

def test_sent_warning_updates_its_warning_row(clean_db):
    """A dashboard warning carries warning_id: record ping_status=sent."""
    db = clean_db
    db.seed("users", {"discord_id": DISCORD_ID})
    db.seed("warnings", {"id": 55, "discord_id": DISCORD_ID, "ping_status": "queued"})
    seed_war(db)
    seed_ping(db, warning_id=55)
    ctx = make_ctx(channel_id=CHANNEL)

    run(WarTracker(ctx.bot)._drain_warning_pings())

    row = db.one("warnings", id=55)
    assert row["ping_status"] == "sent"
    assert row["ping_status_reason"] is None
    assert row["pinged_at"], "a sent ping must be stamped with its time"
    assert db.rows("war_pings") == []


def test_skipped_warning_records_the_reason_on_its_warning_row(clean_db):
    """A skip keeps the queue row deleted but leaves a dashboard-visible reason."""
    db = clean_db
    db.seed("users", {"discord_id": DISCORD_ID})
    db.seed("warnings", {"id": 56, "discord_id": DISCORD_ID, "ping_status": "queued"})
    seed_ping(db, warning_id=56)  # no war in that channel -> skip
    ctx = make_ctx(channel_id=CHANNEL)

    run(WarTracker(ctx.bot)._drain_warning_pings())

    row = db.one("warnings", id=56)
    assert row["ping_status"] == "skipped"
    assert row["ping_status_reason"] == "No war in that channel"
    assert "pinged_at" not in row
    assert db.rows("war_pings") == [], "the skipped row is still drained"


def test_legacy_queue_row_without_warning_id_touches_no_warning(clean_db):
    db = clean_db
    db.seed("users", {"discord_id": DISCORD_ID})
    seed_war(db)
    seed_ping(db)  # no warning_id column value: a manual/legacy row
    ctx = make_ctx(channel_id=CHANNEL)

    run(WarTracker(ctx.bot)._drain_warning_pings())

    assert len(ctx.channel.sent_messages) == 1
    assert db.rows("warnings") == [], "legacy rows must not write warnings"

