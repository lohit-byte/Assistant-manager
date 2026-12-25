"""Stale-server reconciliation rules.

A server row and its dashboard membership rows are created from the bot's own
guild list, so the bot is the only authority on whether a server still exists.
When the bot is removed (or the server is deleted) while the process is not
running, that server's rows freeze and the dashboard keeps a dead server in the
database. This module decides what to drop; the database calls live in
'database.prune_absent_guilds'.

Pure (no Discord, no Supabase) so the policy is unit tested.
"""


def _guild_id(row):
    try:
        return int(row.get("guild_id"))
    except (TypeError, ValueError):
        return None


def plan_absent_guilds(rows, present_ids):
    """Split stored servers into (members_to_purge, rows_to_delete).

    Every server the bot is no longer in loses its 'guild_members' rows: those
    rows are derived access data and a stale staff row would otherwise keep RLS
    write access for a server that removed the bot.

    The server row itself is deleted too, except for a currently premium or
    blacklisted server: those keep their row so history and the block survive
    a re-add. Trial consumption is tracked in guild_trials/owner_trials, so a
    deleted free row still cannot start a second trial. Payment history is
    unaffected: orders are not owned by 'guilds'.
    """
    present = {int(guild_id) for guild_id in present_ids}
    purge, delete = [], []
    for row in rows or []:
        guild_id = _guild_id(row)
        if guild_id is None or guild_id in present:
            continue
        purge.append(guild_id)
        status = (row.get("premium_status") or "").strip().lower()
        if status != "premium" and not bool(row.get("is_blacklisted")):
            delete.append(guild_id)
    return purge, delete
