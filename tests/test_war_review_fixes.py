"""Regressions for the war.py review: message splitting, mention escaping, caps."""

import discord

from cogs.war import format_alias_lines, get_war, split_lines
from fakes import FakeChannel, FakeMember, FakeMessage, run

from test_bot import CHANNEL, GUILD, make_ctx, seed_alias, seed_war, war_cog


def test_split_lines_fits_the_limit_and_rejoins():
    text = "\n".join(f"• player{i} (<@{1000 + i}>)" for i in range(60))

    chunks = split_lines(text, limit=400)

    assert len(chunks) > 1
    assert all(len(chunk) <= 400 for chunk in chunks)
    assert "\n".join(chunks) == text
    assert split_lines("") == []


def test_format_alias_lines_escapes_mentions_in_aliases():
    # A real snowflake (17+ digits) is what Discord would treat as a mention.
    text, shown = format_alias_lines([{"name": "<@123456789012345678>"}])

    assert shown == 1
    assert "\u200b" in text, "the alias text must not stay a live mention"


def test_typed_report_above_the_war_maximum_is_rejected(clean_db):
    db = clean_db
    seed_alias(db, 900, "sam")
    seed_war(db, missing_list=[{"name": "sam"}], attack_counts={})
    guild = make_ctx().guild
    channel = guild.add_channel(FakeChannel(CHANNEL, guild=guild))
    user = FakeMember(900, "Sam", guild=guild)
    message = FakeMessage(content="attacks done 16", author=user,
                          guild=guild, channel=channel)

    run(war_cog().on_message(message))

    assert db.one("wars", channel_id=CHANNEL)["attack_counts"] == {}
    assert any("only allows 6" in text for text in channel.texts())


def test_board_edit_http_error_does_not_post_a_duplicate(clean_db):
    db = clean_db
    seed_war(db, attack_counts={})
    ctx = make_ctx(channel_id=CHANNEL)
    tracker = war_cog()
    war = run(get_war(CHANNEL, GUILD))
    war["status_message_id"] = 4242

    class _Response:
        status = 500
        reason = "Server Error"

    async def boom(_message_id):
        raise discord.HTTPException(_Response(), "boom")

    ctx.channel.fetch_message = boom

    run(tracker.upsert_board(CHANNEL, ctx.channel, war))

    assert ctx.channel.sent_messages == [], "a transient edit failure must not repost"
