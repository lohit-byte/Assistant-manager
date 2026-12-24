"""Regression tests for the Monster Legends bot (offline, no network).

Run with:  /data/data/com.termux/files/usr/bin/python3 -m pytest tests -q
"""

import asyncio
import json
import os
import re
import types
from datetime import datetime, timezone, timedelta

import pytest

import database
from fakes import (
    FakeAttachment,
    FakeBot,
    FakeChannel,
    FakeGuild,
    FakeInteraction,
    FakeMember,
    FakeMessage,
    FakeReactionPayload,
    FakeRole,
    call,
    make_ctx,
    run,
)

from cogs.admin import Admin
from cogs.billing import BillingManager
from cogs.help import Help
import cogs.maze as maze_module
from cogs.maze import MazeTracker
from cogs.team import Teams
from cogs.war import (
    AttackView,
    CountPromptView,
    CustomAttackModal,
    WAR,
    WarTracker,
    _due_pings,
    _initial_sent,
    _ping_phase_label,
    apply_attack,
    fmt_td,
    join_names,
    log_attack,
    parse_time,
    phase_at,
    progress_bar,
    reminder_war_end,
)
from maze_timing import DiscountWindow

GUILD = 100
CHANNEL = 10


def war_cog():
    return WarTracker(FakeBot())


def admin_cog():
    return Admin(FakeBot())


def seed_alias(db, discord_id, name, guild=GUILD):
    db.seed("users", {"discord_id": discord_id})
    db.seed("aliases", {"guild_id": guild, "discord_id": discord_id, "alias_name": name})


def seed_war(db, **overrides):
    # An active war is seeded 37h into the 48h war: still the attack phase, but
    # inside the last-12h window where the missing list is live.
    now = datetime.now(timezone.utc)
    row = {
        "channel_id": CHANNEL,
        "guild_id": GUILD,
        "war_start": (now - timedelta(hours=37)).isoformat(),
        "phase": "attack",
        "missing_list": [{"name": "sam"}, {"name": "bob"}],
        "absent_list": [],
        "attack_counts": {},
        "is_active": True,
    }
    row.update(overrides)
    db.seed("wars", row)
    return row


# --------------------------------------------------------------------- war


def test_war_attacks_pipe_syntax_records_the_name(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    seed_war(db)
    ctx = make_ctx(channel_id=CHANNEL)
    run(call(WarTracker.war_group, war_cog(), ctx, "attacks", "Sam", args="| 6"))

    row = db.one("wars", channel_id=CHANNEL)
    assert row["attack_counts"].get("sam") == 6
    assert all(m["name"].lower() != "sam" for m in row["missing_list"])


def test_war_attacks_space_syntax_records_the_name(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    seed_war(db)
    ctx = make_ctx(channel_id=CHANNEL)
    run(call(WarTracker.war_group, war_cog(), ctx, "attacks", "Sam", args="6"))

    assert db.one("wars", channel_id=CHANNEL)["attack_counts"].get("sam") == 6


def test_war_missing_add_resolves_a_mention(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    seed_war(db, missing_list=[])
    ctx = make_ctx(channel_id=CHANNEL)
    member = FakeMember(200, "Sam", administrator=False, guild=ctx.guild)
    ctx.guild.members.append(member)
    ctx.message.mentions = [member]

    run(war_cog().war_missing(ctx, "add", "<@200>"))

    missing = db.one("wars", channel_id=CHANNEL)["missing_list"]
    assert [m["name"] for m in missing] == ["sam"]


def test_war_missing_unknown_subcommand_does_not_remove(clean_db):
    db = clean_db
    seed_war(db)
    ctx = make_ctx(channel_id=CHANNEL)

    run(war_cog().war_missing(ctx, "bogus", "sam"))

    missing = db.one("wars", channel_id=CHANNEL)["missing_list"]
    assert any(m["name"] == "sam" for m in missing)
    assert any("Usage" in text for text in ctx.texts)


def _seed_two_missing_players(db, now):
    seed_alias(db, 200, "sam")
    seed_alias(db, 201, "bob")
    seed_war(db, war_start=(now - timedelta(hours=37)).isoformat(), missing_list=[])


def test_war_missing_add_accepts_several_mentions_in_one_command(clean_db):
    """Staff paste every name at once: treat each @mention as its own player."""
    db = clean_db
    now = datetime.now(timezone.utc)
    _seed_two_missing_players(db, now)
    ctx = make_ctx(channel_id=CHANNEL)
    for member_id, name in ((200, "Sam"), (201, "Bob")):
        ctx.guild.members.append(FakeMember(member_id, name, administrator=False, guild=ctx.guild))

    run(war_cog().war_missing(ctx, "add", "<@200> <@201>"))

    missing = db.one("wars", channel_id=CHANNEL)["missing_list"]
    assert {entry["name"] for entry in missing} == {"sam", "bob"}
    text = "\n".join(ctx.texts)
    assert "No alias" not in text
    assert "2 player" in text


def test_war_missing_add_reports_an_unknown_alias_next_to_the_valid_ones(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    _seed_two_missing_players(db, now)
    ctx = make_ctx(channel_id=CHANNEL)

    run(war_cog().war_missing(ctx, "add", "<@200>, ghost"))

    missing = db.one("wars", channel_id=CHANNEL)["missing_list"]
    assert [entry["name"] for entry in missing] == ["sam"]
    text = "\n".join(ctx.texts)
    assert "sam" in text
    assert "No alias" in text and "ghost" in text


def test_war_missing_add_keeps_an_alias_name_with_spaces_whole(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    seed_alias(db, 200, "fbw lloyd frontiera")
    seed_war(db, war_start=(now - timedelta(hours=37)).isoformat(), missing_list=[])
    ctx = make_ctx(channel_id=CHANNEL)

    run(war_cog().war_missing(ctx, "add", "fbw lloyd frontiera"))

    missing = db.one("wars", channel_id=CHANNEL)["missing_list"]
    assert [entry["name"] for entry in missing] == ["fbw lloyd frontiera"]


def test_war_missing_remove_accepts_several_mentions(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    seed_alias(db, 200, "sam")
    seed_alias(db, 201, "bob")
    seed_war(db, war_start=(now - timedelta(hours=37)).isoformat(),
             missing_list=[{"name": "sam", "id": 200}, {"name": "bob", "id": 201}])
    ctx = make_ctx(channel_id=CHANNEL)

    run(war_cog().war_missing(ctx, "remove", "<@200> <@201>"))

    assert db.one("wars", channel_id=CHANNEL)["missing_list"] == []


def test_attacks_done_message_is_recorded(clean_db):
    db = clean_db
    seed_alias(db, 1, "sam")
    seed_war(db, missing_list=[{"name": "sam"}, {"name": "bob"}], attack_counts={})
    ctx = make_ctx(channel_id=CHANNEL, display_name="Sam")
    war = war_cog()

    # Both documented formats must work: "<n> attacks done" and "attacks done <n>".
    for text, expected in (("4 attacks done", 4), ("attacks done 5", 5)):
        message = FakeMessage(content=text, author=ctx.author,
                              guild=ctx.guild, channel=ctx.channel)
        run(war.on_message(message))
        assert db.one("wars", channel_id=CHANNEL)["attack_counts"]["sam"] == expected
        # No confirmation line in the channel: a quiet ✅ on the report instead.
        assert message.replies == []
        assert message.reactions == ["✅"]
        db.one("wars", channel_id=CHANNEL)["missing_list"] = [{"name": "sam"}]


def test_attacks_done_handlers_are_registered_discord_listeners(clean_db):
    """Regression: calling the coroutine directly in tests bypasses discord's registration."""
    assert getattr(WarTracker.on_message, "__cog_listener__", False)
    assert getattr(WarTracker.on_raw_reaction_add, "__cog_listener__", False)


def test_attacks_done_accepts_a_fraction_of_the_requirement(clean_db):
    db = clean_db
    seed_alias(db, 900, "sam")
    seed_war(db, missing_list=[{"name": "sam"}], attack_counts={})
    ctx = make_ctx(channel_id=CHANNEL, author_id=900, display_name="Sam")
    message = FakeMessage(content="attacks done 4/6", author=ctx.author,
                          guild=ctx.guild, channel=ctx.channel)

    run(war_cog().on_message(message))

    row = db.one("wars", channel_id=CHANNEL)
    assert row["attack_counts"]["sam"] == 4
    # 4 of 6 is a partial report: the player still owes attacks, so they stay missing.
    assert any(entry.get("name") == "sam" for entry in row["missing_list"])


def test_attacks_done_fraction_at_the_target_clears_the_missing_entry(clean_db):
    db = clean_db
    seed_alias(db, 900, "sam")
    seed_war(db, missing_list=[{"name": "sam"}], attack_counts={})
    ctx = make_ctx(channel_id=CHANNEL, author_id=900, display_name="Sam")
    message = FakeMessage(content="attacks done 6/6", author=ctx.author,
                          guild=ctx.guild, channel=ctx.channel)

    run(war_cog().on_message(message))

    row = db.one("wars", channel_id=CHANNEL)
    assert row["attack_counts"]["sam"] == 6
    assert row["missing_list"] == []


def test_attacks_done_with_a_trailing_reaction_is_still_plain(clean_db):
    db = clean_db
    seed_alias(db, 900, "sam")
    seed_war(db, missing_list=[{"name": "sam"}], attack_counts={})
    ctx = make_ctx(channel_id=CHANNEL, author_id=900, display_name="Sam")
    message = FakeMessage(content="attacks done 6 ✅", author=ctx.author,
                          guild=ctx.guild, channel=ctx.channel)

    run(war_cog().on_message(message))

    assert db.one("wars", channel_id=CHANNEL)["attack_counts"]["sam"] == 6


def test_bare_attacks_done_asks_for_the_count_and_never_assumes_6(clean_db):
    """A numberless report is a claim, not a count: ask, never assume the maximum.

    A plain channel message cannot get an ephemeral reply from Discord, so the
    question is one channel line whose button opens the player-private modal.
    DMs stay untouched (they are for pass/billing notices only).
    """
    db = clean_db
    seed_alias(db, 900, "sam")
    seed_war(db, missing_list=[{"name": "sam"}], attack_counts={})
    ctx = make_ctx(channel_id=CHANNEL, author_id=900, display_name="Sam")
    player = ctx.author
    message = FakeMessage(content="Attacks done", author=player,
                          guild=ctx.guild, channel=ctx.channel)

    run(war_cog().on_message(message))

    # Nothing is recorded until the player answers, and no DM is sent.
    assert db.one("wars", channel_id=CHANNEL)["attack_counts"] == {}
    assert player.dms == []
    assert "how many attacks" in ctx.channel.sent_messages[-1].content.lower()
    view = ctx.channel.sent_kwargs[-1]["view"]
    assert isinstance(view, CountPromptView) and view.author_id == 900

    # Another member cannot answer someone else's count question.
    intruder = FakeInteraction(
        user=FakeMember(5, "Other", guild=ctx.guild), guild=ctx.guild,
        channel=ctx.channel)
    run(view.enter_count.callback(intruder))
    assert intruder.response.modals == []
    assert any("Only the player" in text for text in intruder.texts)

    # The player's own answer is recorded; a partial count stays missing.
    interaction = FakeInteraction(user=player, guild=ctx.guild, channel=ctx.channel)
    run(view.enter_count.callback(interaction))
    modal = interaction.response.modals[0]
    assert isinstance(modal, CustomAttackModal)
    modal.amount._value = "4"
    run(modal.on_submit(interaction))

    war = db.one("wars", channel_id=CHANNEL)
    assert war["attack_counts"]["sam"] == 4
    assert any(entry.get("name") == "sam" for entry in war["missing_list"])
    assert view.prompt.deleted is True


def test_attack_button_asks_privately_with_an_ephemeral_message(clean_db):
    """The reminder button is an interaction, so the count question is private."""
    db = clean_db
    seed_alias(db, 900, "sam")
    seed_war(db, missing_list=[{"name": "sam"}], attack_counts={})
    guild = FakeGuild(GUILD, me=FakeMember(999, "Bot", administrator=False))
    channel = guild.add_channel(FakeChannel(CHANNEL, guild=guild))
    player = FakeMember(900, "Sam", administrator=False, guild=guild)
    tracker = war_cog()

    async def make_view():
        return tracker.attack_view

    view = run(make_view())

    interaction = FakeInteraction(user=player, guild=guild, channel=channel)
    run(view.i_attacked.callback(interaction))

    # Only the presser sees the question; the bot records nothing yet.
    assert interaction.response.ephemeral == [True]
    assert "how many attacks" in interaction.texts[0].lower()
    prompt_view = interaction.response.kwargs[0]["view"]
    assert isinstance(prompt_view, CountPromptView)
    assert db.one("wars", channel_id=CHANNEL)["attack_counts"] == {}
    assert player.dms == []

    # The private Enter count button opens the modal and 6 clears the list.
    answer = FakeInteraction(user=player, guild=guild, channel=channel)
    run(prompt_view.enter_count.callback(answer))
    modal = answer.response.modals[0]
    assert isinstance(modal, CustomAttackModal)
    modal.amount._value = "6"
    run(modal.on_submit(answer))

    war = db.one("wars", channel_id=CHANNEL)
    assert war["attack_counts"]["sam"] == 6
    assert war["missing_list"] == []


def test_reports_before_the_attack_phase_are_not_counted(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    seed_alias(db, 900, "sam")
    seed_war(db, war_start=(now - timedelta(hours=10)).isoformat(), phase="defence",
             missing_list=[{"name": "sam"}], attack_counts={})
    ctx = make_ctx(channel_id=CHANNEL, author_id=900, display_name="Sam")
    message = FakeMessage(content="attacks done 6", author=ctx.author,
                          guild=ctx.guild, channel=ctx.channel)

    run(war_cog().on_message(message))

    assert db.one("wars", channel_id=CHANNEL)["attack_counts"] == {}
    assert message.replies and "attack phase starts" in message.replies[0]
    assert message.reactions == []


def test_attack_reminder_button_asks_the_player_privately(clean_db):
    """The reminder's ✅ I attacked button asks only that player how many they did."""
    db = clean_db
    now = datetime.now(timezone.utc)
    start = now - timedelta(hours=37)
    seed_alias(db, 900, "sam")
    war = seed_war(db, war_start=start.isoformat(),
                   missing_list=[{"name": "sam", "id": 900}], attack_counts={})
    bot = FakeBot()
    guild = FakeGuild(GUILD, me=FakeMember(999, "Bot", administrator=False))
    bot.guilds.append(guild)
    channel = guild.add_channel(FakeChannel(CHANNEL, guild=guild))
    player = FakeMember(900, "Sam", administrator=False, guild=guild)
    guild.members.append(player)
    tracker = WarTracker(bot)

    run(tracker.send_reminder(channel, war, start, "hours_12", "12h warning"))
    view = channel.sent_kwargs[-1]["view"]
    assert isinstance(view, AttackView)
    # A raw ✅ can never answer privately, so no reaction fallback is attached.
    assert channel.sent_messages[-1].reactions == []

    interaction = FakeInteraction(user=player, guild=guild, channel=channel)
    run(view.i_attacked.callback(interaction))
    assert interaction.response.ephemeral == [True]
    assert "how many attacks" in interaction.texts[-1].lower()
    prompt_view = interaction.response.kwargs[-1]["view"]
    assert isinstance(prompt_view, CountPromptView)
    assert prompt_view.author_id == 900
    assert db.one("wars", channel_id=CHANNEL)["attack_counts"] == {}

    # Another member cannot answer someone else's count question.
    intruder = FakeInteraction(
        user=FakeMember(5, "Other", guild=guild), guild=guild, channel=channel)
    run(prompt_view.enter_count.callback(intruder))
    assert intruder.response.modals == []
    assert any("Only the player" in text for text in intruder.texts)

    # The reporter's count is taken privately; answering the requirement drops
    # them off the missing list.
    answer = FakeInteraction(user=player, guild=guild, channel=channel)
    run(prompt_view.enter_count.callback(answer))
    modal = answer.response.modals[0]
    assert isinstance(modal, CustomAttackModal)
    modal.amount._value = "6"
    run(modal.on_submit(answer))
    war = db.one("wars", channel_id=CHANNEL)
    assert war["attack_counts"]["sam"] == 6
    assert war["missing_list"] == []


def test_long_message_mentioning_attacks_done_is_not_recorded(clean_db):
    """A chat line is not a report: tag the player and ask for the plain message."""
    db = clean_db
    seed_alias(db, 900, "sam")
    seed_war(db, missing_list=[{"name": "sam"}], attack_counts={})
    ctx = make_ctx(channel_id=CHANNEL, author_id=900, display_name="Sam")
    message = FakeMessage(content="attacks done lol", author=ctx.author,
                          guild=ctx.guild, channel=ctx.channel)

    run(war_cog().on_message(message))

    assert db.one("wars", channel_id=CHANNEL)["attack_counts"] == {}
    assert db.rows("war_logs") == []
    assert message.replies and "<@900>" in message.replies[0]
    assert "attacks done" in message.replies[0]
    assert message.reactions == ["❓"]


def test_long_message_from_a_player_who_already_reported_is_left_alone(clean_db):
    """Nothing is left to record, so the bot does not nag finished players."""
    db = clean_db
    seed_alias(db, 900, "sam")
    seed_war(db, missing_list=[], attack_counts={"sam": 6})
    ctx = make_ctx(channel_id=CHANNEL, author_id=900, display_name="Sam")
    message = FakeMessage(content="attacks done lol", author=ctx.author,
                          guild=ctx.guild, channel=ctx.channel)

    run(war_cog().on_message(message))

    assert message.replies == []
    assert message.reactions == []
    assert db.rows("war_logs") == []


def test_attacks_done_outside_an_active_war_is_ignored(clean_db):
    db = clean_db
    seed_alias(db, 900, "sam")
    seed_war(db, is_active=False, missing_list=[{"name": "sam"}], attack_counts={})
    ctx = make_ctx(channel_id=CHANNEL, author_id=900, display_name="Sam")
    message = FakeMessage(content="attacks done 6/6", author=ctx.author,
                          guild=ctx.guild, channel=ctx.channel)

    run(war_cog().on_message(message))

    assert db.one("wars", channel_id=CHANNEL)["attack_counts"] == {}


def test_warning_add_creates_missing_user_row(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    ctx = make_ctx()
    member = FakeMember(200, "Sam", administrator=False, guild=ctx.guild)
    ctx.guild.members.append(member)

    run(call(WarTracker.warning_group, war_cog(), ctx, "add", member.mention, reason="late"))

    assert db.one("warnings", discord_id=200) is not None
    assert db.one("users", discord_id=200) is not None


def test_warning_list_without_target_lists_guild_warnings(clean_db):
    db = clean_db
    db.seed("users", {"discord_id": 200})
    db.seed("warnings", {"id": 1, "guild_id": GUILD, "discord_id": 200, "reason": "late", "issued_by": 1})
    ctx = make_ctx()

    run(call(WarTracker.warning_group, war_cog(), ctx, "list"))

    assert any(embed is not None for _content, embed in ctx.sent)


# ------------------------------------------------------------------ alias


def test_alias_add_creates_missing_user_row(clean_db):
    db = clean_db
    ctx = make_ctx()
    member = FakeMember(200, "Sam", administrator=False, guild=ctx.guild)
    ctx.guild.members.append(member)
    ctx.message.mentions = [member]

    run(call(Admin.alias_group, admin_cog(), ctx, "add", args=f"{member.mention} sam"))

    assert db.one("users", discord_id=200) is not None
    assert db.one("aliases", guild_id=GUILD, discord_id=200, alias_name="sam") is not None


def test_alias_add_refuses_a_name_owned_by_another_player(clean_db):
    """Adding a taken name must not reassign that alias to the mention."""
    db = clean_db
    db.seed("users", {"discord_id": 300})
    db.seed("aliases", {"guild_id": GUILD, "discord_id": 300, "alias_name": "nav14"})
    ctx = make_ctx()
    member = FakeMember(200, "Sam", administrator=False, guild=ctx.guild)
    ctx.guild.members.append(member)
    ctx.message.mentions = [member]

    run(call(Admin.alias_group, admin_cog(), ctx, "add", args=f"{member.mention} nav14"))

    rows = db.rows("aliases")
    assert len(rows) == 1
    assert rows[0]["discord_id"] == 300
    assert any("already" in text.lower() and "<@300>" in text for text in ctx.texts)


def test_alias_list(clean_db):
    db = clean_db
    db.seed("users", {"discord_id": 200})
    db.seed("aliases", {"guild_id": GUILD, "discord_id": 200, "alias_name": "sam"})
    ctx = make_ctx()

    run(call(Admin.alias_group, admin_cog(), ctx, "list"))

    assert any(embed is not None for _content, embed in ctx.sent)


# ------------------------------------------------------------------- maze


def _seed_maze_event(db, start=None, end=None, event_id=1, **overrides):
    """Seed the shared maze event the cog reads from ``maze_events``."""
    if start is None:
        start = datetime.now(timezone.utc) + timedelta(hours=1)
    if end is None:
        end = start + timedelta(days=7)
    row = {
        "id": event_id,
        "event_start": start.isoformat(),
        "event_end": end.isoformat(),
        "maze_type": "7d",
        "status": "confirmed",
        "source": "report",
    }
    row.update(overrides)
    db.seed("maze_events", row)
    return row


def _seed_maze_subscription(db, **overrides):
    """Seed this server's ``maze_schedules`` subscription row."""
    row = {
        "guild_id": GUILD,
        "channel_id": CHANNEL,
        "ping_enabled_global": True,
        "ping_mention": "here",
        "ping_role_id": None,
        "sent_pings": [],
    }
    row.update(overrides)
    db.seed("maze_schedules", row)
    return row


def _discount_window(percent="20%", start=None):
    start = start or datetime.now(timezone.utc)
    return DiscountWindow(percent, start, start + timedelta(hours=8))


def _maze_bot():
    bot = FakeBot()
    guild = FakeGuild(GUILD, me=FakeMember(999, "Bot", administrator=False))
    bot.guilds.append(guild)
    channel = guild.add_channel(FakeChannel(CHANNEL, guild=guild))
    return bot, guild, channel


def test_maze_ping_survives_uncached_bot_member(clean_db):
    db = clean_db
    event = _seed_maze_event(db)
    _seed_maze_subscription(db)
    guild = FakeGuild(GUILD, me=None)  # bot member not cached
    channel = guild.add_channel(FakeChannel(CHANNEL, guild=guild))

    run(MazeTracker(FakeBot())._fire(GUILD, channel, _discount_window(), 0, event))

    assert channel.messages, "maze ping should still be sent without @everyone"
    assert all("@here" not in (content or "") for content, _embed in channel.messages)


def test_maze_ping_ignores_another_servers_channel(clean_db):
    """A row of guild A must not resolve a channel owned by guild B."""
    db = clean_db
    _seed_maze_event(db)
    other_guild_id, other_channel_id = 300, 30
    other_guild = FakeGuild(other_guild_id)
    other_channel = other_guild.add_channel(FakeChannel(other_channel_id, guild=other_guild))
    bot, _guild, _channel = _maze_bot()
    bot.guilds.append(other_guild)
    row = _seed_maze_subscription(db, channel_id=other_channel_id)

    channel = run(MazeTracker(bot)._resolve_channel(row))

    assert channel is None, "a maze ping must never resolve into another server"
    assert channel is not other_channel


def test_maze_restore_uses_guild_channel_fallback(clean_db):
    db = clean_db
    db.one("guilds", guild_id=GUILD)["maze_channel_id"] = CHANNEL
    _seed_maze_event(db)
    _seed_maze_subscription(db, channel_id=None)
    bot, _guild, _channel = _maze_bot()
    tracker = MazeTracker(bot)

    async def scenario():
        await tracker.sync()
        assert tracker.timers.get(GUILD), "schedule should be restored"
        assert tracker.signatures.get(GUILD) is not None
        tracker._cancel(GUILD)

    run(scenario())


def test_maze_sync_reschedules_after_dashboard_edit(clean_db):
    db = clean_db
    _seed_maze_event(db)
    _seed_maze_subscription(db)
    bot, _guild, _channel = _maze_bot()
    tracker = MazeTracker(bot)

    async def scenario():
        await tracker.sync()
        first_signature = tracker.signatures[GUILD]
        first_timers = tracker.timers[GUILD]
        # unchanged row -> timers are left alone
        await tracker.sync()
        assert tracker.signatures[GUILD] == first_signature
        assert tracker.timers[GUILD] is first_timers
        # dashboard edit -> new signature and fresh timers
        start = datetime.now(timezone.utc) + timedelta(hours=3)
        db.one("maze_events", id=1)["event_start"] = start.isoformat()
        await tracker.sync()
        assert tracker.signatures[GUILD] != first_signature
        assert tracker.timers[GUILD] is not first_timers
        assert tracker.timers[GUILD]
        tracker._cancel(GUILD)

    run(scenario())


def test_maze_unknown_channel_row_is_cancelled(clean_db):
    db = clean_db
    _seed_maze_event(db)
    _seed_maze_subscription(db, channel_id=999)
    bot, _guild, _channel = _maze_bot()
    tracker = MazeTracker(bot)

    async def scenario():
        tracker.timers[GUILD] = [asyncio.create_task(asyncio.sleep(60))]
        tracker.signatures[GUILD] = ("old",)
        await tracker.sync()
        assert GUILD not in tracker.timers
        assert tracker.signatures.get(GUILD) is not None

    run(scenario())


def test_maze_custom_schedule_is_used(clean_db):
    db = clean_db
    bot, _guild, _channel = _maze_bot()
    tracker = MazeTracker(bot)
    db.seed("maze_settings", {"id": 1, "windows": [[1, 2, "10%"]]})
    assert run(tracker._fetch_windows()) == ((1, 2, "10%"),)

    # An impossible edited ladder is ignored so the built-in one is used.
    db.one("maze_settings", id=1)["windows"] = [[2, 1, "10%"]]
    assert run(tracker._fetch_windows()) is None


def test_maze_stale_timer_does_not_ping_after_reschedule(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    event = _seed_maze_event(db, start=now + timedelta(hours=2))
    _seed_maze_subscription(db)
    stale_event = {"id": event["id"],
                   "event_start": (now + timedelta(hours=1)).isoformat()}
    _bot, _guild, channel = _maze_bot()

    run(MazeTracker(FakeBot())._fire(
        GUILD, channel, _discount_window(start=now + timedelta(hours=2)), 0, stale_event))

    assert channel.messages == []


# -------------------------------------------------------------- pure logic


def test_parse_time():
    assert parse_time("20h") == timedelta(hours=20)
    assert parse_time("1h30m") == timedelta(hours=1, minutes=30)
    assert parse_time("45m") == timedelta(minutes=45)
    assert parse_time("nope") is None
    assert parse_time("0h") is None


def test_phase_timeline():
    start = datetime(2026, 1, 1, tzinfo=timezone.utc)
    assert phase_at(start, start) == "defence"
    assert phase_at(start, start + timedelta(hours=23)) == "defence"
    assert phase_at(start, start + timedelta(hours=25)) == "attack"
    assert phase_at(start, start + timedelta(hours=48)) == "ended"


# ------------------------------------------------------------------- main


def test_command_error_handler_tells_the_user():
    import main as botmain

    ctx = make_ctx()
    ctx.command = types.SimpleNamespace(name="war")
    error = botmain.commands.CommandInvokeError(ValueError("secret internals"))

    run(botmain.on_command_error(ctx, error))

    assert ctx.texts, "the user should get an error message"
    assert all("secret internals" not in text for text in ctx.texts)


def test_help_and_war_stay_free_when_trial_expired(clean_db):
    db = clean_db
    db.reset()
    db.seed("guilds", {"guild_id": GUILD, "premium_status": "expired",
                       "trial_ends_at": "2020-01-01T00:00:00+00:00"})
    import main as botmain

    ctx = make_ctx()
    ctx.command = types.SimpleNamespace(name="help")
    assert run(botmain.premium_gate(ctx)) is True

    ctx.command = types.SimpleNamespace(name="war")
    assert run(botmain.premium_gate(ctx)) is True

    ctx.command = types.SimpleNamespace(name="maze")
    assert run(botmain.premium_gate(ctx)) is False
    assert any("Upgrade" in text and f"/dashboard/{GUILD}/billing" in text for text in ctx.texts)


def test_maze_start_schedules_and_signature(clean_db, monkeypatch):
    db = clean_db
    bot, _guild, channel = _maze_bot()
    tracker = MazeTracker(bot)
    ctx = make_ctx(channel_id=CHANNEL)
    ctx.channel = channel
    monkeypatch.setattr(maze_module, "PLATFORM_ADMIN_IDS", {ctx.author.id})

    run(call(MazeTracker.maze_group, tracker, ctx, "start", "7d", arg2="6d12h"))

    event = db.one("maze_events", status="confirmed")
    assert event is not None and event["event_end"]
    assert db.one("maze_schedules", guild_id=GUILD) is not None
    assert tracker.signatures.get(GUILD) is not None

    async def cleanup():
        tracker._cancel(GUILD)

    run(cleanup())


def test_maze_start_refuses_a_non_operator(clean_db, monkeypatch):
    db = clean_db
    bot, _guild, channel = _maze_bot()
    tracker = MazeTracker(bot)
    ctx = make_ctx(channel_id=CHANNEL)
    ctx.channel = channel
    monkeypatch.setattr(maze_module, "PLATFORM_ADMIN_IDS", set())

    run(call(MazeTracker.maze_group, tracker, ctx, "start", "7d", arg2="6d12h"))

    assert db.one("maze_events", status="confirmed") is None
    assert any("Only platform operators" in text for text in ctx.texts)


def test_maze_status_is_public(clean_db):
    db = clean_db
    db.seed("maze_schedules", {"guild_id": GUILD, "event_start": "2026-01-01T00:00:00+00:00",
                               "event_end": "2099-01-01T00:00:00+00:00",
                               "maze_type": "7d", "ping_enabled_global": True})
    ctx = make_ctx(channel_id=CHANNEL, administrator=False)

    run(call(MazeTracker.maze_group, MazeTracker(FakeBot()), ctx, "status"))

    assert any(embed is not None for _content, embed in ctx.sent)


# ------------------------------------------------- audit round 2 regressions


def test_war_attacks_resolves_a_mention(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    seed_war(db, missing_list=[{"name": "sam"}], attack_counts={})
    ctx = make_ctx(channel_id=CHANNEL)
    member = FakeMember(200, "Sam", administrator=False, guild=ctx.guild)
    ctx.guild.members.append(member)
    ctx.message.mentions = [member]

    run(call(WarTracker.war_group, war_cog(), ctx, "attacks", "<@200>", args="6"))

    row = db.one("wars", channel_id=CHANNEL)
    assert row["attack_counts"]["sam"] == 6
    assert row["missing_list"] == []


def test_war_attacks_lowering_count_readds_to_missing(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    seed_war(db, missing_list=[], attack_counts={"sam": 5})
    ctx = make_ctx(channel_id=CHANNEL)

    run(call(WarTracker.war_group, war_cog(), ctx, "attacks", "Sam", args="2"))

    row = db.one("wars", channel_id=CHANNEL)
    assert row["attack_counts"]["sam"] == 2
    assert any(m["name"] == "sam" for m in row["missing_list"])


def test_force_premium_clears_a_past_expiry(clean_db):
    db = clean_db
    db.reset()
    db.seed("guilds", {"guild_id": GUILD, "premium_status": "premium",
                       "premium_ends_at": "2020-01-01T00:00:00+00:00",
                       "trial_ends_at": "2020-01-01T00:00:00+00:00"})
    import main as botmain
    from database import check_premium_status

    ctx = make_ctx(author_id=botmain.DEVELOPER_ID)
    run(botmain.force_command.callback(ctx, "premium", "elite"))

    row = db.one("guilds", guild_id=GUILD)
    ends = datetime.fromisoformat(row["premium_ends_at"].replace("Z", "+00:00"))
    assert ends > datetime.now(timezone.utc)
    assert row["plan"] == "elite_yearly"
    assert row["max_teams"] == 1_000_000
    assert check_premium_status(GUILD) is True


def test_premium_gate_defers_dm_to_guild_only_check(clean_db):
    import main as botmain

    ctx = make_ctx()
    ctx.guild = None
    ctx.command = types.SimpleNamespace(name="war")
    assert run(botmain.premium_gate(ctx)) is True


def test_maze_old_date_rolls_into_the_future(clean_db, monkeypatch):
    db = clean_db
    bot, _guild, channel = _maze_bot()
    tracker = MazeTracker(bot)
    ctx = make_ctx(channel_id=CHANNEL)
    ctx.channel = channel
    monkeypatch.setattr(maze_module, "PLATFORM_ADMIN_IDS", {ctx.author.id})

    run(call(MazeTracker.maze_group, tracker, ctx, "start", "7d", arg2="01/01/2020"))

    event = db.one("maze_events", status="confirmed")
    end = datetime.fromisoformat(event["event_end"].replace("Z", "+00:00"))
    if end.tzinfo is None:
        end = end.replace(tzinfo=timezone.utc)
    assert end > datetime.now(timezone.utc)

    async def cleanup():
        tracker._cancel(GUILD)

    run(cleanup())


def test_billing_renewal_resets_expired_marker(clean_db):

    db = clean_db
    bot, _guild, _channel = _maze_bot()
    manager = object.__new__(BillingManager)
    manager.bot = bot
    row = db.one("guilds", guild_id=GUILD)
    row.update({"premium_status": "premium",
                "premium_ends_at": "2099-01-01T00:00:00+00:00",
                "last_renewal_ping": -1})

    run(manager._process_guild(dict(row), datetime.now(timezone.utc)))

    assert db.one("guilds", guild_id=GUILD)["last_renewal_ping"] == 0


def test_non_staff_denied_through_async_role_lookup(clean_db):
    ctx = make_ctx(administrator=False)

    run(call(Admin.alias_group, admin_cog(), ctx, "list"))

    assert any("Aliases permission" in text for text in ctx.texts)


# --------------------------------------------------- feature: maze alerts


def test_maze_alerts_dm_preference(clean_db):
    db = clean_db
    ctx = make_ctx(channel_id=CHANNEL)

    run(call(MazeTracker.maze_group, MazeTracker(FakeBot()), ctx, "alerts", "dm"))

    row = db.one("player_ping_settings", guild_id=GUILD, discord_id=1)
    assert row["maze_alert_mode"] == "dm"
    assert row["maze_pings_enabled"] is True
    assert any("DM" in text for text in ctx.texts)


def test_maze_alerts_off_preference(clean_db):
    db = clean_db
    ctx = make_ctx(channel_id=CHANNEL)

    run(call(MazeTracker.maze_group, MazeTracker(FakeBot()), ctx, "alerts", "off"))

    row = db.one("player_ping_settings", guild_id=GUILD, discord_id=1)
    assert row["maze_alert_mode"] == "off"
    assert row["maze_pings_enabled"] is False


def test_maze_ping_uses_here_and_dms_opt_ins(clean_db):
    db = clean_db
    bot, guild, channel = _maze_bot()
    member = FakeMember(200, "Sam", administrator=False, guild=guild)
    guild.members.append(member)
    db.seed("users", {"discord_id": 200})
    event = _seed_maze_event(db)
    _seed_maze_subscription(db, ping_mention="here")
    db.seed("player_ping_settings", {"guild_id": GUILD, "discord_id": 200,
                                     "maze_alert_mode": "dm", "maze_pings_enabled": True})

    run(MazeTracker(bot)._fire(GUILD, channel, _discount_window(), 0, event))

    assert any("@here" in (content or "") for content in channel.texts())
    assert member.dms, "a DM-alert player should get a DM"


def test_maze_set_ping_everyone(clean_db):
    db = clean_db
    db.seed("maze_schedules", {"guild_id": GUILD, "event_end": "2099-01-01T00:00:00+00:00"})
    ctx = make_ctx(channel_id=CHANNEL)

    run(call(MazeTracker.maze_group, MazeTracker(FakeBot()), ctx, "set", "ping", arg2="everyone"))

    assert db.one("maze_schedules", guild_id=GUILD)["ping_mention"] == "everyone"


def test_maze_set_ping_role(clean_db):
    db = clean_db
    db.seed("maze_schedules", {"guild_id": GUILD, "event_end": "2099-01-01T00:00:00+00:00"})
    ctx = make_ctx(channel_id=CHANNEL)
    role = FakeRole(555, "Maze Alerts")
    ctx.guild.roles.append(role)
    ctx.message.role_mentions = [role]

    run(call(MazeTracker.maze_group, MazeTracker(FakeBot()), ctx, "set", "ping", arg2="role"))

    row = db.one("maze_schedules", guild_id=GUILD)
    assert row["ping_mention"] == "role"
    assert row["ping_role_id"] == 555


def test_maze_status_shows_ping_details(clean_db):
    db = clean_db
    _seed_maze_event(db, status="confirmed")
    _seed_maze_subscription(db, ping_mention="here")
    ctx = make_ctx(channel_id=CHANNEL)

    run(call(MazeTracker.maze_group, MazeTracker(FakeBot()), ctx, "status"))

    embed = next(e for _c, e in ctx.sent if e is not None)
    fields = {field.name: field.value for field in embed.fields}
    assert "Discounts" in fields
    assert "This server" in fields
    assert "@here" in fields["This server"]
    assert "Alerts: on" in fields["This server"]


# --------------------------------------------------- feature: war timeline


def test_war_due_and_initial_pings():
    now = datetime(2026, 1, 3, tzinfo=timezone.utc)
    war_end = now + timedelta(hours=12)
    assert [key for key, _label, _at in _due_pings(war_end, set(), now)] == ["hours_12"]

    # A war that began 40h ago: defence/attack-start/12h reminders are stale.
    war_end = now + timedelta(hours=8)
    initial = _initial_sent(war_end, now)
    assert "defence_30m" in initial
    assert "attack_started" in initial
    assert "hours_12" in initial
    assert "hours_6" not in initial


def test_war_board_embed_matches_live_style():
    now = datetime.now(timezone.utc)
    war = {
        "channel_id": CHANNEL, "guild_id": GUILD,
        "war_start": (now - timedelta(hours=37)).isoformat(),
        "phase": "attack", "is_active": True,
        "missing_list": [{"name": "sam"}],
        "absent_list": [{"name": "FBW SunnyMC47"}],
        "sent_pings": ["defence_30m", "attack_started"],
        "status_message_id": None,
    }
    channel = FakeChannel(CHANNEL, name="FBW")

    embed = WarTracker(FakeBot()).build_embed(war, channel=channel)

    assert embed.title == "⚔️ ATTACK PHASE — FBW"
    assert "Defence phase ended" in embed.description
    fields = {field.name: field.value for field in embed.fields}
    assert "🏖️ Excused (absence channel) — 1" in fields
    assert "⚠️ Missing (1)" in fields, "37h in: the missing list is live"
    assert "6h warning" in fields["🔔 Pings"]
    assert "Pings sent: 2/7" in fields["🔔 Pings"]


def test_war_board_command_posts_live_message(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    seed_war(db, war_start=(now - timedelta(hours=1)).isoformat(), phase="defence")
    ctx = make_ctx(channel_id=CHANNEL)

    run(call(WarTracker.war_group, war_cog(), ctx, "board"))

    row = db.one("wars", channel_id=CHANNEL)
    assert row["status_message_id"] is not None
    assert any(embed is not None for _c, embed in ctx.channel.messages)


def test_war_missing_add_is_alias_only_and_does_not_ping(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    seed_war(db, war_start=(now - timedelta(hours=37)).isoformat(), missing_list=[])
    seed_alias(db, 200, "sam")
    ctx = make_ctx(channel_id=CHANNEL)
    member = FakeMember(200, "Sam", administrator=False, guild=ctx.guild)
    ctx.guild.members.append(member)

    run(war_cog().war_missing(ctx, "add", "sam"))

    row = db.one("wars", channel_id=CHANNEL)
    assert any(entry.get("id") == 200 for entry in row["missing_list"])
    # Pings only happen in announcement messages, never as a command side effect.
    assert not member.dms
    assert all("<@200>" not in (content or "") for content, _embed in ctx.channel.messages)


def test_finish_war_falls_back_to_the_team_role_without_staff_roles(clean_db):
    """Phase 1 dropped the old staff-role ping; the war-end notice pings the team role."""
    db = clean_db
    now = datetime.now(timezone.utc)
    seed_war(db, war_start=(now - timedelta(hours=49)).isoformat(), team_role_id=555)
    _bot, guild, channel = _maze_bot()
    guild.roles.append(FakeRole(555, "Team A"))

    run(war_cog().finish_war(CHANNEL, channel))

    assert db.one("wars", channel_id=CHANNEL)["is_active"] is False
    assert any("<@&555>" in (content or "") for content, _embed in channel.messages)


def test_billing_expiry_dms_the_owner(clean_db):

    db = clean_db
    bot, guild, _channel = _maze_bot()
    manager = object.__new__(BillingManager)
    manager.bot = bot
    row = db.one("guilds", guild_id=GUILD)
    row.update({
        "premium_status": "premium",
        "premium_ends_at": (datetime.now(timezone.utc) - timedelta(hours=1)).isoformat(),
        "last_renewal_ping": 0,
    })

    run(manager._process_guild(dict(row), datetime.now(timezone.utc)))

    assert db.one("guilds", guild_id=GUILD)["premium_status"] == "expired"
    assert guild.owner.dms, "the owner should receive a premium-expiry DM"


def test_billing_reminders_deep_link_to_the_servers_billing_page(clean_db):
    """A reminder that links to the dashboard root never reaches the plan picker."""

    db = clean_db
    bot, guild, _channel = _maze_bot()
    manager = object.__new__(BillingManager)
    manager.bot = bot
    billing_url = f"https://dashboard.test/dashboard/{GUILD}/billing"

    row = db.one("guilds", guild_id=GUILD)
    row.update({
        "premium_status": "premium",
        "premium_ends_at": (datetime.now(timezone.utc) - timedelta(hours=1)).isoformat(),
        "last_renewal_ping": 0,
    })
    run(manager._process_guild(dict(row), datetime.now(timezone.utc)))
    assert billing_url in guild.owner.dms[-1][1].description

    trial = dict(row)
    trial.update({
        "premium_status": "trial",
        "trial_ends_at": (datetime.now(timezone.utc) - timedelta(hours=1)).isoformat(),
        "last_renewal_ping": 0,
    })
    run(manager._process_trial_guild(trial, datetime.now(timezone.utc)))
    assert billing_url in guild.owner.dms[-1][1].description


def test_ended_trial_moves_the_server_to_the_free_plan(clean_db):
    db = clean_db
    bot, guild, _channel = _maze_bot()
    manager = object.__new__(BillingManager)
    manager.bot = bot
    row = db.one("guilds", guild_id=GUILD)
    row.update({
        "premium_status": "trial",
        "trial_ends_at": (datetime.now(timezone.utc) - timedelta(hours=1)).isoformat(),
        "last_renewal_ping": 0,
    })

    run(manager._process_trial_guild(dict(row), datetime.now(timezone.utc)))

    assert db.one("guilds", guild_id=GUILD)["premium_status"] == "expired"
    notice = guild.owner.dms[-1][1]
    assert "free plan" in notice.title.lower()
    assert "war tracking" in notice.description.lower()
    assert "paused" not in notice.description.lower()


def test_war_board_stop_disables_auto_board(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    seed_war(db, war_start=(now - timedelta(hours=1)).isoformat(), phase="defence")
    ctx = make_ctx(channel_id=CHANNEL)
    tracker = war_cog()

    run(call(WarTracker.war_group, tracker, ctx, "board"))
    run(call(WarTracker.war_group, tracker, ctx, "board", "stop"))

    assert db.one("wars", channel_id=CHANNEL)["status_message_id"] == -1


# ------------------------------------------- aliases-only + announcement pings


def test_war_team_role_is_pinged_in_announcements(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    war = seed_war(db, war_start=(now - timedelta(hours=1)).isoformat(), team_role_id=777)
    _bot, guild, channel = _maze_bot()
    guild.roles.append(FakeRole(777, "Team A"))
    tracker = war_cog()

    run(tracker._send_ping(channel, "⏰ test reminder", war=war))

    assert any("<@&777>" in (content or "") for content, _embed in channel.messages)
    allowed = channel.sent_kwargs[-1]["allowed_mentions"]
    assert allowed.roles is True
    assert allowed.everyone is False


def test_war_announcement_falls_back_to_here(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    war = seed_war(db, war_start=(now - timedelta(hours=1)).isoformat())
    _bot, _guild, channel = _maze_bot()
    tracker = war_cog()

    run(tracker._send_ping(channel, "⏰ test reminder", war=war))

    assert any("@here" in (content or "") for content, _embed in channel.messages)
    assert channel.sent_kwargs[-1]["allowed_mentions"].everyone is True


def test_war_12h_reminder_mentions_only_missing_players_not_the_team_role(clean_db):
    """A player reminder must not ping the whole team role: done players get nudged."""
    db = clean_db
    now = datetime.now(timezone.utc)
    start = now - timedelta(hours=36)
    seed_alias(db, 200, "sam")
    war = seed_war(db, war_start=start.isoformat(), team_role_id=777,
                   missing_list=[{"name": "sam", "id": 200}])
    _bot, guild, channel = _maze_bot()
    guild.roles.append(FakeRole(777, "Team A"))
    sam = FakeMember(200, "Sam", guild=guild)
    sam.roles = [FakeRole(777, "Team A")]
    guild.members.append(sam)
    tracker = war_cog()

    run(tracker.send_reminder(channel, war, start, "hours_12", "12h warning"))

    content = channel.last_text()
    assert "<@200>" in content
    assert "<@&777>" not in content, "attack reminders must not ping the whole team"
    assert channel.sent_kwargs[-1]["allowed_mentions"].roles is False
    assert "12 hours left" in content
    assert "War started" not in content, (
        "scheduled attack reminders must not carry the staff warning's war-start line")
    assert "@everyone" not in content


def test_war_missing_rejects_unknown_alias(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    seed_war(db, war_start=(now - timedelta(hours=37)).isoformat(), missing_list=[])
    ctx = make_ctx(channel_id=CHANNEL)

    run(war_cog().war_missing(ctx, "add", "ghost"))

    assert db.one("wars", channel_id=CHANNEL)["missing_list"] == []
    assert any("No alias" in text for text in ctx.texts)


def test_war_attacks_rejects_unknown_alias(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    seed_war(db, war_start=(now - timedelta(hours=1)).isoformat(), attack_counts={})
    ctx = make_ctx(channel_id=CHANNEL)

    run(call(WarTracker.war_group, war_cog(), ctx, "attacks", "ghost", args="6"))

    assert db.one("wars", channel_id=CHANNEL)["attack_counts"] == {}
    assert any("No alias" in text for text in ctx.texts)


def test_attack_logging_requires_an_alias(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    seed_war(db, war_start=(now - timedelta(hours=30)).isoformat(),
             missing_list=[{"name": "bob"}], attack_counts={})
    ctx = make_ctx(channel_id=CHANNEL, display_name="Bob")
    message = FakeMessage(content="2 attacks done", author=ctx.author,
                          guild=ctx.guild, channel=ctx.channel)

    run(war_cog().on_message(message))

    assert db.one("wars", channel_id=CHANNEL)["attack_counts"] == {}
    assert message.replies
    assert "alias" in (message.replies[0] or "")


def test_warning_add_requires_an_alias(clean_db):
    db = clean_db
    ctx = make_ctx()
    member = FakeMember(200, "Sam", administrator=False, guild=ctx.guild)
    ctx.guild.members.append(member)

    run(call(WarTracker.warning_group, war_cog(), ctx, "add", member.mention, reason="late"))

    assert db.rows("warnings") == []
    assert any("no alias" in text.lower() for text in ctx.texts)


def test_war_set_role_command(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    seed_war(db, war_start=(now - timedelta(hours=1)).isoformat())
    ctx = make_ctx(channel_id=CHANNEL)
    role = FakeRole(777, "Team A")
    ctx.guild.roles.append(role)
    ctx.message.role_mentions = [role]

    run(call(WarTracker.war_group, war_cog(), ctx, "set", "role", args="<@&777>"))

    assert db.one("wars", channel_id=CHANNEL)["team_role_id"] == 777
    # The confirmation names the role; a live mention would ping the whole team
    # from a plain command reply.
    assert any("Team A" in text for text in ctx.texts)
    assert all("<@&777>" not in text for text in ctx.texts)


def test_war_board_shows_team_role(clean_db):
    now = datetime.now(timezone.utc)
    war = {
        "guild_id": GUILD, "channel_id": CHANNEL, "is_active": True,
        "war_start": (now - timedelta(hours=1)).isoformat(),
        "phase": "defence", "missing_list": [], "absent_list": [],
        "sent_pings": [], "team_role_id": 777, "status_message_id": None,
    }
    guild = FakeGuild(GUILD, me=FakeMember(999, "Bot", administrator=False))
    guild.roles.append(FakeRole(777, "Team A"))
    channel = guild.add_channel(FakeChannel(CHANNEL, guild=guild, name="team-a"))

    embed = war_cog().build_embed(war, channel=channel)

    fields = {field.name: field.value for field in embed.fields}
    assert fields.get("🔔 Team role") == "<@&777>"


def test_war_team_role_survives_starting_the_next_war(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    seed_war(db, war_start=(now - timedelta(hours=60)).isoformat(), phase="ended",
             is_active=False, team_role_id=777)
    ctx = make_ctx(channel_id=CHANNEL)

    run(call(WarTracker.war_group, war_cog(), ctx, "defence", "ends", args="20h"))

    assert db.one("wars", channel_id=CHANNEL)["team_role_id"] == 777


def test_finish_war_falls_back_to_the_team_role_without_staff_roles(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    war = seed_war(db, war_start=(now - timedelta(hours=1)).isoformat(), team_role_id=777)
    _bot, guild, channel = _maze_bot()
    guild.roles.append(FakeRole(777, "Team A"))
    tracker = war_cog()

    run(tracker._send_staff_ping(channel, tracker.build_embed(war), war))

    assert any("<@&777>" in (content or "") for content, _embed in channel.messages)
    assert channel.sent_kwargs[-1]["allowed_mentions"].roles is True


def test_war_missing_remove_works_after_the_alias_is_deleted(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    seed_war(db, war_start=(now - timedelta(hours=37)).isoformat(),
             missing_list=[{"name": "ghost"}])
    ctx = make_ctx(channel_id=CHANNEL)

    run(war_cog().war_missing(ctx, "remove", "ghost"))

    assert db.one("wars", channel_id=CHANNEL)["missing_list"] == []


def test_attack_logging_prefers_the_alias_tracked_by_the_war(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    seed_alias(db, 1, "s4m")
    seed_alias(db, 1, "sam")
    seed_war(db, war_start=(now - timedelta(hours=37)).isoformat(),
             missing_list=[{"name": "sam"}], attack_counts={})
    ctx = make_ctx(channel_id=CHANNEL)
    message = FakeMessage(content="6 attacks done", author=ctx.author,
                          guild=ctx.guild, channel=ctx.channel)

    run(war_cog().on_message(message))

    row = db.one("wars", channel_id=CHANNEL)
    assert row["attack_counts"] == {"sam": 6}
    assert row["missing_list"] == []


def test_war_set_role_accepts_a_raw_id_and_none(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    seed_war(db, war_start=(now - timedelta(hours=1)).isoformat())
    ctx = make_ctx(channel_id=CHANNEL)
    ctx.guild.roles.append(FakeRole(777, "Team A"))
    ctx.message.role_mentions = []
    tracker = war_cog()

    run(call(WarTracker.war_group, tracker, ctx, "set", "ROLE", args="777"))
    assert db.one("wars", channel_id=CHANNEL)["team_role_id"] == 777

    run(call(WarTracker.war_group, tracker, ctx, "set", "role", args="none"))
    assert db.one("wars", channel_id=CHANNEL)["team_role_id"] is None


def test_war_absent_add_and_remove_by_alias(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    seed_alias(db, 200, "sam")
    seed_war(db, war_start=(now - timedelta(hours=1)).isoformat(),
             missing_list=[{"name": "sam"}], absent_list=[])
    ctx = make_ctx(channel_id=CHANNEL)
    tracker = war_cog()

    run(tracker.war_absent(ctx, "add", "sam"))
    row = db.one("wars", channel_id=CHANNEL)
    assert [a.get("name") for a in row["absent_list"]] == ["sam"]
    assert row["missing_list"] == []

    run(tracker.war_absent(ctx, "remove", "sam"))
    assert db.one("wars", channel_id=CHANNEL)["absent_list"] == []


def test_war_absent_add_accepts_several_mentions(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    seed_alias(db, 200, "sam")
    seed_alias(db, 201, "bob")
    seed_war(db, war_start=(now - timedelta(hours=1)).isoformat(),
             missing_list=[{"name": "sam"}, {"name": "bob"}], absent_list=[])
    ctx = make_ctx(channel_id=CHANNEL)

    run(war_cog().war_absent(ctx, "add", "<@200> <@201>"))

    row = db.one("wars", channel_id=CHANNEL)
    assert {entry["name"] for entry in row["absent_list"]} == {"sam", "bob"}
    assert row["missing_list"] == []


# -------------------------------------------------- feature: team captains


def seed_team(db, team_id=1, guild=GUILD, name="A", war_channel_id=CHANNEL,
              team_role_id=None,
              attacks_required=None, exempt_absent=None):
    db.seed("teams", {"id": team_id, "guild_id": guild, "name": name,
                      "war_channel_id": war_channel_id,
                      "team_role_id": team_role_id,
                      "attacks_required": attacks_required,
                      "exempt_absent": exempt_absent})
    return team_id


def seed_team_player(db, team_id, discord_id, alias=None):
    db.seed("users", {"discord_id": discord_id})
    db.seed("team_players", {"team_id": team_id, "discord_id": discord_id})
    if alias:
        db.seed("aliases", {"guild_id": GUILD, "discord_id": discord_id, "alias_name": alias})


def seed_captain(db, team_id, discord_id):
    db.seed("users", {"discord_id": discord_id})
    db.seed("team_captains", {"team_id": team_id, "discord_id": discord_id})


def start_war(cog, ctx, phase="attack", time_left="20h"):
    """Start a war without leaving the live status updater running in the test loop."""
    async def _noop(*_args, **_kwargs):
        return None

    cog.status_updater = _noop
    run(cog.start_timer(ctx, phase, time_left))
    return cog


def _war_started_fields(ctx):
    embed = next(
        embed for _content, embed in ctx.sent
        if embed is not None and "War tracking started" in str(embed.title)
    )
    return {field.name: field.value for field in embed.fields}


def test_war_start_does_not_seed_the_missing_list(clean_db):
    """The list is silent for defence + the first 12h: a fresh war starts empty."""
    db = clean_db
    team_id = seed_team(db, war_channel_id=CHANNEL)
    seed_team_player(db, team_id, 200, alias="sam")
    seed_team_player(db, team_id, 201, alias="bob")
    ctx = make_ctx(channel_id=CHANNEL)

    start_war(war_cog(), ctx)

    assert db.one("wars", channel_id=CHANNEL)["missing_list"] == []
    field = _war_started_fields(ctx)["Missing list"]
    assert "starts in" in field.lower()
    assert "12h" in field


def test_war_start_does_not_report_a_database_error_when_only_messaging_fails(clean_db):
    """The upsert commits before the confirmation send; a later failure must say so."""
    db = clean_db
    ctx = make_ctx(channel_id=CHANNEL)
    original_send = ctx.send
    calls = []

    async def flaky_send(*args, **kwargs):
        calls.append(args)
        if len(calls) == 1:
            raise RuntimeError("discord send failed")
        return await original_send(*args, **kwargs)

    ctx.send = flaky_send
    start_war(war_cog(), ctx)

    assert db.one("wars", channel_id=CHANNEL)["is_active"] is True
    assert "War tracking was saved" in ctx.texts[-1]
    assert "Nothing was changed" not in ctx.texts[-1]


def test_starting_inside_the_window_fills_one_entry_per_player(clean_db):
    """5h left in the attack phase: the window is open, so the list fills at once."""
    db = clean_db
    team_id = seed_team(db, war_channel_id=CHANNEL)
    seed_team_player(db, team_id, 200, alias="sam")
    db.seed("aliases", {"guild_id": GUILD, "discord_id": 200, "alias_name": "s4m"})
    seed_team_player(db, team_id, 201, alias="bob")
    ctx = make_ctx(channel_id=CHANNEL)

    start_war(war_cog(), ctx, phase="attack", time_left="5h")

    missing = db.one("wars", channel_id=CHANNEL)["missing_list"]
    assert len(missing) == 2
    assert {int(entry["id"]) for entry in missing} == {200, 201}


def test_war_start_without_a_team_keeps_the_missing_list_empty(clean_db):
    db = clean_db
    ctx = make_ctx(channel_id=CHANNEL)

    start_war(war_cog(), ctx)

    assert db.one("wars", channel_id=CHANNEL)["missing_list"] == []
    assert "starts in" in _war_started_fields(ctx)["Missing list"].lower()


def test_war_start_with_an_empty_roster_stays_silent(clean_db):
    db = clean_db
    seed_team(db, name="FBW", war_channel_id=CHANNEL)
    ctx = make_ctx(channel_id=CHANNEL)

    start_war(war_cog(), ctx)

    assert db.one("wars", channel_id=CHANNEL)["missing_list"] == []
    note = _war_started_fields(ctx)["Missing list"]
    assert "starts in" in note.lower()
    assert "12h" in note


def test_rebasing_an_active_war_keeps_reports_and_missing_entries(clean_db):
    """Re-issuing the timer mid-war must not wipe what players already reported."""
    db = clean_db
    team_id = seed_team(db, war_channel_id=CHANNEL)
    seed_team_player(db, team_id, 200, alias="sam")
    seed_team_player(db, team_id, 201, alias="bob")
    now = datetime.now(timezone.utc)
    seed_war(db, war_start=(now - timedelta(hours=1)).isoformat(),
             missing_list=[{"name": "bob", "id": 201}], attack_counts={"sam": 6})
    ctx = make_ctx(channel_id=CHANNEL)

    start_war(war_cog(), ctx, time_left="10h")

    row = db.one("wars", channel_id=CHANNEL)
    assert row["missing_list"] == [{"name": "bob", "id": 201}]
    assert row["attack_counts"] == {"sam": 6}


def test_war_missing_add_refuses_a_player_who_already_reported(clean_db):
    """Self-report is the source of truth: a done player is never put back on missing."""
    db = clean_db
    seed_alias(db, 200, "sam")
    seed_war(db, missing_list=[], attack_counts={"sam": 6})
    ctx = make_ctx(channel_id=CHANNEL)

    run(war_cog().war_missing(ctx, "add", "sam"))

    assert db.one("wars", channel_id=CHANNEL)["missing_list"] == []
    assert any("already reported" in text for text in ctx.texts)


def test_fake_db_in_filter(clean_db):
    db = clean_db
    db.seed("teams", {"id": 1}, {"id": 2}, {"id": 3})

    rows = db.table("teams").select("id").in_("id", [1, 3]).execute().data

    assert [row["id"] for row in rows] == [1, 3]


def test_fake_db_team_captains_enforces_foreign_keys(clean_db):
    db = clean_db

    with pytest.raises(RuntimeError):
        db.table("team_captains").insert({"team_id": 5, "discord_id": 900}).execute()


def test_team_captain_map_resolves_the_war_channel(clean_db):
    db = clean_db
    seed_team(db, 1, war_channel_id=10)
    seed_captain(db, 1, 900)
    database._team_cache.clear()

    assert database.get_team_captain_map(GUILD) == {10: {900}}


def test_team_captain_map_without_teams_is_empty(clean_db):
    database._team_cache.clear()

    assert database.get_team_captain_map(GUILD) == {}


def test_captain_is_team_staff_but_not_global_staff(clean_db):
    db = clean_db
    seed_team(db, 1, war_channel_id=CHANNEL)
    seed_captain(db, 1, 900)
    database._team_cache.clear()
    guild = FakeGuild(GUILD, me=FakeMember(999, "Bot", administrator=False))
    captain = FakeMember(900, "Cap", administrator=False, guild=guild)

    assert run(database.is_team_staff(captain, CHANNEL)) is True
    assert run(database.is_team_staff(captain, 12)) is False
    assert run(database.is_staff_member(captain)) is False


def test_plain_member_is_not_team_staff(clean_db):
    db = clean_db
    seed_team(db, 1, war_channel_id=CHANNEL)
    seed_captain(db, 1, 900)
    database._team_cache.clear()
    guild = FakeGuild(GUILD, me=FakeMember(999, "Bot", administrator=False))
    member = FakeMember(901, "Plain", administrator=False, guild=guild)

    assert run(database.is_team_staff(member, CHANNEL)) is False


def test_global_staff_is_team_staff_without_any_team(clean_db):
    database._team_cache.clear()
    guild = FakeGuild(GUILD, me=FakeMember(999, "Bot", administrator=False))
    admin = FakeMember(902, "Admin", administrator=True, guild=guild)

    assert run(database.is_team_staff(admin, CHANNEL)) is True


def test_team_captain_lookup_failure_is_not_a_captain(clean_db, monkeypatch):
    database._team_cache.clear()

    class BrokenClient:
        def table(self, name):
            raise RuntimeError("teams table missing")

    monkeypatch.setattr(database, "supabase", BrokenClient())
    guild = FakeGuild(GUILD, me=FakeMember(999, "Bot", administrator=False))
    member = FakeMember(900, "Cap", administrator=False, guild=guild)

    assert database.get_team_captain_map(GUILD) == {}
    assert run(database.is_team_staff(member, CHANNEL)) is False


def test_team_captain_map_is_cached(clean_db):
    db = clean_db
    seed_team(db, 1, war_channel_id=CHANNEL)
    seed_captain(db, 1, 900)
    database._team_cache.clear()

    assert database.get_team_captain_map(GUILD) == {CHANNEL: {900}}
    calls_after_first = len(db.calls)
    assert database.get_team_captain_map(GUILD) == {CHANNEL: {900}}
    assert len(db.calls) == calls_after_first


# ------------------------------------------------------ feature: alias rename


def test_alias_rename_moves_war_data_to_the_new_name(clean_db):
    db = clean_db
    seed_alias(db, 900, "sam")
    seed_war(db, attack_counts={"sam": 4}, missing_list=[{"name": "sam"}],
             absent_list=[{"name": "bob"}], missing_excluded=[{"name": "sam"}])
    ctx = make_ctx()

    run(call(Admin.alias_group, admin_cog(), ctx, "rename", args="sam sammy"))

    assert db.one("aliases", alias_name="sammy", guild_id=GUILD)
    assert db.one("aliases", alias_name="sam", guild_id=GUILD) is None
    war = db.one("wars", channel_id=CHANNEL)
    assert war["attack_counts"] == {"sammy": 4}
    assert war["missing_list"] == [{"name": "sammy"}]
    assert war["absent_list"] == [{"name": "bob"}]
    # The staff removal must follow the rename, or the auto-sync re-adds them.
    assert war["missing_excluded"] == [{"name": "sammy"}]


def test_alias_rename_also_renames_excused_and_other_wars(clean_db):
    db = clean_db
    seed_alias(db, 900, "sam")
    seed_war(db, channel_id=CHANNEL, attack_counts={"sam": 2},
             missing_list=[], absent_list=[{"name": "sam"}])
    seed_war(db, channel_id=12, attack_counts={"bob": 6},
             missing_list=[{"name": "sam"}], absent_list=[])
    ctx = make_ctx()

    run(call(Admin.alias_group, admin_cog(), ctx, "rename", args="SAM Sammy"))

    first = db.one("wars", channel_id=CHANNEL)
    second = db.one("wars", channel_id=12)
    assert first["attack_counts"] == {"sammy": 2}
    assert first["absent_list"] == [{"name": "sammy"}]
    assert second["attack_counts"] == {"bob": 6}
    assert second["missing_list"] == [{"name": "sammy"}]


def test_alias_rename_rejects_duplicate_and_unknown(clean_db):
    db = clean_db
    seed_alias(db, 900, "sam")
    seed_alias(db, 901, "sammy")
    ctx = make_ctx()
    cog = admin_cog()

    run(call(Admin.alias_group, cog, ctx, "rename", args="sam sammy"))
    assert any("already exists" in text for text in ctx.texts)
    assert db.one("aliases", alias_name="sam", guild_id=GUILD) is not None

    ctx.sent.clear()
    run(call(Admin.alias_group, cog, ctx, "rename", args="ghost ghosty"))
    assert any("No alias named" in text for text in ctx.texts)


def test_alias_rename_requires_guild_staff(clean_db):
    db = clean_db
    seed_alias(db, 900, "sam")
    ctx = make_ctx(administrator=False)

    run(call(Admin.alias_group, admin_cog(), ctx, "rename", args="sam sammy"))

    assert db.one("aliases", alias_name="sam", guild_id=GUILD) is not None
    assert any("Aliases permission" in text for text in ctx.texts)


def test_rename_alias_helper_returns_errors_instead_of_raising(clean_db):
    db = clean_db
    seed_alias(db, 900, "sam")

    assert "No alias named" in database.rename_alias(GUILD, "ghost", "ghosty")
    assert database.rename_alias(GUILD, "sam", "sammy") is None
    assert "already exists" in database.rename_alias(GUILD, "sammy", "sammy")


# -------------------------------------------------- feature: I attacked button


def test_apply_attack_caps_and_removes_missing():
    war = {"attack_counts": {"sam": 5}, "missing_list": [{"name": "sam"}]}

    counts, missing = apply_attack(war, "sam", 1, 6)

    assert counts == {"sam": 6} and missing == []


def test_apply_attack_never_exceeds_required_or_goes_negative():
    counts, _missing = apply_attack({"attack_counts": {"sam": 6}}, "sam", 1, 6)
    assert counts == {"sam": 6}

    counts, _missing = apply_attack({"attack_counts": {"sam": 1}}, "sam", -5, 6)
    assert counts == {"sam": 0}

    counts, missing = apply_attack(
        {"attack_counts": {}, "missing_list": [{"name": "sam"}]}, "sam", 1, 6)
    assert counts == {"sam": 1}
    assert missing == [{"name": "sam"}]  # still missing below the requirement


def test_attack_view_is_persistent():
    async def scenario():
        view = AttackView()
        return view, view.children[0]

    view, button = run(scenario())

    assert view.timeout is None
    assert button.custom_id == "war:i_attacked"
    assert button.label == "✅ I attacked"


def test_attack_view_is_registered_on_cog_load(clean_db):
    bot = FakeBot()
    tracker = WarTracker(bot)

    async def scenario():
        tracker.register_persistent_views()

    run(scenario())

    assert any(getattr(view, "timeout", "missing") is None for view in bot.views)
    registered = bot.views[0]
    assert registered.children[0].custom_id == "war:i_attacked"


def test_attacks_done_message_writes_a_war_log(clean_db):
    db = clean_db
    seed_alias(db, 900, "sam")
    seed_war(db, missing_list=[{"name": "sam"}], attack_counts={})
    ctx = make_ctx(channel_id=CHANNEL, author_id=900, display_name="Sam")
    message = FakeMessage(content="attacks done 6", author=ctx.author,
                          guild=ctx.guild, channel=ctx.channel)

    run(war_cog().on_message(message))

    log = db.rows("war_logs")[-1]
    assert (log["channel_id"], log["player_name"], log["attacks"], log["source"]) == (
        CHANNEL, "sam", 6, "self")
    assert log["guild_id"] == GUILD
    assert log["discord_id"] == 900
    assert log["war_start"] == db.one("wars", channel_id=CHANNEL)["war_start"]


def test_attack_button_records_one_attack(clean_db):
    db = clean_db
    seed_alias(db, 900, "sam")
    seed_war(db, missing_list=[{"name": "sam"}], attack_counts={"sam": 5})
    guild = FakeGuild(GUILD, me=FakeMember(999, "Bot", administrator=False))
    channel = guild.add_channel(FakeChannel(CHANNEL, guild=guild))
    user = FakeMember(900, "Sam", administrator=False, guild=guild)
    interaction = FakeInteraction(user=user, guild=guild, channel=channel)

    run(war_cog()._handle_attack_press(interaction))

    war = db.one("wars", channel_id=CHANNEL)
    assert war["attack_counts"] == {"sam": 6}
    assert war["missing_list"] == []
    log = db.rows("war_logs")[-1]
    assert (log["player_name"], log["attacks"], log["source"]) == ("sam", 1, "self")
    assert any("6/6" in text for text in interaction.texts)
    assert all(ephemeral is True for ephemeral in interaction.response.ephemeral)


def _button_setup(db, counts, missing=True):
    seed_alias(db, 900, "sam")
    seed_war(db, missing_list=[{"name": "sam"}] if missing else [], attack_counts=counts)
    guild = FakeGuild(GUILD, me=FakeMember(999, "Bot", administrator=False))
    channel = guild.add_channel(FakeChannel(CHANNEL, guild=guild))
    user = FakeMember(900, "Sam", administrator=False, guild=guild)
    return FakeInteraction(user=user, guild=guild, channel=channel)


def test_attack_button_marks_all_required_attacks_done(clean_db):
    db = clean_db
    interaction = _button_setup(db, {})

    run(war_cog()._handle_attack_press(interaction))

    war = db.one("wars", channel_id=CHANNEL)
    assert war["attack_counts"] == {"sam": 6}
    assert war["missing_list"] == []
    assert db.rows("war_logs")[-1]["attacks"] == 6
    assert any("6/6" in text for text in interaction.texts)


def test_custom_attack_count_sets_exact_total(clean_db):
    db = clean_db
    interaction = _button_setup(db, {"sam": 1})

    run(war_cog()._handle_attack_press(interaction, count=4))

    war = db.one("wars", channel_id=CHANNEL)
    assert war["attack_counts"] == {"sam": 4}
    assert war["missing_list"] == [{"name": "sam"}]
    assert db.rows("war_logs")[-1]["attacks"] == 3
    assert any("4/6" in text for text in interaction.texts)


def test_custom_attack_count_above_the_war_maximum_is_rejected(clean_db):
    # A count past a war's maximum is a typo, not a report: reject it instead of
    # silently crediting a full set of 6.
    db = clean_db
    interaction = _button_setup(db, {})
    run(war_cog()._handle_attack_press(interaction, count=99))

    war = db.one("wars", channel_id=CHANNEL)
    assert war["attack_counts"] == {}
    assert db.rows("war_logs") == []
    assert any("only allows 6" in text for text in interaction.texts)


def test_custom_attack_count_can_correct_down(clean_db):
    db = clean_db
    interaction = _button_setup(db, {"sam": 6}, missing=False)
    run(war_cog()._handle_attack_press(interaction, count=2))
    war = db.one("wars", channel_id=CHANNEL)
    assert war["attack_counts"] == {"sam": 2}
    assert any(e.get("name") == "sam" for e in war["missing_list"])


def test_attack_view_has_custom_button():
    async def scenario():
        return AttackView().children

    children = run(scenario())
    assert [c.custom_id for c in children] == ["war:i_attacked", "war:custom_attacks"]


def test_attack_button_and_text_never_double_count(clean_db):
    db = clean_db
    seed_alias(db, 900, "sam")
    seed_war(db, missing_list=[{"name": "sam"}], attack_counts={"sam": 5})
    guild = FakeGuild(GUILD, me=FakeMember(999, "Bot", administrator=False))
    channel = guild.add_channel(FakeChannel(CHANNEL, guild=guild))
    user = FakeMember(900, "Sam", administrator=False, guild=guild)
    tracker = war_cog()

    for _ in range(3):
        run(tracker._handle_attack_press(
            FakeInteraction(user=user, guild=guild, channel=channel)))
    message = FakeMessage(content="attacks done", author=user,
                          guild=guild, channel=channel)
    run(tracker.on_message(message))

    war = db.one("wars", channel_id=CHANNEL)
    assert war["attack_counts"] == {"sam": 6}
    assert war["missing_list"] == []
    assert sum(row["attacks"] for row in db.rows("war_logs")) == 1
    assert [row["attacks"] for row in db.rows("war_logs")] == [1]


def test_attack_button_without_an_alias_is_ephemeral(clean_db):
    db = clean_db
    seed_war(db, missing_list=[{"name": "sam"}], attack_counts={})
    guild = FakeGuild(GUILD, me=FakeMember(999, "Bot", administrator=False))
    channel = guild.add_channel(FakeChannel(CHANNEL, guild=guild))
    user = FakeMember(901, "NoAlias", administrator=False, guild=guild)
    interaction = FakeInteraction(user=user, guild=guild, channel=channel)

    run(war_cog()._handle_attack_press(interaction))

    assert db.rows("war_logs") == []
    assert any("alias" in text.lower() for text in interaction.texts)
    assert all(ephemeral is True for ephemeral in interaction.response.ephemeral)


def test_attack_button_reports_no_active_war(clean_db):
    guild = FakeGuild(GUILD, me=FakeMember(999, "Bot", administrator=False))
    channel = guild.add_channel(FakeChannel(CHANNEL, guild=guild))
    user = FakeMember(900, "Sam", administrator=False, guild=guild)
    interaction = FakeInteraction(user=user, guild=guild, channel=channel)

    run(war_cog()._handle_attack_press(interaction))

    assert any("No active war" in text for text in interaction.texts)
    assert interaction.response.messages


def test_undo_reaction_writes_a_negative_log(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    seed_war(db, missing_list=[], attack_counts={"sam": 6})
    bot = FakeBot()
    guild = FakeGuild(GUILD, me=FakeMember(999, "Bot", administrator=False))
    bot.guilds.append(guild)
    channel = guild.add_channel(FakeChannel(CHANNEL, guild=guild))
    reactor = FakeMember(1, "Staff", administrator=True, guild=guild)
    guild.members.append(reactor)
    tracker = WarTracker(bot)
    tracker.done_replies[555] = {"name": "sam", "id": 200}

    run(tracker.on_raw_reaction_add(
        FakeReactionPayload(guild_id=GUILD, channel_id=CHANNEL, message_id=555, user_id=1)))

    war = db.one("wars", channel_id=CHANNEL)
    assert war["attack_counts"] == {"sam": 0}
    assert any(entry.get("name") == "sam" for entry in war["missing_list"])
    log = db.rows("war_logs")[-1]
    assert (log["player_name"], log["attacks"], log["source"]) == ("sam", -6, "undo")
    assert channel.messages


def test_war_board_message_does_not_carry_the_attack_view(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    # The ✅ I attacked button rides only on the last-12h reminder pings; the
    # live board and the attack-started announcement stay button-free.
    seed_war(db, war_start=(now - timedelta(hours=30)).isoformat(), phase="attack")
    ctx = make_ctx(channel_id=CHANNEL)
    tracker = war_cog()

    run(call(WarTracker.war_group, tracker, ctx, "board"))

    assert ctx.channel.sent_kwargs[-1].get("view") is None


def test_war_reminder_carries_the_attack_view(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    start = now - timedelta(hours=36)
    war = seed_war(db, war_start=start.isoformat(), missing_list=[{"name": "sam"}])
    _bot, _guild, channel = _maze_bot()
    tracker = war_cog()

    run(tracker.send_reminder(channel, war, start, "hours_12", "12h warning"))

    assert isinstance(channel.sent_kwargs[-1].get("view"), AttackView)
    # A raw reaction can never answer privately, so the button is the only path.
    assert channel.sent_messages[-1].reactions == []


def test_attack_started_announcement_carries_the_attack_button(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    start = now - timedelta(hours=24)
    war = seed_war(db, war_start=start.isoformat(), missing_list=[])
    _bot, _guild, channel = _maze_bot()
    tracker = war_cog()

    run(tracker.announce_attack(channel, start, war))

    # Players who finish an attack right away can report privately...
    assert isinstance(channel.sent_kwargs[-1].get("view"), AttackView)
    # ...without a public one-line question, so no reaction fallback is attached.
    assert channel.sent_messages[-1].reactions == []


def test_attack_started_button_asks_the_player_privately(clean_db):
    """The phase-start ✅ button asks only that player, even before the 12h window."""
    db = clean_db
    now = datetime.now(timezone.utc)
    start = now - timedelta(hours=24)
    seed_alias(db, 200, "sam")
    war = seed_war(db, war_start=start.isoformat(),
                   missing_list=[{"name": "sam", "id": 200}], attack_counts={})
    bot = FakeBot()
    guild = FakeGuild(GUILD, me=FakeMember(999, "Bot", administrator=False))
    bot.guilds.append(guild)
    channel = guild.add_channel(FakeChannel(CHANNEL, guild=guild))
    player = FakeMember(200, "Sam", administrator=False, guild=guild)
    guild.members.append(player)
    tracker = WarTracker(bot)

    run(tracker.announce_attack(channel, start, war))
    view = channel.sent_kwargs[-1]["view"]
    assert isinstance(view, AttackView)

    interaction = FakeInteraction(user=player, guild=guild, channel=channel)
    run(view.i_attacked.callback(interaction))

    assert interaction.response.ephemeral == [True]
    assert "how many attacks" in interaction.texts[-1].lower()
    assert isinstance(interaction.response.kwargs[-1].get("view"), CountPromptView)
    assert db.one("wars", channel_id=CHANNEL)["attack_counts"] == {}


def test_attack_button_acknowledges_the_interaction_before_the_slow_work(clean_db):
    """Discord gives an interaction 3s; the database work takes longer.

    The tap is acknowledged with a defer first, then the count question replaces
    the deferral, so the client never shows "Something went wrong".
    """
    db = clean_db
    seed_alias(db, 900, "sam")
    seed_war(db, missing_list=[{"name": "sam"}], attack_counts={})
    guild = FakeGuild(GUILD, me=FakeMember(999, "Bot", administrator=False))
    channel = guild.add_channel(FakeChannel(CHANNEL, guild=guild))
    player = FakeMember(900, "Sam", administrator=False, guild=guild)
    tracker = war_cog()

    async def press():
        view = tracker.attack_view
        return view.i_attacked.callback

    callback = run(press())
    interaction = FakeInteraction(user=player, guild=guild, channel=channel)
    run(callback(interaction))

    assert interaction.response.deferred is True
    assert "how many attacks" in interaction.texts[-1].lower()
    assert isinstance(interaction.response.kwargs[-1].get("view"), CountPromptView)


def test_modal_submit_acknowledges_the_interaction_before_the_slow_work(clean_db):
    db = clean_db
    seed_alias(db, 900, "sam")
    seed_war(db, missing_list=[{"name": "sam"}], attack_counts={"sam": 5})
    guild = FakeGuild(GUILD, me=FakeMember(999, "Bot", administrator=False))
    channel = guild.add_channel(FakeChannel(CHANNEL, guild=guild))
    player = FakeMember(900, "Sam", administrator=False, guild=guild)
    prompt = run(channel.send(content="How many attacks have you done?"))
    interaction = FakeInteraction(user=player, guild=guild, channel=channel)

    async def open_modal():
        return CustomAttackModal(war_cog(), prompt=prompt)

    modal = run(open_modal())
    modal.amount._value = "6"
    run(modal.on_submit(interaction))

    assert interaction.response.deferred is True
    war = db.one("wars", channel_id=CHANNEL)
    assert war["attack_counts"] == {"sam": 6}
    assert war["missing_list"] == []
    assert any("6/6" in text for text in interaction.texts)
    assert all(ephemeral is True for ephemeral in interaction.response.ephemeral)


# ------------------------------------------------ feature: team-scoped staff


def seed_captain_team(db, channel_id=CHANNEL, captain_id=900, team_id=1):
    seed_team(db, team_id, war_channel_id=channel_id)
    seed_captain(db, team_id, captain_id)
    database._team_cache.clear()


def test_captain_can_manage_team_war_but_not_guild_settings(clean_db):
    db = clean_db
    seed_captain_team(db)
    seed_alias(db, 200, "sam")
    seed_war(db, missing_list=[{"name": "bob"}])
    ctx = make_ctx(channel_id=CHANNEL, author_id=900, administrator=False)
    cog = war_cog()

    run(call(WarTracker.war_group, cog, ctx, "missing", "add", args="sam"))

    missing = db.one("wars", channel_id=CHANNEL)["missing_list"]
    assert [entry["name"] for entry in missing] == ["bob", "sam"]

    run(call(WarTracker.war_group, cog, ctx, "set", "attacks", args="5"))

    # A team channel stores the team's own value; the server default is untouched.
    assert db.rows("war_settings") == []
    assert db.one("teams", id=1)["attacks_required"] == 5
    assert not any("Staff only" in text for text in ctx.texts)


def test_captain_can_record_attacks_and_set_the_team_role(clean_db):
    db = clean_db
    seed_captain_team(db)
    seed_alias(db, 200, "sam")
    seed_war(db, missing_list=[{"name": "sam"}], attack_counts={})
    ctx = make_ctx(channel_id=CHANNEL, author_id=900, administrator=False)
    cog = war_cog()

    run(call(WarTracker.war_group, cog, ctx, "attacks", "Sam", args="6"))
    assert db.one("wars", channel_id=CHANNEL)["attack_counts"]["sam"] == 6

    role = FakeRole(777, "Team A")
    ctx.guild.roles.append(role)
    ctx.message.role_mentions = [role]
    run(call(WarTracker.war_group, cog, ctx, "set", "role", args="<@&777>"))
    assert db.one("wars", channel_id=CHANNEL)["team_role_id"] == 777


def test_plain_member_cannot_run_team_commands(clean_db):
    db = clean_db
    seed_captain_team(db)
    seed_alias(db, 200, "sam")
    seed_war(db, missing_list=[{"name": "sam"}, {"name": "bob"}])
    ctx = make_ctx(channel_id=CHANNEL, author_id=901, administrator=False)

    run(call(WarTracker.war_group, war_cog(), ctx, "missing", "add", args="sam"))

    assert [entry["name"] for entry in db.one("wars", channel_id=CHANNEL)["missing_list"]] == [
        "sam", "bob"]
    assert any("War permission" in text for text in ctx.texts)


def test_captain_cannot_manage_another_teams_channel(clean_db):
    db = clean_db
    seed_team(db, 1, war_channel_id=CHANNEL)
    seed_team(db, 2, name="B", war_channel_id=12)
    seed_captain(db, 1, 900)
    database._team_cache.clear()
    seed_alias(db, 200, "sam")
    seed_war(db, channel_id=12, missing_list=[])
    ctx = make_ctx(channel_id=12, author_id=900, administrator=False)

    run(call(WarTracker.war_group, war_cog(), ctx, "missing", "add", args="sam"))

    assert db.one("wars", channel_id=12)["missing_list"] == []
    assert any("War permission" in text for text in ctx.texts)


def test_captain_cannot_issue_warnings(clean_db):
    db = clean_db
    seed_captain_team(db)
    seed_alias(db, 200, "sam")
    ctx = make_ctx(channel_id=CHANNEL, author_id=900, administrator=False)
    member = FakeMember(200, "Sam", administrator=False, guild=ctx.guild)
    ctx.guild.members.append(member)
    ctx.message.mentions = [member]
    war = war_cog()

    run(call(WarTracker.warning_group, war, ctx, "add", member.mention, reason="late"))
    assert db.rows("warnings") == []


# ------------------------------------- feature: team role on a fresh war row


def test_war_start_copies_the_team_role_when_the_channel_has_none(clean_db):
    db = clean_db
    seed_team(db, 1, war_channel_id=CHANNEL, team_role_id=777)
    ctx = make_ctx(channel_id=CHANNEL)

    run(call(WarTracker.war_group, war_cog(), ctx, "defence", "ends", args="20h"))

    assert db.one("wars", channel_id=CHANNEL)["team_role_id"] == 777


def test_war_start_keeps_the_existing_war_role_over_the_team_role(clean_db):
    db = clean_db
    seed_team(db, 1, war_channel_id=CHANNEL, team_role_id=777)
    seed_war(db, phase="ended", is_active=False, team_role_id=888)
    ctx = make_ctx(channel_id=CHANNEL)

    run(call(WarTracker.war_group, war_cog(), ctx, "defence", "ends", args="20h"))

    assert db.one("wars", channel_id=CHANNEL)["team_role_id"] == 888


def test_captain_can_cancel_the_team_war(clean_db):
    db = clean_db
    seed_captain_team(db)
    seed_war(db, attack_counts={"sam": 4}, missing_list=[{"name": "sam"}],
             status_message_id=None)
    db.seed("war_pings", {"id": 1, "channel_id": CHANNEL, "guild_id": GUILD})
    ctx = make_ctx(channel_id=CHANNEL, author_id=900, administrator=False)

    run(call(WarTracker.war_group, war_cog(), ctx, "cancel"))

    # Cancel clears the whole war and never forwards a warning.
    assert db.rows("wars") == []
    assert db.rows("warnings") == []
    assert db.rows("war_pings") == []
    assert any("cancelled" in text.lower() for text in ctx.texts)


# ------------------------------------------- review fixes: round 2 (task-5)


def test_war_set_role_syncs_the_team_setup_row(clean_db):
    db = clean_db
    seed_team(db, 1, war_channel_id=CHANNEL)
    seed_war(db)
    ctx = make_ctx(channel_id=CHANNEL)
    role = FakeRole(777, "Team A")
    ctx.guild.roles.append(role)
    ctx.message.role_mentions = [role]

    run(call(WarTracker.war_group, war_cog(), ctx, "set", "role", args="<@&777>"))

    assert db.one("wars", channel_id=CHANNEL)["team_role_id"] == 777
    team = db.one("teams", id=1)
    assert team["team_role_id"] == 777


def test_war_set_role_clears_both_the_war_and_the_team_row(clean_db):
    db = clean_db
    seed_team(db, 1, war_channel_id=CHANNEL, team_role_id=777)
    seed_war(db, team_role_id=777)
    ctx = make_ctx(channel_id=CHANNEL)
    ctx.message.role_mentions = []

    run(call(WarTracker.war_group, war_cog(), ctx, "set", "role", args="none"))

    assert db.one("wars", channel_id=CHANNEL)["team_role_id"] is None
    assert db.one("teams", id=1)["team_role_id"] is None


def test_war_set_role_without_a_team_row_keeps_working(clean_db):
    db = clean_db
    seed_war(db)
    ctx = make_ctx(channel_id=CHANNEL)
    role = FakeRole(777, "Team A")
    ctx.guild.roles.append(role)
    ctx.message.role_mentions = [role]

    run(call(WarTracker.war_group, war_cog(), ctx, "set", "role", args="<@&777>"))

    assert db.one("wars", channel_id=CHANNEL)["team_role_id"] == 777
    assert db.rows("teams") == []


def test_alias_rename_accepts_quoted_names_with_spaces(clean_db):
    db = clean_db
    seed_alias(db, 900, "old name")
    seed_war(db, attack_counts={"old name": 4},
             missing_list=[{"name": "old name"}], absent_list=[])
    ctx = make_ctx()

    run(call(Admin.alias_group, admin_cog(), ctx, "rename",
             args='"old name" "new name"'))

    assert db.one("aliases", alias_name="new name", guild_id=GUILD)
    war = db.one("wars", channel_id=CHANNEL)
    assert war["attack_counts"] == {"new name": 4}
    assert war["missing_list"] == [{"name": "new name"}]


def test_alias_rename_bad_quoting_reports_an_error(clean_db):
    db = clean_db
    seed_alias(db, 900, "old name")
    ctx = make_ctx()

    run(call(Admin.alias_group, admin_cog(), ctx, "rename", args='"old name'))

    assert db.one("aliases", alias_name="old name", guild_id=GUILD)
    assert any("rename" in text.lower() for text in ctx.texts)


def test_war_attacks_logs_the_staff_correction(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    seed_war(db, attack_counts={"sam": 2})
    ctx = make_ctx(channel_id=CHANNEL)

    run(call(WarTracker.war_group, war_cog(), ctx, "attacks", "Sam", args="6"))

    row = db.one("wars", channel_id=CHANNEL)
    assert row["attack_counts"] == {"sam": 6}
    log = db.rows("war_logs")[-1]
    assert (log["player_name"], log["attacks"], log["source"]) == ("sam", 4, "staff")
    assert log["discord_id"] == 200
    assert log["channel_id"] == CHANNEL


def test_war_attacks_negative_correction_logs_a_negative_staff_delta(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    seed_war(db, attack_counts={"sam": 6})
    ctx = make_ctx(channel_id=CHANNEL)

    run(call(WarTracker.war_group, war_cog(), ctx, "attacks", "Sam", args="2"))

    log = db.rows("war_logs")[-1]
    assert (log["attacks"], log["source"]) == (-4, "staff")


def test_war_attacks_without_a_change_writes_no_log(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    seed_war(db, attack_counts={"sam": 6})
    ctx = make_ctx(channel_id=CHANNEL)

    run(call(WarTracker.war_group, war_cog(), ctx, "attacks", "Sam", args="6"))

    assert db.rows("war_logs") == []


def test_attack_button_survives_a_war_log_failure(clean_db, monkeypatch):
    db = clean_db
    seed_alias(db, 900, "sam")
    seed_war(db, missing_list=[{"name": "sam"}], attack_counts={"sam": 5})
    guild = FakeGuild(GUILD, me=FakeMember(999, "Bot", administrator=False))
    channel = guild.add_channel(FakeChannel(CHANNEL, guild=guild))
    user = FakeMember(900, "Sam", administrator=False, guild=guild)
    interaction = FakeInteraction(user=user, guild=guild, channel=channel)

    def broken_log(*args, **kwargs):
        raise RuntimeError("war_logs insert failed")

    monkeypatch.setattr("cogs.war.log_attack", broken_log)

    run(war_cog()._handle_attack_press(interaction))

    war = db.one("wars", channel_id=CHANNEL)
    assert war["attack_counts"] == {"sam": 6}
    assert war["missing_list"] == []
    assert any("6/6" in text for text in interaction.texts)


def test_attacks_done_message_survives_a_war_log_failure(clean_db, monkeypatch):
    db = clean_db
    seed_alias(db, 900, "sam")
    seed_war(db, missing_list=[{"name": "sam"}], attack_counts={})
    ctx = make_ctx(channel_id=CHANNEL, author_id=900, display_name="Sam")
    message = FakeMessage(content="attacks done 6", author=ctx.author,
                          guild=ctx.guild, channel=ctx.channel)

    def broken_log(*args, **kwargs):
        raise RuntimeError("war_logs insert failed")

    monkeypatch.setattr("cogs.war.log_attack", broken_log)

    run(war_cog().on_message(message))

    war = db.one("wars", channel_id=CHANNEL)
    assert war["attack_counts"] == {"sam": 6}
    assert war["missing_list"] == []
    # ✅ acknowledges the report; ❌ lets staff undo a wrong completion.
    assert message.reactions == ["✅", "❌"]


class _BrokenTableDB:
    """Delegates to the fake DB but raises for one table name."""

    def __init__(self, db, broken_table):
        self._db = db
        self._broken = broken_table

    def table(self, name):
        if name == self._broken:
            raise RuntimeError(f"relation {self._broken} does not exist")
        return self._db.table(name)


def test_attacks_done_survives_a_missing_war_logs_table(clean_db, monkeypatch):
    db = clean_db
    seed_alias(db, 900, "sam")
    seed_war(db, missing_list=[{"name": "sam"}], attack_counts={})
    ctx = make_ctx(channel_id=CHANNEL, author_id=900, display_name="Sam")
    message = FakeMessage(content="attacks done 6", author=ctx.author,
                          guild=ctx.guild, channel=ctx.channel)
    monkeypatch.setattr("cogs.war.supabase", _BrokenTableDB(db, "war_logs"))

    run(war_cog().on_message(message))

    war = db.one("wars", channel_id=CHANNEL)
    assert war["attack_counts"] == {"sam": 6}
    assert message.reactions == ["✅", "❌"]


def test_war_set_role_survives_a_team_sync_failure(clean_db, monkeypatch):
    db = clean_db
    seed_team(db, 1, war_channel_id=CHANNEL)
    seed_war(db)
    ctx = make_ctx(channel_id=CHANNEL)
    role = FakeRole(777, "Team A")
    ctx.guild.roles.append(role)
    ctx.message.role_mentions = [role]
    monkeypatch.setattr("cogs.war.supabase", _BrokenTableDB(db, "teams"))

    run(call(WarTracker.war_group, war_cog(), ctx, "set", "role", args="<@&777>"))

    assert db.one("wars", channel_id=CHANNEL)["team_role_id"] == 777
    assert any("will ping" in text for text in ctx.texts)


# --------------------------------- help embed: !ids and !roles visibility

def _embed_text(embed):
    return "\n".join(f"{field.name}\n{field.value}" for field in embed.fields)


def test_help_overview_lists_ids_and_roles_for_staff(clean_db):
    ctx = make_ctx()

    run(call(Help.help_command, Help(FakeBot()), ctx))

    embed = ctx.sent[-1][1]
    text = _embed_text(embed)
    assert "!ids" in text, "staff help should advertise the ID lookup command"
    assert "!roles" in text, "staff help should advertise the role lookup command"


def test_help_overview_hides_staff_utilities_from_plain_members(clean_db):
    ctx = make_ctx(administrator=False)

    run(call(Help.help_command, Help(FakeBot()), ctx))

    text = _embed_text(ctx.sent[-1][1])
    assert "!ids" not in text
    assert "!roles" not in text


def test_help_roles_topic_documents_the_roles_command(clean_db):
    ctx = make_ctx()

    run(call(Help.help_command, Help(FakeBot()), ctx, "roles"))

    embed = ctx.sent[-1][1]
    text = _embed_text(embed)
    assert "role" in embed.title.lower()
    assert "!roles" in text
    assert "!ids" in text


def test_roles_lists_role_ids_and_cached_member_counts(clean_db):
    ctx = make_ctx()
    team_role = FakeRole(777, "Team A")
    captain_role = FakeRole(888, "Captain")
    ctx.guild.roles.extend([team_role, captain_role])
    sam = FakeMember(42, "Sam", guild=ctx.guild)
    sam.roles = [team_role]
    ctx.guild.members.append(sam)

    run(call(Admin.roles_command, admin_cog(), ctx))

    content = ctx.sent[-1][0] or ""
    assert "Team A" in content and "777" in content and "1 member" in content
    assert "Captain" in content and "888" in content and "0 member" in content
    assert "@everyone" not in content


def test_roles_filters_members_by_role_name(clean_db):
    ctx = make_ctx()
    team_role = FakeRole(777, "Team A")
    ctx.guild.roles.append(team_role)
    sam = FakeMember(42, "Sam", guild=ctx.guild)
    sam.roles = [team_role]
    other = FakeMember(43, "Other", guild=ctx.guild)
    ctx.guild.members.extend([sam, other])

    run(call(Admin.roles_command, admin_cog(), ctx, query="team a"))

    content = ctx.sent[-1][0] or ""
    assert "Sam" in content and "42" in content
    assert "Other" not in content


def test_roles_accepts_a_role_mention(clean_db):
    ctx = make_ctx()
    team_role = FakeRole(777, "Team A")
    ctx.guild.roles.append(team_role)
    sam = FakeMember(42, "Sam", guild=ctx.guild)
    sam.roles = [team_role]
    ctx.guild.members.append(sam)
    ctx.message.role_mentions = [team_role]

    run(call(Admin.roles_command, admin_cog(), ctx))

    content = ctx.sent[-1][0] or ""
    assert "Sam" in content and "42" in content


def test_roles_output_is_a_copyable_code_block_not_an_embed(clean_db):
    ctx = make_ctx()
    team_role = FakeRole(777, "Team A")
    ctx.guild.roles.append(team_role)
    sam = FakeMember(42, "Sam", guild=ctx.guild)
    sam.roles = [team_role]
    ctx.guild.members.append(sam)

    run(call(Admin.roles_command, admin_cog(), ctx))

    content, embed = ctx.sent[-1]
    assert embed is None, "role IDs must be copyable message content, not an embed"
    assert "```" in content, "role IDs should live in a fenced code block"
    assert "Team A" in content and "777" in content


def test_ids_overview_output_is_a_copyable_code_block_not_an_embed(clean_db):
    ctx = make_ctx()

    run(call(Admin.ids_command, admin_cog(), ctx))

    content, embed = ctx.sent[-1]
    assert embed is None, "IDs must be copyable message content, not an embed"
    assert "```" in content, "IDs should live in a fenced code block"
    assert "Server: 100" in content
    assert f"You: {ctx.author.id}" in content
    assert "!ids roles" in content


def test_ids_roles_output_is_a_copyable_code_block_not_an_embed(clean_db):
    ctx = make_ctx()
    ctx.guild.roles.append(FakeRole(777, "Team A"))

    run(call(Admin.ids_command, admin_cog(), ctx, query="roles"))

    content, embed = ctx.sent[-1]
    assert embed is None, "!ids roles must be copyable message content, not an embed"
    assert "```" in content
    assert "Team A" in content and "777" in content
    assert "@everyone" not in content


def test_ids_user_output_shows_id_and_roles_in_a_code_block(clean_db):
    ctx = make_ctx()
    team_role = FakeRole(777, "Team A")
    ctx.guild.roles.append(team_role)
    sam = FakeMember(42, "Sam", guild=ctx.guild)
    sam.roles = [team_role]
    ctx.guild.members.append(sam)
    ctx.message.mentions = [sam]

    run(call(Admin.ids_command, admin_cog(), ctx))

    content, embed = ctx.sent[-1]
    assert embed is None, "!ids @user must be copyable message content, not an embed"
    assert "```" in content
    assert "User ID: 42" in content
    assert "Team A (777)" in content


def test_role_pages_stay_under_discord_message_limit(clean_db):
    ctx = make_ctx()
    for i in range(60):
        ctx.guild.roles.append(
            FakeRole(1000 + i, f"Very long role name number {i:02d} " + "x" * 60))

    run(call(Admin.roles_command, admin_cog(), ctx))

    assert len(ctx.sent) > 1, "a long role list should paginate"
    assert all(embed is None for _content, embed in ctx.sent)
    assert all(len(content) <= 2000 for content, _embed in ctx.sent if content)


def test_roles_unknown_role_explains_instead_of_crashing(clean_db):
    ctx = make_ctx()
    ctx.guild.roles.append(FakeRole(777, "Team A"))

    run(call(Admin.roles_command, admin_cog(), ctx, query="ghost"))

    assert any("No role" in text for text in ctx.texts)


def test_roles_is_staff_only(clean_db):
    ctx = make_ctx(administrator=False)
    ctx.guild.roles.append(FakeRole(777, "Team A"))

    run(call(Admin.roles_command, admin_cog(), ctx))

    assert any("Staff only" in text for text in ctx.texts)
    assert not any(embed is not None for _content, embed in ctx.sent)


# ------------------------------- legacy war rows (plain-string list entries)

def test_join_names_accepts_legacy_plain_string_entries():
    # Sorted and de-duplicated: every war list reads in a stable order.
    assert join_names(["sam", {"name": "bob"}]) == "bob, sam"
    assert join_names(["sam", {"name": "sam"}]) == "sam"


def test_get_war_normalises_legacy_plain_string_entries(clean_db):
    db = clean_db
    seed_war(db, missing_list=["sam"], absent_list=["bob"])

    import cogs.war as war_module

    war = run(war_module.get_war(CHANNEL))

    assert war["missing_list"] == [{"name": "sam"}]
    assert war["absent_list"] == [{"name": "bob"}]


def test_war_check_handles_legacy_string_missing_and_absent_entries(clean_db):
    db = clean_db
    seed_war(db, missing_list=["sam", "bob"], absent_list=["cara"])
    ctx = make_ctx(channel_id=CHANNEL)

    run(WarTracker.war_check(war_cog(), ctx))

    embed = ctx.sent[-1][1]
    assert "sam" in (embed.description or "")
    assert "bob" in (embed.description or "")


def test_missing_list_command_handles_legacy_string_entries(clean_db):
    db = clean_db
    seed_war(db, missing_list=["sam"])
    # (seed_war defaults to 37h in, where the missing list is live.)
    ctx = make_ctx(channel_id=CHANNEL)

    run(WarTracker.war_missing(war_cog(), ctx, "list", None))

    assert any("sam" in text for text in ctx.texts)


def test_12h_reminder_mentions_legacy_string_missing_entries(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    now = datetime.now(timezone.utc)
    start = now - timedelta(hours=36)
    war = seed_war(db, war_start=start.isoformat(), missing_list=["sam"])
    _bot, guild, channel = _maze_bot()
    guild.members.append(FakeMember(200, "Sam", guild=guild))

    run(war_cog().send_reminder(channel, war, start, "hours_12", "12h warning"))

    assert "sam (<@200>)" in channel.last_text()


def test_12h_reminder_keeps_stored_discord_ids(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    start = now - timedelta(hours=36)
    war = seed_war(db, war_start=start.isoformat(),
                   missing_list=[{"name": "sam", "id": 200}])
    _bot, guild, channel = _maze_bot()
    guild.members.append(FakeMember(200, "Sam", guild=guild))

    run(war_cog().send_reminder(channel, war, start, "hours_12", "12h warning"))

    assert "sam (<@200>)" in channel.last_text()


# ----------------------------------------- help embeds stay inside Discord limits

def test_every_help_page_stays_within_discord_embed_limits(clean_db):
    topics = (None, "war", "maze", "team", "alias", "ids", "roles", "warning", "pings")

    for topic in topics:
        ctx = make_ctx()
        run(call(Help.help_command, Help(FakeBot()), ctx, topic))

        embed = ctx.sent[-1][1]
        assert embed is not None, f"topic {topic!r} produced no embed"
        assert len(embed) <= 6000, f"topic {topic!r} exceeds the 6000-char embed limit"
        for field in embed.fields:
            assert len(field.name) <= 256, f"topic {topic!r} has an over-long field name"
            assert len(field.value) <= 1024, f"topic {topic!r} has an over-long field value"


# ------------------------------------- long user text must not break embeds

def test_warning_list_keeps_long_reasons_inside_embed_limits(clean_db):
    db = clean_db
    for i in range(15):
        db.seed("warnings", {"id": i + 1, "guild_id": GUILD, "discord_id": 200,
                             "reason": "x" * 1000, "issued_by": 1})
    ctx = make_ctx()

    run(call(WarTracker.warning_group, war_cog(), ctx, "list"))

    embed = ctx.sent[-1][1]
    assert embed is not None
    assert len(embed) <= 6000
    assert all(len(field.value) <= 1024 for field in embed.fields)


def test_member_warning_list_keeps_long_reasons_inside_embed_limits(clean_db):
    db = clean_db
    for i in range(10):
        db.seed("warnings", {"id": i + 1, "guild_id": GUILD, "discord_id": 200,
                             "reason": "x" * 1000, "issued_by": 1})
    ctx = make_ctx()
    sam = FakeMember(200, "Sam", guild=ctx.guild)
    ctx.guild.members.append(sam)
    ctx.message.mentions = [sam]

    run(call(WarTracker.warning_group, war_cog(), ctx, "list", "sam"))

    embed = ctx.sent[-1][1]
    assert embed is not None
    assert len(embed) <= 6000
    assert all(len(field.value) <= 1024 for field in embed.fields)


# ------------------------- premium gate covers message/button attack logging

def test_free_server_logs_attacks_from_a_message(clean_db):
    db = clean_db
    db.reset()
    db.seed("guilds", {"guild_id": GUILD, "premium_status": "expired",
                       "trial_ends_at": "2020-01-01T00:00:00+00:00"})
    seed_alias(db, 900, "sam")
    seed_war(db, missing_list=[{"name": "sam"}], attack_counts={})
    ctx = make_ctx(channel_id=CHANNEL, author_id=900, display_name="Sam")
    message = FakeMessage(content="attacks done 6", author=ctx.author,
                          guild=ctx.guild, channel=ctx.channel)

    run(war_cog().on_message(message))

    assert db.one("wars", channel_id=CHANNEL)["attack_counts"] == {"sam": 6}
    assert not any("Upgrade" in reply for reply in message.replies)


def test_free_server_logs_attacks_from_the_button(clean_db):
    db = clean_db
    db.reset()
    db.seed("guilds", {"guild_id": GUILD, "premium_status": "expired",
                       "trial_ends_at": "2020-01-01T00:00:00+00:00"})
    seed_alias(db, 900, "sam")
    seed_war(db, missing_list=[{"name": "sam"}], attack_counts={})
    ctx = make_ctx(channel_id=CHANNEL, author_id=900, display_name="Sam")
    interaction = FakeInteraction(user=ctx.author, guild=ctx.guild, channel=ctx.channel)

    run(war_cog()._handle_attack_press(interaction))

    assert db.one("wars", channel_id=CHANNEL)["attack_counts"] == {"sam": 6}
    assert not any("premium" in text.lower() or "trial" in text.lower()
                   for text in interaction.texts)


def test_free_server_cannot_use_paid_war_automations(clean_db):
    db = clean_db
    db.reset()
    db.seed("guilds", {"guild_id": GUILD, "premium_status": "expired",
                       "trial_ends_at": "2020-01-01T00:00:00+00:00"})
    seed_alias(db, 900, "sam")
    seed_war(db, missing_list=[{"name": "sam"}], attack_counts={})
    ctx = make_ctx(channel_id=CHANNEL, author_id=900, display_name="Sam")

    run(war_cog().war_absent(ctx, "list", None))
    assert any("paid server plan" in text or "Upgrade" in text for text in ctx.texts)


def test_maze_ping_accepts_a_space_before_the_percent(clean_db):
    db = clean_db
    _seed_maze_subscription(db, ping_mention="none")
    bot, _guild, channel = _maze_bot()
    ctx = make_ctx(channel_id=CHANNEL)
    ctx.channel = channel
    ctx.bot = bot

    run(call(MazeTracker.maze_group, MazeTracker(bot), ctx, "ping", "20", arg2=" %"))

    embed = ctx.sent[-1][1]
    assert embed is not None and "20% of move costs is live right now!" in (
        embed.description or "")


# ----------------------------------------- audit fixes: security and sending

def test_bot_defaults_never_allow_everyone_or_role_mentions():
    import main as botmain

    allowed = botmain.bot.allowed_mentions
    assert allowed is not None
    assert allowed.everyone is False
    assert allowed.roles is False


def test_send_ping_reports_whether_the_announcement_was_delivered(clean_db):
    cog = war_cog()
    ctx = make_ctx(channel_id=CHANNEL)

    assert run(cog._send_ping(ctx.channel, "hello")) is True

    async def boom(**kwargs):
        raise TypeError("channel is gone")

    ctx.channel.send = boom
    assert run(cog._send_ping(ctx.channel, "hello")) is False


# ------------------------------------------- audit fixes: war correctness

def test_finish_war_keeps_the_updater_when_the_database_update_fails(clean_db, monkeypatch):
    import asyncio
    import contextlib

    db = clean_db
    seed_war(db)
    cog = war_cog()
    ctx = make_ctx(channel_id=CHANNEL)
    monkeypatch.setattr("cogs.war.supabase", _BrokenTableDB(db, "wars"))

    async def go():
        task = asyncio.create_task(asyncio.sleep(5))
        cog.status_tasks[CHANNEL] = task
        try:
            await cog.finish_war(CHANNEL, ctx.channel)
            assert cog.status_tasks.get(CHANNEL) is task, "the updater must not be stranded"
            assert not task.cancelled()
        finally:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task

    asyncio.run(go())


def test_rebasing_an_active_war_recomputes_the_reminder_marks(clean_db):
    db = clean_db
    seed_war(db, sent_pings=["hours_12"])
    ctx = make_ctx(channel_id=CHANNEL)

    run(call(WarTracker.war_group, war_cog(), ctx, "defence", "ends", args="24h"))

    assert "hours_12" not in (db.one("wars", channel_id=CHANNEL)["sent_pings"] or [])


def test_attacks_done_lower_count_readds_the_player_to_missing(clean_db):
    db = clean_db
    seed_alias(db, 900, "sam")
    seed_war(db, missing_list=[], attack_counts={"sam": 6})
    ctx = make_ctx(channel_id=CHANNEL, author_id=900, display_name="Sam")
    message = FakeMessage(content="2 attacks done", author=ctx.author,
                          guild=ctx.guild, channel=ctx.channel)

    run(war_cog().on_message(message))

    war = db.one("wars", channel_id=CHANNEL)
    assert war["attack_counts"]["sam"] == 2
    assert [m["name"] for m in war["missing_list"]] == ["sam"]


def test_attack_button_prefers_the_alias_already_tracked(clean_db):
    db = clean_db
    seed_alias(db, 900, "aaa")
    seed_alias(db, 900, "sam")
    seed_war(db, missing_list=[], attack_counts={"sam": 2})
    ctx = make_ctx(channel_id=CHANNEL, author_id=900, display_name="Sam")
    interaction = FakeInteraction(user=ctx.author, guild=ctx.guild, channel=ctx.channel)

    run(war_cog()._handle_attack_press(interaction))

    counts = db.one("wars", channel_id=CHANNEL)["attack_counts"]
    # The ✅ button logs the whole requirement for the alias the war already
    # tracks ("sam"), never for the player's other alias ("aaa").
    assert counts == {"sam": 6}


def test_war_check_includes_absent_players_when_absence_is_not_exempt(clean_db):
    db = clean_db
    db.seed("war_settings", {"guild_id": GUILD, "attacks_required": 6, "exempt_absent": False})
    seed_war(db, missing_list=[], absent_list=[{"name": "cara"}], attack_counts={})
    ctx = make_ctx(channel_id=CHANNEL)

    run(WarTracker.war_check(war_cog(), ctx))

    assert "cara" in (ctx.sent[-1][1].description or "")


def test_war_attacks_caps_at_the_requirement(clean_db):
    db = clean_db
    seed_alias(db, 900, "sam")
    seed_war(db, missing_list=[{"name": "sam"}], attack_counts={})
    ctx = make_ctx(channel_id=CHANNEL)

    run(call(WarTracker.war_group, war_cog(), ctx, "attacks", "sam", args="10"))

    assert db.one("wars", channel_id=CHANNEL)["attack_counts"]["sam"] == 6


def test_war_attacks_refuses_an_inactive_war(clean_db):
    db = clean_db
    seed_alias(db, 900, "sam")
    seed_war(db, is_active=False, attack_counts={})
    ctx = make_ctx(channel_id=CHANNEL)

    run(call(WarTracker.war_group, war_cog(), ctx, "attacks", "sam", args="3"))

    assert db.one("wars", channel_id=CHANNEL)["attack_counts"] == {}
    assert any("No active war" in text for text in ctx.texts)


def test_ping_phase_label_treats_the_attack_start_as_attack():
    assert _ping_phase_label(24 * 3600) == "attack"
    assert _ping_phase_label(25 * 3600) == "defence"


def test_resolve_member_prefers_the_named_alias_over_an_unrelated_mention(clean_db):
    ctx = make_ctx()
    sam = FakeMember(42, "sam", guild=ctx.guild)
    bob = FakeMember(43, "bob", guild=ctx.guild)
    ctx.guild.members.extend([sam, bob])
    ctx.message.mentions = [bob]

    found = run(WarTracker._resolve_member(war_cog(), ctx, "sam"))

    assert found is sam


# ---------------------------------------- audit fixes: maze and billing

def test_maze_pings_stop_for_an_expired_server(clean_db):
    db = clean_db
    db.reset()
    db.seed("guilds", {"guild_id": GUILD, "premium_status": "expired",
                       "trial_ends_at": "2020-01-01T00:00:00+00:00"})
    event = _seed_maze_event(db)
    _seed_maze_subscription(db, ping_mention="here")
    bot, _guild, channel = _maze_bot()

    run(MazeTracker(bot)._fire(GUILD, channel, _discount_window(), 0, event))

    assert channel.messages == []


def test_billing_resets_a_stale_renewal_marker_after_renewal(clean_db):
    from datetime import datetime, timezone

    db = clean_db
    row = db.one("guilds", guild_id=GUILD)
    row["premium_ends_at"] = "2099-01-01T00:00:00+00:00"
    row["last_renewal_ping"] = 3
    bot = FakeBot()
    guild = FakeGuild(GUILD, me=FakeMember(999, "Bot", administrator=False))
    guild.add_channel(FakeChannel(CHANNEL, guild=guild))
    bot.guilds.append(guild)

    manager = object.__new__(BillingManager)  # skip the 12h task loop
    manager.bot = bot
    run(manager._process_guild(dict(row), datetime.now(timezone.utc)))

    assert db.one("guilds", guild_id=GUILD)["last_renewal_ping"] == 0


def test_billing_keeps_the_marker_when_no_notice_was_delivered(clean_db):
    from datetime import datetime, timedelta, timezone

    db = clean_db
    row = db.one("guilds", guild_id=GUILD)
    row["premium_ends_at"] = (datetime.now(timezone.utc) + timedelta(hours=12)).isoformat()
    row["last_renewal_ping"] = 0
    bot = FakeBot()
    guild = FakeGuild(GUILD, me=FakeMember(999, "Bot", administrator=False))
    guild.owner = None  # nobody to DM
    bot.guilds.append(guild)

    manager = object.__new__(BillingManager)  # skip the 12h task loop
    manager.bot = bot
    run(manager._process_guild(dict(row), datetime.now(timezone.utc)))

    assert db.one("guilds", guild_id=GUILD)["last_renewal_ping"] == 0


def test_help_subcommand_bypasses_the_expired_trial_gate(clean_db):
    db = clean_db
    db.reset()
    db.seed("guilds", {"guild_id": GUILD, "premium_status": "expired",
                       "trial_ends_at": "2020-01-01T00:00:00+00:00"})
    import main as botmain

    ctx = make_ctx()
    ctx.command = types.SimpleNamespace(name="maze")
    ctx.message.content = "!maze help"
    assert run(botmain.premium_gate(ctx)) is True

    ctx.message.content = "!maze status"
    assert run(botmain.premium_gate(ctx)) is False


def test_maze_restart_does_not_repeat_a_recent_discount(clean_db):
    db = clean_db
    window = _discount_window()
    key = window.key()
    event = _seed_maze_event(db)
    _seed_maze_subscription(db, sent_pings=[key])
    bot, _guild, channel = _maze_bot()

    run(MazeTracker(bot)._fire(GUILD, channel, window, 0, event))

    assert channel.messages == []


def test_maze_ping_records_the_discount_for_restart_dedupe(clean_db):
    db = clean_db
    window = _discount_window()
    key = window.key()
    event = _seed_maze_event(db)
    _seed_maze_subscription(db, ping_mention="none")
    bot, _guild, channel = _maze_bot()

    run(MazeTracker(bot)._fire(GUILD, channel, window, 0, event))

    assert channel.messages
    assert key in db.one("maze_schedules", guild_id=GUILD)["sent_pings"]


def test_alias_add_and_remove_accept_quoted_names(clean_db):
    db = clean_db
    ctx = make_ctx()
    member = FakeMember(900, "Sam", guild=ctx.guild)
    ctx.guild.members.append(member)
    ctx.message.mentions = [member]

    run(call(Admin.alias_group, admin_cog(), ctx, "add", args=f'{member.mention} "sam smith"'))
    assert db.one("aliases", guild_id=GUILD)["alias_name"] == "sam smith"

    run(call(Admin.alias_group, admin_cog(), ctx, "remove", args='"sam smith"'))
    assert db.one("aliases", guild_id=GUILD) is None


# --------------------------------------- aliases: identity and departed members

def test_alias_list_marks_members_who_left_the_server(clean_db):
    db = clean_db
    db.seed("users", {"discord_id": 200})
    db.seed("aliases", {"guild_id": GUILD, "discord_id": 200, "alias_name": "gone"})
    ctx = make_ctx()  # guild.members contains only the author

    run(call(Admin.alias_group, admin_cog(), ctx, "list"))

    description = ctx.sent[-1][1].description or ""
    assert "left" in description.lower()


def test_alias_prune_removes_departed_aliases_and_active_war_lists(clean_db):
    db = clean_db
    seed_alias(db, 1, "here")
    seed_alias(db, 200, "gone")
    seed_war(db, missing_list=[{"name": "here", "id": 1}, {"name": "gone", "id": 200}],
             absent_list=[{"name": "gone", "id": 200}],
             attack_counts={"here": 2, "gone": 4})
    ctx = make_ctx()
    ctx.guild.owner = ctx.author  # the owner prunes directly; staff would queue

    run(call(Admin.alias_group, admin_cog(), ctx, "prune"))

    assert [row["alias_name"] for row in db.rows("aliases")] == ["here"]
    war = db.one("wars", channel_id=CHANNEL)
    assert [entry["name"] for entry in war["missing_list"]] == ["here"]
    assert war["absent_list"] == []
    assert war["attack_counts"] == {"here": 2, "gone": 4}  # history is kept


def test_war_missing_list_marks_a_member_who_left(clean_db):
    db = clean_db
    seed_war(db, missing_list=[{"name": "gone", "id": 200}])
    ctx = make_ctx(channel_id=CHANNEL)

    run(WarTracker.war_missing(war_cog(), ctx, "list", None))

    assert "left" in ctx.texts[-1].lower()


def test_12h_reminder_skips_members_who_left(clean_db):
    db = clean_db
    seed_alias(db, 900, "sam")
    now = datetime.now(timezone.utc)
    start = now - timedelta(hours=36)
    war = seed_war(db, war_start=start.isoformat(),
                   missing_list=[{"name": "gone", "id": 200},
                                 {"name": "sam", "id": 900}])
    _bot, guild, channel = _maze_bot()
    guild.members.append(FakeMember(900, "Sam", guild=guild))

    run(war_cog().send_reminder(channel, war, start, "hours_12", "12h warning"))

    content = channel.last_text()
    assert "<@900>" in content
    assert "<@200>" not in content and "gone" not in content


def test_attack_reminder_does_not_mention_a_member_without_the_team_role(clean_db):
    db = clean_db
    seed_alias(db, 900, "sam")
    seed_alias(db, 901, "bob")
    now = datetime.now(timezone.utc)
    start = now - timedelta(hours=37)
    war = seed_war(db, war_start=start.isoformat(), team_role_id=555,
                   missing_list=[{"name": "sam", "id": 900},
                                 {"name": "bob", "id": 901}])
    _bot, guild, channel = _maze_bot()
    guild.roles.append(FakeRole(555, "Team A"))
    player = FakeMember(900, "Sam", guild=guild)
    player.roles = [FakeRole(555, "Team A")]
    visitor = FakeMember(901, "Bob", guild=guild)
    guild.members.extend([player, visitor])

    run(war_cog().send_reminder(channel, war, start, "hours_12", "12h warning"))

    content = channel.last_text()
    assert "<@900>" in content, "a member with the team role is still pinged"
    assert "<@901>" not in content, "a visitor must not be pinged"


# ------------------------------------ per-team rosters and per-team war rules

def test_team_list_shows_settings_and_roster_count(clean_db):
    db = clean_db
    seed_team(db, attacks_required=4, exempt_absent=False)
    seed_team_player(db, 1, 900, "sam")
    ctx = make_ctx()

    run(call(Teams.team_group, Teams(FakeBot()), ctx))

    description = ctx.sent[-1][1].description or ""
    assert "**A**" in description
    assert "4 attacks" in description
    assert "absences count" in description
    assert "👥 1" in description


def test_team_add_requires_the_player_to_have_an_alias(clean_db):
    db = clean_db
    seed_team(db)
    ctx = make_ctx()
    member = FakeMember(900, "Sam", administrator=False, guild=ctx.guild)
    ctx.guild.members.append(member)
    ctx.message.mentions = [member]

    run(call(Teams.team_group, Teams(FakeBot()), ctx, "add", args=f"{member.mention} A"))

    assert any("alias" in text.lower() for text in ctx.texts)
    assert db.rows("team_players") == []


def test_team_add_moves_a_player_and_cleans_the_old_team_lists(clean_db):
    db = clean_db
    seed_team(db, 1, name="A", war_channel_id=CHANNEL)
    seed_team(db, 2, name="B", war_channel_id=CHANNEL + 1)
    seed_team_player(db, 1, 900, "sam")
    seed_war(db, missing_list=[{"name": "sam", "id": 900}])
    ctx = make_ctx()
    member = FakeMember(900, "Sam", administrator=False, guild=ctx.guild)
    ctx.guild.members.append(member)
    ctx.message.mentions = [member]

    run(call(Teams.team_group, Teams(FakeBot()), ctx, "add", args=f"{member.mention} B"))

    assert db.one("team_players", discord_id=900)["team_id"] == 2
    assert db.one("wars", channel_id=CHANNEL)["missing_list"] == []
    assert any("Moved from" in text for text in ctx.texts)


def test_team_players_marks_members_who_left_the_server(clean_db):
    db = clean_db
    seed_team(db)
    seed_team_player(db, 1, 200, "gone")
    ctx = make_ctx()

    run(call(Teams.team_group, Teams(FakeBot()), ctx, "players", args="A"))

    assert "left the server" in (ctx.sent[-1][1].description or "")


def test_team_remove_clears_active_war_lists(clean_db):
    db = clean_db
    seed_team(db)
    seed_team_player(db, 1, 900, "sam")
    seed_war(db, missing_list=[{"name": "sam", "id": 900}])
    ctx = make_ctx()
    member = FakeMember(900, "Sam", administrator=False, guild=ctx.guild)
    ctx.guild.members.append(member)
    ctx.message.mentions = [member]

    run(call(Teams.team_group, Teams(FakeBot()), ctx, "remove", args=""))

    assert db.rows("team_players") == []
    assert db.one("wars", channel_id=CHANNEL)["missing_list"] == []


def test_team_captain_can_manage_only_their_own_roster(clean_db):
    db = clean_db
    seed_team(db, 1, name="A", war_channel_id=CHANNEL)
    seed_team(db, 2, name="B", war_channel_id=CHANNEL + 1)
    seed_captain(db, 1, 900)
    seed_alias(db, 200, "sam")
    ctx = make_ctx(channel_id=CHANNEL, author_id=900, administrator=False)
    target = FakeMember(200, "Sam", administrator=False, guild=ctx.guild)
    ctx.guild.members.append(target)
    ctx.message.mentions = [target]

    run(call(Teams.team_group, Teams(FakeBot()), ctx, "add", args=f"{target.mention} A"))
    assert db.one("team_players", discord_id=200)["team_id"] == 1

    ctx.sent.clear()
    run(call(Teams.team_group, Teams(FakeBot()), ctx, "add", args=f"{target.mention} B"))
    assert any("Teams permission" in text for text in ctx.texts)
    assert db.one("team_players", discord_id=200)["team_id"] == 1


def test_per_team_war_settings_override_the_server_defaults(clean_db):
    from cogs.war import get_settings

    db = clean_db
    db.seed("war_settings", {"guild_id": GUILD, "attacks_required": 6, "exempt_absent": True})
    seed_team(db, attacks_required=4, exempt_absent=False)

    team_settings = run(get_settings(GUILD, CHANNEL))
    default_settings = run(get_settings(GUILD, CHANNEL + 99))

    assert team_settings["attacks_required"] == 4
    assert team_settings["exempt_absent"] is False
    assert team_settings["team"]["name"] == "A"
    assert default_settings["attacks_required"] == 6
    assert default_settings["exempt_absent"] is True
    assert default_settings["team"] is None


def test_war_missing_add_requires_a_rostered_player(clean_db):
    db = clean_db
    seed_team(db)
    seed_team_player(db, 1, 900)
    seed_alias(db, 200, "sam")
    seed_war(db, missing_list=[])
    ctx = make_ctx(channel_id=CHANNEL)

    run(WarTracker.war_missing(war_cog(), ctx, "add", "sam"))
    assert any("roster" in text.lower() for text in ctx.texts)
    assert db.one("wars", channel_id=CHANNEL)["missing_list"] == []

    seed_team_player(db, 1, 200)
    run(WarTracker.war_missing(war_cog(), ctx, "add", "sam"))
    missing = db.one("wars", channel_id=CHANNEL)["missing_list"]
    assert [entry["name"] for entry in missing] == ["sam"]


def test_war_board_marks_a_player_who_left_the_team(clean_db):
    db = clean_db
    ctx = make_ctx(channel_id=CHANNEL)
    ctx.guild.members.append(FakeMember(200, "Sam", guild=ctx.guild))
    start = (datetime.now(timezone.utc) - timedelta(hours=37)).isoformat()
    war = {
        "war_start": start,
        "missing_list": [{"name": "sam", "id": 200}],
        "absent_list": [],
        "sent_pings": [],
        "team_roster": {900},
    }

    embed = war_cog().build_embed(war, channel=ctx.channel)

    values = {field.name: field.value for field in embed.fields}
    assert "(left team)" in values["⚠️ Missing (1)"]


def test_team_captain_can_set_the_team_exemption_rule(clean_db):
    db = clean_db
    seed_team(db, 1, name="A", war_channel_id=CHANNEL)
    seed_captain(db, 1, 900)
    ctx = make_ctx(channel_id=CHANNEL, author_id=900, administrator=False)

    run(call(WarTracker.war_group, war_cog(), ctx, "set", "exempt", args="off"))

    assert db.one("teams", id=1)["exempt_absent"] is False
    assert not any("Staff only" in text for text in ctx.texts)


# --------------------------------------------- warnings DM the warned player

def _warning_ctx(db):
    seed_alias(db, 200, "sam")
    ctx = make_ctx()
    member = FakeMember(200, "Sam", guild=ctx.guild)
    ctx.guild.members.append(member)
    ctx.message.mentions = [member]
    return ctx, member


def test_warning_add_dms_the_warned_player(clean_db):
    db = clean_db
    ctx, member = _warning_ctx(db)

    run(call(WarTracker.warning_group, war_cog(), ctx, "add",
             member.mention, reason="missed 4 attacks"))

    assert db.rows("warnings"), "the warning should still be stored"
    assert member.dms, "the warned player should receive a DM"
    _content, embed = member.dms[-1]
    assert embed is not None
    assert "missed 4 attacks" in (embed.description or "")
    assert "Test Guild" in (embed.footer.text or "")


def test_warning_is_recorded_when_the_dm_cannot_be_delivered(clean_db, monkeypatch):
    import discord

    db = clean_db
    ctx, member = _warning_ctx(db)

    async def closed_dms(**kwargs):
        raise discord.Forbidden(types.SimpleNamespace(status=403, reason="Forbidden"),
                                "Cannot send messages to this user")

    monkeypatch.setattr(member, "send", closed_dms)

    run(call(WarTracker.warning_group, war_cog(), ctx, "add",
             member.mention, reason="late again"))

    assert db.rows("warnings")
    assert any("dm" in text.lower() and "couldn't" in text.lower()
               for text in ctx.texts), "staff should be told the DM failed"


# ---------------------------------------- plan tiers and reminder messages

def test_force_premium_sets_the_requested_tier_with_a_term(clean_db):
    db = clean_db
    db.reset()
    db.seed("guilds", {"guild_id": GUILD, "premium_status": "expired",
                       "premium_ends_at": "2020-01-01T00:00:00+00:00"})
    import main as botmain

    ctx = make_ctx(author_id=botmain.DEVELOPER_ID)
    before = datetime.now(timezone.utc)
    run(botmain.force_command.callback(ctx, "premium", "starter"))

    row = db.one("guilds", guild_id=GUILD)
    assert row["plan"] == "starter_monthly"
    assert row["max_teams"] == 1
    ends = datetime.fromisoformat(row["premium_ends_at"].replace("Z", "+00:00"))
    assert timedelta(days=29) < ends - before < timedelta(days=31)


def test_force_premium_defaults_to_elite_unlimited_with_a_year(clean_db):
    db = clean_db
    db.reset()
    db.seed("guilds", {"guild_id": GUILD, "premium_status": "expired"})
    import main as botmain

    ctx = make_ctx(author_id=botmain.DEVELOPER_ID)
    before = datetime.now(timezone.utc)
    run(botmain.force_command.callback(ctx, "premium"))

    row = db.one("guilds", guild_id=GUILD)
    assert row["plan"] == "elite_yearly"
    assert row["max_teams"] == 1_000_000
    ends = datetime.fromisoformat(row["premium_ends_at"].replace("Z", "+00:00"))
    assert timedelta(days=364) < ends - before < timedelta(days=366)


def test_trial_reminder_sends_once_at_two_days(clean_db):
    db = clean_db
    bot, guild, _channel = _maze_bot()
    manager = object.__new__(BillingManager)
    manager.bot = bot
    row = db.one("guilds", guild_id=GUILD)
    row.update({"premium_status": "trial",
                "trial_ends_at": (datetime.now(timezone.utc) + timedelta(hours=30)).isoformat(),
                "last_renewal_ping": 0})

    run(manager._process_trial_guild(dict(row), datetime.now(timezone.utc)))

    assert db.one("guilds", guild_id=GUILD)["last_renewal_ping"] == 1
    assert guild.owner.dms, "owner should get a trial-ending DM"


def test_billing_embeds_use_absolute_timestamps(clean_db):
    db = clean_db
    bot, guild, _channel = _maze_bot()
    manager = object.__new__(BillingManager)
    manager.bot = bot
    row = db.one("guilds", guild_id=GUILD)
    row.update({"premium_status": "premium",
                "premium_ends_at": (datetime.now(timezone.utc) + timedelta(days=2)).isoformat(),
                "last_renewal_ping": 0})

    run(manager._process_guild(dict(row), datetime.now(timezone.utc)))

    _content, embed = guild.owner.dms[-1]
    joined = f"{getattr(embed, 'title', '')} {getattr(embed, 'description', '')}"
    assert "<t:" in joined


# ------------------------------------------------------- alias-first output
# Players are shown by alias. No Discord snowflake and no <@id> mention may
# appear in these display embeds; warning ticket numbers (short) stay.

SNOWFLAKE_A = 123456789012345678
SNOWFLAKE_B = 987654321098765432

_LONG_DIGITS = re.compile(r"\d{17,20}")


def _embed_text(embed):
    parts = [embed.title or "", embed.description or ""]
    for field in getattr(embed, "fields", []) or []:
        parts.append(field.name or "")
        parts.append(field.value or "")
    return "\n".join(parts)


def _assert_alias_only(text):
    assert not _LONG_DIGITS.search(text), text
    assert "<@" not in text, text


def test_team_players_shows_alias_and_name_without_ids(clean_db):
    db = clean_db
    seed_team(db)
    seed_team_player(db, 1, SNOWFLAKE_A, "sam")
    seed_team_player(db, 1, SNOWFLAKE_B, "gone")
    ctx = make_ctx()
    ctx.guild.members.append(FakeMember(SNOWFLAKE_A, "Sam The Man", guild=ctx.guild))

    run(call(Teams.team_group, Teams(FakeBot()), ctx, "players", args="A"))

    text = _embed_text(ctx.sent[-1][1])
    _assert_alias_only(text)
    assert "• `sam` — Sam The Man" in text
    assert "• `gone` — ⚠️ left the server" in text


def test_alias_list_shows_alias_and_name_without_ids(clean_db):
    db = clean_db
    seed_alias(db, SNOWFLAKE_A, "sam")
    seed_alias(db, SNOWFLAKE_B, "gone")
    ctx = make_ctx()
    ctx.guild.members.append(FakeMember(SNOWFLAKE_A, "Sam The Man", guild=ctx.guild))

    run(call(Admin.alias_group, admin_cog(), ctx, "list"))

    text = _embed_text(ctx.sent[-1][1])
    _assert_alias_only(text)
    assert "• `sam` → Sam The Man" in text
    assert "• `gone` → ⚠️ left the server" in text


def test_warning_list_names_the_player_by_alias_and_keeps_the_ticket_id(clean_db):
    db = clean_db
    seed_alias(db, SNOWFLAKE_A, "sam")
    seed_alias(db, SNOWFLAKE_B, "gone")  # member left the server: alias still shows
    db.seed("users", {"discord_id": 555555555555555555})  # alias was pruned
    for ticket, discord_id, reason in (
            (7, SNOWFLAKE_A, "late"), (8, SNOWFLAKE_B, "afk"),
            (9, 555555555555555555, "no show")):
        db.seed("warnings", {"id": ticket, "guild_id": GUILD, "discord_id": discord_id,
                             "reason": reason, "issued_by": 1})
    ctx = make_ctx()

    run(call(WarTracker.warning_group, war_cog(), ctx, "list"))

    text = _embed_text(ctx.sent[-1][1])
    _assert_alias_only(text)
    assert "ID 7 · sam" in text
    assert "ID 8 · gone" in text
    assert "ID 9 · No alias" in text


# ------------------------------------------- attack-phase missing reminders


def test_attack_button_reply_is_private_and_shows_logged_count(clean_db):
    db = clean_db
    interaction = _button_setup(db, {"sam": 2})

    run(war_cog()._handle_attack_press(interaction))

    text = " ".join(interaction.texts)
    assert "Logged **4**" in text and "6/6" in text
    assert all(ephemeral is True for ephemeral in interaction.response.ephemeral)


def test_long_reminder_roll_is_split_so_no_player_is_dropped(clean_db):
    """A 120-player roll must continue in follow-up messages, not "...and N more".

    The reminder roll is clipped to a character limit when it is built; the
    split runs on that already-clipped text if the build limit is left at the
    display default, so the extra players were silently never pinged.
    """
    db = clean_db
    now = datetime.now(timezone.utc)
    start = now - timedelta(hours=42)
    _bot, guild, channel = _maze_bot()
    missing = []
    for index in range(120):
        discord_id = 5000 + index
        name = f"player{index:03d}"
        seed_alias(db, discord_id, name)
        guild.members.append(FakeMember(discord_id, name, guild=guild))
        missing.append({"name": name, "id": discord_id})
    war = seed_war(db, war_start=start.isoformat(), missing_list=missing)

    run(war_cog().send_reminder(channel, war, start, "hours_6", "6h warning"))

    texts = [content for content, _embed in channel.messages if content]
    joined = "\n".join(texts)
    assert "…and" not in joined
    for item in missing:
        assert item["name"] in joined, item["name"]
    assert len(texts) > 1


def test_long_attack_announcement_is_split_so_no_player_is_dropped(clean_db):
    """The phase-start roll (late restart, window already open) is split too."""
    db = clean_db
    now = datetime.now(timezone.utc)
    start = now - timedelta(hours=42)
    _bot, guild, channel = _maze_bot()
    missing = []
    for index in range(200):
        discord_id = 6000 + index
        name = f"late{index:03d}"
        seed_alias(db, discord_id, name)
        guild.members.append(FakeMember(discord_id, name, guild=guild))
        missing.append({"name": name, "id": discord_id})
    war = seed_war(db, war_start=start.isoformat(), missing_list=missing)

    run(war_cog().announce_attack(channel, start, war))

    texts = [content for content, _embed in channel.messages if content]
    joined = "\n".join(texts)
    assert "…and" not in joined
    for item in missing:
        assert item["name"] in joined, item["name"]
    assert len(texts) > 1


def test_later_attack_reminders_mention_missing_aliases(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    start = now - timedelta(hours=42)
    seed_alias(db, 200, "sam")
    war = seed_war(db, war_start=start.isoformat(),
                   missing_list=[{"name": "sam", "id": 200}, {"name": "ghost"}])
    _bot, guild, channel = _maze_bot()
    guild.members.append(FakeMember(200, "Sam", guild=guild))
    tracker = war_cog()

    run(tracker.send_reminder(channel, war, start, "hours_6", "6h warning"))

    content = channel.last_text()
    assert "6 hours left" in content
    assert "sam (<@200>)" in content
    assert "ghost" in content
    assert channel.sent_kwargs[-1]["allowed_mentions"].users is True


def test_attack_announcement_has_no_still_to_attack_roll(clean_db):
    """24h left: the missing window is not open, so the announcement lists nobody."""
    db = clean_db
    now = datetime.now(timezone.utc)
    start = now - timedelta(hours=25)
    war = seed_war(db, war_start=start.isoformat(),
                   missing_list=[{"name": "sam", "id": 200}, {"name": "bob"}])
    _bot, _guild, channel = _maze_bot()

    run(war_cog().announce_attack(channel, start, war))

    content = channel.last_text()
    assert "Still to attack" not in content
    assert "• bob" not in content and "• sam" not in content
    assert "<@200>" not in content


def test_concurrent_board_posts_create_only_one_board(clean_db):
    from cogs import war as war_module

    db = clean_db
    now = datetime.now(timezone.utc)
    seed_war(db, war_start=(now - timedelta(hours=1)).isoformat(),
             phase="defence", status_message_id=None)
    _bot, _guild, channel = _maze_bot()
    tracker = war_cog()

    async def both():
        war_a = await war_module.get_war(CHANNEL)
        war_b = await war_module.get_war(CHANNEL)
        await __import__("asyncio").gather(
            tracker.upsert_board(CHANNEL, channel, war_a),
            tracker.upsert_board(CHANNEL, channel, war_b),
        )

    run(both())

    assert len(channel.messages) == 1


# ------------------------------------- war corrections: status, cancel, guards


def test_war_status_shows_numbers_without_alias_lists(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    seed_alias(db, 900, "sam")
    seed_alias(db, 901, "bob")
    seed_war(db, war_start=(now - timedelta(hours=36)).isoformat(),
             missing_list=[{"name": "sam", "id": 900}],
             attack_counts={"bob": 6})
    ctx = make_ctx(channel_id=CHANNEL)

    run(call(WarTracker.war_group, war_cog(), ctx, "status"))

    embed = ctx.sent[-1][1]
    text = f"{embed.title}\n{embed.description}".lower()
    # Numbers only: no aliases, no role mention, no list.
    assert "sam" not in text and "bob" not in text
    assert "@" not in text
    assert "players" in text and "done" in text and "still short" in text
    assert "pings" in text and "required" in text
    assert embed.fields == []


def test_war_set_attacks_refuses_more_than_six(clean_db):
    db = clean_db
    ctx = make_ctx(channel_id=CHANNEL)
    cog = war_cog()

    run(call(WarTracker.war_group, cog, ctx, "set", "attacks", args="10"))
    assert any("between 1 and 6" in text for text in ctx.texts)
    assert db.rows("war_settings") == []

    run(call(WarTracker.war_group, cog, ctx, "set", "attacks", args="6"))
    assert db.one("war_settings", guild_id=GUILD)["attacks_required"] == 6


def test_get_settings_clamps_legacy_requirement_above_six(clean_db):
    db = clean_db
    db.seed("war_settings", {"guild_id": GUILD, "attacks_required": 10,
                             "exempt_absent": True})
    import cogs.war as war_module

    settings = run(war_module.get_settings(GUILD))
    assert settings["attacks_required"] == 6


def test_report_after_the_war_ended_tells_the_player_to_wait(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    seed_alias(db, 900, "sam")
    seed_war(db, war_start=(now - timedelta(hours=49)).isoformat(),
             missing_list=[{"name": "sam"}], attack_counts={})
    ctx = make_ctx(channel_id=CHANNEL, author_id=900, display_name="Sam")
    message = FakeMessage(content="attacks done 6", author=ctx.author,
                          guild=ctx.guild, channel=ctx.channel)

    run(war_cog().on_message(message))

    assert db.one("wars", channel_id=CHANNEL)["attack_counts"] == {}
    assert message.replies and "wait for staff" in message.replies[0].lower()
    assert "attack phase starts" not in message.replies[0]


def test_report_on_a_closed_war_row_tells_the_player_to_wait(clean_db):
    db = clean_db
    seed_alias(db, 900, "sam")
    seed_war(db, is_active=False, phase="ended",
             missing_list=[{"name": "sam"}], attack_counts={})
    ctx = make_ctx(channel_id=CHANNEL, author_id=900, display_name="Sam")
    message = FakeMessage(content="attacks done", author=ctx.author,
                          guild=ctx.guild, channel=ctx.channel)

    run(war_cog().on_message(message))

    assert message.replies and "wait for staff" in message.replies[0].lower()


def test_old_reminder_button_tells_player_to_check_the_latest_message(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    seed_alias(db, 900, "sam")
    seed_war(db, war_start=(now - timedelta(hours=37)).isoformat(),
             missing_list=[{"name": "sam", "id": 900}], attack_counts={})
    guild = FakeGuild(GUILD, me=FakeMember(999, "Bot", administrator=False))
    channel = guild.add_channel(FakeChannel(CHANNEL, guild=guild))
    player = FakeMember(900, "Sam", administrator=False, guild=guild)
    tracker = war_cog()

    async def make_view():
        return tracker.attack_view

    view = run(make_view())
    old_end = int((now + timedelta(hours=30)).timestamp())
    reminder = FakeMessage(content="⏱️ **12 hours left!** sam still to attack:")
    reminder.embeds = [types.SimpleNamespace(
        description=f"**War ends:** <t:{old_end}:R>")]
    interaction = FakeInteraction(user=player, guild=guild, channel=channel)
    interaction.message = reminder

    run(view.i_attacked.callback(interaction))

    assert interaction.response.ephemeral == [True]
    assert any("old reminder" in text.lower() for text in interaction.texts)
    assert db.one("wars", channel_id=CHANNEL)["attack_counts"] == {}


def test_report_from_a_player_without_the_team_role_is_refused(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    seed_team(db, 1, war_channel_id=CHANNEL, team_role_id=777)
    seed_alias(db, 900, "sam")
    seed_war(db, war_start=(now - timedelta(hours=37)).isoformat(),
             missing_list=[{"name": "sam", "id": 900}], attack_counts={})
    ctx = make_ctx(channel_id=CHANNEL, author_id=900, display_name="Sam",
                   administrator=False)
    ctx.guild.roles.append(FakeRole(777, "Team A"))
    message = FakeMessage(content="attacks done 6", author=ctx.author,
                          guild=ctx.guild, channel=ctx.channel)

    run(war_cog().on_message(message))

    assert db.one("wars", channel_id=CHANNEL)["attack_counts"] == {}
    assert message.replies and "sub-team" in message.replies[0]


def test_team_role_member_can_report_in_their_channel(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    seed_team(db, 1, war_channel_id=CHANNEL, team_role_id=777)
    seed_alias(db, 900, "sam")
    seed_war(db, war_start=(now - timedelta(hours=37)).isoformat(),
             missing_list=[{"name": "sam", "id": 900}], attack_counts={})
    ctx = make_ctx(channel_id=CHANNEL, author_id=900, display_name="Sam",
                   administrator=False)
    ctx.guild.roles.append(FakeRole(777, "Team A"))
    ctx.author.roles.append(FakeRole(777, "Team A"))
    message = FakeMessage(content="attacks done 6", author=ctx.author,
                          guild=ctx.guild, channel=ctx.channel)

    run(war_cog().on_message(message))

    assert db.one("wars", channel_id=CHANNEL)["attack_counts"] == {"sam": 6}


def test_attack_reminder_with_everyone_done_has_no_button_or_reaction(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    start = now - timedelta(hours=36)
    seed_alias(db, 900, "sam")
    war = seed_war(db, war_start=start.isoformat(),
                   missing_list=[{"name": "sam", "id": 900}],
                   attack_counts={"sam": 6})
    _bot, _guild, channel = _maze_bot()
    tracker = war_cog()

    run(tracker.send_reminder(channel, war, start, "hours_12", "12h warning"))

    assert channel.sent_kwargs[-1].get("view") is None
    assert channel.sent_messages[-1].reactions == []
    assert "everyone has done" in channel.sent_messages[-1].content.lower()


def test_attack_phase_pings_carry_the_report_instructions(clean_db):
    """Every attack-phase ping tells players how to report: typed or ✅ button."""
    db = clean_db
    now = datetime.now(timezone.utc)
    start = now - timedelta(hours=36)
    seed_alias(db, 200, "sam")
    war = seed_war(db, war_start=start.isoformat(),
                   missing_list=[{"name": "sam", "id": 200}])
    _bot, guild, channel = _maze_bot()
    guild.members.append(FakeMember(200, "Sam", guild=guild))
    tracker = war_cog()
    hint = ('🚨 After completing your 6/6 attacks, either type "attacks done" or '
            "click the ✅ I attacked button to notify the bot. 🚨")

    run(tracker.announce_attack(channel, start, war))
    assert hint in "\n".join(content for content, _embed in channel.messages if content)

    run(tracker.send_reminder(channel, war, start, "hours_12", "12h warning"))
    assert hint in channel.last_text()

    run(tracker.send_reminder(channel, war, start, "defence_30m",
                              "Defence ends 30m warning"))
    assert hint in channel.messages[-1][1].description


def test_attack_hint_shows_required_over_the_war_maximum(clean_db):
    """A team requirement below 6 still reads against the 6-attack war cap."""
    db = clean_db
    now = datetime.now(timezone.utc)
    start = now - timedelta(hours=36)
    db.seed("war_settings", {"guild_id": GUILD, "attacks_required": 3,
                             "exempt_absent": True})
    seed_alias(db, 300, "sam")
    war = seed_war(db, war_start=start.isoformat(),
                   missing_list=[{"name": "sam", "id": 300}])
    _bot, guild, channel = _maze_bot()
    guild.members.append(FakeMember(300, "Sam", guild=guild))
    tracker = war_cog()
    hint = ('🚨 After completing your 3/6 attacks, either type "attacks done" or '
            "click the ✅ I attacked button to notify the bot. 🚨")

    run(tracker.announce_attack(channel, start, war))
    assert hint in "\n".join(content for content, _embed in channel.messages if content)

    run(tracker.send_reminder(channel, war, start, "hours_12", "12h warning"))
    assert hint in channel.last_text()
