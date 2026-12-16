"""Guild removal must do the cleanup in one handler.

A second @bot.event on_guild_remove used to overwrite the first, leaving member
rows and guild data until the slow sweep. This test pins the visible effects.
"""

import types

import main as botmain
from fakes import run


def test_on_guild_remove_clears_members_alias_state_and_reconciles(monkeypatch):
    guild_id = 424242
    guild = types.SimpleNamespace(id=guild_id)
    calls = {"members": [], "reconcile": 0}

    def fake_replace(gid, rows):
        calls["members"].append((gid, list(rows)))

    async def fake_reconcile():
        calls["reconcile"] += 1

    class DummyTask:
        def __init__(self):
            self.cancelled = False

        def cancel(self):
            self.cancelled = True

    task = DummyTask()
    monkeypatch.setattr(botmain, "replace_guild_members", fake_replace)
    monkeypatch.setattr(botmain, "reconcile_guild_rows", fake_reconcile)
    monkeypatch.setitem(botmain._alias_tasks, guild_id, task)
    monkeypatch.setitem(botmain._alias_locks, guild_id, object())
    monkeypatch.setitem(botmain._alias_notices, guild_id, ["queued"])
    monkeypatch.setitem(botmain._alias_skip_log, guild_id, {"note": "x"})
    monkeypatch.setitem(botmain._member_sigs, guild_id, ("signature",))

    run(botmain.on_guild_remove(guild))

    assert calls["members"] == [(guild_id, [])]
    assert calls["reconcile"] == 1
    assert task.cancelled
    assert guild_id not in botmain._alias_tasks
    assert guild_id not in botmain._alias_locks
    assert guild_id not in botmain._alias_notices
    assert guild_id not in botmain._alias_skip_log
    assert guild_id not in botmain._member_sigs
