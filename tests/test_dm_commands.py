"""Offline tests for the DM player commands and the DM onboarding reply."""

import asyncio
import sys
import types
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from discord.ext import commands

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bot"))

import entitlement  # noqa: E402
from cogs import player as player_cog  # noqa: E402
from cogs.island import ProgressiveIslands  # noqa: E402
from cogs.maze import MazeTracker  # noqa: E402
from cogs.player import PlayerPass  # noqa: E402
from fakes import (  # noqa: E402
    FakeBot,
    FakeChannel,
    FakeCtx,
    FakeGuild,
    FakeMember,
    FakeMessage,
    call,
    make_ctx,
    run,
)

DASHBOARD = "https://dashboard.test"


def _iso(value):
    return value.astimezone(timezone.utc).isoformat()


def _seed_pass(db, discord_id=42, *, expires_in=timedelta(days=6), ref=None):
    now = datetime.now(timezone.utc)
    db.seed(
        "player_passes",
        {
            "id": 1,
            "discord_id": discord_id,
            "kind": "player_monthly",
            "status": "active",
            "source": "manual",
            "external_ref": ref or f"trial:{discord_id}",
            "starts_at": _iso(now - timedelta(days=1)),
            "expires_at": _iso(now + expires_in),
        },
    )


def _dm_ctx(discord_id=42, name="Player"):
    return FakeCtx(dm=True, author=FakeMember(discord_id, name))


def _dm_message(discord_id=42, text="hi"):
    member = FakeMember(discord_id)
    channel = FakeChannel(channel_id=0, guild=None, name="DM")
    return FakeMessage(content=text, author=member, guild=None, channel=channel), channel


# ------------------------------------------------------------------- !pass


def test_pass_command_offers_the_link_when_unlinked(clean_db, monkeypatch):
    monkeypatch.setenv("DASHBOARD_URL", DASHBOARD)
    ctx = _dm_ctx()
    run(call(PlayerPass.pass_command, PlayerPass(FakeBot()), ctx))
    embed = ctx.sent[0][1]
    assert "free trial" in embed.description
    assert f"{DASHBOARD}/player" in embed.description


def test_pass_command_shows_the_active_trial(clean_db, monkeypatch):
    monkeypatch.setenv("DASHBOARD_URL", DASHBOARD)
    _seed_pass(clean_db)
    ctx = _dm_ctx()
    run(call(PlayerPass.pass_command, PlayerPass(FakeBot()), ctx))
    embed = ctx.sent[0][1]
    assert "active" in embed.description.lower()
    assert "trial" in embed.description.lower()


def test_pass_command_shows_the_subscribe_copy_after_the_trial(clean_db, monkeypatch):
    monkeypatch.setenv("DASHBOARD_URL", DASHBOARD)
    _seed_pass(clean_db, expires_in=timedelta(hours=-2))
    ctx = _dm_ctx()
    run(call(PlayerPass.pass_command, PlayerPass(FakeBot()), ctx))
    embed = ctx.sent[0][1]
    assert "trial has ended" in embed.description
    assert f"{DASHBOARD}/player" in embed.description


# ----------------------------------------------------------------- !island


def test_island_gate_is_wired_and_only_blocks_direct_messages():
    checks = ProgressiveIslands.island.checks
    assert entitlement.player_pass_predicate in checks
    # A guild is never gated by the DM check.
    assert run(entitlement.player_pass_predicate(make_ctx())) is True


def test_island_status_still_works_in_a_guild_for_a_non_holder(clean_db):
    ctx = make_ctx()
    ctx.author = FakeMember(4242, "Someone")
    run(call(ProgressiveIslands.island, ProgressiveIslands(FakeBot()), ctx))
    embed = ctx.sent[0][1]
    assert "Player Pass" in [field.name for field in embed.fields]


# ------------------------------------------------------------------- !maze


def test_maze_status_in_dm_blocks_an_unlinked_player(clean_db, monkeypatch):
    monkeypatch.setenv("DASHBOARD_URL", DASHBOARD)
    tracker = MazeTracker(FakeBot())
    ctx = _dm_ctx()
    run(call(MazeTracker.maze_group, tracker, ctx, "status"))
    assert f"{DASHBOARD}/player" in ctx.texts[0]


def test_maze_status_in_dm_reports_the_shared_calendar(clean_db):
    now = datetime.now(timezone.utc)
    clean_db.seed(
        "maze_events",
        {
            "id": 1,
            "event_start": _iso(now - timedelta(hours=1)),
            "event_end": _iso(now + timedelta(days=6)),
            "maze_type": "7d",
            "status": "confirmed",
        },
    )
    _seed_pass(clean_db)
    tracker = MazeTracker(FakeBot())
    ctx = _dm_ctx()
    run(call(MazeTracker.maze_group, tracker, ctx, "status"))
    embed = ctx.sent[0][1]
    names = [field.name for field in embed.fields]
    assert "Your DM alerts" in names


def test_maze_alerts_toggle_writes_the_players_own_row(clean_db):
    now = datetime.now(timezone.utc)
    clean_db.seed(
        "maze_events",
        {
            "id": 1,
            "event_start": _iso(now - timedelta(hours=1)),
            "event_end": _iso(now + timedelta(days=6)),
            "maze_type": "7d",
            "status": "confirmed",
        },
    )
    _seed_pass(clean_db)
    tracker = MazeTracker(FakeBot())
    ctx = _dm_ctx()
    run(call(MazeTracker.maze_group, tracker, ctx, "alerts", "off"))
    row = clean_db.one("maze_subscriptions", discord_id=42, event_id=1)
    assert row["alerts_enabled"] is False
    assert "off" in ctx.texts[0]


def test_maze_alerts_defaults_to_on_and_writes_true(clean_db):
    now = datetime.now(timezone.utc)
    clean_db.seed(
        "maze_events",
        {
            "id": 1,
            "event_start": _iso(now - timedelta(hours=1)),
            "event_end": _iso(now + timedelta(days=6)),
            "maze_type": "7d",
            "status": "confirmed",
        },
    )
    _seed_pass(clean_db)
    tracker = MazeTracker(FakeBot())
    ctx = _dm_ctx()
    run(call(MazeTracker.maze_group, tracker, ctx, "alerts", "on"))
    row = clean_db.one("maze_subscriptions", discord_id=42, event_id=1)
    assert row["alerts_enabled"] is True


def test_maze_help_in_dm_is_free(clean_db):
    tracker = MazeTracker(FakeBot())
    ctx = _dm_ctx()
    run(call(MazeTracker.maze_group, tracker, ctx, "help"))
    assert "!maze status" in ctx.sent[0][1].description


def test_maze_staff_command_in_dm_points_to_the_dashboard(clean_db, monkeypatch):
    monkeypatch.setenv("DASHBOARD_URL", DASHBOARD)
    tracker = MazeTracker(FakeBot())
    ctx = _dm_ctx()
    run(call(MazeTracker.maze_group, tracker, ctx, "start", "7d"))
    assert "only works in a server" in ctx.texts[0]
    assert f"{DASHBOARD}/player" in ctx.texts[0]


# ------------------------------------------------------------------- !help


def test_help_in_dm_lists_the_player_surface(clean_db):
    from cogs.help import Help

    ctx = _dm_ctx()
    run(call(Help.help_command, Help(FakeBot()), ctx))
    embed = ctx.sent[0][1]
    assert "DM" in embed.description
    names = [field.name for field in embed.fields]
    assert any("Player Pass" in name for name in names)


def test_help_topic_in_dm_is_player_safe(clean_db):
    from cogs.help import Help

    ctx = _dm_ctx()
    run(call(Help.help_command, Help(FakeBot()), ctx, "maze"))
    embed = ctx.sent[0][1]
    assert "!maze status" in embed.fields[0].value


# -------------------------------------------------------------- onboarding


def test_plain_dm_onboards_an_unlinked_player(clean_db, monkeypatch):
    monkeypatch.setenv("DASHBOARD_URL", DASHBOARD)
    player_cog._last_reply.clear()
    message, channel = _dm_message(42, "hello")
    run(PlayerPass.on_message(PlayerPass(FakeBot()), message))
    assert f"{DASHBOARD}/player" in channel.texts()[0]
    assert "free trial" in channel.texts()[0]


def test_plain_dm_is_silent_for_the_next_hour(clean_db, monkeypatch):
    monkeypatch.setenv("DASHBOARD_URL", DASHBOARD)
    player_cog._last_reply.clear()
    cog = PlayerPass(FakeBot())
    first, _ = _dm_message(42, "hello")
    run(PlayerPass.on_message(cog, first))
    second, channel = _dm_message(42, "hello again")
    run(PlayerPass.on_message(cog, second))
    assert channel.texts() == []


def test_plain_dm_hints_commands_for_an_active_pass(clean_db):
    _seed_pass(clean_db)
    player_cog._last_reply.clear()
    message, channel = _dm_message(42, "hi")
    run(PlayerPass.on_message(PlayerPass(FakeBot()), message))
    assert "!island status" in channel.texts()[0]


def test_plain_dm_from_an_active_player_is_not_marked_as_unlinked(clean_db, monkeypatch):
    monkeypatch.setenv("DASHBOARD_URL", DASHBOARD)
    _seed_pass(clean_db)
    player_cog._last_reply.clear()
    message, channel = _dm_message(42, "what can you do")
    run(PlayerPass.on_message(PlayerPass(FakeBot()), message))
    assert "free trial" not in channel.texts()[0]


def test_guild_chat_is_never_onboarded(clean_db):
    player_cog._last_reply.clear()
    guild = FakeGuild()
    channel = FakeChannel(guild=guild)
    message = FakeMessage(content="hello", author=FakeMember(42, guild=guild), guild=guild, channel=channel)
    run(PlayerPass.on_message(PlayerPass(FakeBot()), message))
    assert channel.texts() == []


def test_command_text_is_never_onboarded(clean_db):
    player_cog._last_reply.clear()
    message, channel = _dm_message(42, "!war status")
    run(PlayerPass.on_message(PlayerPass(FakeBot()), message))
    assert channel.texts() == []


# -------------------------------------------------------------- main.py gate


def test_premium_gate_lets_pass_through_on_a_locked_server(clean_db):
    clean_db.reset()
    clean_db.seed(
        "guilds",
        {
            "guild_id": 100,
            "is_blacklisted": False,
            "premium_status": "expired",
            "trial_ends_at": "2020-01-01T00:00:00+00:00",
        },
    )
    import main as botmain

    ctx = make_ctx()
    ctx.command = types.SimpleNamespace(name="pass")
    assert run(botmain.premium_gate(ctx)) is True
