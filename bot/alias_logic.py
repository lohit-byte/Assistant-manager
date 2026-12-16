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


def plan_alias_renames(existing, members, player_ids):
    """Plan renames for auto-managed aliases whose Discord name changed.

    Pure (no Discord, no database). 'existing' are the guild's alias rows
    ('alias_name', 'discord_id' and optionally 'managed_by'), 'members' the
    live member rows and 'player_ids' the guild-wide player set.

    Rules:
    * only linked rows with managed_by == 'auto' whose member is present and a
      player are considered; 'staff' rows and name-only rows are left alone;
    * the wanted name is the member's normalised nickname, then username; the
      first candidate that is free wins;
    * names freed by another rename or by a removal in the same pass are
      available, so swaps and chains resolve together;
    * a name that stays in use (another player keeps it, a name-only row owns
      it, or a staff row owns it) is never taken; a player who cannot get any
      candidate keeps the old alias and is reported as a conflict.

    Returns {"rename": [{"discord_id", "old", "new"}], "conflicts":
    [{"discord_id", "display_name"}]}.
    """
    member_by_id = {}
    for member in members or []:
        discord_id = _safe_int(member.get("discord_id"))
        if discord_id is not None and discord_id not in member_by_id:
            member_by_id[discord_id] = member

    players = {_safe_int(member_id) for member_id in player_ids or ()}
    players.discard(None)

    static_names = set()
    agents = []
    for row in existing or []:
        raw_name = (row.get("alias_name") or "").strip()
        name = normalise_alias_name(raw_name)
        discord_id = row.get("discord_id")
        value = _safe_int(discord_id) if discord_id is not None else None
        member = member_by_id.get(value) if value is not None else None
        managed = row.get("managed_by")
        managed = "auto" if managed is None else str(managed).strip().lower()
        if managed != "auto":
            # Staff-managed rows are pinned: automatic passes neither rename nor
            # remove them, so their name stays reserved even if the member left.
            if name:
                static_names.add(name)
            continue
        if member is None or value not in players:
            # A name-only row, or a row this pass removes: a name-only row keeps
            # its name reserved; a removed row frees its name for other players.
            if value is None and name:
                static_names.add(name)
            continue
        if member.get("bot"):
            if name:
                static_names.add(name)
            continue
        candidates = []
        for key in ("display_name", "username"):
            candidate = normalise_alias_name(member.get(key))
            if candidate and candidate not in candidates:
                candidates.append(candidate)
        agents.append({
            "discord_id": value,
            "member": member,
            "old": name,
            "old_stored": raw_name or name,
            "candidates": candidates,
        })

    if not agents:
        return {"rename": [], "conflicts": []}

    # Each agent starts holding its current alias. The loop assigns final names
    # one step at a time; cycles (name swaps) are assigned together.
    owner = {}
    for index, agent in enumerate(agents):
        if agent["old"] and agent["old"] not in owner:
            owner[agent["old"]] = index
    unassigned = set(range(len(agents)))
    assigned_names = set()
    final_name = {}
    conflict_indexes = set()

    def choice(index, candidate):
        """How (or whether) this agent can use 'candidate' right now."""
        if not candidate or candidate in static_names or candidate in assigned_names:
            return None
        holder = owner.get(candidate)
        if holder is None:
            return ("free", candidate)
        if holder == index:
            return ("keep", candidate)
        if holder in unassigned:
            return ("held", holder, candidate)
        return None

    def top_choice(index):
        for candidate in agents[index]["candidates"]:
            picked = choice(index, candidate)
            if picked is not None:
                return picked
        return None

    def keep(index, conflict=False):
        agent = agents[index]
        name = agent["old"]
        owner.pop(name, None)
        if name:
            assigned_names.add(name)
        unassigned.discard(index)
        final_name[index] = name
        if conflict:
            conflict_indexes.add(index)

    while unassigned:
        progressed = False
        # Rows whose best usable name is their own current alias stay put; rows
        # with no usable candidate also keep the old alias and report a conflict.
        for index in sorted(unassigned):
            picked = top_choice(index)
            if picked is None:
                keep(index, conflict=True)
                progressed = True
            elif picked[0] == "keep":
                keep(index)
                progressed = True
        if progressed:
            continue

        # A name that is free right now can be taken. If several rows want the
        # same free name the lowest existing row wins; the others recompute.
        picked_free = None
        for index in sorted(unassigned):
            picked = top_choice(index)
            if picked is not None and picked[0] == "free":
                picked_free = (index, picked[1])
                break
        if picked_free is not None:
            index, name = picked_free
            agent = agents[index]
            owner.pop(agent["old"], None)
            unassigned.discard(index)
            assigned_names.add(name)
            final_name[index] = name
            continue

        # Every remaining row wants another remaining row's current name.
        # Follow those pointers to a cycle; the cycle is a safe simultaneous
        # rename (a two-player swap is the smallest case).
        pointer, held_names = {}, {}
        for index in unassigned:
            picked = top_choice(index)
            if picked is not None and picked[0] == "held":
                pointer[index] = picked[1]
                held_names[index] = picked[2]
        cycle = _find_rename_cycle(pointer)
        if not cycle:
            # Defensive: never leave rows in limbo; keep old names unchanged.
            for index in sorted(unassigned):
                keep(index, conflict=True)
            break
        cycle_targets = {index: held_names[index] for index in cycle}
        for index in cycle:
            owner.pop(agents[index]["old"], None)
        for index in cycle:
            name = cycle_targets[index]
            assigned_names.add(name)
            final_name[index] = name
            unassigned.discard(index)

    renames = []
    for index in sorted(final_name):
        agent = agents[index]
        final = final_name[index]
        if final and final != agent["old"]:
            renames.append({
                "discord_id": agent["discord_id"],
                "old": agent["old_stored"],
                "new": final,
            })
    conflicts = []
    for index in sorted(conflict_indexes):
        agent = agents[index]
        member = agent["member"]
        conflicts.append({
            "discord_id": agent["discord_id"],
            "display_name": (normalise_alias_name(member.get("display_name"))
                             or str(agent["discord_id"])),
        })
    return {"rename": renames, "conflicts": conflicts}


def _find_rename_cycle(pointer):
    """Return one directed cycle (list of nodes) in a functional graph."""
    done = set()
    for start in sorted(pointer):
        if start in done:
            continue
        path, seen = [], {}
        node = start
        while node in pointer and node not in done and node not in seen:
            seen[node] = len(path)
            path.append(node)
            node = pointer[node]
        if node in seen:
            return path[seen[node]:]
        done.update(path)
    return []


def plan_alias_reconcile(existing, members, player_ids):
    """Plan the automatic alias pass: add players, remove non-players, rename.

    'existing' is the guild's alias rows, 'members' the live member rows and
    'player_ids' the guild-wide player set (a member who holds *any* team's
    role, sits on any roster or is any team's captain is a player). A player
    with another team's role is therefore never removed when one team checks
    its own members.

    Rules, matching the manual '!alias prune' policy:
    * add an alias for every player who has none (nickname, then username);
    * remove a linked alias when its member left the server or is not a player
      in any team of this guild;
    * leave name-only rows alone: they cannot be verified against Discord;
    * rename an auto-managed linked alias when the member's Discord name
      changed;
    * leave staff-managed rows completely alone: they are neither renamed nor
      removed, and their name stays reserved, until staff run !alias auto.

    Returns {"add": [...], "remove": [...], "rename": [...], "conflicts": [...]}.
    The caller applies the rows; nothing is written here.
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
        managed = row.get("managed_by")
        managed = "auto" if managed is None else str(managed).strip().lower()
        if managed != "auto":
            # Staff pinned this alias; only staff can remove or hand it back.
            kept.append(row)
            continue
        if value not in present or value not in players:
            remove.append({
                "discord_id": value,
                "alias_name": (row.get("alias_name") or "").strip(),
            })
        else:
            kept.append(row)

    # Renames run first: their target names are reserved before new players are
    # given names, and an existing player's new name wins over a newcomer's
    # nickname. Freed old names (and removed rows' names) become add candidates.
    rename_plan = plan_alias_renames(existing, members, player_ids)
    renames = rename_plan["rename"]
    rename_by_key = {}
    for entry in renames:
        key = (int(entry["discord_id"]),
               normalise_alias_name(entry["old"]))
        rename_by_key[key] = entry["new"]
    kept_after_renames = []
    for row in kept:
        value = _safe_int(row.get("discord_id"))
        key = (value, normalise_alias_name(row.get("alias_name")))
        new_name = rename_by_key.get(key) if value is not None else None
        if new_name is not None:
            kept_after_renames.append({**row, "alias_name": new_name})
        else:
            kept_after_renames.append(row)

    # Names freed by a removal or rename are available in the same pass.
    add, add_conflicts = plan_member_aliases(
        kept_after_renames, members, players)
    return {
        "add": add,
        "remove": remove,
        "rename": renames,
        "conflicts": rename_plan["conflicts"] + add_conflicts,
    }
