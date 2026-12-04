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


def plan_member_aliases(existing, members):
    """Work out which server members still need an alias row.

    'existing' is the guild's current alias rows ('alias_name' and
    'discord_id'). 'members' is an iterable of dicts with 'discord_id',
    'display_name', 'username' and 'bot' keys.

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
