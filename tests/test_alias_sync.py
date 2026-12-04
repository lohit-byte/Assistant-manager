"""Member-import for aliases (the no-copy-the-ID path).

Run with:  python3 -m pytest tests -q
"""

import asyncio

from fakes import FakeMember, call, make_ctx, run
from test_bot import admin_cog

import database
from alias_logic import normalise_alias_name, plan_member_aliases
from cogs.admin import Admin


def _member(member_id, display_name, username=None, bot=False, guild=None):
    member = FakeMember(member_id, display_name, name=username, guild=guild,
                        administrator=False)
    member.bot = bot
    return member


def test_normalise_alias_name_collapses_case_space_and_invisible_characters():
    assert normalise_alias_name("  FBW   Sam\u200b ") == "fbw sam"
    assert normalise_alias_name("...") == ""
    assert normalise_alias_name(None) == ""
    assert len(normalise_alias_name("x" * 80)) == 50


def test_plan_skips_bots_and_players_who_already_have_an_alias():
    rows, conflicts = plan_member_aliases(
        [{"discord_id": 1, "alias_name": "sam"}],
        [
            {"discord_id": 1, "display_name": "Sam", "username": "sam"},
            {"discord_id": 2, "display_name": "Robot", "username": "robot", "bot": True},
            {"discord_id": 3, "display_name": "Bob", "username": "bob", "bot": False},
        ],
    )

    assert rows == [{"discord_id": 3, "alias_name": "bob"}]
    assert conflicts == []


def test_plan_falls_back_to_the_username_when_the_nickname_is_taken():
    rows, conflicts = plan_member_aliases(
        [{"discord_id": 1, "alias_name": "sam"}],
        [{"discord_id": 2, "display_name": "Sam", "username": "sam_two", "bot": False}],
    )

    assert rows == [{"discord_id": 2, "alias_name": "sam_two"}]
    assert conflicts == []


def test_plan_reports_a_member_whose_every_name_is_taken():
    rows, conflicts = plan_member_aliases(
        [{"discord_id": 1, "alias_name": "sam"}, {"discord_id": 2, "alias_name": "sam_two"}],
        [{"discord_id": 3, "display_name": "Sam", "username": "sam_two", "bot": False}],
    )

    assert rows == []
    assert conflicts == [{"discord_id": 3, "display_name": "sam"}]


def test_alias_sync_imports_every_current_member_once(clean_db):
    db = clean_db
    ctx = make_ctx()
    ctx.guild.members.extend([
        _member(200, "FBW Alice", username="alice", guild=ctx.guild),
        _member(201, "FBW Bob", username="bob", guild=ctx.guild),
        _member(202, "Helper Bot", username="helper", bot=True, guild=ctx.guild),
    ])

    run(call(Admin.alias_group, admin_cog(), ctx, "sync"))

    aliases = {row["alias_name"]: str(row["discord_id"]) for row in db.rows("aliases")}
    assert aliases == {"tester": "1", "fbw alice": "200", "fbw bob": "201"}
    assert any("Added 3 alias" in text for text in ctx.texts)

    run(call(Admin.alias_group, admin_cog(), ctx, "sync"))
    assert any("nothing to import" in text for text in ctx.texts)
    assert len(db.rows("aliases")) == 3


def test_alias_sync_reports_name_conflicts_instead_of_writing_a_duplicate(clean_db):
    db = clean_db
    db.seed("users", {"discord_id": 900})
    db.seed("users", {"discord_id": 901})
    db.seed("aliases", {"guild_id": 100, "discord_id": 900, "alias_name": "fbw alice"})
    db.seed("aliases", {"guild_id": 100, "discord_id": 901, "alias_name": "alice2"})
    ctx = make_ctx()
    ctx.guild.members.append(
        _member(200, "FBW Alice", username="alice2", guild=ctx.guild))

    run(call(Admin.alias_group, admin_cog(), ctx, "sync"))

    assert all(str(row["discord_id"]) != "200" for row in db.rows("aliases"))
    assert any("already used" in text for text in ctx.texts)
