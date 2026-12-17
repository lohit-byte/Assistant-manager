"""Tenant-isolation regressions for the war cog (two teams / two servers).

The bot uses the Supabase service role, which bypasses RLS: every filter in our
own queries is the only thing keeping one server's (or one team's) data out of
another's. These tests pin that down so a future edit cannot quietly drop the
``guild_id`` filter, let an absence leak across teams, or let a captain write
counts for a player on another team.
"""

import glob
import re
from datetime import datetime, timezone, timedelta
from pathlib import Path

import database
from absence_logic import is_active
from cogs.absence import AbsenceWatcher
from cogs.war import get_war
from fakes import FakeBot, FakeCtx, FakeGuild, FakeMember, FakeChannel, FakeRole, run

from test_bot import CHANNEL, GUILD, seed_alias, seed_war, war_cog

ROOT = Path(__file__).resolve().parents[1]
OTHER_GUILD = 200


def _current_range(name="sam", days=2):
    """A period that is running now, so the absence is active whatever the date."""
    today = datetime.now(timezone.utc).date()
    end = today + timedelta(days=days)
    return f"{name} {today.day} {today.strftime('%b')} - {end.day} {end.strftime('%b')}"


def _active_war(db, channel_id, guild_id=GUILD, **overrides):
    row = {
        "channel_id": channel_id,
        "guild_id": guild_id,
        "war_start": (datetime.now(timezone.utc) - timedelta(hours=37)).isoformat(),
        "phase": "attack",
        "missing_list": [],
        "absent_list": [],
        "attack_counts": {},
        "missing_excluded": [],
        "is_active": True,
    }
    row.update(overrides)
    db.seed("wars", row)
    return row


# --------------------------------------------------------------- static scan


def test_wars_writes_are_guild_scoped():
    """No raw ``wars`` update/delete may filter on channel_id alone."""
    offenders = []
    for path in glob.glob(str(ROOT / "bot" / "**" / "*.py"), recursive=True):
        source = Path(path).read_text(encoding="utf-8")
        for match in re.finditer(r'table\("wars"\)\s*\.\s*(update|delete)\(', source):
            statement = source[match.start(): match.start() + 900].split(".execute")[0]
            if "guild_id" not in statement:
                line = source.count("\n", 0, match.start()) + 1
                offenders.append(f"{path}:{line}")
    assert not offenders, offenders


# ---------------------------------------------------------------- two teams


def _two_teams(db):
    db.seed("teams", {"id": 1, "guild_id": GUILD, "name": "Alpha",
                      "war_channel_id": CHANNEL})
    db.seed("teams", {"id": 2, "guild_id": GUILD, "name": "Bravo",
                      "war_channel_id": CHANNEL + 1})
    db.seed("team_players", {"team_id": 1, "discord_id": 500})
    db.seed("team_players", {"team_id": 2, "discord_id": 600})
    seed_alias(db, 500, "sam")
    seed_alias(db, 600, "bob")


def test_absence_only_applies_to_the_players_own_team(clean_db):
    db = clean_db
    _two_teams(db)
    _active_war(db, CHANNEL, missing_list=[{"name": "sam"}, {"name": "bob"}])
    _active_war(db, CHANNEL + 1, missing_list=[{"name": "bob"}])

    run(AbsenceWatcher(FakeBot())._apply_post(
        GUILD, _current_range("sam"), 1234))

    war_a = db.one("wars", channel_id=CHANNEL)
    war_b = db.one("wars", channel_id=CHANNEL + 1)
    assert [entry.get("id") for entry in war_a["absent_list"]] == [500]
    assert war_b["absent_list"] == []
    assert war_b["missing_list"] == [{"name": "bob"}]


def test_absence_applies_when_the_team_has_no_roster(clean_db):
    """An unconfigured roster is not "the player is on no team".

    The live setup can have team war channels and an active war before anyone
    has run ``!team add``; the attendance sheet and the missing-list reconcile
    both fall back to every alias then, so the absence must not be dropped with
    a "no active war" reply.
    """
    db = clean_db
    db.seed("teams", {"id": 1, "guild_id": GUILD, "name": "Alpha",
                      "war_channel_id": CHANNEL})
    seed_alias(db, 500, "sam")
    _active_war(db, CHANNEL, missing_list=[{"name": "sam", "id": 500}])

    result = run(AbsenceWatcher(FakeBot())._apply_post(
        GUILD, _current_range(), 1234))

    war = db.one("wars", channel_id=CHANNEL)
    assert [entry.get("id") for entry in war["absent_list"]] == [500]
    assert war["missing_list"] == []
    assert result["wars"] == 1


def test_absence_uses_the_team_role_when_rosters_are_empty(clean_db):
    """With no rosters configured, the team role still picks the right war."""
    db = clean_db
    db.seed("teams", {"id": 1, "guild_id": GUILD, "name": "Alpha",
                      "war_channel_id": CHANNEL, "team_role_id": 900})
    db.seed("teams", {"id": 2, "guild_id": GUILD, "name": "Bravo",
                      "war_channel_id": CHANNEL + 1, "team_role_id": 901})
    seed_alias(db, 500, "sam")
    _active_war(db, CHANNEL)
    _active_war(db, CHANNEL + 1)
    guild = FakeGuild(GUILD, me=FakeMember(999, "Bot", administrator=False))
    member = FakeMember(500, "Sam", administrator=False, guild=guild)
    member.roles = [FakeRole(900)]
    guild.members.append(member)

    run(AbsenceWatcher(FakeBot())._apply_post(
        GUILD, _current_range("sam"), 1234, guild=guild))

    assert [entry.get("id")
            for entry in db.one("wars", channel_id=CHANNEL)["absent_list"]] == [500]
    assert db.one("wars", channel_id=CHANNEL + 1)["absent_list"] == []


def test_absence_does_not_touch_a_manual_channel_of_the_same_guild(clean_db):
    """A multi-team guild with an unlinked channel gets no auto absences."""
    db = clean_db
    db.seed("teams", {"id": 1, "guild_id": GUILD, "name": "Alpha",
                      "war_channel_id": CHANNEL})
    db.seed("team_players", {"team_id": 1, "discord_id": 500})
    seed_alias(db, 500, "sam")
    _active_war(db, CHANNEL)
    _active_war(db, 999)

    run(AbsenceWatcher(FakeBot())._apply_post(
        GUILD, _current_range("sam"), 1234))

    assert db.one("wars", channel_id=CHANNEL)["absent_list"]
    assert db.one("wars", channel_id=999)["absent_list"] == []


def test_war_attacks_rejects_a_player_from_another_team(clean_db):
    db = clean_db
    _two_teams(db)
    seed_war(db, missing_list=[], attack_counts={})
    guild = FakeGuild(GUILD, me=FakeMember(999, "Bot", administrator=False))
    channel = guild.add_channel(FakeChannel(CHANNEL, guild=guild))
    staff = FakeMember(1, "Staff", administrator=True, guild=guild)
    guild.members.append(staff)
    ctx = FakeCtx(guild=guild, channel=channel, author=staff)

    run(war_cog().war_attacks(ctx, "bob 4"))

    assert any("isn't on" in text for text in ctx.texts)
    assert db.one("wars", channel_id=CHANNEL)["attack_counts"] == {}


# --------------------------------------------------------------- two guilds


def test_scrub_war_player_cannot_edit_another_guilds_war(clean_db):
    db = clean_db
    seed_war(db)
    seed_alias(db, 500, "sam")

    database.scrub_war_player(OTHER_GUILD, CHANNEL, 500)

    row = db.one("wars", channel_id=CHANNEL)
    assert row["missing_list"] == [{"name": "sam"}, {"name": "bob"}]
    assert row["absent_list"] == []


def test_get_war_ignores_a_row_from_another_guild(clean_db):
    seed_war(clean_db)

    assert run(get_war(CHANNEL, OTHER_GUILD)) is None
    assert run(get_war(CHANNEL, GUILD)) is not None


def test_start_timer_refuses_to_overwrite_another_guilds_war(clean_db):
    db = clean_db
    _active_war(db, CHANNEL, guild_id=OTHER_GUILD)
    guild = FakeGuild(GUILD, me=FakeMember(999, "Bot", administrator=False))
    channel = guild.add_channel(FakeChannel(CHANNEL, guild=guild))
    staff = FakeMember(1, "Staff", administrator=True, guild=guild)
    guild.members.append(staff)
    ctx = FakeCtx(guild=guild, channel=channel, author=staff)

    run(war_cog().start_timer(ctx, "defence", "20h"))

    assert any("another server" in text for text in ctx.texts)
    assert db.one("wars", channel_id=CHANNEL)["guild_id"] == OTHER_GUILD


def test_drop_foreign_entries_removes_other_teams_absences():
    from cogs.war import drop_foreign_entries

    entries = [
        {"name": "sam", "id": 500},
        {"name": "outsider", "id": 600},
        {"name": "manual"},
        "legacy",
    ]

    assert drop_foreign_entries(entries, {500}) == [
        {"name": "sam", "id": 500},
        {"name": "manual"},
        "legacy",
    ]


def test_legacy_war_row_without_guild_is_adopted_on_write(clean_db):
    """A pre-guild-scoping row (guild_id NULL) must not be frozen by the filter."""
    from cogs.war import update_war

    db = clean_db
    _active_war(db, CHANNEL, guild_id=None, missing_list=[{"name": "sam"}])

    run(update_war(CHANNEL, GUILD, {"missing_list": []}))

    row = db.one("wars", channel_id=CHANNEL)
    assert row["missing_list"] == []
    assert row["guild_id"] == GUILD
