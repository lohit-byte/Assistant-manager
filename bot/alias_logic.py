"""Pure helpers for importing Discord server members as war aliases.

War tracking keys every count off the 'aliases' table, so a server that has
never filled that table has nothing to chase. Importing the member list once is
the difference between 'add 400 aliases by hand' and 'run one command'.

This module is pure (no Discord, no Supabase) so the name rules are unit
tested: the database write lives in 'database.sync_member_aliases'.
"""

MAX_ALIAS_NAME = 50

# Zero-width/invisible characters that Discord lets people hide in nicknames.
_INVISIBLE = dict.fromkeys(map(ord, "\u200b\u200c\u200d\u2060\ufeff"), None)


def normalise_alias_name(value) -> str:
    """Lower-case, collapse whitespace and drop invisible characters."""
    if value is None:
        return ""
    text = str(value).translate(_INVISIBLE)
    text = " ".join(text.split())
    text = text.strip().strip(".,;:!?'\"")
    text = " ".join(text.split())
    return text[:MAX_ALIAS_NAME].strip().lower()


def player_member_ids(members, role_ids=(), roster_ids=(), captain_ids=()):
    """Discord ids of the members who are war players.

    A player is a member who holds one of the server's configured team roles,
    sits on a team roster, or is a team captain. Everyone else (visitors,
    staff-only accounts, allies) is deliberately left out: an alias row is
    what puts a Discord account on war lists and makes it pingable, so only
    real players may get one.

    Pure so the rule is unit tested; the role/roster rows come from
    'database.get_team_member_scope'.
    """
    wanted_roles = {int(role_id) for role_id in role_ids or ()}
    wanted_rosters = {int(member_id) for member_id in roster_ids or ()}
    wanted_captains = {int(member_id) for member_id in captain_ids or ()}
    ids = set()
    for member in members or []:
        discord_id = member.get("discord_id")
        if discord_id is None:
            continue
        try:
            discord_id = int(discord_id)
        except (TypeError, ValueError):
            continue
        if discord_id in wanted_rosters or discord_id in wanted_captains:
            ids.add(discord_id)
            continue
        if any(
            _safe_int(role_id) in wanted_roles
            for role_id in member.get("role_ids") or []
        ):
            ids.add(discord_id)
    return ids


def _safe_int(value):
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def plan_member_aliases(existing, members, player_ids=None):
    """Work out which server members still need an alias row.

    'existing' is the guild's current alias rows ('alias_name' and
    'discord_id'). 'members' is an iterable of dicts with 'discord_id',
    'display_name', 'username' and 'bot' keys.

    'player_ids' narrows the import to the members who are actually war
    players (see 'player_member_ids'). When it is None every member is
    eligible, which is the legacy behaviour for a server with no teams.

    Returns (rows, conflicts):
    * rows - {"discord_id": int, "alias_name": str} to insert.
    * conflicts - members whose every candidate name is taken by a
      different player, so staff has to pick the name themselves.

    A member who already owns any alias is skipped: aliases are the player
    identity, and a second row per player would double them on war lists.
    The first free name wins, in the order the server shows it: nickname,
    then the Discord username.
    """
    taken_names = set()
    aliased_ids = set()
    for row in existing or []:
        name = normalise_alias_name(row.get("alias_name"))
        if name:
            taken_names.add(name)
        discord_id = row.get("discord_id")
        if discord_id is not None:
            aliased_ids.add(str(discord_id))

    players = None
    if player_ids is not None:
        players = {_safe_int(member_id) for member_id in player_ids}

    rows, conflicts = [], []
    seen_ids = set()
    for member in members or []:
        discord_id = member.get("discord_id")
        if discord_id is None:
            continue
        key = str(discord_id)
        if key in seen_ids or key in aliased_ids:
            continue
        seen_ids.add(key)
        if member.get("bot"):
            continue
        if players is not None and _safe_int(discord_id) not in players:
            continue

        chosen = ""
        for candidate in (member.get("display_name"), member.get("username")):
            name = normalise_alias_name(candidate)
            if name and name not in taken_names:
                chosen = name
                break

        if not chosen:
            conflicts.append({
                "discord_id": int(discord_id),
                "display_name": normalise_alias_name(member.get("display_name")) or key,
            })
            continue

        taken_names.add(chosen)
        rows.append({"discord_id": int(discord_id), "alias_name": chosen})

    return rows, conflicts

def scope_has_players(role_ids=(), roster_ids=(), captain_ids=()):
    """True when the server has any configured signal for who a player is.

    A server with no team roles, rosters or captains is on the legacy
    single-team setup (or has no teams): an automatic pass must stay out of it,
    because "nobody matches" there means "nothing to compare against", not
    "everyone left".
    """
    return bool(role_ids or roster_ids or captain_ids)


def plan_alias_reconcile(existing, members, player_ids):
    """Plan the automatic alias pass: add players, remove non-players.

    'existing' is the guild's alias rows, 'members' the live member rows and
    'player_ids' the guild-wide player set (a member who holds *any* team's
    role, sits on any roster or is any team's captain is a player). A player
    with another team's role is therefore never removed when one team checks
    its own members.

    Rules, matching the manual '!alias prune' policy:
    * add an alias for every player who has none (nickname, then username);
    * remove a linked alias when its member left the server or is not a player
      in any team of this guild;
    * leave name-only rows alone: they cannot be verified against Discord.

    Returns {"add": [...], "remove": [...], "conflicts": [...]}. The caller
    applies the rows; nothing is written here.
    """
    present = set()
    for member in members or []:
        discord_id = _safe_int(member.get("discord_id"))
        if discord_id is not None:
            present.add(discord_id)
    players = {_safe_int(member_id) for member_id in player_ids or ()}
    players.discard(None)

    remove = []
    kept = []
    for row in existing or []:
        discord_id = row.get("discord_id")
        if discord_id is None:
            kept.append(row)
            continue
        value = _safe_int(discord_id)
        if value is None:
            kept.append(row)
            continue
        if value not in present or value not in players:
            remove.append({
                "discord_id": value,
                "alias_name": (row.get("alias_name") or "").strip(),
            })
        else:
            kept.append(row)

    # Names freed by a removal are available in the same pass.
    add, conflicts = plan_member_aliases(kept, members, players)
    return {"add": add, "remove": remove, "conflicts": conflicts}
