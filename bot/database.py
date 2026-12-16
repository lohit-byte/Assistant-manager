import asyncio
import os
import time
from datetime import datetime, timezone
from supabase import create_client, Client
from dotenv import load_dotenv

from alias_logic import (
    plan_alias_reconcile,
    plan_member_aliases,
    player_member_ids,
    scope_has_players,
)
from guild_maintenance import plan_absent_guilds

root_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
env_path = os.path.join(root_dir, '.env')
load_dotenv(dotenv_path=env_path)

SUPABASE_URL = os.getenv("SUPABASE_URL")
SUPABASE_KEY = os.getenv("SUPABASE_SECRET_KEY")

if not SUPABASE_URL or not SUPABASE_KEY:
    raise RuntimeError("Missing SUPABASE_URL or SUPABASE_SECRET_KEY in environment variables.")

supabase: Client = create_client(SUPABASE_URL.strip().rstrip('/'), SUPABASE_KEY.strip())


def _parse_timestamp(value) -> datetime:
    """Parse a Supabase timestamptz into an aware UTC datetime (None if invalid)."""
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def ensure_user(discord_id: int) -> None:
    """Create the users row a player needs before aliases/warnings can reference them.

    ``aliases.discord_id`` and ``warnings.discord_id`` are foreign keys into
    ``users``; without this row those inserts fail with a constraint error.
    """
    supabase.table("users").upsert(
        {"discord_id": discord_id},
        on_conflict="discord_id",
        ignore_duplicates=True,
    ).execute()


def get_or_create_guild(guild_id: int) -> dict:
    res = supabase.table("guilds").select("*").eq("guild_id", guild_id).execute()
    if res.data:
        return res.data[0]
    
    supabase.table("guilds").upsert(
        {"guild_id": guild_id, "premium_status": "trial"},
        on_conflict="guild_id",
        ignore_duplicates=True,
    ).execute()
    
    return supabase.table("guilds").select("*").eq("guild_id", guild_id).execute().data[0]

def check_premium_status(guild_id: int) -> bool:
    guild = get_or_create_guild(guild_id)
    if guild.get("is_blacklisted"):
        return False

    status = guild.get("premium_status")
    now = datetime.now(timezone.utc)

    if status == "premium":
        ends = guild.get("premium_ends_at")
        if not ends:
            return True  # Manual premium with no expiry
        end_date = _parse_timestamp(ends)
        return bool(end_date and end_date > now)

    if status == "trial":
        end_date = _parse_timestamp(guild.get("trial_ends_at"))
        return bool(end_date and end_date > now)

    return False


def replace_guild_members(guild_id: int, rows: list[dict]) -> None:
    """Mirror one guild's Discord membership into ``guild_members``.

    ``rows`` are ``{"discord_id": int, "is_staff": bool}`` pairs built by the bot
    from its Discord cache. The database does the upsert-and-prune in one
    ``mla_sync_guild_members`` RPC (see shared/migrations/2026-11-17-tenant-rls.sql),
    so a member who left loses dashboard access on the next sync. Called with the
    service role; the browser can never write this table.
    """
    payload = [
        {"discord_id": int(row["discord_id"]), "is_staff": bool(row.get("is_staff"))}
        for row in rows
        if row.get("discord_id") is not None
    ]
    supabase.rpc(
        "mla_sync_guild_members",
        {"p_guild_id": int(guild_id), "p_rows": payload},
    ).execute()

def prune_absent_guilds(present_ids) -> dict:
    """Drop data for servers the bot is no longer in.

    'present_ids' is the live Discord guild id set. Membership rows are purged
    for every absent server; the server row itself is deleted unless it is
    currently premium (see 'guild_maintenance.plan_absent_guilds'). Called by the
    bot on startup, after every guild removal, and on a slow periodic loop, so a
    server that disappears while the bot is offline is still cleaned up.

    Returns {"members_purged": [ids], "guilds_removed": [ids]}.
    """
    res = supabase.table("guilds").select(
        "guild_id, premium_status").execute()
    purge, delete = plan_absent_guilds(res.data or [], present_ids)
    for guild_id in purge:
        try:
            supabase.table("guild_members").delete().eq(
                "guild_id", guild_id).execute()
        except Exception as e:
            print(f"Could not purge members of stale guild {guild_id}: {e}")
    removed = []
    for guild_id in delete:
        try:
            supabase.table("guilds").delete().eq(
                "guild_id", guild_id).execute()
            removed.append(guild_id)
        except Exception as e:
            print(f"Could not remove stale guild {guild_id}: {e}")
    return {"members_purged": purge, "guilds_removed": removed}


def set_guild_display(guild_id: int, name: str | None, icon: str | None,
                      owner_discord_id: int | None = None) -> None:
    """Cache the Discord server name/icon and mirror its owner id.

    The dashboard cannot refresh Discord OAuth provider tokens (Supabase does not), so it
    renders the server picker from these columns instead of /users/@me/guilds. Best effort:
    a failed write must not take the bot down, and the next pass retries. The owner mirror
    is a separate write, so a database that predates guilds.owner_discord_id still gets the
    display columns and never fails the sync.
    """
    try:
        supabase.table("guilds").update({"name": name, "icon": icon}).eq(
            "guild_id", int(guild_id)
        ).execute()
    except Exception as exc:
        print(f"Could not cache the display name for guild {guild_id}: {exc!r}")
    if owner_discord_id is None:
        return
    try:
        supabase.table("guilds").update(
            {"owner_discord_id": int(owner_discord_id)}
        ).eq("guild_id", int(guild_id)).execute()
    except Exception as exc:
        print(f"Could not mirror the owner id for guild {guild_id}: {exc!r}")


# ---------------------------------------------------------------------------
# Permissions: creator / owner / appointed server staff (Phase 1 of the approved
# owner/staff/team model: docs/design/2026-12-06-owner-staff-permissions.md).
#
# Truth for staff and features is Discord + the guild_staff table:
#   * creator  - Discord ids in CREATOR_DISCORD_IDS (falls back to DEVELOPER_IDS /
#                DEVELOPER_ID). Owner-level everywhere they are a member.
#   * owner    - the Discord server owner (guild.owner_id).
#   * staff    - a guild_staff row appointed by the owner or creator, with feature checkboxes.
#   * safety net - Discord Administrator / Manage Server count as staff unless appointed
#                  (then the ticked features win).
# The old leader/co-lead/staff role-id model is gone: role ids are never read.
# ---------------------------------------------------------------------------

# The feature checkboxes a server owner can grant in server setup.
FEATURES = ("war", "race", "maze", "aliases", "teams", "server_setup")
FEATURE_LABELS = {
    "war": "War",
    "race": "Race",
    "maze": "Maze",
    "aliases": "Aliases",
    "teams": "Teams",
    "server_setup": "Server setup",
}


def feature_denied(feature: str) -> str:
    """The one denial message every feature-gated command sends."""
    label = FEATURE_LABELS.get(str(feature or "").strip().lower(), "staff")
    return f"❌ You need the {label} permission for this. Ask the server owner."


def _id_set(*names: str) -> set[int]:
    """Parse one or more comma-separated Discord-id env vars into a set."""
    ids: set[int] = set()
    for name in names:
        for part in (os.getenv(name) or "").replace(" ", "").split(","):
            if part.isdigit():
                ids.add(int(part))
    return ids


def get_creator_ids() -> set[int]:
    """The creator tier: server-side CREATOR_DISCORD_IDS, else the developer ids.

    Read on every call so a deployment can change the allowlist without a code
    change (and so tests can exercise both paths). Empty means nobody.
    """
    ids = _id_set("CREATOR_DISCORD_IDS")
    if not ids:
        ids = _id_set("DEVELOPER_IDS", "DEVELOPER_ID")
    return ids


def _is_owner(m) -> bool:
    guild = getattr(m, "guild", None)
    if guild is None:
        return False
    owner_id = getattr(guild, "owner_id", None)
    if owner_id is None:
        owner_id = getattr(getattr(guild, "owner", None), "id", None)
    try:
        return owner_id is not None and int(owner_id) == int(m.id)
    except (TypeError, ValueError):
        return False


def _has_discord_manage(m) -> bool:
    permissions = getattr(m, "guild_permissions", None)
    return bool(permissions and (permissions.administrator or permissions.manage_guild))


_guild_staff_cache = {}
STAFF_CACHE_SECONDS = 60


def clear_guild_staff_cache() -> None:
    _guild_staff_cache.clear()


def get_guild_staff_rows(guild_id: int) -> list[dict]:
    """The appointed staff rows of one guild, cached for ~60 seconds.

    Fails open to deny: an error (network, or the guild_staff table missing before
    the migration) logs and returns no rows. A failed lookup is never cached as
    "no staff" for the next minute, so a first appointment is picked up at once.
    """
    now = time.time()
    cached = _guild_staff_cache.get(guild_id)
    if cached and now - cached[0] < STAFF_CACHE_SECONDS:
        return cached[1]
    try:
        res = supabase.table("guild_staff").select(
            "discord_id, tier, features").eq("guild_id", guild_id).execute()
    except Exception as e:
        print(f"guild_staff lookup failed for guild {guild_id}: {e}")
        return []
    rows = []
    for row in res.data or []:
        try:
            rows.append({
                "discord_id": int(row["discord_id"]),
                "tier": row.get("tier"),
                "features": [str(f) for f in (row.get("features") or [])],
            })
        except (KeyError, TypeError, ValueError):
            continue
    _guild_staff_cache[guild_id] = (now, rows)
    return rows


def get_guild_staff_row(guild_id: int, discord_id: int):
    """The appointment row for one member, or None."""
    for row in get_guild_staff_rows(guild_id):
        if row["discord_id"] == int(discord_id):
            return row
    return None


def get_guild_staff_ids(guild_id: int) -> set:
    """Discord ids of every appointed staff member of a guild."""
    return {row["discord_id"] for row in get_guild_staff_rows(guild_id)}


def get_war_feature_staff_ids(guild_id: int) -> list[int]:
    """Appointed staff of a guild whose features include war, in row order.

    Used by the war-end notice as the fallback ping when the channel's team has
    no lead/co-leads. Reuses the 60s-cached get_guild_staff_rows, so it costs no
    extra query and grants nothing: an appointment without the war feature is
    never returned.
    """
    ids = []
    for row in get_guild_staff_rows(guild_id):
        if "war" in row["features"] and row["discord_id"] not in ids:
            ids.append(row["discord_id"])
    return ids


def is_creator(m) -> bool:
    try:
        return int(m.id) in get_creator_ids()
    except (AttributeError, TypeError, ValueError):
        return False


async def has_feature(m, feature: str) -> bool:
    """True when the member may use one feature on the current server.

    Features are war, race, maze, aliases, teams and server_setup. Creator, guild
    owner and Discord Administrator/Manage Server always pass; everyone else needs
    a guild_staff appointment whose features include it.
    """
    feature = str(feature or "").strip().lower()
    if feature not in FEATURES:
        return False
    if is_creator(m) or _is_owner(m):
        return True
    guild = getattr(m, "guild", None)
    if guild is None:
        return False
    # An appointment is the owner's explicit grant and takes precedence over the
    # Discord Administrator / Manage Server safety net. (The dashboard mirrors
    # appointees into guild_members.is_staff, so "Manage Server" cannot be told
    # apart from an appointment there; both sides apply the same precedence.)
    row = await asyncio.to_thread(get_guild_staff_row, guild.id, m.id)
    if row is not None:
        return feature in row["features"]
    return _has_discord_manage(m)


async def is_staff_member(m) -> bool:
    """Is this member server staff at all?

    Creator, owner, Discord Administrator/Manage Server, or any guild_staff
    appointment (whatever features it has). Team captains are not server staff:
    they are handled separately by is_team_staff.
    """
    if is_creator(m) or _is_owner(m) or _has_discord_manage(m):
        return True
    guild = getattr(m, "guild", None)
    if guild is None:
        return False
    row = await asyncio.to_thread(get_guild_staff_row, guild.id, m.id)
    return row is not None


_team_cache = {}


def get_team_captain_map(guild_id: int) -> dict:
    """Map each team channel of a guild to the Discord ids of its captains.

    A team has one war channel, which maps to the team's captain set. Failures (table missing before the migration, network) log and
    return an empty map so the caller treats everyone as "not a captain" and the
    global staff path keeps working.
    """
    now = time.time()
    cached = _team_cache.get(guild_id)
    if cached and now - cached[0] < 60:
        return cached[1]
    mapping = {}
    try:
        res = supabase.table("teams").select(
            "id, war_channel_id").eq("guild_id", guild_id).execute()
        teams = res.data or []
        team_ids = [team["id"] for team in teams if team.get("id") is not None]
        captains_by_team = {}
        if team_ids:
            cres = supabase.table("team_captains").select(
                "team_id, discord_id").in_("team_id", team_ids).execute()
            for row in cres.data or []:
                if row.get("discord_id") is None:
                    continue
                captains_by_team.setdefault(row.get("team_id"), set()).add(int(row["discord_id"]))
        for team in teams:
            captains = captains_by_team.get(team.get("id"))
            if not captains:
                continue
            channel_id = team.get("war_channel_id")
            if channel_id is not None:
                mapping.setdefault(int(channel_id), set()).update(captains)
    except Exception as e:
        # Do not cache a failed lookup as "no captains" for the next minute.
        print(f"Team captain lookup failed: {e}")
        return {}
    _team_cache[guild_id] = (now, mapping)
    return mapping


_team_captains_cache = {}
_captain_slots_supported = True
_captain_slots_warned = False

CAPTAIN_SLOT_LABELS = {"lead": "Lead", "co_lead": "Co-lead", "helper": "Helper"}


def clear_team_captains_cache() -> None:
    """Drop the slot-aware captain cache and re-arm the pre-migration guard."""
    global _captain_slots_supported, _captain_slots_warned
    _team_captains_cache.clear()
    _captain_slots_supported = True
    _captain_slots_warned = False


def _missing_slot_column(error) -> bool:
    """True when a PostgREST error says team_captains.slot does not exist."""
    text = str(error).lower()
    if "42703" in text:
        return True
    return "slot" in text and ("column" in text or "does not exist" in text)


def _team_captain_snapshot(guild_id: int):
    """(team id -> war channel id, team id -> [{discord_id, slot}]) cached 60s.

    One lookup feeds both the war-end mentions and the team labels. Before the
    slot migration (PostgREST 42703) the slot-less select is used instead, so
    slots are None: no lead is reported and callers show plain names. A failure
    logs once and returns empty maps, keeping the old behaviour.
    """
    now = time.time()
    cached = _team_captains_cache.get(guild_id)
    if cached and now - cached[0] < 60:
        return cached[1], cached[2]
    global _captain_slots_supported, _captain_slots_warned
    channels, captains = {}, {}
    try:
        res = supabase.table("teams").select(
            "id, war_channel_id").eq("guild_id", guild_id).execute()
        teams = res.data or []
        team_ids = [team["id"] for team in teams if team.get("id") is not None]
        for team in teams:
            if team.get("id") is None:
                continue
            channels[team["id"]] = team.get("war_channel_id")
            captains[team["id"]] = []
        if team_ids:
            cols = "team_id, discord_id" + (
                ", slot" if _captain_slots_supported else "")
            try:
                rows_res = supabase.table("team_captains").select(
                    cols).in_("team_id", team_ids).execute()
            except Exception as e:
                if not (_captain_slots_supported and _missing_slot_column(e)):
                    raise
                # Pre-migration database: old query, logged exactly once.
                _captain_slots_supported = False
                if not _captain_slots_warned:
                    print("team_captains.slot is missing; captain slots "
                          "disabled until the migration runs")
                    _captain_slots_warned = True
                rows_res = supabase.table("team_captains").select(
                    "team_id, discord_id").in_("team_id", team_ids).execute()
            for row in rows_res.data or []:
                team_id = row.get("team_id")
                if row.get("discord_id") is None or team_id not in captains:
                    continue
                slot = row.get("slot")
                if slot is not None:
                    slot = str(slot).strip().lower()
                    if slot not in CAPTAIN_SLOT_LABELS:
                        slot = None
                captains[team_id].append({
                    "discord_id": int(row["discord_id"]),
                    "slot": slot,
                })
    except Exception as e:
        print(f"Team captain slot lookup failed: {e}")
        return {}, {}
    _team_captains_cache[guild_id] = (now, channels, captains)
    return channels, captains


def get_team_captains_by_team(guild_id: int) -> dict:
    """team id -> captain rows [{discord_id, slot}] (slot-aware, cached 60s)."""
    _channels, captains = _team_captain_snapshot(guild_id)
    return {team_id: list(rows) for team_id, rows in captains.items()}


def get_team_leads(guild_id: int, channel_id: int) -> list[int]:
    """Discord ids to notify at war end: the channel team's lead, then co-leads.

    The team that owns the war channel is found by teams.war_channel_id. Lead
    first, then co-leads in row order, duplicates dropped; helpers and every
    other team are excluded. Empty before the slot migration or on any failure,
    so the caller falls back to server staff and then the team role.
    """
    if channel_id is None or not _captain_slots_supported:
        return []
    channels, captains = _team_captain_snapshot(guild_id)
    try:
        wanted = int(channel_id)
    except (TypeError, ValueError):
        return []
    team_id = None
    for candidate_id, candidate_channel in channels.items():
        try:
            if candidate_channel is not None and int(candidate_channel) == wanted:
                team_id = candidate_id
                break
        except (TypeError, ValueError):
            continue
    if team_id is None:
        return []
    rows = captains.get(team_id) or []
    ordered = [row["discord_id"] for row in rows if row.get("slot") == "lead"]
    ordered += [row["discord_id"] for row in rows if row.get("slot") == "co_lead"]
    seen, leads = set(), []
    for discord_id in ordered:
        if discord_id in seen:
            continue
        seen.add(discord_id)
        leads.append(discord_id)
    return leads


async def is_team_staff(m, channel_id: int, feature: str | None = None) -> bool:
    """Staff for one team channel: global staff, or a captain of that team.

    With a feature (war/race/teams/...), the global-staff half requires that
    feature, so an appointment without it does not slip into a team command; the
    captain half is unchanged (a captain acts on their own team only).
    """
    if feature is not None:
        if await has_feature(m, feature):
            return True
    elif await is_staff_member(m):
        return True
    if m.guild is None or channel_id is None:
        return False
    captains = await asyncio.to_thread(get_team_captain_map, m.guild.id)
    try:
        ids = captains.get(int(channel_id), set())
    except (TypeError, ValueError):
        return False
    return m.id in ids


_roster_cache = {}


def get_team_by_channel(guild_id: int, channel_id: int):
    """The team that owns this war channel, if any."""
    if channel_id is None:
        return None
    try:
        res = (supabase.table("teams").select("*").eq("guild_id", guild_id)
               .eq("war_channel_id", channel_id).limit(1).execute())
    except Exception as e:
        print(f"Team channel lookup failed: {e}")
        return None
    return res.data[0] if res.data else None


def get_team_by_name(guild_id: int, name: str):
    """Resolve a team by (case-insensitive) exact name, then unique partial match."""
    wanted = (name or "").strip().lower()
    if not wanted:
        return None
    try:
        res = supabase.table("teams").select("*").eq("guild_id", guild_id).execute()
    except Exception as e:
        print(f"Team name lookup failed: {e}")
        return None
    teams = res.data or []
    for team in teams:
        if (team.get("name") or "").strip().lower() == wanted:
            return team
    partial = [team for team in teams if wanted in (team.get("name") or "").strip().lower()]
    return partial[0] if len(partial) == 1 else None


def get_team_players(guild_id: int, team_id) -> set:
    """Discord ids currently on one team's roster."""
    if team_id is None:
        return set()
    try:
        res = supabase.table("team_players").select("discord_id").eq("team_id", team_id).execute()
    except Exception as e:
        print(f"Team roster lookup failed: {e}")
        return set()
    return {
        int(row["discord_id"]) for row in (res.data or [])
        if row.get("discord_id") is not None
    }


def get_team_players_map(guild_id: int) -> dict:
    """Map team id -> set of roster Discord ids (cached for 60s)."""
    now = time.time()
    cached = _roster_cache.get(guild_id)
    if cached and now - cached[0] < 60:
        return cached[1]
    mapping = {}
    try:
        teams = supabase.table("teams").select("id").eq("guild_id", guild_id).execute()
        team_ids = [team["id"] for team in teams.data or [] if team.get("id") is not None]
        if team_ids:
            rows = supabase.table("team_players").select(
                "team_id, discord_id").in_("team_id", team_ids).execute()
            for row in rows.data or []:
                if row.get("discord_id") is None:
                    continue
                mapping.setdefault(row.get("team_id"), set()).add(int(row["discord_id"]))
    except Exception as e:
        print(f"Team roster map lookup failed: {e}")
        return {}
    _roster_cache[guild_id] = (now, mapping)
    return mapping


def clear_team_cache(guild_id: int = None) -> None:
    if guild_id is None:
        _team_cache.clear()
        _roster_cache.clear()
    else:
        _team_cache.pop(guild_id, None)
        _roster_cache.pop(guild_id, None)


def _roster_names(guild_id: int, discord_id: int) -> set:
    try:
        res = supabase.table("aliases").select("alias_name").eq(
            "guild_id", guild_id).eq("discord_id", discord_id).execute()
    except Exception:
        return set()
    return {
        (row.get("alias_name") or "").strip().lower()
        for row in (res.data or []) if row.get("alias_name")
    }


def _team_player_name(entry) -> str:
    if isinstance(entry, dict):
        return (entry.get("name") or "").strip().lower()
    return str(entry or "").strip().lower()


def scrub_war_player(guild_id: int, channel_id, discord_id: int, names=None) -> None:
    """Remove one player from a team war channel's active missing/excused lists."""
    if channel_id is None:
        return
    names = names if names is not None else _roster_names(guild_id, discord_id)
    try:
        res = supabase.table("wars").select(
            "channel_id, missing_list, absent_list").eq(
            "channel_id", channel_id).eq("guild_id", guild_id).eq(
            "is_active", True).execute()
    except Exception as e:
        print(f"Team leave war cleanup lookup failed: {e}")
        return
    for war in res.data or []:
        def gone(entry):
            if isinstance(entry, dict) and entry.get("id") is not None:
                try:
                    if int(entry["id"]) == int(discord_id):
                        return True
                except (TypeError, ValueError):
                    pass
            return _team_player_name(entry) in names

        missing = [entry for entry in war.get("missing_list") or [] if not gone(entry)]
        absent = [entry for entry in war.get("absent_list") or [] if not gone(entry)]
        if len(missing) == len(war.get("missing_list") or []) and len(absent) == len(war.get("absent_list") or []):
            continue
        supabase.table("wars").update({
            "missing_list": missing, "absent_list": absent,
        }).eq("channel_id", war["channel_id"]).eq("guild_id", guild_id).execute()


def set_team_player(guild_id: int, team_id, discord_id: int) -> list:
    """Put a player on a team, moving them off any other team in this guild.

    Removes the player from the previous team's active war missing/excused
    lists (they are no longer waiting on that team) and returns the previous
    team names. Attack-count history is never rewritten.
    """
    ensure_user(discord_id)
    teams = supabase.table("teams").select(
        "id, name, war_channel_id").eq("guild_id", guild_id).execute()
    by_id = {team["id"]: team for team in teams.data or [] if team.get("id") is not None}
    moved_from = []
    if by_id:
        old = supabase.table("team_players").select("team_id").in_(
            "team_id", list(by_id)).eq("discord_id", discord_id).execute()
        if any(row.get("team_id") == team_id for row in old.data or []):
            return []  # already on this team
        names = _roster_names(guild_id, discord_id)
        for row in old.data or []:
            old_team = by_id.get(row.get("team_id"))
            if old_team is None:
                continue
            supabase.table("team_players").delete().eq(
                "team_id", row.get("team_id")).eq("discord_id", discord_id).execute()
            scrub_war_player(guild_id, old_team.get("war_channel_id"), discord_id, names)
            moved_from.append(old_team.get("name") or "?")
        if old.data:
            # Remove a duplicate row when the player is already on the target team.
            supabase.table("team_players").delete().eq(
                "team_id", team_id).eq("discord_id", discord_id).execute()
    supabase.table("team_players").insert({
        "team_id": team_id, "discord_id": discord_id,
    }).execute()
    clear_team_cache(guild_id)
    return moved_from


def remove_team_player(guild_id: int, team_id, discord_id: int) -> bool:
    """Remove a player from one team and clean that team's active war lists."""
    team = supabase.table("teams").select("war_channel_id").eq(
        "id", team_id).limit(1).execute()
    names = _roster_names(guild_id, discord_id)
    res = supabase.table("team_players").delete().eq(
        "team_id", team_id).eq("discord_id", discord_id).execute()
    if res.data:
        team_row = (team.data or [{}])[0]
        scrub_war_player(guild_id, team_row.get("war_channel_id"), discord_id, names)
        clear_team_cache(guild_id)
        return True
    return False


def get_player_team(guild_id: int, discord_id: int):
    """The team a player is rostered on in this guild, if any."""
    mapping = get_team_players_map(guild_id)
    for team_id, player_ids in mapping.items():
        if int(discord_id) in player_ids:
            try:
                res = supabase.table("teams").select("*").eq(
                    "guild_id", guild_id).eq("id", team_id).limit(1).execute()
            except Exception as e:
                print(f"Player team lookup failed: {e}")
                return None
            return res.data[0] if res.data else None
    return None


def get_player_alias(guild_id: int, discord_id: int):
    """First alias for a player (aliases are the identity used by war)."""
    try:
        res = supabase.table("aliases").select("alias_name").eq(
            "guild_id", guild_id).eq("discord_id", discord_id).order(
            "alias_name").limit(1).execute()
    except Exception as e:
        print(f"Player alias lookup failed: {e}")
        return None
    return res.data[0].get("alias_name") if res.data else None


def get_team_roster(guild_id: int, team: dict) -> list:
    """Roster rows for one team: {discord_id, aliases: [...]} sorted by alias."""
    ids = get_team_players(guild_id, team.get("id"))
    if not ids:
        return []
    try:
        res = supabase.table("aliases").select("alias_name, discord_id").eq(
            "guild_id", guild_id).in_("discord_id", sorted(ids)).execute()
    except Exception as e:
        print(f"Team roster alias lookup failed: {e}")
        res = None
    aliases = {}
    for row in (res.data or []) if res else []:
        if row.get("discord_id") is None:
            continue
        aliases.setdefault(int(row["discord_id"]), []).append(
            (row.get("alias_name") or "").strip())
    rows = [
        {"discord_id": discord_id,
         "aliases": sorted(name for name in aliases.get(discord_id, []) if name)}
        for discord_id in ids
    ]
    rows.sort(key=lambda row: (row["aliases"][0] if row["aliases"] else "￿", row["discord_id"]))
    return rows


def get_team_role_id(guild_id: int, channel_id: int):
    """The role configured on the team that owns this war channel, if any."""
    try:
        res = supabase.table("teams").select(
            "war_channel_id, team_role_id"
        ).eq("guild_id", guild_id).eq("war_channel_id", channel_id).execute()
        for team in res.data or []:
            if str(team.get("war_channel_id")) == str(channel_id):
                role_id = team.get("team_role_id")
                return int(role_id) if role_id else None
    except Exception as e:
        # A missing teams table (pre-migration) must not block starting a war.
        print(f"Team role lookup failed: {e}")
    return None


def _rename_entries(items, old: str, new: str):
    """Rewrite ``{"name": ...}`` entries (or legacy plain strings) in a JSONB list."""
    changed = False
    out = []
    for item in items or []:
        if isinstance(item, dict) and (item.get("name") or "").strip().lower() == old:
            item = {**item, "name": new}
            changed = True
        elif isinstance(item, str) and item.strip().lower() == old:
            item = new
            changed = True
        out.append(item)
    return out, changed


def _migrate_war_names(guild_id: int, old: str, new: str) -> None:
    """Move a renamed alias's live war data to the new name for every war row."""
    try:
        res = supabase.table("wars").select(
            "channel_id, attack_counts, missing_list, absent_list, missing_excluded"
        ).eq("guild_id", guild_id).execute()
    except Exception as e:
        print(f"Alias war-data migration lookup failed: {e}")
        return
    for war in res.data or []:
        counts = war.get("attack_counts") or {}
        new_counts, counts_changed = {}, False
        for key, value in counts.items():
            if (key or "").lower() == old:
                new_counts[new] = value
                counts_changed = True
            else:
                new_counts[key] = value
        missing, missing_changed = _rename_entries(war.get("missing_list"), old, new)
        absent, absent_changed = _rename_entries(war.get("absent_list"), old, new)
        excluded, excluded_changed = _rename_entries(
            war.get("missing_excluded"), old, new)
        if not (counts_changed or missing_changed or absent_changed
                or excluded_changed):
            continue
        try:
            supabase.table("wars").update({
                "attack_counts": new_counts,
                "missing_list": missing,
                "absent_list": absent,
                "missing_excluded": excluded,
            }).eq("channel_id", war["channel_id"]).eq("guild_id", guild_id).execute()
        except Exception as e:
            print(f"Alias war-data migration failed for channel {war.get('channel_id')}: {e}")


def _entry_alias_name(entry) -> str:
    if isinstance(entry, dict):
        return (entry.get("name") or "").strip().lower()
    return str(entry or "").strip().lower()


def _clean_war_entries(guild_id: int, gone_ids, gone_names) -> None:
    """Drop players from every active war's missing/absent lists in one guild."""
    gone_ids = {int(value) for value in gone_ids or [] if value is not None}
    gone_names = {(str(value) or "").strip().lower()
                  for value in gone_names or [] if value}
    if not gone_ids and not gone_names:
        return
    try:
        wars = supabase.table("wars").select(
            "channel_id, missing_list, absent_list").eq("guild_id", guild_id).eq(
            "is_active", True).execute()
    except Exception as e:
        print(f"War cleanup lookup failed for guild {guild_id}: {e}")
        return

    def gone(entry):
        if isinstance(entry, dict) and entry.get("id") is not None:
            try:
                if int(entry["id"]) in gone_ids:
                    return True
            except (TypeError, ValueError):
                pass
        return _entry_alias_name(entry) in gone_names

    for war in wars.data or []:
        missing = [entry for entry in war.get("missing_list") or [] if not gone(entry)]
        absent = [entry for entry in war.get("absent_list") or [] if not gone(entry)]
        if (len(missing) == len(war.get("missing_list") or [])
                and len(absent) == len(war.get("absent_list") or [])):
            continue
        try:
            supabase.table("wars").update({
                "missing_list": missing, "absent_list": absent,
            }).eq("channel_id", war["channel_id"]).eq(
                "guild_id", guild_id).execute()
        except Exception as e:
            print(f"War cleanup write failed for channel {war.get('channel_id')}: {e}")


def delete_aliases(guild_id: int, entries) -> int:
    """Delete exactly these alias rows and clear them from active war lists.

    Used by the alias_bulk approval applier: it performs the same maintenance as
    the bot's prune path (alias rows plus active war missing/absent lists), one
    entry at a time so a bad row does not block the rest.
    """
    removed_ids, removed_names, removed = set(), set(), 0
    for entry in entries or []:
        if not isinstance(entry, dict):
            continue
        alias_name = (entry.get("alias_name") or "").strip().lower()
        if not alias_name:
            continue
        query = supabase.table("aliases").delete().eq(
            "guild_id", guild_id).eq("alias_name", alias_name)
        if entry.get("discord_id") is not None:
            try:
                query = query.eq("discord_id", int(entry["discord_id"]))
            except (TypeError, ValueError):
                pass
        try:
            res = query.execute()
        except Exception as e:
            # One bad row must not stop the rest of the batch (the caller's
            # notice and war cleanup run on whatever did get removed).
            print(f"Alias delete failed for {alias_name!r} in guild "
                  f"{guild_id}: {e}")
            continue
        rows = res.data or []
        removed += len(rows)
        for row in rows:
            if row.get("discord_id") is not None:
                try:
                    removed_ids.add(int(row["discord_id"]))
                except (TypeError, ValueError):
                    pass
            if row.get("alias_name"):
                removed_names.add(str(row["alias_name"]).strip().lower())
    if removed:
        _clean_war_entries(guild_id, removed_ids, removed_names)
    return removed


def prune_departed_aliases(guild_id: int, present_ids, player_ids=None,
                           dry_run: bool = False) -> dict:
    """Delete aliases whose Discord user left the guild or is not a war player.

    Also removes those players from the guild's active war missing/absent lists
    so reminders and boards stop waiting on someone who is gone. Attack counts
    are history and are left untouched.

    'player_ids' (from 'get_team_member_scope' + 'alias_logic.player_member_ids')
    also removes aliases for members who are still in the server but hold no
    team role and sit on no roster — visitors and staff-only accounts that an
    older !alias sync imported. None keeps the legacy departed-only cleanup.

    Returns {"removed": [...], "departed": [...], "not_players": [...]}.
    With 'dry_run' the same rows are returned under "rows" and nothing is
    deleted or rewritten: the approval queue uses it to show the owner exactly
    what the staff prune would remove.
    """
    present = {int(member_id) for member_id in present_ids}
    players = None
    if player_ids is not None:
        players = {int(member_id) for member_id in player_ids}
    res = supabase.table("aliases").select("alias_name, discord_id").eq("guild_id", guild_id).execute()
    gone, departed, not_players = [], [], []
    for row in res.data or []:
        discord_id = row.get("discord_id")
        if discord_id is None:
            gone.append(row)
            continue
        try:
            discord_id = int(discord_id)
        except (TypeError, ValueError):
            gone.append(row)
            continue
        if discord_id not in present:
            gone.append(row)
            departed.append(row)
        elif players is not None and discord_id not in players:
            gone.append(row)
            not_players.append(row)
    if not gone:
        return {"removed": [], "departed": [], "not_players": []}
    if dry_run:
        return {
            "removed": [], "departed": [], "not_players": [],
            "rows": [
                {"discord_id": row.get("discord_id"),
                 "alias_name": row.get("alias_name")}
                for row in gone
            ],
        }
    gone_ids = {int(row["discord_id"]) for row in gone if row.get("discord_id") is not None}
    gone_names = {(row.get("alias_name") or "").strip().lower() for row in gone if row.get("alias_name")}
    if gone_ids:
        supabase.table("aliases").delete().eq("guild_id", guild_id).in_(
            "discord_id", sorted(gone_ids)).execute()
    _clean_war_entries(guild_id, gone_ids, gone_names)

    def _names(rows):
        return sorted({
            (row.get("alias_name") or "").strip()
            for row in rows if row.get("alias_name")
        })

    return {
        "removed": sorted(gone_names),
        "departed": _names(departed) or sorted(gone_names),
        "not_players": _names(not_players),
    }


def get_team_member_scope(guild_id: int):
    """Who counts as a war player in this server, for alias import/cleanup.

    Returns {"role_ids", "roster_ids", "captain_ids", "team_count"} or None
    when the lookup failed. A failed lookup must abort the sync instead of
    reading as "nobody is a player" (which would skip everyone) or as "no
    teams configured" (which would import every visitor).

    The signals are the team roles from the dashboard's team setup, the
    explicit team rosters, and the captains. A server with none of them
    returns team_count 0 and no role ids; callers must not fall back to
    "import every member" on their own, because that is how visitors ended up
    with aliases and pings.
    """
    try:
        teams = supabase.table("teams").select(
            "id, team_role_id, war_channel_id, race_channel_id"
        ).eq("guild_id", guild_id).execute()
    except Exception as e:
        print(f"Team scope lookup failed for guild {guild_id}: {e}")
        return None
    rows = teams.data or []
    role_ids = set()
    team_ids = []
    for row in rows:
        if row.get("id") is not None:
            team_ids.append(row["id"])
        role_id = row.get("team_role_id")
        if role_id is not None:
            try:
                role_ids.add(int(role_id))
            except (TypeError, ValueError):
                continue
    roster_ids, captain_ids = set(), set()
    captains_ok = True
    if team_ids:
        try:
            roster = supabase.table("team_players").select(
                "discord_id").in_("team_id", team_ids).execute()
        except Exception as e:
            print(f"Team roster scope lookup failed for guild {guild_id}: {e}")
            return None
        roster_ids = {
            int(row["discord_id"]) for row in roster.data or []
            if row.get("discord_id") is not None
        }
        try:
            captains = supabase.table("team_captains").select(
                "discord_id").in_("team_id", team_ids).execute()
            captain_ids = {
                int(row["discord_id"]) for row in captains.data or []
                if row.get("discord_id") is not None
            }
        except Exception as e:
            # Captains are an extra inclusion signal, not the main one: a
            # failed captain read must not drop roster/role players. It must
            # however stop the automatic pass from deleting captain-only
            # aliases, so the failure is reported alongside the scope.
            captains_ok = False
            print(f"Team captain scope lookup failed for guild {guild_id}: {e}")
    return {
        "role_ids": role_ids,
        "roster_ids": roster_ids,
        "captain_ids": captain_ids,
        "captains_ok": captains_ok,
        "team_count": len(team_ids),
        # Channel/role map for the automatic pass's "alias updated" notice.
        "teams": rows,
    }


def _non_player_alias_names(existing, player_ids, present_ids) -> list:
    """Aliases of current members who are not war players (departed members are
    left to the departed-alias cleanup, not reported here)."""
    if player_ids is None:
        return []
    players = {int(member_id) for member_id in player_ids}
    present = {int(member_id) for member_id in present_ids or ()}
    names = []
    for row in existing or []:
        discord_id = row.get("discord_id")
        if discord_id is None:
            continue
        try:
            discord_id = int(discord_id)
        except (TypeError, ValueError):
            continue
        if discord_id in present and discord_id not in players:
            names.append((row.get("alias_name") or "").strip())
    return sorted(name for name in names if name)


def sync_member_aliases(guild_id: int, members, player_ids=None,
                        dry_run=False) -> dict:
    """Create an alias for every server member who does not have one yet.

    The bot is the only place that knows a server's member list, so importing
    it here is what removes the 'copy 400 player IDs' step. Only missing rows
    are added: an existing alias (and any staff rename) is never touched.
    Members are skipped when a bot, already aliased, or when every candidate
    name belongs to another player (returned as conflicts so staff can decide).

    'player_ids' (from 'get_team_member_scope' + 'alias_logic.player_member_ids')
    restricts the import to war players; None keeps the legacy
    import-every-member behaviour. Existing aliases of non-players are
    returned in "not_players" so the command can point staff at !alias prune.

    Returns {"created": [...], "conflicts": [...], "not_players": [...]}.
    """
    res = supabase.table("aliases").select(
        "discord_id, alias_name").eq("guild_id", guild_id).execute()
    rows, conflicts = plan_member_aliases(res.data or [], members,
                                          player_ids=player_ids)
    present_ids = {
        int(member["discord_id"]) for member in members or []
        if member.get("discord_id") is not None
    }
    not_players = _non_player_alias_names(
        res.data or [], player_ids, present_ids)
    if not rows or dry_run:
        # dry_run is the preview half of the two-step import: plan only, write
        # nothing until staff press Confirm on the message.
        return {"created": rows, "conflicts": conflicts,
                "not_players": not_players}

    # aliases.discord_id is a foreign key into users: parents first, one batch.
    supabase.table("users").upsert(
        [{"discord_id": row["discord_id"]} for row in rows],
        on_conflict="discord_id",
        ignore_duplicates=True,
    ).execute()
    supabase.table("aliases").upsert(
        [
            {
                "guild_id": int(guild_id),
                "discord_id": row["discord_id"],
                "alias_name": row["alias_name"],
            }
            for row in rows
        ],
        on_conflict="guild_id,alias_name",
        ignore_duplicates=True,
    ).execute()
    return {"created": rows, "conflicts": conflicts,
            "not_players": not_players}



def rename_alias(guild_id: int, old_name: str, new_name: str):
    """Rename an alias in place, keeping its current war counts/lists attached.

    Returns a user-facing error message, or ``None`` on success.
    """
    old = (old_name or "").strip().lower()
    new = (new_name or "").strip().lower()
    if not old or not new:
        return "❌ Usage: `!alias rename <old> <new>`"
    existing = supabase.table("aliases").select("alias_name").eq(
        "guild_id", guild_id).eq("alias_name", old).limit(1).execute()
    if not existing.data:
        return f"❌ No alias named `{old}` in this server."
    duplicate = supabase.table("aliases").select("alias_name").eq(
        "guild_id", guild_id).eq("alias_name", new).limit(1).execute()
    if duplicate.data:
        return f"❌ `{new}` already exists in this server."
    supabase.table("aliases").update({"alias_name": new}).eq(
        "guild_id", guild_id).eq("alias_name", old).execute()
    _migrate_war_names(guild_id, old, new)
    return None



def auto_reconcile_aliases(guild_id: int, members, scope,
                           allow_removals: bool = True) -> dict:
    """One automatic alias add/remove pass for a guild with a team scope.

    Called from the bot's member events and the two-minute sweep. It adds an
    alias for every player who has none and removes the alias of a member who
    left the server or is no longer a player in *any* team of this guild (a
    player with another team's role is kept). Attack counts are history and are
    never touched; removed aliases are also cleared from active war lists by
    'delete_aliases'.

    'scope' is the result of 'get_team_member_scope' for the same guild. A
    failed lookup, a legacy server with no role/roster/captain signal, or a
    scope that matches no current member disables the pass: "nobody matches"
    there means the configuration is incomplete, never that everyone left. The
    caller must pass a complete member cache (this is the destructive path).

    'allow_removals' is False when the caller knows the scope is partial (a
    team role was deleted, or the captain read failed): additions still run,
    deletions are skipped so members of the unreadable signal are not mistaken
    for non-players.

    Returns {"disabled": str|None, "added": [...], "removed": [...],
    "removed_count": int, "conflicts": [...], "players": int}.
    """
    result = {"disabled": None, "added": [], "removed": [],
              "removed_count": 0, "conflicts": [], "players": 0}
    if not isinstance(scope, dict):
        result["disabled"] = "team scope lookup failed"
        return result
    role_ids = scope.get("role_ids") or set()
    roster_ids = scope.get("roster_ids") or set()
    captain_ids = scope.get("captain_ids") or set()
    if not scope_has_players(role_ids, roster_ids, captain_ids):
        result["disabled"] = "no team role, roster or captain is configured"
        return result
    player_ids = player_member_ids(members, role_ids, roster_ids, captain_ids)
    result["players"] = len(player_ids)
    if not player_ids:
        result["disabled"] = "no current member matches the configured team scope"
        return result
    try:
        res = supabase.table("aliases").select(
            "alias_name, discord_id").eq("guild_id", guild_id).execute()
    except Exception as e:
        print(f"Auto alias lookup failed for guild {guild_id}: {e}")
        result["disabled"] = f"alias lookup failed: {e}"
        return result
    plan = plan_alias_reconcile(res.data or [], members, player_ids)
    added = plan["add"]
    removed = plan["remove"]
    if not allow_removals or scope.get("captains_ok", True) is False:
        # Additions are safe on a partial scope; deletions are not (members of
        # the unreadable role/captain signal would look like non-players).
        removed = []
        result["removals_skipped"] = True
    result["removed"] = removed
    result["conflicts"] = plan["conflicts"]
    removed_names = {
        (row.get("alias_name") or "").strip().lower()
        for row in removed if row.get("alias_name")
    }
    # The planner can free a departed player's name for a new player in the same
    # pass. That alias cannot be inserted before the old row is deleted: the
    # upsert on (guild_id, alias_name) would collide and silently drop it. So
    # insert every non-reused name first (an add failure still aborts before the
    # destructive half), delete, then insert the freed names.
    add_now = [row for row in added
               if (row.get("alias_name") or "").strip().lower() not in removed_names]
    add_after_remove = [row for row in added if row not in add_now]

    def _write_adds(rows):
        # aliases.discord_id is a foreign key into users: parents first.
        supabase.table("users").upsert(
            [{"discord_id": row["discord_id"]} for row in rows],
            on_conflict="discord_id",
            ignore_duplicates=True,
        ).execute()
        supabase.table("aliases").upsert(
            [
                {
                    "guild_id": int(guild_id),
                    "discord_id": row["discord_id"],
                    "alias_name": row["alias_name"],
                }
                for row in rows
            ],
            on_conflict="guild_id,alias_name",
            ignore_duplicates=True,
        ).execute()

    if add_now:
        try:
            _write_adds(add_now)
        except Exception as e:
            print(f"Auto alias add failed for guild {guild_id}: {e}")
            result["disabled"] = f"alias write failed: {e}"
            result["added"] = []
            return result
    if removed:
        try:
            result["removed_count"] = delete_aliases(guild_id, removed)
        except Exception as e:
            print(f"Auto alias remove failed for guild {guild_id}: {e}")
            result["disabled"] = f"alias remove failed: {e}"
            result["added"] = add_now
            return result
    if add_after_remove:
        try:
            _write_adds(add_after_remove)
        except Exception as e:
            print(f"Auto alias add failed for guild {guild_id}: {e}")
            result["disabled"] = f"alias write failed: {e}"
            result["added"] = add_now
            return result
    result["added"] = add_now + add_after_remove
    return result
