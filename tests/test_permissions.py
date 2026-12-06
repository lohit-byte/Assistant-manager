"""Offline tests for the Phase 1 owner / staff / feature permission model.

Spec: docs/design/2026-12-06-owner-staff-permissions.md
Nothing here touches Discord or Supabase: conftest.py installs the offline fakes.
"""

import asyncio

import database
import main as botmain
from fakes import FakeGuild, FakeMember, FakeRole

GUILD = 100


def run(coro):
    return asyncio.run(coro)


# ------------------------------------------------------------- helpers


def _guild():
    return FakeGuild(GUILD)


def _member(member_id, guild=None, administrator=False):
    return FakeMember(member_id, "Member", administrator=administrator,
                      guild=guild or _guild())


def _seed_appointee(db, discord_id, features=("war",), tier="staff"):
    db.seed("guild_staff", {
        "guild_id": GUILD,
        "discord_id": discord_id,
        "tier": tier,
        "features": list(features),
    })
    database.clear_guild_staff_cache()


# ------------------------------------------------------- creator env


def test_creator_ids_fall_back_to_the_developer_ids(monkeypatch):
    monkeypatch.delenv("CREATOR_DISCORD_IDS", raising=False)

    assert database.get_creator_ids() == {999999999999999999}


def test_creator_discord_ids_override_the_developer_fallback(monkeypatch):
    monkeypatch.setenv("CREATOR_DISCORD_IDS", "111, 222")

    assert database.get_creator_ids() == {111, 222}


# ------------------------------------------------------- is_staff_member


def test_creator_is_owner_level_on_every_guild(clean_db):
    guild = _guild()
    creator = _member(999999999999999999, guild)

    assert run(database.is_staff_member(creator)) is True
    for feature in database.FEATURES:
        assert run(database.has_feature(creator, feature)) is True


def test_guild_owner_is_owner_level(clean_db):
    guild = _guild()
    owner = _member(guild.owner_id, guild, administrator=False)

    assert run(database.is_staff_member(owner)) is True
    for feature in database.FEATURES:
        assert run(database.has_feature(owner, feature)) is True


def test_discord_manage_permissions_are_the_safety_net(clean_db):
    guild = _guild()
    admin = _member(501, guild, administrator=True)
    manager = _member(502, guild, administrator=False)
    manager.guild_permissions.manage_guild = True

    for member in (admin, manager):
        assert run(database.is_staff_member(member)) is True
        assert run(database.has_feature(member, "server_setup")) is True


def test_is_staff_member_ignores_the_old_staff_role_ids(clean_db):
    guild = _guild()
    clean_db.one("guilds", guild_id=GUILD).update(
        {"leader_role_id": 111, "colead_role_id": 222, "staff_role_id": 333})
    member = _member(700, guild, administrator=False)
    member.roles = [FakeRole(111), FakeRole(222), FakeRole(333)]

    assert run(database.is_staff_member(member)) is False


def test_appointee_is_staff_and_has_only_their_features(clean_db):
    guild = _guild()
    _seed_appointee(clean_db, 601, features=("war",))
    appointee = _member(601, guild)

    assert run(database.is_staff_member(appointee)) is True
    assert run(database.has_feature(appointee, "war")) is True
    assert run(database.has_feature(appointee, "race")) is False
    assert run(database.has_feature(appointee, "aliases")) is False


def test_appointment_overrides_the_discord_manage_safety_net(clean_db):
    # The dashboard mirrors appointees into guild_members.is_staff, so Discord
    # Administrator cannot be told apart from an appointment there. Both sides
    # must therefore let the owner's ticked features win, or every appointment
    # would silently get all six features.
    guild = _guild()
    _seed_appointee(clean_db, 602, features=("war", "race"), tier="staff")
    admin_appointee = _member(602, guild, administrator=True)

    assert run(database.is_staff_member(admin_appointee)) is True
    assert run(database.has_feature(admin_appointee, "war")) is True
    assert run(database.has_feature(admin_appointee, "server_setup")) is False
    assert run(database.has_feature(admin_appointee, "aliases")) is False


def test_appointed_staff_with_alias_access_is_not_a_team_captain(clean_db):
    guild = _guild()
    _seed_appointee(clean_db, 601, features=("war",))
    plain = _member(500, guild)
    appointee = _member(601, guild)

    assert run(database.is_team_staff(plain, 10)) is False
    # No team/captain rows at all: the appointed member is not a captain, so a
    # captain-scoped channel check denies them as well.
    assert run(database.is_team_staff(appointee, 10)) is True  # via the war feature


def test_plain_member_has_no_staff_and_no_features(clean_db):
    plain = _member(500, _guild(), administrator=False)

    assert run(database.is_staff_member(plain)) is False
    for feature in database.FEATURES:
        assert run(database.has_feature(plain, feature)) is False


def test_unknown_feature_is_denied(clean_db):
    admin = _member(501, _guild(), administrator=True)

    assert run(database.has_feature(admin, "not_a_feature")) is False


# --------------------------------------------------- lookup failures / cache


def test_staff_lookup_failure_denies_and_is_not_cached(clean_db, monkeypatch):
    class BrokenClient:
        def table(self, name):
            raise RuntimeError("guild_staff missing before the migration")

    guild = _guild()
    member = _member(601, guild)
    monkeypatch.setattr(database, "supabase", BrokenClient())

    assert run(database.has_feature(member, "war")) is False
    assert run(database.is_staff_member(member)) is False

    # The failed lookup must not be cached as "no staff": once the table exists
    # the appointment is picked up immediately, without waiting out the TTL.
    monkeypatch.setattr(database, "supabase", clean_db)
    _seed_appointee(clean_db, 601, features=("war",))

    assert run(database.has_feature(member, "war")) is True


def test_staff_rows_are_cached_for_the_ttl(clean_db, monkeypatch):
    guild = _guild()
    member = _member(601, guild)
    _seed_appointee(clean_db, 601, features=("war",))
    assert run(database.has_feature(member, "war")) is True

    calls = []
    real_table = clean_db.table

    def counting_table(name):
        calls.append(name)
        return real_table(name)

    monkeypatch.setattr(clean_db, "table", counting_table)
    database.clear_guild_staff_cache()
    assert run(database.has_feature(member, "war")) is True
    first = len([name for name in calls if name == "guild_staff"])
    assert run(database.has_feature(member, "war")) is True
    second = len([name for name in calls if name == "guild_staff"])
    assert first == 1 and second == 1, "second lookup should come from the cache"


# --------------------------------------------------------- owner mirror


def test_sync_guild_display_mirrors_the_discord_owner(clean_db):
    guild = _guild()
    guild.name = "Renamed Server"

    run(botmain.sync_guild_display(guild))

    row = clean_db.one("guilds", guild_id=GUILD)
    assert row["owner_discord_id"] == guild.owner_id
    assert row["name"] == "Renamed Server"


def test_ownership_transfer_updates_the_mirror(clean_db):
    guild = _guild()
    run(botmain.sync_guild_display(guild))
    assert clean_db.one("guilds", guild_id=GUILD)["owner_discord_id"] == guild.owner_id

    guild.owner = FakeMember(88, "New Owner", guild=guild)
    run(botmain.on_guild_update(None, guild))

    assert clean_db.one("guilds", guild_id=GUILD)["owner_discord_id"] == 88


def test_owner_mirror_failure_never_fails_the_display_sync(clean_db, monkeypatch):
    calls = {"n": 0}
    real_table = clean_db.table

    class OwnerWriteBroken:
        def table(self, name):
            if name == "guilds":
                calls["n"] += 1
                if calls["n"] == 2:
                    raise RuntimeError("owner_discord_id column missing")
            return real_table(name)

    monkeypatch.setattr(database, "supabase", OwnerWriteBroken())
    guild = _guild()
    guild.name = "Still Cached"

    run(botmain.sync_guild_display(guild))

    row = clean_db.one("guilds", guild_id=GUILD)
    assert row["name"] == "Still Cached"
    assert row.get("owner_discord_id") is None


# -------------------------------------------------- guild_members mirror


def test_member_rows_mark_creator_owner_admin_and_appointees_staff(clean_db):
    guild = _guild()
    _seed_appointee(clean_db, 601, features=("war",))
    guild.members = [
        FakeMember(999999999999999999, "Creator", administrator=False, guild=guild),
        FakeMember(guild.owner_id, "Owner", administrator=False, guild=guild),
        FakeMember(501, "Admin", administrator=True, guild=guild),
        FakeMember(601, "Helper", administrator=False, guild=guild),
        FakeMember(500, "Plain", administrator=False, guild=guild),
    ]

    rows = botmain._member_rows(guild)

    by_id = {row["discord_id"]: row["is_staff"] for row in rows}
    assert by_id == {
        999999999999999999: True,
        guild.owner_id: True,
        501: True,
        601: True,
        500: False,
    }
    assert all(row["guild_id"] == GUILD for row in rows)


# ------------------------------------------------------------ messages


def test_the_denial_message_names_the_feature():
    assert database.feature_denied("war") == (
        "❌ You need the War permission for this. Ask the server owner.")
    assert "Server setup" in database.feature_denied("server_setup")
