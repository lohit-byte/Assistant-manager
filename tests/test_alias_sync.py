"""Member-import for aliases (the no-copy-the-ID path).

Run with:  python3 -m pytest tests -q
"""

import asyncio

from fakes import FakeInteraction, FakeMember, FakeRole, call, make_ctx, run
from test_bot import admin_cog, seed_team

import database
from alias_logic import normalise_alias_name, plan_member_aliases, player_member_ids
from cogs.admin import Admin, AliasSyncConfirmView


def _member(member_id, display_name, username=None, bot=False, guild=None,
            role_ids=()):
    member = FakeMember(member_id, display_name, name=username, guild=guild,
                        administrator=False)
    member.bot = bot
    member.roles = [FakeRole(role_id) for role_id in role_ids]
    return member


def _confirm_sync(ctx):
    """Press Confirm on the latest preview message and return its interaction."""
    view = ctx.sent_kwargs[-1]["view"]
    interaction = FakeInteraction(user=ctx.author, guild=ctx.guild,
                                  channel=ctx.channel)
    run(view.confirm.callback(interaction))
    return view, interaction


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


def test_alias_sync_all_imports_every_current_member_once(clean_db):
    db = clean_db
    ctx = make_ctx()
    ctx.guild.members.extend([
        _member(200, "FBW Alice", username="alice", guild=ctx.guild),
        _member(201, "FBW Bob", username="bob", guild=ctx.guild),
        _member(202, "Helper Bot", username="helper", bot=True, guild=ctx.guild),
    ])

    run(call(Admin.alias_group, admin_cog(), ctx, "sync", args="all"))

    # First run only previews: alphabetical, one comma-separated row, no writes.
    assert db.rows("aliases") == []
    preview = ctx.texts[-1]
    assert "`fbw alice`, `fbw bob`, `tester`" in preview
    assert preview.index("fbw alice") < preview.index("fbw bob") < preview.index("tester")
    assert isinstance(ctx.sent_kwargs[-1]["view"], AliasSyncConfirmView)

    _view, interaction = _confirm_sync(ctx)
    aliases = {row["alias_name"]: str(row["discord_id"]) for row in db.rows("aliases")}
    assert aliases == {"tester": "1", "fbw alice": "200", "fbw bob": "201"}
    assert any("Added 3 alias" in text for text in interaction.response.texts)

    run(call(Admin.alias_group, admin_cog(), ctx, "sync", args="all"))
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

    run(call(Admin.alias_group, admin_cog(), ctx, "sync", args="all"))

    assert all(str(row["discord_id"]) != "200" for row in db.rows("aliases"))
    assert any("already used" in text for text in ctx.texts)


# ------------------------------------------------- team-scoped member import


def test_player_member_ids_uses_team_roles_rosters_and_captains():
    members = [
        {"discord_id": 1, "role_ids": [555]},
        {"discord_id": 2, "role_ids": []},
        {"discord_id": 3, "role_ids": []},
        {"discord_id": 4, "role_ids": [999]},
    ]

    ids = player_member_ids(members, role_ids={555}, roster_ids={2},
                            captain_ids={3})

    assert ids == {1, 2, 3}, "a visitor (role 999) is not a player"


def test_plan_skips_members_outside_the_player_scope():
    rows, conflicts = plan_member_aliases(
        [],
        [
            {"discord_id": 1, "display_name": "Player", "username": "player"},
            {"discord_id": 2, "display_name": "Visitor", "username": "visitor"},
        ],
        player_ids={1},
    )

    assert rows == [{"discord_id": 1, "alias_name": "player"}]
    assert conflicts == []


def test_alias_sync_imports_only_members_who_are_on_a_team(clean_db):
    db = clean_db
    seed_team(db, team_role_id=555)
    db.seed("users", {"discord_id": 200})
    db.seed("team_players", {"team_id": 1, "discord_id": 200})
    ctx = make_ctx()
    ctx.guild.roles.append(FakeRole(555))
    ctx.guild.members.extend([
        _member(200, "Rostered", username="rostered", guild=ctx.guild),
        _member(201, "Team Role", username="teamrole", guild=ctx.guild,
                role_ids=[555]),
        _member(202, "Visitor", username="visitor", guild=ctx.guild),
    ])

    run(call(Admin.alias_group, admin_cog(), ctx, "sync"))

    # The preview warns about the skipped visitor before anything is written.
    assert db.rows("aliases") == []
    assert any("Skipped" in text and "not on a team" in text
               for text in ctx.texts)
    _confirm_sync(ctx)

    aliases = {row["alias_name"]: str(row["discord_id"])
               for row in db.rows("aliases")}
    assert aliases == {"rostered": "200", "team role": "201"}


def test_alias_sync_refuses_to_import_everyone_without_a_scope(clean_db):
    """No silent import-everyone fallback: visitors must not be swept in."""
    db = clean_db
    seed_team(db)  # a team row with no role and an empty roster
    ctx = make_ctx()
    ctx.guild.members.append(
        _member(200, "Unassigned", username="unassigned", guild=ctx.guild))

    run(call(Admin.alias_group, admin_cog(), ctx, "sync"))

    assert db.rows("aliases") == []
    assert any("can't tell players from visitors" in text for text in ctx.texts)
    assert any("!alias sync @Role" in text for text in ctx.texts)


def test_alias_sync_all_is_the_deliberate_import_everyone(clean_db):
    db = clean_db
    ctx = make_ctx()
    ctx.guild.members.append(
        _member(200, "Unassigned", username="unassigned", guild=ctx.guild))

    run(call(Admin.alias_group, admin_cog(), ctx, "sync", args="all"))

    assert db.rows("aliases") == []
    _confirm_sync(ctx)

    aliases = {row["alias_name"] for row in db.rows("aliases")}
    assert aliases == {"tester", "unassigned"}


def test_alias_sync_reports_existing_aliases_that_are_not_team_players(clean_db):
    db = clean_db
    seed_team(db, team_role_id=555)
    db.seed("team_players", {"team_id": 1, "discord_id": 1})  # the author
    db.seed("users", {"discord_id": 1})
    db.seed("aliases", {"guild_id": 100, "discord_id": 1,
                        "alias_name": "tester"})
    db.seed("users", {"discord_id": 900})
    db.seed("aliases", {"guild_id": 100, "discord_id": 900,
                        "alias_name": "visitor"})
    ctx = make_ctx()
    ctx.guild.roles.append(FakeRole(555))
    ctx.guild.members.append(
        _member(900, "Visitor", username="visitor", guild=ctx.guild))

    run(call(Admin.alias_group, admin_cog(), ctx, "sync"))

    assert {row["alias_name"] for row in db.rows("aliases")} == {"tester", "visitor"}
    assert any("not on a team" in text and "prune" in text
               for text in ctx.texts)


def test_alias_prune_removes_aliases_of_members_who_are_not_team_players(clean_db):
    db = clean_db
    seed_team(db, team_role_id=555)
    db.seed("users", {"discord_id": 1})
    db.seed("team_players", {"team_id": 1, "discord_id": 1})
    db.seed("aliases", {"guild_id": 100, "discord_id": 1,
                        "alias_name": "tester"})
    db.seed("users", {"discord_id": 200})
    db.seed("aliases", {"guild_id": 100, "discord_id": 200,
                        "alias_name": "visitor"})
    ctx = make_ctx()
    ctx.guild.owner = ctx.author  # the owner prunes directly; staff would queue
    ctx.guild.roles.append(FakeRole(555))
    ctx.guild.members.append(
        _member(200, "Visitor", username="visitor", guild=ctx.guild))

    run(call(Admin.alias_group, admin_cog(), ctx, "prune"))

    assert [row["alias_name"] for row in db.rows("aliases")] == ["tester"]
    assert any("not on a team" in text.lower() for text in ctx.texts)


# ------------------------------------- explicit role / member targeting


def test_alias_sync_with_a_role_imports_only_that_roles_members(clean_db):
    db = clean_db
    ctx = make_ctx()
    ctx.message.role_mentions = [FakeRole(555, "Team A")]
    ctx.guild.members.extend([
        _member(200, "Team Player", username="team", guild=ctx.guild,
                role_ids=[555]),
        _member(201, "Visitor", username="visitor", guild=ctx.guild),
    ])

    run(call(Admin.alias_group, admin_cog(), ctx, "sync", args="<@&555>"))

    assert db.rows("aliases") == []
    assert "<@&555>" in ctx.texts[-1]
    _view, interaction = _confirm_sync(ctx)

    aliases = {row["alias_name"] for row in db.rows("aliases")}
    assert aliases == {"team player"}, "the author and the visitor stay out"
    assert any("added 1 alias" in text.lower() and "<@&555>" in text
               for text in interaction.response.texts)


def test_alias_sync_with_a_user_mention_imports_only_that_member(clean_db):
    db = clean_db
    ctx = make_ctx()
    member = _member(200, "Sam", username="sam", guild=ctx.guild)
    ctx.guild.members.append(member)
    ctx.message.mentions = [member]

    run(call(Admin.alias_group, admin_cog(), ctx, "sync", args="<@200>"))

    assert db.rows("aliases") == []
    _view, interaction = _confirm_sync(ctx)

    aliases = {row["alias_name"] for row in db.rows("aliases")}
    assert aliases == {"sam"}
    assert any("added 1 alias" in text.lower()
               for text in interaction.response.texts)


def test_alias_sync_cancel_writes_nothing(clean_db):
    db = clean_db
    ctx = make_ctx()
    member = _member(200, "Sam", username="sam", guild=ctx.guild)
    ctx.guild.members.append(member)
    ctx.message.mentions = [member]

    run(call(Admin.alias_group, admin_cog(), ctx, "sync", args="<@200>"))
    view = ctx.sent_kwargs[-1]["view"]
    interaction = FakeInteraction(user=ctx.author, guild=ctx.guild,
                                  channel=ctx.channel)
    run(view.cancel.callback(interaction))

    assert db.rows("aliases") == []
    assert any("Nothing was added" in text
               for text in interaction.response.texts)


def test_alias_sync_for_a_role_reports_when_everyone_already_has_an_alias(clean_db):
    db = clean_db
    db.seed("users", {"discord_id": 200})
    db.seed("aliases", {"guild_id": 100, "discord_id": 200, "alias_name": "sam"})
    ctx = make_ctx()
    ctx.message.role_mentions = [FakeRole(555, "Team A")]
    ctx.guild.members.append(
        _member(200, "Sam", username="sam", guild=ctx.guild, role_ids=[555]))

    run(call(Admin.alias_group, admin_cog(), ctx, "sync", args="<@&555>"))

    assert any("selection already has an alias" in text for text in ctx.texts)


def test_alias_sync_for_a_role_reports_when_no_member_has_it(clean_db):
    db = clean_db
    ctx = make_ctx()
    ctx.message.role_mentions = [FakeRole(555, "Empty Team")]

    run(call(Admin.alias_group, admin_cog(), ctx, "sync", args="<@&555>"))

    assert db.rows("aliases") == []
    assert any("no server members match" in text.lower() for text in ctx.texts)

def test_alias_prune_with_a_role_removes_only_that_roles_aliases(clean_db):
    """The visitor cleanup path for servers with no team scope configured."""
    db = clean_db
    db.seed("users", {"discord_id": 1})
    db.seed("aliases", {"guild_id": 100, "discord_id": 1, "alias_name": "tester"})
    db.seed("users", {"discord_id": 200})
    db.seed("aliases", {"guild_id": 100, "discord_id": 200, "alias_name": "visitor"})
    db.seed("users", {"discord_id": 201})
    db.seed("aliases", {"guild_id": 100, "discord_id": 201, "alias_name": "player"})
    ctx = make_ctx()
    ctx.guild.owner = ctx.author  # the owner prunes directly; staff would queue
    ctx.message.role_mentions = [FakeRole(777, "Visitors")]
    ctx.guild.members.extend([
        _member(200, "Visitor", username="visitor", guild=ctx.guild,
                role_ids=[777]),
        _member(201, "Player", username="player", guild=ctx.guild),
    ])

    run(call(Admin.alias_group, admin_cog(), ctx, "prune", args="<@&777>"))

    assert {row["alias_name"] for row in db.rows("aliases")} == {"tester", "player"}
    assert any("<@&777>" in text and "Removed 1 alias" in text
               for text in ctx.texts)
