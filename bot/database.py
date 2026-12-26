import asyncio
import os
import time
from datetime import datetime, timedelta, timezone
from supabase import create_client, Client
from dotenv import load_dotenv

from alias_logic import (
    normalise_alias_name,
    plan_alias_renames,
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

# A server's one free trial. History lives in guild_trials/owner_trials so a
# removed and re-added server can never start a second trial.
GUILD_TRIAL_DAYS = 14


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


def _owner_blacklisted(owner_discord_id: int) -> bool:
    """True when the Discord user is on the player blacklist."""
    res = supabase.table("users").select("is_blacklisted").eq(
        "discord_id", int(owner_discord_id)).limit(1).execute()
    return bool(res.data and res.data[0].get("is_blacklisted"))


def _claim_guild_trial(guild_id: int, owner_discord_id: int | None) -> bool:
    """Claim the one trial for this guild and its owner (database-enforced)."""
    guild_claim = supabase.table("guild_trials").upsert(
        {"guild_id": int(guild_id),
         "owner_discord_id": int(owner_discord_id) if owner_discord_id is not None else None},
        on_conflict="guild_id",
        ignore_duplicates=True,
    ).execute()
    if not guild_claim.data:
        return False  # this guild already used its trial
    if owner_discord_id is None:
        return True
    if _owner_blacklisted(owner_discord_id):
        return False
    owner_claim = supabase.table("owner_trials").upsert(
        {"owner_discord_id": int(owner_discord_id), "guild_id": int(guild_id)},
        on_conflict="owner_discord_id",
        ignore_duplicates=True,
    ).execute()
    return bool(owner_claim.data)


def get_or_create_guild(guild_id: int, owner_discord_id: int | None = None) -> dict:
    res = supabase.table("guilds").select("*").eq("guild_id", guild_id).execute()
    if res.data:
        return res.data[0]

    now = datetime.now(timezone.utc)
    granted = _claim_guild_trial(guild_id, owner_discord_id)
    payload = {
        "guild_id": guild_id,
        "premium_status": "trial" if granted else "expired",
        "trial_ends_at": (
            now + timedelta(days=GUILD_TRIAL_DAYS) if granted else now
        ).isoformat(),
    }
    if owner_discord_id is not None:
        payload["owner_discord_id"] = int(owner_discord_id)
    supabase.table("guilds").upsert(
        payload,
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


def check_guild_usable(guild_id: int) -> bool:
    """True unless the server is blacklisted; the Free plan is usable."""
    guild = get_or_create_guild(guild_id)
    return not bool(guild.get("is_blacklisted"))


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
        "guild_id, premium_status, is_blacklisted").execute()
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


def delete_aliases(guild_id: int, entries, return_entries: bool = False):
    """Delete exactly these alias rows and clear them from active war lists.

    Used by the alias_bulk approval applier: it performs the same maintenance as
    the bot's prune path (alias rows plus active war missing/absent lists), one
    entry at a time so a bad row does not block the rest.

    Returns the number of rows deleted, or with 'return_entries' the rows that
    actually were deleted (so callers can tell a partial failure apart).
    """
    removed_ids, removed_names, removed = set(), set(), 0
    removed_entries = []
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
            resolved_id = row.get("discord_id")
            try:
                resolved_id = int(resolved_id) if resolved_id is not None else None
            except (TypeError, ValueError):
                pass
            if resolved_id is not None:
                removed_ids.add(resolved_id)
            alias_name = str(row.get("alias_name") or "").strip().lower()
            if alias_name:
                removed_names.add(alias_name)
                removed_entries.append({
                    "discord_id": resolved_id,
                    "alias_name": alias_name,
                })
    if removed:
        _clean_war_entries(guild_id, removed_ids, removed_names)
    if return_entries:
        return removed_entries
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
    roster_teams, captain_teams = {}, {}
    captains_ok = True
    if team_ids:
        try:
            roster = supabase.table("team_players").select(
                "team_id, discord_id").in_("team_id", team_ids).execute()
        except Exception as e:
            print(f"Team roster scope lookup failed for guild {guild_id}: {e}")
            return None
        for row in roster.data or []:
            try:
                discord_id = int(row["discord_id"])
                team_id = int(row["team_id"])
            except (KeyError, TypeError, ValueError):
                continue
            roster_ids.add(discord_id)
            roster_teams.setdefault(discord_id, set()).add(team_id)
        try:
            captains = supabase.table("team_captains").select(
                "team_id, discord_id").in_("team_id", team_ids).execute()
            for row in captains.data or []:
                try:
                    discord_id = int(row["discord_id"])
                    team_id = int(row["team_id"])
                except (KeyError, TypeError, ValueError):
                    continue
                captain_ids.add(discord_id)
                captain_teams.setdefault(discord_id, set()).add(team_id)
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
        # Per-team membership maps (member id -> team ids) so a rename notice
        # reaches the right channel even for roster/captain-only players.
        "roster_teams": roster_teams,
        "captain_teams": captain_teams,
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
                "managed_by": "auto",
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
    supabase.table("aliases").update(
        {"alias_name": new, "managed_by": "staff"}).eq(
        "guild_id", guild_id).eq("alias_name", old).execute()
    _migrate_war_names(guild_id, old, new)
    return None




def _rename_int(value):
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _rename_cycle(pointer):
    """Return one directed cycle of entry indexes in a functional graph."""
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


def _migrate_war_names_simultaneously(guild_id: int, mapping) -> None:
    """Move war data for renames that exchange names in one atomic pass.

    '_migrate_war_names' handles one old -> new move. A swap or a longer cycle
    cannot be migrated one rename at a time: the first move would overwrite the
    other player's counts under the target name. This helper rewrites every
    affected key/list from one snapshot instead.
    """
    old_to_new = {}
    for old, new in (mapping or {}).items():
        old_norm = normalise_alias_name(old)
        new_norm = normalise_alias_name(new)
        if old_norm and new_norm and old_norm != new_norm:
            old_to_new[old_norm] = new_norm
    if not old_to_new:
        return
    try:
        res = supabase.table("wars").select(
            "channel_id, attack_counts, missing_list, absent_list, missing_excluded"
        ).eq("guild_id", guild_id).execute()
    except Exception as e:
        print(f"Alias war-data migration lookup failed: {e}")
        return

    def mapped_entries(items):
        changed = False
        out = []
        for item in items or []:
            if isinstance(item, dict):
                name = (item.get("name") or "").strip().lower()
                if name in old_to_new:
                    item = {**item, "name": old_to_new[name]}
                    changed = True
            elif isinstance(item, str):
                name = item.strip().lower()
                if name in old_to_new:
                    item = old_to_new[name]
                    changed = True
            out.append(item)
        return out, changed

    for war in res.data or []:
        counts = war.get("attack_counts") or {}
        new_counts, counts_changed = {}, False
        for key, value in counts.items():
            norm = (key or "").strip().lower()
            new_key = old_to_new.get(norm, key)
            if new_key != key:
                counts_changed = True
            new_counts[new_key] = value
        missing, missing_changed = mapped_entries(war.get("missing_list"))
        absent, absent_changed = mapped_entries(war.get("absent_list"))
        excluded, excluded_changed = mapped_entries(war.get("missing_excluded"))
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


def apply_alias_renames(guild_id: int, renames) -> list:
    """Apply planned alias renames in place and migrate live war names.

    'renames' is the planner's list of {"discord_id", "old", "new"} entries;
    'old' is the stored alias text and 'new' the name to store. Occupancy is
    compared on normalised names so legacy casing or spacing cannot hide a
    collision. The write order resolves chains (a -> b, b -> c) and swaps
    (a <-> b, via a temporary alias slot); a swap that cannot finish is rolled
    back to the original names. A rename that cannot be applied is logged and
    skipped, so one bad row never stops the rest of the batch.

    Returns the applied renames in their input order.
    """
    guild_id = int(guild_id)
    entries = []
    for index, entry in enumerate(renames or []):
        if not isinstance(entry, dict):
            print(f"Alias rename skipped for guild {guild_id}: invalid entry")
            continue
        discord_id = _rename_int(entry.get("discord_id"))
        old_raw = str(entry.get("old") or "").strip()
        new_raw = str(entry.get("new") or "").strip()
        old_norm = normalise_alias_name(old_raw)
        new_norm = normalise_alias_name(new_raw)
        if discord_id is None or not old_norm or not new_norm:
            print(f"Alias rename skipped for guild {guild_id}: invalid entry "
                  f"{entry!r}")
            continue
        if old_norm == new_norm:
            continue
        entries.append({
            "index": index,
            "discord_id": discord_id,
            "old": old_raw,
            "old_norm": old_norm,
            "new": new_norm,
        })
    if not entries:
        return []

    try:
        res = supabase.table("aliases").select(
            "alias_name, discord_id").eq("guild_id", guild_id).execute()
    except Exception as e:
        print(f"Alias rename lookup failed for guild {guild_id}: {e}")
        return []

    tokens = []
    owners = {}
    for i, row in enumerate(res.data or []):
        # Keep the exact stored text for the UPDATE filter (legacy rows may
        # carry stray whitespace); occupancy still compares normalised names.
        raw = str(row.get("alias_name") or "")
        norm = normalise_alias_name(raw)
        discord_id = _rename_int(row.get("discord_id"))
        tokens.append({"discord_id": discord_id, "raw": raw, "norm": norm})
        if norm:
            owners.setdefault(norm, set()).add(i)

    source_by_key = {}
    for i, token in enumerate(tokens):
        if token["discord_id"] is None or not token["norm"]:
            continue
        source_by_key.setdefault((token["discord_id"], token["norm"]), i)

    remaining = {}
    used_sources = set()
    used_targets = set()
    for entry in entries:
        token_index = source_by_key.get((entry["discord_id"], entry["old_norm"]))
        if token_index is None:
            print(f"Alias rename skipped for guild {guild_id}: no alias "
                  f"{entry['old']!r} for member {entry['discord_id']}")
            continue
        if token_index in used_sources:
            print(f"Alias rename skipped for guild {guild_id}: member "
                  f"{entry['discord_id']} already renamed in this batch")
            continue
        if entry["new"] in used_targets:
            print(f"Alias rename skipped for guild {guild_id}: duplicate "
                  f"target name {entry['new']!r}")
            continue
        used_sources.add(token_index)
        used_targets.add(entry["new"])
        entry["token"] = token_index
        remaining[entry["index"]] = entry

    token_raw = {i: token["raw"] for i, token in enumerate(tokens)}
    token_norm = {i: token["norm"] for i, token in enumerate(tokens)}

    def move(token, target_name, ops=None):
        target_norm = normalise_alias_name(target_name)
        current_raw = token_raw[token]
        result = supabase.table("aliases").update(
            {"alias_name": target_name, "managed_by": "auto"}).eq(
            "guild_id", guild_id).eq(
            "discord_id", tokens[token]["discord_id"]).eq(
            "alias_name", current_raw).execute()
        if not (result.data or []):
            raise RuntimeError(
                f"no alias row {current_raw!r} for member "
                f"{tokens[token]['discord_id']}")
        previous_norm = token_norm[token]
        owners.get(previous_norm, set()).discard(token)
        if not owners.get(previous_norm):
            owners.pop(previous_norm, None)
        owners.setdefault(target_norm, set()).add(token)
        token_raw[token] = target_name
        token_norm[token] = target_norm
        if ops is not None:
            ops.append((token, current_raw))

    reserved = set(owners)
    for entry in entries:
        reserved.add(entry["old_norm"])
        reserved.add(entry["new"])
    temp_counter = [0]

    def make_temp():
        while True:
            temp = f"__alias_tmp_{temp_counter[0]}__"
            temp_counter[0] += 1
            if temp not in reserved:
                reserved.add(temp)
                return temp

    applied = []

    while remaining:
        ready = []
        blocked = []
        mover_tokens = {remaining[index]["token"] for index in remaining}
        for index in sorted(remaining):
            entry = remaining[index]
            blockers = set(owners.get(entry["new"], set())) - {entry["token"]}
            if not blockers:
                ready.append(entry)
            elif not blockers <= mover_tokens:
                blocked.append(entry)
        if blocked:
            for entry in blocked:
                print(f"Alias rename skipped for guild {guild_id}: target "
                      f"{entry['new']!r} is already in use")
                remaining.pop(entry["index"], None)
            continue
        if ready:
            entry = ready[0]
            try:
                move(entry["token"], entry["new"])
            except Exception as e:
                print(f"Alias rename failed for guild {guild_id}: "
                      f"{entry['old']!r} -> {entry['new']!r}: {e}")
                remaining.pop(entry["index"], None)
                continue
            _migrate_war_names(guild_id, entry["old_norm"], entry["new"])
            applied.append(entry)
            remaining.pop(entry["index"], None)
            continue

        # Every remaining entry wants a name held by another remaining entry:
        # a swap or a longer cycle. Find one cycle and rotate it through a
        # temporary name slot.
        by_token = {remaining[index]["token"]: index for index in remaining}
        pointer = {}
        for index in sorted(remaining):
            entry = remaining[index]
            blockers = set(owners.get(entry["new"], set())) - {entry["token"]}
            if len(blockers) == 1:
                holder = next(iter(blockers))
                if holder in by_token:
                    pointer[index] = by_token[holder]
        cycle = _rename_cycle(pointer)
        if not cycle:
            for index in sorted(remaining):
                entry = remaining[index]
                print(f"Alias rename skipped for guild {guild_id}: could not "
                      f"order rename of {entry['old']!r} -> {entry['new']!r}")
            remaining.clear()
            break
        first = remaining[cycle[0]]
        ops = []
        failed_cycle = None
        try:
            move(first["token"], make_temp(), ops)
            pending = {index: remaining[index] for index in cycle
                       if index != first["index"]}
            while pending:
                progressed = False
                for index in sorted(pending):
                    entry = pending[index]
                    blockers = set(owners.get(entry["new"], set())) - {
                        entry["token"]}
                    if not blockers:
                        move(entry["token"], entry["new"], ops)
                        pending.pop(index)
                        progressed = True
                        break
                if not progressed:
                    raise RuntimeError("rename cycle could not be ordered")
            blockers = set(owners.get(first["new"], set())) - {first["token"]}
            if blockers:
                raise RuntimeError(
                    f"name {first['new']!r} still occupied after rotation")
            move(first["token"], first["new"], ops)
        except Exception as e:
            failed_cycle = e
        if failed_cycle is not None:
            print(f"Alias rename failed for guild {guild_id}: rename cycle "
                  f"{[remaining[i]['old'] for i in cycle]} could not be "
                  f"applied ({failed_cycle}); rolling back")
            for token, previous_raw in reversed(ops):
                try:
                    move(token, previous_raw)
                except Exception as rollback_error:
                    print(f"Alias rename rollback failed for guild {guild_id}: "
                          f"member {tokens[token]['discord_id']}: "
                          f"{rollback_error}")
            for index in cycle:
                remaining.pop(index, None)
            continue
        cycle_mapping = {remaining[index]["old_norm"]: remaining[index]["new"]
                         for index in cycle}
        for index in cycle:
            applied.append(remaining.pop(index))
        _migrate_war_names_simultaneously(guild_id, cycle_mapping)

    applied.sort(key=lambda entry: entry["index"])
    return [
        {"discord_id": entry["discord_id"], "old": entry["old"],
         "new": entry["new"]}
        for entry in applied
    ]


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

    "removed" is the planned removal list; "removed_entries" holds the rows
    that were actually deleted (a failed delete leaves its row, and its name,
    in place). Returns {"disabled": str|None, "added": [...], "removed": [...],
    "removed_entries": [...], "removed_count": int, "renamed": [...],
    "conflicts": [...], "players": int}.
    """
    result = {"disabled": None, "added": [], "removed": [],
              "removed_entries": [], "removed_count": 0, "renamed": [],
              "conflicts": [], "players": 0}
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
            "alias_name, discord_id, managed_by").eq(
            "guild_id", guild_id).execute()
    except Exception as e:
        print(f"Auto alias lookup failed for guild {guild_id}: {e}")
        result["disabled"] = f"alias lookup failed: {e}"
        return result
    existing = res.data or []
    plan = plan_alias_reconcile(existing, members, player_ids)
    allow = allow_removals and scope.get("captains_ok", True) is not False
    if not allow:
        # Additions are safe on a partial scope; deletions are not (members of
        # the unreadable role/captain signal would look like non-players).
        result["removals_skipped"] = True
        # A rename planned onto a name freed only by a skipped removal would
        # collide with the row that is staying. Re-plan with each would-be
        # removal kept as a name-only placeholder so its name stays occupied.
        remove_keys = set()
        for row in plan["remove"]:
            discord_id = _rename_int(row.get("discord_id"))
            if discord_id is not None:
                remove_keys.add(
                    (discord_id, normalise_alias_name(row.get("alias_name"))))
        planning_existing = []
        for row in existing:
            discord_id = _rename_int(row.get("discord_id"))
            key = ((discord_id, normalise_alias_name(row.get("alias_name")))
                   if discord_id is not None else None)
            if key in remove_keys:
                name = (row.get("alias_name") or "").strip()
                if name:
                    planning_existing.append({"alias_name": name})
            else:
                planning_existing.append(row)
        plan = plan_alias_reconcile(planning_existing, members, player_ids)
    else:
        planning_existing = existing
    added = plan["add"]
    removed = plan["remove"] if allow else []
    renames = plan["rename"]
    rename_conflicts = plan_alias_renames(
        planning_existing, members, player_ids).get("conflicts") or []
    if rename_conflicts:
        print(f"🏷️ Auto alias rename conflict for guild {guild_id}: "
              f"{len(rename_conflicts)} alias(es) keep their old name; "
              "run !alias sync to review")
    result["removed"] = removed
    result["conflicts"] = plan["conflicts"]
    freed_names = {
        (row.get("alias_name") or "").strip().lower()
        for row in removed if row.get("alias_name")
    } | {
        normalise_alias_name(entry.get("old"))
        for entry in renames if entry.get("old")
    }
    # The planner can free a departed or renamed player's name for a new player
    # in the same pass. Those aliases cannot be inserted before the old row is
    # gone: the upsert on (guild_id, alias_name) would collide and silently drop
    # them. So insert every non-reused name first (an add failure still aborts
    # before the destructive half), delete, rename, then insert the freed names.
    add_now = [row for row in added
               if normalise_alias_name(row.get("alias_name")) not in freed_names]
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
                    "managed_by": "auto",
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
            removed_entries = delete_aliases(
                guild_id, removed, return_entries=True) or []
            result["removed_entries"] = removed_entries
            result["removed_count"] = len(removed_entries)
        except Exception as e:
            print(f"Auto alias remove failed for guild {guild_id}: {e}")
            result["disabled"] = f"alias remove failed: {e}"
            result["added"] = add_now
            return result
    if renames:
        # apply_alias_renames logs and skips individual failures; it never
        # raises, so a bad rename must not abort the adds and removals above or
        # the freed-name adds below.
        try:
            result["renamed"] = apply_alias_renames(
                guild_id, renames) or []
        except Exception as e:
            print(f"Auto alias rename failed for guild {guild_id}: {e}")
            result["renamed"] = []
    if add_after_remove:
        # A failed removal or rename leaves its name occupied. Do not report an
        # add that the ignore_duplicates upsert would silently skip.
        try:
            current = supabase.table("aliases").select("alias_name").eq(
                "guild_id", guild_id).execute()
            occupied = {
                normalise_alias_name(row.get("alias_name"))
                for row in current.data or []
            }
            add_after_remove = [
                row for row in add_after_remove
                if normalise_alias_name(row.get("alias_name")) not in occupied
            ]
        except Exception as e:
            print(f"Auto alias add lookup failed for guild {guild_id}: {e}")
            add_after_remove = []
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
