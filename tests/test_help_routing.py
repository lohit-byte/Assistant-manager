"""Every command group's help token opens its own help page.

The pages live in cogs/help.py; this guards the routing so a command never
falls back to a usage string when asked for help.
"""

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bot"))

from cogs.absence import AbsenceWatcher  # noqa: E402
from cogs.admin import Admin  # noqa: E402
from cogs.island import ProgressiveIslands  # noqa: E402
from cogs.maze import MazeTracker  # noqa: E402
from cogs.race import RaceTracker  # noqa: E402
from cogs.team import Teams  # noqa: E402
from cogs.war import WarTracker  # noqa: E402
from fakes import FakeBot, call, make_ctx, run  # noqa: E402

CASES = [
    (WarTracker, "war_group", "War"),
    (MazeTracker, "maze_group", "Maze"),
    (RaceTracker, "race_group", "Race"),
    (Teams, "team_group", "Teams"),
    (Admin, "alias_group", "Aliases"),
    (WarTracker, "warning_group", "Warnings"),
    (Admin, "ids_command", "IDs"),
    (Admin, "roles_command", "IDs"),
    (AbsenceWatcher, "absence_group", "Absence"),
    (ProgressiveIslands, "island", "Islands"),
]


@pytest.mark.parametrize("cog_cls,method,title_word", CASES)
def test_help_token_opens_the_command_page(clean_db, cog_cls, method, title_word):
    ctx = make_ctx(guild_id=100, channel_id=10, administrator=True)
    args = () if method in ("ids_command", "roles_command") else ("help",)
    kwargs = {"query": "help"} if method in ("ids_command", "roles_command") else {}
    run(call(getattr(cog_cls, method), cog_cls(FakeBot()), ctx, *args, **kwargs))

    assert ctx.sent, f"{cog_cls.__name__} sent nothing"
    embed = ctx.sent[0][1]
    assert embed is not None, f"{cog_cls.__name__} replied with text: {ctx.texts}"
    assert title_word in embed.title
    assert "Usage:" not in (embed.description or "")