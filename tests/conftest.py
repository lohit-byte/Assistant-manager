"""Test bootstrap: stub the third-party modules that are not needed offline.

The bot imports ``supabase`` (client) and ``dotenv`` at module import
time.  Neither is exercised by the tests, so they are replaced with tiny
in-memory stubs before the bot modules are imported.
"""

import os
import sys
import types
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "bot"))
sys.path.insert(0, str(ROOT / "tests"))

os.environ.setdefault("DEVELOPER_IDS", "999999999999999999")
os.environ.setdefault("DISCORD_TOKEN", "test-token")
os.environ.setdefault("SUPABASE_URL", "https://test.supabase.co")
os.environ.setdefault("SUPABASE_SECRET_KEY", "test-key")
os.environ.setdefault("DASHBOARD_URL", "https://dashboard.test")

from fakes import FakeDB  # noqa: E402  (test helpers live next to this file)

DB = FakeDB()

_supabase = types.ModuleType("supabase")


class _Client:  # only used as a typing name in database.py
    pass


_supabase.Client = _Client
_supabase.create_client = lambda url, key: DB
sys.modules.setdefault("supabase", _supabase)

_dotenv = types.ModuleType("dotenv")
_dotenv.load_dotenv = lambda *args, **kwargs: None
sys.modules.setdefault("dotenv", _dotenv)


def seed_guild(guild_id=100, **overrides):
    row = {
        "guild_id": guild_id,
        "is_blacklisted": False,
        "premium_status": "premium",
        "premium_ends_at": None,
        "trial_ends_at": "2099-01-01T00:00:00+00:00",
        "max_teams": 10,
        "last_renewal_ping": 0,
    }
    row.update(overrides)
    DB.seed("guilds", row)
    return row


@pytest.fixture(autouse=True)
def clean_db():
    DB.reset()
    seed_guild()
    try:
        import database
        database.clear_guild_staff_cache()
        database.clear_team_captains_cache()
        database._team_cache.clear()
        database._roster_cache.clear()
    except Exception:
        pass
    try:
        import main as botmain
        botmain._display_sigs.clear()
        botmain._member_sigs.clear()
    except Exception:
        pass
    try:
        import cogs.war as war_module
        war_module.clear_ttl_cache()
    except Exception:
        pass
    yield DB
