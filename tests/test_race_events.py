"""Race activity feed: the bot appends one row per human-facing race command.

The feed is best effort — a missing ``race_events`` table (the SQL is pasted by
hand) or a network error must never break the command being answered.
"""


from cogs import race as race_module
from cogs.race import (
    FEED_COMMAND_MAX,
    FEED_REPLY_MAX,
    RaceTracker,
    _feed_text,
    log_race_event,
    typed_command,
)
from fakes import FakeBot, make_ctx, run

GUILD = 100
CHANNEL = 10


def feed_ctx(clean_db, content="!race set dyp 15", prefix="!", display_name="Alice"):
    ctx = make_ctx(GUILD, CHANNEL, author_id=42, display_name=display_name)
    ctx.prefix = prefix
    ctx.message.content = content
    return ctx


class _BrokenDB:
    """A Supabase client whose every table call fails (missing table)."""

    def table(self, name):
        raise RuntimeError('relation "race_events" does not exist')


def test_log_race_event_writes_the_command_and_reply(clean_db):
    ctx = feed_ctx(clean_db)

    run(log_race_event(ctx, command=typed_command(ctx), reply="\u2705 DYP target set to 15."))

    rows = clean_db.rows("race_events")
    assert len(rows) == 1
    assert rows[0]["guild_id"] == GUILD
    assert rows[0]["channel_id"] == CHANNEL
    assert rows[0]["discord_id"] == 42
    assert rows[0]["player_name"] == "Alice"
    assert rows[0]["command"] == "race set dyp 15"
    assert rows[0]["reply"] == "\u2705 DYP target set to 15."


def test_typed_command_strips_the_prefix_and_caps_the_text(clean_db):
    ctx = feed_ctx(clean_db, content="!" + "race newnode " + "x" * 300)
    command = typed_command(ctx)
    assert command.startswith("race newnode")
    assert len(command) == FEED_COMMAND_MAX

    # A context without a prefix attribute still loses the leading "!".
    bare = feed_ctx(clean_db, content="!dyp done")
    bare.prefix = None
    assert typed_command(bare) == "dyp done"


def test_feed_text_collapses_newlines_and_caps_columns(clean_db):
    assert _feed_text("DYP complete\nfor node 1.2", FEED_REPLY_MAX) == "DYP complete for node 1.2"
    assert len(_feed_text("y" * 900, FEED_REPLY_MAX)) == FEED_REPLY_MAX
    assert len(_feed_text("z" * 300, FEED_COMMAND_MAX)) == FEED_COMMAND_MAX
    assert _feed_text(None, FEED_REPLY_MAX) == ""


def test_log_race_event_never_breaks_the_command(clean_db, monkeypatch, capsys):
    monkeypatch.setattr(race_module, "supabase", _BrokenDB())
    ctx = feed_ctx(clean_db)

    # Must not raise even though every insert fails.
    run(log_race_event(ctx, command="race clear", reply="Pings stopped."))

    assert clean_db.rows("race_events") == []
    assert "Race feed log failed" in capsys.readouterr().out


def test_log_race_event_skips_a_context_without_guild_or_channel(clean_db):
    ctx = feed_ctx(clean_db)
    ctx.guild = None
    run(log_race_event(ctx, command="race clear", reply="Pings stopped."))
    ctx.guild, ctx.channel = make_ctx(GUILD, CHANNEL).guild, None
    run(log_race_event(ctx, command="race clear", reply="Pings stopped."))
    assert clean_db.rows("race_events") == []


def test_cmd_clear_logs_the_reply_it_sends(clean_db):
    ctx = feed_ctx(clean_db, content="!race clear")
    clean_db.seed("race_state", {
        "guild_id": GUILD,
        "channel_id": CHANNEL,
        "is_active": True,
        "lap": 1,
        "node": 2,
        "ping_enabled": True,
    })

    run(RaceTracker(FakeBot()).cmd_clear(ctx))

    assert ctx.texts == ["\U0001f507 Pings stopped for this node (lap/node kept)."]
    rows = clean_db.rows("race_events")
    assert len(rows) == 1
    assert rows[0]["command"] == "race clear"
    assert rows[0]["reply"] == ctx.texts[0]
    assert rows[0]["player_name"] == "Alice"
