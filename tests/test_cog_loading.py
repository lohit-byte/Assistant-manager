"""Every cog module must be loadable by ``bot/main.py``.

The bot scans ``bot/cogs/*.py`` and calls ``await bot.load_extension("cogs.<file>")``.
discord.py's extension loader requires a module-level ``setup(bot)`` coroutine; a
cog class alone is silently never loaded (``setup_hook`` prints the failure and
keeps running), which is how the absence-channel watcher was first added.
This guards every cog against that class of bug.
"""

import importlib
from pathlib import Path

import pytest

COGS_DIR = Path(__file__).resolve().parents[1] / "bot" / "cogs"
COG_MODULES = sorted(
    path.stem for path in COGS_DIR.glob("*.py")
    if not path.stem.startswith("_")
)


@pytest.mark.parametrize("name", COG_MODULES)
def test_cog_module_exposes_a_setup_entrypoint(name):
    module = importlib.import_module(f"cogs.{name}")

    setup = getattr(module, "setup", None)
    assert callable(setup), (
        f"cogs.{name} has no async setup(bot); bot/main.py can never load it")


def test_the_cog_scan_sees_every_expected_module():
    # One name per file: a rename that skips the loader is caught here too.
    assert "absence" in COG_MODULES
    assert "war" in COG_MODULES
