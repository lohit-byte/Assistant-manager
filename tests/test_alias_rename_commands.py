"""Staff alias commands and management ownership.

Covers requirement 5: staff edits pin aliases as staff-managed, !alias list shows
that ownership, and !alias auto hands aliases back to automatic renaming.

Run with:  python3 -m pytest tests -q
"""

from fakes import FakeMember, FakeRole, call, make_ctx, run
from test_bot import GUILD, admin_cog

from cogs.admin import Admin


def _member(ctx, member_id, display_name, username=None, role_ids=()):
    member = FakeMember(
        member_id, display_name, name=username, guild=ctx.guild,
        administrator=False,
    )
    member.roles = [FakeRole(role_id) for role_id in role_ids]
    ctx.guild.members.append(member)
    return member


def _seed_alias(db, discord_id, name, managed_by="staff"):
    db.seed("users", {"discord_id": discord_id})
    db.seed("aliases", {
        "guild_id": GUILD,
        "discord_id": discord_id,
        "alias_name": name,
        "managed_by": managed_by,
    })


def _embed_text(ctx):
    embed = next(embed for _content, embed in ctx.sent if embed is not None)
    return embed.description or ""


def test_alias_rename_marks_the_alias_staff_managed(clean_db):
    db = clean_db
    _seed_alias(db, 900, "old name", managed_by="auto")
    ctx = make_ctx()

    run(call(Admin.alias_group, admin_cog(), ctx, "rename",
             args='"old name" "new name"'))

    row = db.one("aliases", guild_id=GUILD, alias_name="new name")
    assert row is not None
    assert row["managed_by"] == "staff"
    assert db.one("aliases", guild_id=GUILD, alias_name="old name") is None


def test_alias_add_marks_the_alias_staff_managed(clean_db):
    db = clean_db
    ctx = make_ctx()
    member = _member(ctx, 200, "Sam")
    ctx.message.mentions = [member]

    run(call(Admin.alias_group, admin_cog(), ctx, "add",
             args=f"{member.mention} Sam"))

    row = db.one("aliases", guild_id=GUILD, discord_id=200, alias_name="sam")
    assert row is not None
    assert row["managed_by"] == "staff"


def test_alias_list_marks_staff_managed_aliases(clean_db):
    db = clean_db
    ctx = make_ctx()
    _member(ctx, 201, "Pinned")
    _member(ctx, 202, "Automatic")
    _seed_alias(db, 201, "pinned", managed_by="staff")
    _seed_alias(db, 202, "automatic", managed_by="auto")

    run(call(Admin.alias_group, admin_cog(), ctx, "list"))

    lines = _embed_text(ctx).splitlines()
    pinned = next(line for line in lines if "`pinned`" in line)
    automatic = next(line for line in lines if "`automatic`" in line)
    assert "staff" in pinned.lower()
    assert "staff" not in automatic.lower()


def test_alias_auto_for_user_reverts_to_auto_and_renames_now(clean_db):
    db = clean_db
    ctx = make_ctx()
    member = _member(ctx, 200, "Sam New", username="samnew")
    _seed_alias(db, 200, "old-name", managed_by="staff")
    ctx.message.mentions = [member]

    run(call(Admin.alias_group, admin_cog(), ctx, "auto",
             args=member.mention))

    row = db.one("aliases", guild_id=GUILD, discord_id=200)
    assert row is not None
    assert row["alias_name"] == "sam new"
    assert row["managed_by"] == "auto"
    reply = "\n".join(ctx.texts)
    assert "Renamed 1" in reply
    assert "0 conflict" in reply.lower()


def test_alias_auto_by_alias_name_handles_spaces_and_renames_now(clean_db):
    db = clean_db
    ctx = make_ctx()
    _member(ctx, 200, "New Name", username="newname")
    _seed_alias(db, 200, "old name", managed_by="staff")
    _member(ctx, 201, "Other", username="other")
    _seed_alias(db, 201, "other alias", managed_by="auto")

    run(call(Admin.alias_group, admin_cog(), ctx, "auto", args="old name"))

    target = db.one("aliases", guild_id=GUILD, discord_id=200)
    assert target["alias_name"] == "new name"
    assert target["managed_by"] == "auto"
    untouched = db.one("aliases", guild_id=GUILD, discord_id=201)
    assert untouched["alias_name"] == "other alias"
    assert untouched["managed_by"] == "auto"
    reply = "\n".join(ctx.texts)
    assert "Renamed 1" in reply


def test_alias_auto_all_renames_every_target(clean_db):
    db = clean_db
    ctx = make_ctx()
    _member(ctx, 200, "Sam New", username="samnew")
    _member(ctx, 201, "Ali Two", username="alitwo")
    _seed_alias(db, 200, "sam-old", managed_by="staff")
    _seed_alias(db, 201, "ali-old", managed_by="staff")

    run(call(Admin.alias_group, admin_cog(), ctx, "auto", args="all"))

    sam = db.one("aliases", guild_id=GUILD, discord_id=200)
    ali = db.one("aliases", guild_id=GUILD, discord_id=201)
    assert sam["alias_name"] == "sam new"
    assert sam["managed_by"] == "auto"
    assert ali["alias_name"] == "ali two"
    assert ali["managed_by"] == "auto"
    reply = "\n".join(ctx.texts)
    assert "Renamed 2" in reply


def test_alias_auto_reports_a_conflict_and_keeps_the_old_name(clean_db):
    db = clean_db
    ctx = make_ctx()
    _member(ctx, 200, "Taken", username="taken")
    _member(ctx, 201, "Holder", username="holder")
    _seed_alias(db, 200, "old-name", managed_by="staff")
    _seed_alias(db, 201, "taken", managed_by="staff")
    member = ctx.guild.get_member(200)
    ctx.message.mentions = [member]

    run(call(Admin.alias_group, admin_cog(), ctx, "auto",
             args=member.mention))

    row = db.one("aliases", guild_id=GUILD, discord_id=200)
    assert row["alias_name"] == "old-name"
    assert row["managed_by"] == "auto"
    holder = db.one("aliases", guild_id=GUILD, discord_id=201)
    assert holder["alias_name"] == "taken"
    assert holder["managed_by"] == "staff"
    reply = "\n".join(ctx.texts)
    assert "conflict" in reply.lower()
    assert "Renamed 0" in reply


def test_alias_auto_requires_the_aliases_permission(clean_db):
    db = clean_db
    ctx = make_ctx(administrator=False)
    member = _member(ctx, 200, "Sam New", username="samnew", role_ids=())
    _seed_alias(db, 200, "old-name", managed_by="staff")
    ctx.message.mentions = [member]

    run(call(Admin.alias_group, admin_cog(), ctx, "auto",
             args=member.mention))

    row = db.one("aliases", guild_id=GUILD, discord_id=200)
    assert row["alias_name"] == "old-name"
    assert row["managed_by"] == "staff"
    assert any("Aliases permission" in text for text in ctx.texts)


def test_alias_auto_without_a_known_target_explains_usage(clean_db):
    db = clean_db
    ctx = make_ctx()
    _seed_alias(db, 200, "sam", managed_by="staff")

    run(call(Admin.alias_group, admin_cog(), ctx, "auto", args="missing"))

    assert any("No alias named" in text for text in ctx.texts)
    assert db.one("aliases", guild_id=GUILD, alias_name="sam")["managed_by"] == "staff"

    ctx = make_ctx()
    run(call(Admin.alias_group, admin_cog(), ctx, "auto"))
    assert any("!alias auto" in text for text in ctx.texts)
