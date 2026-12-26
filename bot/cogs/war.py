import discord
from discord.ext import commands
from datetime import datetime, timezone, timedelta
import os
import re
import time
import asyncio
import traceback
from collections import defaultdict
from database import (
    supabase,
    check_premium_status,
    check_guild_usable,
    feature_denied,
    has_feature,
    is_staff_member,
    is_team_staff,
    ensure_user,
    get_player_alias,
    get_team_by_channel,
    get_team_leads,
    get_team_players,
    get_team_role_id,
    get_war_feature_staff_ids,
)
from absence_logic import format_period, is_active, prune_ended

# Human names for the plan-aware team-limit message.
PLAN_NAMES = {
    "starter_monthly": "Starter",
    "pro_monthly": "Pro",
    "elite_yearly": "Elite",
}

DEFENCE = ("defence", "defense")
PHASE = timedelta(hours=24)        # standard defence phase
ATTACK = timedelta(hours=24)       # attack is always the last 24h
MAX_DEFENCE = timedelta(hours=48)  # Legendary League preparation day
WAR = timedelta(hours=48)          # standard war; fallback for rows without war_end
# Wars store their real end in wars.war_end. Legendary League runs a 48h
# preparation (defence) day followed by the usual 24h attack day; rows written
# before war_end existed keep the original fixed 48h timeline (war_start + WAR).
# The missing list is silent for defence and the first 12h of attack: it only
# appears in the last 12h of the war, when chasing players can still help.
MISSING_WINDOW = timedelta(hours=12)
# How often the bot drains dashboard "send warning ping" requests (`war_pings`).
WARNING_PING_POLL = 20
# A report counts only when it is the whole plain message. Anything longer is chat: the
# bot asks for a clean message instead of logging an attack nobody can verify.
DONE_PLAIN_RE = re.compile(
    r"(?:(\d+)\s+)?attacks?\s+done(?:\s*(\d+)(?:\s*/\s*(\d+))?)?", re.I)
DONE_ANY_RE = re.compile(r"\b(?:(\d+)\s+)?attacks?\s+done\b", re.I)
# Trailing punctuation and a reaction emoji still feel like a plain message to a player.
DONE_DECORATION = " \t\r\n.!?,;:~✅✔👍💪🔥🎯🚀❤\ufe0f"


def upgrade_text(guild_id):
    """Where an unpaid server is sent to upgrade (link omitted if DASHBOARD_URL is unset)."""
    base = os.getenv("DASHBOARD_URL", "").rstrip("/")
    return f"{base}/dashboard/{guild_id}/billing" if base else "the dashboard"


def parse_done_report(content):
    """``(is_plain, count)`` for a message that might report attacks.

    Plain means the report is the whole message: ``attacks done``, ``attacks done
    5``, ``attacks done 4/6`` or ``4 attacks done`` (with trailing punctuation or a
    reaction emoji allowed). ``count`` is None for a bare ``attacks done`` so the
    caller can use the required number, and a hand-typed 0 is treated as the bare
    form too.
    """
    text = (content or "").strip().strip(DONE_DECORATION).strip()
    match = DONE_PLAIN_RE.fullmatch(text)
    if not match:
        return False, None
    count = int(match.group(1) or match.group(2) or 0)
    return True, (count if count > 0 else None)

# Channel reminders for the war timeline, expressed as seconds before
# the war ends (offset, key, human label). "attack_started" is sent by the phase
# switch itself; "war_ended" is sent by finish_war to the staff roles.
PING_SCHEDULE = [
    ("defence_30m", 24 * 3600 + 30 * 60, "Defence ends 30m warning"),
    ("attack_started", 24 * 3600, "Attack started"),
    ("hours_12", 12 * 3600, "12h warning"),
    ("hours_6", 6 * 3600, "6h warning"),
    ("hours_3", 3 * 3600, "3h warning"),
    ("minutes_30", 30 * 60, "30m warning"),
]
PING_OFFSETS = {key: offset for key, offset, _label in PING_SCHEDULE}
WAR_END_KEY = "war_ended"
# Attack-phase reminders that name (and ping) the players who still owe attacks.
ATTACK_REMINDER_TITLES = {
    "hours_12": "12 hours left",
    "hours_6": "6 hours left",
    "hours_3": "3 hours left",
    "minutes_30": "30 minutes left",
}
# An ML war gives a player at most 6 attacks, so a requirement above 6 can never
# be met and would put the whole roster on the missing list forever.
MAX_REQUIRED_ATTACKS = 6
# Whole numbers only: str.isdigit() accepts characters int() rejects ("²"), and
# a count past a war's maximum is a typo, not a report.
DIGITS_RE = re.compile(r"[0-9]{1,3}")
# The war-end timestamp a reminder's embed carries; used to spot old reminders.
WAR_END_TS_RE = re.compile(r"War ends:[*\s]*<t:(\d+):R>")


def attack_report_hint(required=MAX_REQUIRED_ATTACKS):
    """The line every attack-phase ping carries: how to report your attacks.

    The count is shown against the war's own ceiling, so a team that needs only
    3 attacks reads "3/6" rather than implying the war allows only 3.
    """
    needed = int(required or MAX_REQUIRED_ATTACKS)
    return (f'🚨 After completing your {needed}/{MAX_REQUIRED_ATTACKS} attacks, either type '
            '"attacks done" or click the ✅ I attacked button to notify the bot. 🚨')


def reminder_war_end(message):
    """War-end Unix timestamp carried by a reminder message's embed, or None."""
    embeds = getattr(message, "embeds", None)
    if embeds is None:
        embed = getattr(message, "embed", None)
        embeds = [embed] if embed is not None else []
    for embed in embeds or []:
        match = WAR_END_TS_RE.search(getattr(embed, "description", "") or "")
        if match:
            return int(match.group(1))
    return None


def clamp_required(value, default=6):
    """Attack requirement clamped to what a war actually allows (1..6)."""
    try:
        number = int(value)
    except (TypeError, ValueError):
        return default
    return max(1, min(MAX_REQUIRED_ATTACKS, number))


def _sent_keys(war):
    raw = war.get("sent_pings") if war else None
    return set(raw) if isinstance(raw, list) else set()


def _ping_due(war_end, offset):
    return war_end - timedelta(seconds=offset)


def _due_pings(war_end, sent, now, grace=3600):
    """Reminders that are due and not too stale to send (after downtime)."""
    due = []
    for key, offset, label in PING_SCHEDULE:
        if key in sent:
            continue
        due_at = _ping_due(war_end, offset)
        if due_at <= now and (now - due_at).total_seconds() <= grace:
            due.append((key, label, due_at))
    return due


def _expired_pings(war_end, sent, now, grace=3600):
    """Reminder keys too stale to send; record them so the sent counter finishes."""
    expired = []
    for key, offset, _label in PING_SCHEDULE:
        if key in sent:
            continue
        due_at = _ping_due(war_end, offset)
        if due_at <= now and (now - due_at).total_seconds() > grace:
            expired.append(key)
    return expired


def _initial_sent(war_end, now, grace=3600):
    """Mark reminders already missed by more than the grace window so tracking
    a war midway through doesn't spam old reminders."""
    return [
        key for key, offset, _label in PING_SCHEDULE
        if (now - _ping_due(war_end, offset)).total_seconds() > grace
    ]


def _ping_phase_label(offset):
    # The attack-started ping sits exactly at 24h, which is already attack time.
    return "defence" if offset > 24 * 3600 else "attack"

def parse_time(time_str):
    regex = re.compile(r'((?P<days>\d+?)d)?((?P<hours>\d+?)h)?((?P<minutes>\d+?)m)?')
    parts = regex.fullmatch(time_str.lower().replace(" ", ""))
    if not parts: return None
    time_params = {name: int(param) for name, param in parts.groupdict().items() if param}
    if not time_params: return None
    td = timedelta(**time_params)
    return td if td > timedelta(0) else None

def to_utc(s: str) -> datetime:
    if not s: return None
    dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)

def war_end_at(war):
    """Real war end; rows created before ``wars.war_end`` keep the 48h clock."""
    if not war:
        return None
    end = to_utc(war.get("war_end"))
    if end:
        return end
    start = to_utc(war.get("war_start"))
    return start + WAR if start else None


def war_length_at(war):
    """Stored war span; the standard 48h when the row predates ``war_end``."""
    start = to_utc(war.get("war_start")) if war else None
    end = war_end_at(war)
    return end - start if start and end else WAR


def phase_at(start: datetime, now: datetime, war_end: datetime | None = None) -> str:
    """War phase. Attack is always the last 24h; ``war_end`` is the stored real
    end, falling back to the old fixed 48h timeline when it is absent."""
    if not start: return "unknown"
    end = war_end or start + WAR
    if now >= end: return "ended"
    return "attack" if now >= end - ATTACK else "defence"


def phase_bounds(start: datetime, phase: str, war_end: datetime | None = None):
    """(start, end) of the phase that is running at ``phase``."""
    end = war_end or start + WAR
    if phase == "defence": return start, end - ATTACK
    return end - ATTACK, end


def missing_window_starts(start: datetime, war_end: datetime | None = None) -> datetime | None:
    """When the missing list opens: the last 12h of the war."""
    if not start and not war_end:
        return None
    end = war_end or start + WAR
    return end - MISSING_WINDOW


def missing_window_open(start: datetime, now: datetime | None = None,
                        war_end: datetime | None = None) -> bool:
    """True only during the last 12h of the war."""
    if not start and not war_end:
        return False
    end = war_end or start + WAR
    now = now or datetime.now(timezone.utc)
    return end - MISSING_WINDOW <= now < end


def missing_window_eta(start: datetime, now: datetime | None = None,
                       war_end: datetime | None = None) -> str:
    """``"starts in 36h 0m"`` before the window, ``"is live now"`` inside it."""
    if not start and not war_end:
        return ""
    end = war_end or start + WAR
    starts = end - MISSING_WINDOW
    now = now or datetime.now(timezone.utc)
    if starts <= now < end:
        return "is live now"
    return f"starts in {fmt_td(starts - now)}"


def _entry_name(entry):
    """Name of a missing/absent list entry (dict ``{"name": ...}`` or legacy str)."""
    if isinstance(entry, dict):
        return (entry.get("name") or "").strip().lower()
    return str(entry or "").strip().lower()


def _entry_label(entry):
    """Display name of a missing/absent list entry (dict or legacy plain string)."""
    if isinstance(entry, dict):
        return (entry.get("name") or "").strip()
    return str(entry or "").strip()


def _normalise_entries(entries):
    """Upgrade legacy plain-string list entries to ``{"name": ...}`` dicts."""
    return [entry if isinstance(entry, dict) else {"name": _entry_name(entry)}
            for entry in entries or []]


def _entry_identity(entry):
    """``("id", "<id>")`` or ``("name", "<lowercase name>")`` for a list entry."""
    if isinstance(entry, dict):
        discord_id = entry.get("id")
        if discord_id is not None and str(discord_id).strip():
            return ("id", str(discord_id).strip())
    return ("name", _entry_name(entry))


def _sort_entries(entries):
    """De-duplicate by name and sort case-insensitively — clean, stable display order."""
    seen, ordered = set(), []
    for entry in _normalise_entries(entries):
        name = _entry_name(entry)
        if not name or name in seen:
            continue
        seen.add(name)
        ordered.append(entry)
    ordered.sort(key=lambda entry: _entry_label(entry).casefold())
    return ordered


def _entries_equal(left, right):
    """Same list content (order, names and ids), tolerant of int/str ids."""
    left, right = _normalise_entries(left), _normalise_entries(right)
    if len(left) != len(right):
        return False
    return all(
        _entry_name(a) == _entry_name(b) and _entry_identity(a) == _entry_identity(b)
        for a, b in zip(left, right)
    )


def _without_exclusion(war, *names):
    """``missing_excluded`` without the given names — a player who reports again is chased."""
    wanted = {str(name).strip().lower() for name in names if name}
    return [item for item in _normalise_entries(war.get("missing_excluded"))
            if _entry_name(item) not in wanted]


def drop_foreign_entries(entries, roster_ids):
    """Drop list entries whose Discord id is not on this team's roster.

    Absences used to be written into every active war of a guild; this is the
    clean-up for rows already polluted. Entries without an id (legacy manual
    entries) are kept because they cannot be attributed.
    """
    if not roster_ids:
        return list(entries or [])
    roster = {str(i) for i in roster_ids}
    return [entry for entry in entries or []
            if not (isinstance(entry, dict) and entry.get("id") is not None
                    and str(entry.get("id")) not in roster)]


def _carried_absences(entries, now=None):
    """Dated, not-yet-ended absences carried into a fresh war.

    The absence channel stores a player's period on the team's war row even
    between wars, so a leave that spans a war boundary survives the reset.
    Manual (undated) entries are not carried: they excuse only the war they
    were added to.
    """
    carried = []
    for entry in prune_ended(_normalise_entries(entries), now):
        if isinstance(entry, dict) and entry.get("start") and entry.get("end"):
            carried.append(entry)
    return carried


def join_names(items, limit=1000):
    """Sorted, de-duplicated, comma-separated display list (clipped to ``limit``)."""
    text = ", ".join(_entry_label(i) for i in _sort_entries(items))
    return text if len(text) <= limit else text[:limit - 3] + "..."


def format_alias_lines(entries, limit=1000, display=None):
    """Sorted, de-duplicated aliases, one bullet per line.

    ``display`` optionally maps a lower-case alias name to the line to show
    (e.g. ``"sam (<@200>)"`` when that player is being pinged). Returns
    ``(text, shown)``; when the list is clipped the last line is
    ``• …and N more``. Pure, so the exact wording is testable offline.
    """
    ordered = _sort_entries(entries)
    total = len(ordered)
    lines, shown = [], 0
    for entry in ordered:
        label = ((display or {}).get(_entry_name(entry))
                 or discord.utils.escape_mentions(_entry_label(entry)))
        candidate = "\n".join(lines + [f"• {label}"])
        if len(candidate) > limit:
            break
        lines.append(f"• {label}")
        shown += 1

    if shown < total:
        footer = f"• …and {total - shown} more"
        while lines and len("\n".join(lines + [footer])) > limit:
            lines.pop()
            shown -= 1
        if lines:
            return "\n".join(lines + [footer]), shown
        return footer[:limit], shown
    return "\n".join(lines), shown


def split_lines(text, limit=1500):
    """Split a bullet list into messages that each fit ``limit`` characters.

    Pure: every chunk is within ``limit`` and ``split_lines(text) `` rejoins to
    the original. A single over-long line is kept whole (never truncated).
    """
    chunks, current = [], ""
    for line in (text or "").split("\n"):
        if current and len(current) + 1 + len(line) > limit:
            chunks.append(current)
            current = line
        else:
            current = f"{current}\n{line}" if current else line
    if current:
        chunks.append(current)
    return chunks


def reconcile_missing(war, aliases, roster_ids=(), required=6, exempt_absent=True,
                      now=None):
    """Every aliased player who still owes attacks — the auto-filled missing list.

    Pure. One entry per player (a player's several aliases are folded into one
    identity and their attack counts are summed). ``roster_ids`` scopes the
    universe to one team's roster; an empty roster means every alias in the
    server (legacy single-team servers that never linked a team). Absent players
    are left out only while ``exempt_absent`` is on and the absence is active at
    ``now`` (manual ``!war absent add`` entries carry no period and always count;
    a dated entry stops excusing once it ends). Players staff removed by hand
    (``war["missing_excluded"]``) are never re-added. Name-only legacy entries
    that no alias row resolves are kept while they are short.

    The alias rows are the membership source: an existing entry that carries a
    Discord id but no longer owns any alias row (staff deleted the alias, or the
    player was removed from the team) is dropped instead of being chased forever.
    An entry whose label is no longer one of its player's aliases (a rename made
    directly in the database) is relabelled to the current alias, and its attack
    counts are still summed over the old label so a rename never loses credit.

    Entries are ``{"name": <lower-case alias>, "id": <discord id>}`` sorted by
    name, so every announcement and reminder lists them in the same clean order.
    """
    try:
        cap = max(0, int(required or 0))
    except (TypeError, ValueError):
        cap = 0
    if not cap:
        return _sort_entries(war.get("missing_list") or [])

    alias_rows = [row for row in aliases or [] if row.get("discord_id") is not None]

    # With no readable alias universe (query failed, or this channel belongs to
    # no team on a multi-team server) the stored list is left exactly as it is:
    # pruning or relabelling on untrusted data would strip ids and create a
    # permanent duplicate legacy row on the next good pass.
    if not alias_rows:
        return _sort_entries(war.get("missing_list") or [])

    counts = {
        str(name).strip().lower(): int(total or 0)
        for name, total in (war.get("attack_counts") or {}).items()
    }
    absent = {_entry_identity(entry) for entry in war.get("absent_list") or []
              if is_active(entry, now)}
    excluded = {_entry_identity(entry) for entry in war.get("missing_excluded") or []}
    existing = {}
    for entry in _normalise_entries(war.get("missing_list") or []):
        existing.setdefault(_entry_identity(entry), entry)
    roster = {str(value) for value in (roster_ids or ()) if value is not None}

    players = {}  # identity -> {"id": ..., "names": [...], "entry": existing entry}

    def add_player(discord_id, name):
        is_id = discord_id is not None and str(discord_id).strip() != ""
        identity = ("id", str(discord_id).strip()) if is_id else ("name", _entry_name(name))
        player = players.get(identity)
        if player is None:
            player = {"id": discord_id if is_id else None, "names": [], "entry": None}
            players[identity] = player
        if name and _entry_name(name) not in player["names"]:
            player["names"].append(_entry_name(name))
        return identity, player

    alias_ids = set()
    for row in alias_rows:
        discord_id = row.get("discord_id")
        if roster and str(discord_id) not in roster:
            continue
        if discord_id is None:
            continue
        alias_ids.add(str(discord_id).strip())
        identity, player = add_player(discord_id, row.get("alias_name"))
        existing_entry = existing.get(identity)
        if existing_entry is not None:
            player["entry"] = existing_entry

    # Name-only legacy/manual entries (no alias row resolves them) stay tracked.
    # A legacy entry whose name is one of a player's aliases is the same player,
    # not a second row. An entry that carries a Discord id but no longer owns an
    # alias row in this war's universe is dropped: the alias table is the
    # membership source, so a deleted alias must stop being chased (otherwise it
    # is pinged by every reminder and forwarded to the warning list at war end).
    alias_owner = {name: identity for identity, player in players.items()
                   for name in player["names"]}
    for entry in existing.values():
        identity = _entry_identity(entry)
        if identity in players:
            continue
        if identity[0] == "name" and identity[1] in alias_owner:
            continue
        if identity[0] == "id" and alias_ids and identity[1] not in alias_ids:
            continue
        players[identity] = {"id": None, "names": [_entry_name(entry)],
                             "entry": dict(entry)}

    missing = []
    for identity, player in players.items():
        if (identity in excluded
                or any(("name", n) in excluded for n in player["names"])):
            continue
        if exempt_absent and (identity in absent
                              or any(("name", n) in absent for n in player["names"])):
            continue
        entry = player["entry"]
        # Counts are keyed by alias name, and a rename made straight in Supabase
        # leaves them under the old label: credit both the current aliases and
        # the label this war row still holds.
        counted = set(player["names"])
        if entry is not None:
            counted.add(_entry_name(entry))
        total = sum(counts.get(name, 0) for name in counted if name)
        if total >= cap:
            continue
        if entry is not None and _entry_name(entry) in player["names"]:
            missing.append(dict(entry))
            continue
        # Display the alias the attacks were reported under, else the first
        # alphabetically: one stable identity for the dashboard and Discord. A
        # stale label (renamed alias) is replaced by the current alias name.
        reported = next((name for name in player["names"] if counts.get(name)),
                        None)
        label = reported or (sorted(player["names"])[0] if player["names"]
                             else _entry_name(entry))
        row = {"name": label}
        if player["id"] is not None:
            row["id"] = player["id"]
        missing.append(row)

    return _sort_entries(missing)


def _entry_attack_total(entry, counts, alias_names_by_id=None):
    """Attacks credited to one missing-list entry.

    Attack counts are keyed by alias name. Renaming an alias row directly in
    Supabase leaves the old label in ``attack_counts``, so the entry's own name
    and every alias that currently belongs to its Discord user are summed.
    """
    names = {_entry_name(entry)}
    discord_id = entry.get("id") if isinstance(entry, dict) else None
    if discord_id is not None and alias_names_by_id:
        names.update(alias_names_by_id.get(str(discord_id), ()))
    return sum(counts.get(name, 0) for name in names if name)


def _fold_stale_attack_counts(war, aliases):
    """Move attack counts off alias labels that no longer belong to the player.

    A rename made directly in Supabase leaves ``attack_counts`` keyed by the old
    label while the war's lists still record that label with the player's Discord
    id. Fold each such count onto the player's current alias (alphabetically
    first) so totals, the dashboard and every write path agree instead of
    splitting or double-counting one player. Returns ``(counts, changed)``.
    """
    counts = {
        str(name).strip().lower(): int(total or 0)
        for name, total in (war.get("attack_counts") or {}).items()
    }
    current_names, names_by_id = set(), {}
    for row in aliases or []:
        name = (row.get("alias_name") or "").strip().lower()
        if not name:
            continue
        current_names.add(name)
        discord_id = row.get("discord_id")
        if discord_id is not None:
            names_by_id.setdefault(str(discord_id), set()).add(name)

    changed = False
    entries = (
        _normalise_entries(war.get("missing_list") or [])
        + _normalise_entries(war.get("absent_list") or [])
        + _normalise_entries(war.get("missing_excluded") or []))
    for entry in entries:
        discord_id = entry.get("id")
        label = _entry_name(entry)
        if discord_id is None or not label or label in current_names:
            continue
        if label not in counts:
            continue
        owned = names_by_id.get(str(discord_id))
        if not owned:
            continue
        target = sorted(owned)[0]
        counts[target] = counts.get(target, 0) + counts.pop(label)
        changed = True
    return counts, changed


def _short(text, limit):
    """Clip user-provided text to an embed-field-safe length."""
    text = str(text or "").strip() or "No reason"
    return text if len(text) <= limit else text[:limit - 1] + "…"


def warning_ping_content(row, war_end, ended=False, war_start=None):
    """The one-player warning the dashboard's "send warning ping" action posts.

    Kept pure so the exact wording is testable offline: the player's mention,
    their alias and progress, the war's start as a Discord full timestamp (so a
    warning issued after the war ended still names which war it belongs to),
    and the war's end as a relative timestamp. Nothing else is mentioned (no
    @here, no team role). A warning issued after the war ended (from the
    persistent warning list) keeps the same wording and only swaps the
    countdown tail for "The war has ended.". This builder is used only for
    staff-triggered warnings — the scheduled attack reminders are built
    elsewhere and never carry the war-start line.
    """
    # Never let a crafted alias inject a second mention into a warning.
    alias = _short(discord.utils.escape_mentions(row.get("alias_name") or "unknown"), 100)
    attacks = int(row.get("attacks") or 0)
    required = row.get("required")
    progress = f"{attacks}/{int(required)}" if required else str(attacks)
    stamp = int(war_end.timestamp()) if war_end else None
    start_stamp = int(war_start.timestamp()) if war_start else None
    start_line = f"War started <t:{start_stamp}:f>. " if start_stamp else ""
    if ended:
        tail = "The war has ended."
    elif stamp:
        tail = f"<t:{stamp}:R> left"
    else:
        tail = "The war is ending"
    return (
        f"⚠️ <@{int(row['discord_id'])}> — **{alias}** has {progress} attacks "
        f"logged. {start_line}{tail} — complete your attacks!"
    )


# Reasons a queued warning is skipped without posting; anything else (e.g. a
# Discord rejection) is a failure. Kept as one set so the pure outcome builder
# and the send path can never disagree about what "skipped" means.
WARNING_SKIP_REASONS = frozenset({
    "Bad queue row",
    "Channel no longer exists",
    "Channel is not in that server",
    "Server plan is inactive",
    "No war in that channel",
    "Missing war start",
})
WARNING_DISCORD_FAILURE = "Discord rejected the message"


def warning_outcome_payload(ok, reason=None, now=None):
    """The warnings-row update for one queued ping attempt (pure).

    A sent ping stamps pinged_at; a known skip reason records "skipped"; any
    other failure (a Discord rejection or an unexpected exception) records
    "failed". Keeping this pure makes the dashboard contract testable offline.
    """
    if ok:
        when = now or datetime.now(timezone.utc)
        return {
            "ping_status": "sent",
            "pinged_at": when.isoformat(),
            "ping_status_reason": None,
        }
    status = "skipped" if reason in WARNING_SKIP_REASONS else "failed"
    return {"ping_status": status, "ping_status_reason": reason}


MENTION_RE = re.compile(r"<@!?(\d+)>")


def split_targets(raw):
    """Split one staff argument into the players it names.

    ``!war missing add @a @b @c`` arrives as a single argument. Treating the
    whole string as one alias is what produced "No alias <@1> <@2>" even though
    every alias existed. Alias names themselves may contain spaces, so only
    split on boundaries we can be sure of: each @mention, and
    comma/semicolon/newline-separated names.
    """
    text = (raw or "").strip()
    if not text:
        return []
    mentions = [f"<@{mid}>" for mid in MENTION_RE.findall(text)]
    rest = MENTION_RE.sub(" ", text)
    names = [part.strip() for part in re.split(r"[,;\n]+", rest) if part.strip()]
    if not mentions:
        targets = names if len(names) > 1 else [text]
    else:
        targets = mentions + names
    return list(dict.fromkeys(targets))


def _players_text(names):
    return f"{len(names)} {'player' if len(names) == 1 else 'players'}"


def _name_list(names):
    return ", ".join(f"`{name}`" for name in names)


def _reply_lines(lines, limit=1900):
    """One reply for several players, inside Discord's 2000-char message cap."""
    return "\n".join(line for line in lines if line)[:limit]

def progress_bar(current, total, length=20):
    if total == 0: return "░" * length
    fraction = max(0.0, min(1.0, current / total)) 
    filled = int(length * fraction)
    return "█" * filled + "░" * (length - filled)

def fmt_td(td):
    total_seconds = int(td.total_seconds())
    if total_seconds < 0: total_seconds = 0
    hours, remainder = divmod(total_seconds, 3600)
    minutes, _ = divmod(remainder, 60)
    return f"{hours}h {minutes}m"

async def get_war(channel_id, guild_id=None):
    """The war row for a channel; a row owned by another guild counts as absent.

    The bot uses the service role, which bypasses RLS, so tenant isolation is
    enforced by these filters alone. ``wars.channel_id`` is globally unique but
    ``teams.war_channel_id`` is editable, so a channel id from another server can
    reach this lookup.
    """
    res = await asyncio.to_thread(supabase.table("wars").select("*").eq("channel_id", channel_id).limit(1).execute)
    war = res.data[0] if res.data else None
    if (war and guild_id is not None and war.get("guild_id") is not None
            and str(war["guild_id"]) != str(guild_id)):
        print(f"Ignoring war {channel_id}: belongs to guild {war['guild_id']}, not {guild_id}")
        return None
    if war:
        # Rows written by older versions store plain alias strings in these
        # lists; every command below assumes the {"name": ...} shape.
        war["missing_list"] = _normalise_entries(war.get("missing_list"))
        war["absent_list"] = _normalise_entries(war.get("absent_list"))
        war["missing_excluded"] = _normalise_entries(war.get("missing_excluded"))
    return war


async def update_war(channel_id, guild_id, patch, only_active=False):
    """Write a ``wars`` row only when BOTH channel and guild match.

    Every ``wars`` write goes through here: a channel id alone is not proof the
    row belongs to the guild that asked for the change. ``only_active`` adds the
    ``is_active = true`` compare-and-set used to claim a war close.

    A legacy row created before guild scoping can have ``guild_id`` NULL. Such a
    row matches only itself: the write is retried and backfills the guild, so a
    live war is not frozen by the new filter and can never be touched by a
    different server.
    """
    query = supabase.table("wars").update(patch).eq("channel_id", channel_id)
    if guild_id is not None:
        query = query.eq("guild_id", guild_id)
    if only_active:
        query = query.eq("is_active", True)
    res = await asyncio.to_thread(query.execute)
    if res.data or guild_id is None:
        return res
    try:
        check = await asyncio.to_thread(
            supabase.table("wars").select("guild_id")
            .eq("channel_id", channel_id).limit(1).execute)
        if not check.data or check.data[0].get("guild_id") is not None:
            return res  # belongs to another guild: never touch it
        legacy = supabase.table("wars").update(
            {**patch, "guild_id": guild_id}).eq("channel_id", channel_id)
        if only_active:
            legacy = legacy.eq("is_active", True)
        return await asyncio.to_thread(legacy.execute)
    except Exception as e:
        print(f"Legacy war backfill failed for channel {channel_id}: {e}")
        return res

# Short-lived process caches for values every 20s updater tick reads. Keys always
# include the guild (and channel for team-level settings) so tenants never mix.
_ttl_cache = {}


def clear_ttl_cache(*keys):
    """Drop cached premium/settings values (all of them when called bare)."""
    if not keys:
        _ttl_cache.clear()
        return
    for key in keys:
        _ttl_cache.pop(key, None)


async def _fetch_all(builder, step=1000):
    """Read every row of a guild-scoped query; PostgREST stops at 1000 rows."""
    rows, start = [], 0
    while True:
        query = builder()
        has_range = hasattr(query, "range")
        if has_range:
            query = query.range(start, start + step - 1)
        res = await asyncio.to_thread(query.execute)
        data = list(res.data or [])
        rows.extend(data)
        if not has_range or len(data) < step:
            return rows
        start += step


async def _cached(key, ttl, fetch):
    hit = _ttl_cache.get(key)
    now = time.monotonic()
    if hit is not None and now - hit[0] < ttl:
        return hit[1]
    value = await fetch()
    _ttl_cache[key] = (now, value)
    return value


async def premium_ok(guild_id):
    """``check_premium_status`` cached for one updater tick's worth of calls."""
    return await _cached(("premium", guild_id), 60,
                         lambda: asyncio.to_thread(check_premium_status, guild_id))


async def usable_ok(guild_id):
    """True unless the server is blacklisted; free servers still get reminders."""
    try:
        return await _cached(("usable", guild_id), 60,
                             lambda: asyncio.to_thread(check_guild_usable, guild_id))
    except Exception as e:
        print(f"Server check failed for {guild_id}: {e}")
        return False


async def require_premium(ctx):
    """True when the server has a paid plan or trial; otherwise tells the channel.

    War tracking stays free. This guards the paid war automations (absence
    exemptions and the warning system) that sit inside the ``war`` command.
    """
    try:
        ok = await asyncio.to_thread(check_premium_status, ctx.guild.id)
    except Exception as e:
        print(f"Premium check failed for {ctx.guild.id}: {e}")
        await ctx.send("❌ I couldn't check this server's plan right now. Please try again in a minute.")
        return False
    if not ok:
        await ctx.send(
            "🔒 That war automation needs a paid server plan (or an active trial). "
            f"War tracking, reminders and aliases stay free. Upgrade: {upgrade_text(ctx.guild.id)}")
    return ok


async def get_settings(guild_id, channel_id=None):
    """War rules for a channel: the team's settings win over the server defaults."""
    return await _cached(
        ("settings", guild_id, channel_id), 15,
        lambda: _fetch_settings(guild_id, channel_id))


async def _fetch_settings(guild_id, channel_id=None):
    res = await asyncio.to_thread(supabase.table("war_settings").select("*").eq("guild_id", guild_id).limit(1).execute)
    settings = {"attacks_required": 6, "exempt_absent": True, "team": None}
    if res.data:
        row = res.data[0]
        if row.get("attacks_required") is not None:
            settings["attacks_required"] = clamp_required(row["attacks_required"])
        if row.get("exempt_absent") is not None:
            settings["exempt_absent"] = bool(row["exempt_absent"])
    if channel_id is not None:
        try:
            team = await asyncio.to_thread(get_team_by_channel, guild_id, channel_id)
        except Exception:
            team = None
        if team:
            settings["team"] = team
            if team.get("attacks_required") is not None:
                settings["attacks_required"] = clamp_required(team["attacks_required"])
            if team.get("exempt_absent") is not None:
                settings["exempt_absent"] = bool(team["exempt_absent"])
    return settings

async def check_team_limit(guild_id):
    """``(allowed, plan, limit)`` for this guild's active war channels."""
    res = await asyncio.to_thread(
        supabase.table("guilds").select("*").eq("guild_id", guild_id).execute
    )
    row = res.data[0] if res.data else {}
    max_teams = row.get("max_teams") or 1
    plan = row.get("plan") or ""
    active = await asyncio.to_thread(
        supabase.table("wars").select("channel_id").eq("guild_id", guild_id).eq("is_active", True).execute
    )
    return len(active.data) < max_teams, plan, max_teams


def set_player_total(war, alias, discord_id, names, new_total, required,
                     window_open):
    """Set one player's attack total; the single write path for every report.

    Pure: returns ``(attack_counts, missing_list, old_total)``. The player's
    other count keys (second aliases, or a label left over from a rename made
    directly in Supabase) are folded into the canonical alias so one player
    keeps one total. Entries are matched by Discord id as well as name, so a
    list row that still carries an old alias label is removed too.

    The missing list is taken off when the total reaches the requirement. A
    lower total puts the player back on it only while ``window_open`` (the staff
    undo path passes ``False``), never while they are excused.
    """
    key = (alias or "").strip().lower()
    mine_names = {(str(name).strip().lower()) for name in (names or ()) if str(name).strip()}
    mine_names.add(key)
    counts = {str(k).strip().lower(): int(v or 0)
              for k, v in (war.get("attack_counts") or {}).items()}
    old_total = sum(counts.get(name, 0) for name in mine_names)
    for name in mine_names:
        counts.pop(name, None)
    try:
        cap = max(0, int(required or 0))
    except (TypeError, ValueError):
        cap = 0
    try:
        target = max(0, int(new_total))
    except (TypeError, ValueError):
        target = 0
    if cap:
        target = min(target, cap)
    counts[key] = target

    def mine(entry):
        return (_entry_name(entry) in mine_names or (
            discord_id is not None and isinstance(entry, dict)
            and entry.get("id") is not None
            and str(entry.get("id")) == str(discord_id)))

    missing = [dict(entry) if isinstance(entry, dict) else entry
               for entry in _normalise_entries(war.get("missing_list"))]
    excused = any(mine(entry) for entry in _normalise_entries(war.get("absent_list"))
                  if is_active(entry))
    if cap and target >= cap:
        missing = [entry for entry in missing if not mine(entry)]
    elif cap and window_open and not excused and not any(mine(entry) for entry in missing):
        row = {"name": key}
        if discord_id is not None:
            row["id"] = discord_id
        missing.append(row)
    return counts, _sort_entries(missing), old_total


def apply_attack(war, alias, delta, required, player_names=None):
    """Apply one attack delta to a war row (pure, legacy-compatible wrapper).

    Returns ``(attack_counts, missing_list)``. Missing entries are never
    re-added here: the button and text paths pass ``window_open`` explicitly.
    """
    name = (alias or "").strip().lower()
    if not name:
        return (dict(war.get("attack_counts") or {}),
                [dict(entry) if isinstance(entry, dict) else entry
                 for entry in (war.get("missing_list") or [])])
    names = {name} | {str(item).strip().lower() for item in player_names or () if str(item).strip()}
    existing = {str(k).strip().lower(): int(v or 0)
                for k, v in (war.get("attack_counts") or {}).items()}
    old_total = sum(existing.get(n, 0) for n in names)
    counts, missing, _old = set_player_total(
        war, alias, None, player_names, old_total + int(delta), required, False)
    return counts, missing


def log_attack(guild_id, channel_id, war_start, discord_id, alias, delta, source="self",
               message_id=None):
    """Insert one signed attack report into ``war_logs`` (never raises).

    ``message_id`` is the Discord message that carried the self-report; storing
    it lets staff undo the report (❌) even after a bot restart wipes memory.
    """
    try:
        row = {
            "guild_id": guild_id,
            "channel_id": channel_id,
            "war_start": war_start,
            "discord_id": discord_id,
            "player_name": (alias or "").strip().lower(),
            "attacks": int(delta),
            "source": source,
        }
        if message_id is not None:
            row["message_id"] = int(message_id)
        supabase.table("war_logs").insert(row).execute()
    except Exception as e:
        print(f"Failed to log war attack: {e}")


async def _log_attack_safely(*args, **kwargs):
    """Write a war-log row; a logging failure must never break the attack path."""
    try:
        await asyncio.to_thread(log_attack, *args, **kwargs)
    except Exception as e:
        print(f"Failed to log war attack: {e}")


def _war_start_matches(stored, current):
    """True when a stored war clock is the current one (NULL means "unknown").

    ``stored`` may be the raw column value from Postgres or the value carried by
    an in-memory entry; the comparison is timezone-aware so ``Z`` and
    ``+00:00`` spellings of the same instant still match.
    """
    if stored is None:
        return True
    try:
        stored = stored if isinstance(stored, datetime) else to_utc(stored)
        current = current if isinstance(current, datetime) else to_utc(current)
    except (TypeError, ValueError):
        return False
    return stored is not None and stored == current


def _load_persisted_undo_entry(message_id):
    """Rebuild a ``done_replies`` entry from war_logs after a restart.

    The report's message id is stored with its self-report row, so the newest
    row carrying that id is the report staff want to undo. Returns ``None``
    (i.e. behaves like "no undo") when the row is missing or the database read
    fails — this helper never raises.
    """
    try:
        res = (supabase.table("war_logs")
               .select("player_name, discord_id, war_start, source")
               .eq("message_id", message_id)
               .order("created_at", desc=True)
               .limit(1)
               .execute())
        rows = res.data or []
        if not rows:
            return None
        row = rows[0]
        name = (row.get("player_name") or "").strip().lower()
        if not name:
            return None
        return {
            "name": name,
            "id": row.get("discord_id"),
            "war_start": row.get("war_start"),
        }
    except Exception as e:
        print(f"Failed to load the persisted war undo: {e}")
        return None


def _clear_persisted_undo_marker(message_id):
    """Forget the stored report marker so a second ❌ cannot undo twice.

    Never raises: a failed clear leaves the marker in place, which at worst
    costs one extra undo attempt, never a broken reaction handler.
    """
    try:
        (supabase.table("war_logs")
         .update({"message_id": None})
         .eq("message_id", message_id)
         .execute())
    except Exception as e:
        print(f"Failed to clear the persisted war undo: {e}")


class CustomAttackModal(discord.ui.Modal, title="How many attacks?"):
    """Private pop-up asking the exact number of attacks the player has done.

    Only the player who opened it sees the answer, so the war channel stays
    clean. ``prompt`` is the DM (or fallback channel message) that asked the
    question; it is deleted once the count is in. A button press from a reminder
    opens this modal directly and has no prompt.
    """

    amount = discord.ui.TextInput(
        label="How many attacks have you done?",
        placeholder="e.g. 4",
        min_length=1,
        max_length=3,
        required=True,
    )

    def __init__(self, cog=None, prompt=None):
        super().__init__(timeout=300)
        self.cog = cog
        self.prompt = prompt

    async def on_submit(self, interaction):
        raw = (self.amount.value or "").strip()
        if not DIGITS_RE.fullmatch(raw):
            if self.cog is not None:
                await self.cog._reply_ephemeral(
                    interaction, "❌ Enter a whole number, e.g. `4`.")
            return
        if self.cog is not None:
            # Reading the war, team and settings takes longer than Discord's 3s
            # interaction window, so acknowledge before the slow work starts.
            await self.cog._ack_ephemeral(interaction)
        if self.prompt is not None:
            try:
                await self.prompt.delete()
            except Exception:
                pass
            self.prompt = None
        if self.cog is not None:
            await self.cog._handle_attack_press(interaction, count=int(raw))


class CountPromptView(discord.ui.View):
    """How many attacks did you do? A prompt for a bare report or a ✅ tap.

    Only the player being asked may open the private count modal. A button press
    (an interaction) gets the question as an ephemeral message only that player
    can see; a typed ``attacks done`` cannot carry an ephemeral reply in Discord,
    so that one-line question is posted in the war channel and the answer stays
    private behind the modal. Nothing is recorded until the count is submitted —
    the bot never assumes 6.
    """

    def __init__(self, cog=None, author_id=None):
        # Long enough to answer after the in-game battle ends, instead of the old
        # 45s window that made players miss the question and stay uncounted.
        super().__init__(timeout=900)
        self.cog = cog
        self.author_id = author_id
        self.prompt = None

    async def on_timeout(self):
        if self.prompt is not None:
            try:
                await self.prompt.delete()
            except Exception:
                pass
            self.prompt = None

    @discord.ui.button(label="Enter count", style=discord.ButtonStyle.primary)
    async def enter_count(self, interaction, button):
        if self.author_id is not None and interaction.user.id != self.author_id:
            try:
                await interaction.response.send_message(
                    "Only the player who reported can answer this.", ephemeral=True)
            except Exception:
                pass
            return
        await interaction.response.send_modal(
            CustomAttackModal(self.cog, prompt=self.prompt))


class AttackView(discord.ui.View):
    """The persistent attack button attached to the last-12h reminder pings.

    ``✅ I attacked`` no longer assumes "all attacks": it sends the player an
    ephemeral "how many attacks have you done?" question, private to them, and
    the button there opens the count modal so partial counts are recorded
    correctly. ``✏️ Custom`` does the same.

    ``timeout=None`` plus the fixed ``custom_id`` values let Discord re-attach
    presses to buttons on a reminder that was posted before a bot restart, as
    long as the view is registered again on startup (see cog_load).
    """

    def __init__(self, cog=None):
        super().__init__(timeout=None)
        self.cog = cog

    @discord.ui.button(label="✅ I attacked", style=discord.ButtonStyle.success,
                       custom_id="war:i_attacked")
    async def i_attacked(self, interaction, button):
        if self.cog is None:
            return
        await self.cog._ack_ephemeral(interaction)
        allowed, reason, _war = await self.cog._attack_prompt_guard(interaction)
        if not allowed:
            return await self.cog._reply_ephemeral(interaction, reason)
        await self.cog._ask_for_count(
            interaction.user, interaction.channel, interaction=interaction)

    @discord.ui.button(label="✏️ Custom", style=discord.ButtonStyle.secondary,
                       custom_id="war:custom_attacks")
    async def custom_attacks(self, interaction, button):
        if self.cog is None:
            return
        await self.cog._ack_ephemeral(interaction)
        allowed, reason, _war = await self.cog._attack_prompt_guard(interaction)
        if not allowed:
            return await self.cog._reply_ephemeral(interaction, reason)
        await self.cog._ask_for_count(
            interaction.user, interaction.channel, interaction=interaction)


class WarTracker(commands.Cog):
    def __init__(self, bot):
        self.bot = bot
        self.status_tasks = {}
        self.ping_tasks = {}
        self.done_replies = {}  
        self.locks = defaultdict(asyncio.Lock)
        self.board_locks = defaultdict(asyncio.Lock)
        # Serializes start_timer only: it calls _sync_missing (which takes the
        # channel lock), so it must not use the same non-reentrant lock.
        self.start_locks = defaultdict(asyncio.Lock)
        # (channel_id, user_id) -> last "how many attacks?" prompt message.
        self.pending_prompts = {}
        # (channel_id, ping_key) -> failed reminder attempts (capped).
        self.ping_failures = {}
        self.board_updated = {}
        self._warning_ping_task = None
        # Last time each war channel's missing list was reconciled with its roster.
        self.missing_synced = {}
        # discord.py >= 2.6 needs a running event loop to build a ui.View, so
        # the persistent view is created lazily from the async command paths
        # (cog __init__ runs on the event loop in production, but tests build
        # the cog synchronously).
        self._attack_view = None

    @property
    def attack_view(self):
        if self._attack_view is None:
            self._attack_view = AttackView(self)
        return self._attack_view
        
    def register_persistent_views(self):
        """Register the fixed-custom_id views so messages survive a restart."""
        self.bot.add_view(self.attack_view)

    async def cog_load(self):
        self.register_persistent_views()
        self._restore_task = asyncio.create_task(self.restore_events())
        self._warning_ping_task = asyncio.create_task(self._warning_ping_loop())

    def cog_unload(self):
        for t in [*self.status_tasks.values(), *self.ping_tasks.values()]:
            t.cancel()
        if self._warning_ping_task:
            self._warning_ping_task.cancel()
            self._warning_ping_task = None

    async def restore_events(self):
        await self.bot.wait_until_ready()
        try:
            res = await asyncio.to_thread(
                supabase.table("wars").select("*").eq("is_active", True).execute)
        except Exception as e:
            print(f"Error restoring wars: {e}")
            return
        now = datetime.now(timezone.utc)
        for war in res.data or []:
            channel_id = war.get("channel_id")
            try:
                start = to_utc(war.get("war_start"))
                if not start:
                    continue
                channel = self.bot.get_channel(channel_id)
                if channel is None:
                    channel = await self.bot.fetch_channel(channel_id)
                # A war row must belong to the guild that owns the channel: a
                # stale row from another server must never be resumed here.
                channel_guild_id = getattr(getattr(channel, "guild", None), "id", None)
                if war.get("guild_id") is not None and str(war["guild_id"]) != str(channel_guild_id):
                    print(f"Skipping war {channel_id}: guild mismatch")
                    continue

                current = phase_at(start, now, war_end_at(war))
                if current == "ended":
                    # finish_war returns False on a transient failure: keep the
                    # war active and let the updater retry every 60s.
                    if await self.finish_war(channel_id, channel):
                        continue
                # Do not advance the stored phase here: status_updater detects the
                # defence -> attack switch, records it and announces it, so the
                # announcement is not lost when the bot was offline at the switch.
                self.status_tasks[channel_id] = asyncio.create_task(
                    self.status_updater(channel_id, channel)
                )
            except Exception as e:
                print(f"Could not restore war in {channel_id}: {e}")

    @commands.command(name="war")
    @commands.guild_only()
    async def war_group(self, ctx, action: str = None, subaction: str = None, *, args: str = None):
        action = (action or "").lower()
        # Aliases are stored lower-case anyway; lower-casing subcommands keeps
        # "!war set ROLE @Role" working like every other subcommand.
        subaction = subaction.lower() if subaction else subaction
        if not action: return await ctx.send("Usage: `!war help`")
        if action == "help": return await self.show_help(ctx)
        if action == "status": return await self.show_status(ctx)
        if action == "missing": return await self.war_missing(ctx, subaction, args)
        if action in ("absent", "absence"): return await self.war_absent(ctx, subaction, args)
        if action == "report": return await self.war_report(ctx)
        if action in ("cancel", "reset"): return await self.cancel_war(ctx)
        if action in ("board", "live"): return await self.war_board(ctx, subaction)
        if action in ("warning", "warn"): return await self.war_warning(ctx, subaction, args)
        if action == "attacks":
            # ``subaction`` swallows the first word (the player name); re-join it
            # with the rest so both "!war attacks Sam 6" and
            # "!war attacks Sam | 6" reach the parser intact.
            parts = [p for p in (subaction, args) if p]
            return await self.war_attacks(ctx, " ".join(parts))
        if action == "check": return await self.war_check(ctx)
        if action == "set":
            if subaction in ("role", "teamrole", "team-role"):
                if not await is_team_staff(ctx.author, ctx.channel.id, "war"):
                    return await ctx.send(feature_denied("war"))
                return await self.set_team_role(ctx, args)
            team = await asyncio.to_thread(get_team_by_channel, ctx.guild.id, ctx.channel.id)
            usage = "Usage: `!war set attacks <number>`, `!war set exempt on|off` or `!war set role @Role`"
            if subaction == "attacks":
                if not args or not args.strip().isdigit() or int(args.strip()) < 1:
                    return await ctx.send(usage)
                value = int(args.strip())
                if value > MAX_REQUIRED_ATTACKS:
                    return await ctx.send(
                        f"❌ Required attacks must be between 1 and {MAX_REQUIRED_ATTACKS} "
                        "(a war only allows 6 attacks per player).")
                if team:
                    if not await is_team_staff(ctx.author, ctx.channel.id, "war"):
                        return await ctx.send(feature_denied("war"))
                    await asyncio.to_thread(
                        supabase.table("teams").update({"attacks_required": value})
                        .eq("id", team["id"]).execute)
                    clear_ttl_cache(("settings", ctx.guild.id, ctx.channel.id))
                    return await ctx.send(
                        f"✅ Required attacks for **{team.get('name')}** updated to **{value}**.")
                if not await has_feature(ctx.author, "war"):
                    return await ctx.send(feature_denied("war"))
                await asyncio.to_thread(
                    supabase.table("war_settings").upsert(
                        {"guild_id": ctx.guild.id, "attacks_required": value},
                        on_conflict="guild_id").execute)
                clear_ttl_cache(("settings", ctx.guild.id, ctx.channel.id),
                                ("settings", ctx.guild.id, None))
                return await ctx.send(
                    f"✅ Server default required attacks updated to **{value}**.")
            if subaction in ("exempt", "absence", "absent"):
                raw = (args or "").strip().lower()
                if raw not in ("on", "off", "true", "false", "yes", "no"):
                    return await ctx.send(usage)
                enabled = raw in ("on", "true", "yes")
                if team:
                    if not await is_team_staff(ctx.author, ctx.channel.id, "war"):
                        return await ctx.send(feature_denied("war"))
                    await asyncio.to_thread(
                        supabase.table("teams").update({"exempt_absent": enabled})
                        .eq("id", team["id"]).execute)
                    clear_ttl_cache(("settings", ctx.guild.id, ctx.channel.id))
                    state = "exempt" if enabled else "counted as missing"
                    return await ctx.send(
                        f"✅ Absent players for **{team.get('name')}** are now **{state}**.")
                if not await has_feature(ctx.author, "war"):
                    return await ctx.send(feature_denied("war"))
                await asyncio.to_thread(
                    supabase.table("war_settings").upsert(
                        {"guild_id": ctx.guild.id, "exempt_absent": enabled},
                        on_conflict="guild_id").execute)
                clear_ttl_cache(("settings", ctx.guild.id, ctx.channel.id),
                                ("settings", ctx.guild.id, None))
                state = "exempt" if enabled else "counted as missing"
                return await ctx.send(
                    f"✅ Server default: absent players are now **{state}**.")
            if not await has_feature(ctx.author, "war"):
                return await ctx.send(feature_denied("war"))
            return await ctx.send(usage)
            
        if action in ("defence", "defense", "attack"):
            if not await is_team_staff(ctx.author, ctx.channel.id, "war"):
                return await ctx.send(feature_denied("war"))
            if subaction != "ends" or not args: return await ctx.send(f"Usage: `!war {action} ends <time>`")
            return await self.start_timer(ctx, action, args)

        await ctx.send("❌ Unknown war action. Use `!war help`.")

    async def _missing_universe(self, guild_id, channel_id):
        """``(alias_rows, roster_ids, team, skipped, aliases_ok)`` for this channel.

        A linked team scopes the list to its roster; a server with no teams at
        all (legacy single-team setup) falls back to every alias in the guild.
        When the guild has teams but this channel is not linked to one, the
        channel is left manual: seeding every alias there would pull other
        teams' players into the wrong channel.
        """
        team = await asyncio.to_thread(get_team_by_channel, guild_id, channel_id)
        try:
            teams = await asyncio.to_thread(
                lambda: supabase.table("teams").select("id")
                .eq("guild_id", guild_id).limit(1).execute())
            has_teams = bool(teams.data)
        except Exception as e:
            print(f"Team lookup failed for channel {channel_id}: {e}")
            has_teams = team is not None

        roster = set()
        if team:
            roster = set(await asyncio.to_thread(
                get_team_players, guild_id, team["id"]))
        elif has_teams:
            # Channel left manual on a multi-team server: not an error, but there
            # is no alias universe to reconcile against.
            return [], set(), None, 0, False

        try:
            alias_rows_raw = await _fetch_all(
                lambda: supabase.table("aliases")
                .select("alias_name, discord_id")
                .eq("guild_id", guild_id))
            aliases_ok = True
        except Exception as e:
            print(f"Alias lookup failed for channel {channel_id}: {e}")
            alias_rows_raw = []
            aliases_ok = False
        roster_str = {str(i) for i in roster}
        alias_rows = [
            row for row in alias_rows_raw
            if not roster or str(row.get("discord_id")) in roster_str
        ]
        owners = {str(row.get("discord_id")) for row in alias_rows
                  if row.get("discord_id") is not None}
        skipped = len({str(i) for i in roster} - owners)
        return alias_rows, roster, team, skipped, aliases_ok

    async def _sync_missing(self, guild_id, channel_id, war=None, **kwargs):
        """Reconcile under the channel lock (reports may be writing meanwhile).

        Button and text reports hold the same lock; the 60s sync used to run
        unlocked and could persist a list computed before a just-finished report,
        wiping it. No caller holds the lock today, and ``asyncio.Lock`` is not
        reentrant, so keep it that way.
        """
        async with self.locks[channel_id]:
            fresh = await get_war(channel_id, guild_id)
            return await self._sync_missing_locked(
                guild_id, channel_id, fresh or war, **kwargs)

    async def _sync_missing_locked(self, guild_id, channel_id, war=None, required=None,
                                   exempt_absent=None, persist=True, force=False):
        """Reconcile the war's missing list with who still owes attacks.

        The list is silent until the last :data:`MISSING_WINDOW` of the war:
        before the window it is persisted empty (stale rows are cleared) and no
        player is auto-added. Inside the window every rostered alias who still
        owes attacks is listed. ``force`` bypasses the window so war end can
        compute the final list for the warning forward.

        Ended dated absences are pruned from ``absent_list`` on every pass (and
        that change is persisted), so a player is chased again once their
        absence is over. Returns ``(entries, skipped, team)``.
        """
        if war is None:
            war = await get_war(channel_id, guild_id)
        if not war:
            return [], 0, None
        now = datetime.now(timezone.utc)
        absent_before = _normalise_entries(war.get("absent_list"))
        absent_kept = prune_ended(absent_before, now)
        absent_changed = absent_kept != absent_before
        if absent_changed:
            war = {**war, "absent_list": absent_kept}

        async def _persist(update):
            try:
                await update_war(channel_id, guild_id, update)
                war.update(update)
                return True
            except Exception as e:
                print(f"Missing list sync failed in {channel_id}: {e}")
                return False

        if required is None or exempt_absent is None:
            cfg = await get_settings(guild_id, channel_id)
            required = cfg["attacks_required"] if required is None else required
            exempt_absent = cfg["exempt_absent"] if exempt_absent is None else exempt_absent
        start = to_utc(war.get("war_start"))
        if not start:
            # A row without a timeline is not safe to prune: keep it as it is.
            if persist and absent_changed:
                await _persist({"absent_list": absent_kept})
            return list(war.get("missing_list") or []), 0, None
        if not force and not missing_window_open(start, now, war_end_at(war)):
            changed = bool(_normalise_entries(war.get("missing_list")))
            if persist and (changed or absent_changed):
                update = {}
                if changed:
                    update["missing_list"] = []
                if absent_changed:
                    update["absent_list"] = absent_kept
                await _persist(update)
            return [], 0, None

        alias_rows, roster, team, skipped, aliases_ok = await self._missing_universe(
            guild_id, channel_id)
        if roster and aliases_ok:
            # Absences written before team scoping can belong to another team:
            # a row on this board whose id is not on this roster is pollution.
            kept_absent = drop_foreign_entries(absent_kept, roster)
            if kept_absent != absent_kept:
                absent_kept = kept_absent
                absent_changed = True
                war = {**war, "absent_list": absent_kept}
        if not aliases_ok:
            # Never rewrite a war on a failed/unscoped alias read: that would
            # strip ids from the stored list (and duplicate them on recovery).
            if persist and absent_changed:
                await _persist({"absent_list": absent_kept})
            return list(war.get("missing_list") or []), skipped, team
        counts, counts_changed = _fold_stale_attack_counts(war, alias_rows)
        if counts_changed:
            war = {**war, "attack_counts": counts}
        entries = reconcile_missing(
            war, alias_rows, roster_ids=roster, required=required,
            exempt_absent=exempt_absent, now=now)
        changed = not _entries_equal(entries, war.get("missing_list") or [])
        if persist and (changed or counts_changed or absent_changed):
            update = {}
            if changed:
                update["missing_list"] = entries
            if counts_changed:
                update["attack_counts"] = counts
            if absent_changed:
                update["absent_list"] = absent_kept
            await _persist(update)
        return entries, skipped, team

    @staticmethod
    def _missing_window_note(start, now=None, war_end=None):
        """What the war-start embed says about the (deliberately empty) list."""
        return (f"The missing list {missing_window_eta(start, now, war_end)} — it only "
                f"shows players in the last {int(MISSING_WINDOW.total_seconds() // 3600)}h "
                "of the war.")

    async def start_timer(self, ctx, phase, time_str):
        async with self.start_locks[ctx.channel.id]:
            td = parse_time(time_str)
            if not td: return await ctx.send("❌ Invalid time. Use `2d`, `20h` or `1h30m`.")
            if phase in DEFENCE and td > MAX_DEFENCE:
                return await ctx.send("❌ Time left in defence cannot exceed 48 hours.")
            if phase not in DEFENCE and td > ATTACK:
                return await ctx.send("❌ Time left in attack cannot exceed 24 hours.")

            now = datetime.now(timezone.utc)
            existing_war = await get_war(ctx.channel.id, ctx.guild.id)
            # A row can exist for this channel under another guild when a staff member
            # pointed a team at another server's channel id. Never upsert over it.
            try:
                raw = await asyncio.to_thread(
                    supabase.table("wars").select("guild_id")
                    .eq("channel_id", ctx.channel.id).limit(1).execute)
                owner = raw.data[0].get("guild_id") if raw.data else None
                if owner is not None and str(owner) != str(ctx.guild.id):
                    return await ctx.send(
                        "❌ This channel is registered to another server. Contact support.")
            except Exception as e:
                print(f"War owner lookup failed for channel {ctx.channel.id}: {e}")

            # A war row can still be is_active=True when its timeline already
            # ended (the bot was offline at the end). Finish that war first so its
            # final missing list is announced/persisted, then start a fresh war
            # instead of re-basing the finished one's clock and lists.
            if (existing_war and existing_war.get("is_active")
                    and phase_at(to_utc(existing_war.get("war_start")), now,
                                 war_end_at(existing_war)) == "ended"):
                if not await self.finish_war(ctx.channel.id, ctx.channel):
                    return await ctx.send(
                        "❌ Could not close the previous war (database error), so no new "
                        "war was started. Try again in a moment.")
                existing_war = await get_war(ctx.channel.id, ctx.guild.id)

            if not existing_war or not existing_war.get("is_active"):
                allowed, plan, max_teams = await check_team_limit(ctx.guild.id)
                if not allowed:
                    plan_name = PLAN_NAMES.get(plan, "current")
                    return await ctx.send(
                        f"❌ **Team limit reached!** Your **{plan_name}** plan allows "
                        f"**{max_teams}** active team(s). Upgrade on the dashboard to add more.")

            # The command argument is the time left in the phase the staff member
            # names. Attack is always the last 24h; defence is 24h normally and 48h
            # in Legendary League, so the real war end is stored (wars.war_end) and
            # war_start is back-dated for display/identity. Re-basing an active war
            # keeps its 48h defence.
            existing_span = war_length_at(existing_war) if (
                existing_war and existing_war.get("is_active")) else WAR
            legendary = existing_span > WAR
            if phase in DEFENCE:
                war_end = now + td + ATTACK
                defence_len = (MAX_DEFENCE if (td > PHASE or legendary)
                               else PHASE)
                war_start = war_end - defence_len - ATTACK
            else:
                war_end = now + td
                war_start = war_end - (MAX_DEFENCE + ATTACK if legendary else WAR)

            current_phase = phase_at(war_start, now, war_end)

            saved = False
            try:
                war_data = {
                    "guild_id": ctx.guild.id,
                    "channel_id": ctx.channel.id,
                    "war_start": war_start.isoformat(),
                    "war_end": war_end.isoformat(),
                    "phase": current_phase,
                    "is_active": True,
                }
                fresh_war = not existing_war or not existing_war.get("is_active")
                if fresh_war:
                    # The missing list stays silent until the last 12h of the war:
                    # a fresh war never seeds the roster. If tracking starts inside
                    # that window, the sync below fills it straight away.
                    war_data["missing_list"] = []
                    war_data["missing_excluded"] = []
                    # Leave periods that outlive the previous war (or were
                    # posted between wars) carry into this one; manual entries
                    # do not.
                    war_data["absent_list"] = _carried_absences(
                        existing_war.get("absent_list")) if existing_war else []
                    war_data["attack_counts"] = {}
                    war_data["status_message_id"] = None
                    # A team's channel keeps its role across wars: the staff member
                    # configured it once for this channel, not for one war. An
                    # existing wars.team_role_id still wins; a fresh channel falls
                    # back to the team settings (configured from the dashboard).
                    team_role_id = existing_war.get("team_role_id") if existing_war else None
                    if not team_role_id:
                        team_role_id = await asyncio.to_thread(
                            get_team_role_id, ctx.guild.id, ctx.channel.id)
                    war_data["team_role_id"] = team_role_id
                    # Starting mid-war: don't fire reminders whose window already
                    # passed by more than the grace period.
                    initial = _initial_sent(war_end, now)
                    if current_phase == "attack" and "attack_started" not in initial:
                        initial.append("attack_started")
                    war_data["sent_pings"] = initial
                else:
                    # The war start (and therefore every reminder time) is being
                    # re-based, so the old sent_pings no longer apply. Recompute from
                    # the new timeline instead of muting reminders that belong to it.
                    initial = _initial_sent(war_end, now)
                    if current_phase == "attack" and "attack_started" not in initial:
                        initial.append("attack_started")
                    war_data["sent_pings"] = initial
                    war_data["status_message_id"] = existing_war.get("status_message_id")
                    war_data["team_role_id"] = existing_war.get("team_role_id")

                await asyncio.to_thread(supabase.table("wars").upsert(war_data, on_conflict="channel_id").execute)
                saved = True

                war = await get_war(ctx.channel.id, ctx.guild.id)
                if war and fresh_war and missing_window_open(war_start, now, war_end):
                    # Tracking started inside the last 12h: the list opens at once.
                    await self._sync_missing(ctx.guild.id, ctx.channel.id, war)

                if ctx.channel.id in self.status_tasks: self.status_tasks[ctx.channel.id].cancel()
                self.board_updated.pop(ctx.channel.id, None)
                self.status_tasks[ctx.channel.id] = asyncio.create_task(
                    self.status_updater(ctx.channel.id, ctx.channel)
                )

                total_hours = int((war_end - war_start).total_seconds() // 3600)
                attack_hours = int(ATTACK.total_seconds() // 3600)
                phase_end = war_end - ATTACK if current_phase == "defence" else war_end
                try:
                    live_board = await premium_ok(ctx.guild.id)
                except Exception:
                    live_board = False
                embed = discord.Embed(title="✅ War tracking started", color=discord.Color.blue())
                embed.add_field(name="War clock", value=f"{fmt_td(war_end - now)} left ({total_hours}h → 0h)", inline=True)
                embed.add_field(name=current_phase.title(), value=f"{fmt_td(phase_end - now)} left", inline=True)
                embed.add_field(name="Phase ends", value=f"<t:{int(phase_end.timestamp())}:R>", inline=True)
                embed.add_field(name="War ends", value=f"<t:{int(war_end.timestamp())}:R>", inline=True)
                if fresh_war:
                    embed.add_field(name="Missing list",
                                    value=self._missing_window_note(war_start, now, war_end),
                                    inline=False)
                else:
                    embed.add_field(
                        name="Same war re-based",
                        value=("The current war's timer was updated and every report and "
                               "missing entry was kept. To start a brand-new war instead, "
                               "run `!war cancel` first."),
                        inline=False)
                board_note = ("Live board updates every minute." if live_board
                              else "Live board refreshes are paid; reminders post automatically.")
                embed.set_footer(text=f"Defence = {total_hours}h → {attack_hours}h left · Attack = {attack_hours}h → 0h left. {board_note}")
                await ctx.send(embed=embed)
                war = await get_war(ctx.channel.id, ctx.guild.id)
                if war:
                    await self.upsert_board(ctx.channel.id, ctx.channel, war)
                    self.board_updated[ctx.channel.id] = time.monotonic()
            except Exception:
                traceback.print_exc()
                if not saved:
                    # The client can lose the response after Postgres committed;
                    # trust the row over the exception before saying nothing changed.
                    try:
                        current = await get_war(ctx.channel.id, ctx.guild.id)
                        saved = bool(
                            current and current.get("is_active")
                            and _war_start_matches(current.get("war_start"), war_start)
                        )
                    except Exception:
                        saved = False
                if saved:
                    await ctx.send(
                        "⚠️ War tracking was saved, but the channel update failed. "
                        "The war is running — check the channel before starting it again.")
                else:
                    await ctx.send(
                        "❌ Could not start war tracking (database error). "
                        "Nothing was changed — try again in a moment.")


    async def war_board(self, ctx, subaction):
        """Create/refresh the live board, or stop it with `!war board stop`."""
        if not await is_team_staff(ctx.author, ctx.channel.id, "war"):
            return await ctx.send(feature_denied("war"))
        sub = (subaction or "").lower()
        war = await get_war(ctx.channel.id, ctx.guild.id)
        if sub in ("stop", "off", "remove", "delete"):
            if war:
                await update_war(
                    ctx.channel.id, ctx.guild.id, {"status_message_id": -1})
                message_id = war.get("status_message_id")
                if message_id:
                    try:
                        message = await ctx.channel.fetch_message(int(message_id))
                        await message.edit(embed=discord.Embed(
                            title="🛑 Live war board stopped",
                            description="Use `!war board` to start a new live board.",
                            color=discord.Color.light_grey(),
                        ))
                    except Exception:
                        pass
            self.board_updated.pop(ctx.channel.id, None)
            return await ctx.send("🛑 Live war board stopped.")
        if not await require_premium(ctx):
            return
        if not war or not war.get("is_active"):
            return await ctx.send("ℹ️ No active war here. Start one with `!war defence ends <time>`.")
        # Force a fresh board (the old one keeps its last state).
        await update_war(
            ctx.channel.id, ctx.guild.id, {"status_message_id": None})
        war["status_message_id"] = None
        await self.upsert_board(ctx.channel.id, ctx.channel, war)
        self.board_updated[ctx.channel.id] = time.monotonic()
        await ctx.send("📌 Live war board started — it refreshes automatically every minute.")

    def _can_mention_here(self, channel):
        me = getattr(getattr(channel, "guild", None), "me", None)
        return bool(me and channel.permissions_for(me).mention_everyone)

    def _team_role(self, channel, war):
        role_id = war.get("team_role_id") if war else None
        guild = getattr(channel, "guild", None)
        if not role_id or guild is None:
            return None
        try:
            return guild.get_role(int(role_id))
        except (AttributeError, TypeError, ValueError):
            return None

    def _announcement_mentions(self, channel, war=None, allow_users=False,
                               channel_ping=True, role_ping=True):
        """Pings belong to announcements only.

        A configured team role is used first, so separate team channels ping
        their own role; otherwise @here is used when the bot may mention
        everyone. ``allow_users`` lets a caller put player mentions in the
        content (the 12h reminder) without also prefixing them here — that
        would notify each player twice. Player-targeted attack reminders pass
        ``role_ping=False``: pinging the whole team role nags players who have
        already done their attacks. Command replies and board edits never ping.
        """
        parts = []
        role = self._team_role(channel, war) if role_ping else None
        used_here = False
        if role is not None:
            parts.append(role.mention)
        elif channel_ping and self._can_mention_here(channel):
            parts.append("@here")
            used_here = True
        if not parts and not allow_users:
            return None, discord.AllowedMentions.none()
        allowed = discord.AllowedMentions(
            roles=role is not None, users=allow_users, everyone=used_here,
        )
        return (" ".join(parts) if parts else None), allowed

    def _mentionable_ids(self, guild, ids):
        """Real, non-bot member ids from ids, order kept and duplicates dropped."""
        out = []
        for raw in ids or []:
            try:
                discord_id = int(raw)
            except (TypeError, ValueError):
                continue
            if discord_id in out or guild is None:
                continue
            member = guild.get_member(discord_id)
            if member is None or getattr(member, "bot", False):
                continue
            out.append(discord_id)
        return out

    async def _send_ping(self, channel, content, embed=None, war=None, allow_users=False,
                         channel_ping=True, view=None, role_ping=True):
        prefix, allowed = self._announcement_mentions(
            channel, war, allow_users=allow_users, channel_ping=channel_ping,
            role_ping=role_ping)
        if prefix:
            content = f"{prefix} {content}" if content else prefix
        try:
            message = await channel.send(content=content, embed=embed,
                                         allowed_mentions=allowed, view=view)
        except (discord.HTTPException, AttributeError, TypeError) as e:
            print(f"War announcement failed in {getattr(channel, 'id', '?')}: {e}")
            return False
        return True

    async def _warning_ping_loop(self):
        """Drain dashboard "send warning ping" requests for every server's wars."""
        await self.bot.wait_until_ready()
        while True:
            try:
                await self._drain_warning_pings()
            except asyncio.CancelledError:
                raise
            except Exception as e:
                print(f"War warning ping drain failed: {e}")
            await asyncio.sleep(WARNING_PING_POLL)

    async def _drain_warning_pings(self):
        """Send the oldest queued warnings (up to 5), then delete every row read.

        Same lifecycle as the maze "ping now" queue: the dashboard inserts a
        ``war_pings`` row, the bot posts it and drops the row. A row is always
        deleted, even when nothing could be sent, so one stale warning can never
        block the queue.
        """
        try:
            res = await asyncio.to_thread(
                lambda: supabase.table("war_pings").select("*")
                .order("created_at").limit(5).execute()
            )
        except Exception as e:
            print(f"War warning ping queue lookup failed: {e}")
            return
        for row in res.data or []:
            ping_id = row.get("id")
            # Claim the row before sending: two workers (deploy overlap or
            # failover) must not both post the same ping, and a crash mid-send
            # must not leave it queued to be sent again.
            try:
                claimed = await asyncio.to_thread(
                    lambda ping_id=ping_id: supabase.table("war_pings")
                    .delete().eq("id", ping_id).execute()
                )
            except Exception as e:
                print(f"War warning ping claim failed: {e}")
                continue
            if not claimed.data:
                continue
            try:
                ok, reason = await self._send_warning_ping(row)
            except Exception as e:
                print(f"War warning ping failed: {e}")
                ok, reason = False, f"Send failed: {e}"
            # Dashboard-issued warnings carry warning_id: mirror the delivery
            # outcome onto the warning row so staff can see sent/skipped/failed.
            # Legacy/manual queue rows have no warning_id and behave as before.
            warning_id = row.get("warning_id")
            if warning_id is not None:
                await self._record_warning_outcome(warning_id, ok, reason)

    async def _record_warning_outcome(self, warning_id, ok, reason):
        """Stamp a dashboard warning with this ping attempt's outcome.

        Best effort: a failed write is printed and never breaks the drain loop
        (the queue row was already claimed, so one bad warning row cannot
        block delivery of the next one).
        """
        payload = warning_outcome_payload(ok, reason)
        try:
            await asyncio.to_thread(
                lambda: supabase.table("warnings").update(payload)
                .eq("id", warning_id).execute()
            )
        except Exception as e:
            print(f"War warning outcome not recorded for warning {warning_id}: {e}")

    async def _send_warning_ping(self, row):
        """Post one queued warning in its war channel; returns (ok, reason).

        Skipped without a message (but the queue row is still deleted) when the
        channel is gone, the server has no active plan or the channel has no war
        at all. A warning queued from the persistent warning list belongs to the
        war in ``row["war_start"]`` and may be issued after that war ended — it
        still posts (with the "war has ended" tail). Only the named player is
        mentioned: the team role and @here stay quiet, so a warning never pings
        the whole team.
        """
        try:
            channel_id = int(row.get("channel_id"))
        except (TypeError, ValueError):
            print(f"War warning ping skipped: bad channel_id {row.get('channel_id')!r}")
            return False, "Bad queue row"
        try:
            discord_id = int(row.get("discord_id"))
        except (TypeError, ValueError):
            print(f"War warning ping skipped: bad discord_id {row.get('discord_id')!r}")
            return False, "Bad queue row"
        try:
            guild_id = int(row.get("guild_id"))
        except (TypeError, ValueError):
            print(f"War warning ping skipped: bad guild_id {row.get('guild_id')!r}")
            return False, "Bad queue row"

        channel = self.bot.get_channel(channel_id)
        if channel is None:
            print(f"War warning ping skipped: channel {channel_id} not found")
            return False, "Channel no longer exists"
        # The queued row is written by a tenant's dashboard, so its channel must be
        # checked against the row's guild: staff of one server must not be able to
        # aim a warning ping at another server's channel.
        if getattr(getattr(channel, "guild", None), "id", None) != guild_id:
            print(f"War warning ping skipped: channel {channel_id} is not in server {guild_id}")
            return False, "Channel is not in that server"
        if not await asyncio.to_thread(check_premium_status, guild_id):
            print(f"War warning ping skipped: server {guild_id} has no active plan")
            return False, "Server plan is inactive"
        war = await get_war(channel_id, guild_id)
        if not war:
            print(f"War warning ping skipped: no war in channel {channel_id}")
            return False, "No war in that channel"
        # The queued row names its war. Falling back to the channel's current war
        # keeps old queue rows (written before war_start existed) working.
        start = to_utc(row.get("war_start")) or to_utc(war.get("war_start"))
        if not start:
            print(f"War warning ping skipped: no war start in channel {channel_id}")
            return False, "Missing war start"
        # The queued row names its war; the channel's stored war_end applies only
        # when it is the same war, otherwise old rows keep the 48h fallback.
        war_end = (war_end_at(war)
                   if _war_start_matches(row.get("war_start"), war.get("war_start"))
                   else None) or start + WAR
        ended = datetime.now(timezone.utc) >= war_end

        content = warning_ping_content(row, war_end, ended=ended, war_start=start)
        # A warning names one player only: no team-role or @here ping goes out.
        war = {**war, "team_role_id": None}
        ok = await self._send_ping(
            channel, content, war=war, allow_users=True, channel_ping=False)
        if not ok:
            return False, WARNING_DISCORD_FAILURE
        return True, None

    async def set_team_role(self, ctx, value):
        """Set the role pinged by war announcements in this channel."""
        value = (value or "").strip()
        role_id = None
        if value.lower() not in ("none", "off", "clear"):
            if ctx.message.role_mentions:
                role_id = ctx.message.role_mentions[0].id
            elif value.isdigit():
                role_id = int(value)
            else:
                return await ctx.send("Usage: `!war set role @Role`, `!war set role <role_id>` or `!war set role none`.")
            if ctx.guild.get_role(role_id) is None:
                return await ctx.send("❌ That role doesn't exist in this server.")
        war = await get_war(ctx.channel.id, ctx.guild.id)
        if not war:
            return await ctx.send("ℹ️ No war in this channel yet. Start tracking first with `!war defence ends <time>`.")
        await update_war(
            ctx.channel.id, ctx.guild.id, {"team_role_id": role_id})
        # teams.team_role_id is the Setup value and the fresh-war fallback, so
        # this action must write both rows or the two drift apart (and one
        # action could silently clear/restore the ping role). No team row for
        # this channel -> nothing to sync, keep the old behaviour.
        try:
            await asyncio.to_thread(
                supabase.table("teams").update({"team_role_id": role_id})
                .eq("guild_id", ctx.guild.id)
                .eq("war_channel_id", ctx.channel.id).execute
            )
        except Exception as e:
            print(f"Team role sync failed for channel {ctx.channel.id}: {e}")
        if role_id:
            role = ctx.guild.get_role(role_id)
            note = ""
            try:
                me = ctx.guild.me
                if (role is not None and not role.mentionable
                        and not ctx.channel.permissions_for(me).mention_everyone):
                    note = ("\n⚠️ This role isn't mentionable and I can't mention "
                            "everyone, so reminders will look pinged but notify "
                            "nobody. Make the role mentionable or grant me "
                            "**Mention @everyone**.")
            except (AttributeError, TypeError):
                pass
            # Deliberately name the role instead of mentioning it: a live
            # mention here would ping the whole team from a command reply.
            return await ctx.send(
                f"✅ War announcements in this channel will ping **{role.name}**.{note}")
        await ctx.send("✅ Team role cleared — announcements fall back to `@here` (or no mention if the bot lacks permission).")

    async def status_updater(self, channel_id, channel):
        """Watches one war: phase switches, scheduled reminders and the live board."""
        while True:
            try:
                channel_guild_id = getattr(getattr(channel, "guild", None), "id", None)
                war = await get_war(channel_id, channel_guild_id)
                if not war or not war.get("is_active"):
                    return

                start = to_utc(war.get("war_start"))
                if not start:
                    return

                now = datetime.now(timezone.utc)
                war_end = war_end_at(war) or start + WAR
                current = phase_at(start, now, war_end)
                if current == "ended":
                    if await self.finish_war(channel_id, channel):
                        return
                    await asyncio.sleep(60)
                    continue

                # Blacklisted servers wait. Free servers still get the scheduled
                # reminders; live-board refreshes stay paid.
                guild_id = war.get("guild_id") or channel_guild_id
                premium = await premium_ok(guild_id) if guild_id else True
                if guild_id and not premium and not await usable_ok(guild_id):
                    await asyncio.sleep(60)
                    continue

                # The roster is only needed from here on (sync, reminders, board):
                # skipping it on the ended/unpaid paths saves a query per tick.
                await self._attach_roster(war, channel_guild_id, channel_id)

                # Reporting is compulsory for the whole war: keep the missing list
                # reconciled with the roster before any reminder or board edit, so
                # a late roster addition is chased and a reported player is dropped.
                # Once a minute is plenty and keeps the DB reads light.
                if guild_id and time.monotonic() - self.missing_synced.get(channel_id, 0.0) >= 60:
                    try:
                        await self._sync_missing(guild_id, channel_id, war)
                        self.missing_synced[channel_id] = time.monotonic()
                    except Exception as e:
                        print(f"Missing list sync failed in {channel_id}: {e}")

                war_end = war_end_at(war) or start + WAR
                sent = _sent_keys(war)
                changed = False

                stored = (war.get("phase") or "").lower()
                if current == "attack" and stored in DEFENCE:
                    await update_war(channel_id, guild_id, {"phase": "attack"})
                    if await self.announce_attack(channel, start, war):
                        if "attack_started" not in sent:
                            sent.add("attack_started")
                            changed = True

                for key, label, _due_at in _due_pings(war_end, sent, now):
                    failures = self.ping_failures.get((channel_id, key), 0)
                    if failures >= 10:
                        # A reminder that keeps failing must not be retried every
                        # 20s for an hour: the expired-ping sweep marks it later.
                        continue
                    if await self.send_reminder(channel, war, start, key, label):
                        sent.add(key)
                        changed = True
                        self.ping_failures.pop((channel_id, key), None)
                    else:
                        self.ping_failures[(channel_id, key)] = failures + 1

                # A reminder missed by more than the grace window is never sent;
                # still mark it so the board's "pings sent" counter can complete.
                # Each drop is logged once here: silent drops used to be invisible.
                for key in _expired_pings(war_end, sent, now):
                    due_at = _ping_due(war_end, PING_OFFSETS.get(key, 0))
                    late_minutes = int((now - due_at).total_seconds() // 60)
                    print(
                        f"War reminder dropped in channel {channel_id}: {key} was "
                        f"{late_minutes}m late (over the 1h grace window); marked sent")
                    sent.add(key)
                    changed = True

                if changed:
                    await update_war(channel_id, guild_id, {"sent_pings": sorted(sent)})
                    war["sent_pings"] = sorted(sent)

                # The embed uses Discord relative timestamps so countdowns tick
                # every second client-side; refresh it about once a minute to stay
                # well below Discord's edit rate limit.
                last = self.board_updated.get(channel_id, 0.0)
                board_disabled = war.get("status_message_id") == -1
                if (not board_disabled and premium
                        and (changed or time.monotonic() - last >= 55)):
                    await self.upsert_board(channel_id, channel, war)
                    self.board_updated[channel_id] = time.monotonic()

                await asyncio.sleep(20)
            except asyncio.CancelledError:
                raise
            except Exception as e:
                print(f"War updater error in {channel_id}: {e}")
                await asyncio.sleep(60)

    async def announce_attack(self, channel, start, war):
        guild_id = war.get("guild_id") or getattr(
            getattr(channel, "guild", None), "id", None)
        cfg = await get_settings(guild_id, getattr(channel, "id", None))
        content = (f"⚔️ **Attack phase started!** "
                   f"{attack_report_hint(cfg['attacks_required'])}")
        # The missing window opens 12h into the attack phase, so this 24h-left
        # announcement never carries a "Still to attack" roll: an empty (or
        # stale) list here would only confuse the team.
        now = datetime.now(timezone.utc)
        rest = []
        if missing_window_open(start, now, war_end_at(war)):
            missing = await self._owing_entries(war, cfg["attacks_required"])
            war = {**war, "missing_list": missing}
            # Full roll, then split: see send_reminder. This branch runs when the
            # bot restarts mid-war with the last-12h window already open, so it
            # can carry a long list.
            roll, _tagged = await self._missing_roll(
                war, getattr(channel, "guild", None), war.get("team_roster") or None,
                mention=False, limit=20000, entries=missing)
            if roll:
                head, *rest = split_lines(roll) or [""]
                content += (f"\n**Still to attack ({_players_text(missing)}):**\n"
                            f"{head}")
        sent = await self._send_ping(
            channel,
            content,
            self.build_embed(war, channel=channel, title_prefix="⚔️ **Attack phase started!**"),
            # The ✅ I attacked button is a real interaction, so the count
            # question it opens is ephemeral: only that player sees it. No raw
            # reaction fallback — a reaction tap can never answer privately.
            war=war,
            view=self.attack_view,
        )
        for part in rest:
            try:
                await channel.send(part)
            except (discord.HTTPException, AttributeError, TypeError) as e:
                print(f"War announcement overflow failed: {e}")
        return sent

    async def _owing_entries(self, war, required):
        """Missing entries whose player is genuinely still short of attacks.

        Belt and braces for the pings: the missing list is reconciled every
        minute, but a stale row (e.g. a combined alias label written before the
        sync existed, while the count was logged under one of its aliases) must
        never make a player who finished get pinged. Attack counts are summed
        over every alias of the entry's Discord user.
        """
        entries = _sort_entries(war.get("missing_list") or [])
        try:
            cap = max(0, int(required or 0))
        except (TypeError, ValueError):
            cap = 0
        if not entries or not cap:
            return entries
        counts = {
            str(name).strip().lower(): int(total or 0)
            for name, total in (war.get("attack_counts") or {}).items()
        }
        names_by_id = {}
        aliases_ok = False
        if war.get("guild_id"):
            try:
                rows = await _fetch_all(
                    lambda: supabase.table("aliases")
                    .select("alias_name, discord_id")
                    .eq("guild_id", war["guild_id"]))
                aliases_ok = True
                for row in rows:
                    names_by_id.setdefault(str(row.get("discord_id")), []).append(
                        (row.get("alias_name") or "").strip().lower())
            except Exception as e:
                print(f"Owing-alias lookup failed: {e}")
        owing = []
        for entry in entries:
            discord_id = entry.get("id") if isinstance(entry, dict) else None
            # A deleted alias (or a player removed from the team) has no row in
            # the alias table any more, so they must not be pinged. Only trust
            # that when the lookup actually succeeded.
            if (aliases_ok and names_by_id and discord_id is not None
                    and str(discord_id) not in names_by_id):
                continue
            if _entry_attack_total(entry, counts, names_by_id) >= cap:
                continue
            owing.append(entry)
        return owing

    async def _missing_roll(self, war, guild=None, roster=None, mention=True, limit=1400,
                            entries=None, role_id=None):
        """Sorted bullet lines for the aliases that still owe attacks.

        Returns ``(text, has_mentions)``. With ``mention=True`` every player we
        can resolve to a Discord member is shown as ``alias (@user)`` so they get
        pinged; players who left the server/team are skipped and aliases with no
        linked member are listed by name only. One alias per line, alphabetical,
        so a long list stays readable on a phone.

        ``role_id`` is the channel's team role. When it is set, a member who no
        longer holds that role is not mentioned: an alias row alone must never be
        enough to ping someone who is not on the team (a visitor imported by an
        older ``!alias sync``), even if the roster lookup fell back to every
        alias in the server.
        """
        entries = (_sort_entries(entries) if entries is not None
                   else _sort_entries(war.get("missing_list") or []))
        if not entries:
            return "", False
        try:
            wanted_role = int(role_id) if role_id is not None else None
        except (TypeError, ValueError):
            wanted_role = None

        def _present(discord_id):
            try:
                value = int(discord_id)
            except (TypeError, ValueError):
                return False
            member = guild.get_member(value) if guild is not None else None
            if guild is not None and member is None:
                return False
            if roster and value not in roster:
                return False
            if wanted_role is not None and guild is not None:
                role = guild.get_role(wanted_role)
                if role is not None:
                    return any(
                        getattr(item, "id", None) == wanted_role
                        for item in getattr(member, "roles", []) or [])
            return True

        linked = {}
        if mention and war.get("guild_id") and any(
                not (isinstance(m, dict) and m.get("id")) for m in entries):
            try:
                res = await asyncio.to_thread(
                    supabase.table("aliases").select("alias_name, discord_id")
                    .eq("guild_id", war["guild_id"]).execute
                )
                for row in res.data:
                    linked.setdefault((row.get("alias_name") or "").lower(), row.get("discord_id"))
            except Exception as e:
                print(f"Missing alias lookup failed: {e}")

        display, shown_entries, tagged = {}, [], False
        for entry in entries:
            name, label = _entry_name(entry), _entry_label(entry)
            discord_id = entry.get("id") if isinstance(entry, dict) else None
            discord_id = discord_id or linked.get(name)
            if mention and discord_id:
                if not _present(discord_id):
                    continue
                display[name] = (f"{discord.utils.escape_mentions(label)} "
                                 f"(<@{int(discord_id)}>)")
                tagged = True
            shown_entries.append(entry)

        text, shown = format_alias_lines(shown_entries, limit=limit, display=display)
        return text, tagged and shown > 0

    async def send_reminder(self, channel, war, start, key, label):
        war_end = war_end_at(war) or start + WAR
        war_ts = int(war_end.timestamp())
        if key in ATTACK_REMINDER_TITLES:
            # Attack-phase reminders point at the aliases that still owe
            # attacks and ping only those players: no team-role ping, so players
            # who already did their attacks are never notified again.
            title = ATTACK_REMINDER_TITLES[key]
            guild_id = war.get("guild_id") or getattr(getattr(channel, "guild", None), "id", None)
            # The window opened at the hours_12 boundary; a sync from up to 60s
            # earlier could still show an empty list, so refresh it right before
            # the reminder picks the players to ping.
            channel_id = getattr(channel, "id", None)
            team = None
            if guild_id and channel_id is not None:
                try:
                    entries, _skipped, team = await self._sync_missing(
                        guild_id, channel_id, war)
                    war = {**war, "missing_list": entries}
                except Exception as e:
                    print(f"Reminder missing-list sync failed in {channel_id}: {e}")
            cfg = await get_settings(guild_id, channel_id)
            missing = await self._owing_entries(war, cfg["attacks_required"])
            war = {**war, "missing_list": missing}
            team_role_id = ((team or {}).get("team_role_id")
                            or war.get("team_role_id"))
            # Build the full roll (no display clipping) and split it below: a
            # clipped roll ends in "...and N more" and those players never get
            # pinged, which is worse than a long message.
            roll, tagged = await self._missing_roll(
                war, getattr(channel, "guild", None), war.get("team_roster") or None,
                entries=missing, limit=20000, role_id=team_role_id)
            attack_view = None
            rest = []
            if roll:
                head, *rest = split_lines(roll) or [""]
                content = (f"⏱️ **{title}!** {_players_text(missing)} still to attack:\n"
                           f"{head}\n"
                           f"{attack_report_hint(cfg['attacks_required'])}")
                # The button only makes sense while somebody still owes.
                attack_view = self.attack_view
            elif missing:
                # Everybody still owed has no linked Discord member to tag.
                content = (f"⏱️ **{title}!** {_players_text(missing)} still to attack — "
                           "no linked Discord account to ping.\n"
                           f"{attack_report_hint(cfg['attacks_required'])}")
                attack_view = self.attack_view
            else:
                content = (f"⏱️ **{title}!** Everyone has done their attacks. 🎉")
            # The clean sorted list is in the message content; repeating it as
            # one comma paragraph in the embed is what made long lists look messy.
            embed = discord.Embed(
                title=f"⏱️ {title} in the war",
                description=(
                    f"**War ends:** <t:{war_ts}:R>\n"
                    f"**Still to attack:** {_players_text(missing) or 'None'}"
                ),
                color=discord.Color.orange(),
            )
            sent = await self._send_ping(
                channel, content, embed, war=war,
                allow_users=tagged, channel_ping=False, role_ping=False,
                view=attack_view,
            )
            for part in rest:
                # Long rosters used to be cut at the "...and N more" footer, so
                # those players were never pinged: post the remainder instead.
                try:
                    await channel.send(part, allowed_mentions=discord.AllowedMentions(
                        users=tagged, roles=False, everyone=False))
                except (discord.HTTPException, AttributeError, TypeError) as e:
                    print(f"War reminder overflow failed: {e}")
            return sent

        missing = _sort_entries(war.get("missing_list") or [])
        guild_id = war.get("guild_id") or getattr(getattr(channel, "guild", None), "id", None)
        required = (await get_settings(guild_id, getattr(channel, "id", None)))["attacks_required"]
        embed = self.build_embed(war, channel=channel)
        embed.title = f"⏰ {label}"
        embed.description = (
            f"**War ends:** <t:{war_ts}:R>\n"
            f"**Missing attacks ({len(missing)})**: {join_names(missing) or 'None'}\n"
            f"{attack_report_hint(required)}"
        )
        return await self._send_ping(channel, f"⏰ **{label}**", embed, war=war)

    async def _attach_roster(self, war, guild_id, channel_id):
        """Attach the channel's team and roster for membership-aware displays."""
        if not war:
            return war
        try:
            team = await asyncio.to_thread(get_team_by_channel, guild_id, channel_id)
            roster = (await asyncio.to_thread(
                get_team_players, guild_id, team["id"])) if team else set()
        except Exception as e:
            print(f"Team roster attach failed for channel {channel_id}: {e}")
            team, roster = None, set()
        war["team"] = team
        war["team_roster"] = roster
        return war

    def _entry_display_label(self, entry, guild, roster=None, with_period=False):
        """Alias label, marking members who left, plus an absence period."""
        label = _entry_label(entry)
        entry_id = entry.get("id") if isinstance(entry, dict) else None
        if entry_id is not None:
            try:
                entry_id = int(entry_id)
            except (TypeError, ValueError):
                entry_id = None
        if entry_id is not None:
            if guild is not None and guild.get_member(entry_id) is None:
                label = f"{label} (left)"
            elif roster and entry_id not in roster:
                label = f"{label} (left team)"
        if with_period:
            period = format_period(entry)
            if period:
                label = f"{label} · {period}"
        return label

    def _display_entries(self, items, guild, roster=None, with_period=False):
        """Sorted, de-duplicated comma list, marking members who left."""
        labels = [self._entry_display_label(entry, guild, roster,
                                            with_period=with_period)
                  for entry in _sort_entries(items)]
        text = ", ".join(labels)
        return text[:1000] if len(text) > 1000 else text

    def _display_lines(self, items, guild, roster=None, limit=1000,
                       with_period=False):
        """Sorted bullet lines (one alias per line) for an embed field."""
        ordered = _sort_entries(items)
        display = {_entry_name(entry): self._entry_display_label(
            entry, guild, roster, with_period=with_period)
            for entry in ordered}
        text, _shown = format_alias_lines(ordered, limit=limit, display=display)
        return text

    def build_embed(self, war, channel=None, title_prefix=None):
        start = to_utc(war.get("war_start")) if war else None
        now = datetime.now(timezone.utc)
        if not start:
            return discord.Embed(title="No Active War", color=discord.Color.light_grey())

        war_end = war_end_at(war) or start + WAR
        current = phase_at(start, now, war_end)
        missing = _sort_entries(war.get("missing_list") or [])
        absent = _sort_entries(war.get("absent_list") or [])
        sent = _sent_keys(war)
        total = len(PING_SCHEDULE) + 1  # + the war-end staff ping
        sent_count = sum(1 for key, _o, _l in PING_SCHEDULE if key in sent)
        team = f" — {channel.name}" if getattr(channel, "name", None) else ""

        guild = getattr(channel, "guild", None)
        roster = war.get("team_roster") or None
        if current == "ended":
            return discord.Embed(
                title=f"🏁 WAR ENDED{team}",
                color=discord.Color.red(),
                description=(
                    f"**Missing attacks ({len(missing)})**:\n"
                    f"{self._display_lines(missing, guild, roster) or 'None'}\n"
                    f"**Pings sent:** {sent_count + (1 if WAR_END_KEY in sent else 0)}/{total}"
                ),
            )

        phase_start, phase_end = phase_bounds(start, current, war_end)
        bar = progress_bar((now - phase_start).total_seconds(),
                           (phase_end - phase_start).total_seconds())
        if current == "defence":
            title = f"🛡️ DEFENCE PHASE{team}"
            color = discord.Color.blue()
            lines = [
                bar,
                f"Time left in defence: **{fmt_td(phase_end - now)}**",
                f"Defence ends: <t:{int(phase_end.timestamp())}:R>",
            ]
        else:
            title = f"⚔️ ATTACK PHASE{team}"
            color = discord.Color.red()
            lines = [
                bar,
                f"Defence phase ended: {fmt_td(now - phase_start)} ago",
                f"Time left in attack: **{fmt_td(war_end - now)}**",
                f"Attack ends: <t:{int(war_end.timestamp())}:R>",
            ]
        lines.append(f"War ends: <t:{int(war_end.timestamp())}:R>")
        lines.append(f"Last updated: <t:{int(now.timestamp())}:t>")
        window_open = missing_window_open(start, now, war_end)
        if not window_open:
            # The list is silent for defence and the first 12h of attack: say
            # when it opens instead of showing a misleading "Missing (0)".
            lines.append(f"⚠️ Missing list {missing_window_eta(start, now, war_end)} "
                         f"(last {int(MISSING_WINDOW.total_seconds() // 3600)}h of the war).")
        if title_prefix:
            lines.insert(0, title_prefix)

        embed = discord.Embed(title=title, color=color, description="\n".join(lines))
        if window_open:
            embed.add_field(name=f"⚠️ Missing ({len(missing)})",
                            value=self._display_lines(missing, guild, roster) or "None",
                            inline=False)
        embed.add_field(
            name=f"🏖️ Excused (absence channel) — {len(absent)}",
            value=self._display_lines(absent, guild, roster, with_period=True) or "None",
            inline=False,
        )
        team_role = self._team_role(channel, war)
        if team_role is not None:
            embed.add_field(name="🔔 Team role", value=team_role.mention, inline=True)

        pending = [
            (key, label, _ping_due(war_end, PING_OFFSETS[key]))
            for key, _offset, label in PING_SCHEDULE if key not in sent
        ]
        remaining = sum(1 for _k, _l, at in pending if at >= now) + (0 if WAR_END_KEY in sent else 1)
        ping_lines = [f"**{remaining} ping(s) remaining**", f"Pings sent: {sent_count}/{total}"]
        for key, label, at in pending:
            if at < now:
                continue  # overdue; retried by the updater, not shown as pending
            ping_lines.append(f"▪ {label} ({_ping_phase_label(PING_OFFSETS[key])}) — <t:{int(at.timestamp())}:R>")
        if WAR_END_KEY not in sent:
            ping_lines.append(f"▪ War end (staff ping) — <t:{int(war_end.timestamp())}:R>")
        embed.add_field(name="🔔 Pings", value="\n".join(ping_lines), inline=False)
        embed.set_footer(text="Updates automatically every minute · countdowns tick every second")
        return embed

    async def upsert_board(self, channel_id, channel, war):
        """Create the live board once, then edit that same message in place.

        Serialized per channel: starting a war launches the updater task *and*
        posts a board from the command, and without the lock both saw "no board
        yet" and each posted one (two boards, only one ever edited).
        """
        async with self.board_locks[channel_id]:
            await self._upsert_board_locked(channel_id, channel, war)

    async def _upsert_board_locked(self, channel_id, channel, war):
        embed = self.build_embed(war, channel=channel)
        message_id = war.get("status_message_id")
        # Another caller may have posted the board while we waited for the lock;
        # trust the stored id over the (possibly stale) war row we were given.
        try:
            query = supabase.table("wars").select("status_message_id").eq(
                "channel_id", channel_id)
            if war.get("guild_id") is not None:
                query = query.eq("guild_id", war["guild_id"])
            res = await asyncio.to_thread(query.execute)
            if res.data:
                stored = res.data[0].get("status_message_id")
                if stored == -1:
                    return  # board was stopped meanwhile
                if stored and stored != message_id:
                    message_id = stored
                    war["status_message_id"] = stored
        except Exception as e:
            print(f"Board id refresh failed in {channel_id}: {e}")
        if message_id:
            try:
                message = await channel.fetch_message(int(message_id))
                await message.edit(embed=embed)
                return
            except (discord.NotFound, AttributeError, TypeError):
                pass  # message deleted -> post a fresh one
            except discord.HTTPException as e:
                # A 429 or a Discord 5xx is transient: posting a second board
                # would leave a stale duplicate forever.
                print(f"Board edit failed in {channel_id}, retrying next tick: {e}")
                return

        try:
            message = await channel.send(embed=embed)
        except (discord.HTTPException, AttributeError, TypeError) as e:
            print(f"War board could not be posted in {channel_id}: {e}")
            return
        await update_war(channel_id, war.get("guild_id"),
                         {"status_message_id": message.id})

    async def finish_war(self, channel_id, channel):
        try:
            war = await get_war(channel_id, getattr(getattr(channel, "guild", None), "id", None))
            war = await self._attach_roster(
                war, getattr(getattr(channel, "guild", None), "id", None), channel_id)
        except Exception as e:
            # A transient read failure must not strand the war with no updater.
            print(f"Could not read war {channel_id} to finish it: {e}")
            return False
        if not war:
            # Nothing left to finish; this is not a transient failure.
            task = self.status_tasks.pop(channel_id, None)
            if task and task is not asyncio.current_task():
                task.cancel()
            self.board_updated.pop(channel_id, None)
            return True
        # Reconcile against the current alias table one last time: aliases edited
        # directly in the database during the war (renamed or deleted) must not
        # leave stale players in the final missing list, the war-end pings or the
        # persistent warning list.
        guild_id = war.get("guild_id") or getattr(
            getattr(channel, "guild", None), "id", None)
        prior_missing = war.get("missing_list") or []
        missing = prior_missing
        if guild_id:
            try:
                # force: the war is over (outside the missing window), but the
                # final list must still be computed for the war-end forward.
                entries, _skipped, _team = await self._sync_missing(
                    guild_id, channel_id, war, force=True)
                cfg = await get_settings(guild_id, channel_id)
                missing = await self._owing_entries(
                    {**war, "missing_list": entries}, cfg["attacks_required"])
                war["missing_list"] = missing
                if not _entries_equal(missing, entries):
                    await update_war(
                        channel_id, guild_id, {"missing_list": missing})
            except Exception as e:
                print(f"Final missing-list sync failed in {channel_id}: {e}")
        sent = _sent_keys(war)
        sent.add(WAR_END_KEY)
        try:
            # The close is a claim: only the worker that flips is_active wins, so
            # a deploy overlap cannot post two "War Has Ended" pings (or write the
            # warning rows twice). The loser falls into the branch below.
            res = await update_war(channel_id, guild_id, {
                "is_active": False, "phase": "ended", "sent_pings": sorted(sent),
            }, only_active=True)
            if not res.data:
                # The row changed under us (e.g. a new war started): stop this
                # updater instead of retrying forever.
                self.status_tasks.pop(channel_id, None)
                self.board_updated.pop(channel_id, None)
                return True
        except Exception as e:
            print(f"Could not finish war in {channel_id}: {e}")
            return False

        # Only drop the updater once the row is actually closed; a transient DB
        # error above must leave it running so the war is not stranded active.
        task = self.status_tasks.pop(channel_id, None)
        if task and task is not asyncio.current_task():
            task.cancel()
        self.board_updated.pop(channel_id, None)
        self.missing_synced.pop(channel_id, None)
        self.locks.pop(channel_id, None)
        self.board_locks.pop(channel_id, None)
        for key in [key for key in self.ping_failures if key[0] == channel_id]:
            self.ping_failures.pop(key, None)
        war.update({"is_active": False, "phase": "ended", "sent_pings": sorted(sent)})
        try:
            message_id = war.get("status_message_id")
            if message_id and str(message_id) != "-1":
                try:
                    message = await channel.fetch_message(int(message_id))
                    await message.edit(embed=self.build_embed(war, channel=channel))
                except (discord.NotFound, discord.Forbidden, discord.HTTPException,
                        AttributeError, TypeError):
                    pass
        except Exception as e:
            print(f"War end board update failed in {channel_id}: {e}")

        # Tell the staff/team the war is over first. The pending-warning forward
        # runs only after this lead ping, so a warning is never created before
        # the team has been told the war ended.
        ended_message = None
        try:
            embed = discord.Embed(
                title="🏁 The War Has Ended!",
                description=(
                    f"**Missing attacks ({len(missing)})**: {join_names(missing) or 'None'}\n"
                    "Staff: start the next war with `!war defence ends <time>`."
                ),
                color=discord.Color.red(),
            )
            ended_message = await self._send_staff_ping(channel, embed, war)
        except Exception as e:
            print(f"War end notices failed in {channel_id}: {e}")

        # After the lead ping: the final missing list becomes the persistent
        # warning list — one pending row per player, so staff can review it after
        # the war and issue warnings from the dashboard.
        forwarded = 0
        try:
            forwarded = await self._forward_missing_to_warnings(
                war, missing, prior_entries=prior_missing)
        except Exception as e:
            print(f"Warning-list forward failed in {channel_id}: {e}")

        # Note the result on the same message (edit, so nobody is pinged twice).
        if forwarded and ended_message is not None:
            try:
                embed = discord.Embed(
                    title="🏁 The War Has Ended!",
                    description=(
                        f"**Missing attacks ({len(missing)})**: {join_names(missing) or 'None'}\n"
                        f"**Warning list:** {forwarded} player(s) moved to pending warnings "
                        "— issue them from the dashboard's War → Warnings tab.\n"
                        "Staff: start the next war with `!war defence ends <time>`."
                    ),
                    color=discord.Color.red(),
                )
                await ended_message.edit(embed=embed)
            except Exception as e:
                print(f"War end warning note failed in {channel_id}: {e}")
        return True

    async def _forward_missing_to_warnings(self, war, missing, prior_entries=()):
        """Move a finished war's missing aliases into the persistent warning list.

        One ``warnings`` row per player per war with ``status='pending'`` and
        ``source='war_end'``. The dashboard shows those rows in War → Warnings;
        staff issue the ping and the row becomes ``warned``. Idempotent via the
        unique (guild_id, channel_id, war_start, discord_id) key. A name with no
        Discord id and no alias row cannot be pinged, so it is skipped.
        """
        guild_id = war.get("guild_id")
        channel_id = war.get("channel_id")
        war_start = war.get("war_start")
        entries = _sort_entries(missing)
        if not guild_id or not channel_id or not entries:
            return 0

        linked, names_by_id = {}, {}
        aliases_ok = False
        try:
            res = await asyncio.to_thread(
                lambda: supabase.table("aliases").select("alias_name, discord_id")
                .eq("guild_id", guild_id).execute())
            aliases_ok = True
            for row in res.data or []:
                name = (row.get("alias_name") or "").strip().lower()
                if name:
                    linked[name] = row.get("discord_id")
                if row.get("discord_id") is not None:
                    names_by_id.setdefault(str(row["discord_id"]), []).append(name)
        except Exception as e:
            print(f"Warning-list alias lookup failed in {channel_id}: {e}")

        cfg = await get_settings(guild_id, channel_id)
        required = cfg["attacks_required"]
        counts = {
            str(name).strip().lower(): int(total or 0)
            for name, total in (war.get("attack_counts") or {}).items()
        }
        # Labels this war row held before the final reconcile: a rename made
        # directly in Supabase leaves the count under that old label.
        prior_names = {}
        for entry in _normalise_entries(prior_entries):
            discord_id = entry.get("id")
            if discord_id is not None and _entry_name(entry):
                prior_names.setdefault(str(discord_id), set()).add(_entry_name(entry))
        forwarded = 0
        rows = []
        for entry in entries:
            name = _entry_name(entry)
            discord_id = entry.get("id") if isinstance(entry, dict) else None
            discord_id = discord_id or linked.get(name)
            if not discord_id:
                continue
            # The alias was deleted (player removed from the team): no warning.
            if aliases_ok and names_by_id and str(discord_id) not in names_by_id:
                continue
            # Show the alias the player holds now, not a label left over from a
            # rename made directly in Supabase.
            current_names = names_by_id.get(str(discord_id)) or []
            alias_name = (_entry_label(entry) or name)
            if current_names and alias_name.strip().lower() not in current_names:
                alias_name = current_names[0]
            counted = {name} | set(current_names) | prior_names.get(str(discord_id), set())
            attacks = sum(counts.get(item, 0) for item in counted if item)
            row = {
                "guild_id": guild_id,
                "discord_id": discord_id,
                "channel_id": channel_id,
                "war_start": war_start,
                "alias_name": alias_name,
                "attacks": attacks,
                "required": required,
                "reason": f"Missed {attacks}/{required} attacks — war ended",
                "issued_by": None,
                "status": "pending",
                "source": "war_end",
                "warned_at": None,
            }
            rows.append(row)
        if not rows:
            return 0
        try:
            # Two writes for the whole list instead of two per player: the users
            # rows satisfy warnings' foreign key, so they must exist first.
            await asyncio.to_thread(
                lambda: supabase.table("users").upsert(
                    [{"discord_id": int(row["discord_id"])} for row in rows],
                    on_conflict="discord_id", ignore_duplicates=True,
                ).execute())
            await asyncio.to_thread(
                lambda: supabase.table("warnings").upsert(
                    rows,
                    on_conflict="guild_id,channel_id,war_start,discord_id",
                ).execute())
            forwarded = len(rows)
        except Exception as e:
            print(f"Warning-list forward failed in {channel_id}: {e}")
        return forwarded

    async def _send_staff_ping(self, channel, embed, war=None):
        """Announce the war end to the people who should start the next one.

        Mention order: the channel team's lead + co-leads as user mentions,
        else server staff appointed with the War feature, else the old team-role
        / @here announcement ping. A guild-wide role is never mentioned and bots
        or ids the guild cache cannot resolve are skipped. Returns None; the
        caller appends the warning-list result to the same announcement.
        """
        text = ("🏁 **The war has ended!** Staff: start the next war with "
                "`!war defence ends <time>`.")
        guild = getattr(channel, "guild", None)
        guild_id = getattr(guild, "id", None)
        channel_id = getattr(channel, "id", None)

        targets = []
        if guild_id is not None:
            try:
                lead_ids = await asyncio.to_thread(
                    get_team_leads, guild_id, channel_id)
            except Exception as e:
                print(f"War end lead lookup failed in {channel_id}: {e}")
                lead_ids = []
            targets = self._mentionable_ids(guild, lead_ids)
        if not targets and guild_id is not None:
            try:
                staff_ids = await asyncio.to_thread(
                    get_war_feature_staff_ids, guild_id)
            except Exception as e:
                print(f"War end staff lookup failed in {channel_id}: {e}")
                staff_ids = []
            targets = self._mentionable_ids(guild, staff_ids)

        if targets:
            mentions = " ".join(f"<@{discord_id}>" for discord_id in targets)
            try:
                await channel.send(
                    content=f"{mentions} {text}",
                    embed=embed,
                    allowed_mentions=discord.AllowedMentions(
                        users=True, roles=False, everyone=False),
                )
            except (discord.HTTPException, AttributeError, TypeError) as e:
                print(f"War end notice failed in "
                      f"{getattr(channel, 'id', '?')}: {e}")
            return None

        # Nobody to name (pre-migration or no appointments): keep the old
        # announcement ping, which is the team role or @here when permitted.
        await self._send_ping(
            channel, text, embed, war=war, channel_ping=True)
        return None

    async def show_status(self, ctx):
        """``!war status`` — the state in numbers only.

        Deliberately no alias lists, role mention, buttons or reactions: staff
        should be able to read the war at a glance without the channel lighting
        up. The live board and the reminders keep the detailed lists.
        """
        war = await get_war(ctx.channel.id, ctx.guild.id)
        if not war:
            return await ctx.send(
                "ℹ️ No war in this channel. Staff start one with "
                "`!war defence ends <time>`.")
        start = to_utc(war.get("war_start"))
        now = datetime.now(timezone.utc)
        war_end = war_end_at(war) or start + WAR
        phase = phase_at(start, now, war_end)
        cfg = await get_settings(ctx.guild.id, ctx.channel.id)
        required = cfg["attacks_required"]
        war = await self._attach_roster(war, ctx.guild.id, ctx.channel.id)
        counts = {str(name).strip().lower(): int(total or 0)
                  for name, total in (war.get("attack_counts") or {}).items()}
        alias_rows, roster, _team, _skipped, aliases_ok = await self._missing_universe(
            ctx.guild.id, ctx.channel.id)
        names_by_id = {}
        for row in alias_rows:
            discord_id = row.get("discord_id")
            if discord_id is None:
                continue
            name = (row.get("alias_name") or "").strip().lower()
            if name:
                names_by_id.setdefault(str(discord_id), []).append(name)
        if names_by_id:
            players = len(names_by_id)
            done = sum(1 for names in names_by_id.values()
                       if required and sum(counts.get(n, 0) for n in names) >= required)
        else:
            players = len(counts)
            done = sum(1 for total in counts.values()
                       if required and total >= required)
        if aliases_ok:
            short = reconcile_missing(
                war, alias_rows, roster_ids=roster, required=required,
                exempt_absent=cfg["exempt_absent"], now=now)
        else:
            # Manual/unlinked channel: the stored list is the only truth.
            short = _normalise_entries(war.get("missing_list") or [])
        roster_str = {str(i) for i in roster}
        excused = sum(
            1 for entry in war.get("absent_list") or []
            if is_active(entry) and (not roster_str
                                     or entry.get("id") is None
                                     or str(entry.get("id")) in roster_str))
        sent = _sent_keys(war)
        total_pings = len(PING_SCHEDULE) + 1
        sent_count = sum(1 for key, _offset, _label in PING_SCHEDULE if key in sent)
        if WAR_END_KEY in sent:
            sent_count += 1

        if phase == "ended":
            headline = "🏁 **War ended**"
        elif phase == "defence":
            headline = (f"🛡️ **Defence** · **{fmt_td(war_end - ATTACK - now)}** left "
                        f"in phase")
        else:
            headline = f"⚔️ **Attack** · **{fmt_td(war_end - now)}** left"
        lines = [
            headline,
            f"War ends <t:{int(war_end.timestamp())}:R>",
            f"Players **{players}** · Done **{done}** · Still short **{len(short)}** "
            f"· Excused **{excused}**",
            f"Required **{required}/{MAX_REQUIRED_ATTACKS}** · "
            f"Pings **{sent_count}/{total_pings}**",
        ]
        embed = discord.Embed(
            title="⚔️ War status",
            description="\n".join(lines),
            color=discord.Color.blue() if phase != "attack" else discord.Color.red(),
        )
        await ctx.send(embed=embed)

    async def cancel_war(self, ctx):
        """Cancel the war and clear everything that belonged to it.

        Unlike a natural war end this forwards nothing to the warning list and
        pings nobody: the counts, missing/excused lists, pending reminder queue
        and live board are wiped so the channel starts clean.
        """
        if not await is_team_staff(ctx.author, ctx.channel.id, "war"):
            return await ctx.send(feature_denied("war"))
        war = await get_war(ctx.channel.id, ctx.guild.id)
        if not war:
            return await ctx.send("ℹ️ No war data in this channel.")
        channel_id = ctx.channel.id
        war_start = war.get("war_start")

        # Stop the watcher before the row disappears, or it re-creates the board.
        task = self.status_tasks.pop(channel_id, None)
        if task and task is not asyncio.current_task():
            task.cancel()
        self.board_updated.pop(channel_id, None)
        self.missing_synced.pop(channel_id, None)
        self.locks.pop(channel_id, None)
        self.board_locks.pop(channel_id, None)
        for key in [key for key in self.ping_failures if key[0] == channel_id]:
            self.ping_failures.pop(key, None)
        for message_id, entry in list(self.done_replies.items()):
            stored = entry if isinstance(entry, dict) else {"name": entry}
            if war_start is None or stored.get("war_start") == war_start:
                self.done_replies.pop(message_id, None)

        message_id = war.get("status_message_id")
        if message_id and str(message_id) != "-1":
            try:
                message = await ctx.channel.fetch_message(int(message_id))
                await message.edit(embed=discord.Embed(
                    title="🛑 War cancelled",
                    description="This board is no longer updated.",
                    color=discord.Color.light_grey()))
            except Exception:
                pass
        try:
            await asyncio.to_thread(
                supabase.table("wars").delete()
                .eq("channel_id", channel_id)
                .eq("guild_id", ctx.guild.id).execute)
        except Exception as e:
            return await ctx.send(f"❌ Could not clear the war data: {e}")
        # Reminder/warning pings queued for this channel should not fire later.
        try:
            await asyncio.to_thread(
                supabase.table("war_pings").delete()
                .eq("channel_id", channel_id).execute)
        except Exception as e:
            print(f"Queued war pings cleanup failed in {channel_id}: {e}")
        await ctx.send(
            "🛑 War cancelled — counts, lists, queued pings and the live board "
            "were cleared. No warnings were sent. Start fresh with "
            "`!war defence ends <time>`.")

    async def war_report(self, ctx):
        war = await get_war(ctx.channel.id, ctx.guild.id)
        if not war: return await ctx.send("ℹ️ No war data found.")
        war = await self._attach_roster(war, ctx.guild.id, ctx.channel.id)
        missing, absent = war.get("missing_list") or [], war.get("absent_list") or []
        embed = discord.Embed(title="🏁 Final War Report", color=discord.Color.red())
        embed.add_field(name=f"❌ Missed Attacks ({len(missing)})", value=join_names(missing) or "Everyone completed attacks!", inline=False)
        if absent:
            embed.add_field(
                name=f"🏖️ Excused ({len(absent)})",
                value=self._display_entries(
                    absent, ctx.guild, war.get("team_roster"), with_period=True),
                inline=False)
        await ctx.send(embed=embed)

    async def _lookup_alias(self, guild_id, name=None, discord_id=None):
        """Look a player up by alias name or Discord id (aliases are the identity)."""
        try:
            query = supabase.table("aliases").select("alias_name, discord_id").eq("guild_id", guild_id)
            if discord_id is not None:
                query = query.eq("discord_id", discord_id)
            else:
                query = query.eq("alias_name", (name or "").strip().lower())
            # One Discord user may have several aliases; order keeps the pick
            # deterministic so a mention can never resolve to a different row
            # from one command to the next.
            res = await asyncio.to_thread(query.order("alias_name").limit(1).execute)
            return res.data[0] if res.data else None
        except Exception as e:
            print(f"Alias lookup failed: {e}")
            return None

    async def _pick_alias(self, guild_id, user_id, missing, counts=None):
        """The alias used to log this user's attacks (same rule on text + button).

        A user may hold more than one alias; prefer the one this war's missing
        list (or its attack counts) already tracks so the log lands on one
        identity instead of splitting the total across aliases.
        """
        res = await asyncio.to_thread(
            supabase.table("aliases").select("alias_name, discord_id")
            .eq("guild_id", guild_id).eq("discord_id", user_id).execute
        )
        mine = list(res.data or [])
        if not mine:
            return None
        missing_names = {_entry_name(entry) for entry in missing or []}
        tracked_names = {
            str(name).lower() for name, total in (counts or {}).items() if total
        }
        mine.sort(key=lambda row: (row.get("alias_name") or "").lower())
        for wanted in (missing_names, tracked_names):
            match = next(
                (row.get("alias_name") for row in mine
                 if (row.get("alias_name") or "").lower() in wanted),
                None,
            )
            if match:
                return match
        return mine[0].get("alias_name")

    async def _player_attack_names(self, guild_id, discord_id, war, alias_name=None):
        """Every ``attack_counts`` key that belongs to one player.

        A player can hold more than one alias, and a rename made directly in
        Supabase leaves the old label in the counts while the war lists still
        record it. Summing one key would split or double a player's total, so
        every requirement check and every write uses this set instead.
        """
        names = {(alias_name or "").strip().lower()}
        if guild_id and discord_id is not None:
            try:
                res = await asyncio.to_thread(
                    lambda: supabase.table("aliases").select("alias_name")
                    .eq("guild_id", guild_id).eq("discord_id", discord_id).execute())
                names.update((row.get("alias_name") or "").strip().lower()
                             for row in res.data or [])
            except Exception as e:
                print(f"Player alias lookup failed: {e}")
        for entry in (
                _normalise_entries(war.get("missing_list") or [])
                + _normalise_entries(war.get("absent_list") or [])
                + _normalise_entries(war.get("missing_excluded") or [])):
            entry_id = entry.get("id")
            if entry_id is not None and str(entry_id) == str(discord_id):
                names.add(_entry_name(entry))
        names.discard("")
        return names

    @staticmethod
    def _player_attack_total(war, names):
        """Sum this player's attack counts over every key in ``names``."""
        counts = {str(key).strip().lower(): int(total or 0)
                  for key, total in (war.get("attack_counts") or {}).items()}
        return sum(counts.get(name, 0) for name in names if name)

    async def _ack_ephemeral(self, interaction):
        """Acknowledge a button or modal tap before the slow database reads.

        The attack path checks the war, the team, aliases and settings before it
        can answer, which easily takes longer than Discord's 3 second window for
        the first response. Without this early defer the client gives up with
        "Something went wrong" even though the attacks were recorded; the real
        answer is then sent as an ephemeral follow-up.
        """
        try:
            await interaction.response.defer(ephemeral=True, thinking=True)
        except Exception as e:
            print(f"Could not acknowledge attack interaction: {e}")

    async def _reply_ephemeral(self, interaction, content):
        try:
            if interaction.response.is_done():
                # The interaction was acknowledged already: answer the deferral.
                await interaction.edit_original_response(content=content)
            else:
                await interaction.response.send_message(content, ephemeral=True)
        except Exception as e:
            print(f"Could not answer attack button: {e}")

    async def _handle_attack_press(self, interaction, count=None):
        """Record attacks for the presser.

        ``count=None`` marks all required attacks done (legacy helper path; the
        reminder buttons ask for the number first). An int is the pop-up's exact
        total, capped at the requirement (a lower number is a correction and puts
        them back on the missing list).
        """
        try:
            guild = getattr(interaction, "guild", None)
            user = getattr(interaction, "user", None)
            channel_id = getattr(interaction, "channel_id", None)
            if channel_id is None:
                channel_id = getattr(getattr(interaction, "channel", None), "id", None)
            if guild is None or user is None or channel_id is None or getattr(user, "bot", False):
                return
            if count is not None and int(count) > MAX_REQUIRED_ATTACKS:
                return await self._reply_ephemeral(
                    interaction,
                    f"❌ A war only allows {MAX_REQUIRED_ATTACKS} attacks per player.")
            # Premium, settings, team and alias checks are reads: do them before
            # taking the channel lock so a slow query never blocks other players'
            # reports for the whole (about eight query) write critical section.
            war = await get_war(channel_id, guild.id)
            if not war or not war.get("is_active"):
                return await self._reply_ephemeral(interaction, "ℹ️ No active war here.")
            start = to_utc(war.get("war_start"))
            if phase_at(start, datetime.now(timezone.utc),
                        war_end_at(war)) != "attack":
                return await self._reply_ephemeral(
                    interaction,
                    "🛡️ Attacks can only be reported during the attack phase.")

            cfg = await get_settings(guild.id, channel_id)
            required = cfg["attacks_required"]
            blocked = await self._team_report_block(
                guild, channel_id, user, war)
            if blocked:
                return await self._reply_ephemeral(interaction, blocked)
            my_alias = await self._pick_alias(
                guild.id, user.id, war.get("missing_list") or [],
                war.get("attack_counts") or {})
            if not my_alias:
                return await self._reply_ephemeral(
                    interaction,
                    "❌ You don't have an alias yet — ask staff to add you with "
                    "`!alias add @user <alias>` so your attacks can be tracked.",
                )
            key = my_alias.lower()
            names = await self._player_attack_names(
                guild.id, user.id, war, my_alias)

            async with self.locks[channel_id]:
                # Fresh read under the lock: a report may have landed meanwhile.
                war = await get_war(channel_id, guild.id)
                if not war or not war.get("is_active"):
                    return await self._reply_ephemeral(interaction, "ℹ️ No active war here.")
                old_total = self._player_attack_total(war, names)
                if count is None:
                    target = required
                    window_open = False  # legacy one-tap: never re-add
                else:
                    target = min(int(count), required) if required else int(count)
                    window_open = missing_window_open(to_utc(war.get("war_start")), war_end=war_end_at(war))
                counts, missing, _old = set_player_total(
                    war, my_alias, user.id, names, target, required, window_open)
                new_total = int(counts.get(key) or 0)
                await update_war(channel_id, guild.id, {
                    "attack_counts": counts,
                    "missing_list": missing,
                    # A player who reports again is chased again, even if
                    # staff had removed them from the missing list earlier.
                    "missing_excluded": _without_exclusion(
                        war, my_alias, *sorted(names)),
                })
                if new_total > old_total:
                    await _log_attack_safely(
                        guild.id, channel_id, war.get("war_start"),
                        user.id, my_alias, new_total - old_total, "self",
                    )
            # Only the person who pressed the button sees this (ephemeral).
            if new_total > old_total:
                note = f"✅ Logged **{new_total - old_total}** attack(s) for **{my_alias}**."
            elif new_total < old_total:
                note = f"✏️ Corrected **{my_alias}**'s attacks."
            else:
                note = f"ℹ️ Nothing new to log for **{my_alias}**."
            left = max(required - new_total, 0)
            tail = "all done! 🎉" if not left else f"{left} left to go."
            await self._reply_ephemeral(
                interaction,
                f"{note}\n**{new_total}/{required}** attacks recorded — {tail}")
        except Exception as e:
            print(f"Attack button failed: {e}")
            await self._reply_ephemeral(
                interaction, "❌ Could not record your attacks. Try `attacks done`.")

    async def _alias_target(self, ctx, raw):
        """Resolve an alias name or an @mention of an aliased member to its row."""
        raw = (raw or "").strip()
        mention = re.fullmatch(r"<@!?(\d+)>", raw)
        discord_id = int(mention.group(1)) if mention else None
        if discord_id is not None:
            row = await self._lookup_alias(ctx.guild.id, discord_id=discord_id)
            if not row:
                return None, "❌ That user has no alias yet. Add one with `!alias add @user <alias>`."
            return row, None
        if not raw:
            return None, "❌ Provide an alias name or @mention an aliased member."
        row = await self._lookup_alias(ctx.guild.id, name=raw)
        if not row:
            return None, f"❌ No alias `{raw.lower()}` in this server. Add it with `!alias add @user {raw.lower()}`."
        return row, None

    async def _removal_name(self, ctx, raw):
        """Name to drop from a JSONB list.

        Removal must still work after the alias itself was deleted or renamed,
        so unlike add it falls back to the raw lower-cased text.
        """
        raw = (raw or "").strip()
        if not raw:
            return None
        mention = re.fullmatch(r"<@!?(\d+)>", raw)
        if mention:
            row = await self._lookup_alias(ctx.guild.id, discord_id=int(mention.group(1)))
            return (row.get("alias_name") or "").lower() if row else None
        return raw.lower()

    async def _resolve_targets(self, ctx, args):
        """Resolve every player named in one argument; return (rows, error lines)."""
        targets = split_targets(args)
        if not targets:
            return [], []
        team = await asyncio.to_thread(get_team_by_channel, ctx.guild.id, ctx.channel.id)
        roster = (await asyncio.to_thread(get_team_players, ctx.guild.id, team["id"])
                  if team else None)
        rows, errors = [], []
        for target in targets:
            row, error = await self._alias_target(ctx, target)
            if error:
                errors.append(error)
                continue
            if roster and int(row.get("discord_id") or 0) not in roster:
                errors.append(
                    f"❌ `{(row.get('alias_name') or '').lower()}` isn't on "
                    f"**{team.get('name')}**'s roster. Add them with "
                    f"`!team add @user {team.get('name')}` first.")
                continue
            rows.append(row)
        return rows, errors

    async def war_missing(self, ctx, subaction, args):
        sub = (subaction or "list").lower()
        if sub not in ("list", "add", "remove"):
            return await ctx.send("Usage: `!war missing list`, `!war missing add <alias>` or `!war missing remove <alias>`")
        if sub != "list" and not await is_team_staff(ctx.author, ctx.channel.id, "war"):
            return await ctx.send(feature_denied("war"))
        async with self.locks[ctx.channel.id]:
            war = await get_war(ctx.channel.id, ctx.guild.id)
            if not war:
                return await ctx.send("ℹ️ No war data found.")
            war = await self._attach_roster(war, ctx.guild.id, ctx.channel.id)
            start = to_utc(war.get("war_start"))
            if war.get("is_active") and not missing_window_open(start, war_end=war_end_at(war)):
                return await ctx.send(
                    f"⏳ The missing list {missing_window_eta(start, war_end=war_end_at(war))} "
                    "(last 12h of the war) — nothing to change yet.")
            missing = _sort_entries(war.get("missing_list") or [])
            absent = war.get("absent_list") or []
            excluded = _normalise_entries(war.get("missing_excluded") or [])
            if sub == "list":
                if not missing:
                    return await ctx.send("✅ The missing list is empty.")
                return await ctx.send("⚠️ **Missing:** " + (
                    self._display_entries(missing, ctx.guild, war.get("team_roster"))
                    or "None"))
            if sub == "remove":
                targets = split_targets(args)
                if not targets:
                    return await ctx.send("❌ Provide an alias name to remove.")
                removed, notes = [], []
                for target in targets:
                    name = await self._removal_name(ctx, target)
                    if name and any(_entry_name(entry) == name for entry in missing):
                        missing = [entry for entry in missing if _entry_name(entry) != name]
                        removed.append(name)
                    else:
                        notes.append(f"❌ `{name or target}` is not on the missing list.")
                if removed:
                    # Staff said "stop chasing them": remember it, or the bot's
                    # roster auto-sync re-adds them on the next tick.
                    for name in removed:
                        if not any(_entry_name(item) == name for item in excluded):
                            excluded.append({"name": name})
                    excluded = _sort_entries(excluded)
                    await update_war(ctx.channel.id, ctx.guild.id, {
                        "missing_list": missing, "missing_excluded": excluded,
                    })
                    notes.insert(0, f"✅ Removed {_players_text(removed)} from missing: "
                                    f"{_name_list(removed)}.")
                return await ctx.send(_reply_lines(notes))

            rows, errors = await self._resolve_targets(ctx, args)
            if not rows and not errors:
                return await ctx.send("❌ Provide an alias name or @mention an aliased member.")
            cfg = await get_settings(ctx.guild.id, ctx.channel.id)
            required = cfg["attacks_required"]
            counts = {str(key).lower(): int(total or 0)
                      for key, total in (war.get("attack_counts") or {}).items()}
            added, notes = [], list(errors)
            for row in rows:
                name = (row.get("alias_name") or "").lower()
                entry = {"name": name}
                if row.get("discord_id") is not None:
                    entry["id"] = row["discord_id"]
                if required and counts.get(name, 0) >= required:
                    # Self-report is the source of truth: a player who already
                    # reported is never put back on the missing list.
                    notes.append(f"ℹ️ `{name}` already reported {counts[name]}/{required} "
                                 "— not added to missing.")
                elif any(_entry_name(item) == name for item in absent
                         if is_active(item)):
                    notes.append(f"🏖️ `{name}` is excused.")
                elif any(_entry_name(item) == name for item in missing):
                    notes.append(f"ℹ️ `{name}` is already on the missing list.")
                else:
                    missing.append(entry)
                    added.append(name)
            if added:
                kept_exclusions = [item for item in excluded
                                   if _entry_name(item) not in set(added)]
                missing = _sort_entries(missing)
                await update_war(ctx.channel.id, ctx.guild.id, {
                    "missing_list": missing,
                    "missing_excluded": kept_exclusions,
                })
                notes.insert(0, f"✅ Added {_players_text(added)} to missing: "
                                f"{_name_list(added)}. War announcements will ping them.")
            return await ctx.send(_reply_lines(notes))

    async def war_absent(self, ctx, subaction, args):
        if not await require_premium(ctx):
            return
        sub = (subaction or "list").lower()
        if sub not in ("list", "add", "remove"):
            return await ctx.send("Usage: `!war absent list`, `!war absent add <alias>` or `!war absent remove <alias>`")
        if sub != "list" and not await is_team_staff(ctx.author, ctx.channel.id, "war"):
            return await ctx.send(feature_denied("war"))
        async with self.locks[ctx.channel.id]:
            war = await get_war(ctx.channel.id, ctx.guild.id)
            if not war:
                return await ctx.send("ℹ️ No war data found.")
            war = await self._attach_roster(war, ctx.guild.id, ctx.channel.id)
            absent, missing = war.get("absent_list") or [], war.get("missing_list") or []
            if sub == "list":
                if not absent:
                    return await ctx.send("✅ The excused list is empty.")
                return await ctx.send("🏖️ **Excused:** " + (
                    self._display_entries(absent, ctx.guild,
                                          war.get("team_roster"), with_period=True)
                    or "None"))
            if sub == "remove":
                targets = split_targets(args)
                if not targets:
                    return await ctx.send("❌ Provide an alias name to remove.")
                removed, notes = [], []
                for target in targets:
                    name = await self._removal_name(ctx, target)
                    if name and any(_entry_name(entry) == name for entry in absent):
                        absent = [entry for entry in absent if _entry_name(entry) != name]
                        removed.append(name)
                    else:
                        notes.append(f"❌ `{name or target}` is not on the excused list.")
                if removed:
                    await update_war(
                        ctx.channel.id, ctx.guild.id, {"absent_list": absent})
                    notes.insert(0, f"✅ Removed {_players_text(removed)} from excused: "
                                    f"{_name_list(removed)}.")
                return await ctx.send(_reply_lines(notes))

            rows, errors = await self._resolve_targets(ctx, args)
            if not rows and not errors:
                return await ctx.send("❌ Provide an alias name or @mention an aliased member.")
            added, notes = [], list(errors)
            for row in rows:
                name = (row.get("alias_name") or "").lower()
                entry = {"name": name}
                if row.get("discord_id") is not None:
                    entry["id"] = row["discord_id"]
                if any(_entry_name(item) == name for item in absent):
                    notes.append(f"ℹ️ `{name}` is already excused.")
                else:
                    absent.append(entry)
                    missing = [item for item in missing if _entry_name(item) != name]
                    added.append(name)
            if added:
                await update_war(ctx.channel.id, ctx.guild.id, {
                    "absent_list": absent, "missing_list": missing})
                notes.insert(0, f"🏖️ Added {_players_text(added)} to excused: "
                                f"{_name_list(added)}.")
            return await ctx.send(_reply_lines(notes))

    async def war_attacks(self, ctx, args):
        if not await is_team_staff(ctx.author, ctx.channel.id, "war"):
            return await ctx.send(feature_denied("war"))
        args = (args or "").strip()
        if not args:
            return await ctx.send("Usage: `!war attacks <alias> <count>`")
        if "|" in args:
            name_part, count_part = args.split("|", 1)
            raw_name, count = name_part.strip(), count_part.strip()
        else:
            parts = args.rsplit(maxsplit=1)
            if len(parts) != 2:
                return await ctx.send("Usage: `!war attacks <alias> <count>` (or `alias | count`)")
            raw_name, count = parts[0].strip(), parts[1].strip()
        if not DIGITS_RE.fullmatch(count):
            return await ctx.send("❌ Count must be a number.")

        # Roster-checked lookup: a captain must not write counts for another
        # team's player into this team's war.
        rows, errors = await self._resolve_targets(ctx, raw_name)
        if errors or not rows:
            return await ctx.send(_reply_lines(errors) or "❌ Unknown player.")
        row = rows[0]
        name = (row.get("alias_name") or "").lower()
        discord_id = row.get("discord_id")

        cfg = await get_settings(ctx.guild.id, ctx.channel.id)
        required = cfg["attacks_required"]
        async with self.locks[ctx.channel.id]:
            war = await get_war(ctx.channel.id, ctx.guild.id)
            if not war:
                return await ctx.send("ℹ️ No war data found.")
            if not war.get("is_active"):
                return await ctx.send("ℹ️ No active war here.")
            new_count = min(int(count), required) if required else int(count)
            names = await self._player_attack_names(
                ctx.guild.id, discord_id, war, name)
            counts, missing, old_count = set_player_total(
                war, name, discord_id, names, new_count, required,
                missing_window_open(to_utc(war.get("war_start")), war_end=war_end_at(war)))
            await update_war(ctx.channel.id, ctx.guild.id, {
                "attack_counts": counts,
                "missing_list": missing,
                "missing_excluded": _without_exclusion(war, name, *sorted(names)),
            })
            if new_count != old_count:
                # war_logs.source='staff': audit trail for manual corrections.
                await _log_attack_safely(
                    ctx.guild.id, ctx.channel.id, war.get("war_start"),
                    discord_id, name, new_count - old_count, "staff",
                )
        await ctx.send(f"✅ `{name}`: {new_count}/{required} attacks.")

    async def war_check(self, ctx):
        if not await is_team_staff(ctx.author, ctx.channel.id, "war"):
            return await ctx.send(feature_denied("war"))
        war = await get_war(ctx.channel.id, ctx.guild.id)
        if not war:
            return await ctx.send("ℹ️ No war data found.")
        war = await self._attach_roster(war, ctx.guild.id, ctx.channel.id)
        cfg = await get_settings(ctx.guild.id, ctx.channel.id)
        required = cfg["attacks_required"]
        # Reconcile against the roster instead of reading the stored missing
        # list: before the last 12h that list is empty, which used to make every
        # player who has not reported invisible here.
        alias_rows, roster, _team, _skipped, aliases_ok = await self._missing_universe(
            ctx.guild.id, ctx.channel.id)
        counts = {str(name).strip().lower(): int(total or 0)
                  for name, total in (war.get("attack_counts") or {}).items()}
        names_by_id = {}
        for row in alias_rows:
            discord_id = row.get("discord_id")
            if discord_id is None:
                continue
            name = (row.get("alias_name") or "").strip().lower()
            if name:
                names_by_id.setdefault(str(discord_id), set()).add(name)
        if aliases_ok and alias_rows:
            short = reconcile_missing(
                war, alias_rows, roster_ids=roster, required=required,
                exempt_absent=cfg["exempt_absent"],
                now=datetime.now(timezone.utc))
        else:
            # Manual/unlinked channel: the stored list is the only truth, plus
            # the excused players when absences are not exempt.
            short = _normalise_entries(war.get("missing_list") or [])
            if not cfg["exempt_absent"]:
                short = _sort_entries(short + [
                    entry for entry in _normalise_entries(war.get("absent_list"))
                    if is_active(entry)])
        rows = sorted(
            ((_entry_label(entry), _entry_attack_total(entry, counts, names_by_id))
             for entry in short),
            key=lambda row: (row[1], row[0].casefold()))
        embed = discord.Embed(title=f"📋 Below {required} attacks",
                              color=discord.Color.orange())
        if rows:
            embed.description = "\n".join(
                f"• {name} — {total}/{required}" for name, total in rows)
        else:
            embed.description = "✅ Everyone met the requirement."
        await ctx.send(embed=embed)

    async def _resolve_member(self, ctx, raw):
        """Resolve ``@mention`` / id / display name to a member without an API call when cached."""
        raw = (raw or "").strip()
        if not raw:
            return None
        match = re.fullmatch(r"<@!?(\d+)>", raw)
        if match:
            return ctx.guild.get_member(int(match.group(1)))
        name_query = raw[1:].strip() if raw.startswith("@") else raw
        member = ctx.guild.get_member_named(name_query)
        if member:
            return member
        # Only fall back to a mention when the raw argument actually names that
        # member; otherwise "!warning add sam reason @bob" would warn bob.
        for mentioned in getattr(ctx.message, "mentions", []) or []:
            if (raw in (mentioned.mention, str(mentioned.id))
                    or name_query.lower() in (
                        getattr(mentioned, "display_name", "").lower(),
                        getattr(mentioned, "name", "").lower())):
                return mentioned
        try:
            results = await ctx.guild.query_members(query=name_query, limit=5)
        except Exception:
            results = []
        return results[0] if results else None

    async def warning_dispatch(self, ctx, action, target, reason):
        if not await require_premium(ctx): return
        if not await has_feature(ctx.author, "war"): return await ctx.send(feature_denied("war"))
        action = (action or "").lower()
        if action in ("help", ""):
            from cogs.help import build_topic

            return await ctx.send(embed=build_topic("warning", True))
        usage = "Usage: `!warning add @user <reason>` · `!warning list [@user]` · `!warning remove <id>`"
        if action not in ("add", "list", "remove"):
            return await ctx.send(usage)

        try:
            if action == "remove":
                if not (target or "").isdigit():
                    return await ctx.send("❌ Usage: `!warning remove <id>` — get IDs from `!warning list`.")
                res = await asyncio.to_thread(
                    supabase.table("warnings").delete()
                    .eq("id", int(target)).eq("guild_id", ctx.guild.id).execute
                )
                return await ctx.send("✅ Warning removed." if res.data else "❌ Not found.")

            if action == "list" and not target:
                res = await asyncio.to_thread(
                    supabase.table("warnings").select("id, discord_id, reason, status")
                    .eq("guild_id", ctx.guild.id).order("created_at", desc=True).limit(30).execute
                )
                # A cleared warning was overturned (the player attacked in the game but never
                # reported it). The dashboard keeps it as history; the Discord list is live only.
                rows = [row for row in (res.data or [])
                        if str(row.get("status") or "").strip().lower() != "cleared"][:15]
                if not rows:
                    return await ctx.send("✅ No warnings recorded for this server.")
                embed = discord.Embed(title=f"⚠️ Warnings ({len(rows)})", color=discord.Color.red())
                # Players are shown by alias, never by Discord id or mention. The
                # ticket number stays: `!warning remove <id>` needs it.
                aliases = {}
                for discord_id in {w["discord_id"] for w in rows}:
                    aliases[discord_id] = await asyncio.to_thread(
                        get_player_alias, ctx.guild.id, discord_id)
                for w in rows:
                    who = aliases.get(w["discord_id"]) or "No alias"
                    embed.add_field(name=f"ID {w['id']} · {who}",
                                    value=_short(w.get("reason"), 300), inline=False)
                return await ctx.send(embed=embed)

            if not target:
                return await ctx.send(usage)

            member = await self._resolve_member(ctx, target)
            if member is None:
                return await ctx.send(f"❌ Couldn't find a member called `{target}`. Try mentioning them.")
            if action == "add":
                alias_row = await self._lookup_alias(ctx.guild.id, discord_id=member.id)
                if not alias_row:
                    return await ctx.send("❌ That member has no alias yet. Add one with `!alias add @user <alias>` — warnings use aliases like the dashboard.")
                reason_text = (reason or "No reason provided").strip()
                # warnings.discord_id is a foreign key into users.
                await asyncio.to_thread(ensure_user, member.id)
                await asyncio.to_thread(
                    supabase.table("warnings").insert({
                        "guild_id": ctx.guild.id, "discord_id": member.id,
                        "reason": reason_text, "issued_by": ctx.author.id,
                    }).execute
                )
                await ctx.send(f"📌 **{alias_row['alias_name']}** has been warned.")
                # DM the warned player so the warning is not only visible to
                # staff. Closed DMs / a blocked bot must never break the command.
                dm = discord.Embed(
                    title="⚠️ Warning received",
                    description=_short(reason_text, 1500),
                    color=discord.Color.red(),
                )
                dm.set_footer(text=f"From {ctx.guild.name}")
                try:
                    await member.send(embed=dm)
                except discord.HTTPException:
                    await ctx.send("*(Couldn't DM them — their DMs may be closed.)*")
            else:
                res = await asyncio.to_thread(
                    supabase.table("warnings").select("*")
                    .eq("guild_id", ctx.guild.id).eq("discord_id", member.id)
                    .order("created_at", desc=True).limit(20).execute
                )
                rows = [row for row in (res.data or [])
                        if str(row.get("status") or "").strip().lower() != "cleared"][:10]
                if not rows: return await ctx.send(f"✅ **{member.display_name}** has no warnings.")
                embed = discord.Embed(title=f"Warnings for {member.display_name}", color=discord.Color.red())
                for w in rows:
                    embed.add_field(name=f"ID {w['id']}", value=_short(w.get("reason"), 500), inline=False)
                await ctx.send(embed=embed)
        except Exception as e:
            print(f"Warning command failed in {getattr(ctx.channel, 'id', '?')}: {e}")
            await ctx.send("❌ Could not complete that warning action (database error).")

    @commands.command(name="warning")
    @commands.guild_only()
    async def warning_group(self, ctx, action: str = None, target: str = None, *, reason: str = None):
        await self.warning_dispatch(ctx, action, target, reason)

    async def war_warning(self, ctx, subaction, args):
        parts = (args or "").split(maxsplit=1)
        await self.warning_dispatch(ctx, subaction, parts[0] if parts else None, parts[1] if len(parts) > 1 else None)

    async def _owes_attacks(self, message, war):
        """True when this member still has attacks to report.

        Only then is a plain "attacks done" worth asking for, so finished players
        and ordinary chat are never nagged.
        """
        return await self._owes_attacks_for(
            message.guild.id, message.channel.id, message.author.id, war)

    async def _owes_attacks_for(self, guild_id, channel_id, user_id, war):
        """``_owes_attacks`` for a member id (typed reports carry a message)."""
        my_alias = await self._pick_alias(
            guild_id, user_id, war.get("missing_list") or [],
            war.get("attack_counts") or {})
        if not my_alias:
            return False
        cfg = await get_settings(guild_id, channel_id)
        required = cfg["attacks_required"]
        names = await self._player_attack_names(guild_id, user_id, war, my_alias)
        total = self._player_attack_total(war, names)
        return not required or total < required

    async def _ask_for_plain_report(self, message):
        """Tag the author and mark the message: only a plain report is recorded."""
        try:
            await message.add_reaction("❓")
        except discord.HTTPException as e:
            print(f"Could not mark an attack message in {message.channel.id}: {e}")
        try:
            await message.reply(
                f"{message.author.mention} — I only record a plain "
                "`attacks done` or `attacks done 4` message. Send that as the whole "
                "message and I'll log it; nothing was recorded from this one.",
                mention_author=False,
            )
        except discord.HTTPException as e:
            print(f"Could not ask for a plain attack report in {message.channel.id}: {e}")

    async def _team_report_block(self, guild, channel_id, member, war):
        """Why this member may not report here, or None when they may.

        A sub-team is identified by its Discord role (the setup value), with the
        team roster as the fallback when no role is configured. Channels with no
        linked team stay open (legacy single-team servers run a manual list).
        """
        if guild is None or member is None:
            return "Try this from the server channel."
        try:
            team = await asyncio.to_thread(get_team_by_channel, guild.id, channel_id)
        except Exception:
            team = None
        if not team:
            return None
        role_id = (war or {}).get("team_role_id") or team.get("team_role_id")
        if not role_id:
            try:
                role_id = await asyncio.to_thread(get_team_role_id, guild.id, channel_id)
            except Exception:
                role_id = None
        if role_id:
            try:
                wanted = int(role_id)
            except (TypeError, ValueError):
                wanted = None
            role = guild.get_role(wanted) if wanted is not None else None
            if role is not None:
                has_role = any(getattr(item, "id", None) == wanted
                               for item in getattr(member, "roles", []) or [])
                if not has_role:
                    return ("❌ You're not on this sub-team — report in your own "
                            "team's war channel.")
                return None
        try:
            roster = await asyncio.to_thread(get_team_players, guild.id, team["id"])
        except Exception:
            roster = set()
        if roster and str(member.id) not in {str(player) for player in roster}:
            return ("❌ You're not on this sub-team — report in your own team's "
                    "war channel.")
        return None

    async def _attack_prompt_guard(self, interaction):
        """``(allowed, reason, war)`` before a reminder button asks for a count.

        The reason is shown ephemerally to the presser. This is what turns an old
        reminder message in the channel into "check the latest message" instead
        of a count question that can never be recorded.
        """
        guild = getattr(interaction, "guild", None)
        user = getattr(interaction, "user", None)
        channel = getattr(interaction, "channel", None)
        channel_id = (getattr(interaction, "channel_id", None)
                      or getattr(channel, "id", None))
        if (guild is None or user is None or channel_id is None
                or getattr(user, "bot", False)):
            return False, "Try this from the server channel.", None
        war = await get_war(channel_id, guild.id)
        if not war:
            return False, ("ℹ️ No active war here — wait for staff to start the "
                           "next war."), None
        start = to_utc(war.get("war_start"))
        now = datetime.now(timezone.utc)
        war_end = war_end_at(war) or (start + WAR if start else None)
        phase = phase_at(start, now, war_end)
        if not war.get("is_active") or phase == "ended":
            return False, ("🏁 The war has ended — wait for staff to start a new "
                           "war."), None
        if phase != "attack":
            return False, "⏳ Attacks can only be reported once the attack phase starts.", None
        message = getattr(interaction, "message", None)
        carried = reminder_war_end(message) if message is not None else None
        if carried is not None and carried != int(war_end.timestamp()):
            return False, (
                "⚠️ That's an old reminder — check the latest message in this "
                "channel. If the war ended, wait for staff to start a new one."), None
        blocked = await self._team_report_block(guild, channel_id, user, war)
        if blocked:
            return False, blocked, None
        cfg = await get_settings(guild.id, channel_id)
        required = cfg["attacks_required"]
        alias = await self._pick_alias(
            guild.id, user.id, war.get("missing_list") or [],
            war.get("attack_counts") or {})
        if not alias:
            return False, (
                "❌ You don't have an alias yet — ask staff to add you with "
                "`!alias add @user <name>` so your attacks can be tracked."), None
        names = await self._player_attack_names(guild.id, user.id, war, alias)
        total = self._player_attack_total(war, names)
        if required and total >= required:
            return False, (
                f"✅ You've already reported {total}/{required} attacks for this "
                "war. Send `attacks done <number>` if you need to correct it."), None
        return True, None, war

    async def _ask_for_count(self, member, channel, interaction=None):
        """Ask one player how many attacks they did — never assume the maximum.

        A button press is an interaction, so the question is an ephemeral
        message only that player can see. A typed ``attacks done`` cannot carry
        an ephemeral reply in Discord: for that the same one-line question is
        posted in the war channel and the answer stays private behind the modal.
        Nothing is recorded until the count is submitted. DMs are never used
        here — they are reserved for pass/billing notices.
        """
        view = CountPromptView(self, author_id=member.id)
        question = ("How many attacks have you done? "
                    "Tap **Enter count** — only you see the answer.")
        if interaction is not None:
            try:
                if interaction.response.is_done():
                    # The button was acknowledged early; put the question there.
                    await interaction.edit_original_response(
                        content=question, view=view)
                else:
                    await interaction.response.send_message(
                        question, ephemeral=True, view=view)
            except (discord.HTTPException, AttributeError, TypeError) as e:
                print(f"Could not show the private attack prompt: {e}")
            return
        key = (getattr(channel, "id", None), getattr(member, "id", None))
        old = self.pending_prompts.pop(key, None)
        if old is not None:
            # Typing "attacks done" repeatedly used to post a new public prompt
            # every time; remove the previous one first.
            try:
                await old.delete()
            except Exception:
                pass
        try:
            sent = await channel.send(f"{member.mention} — {question}", view=view)
        except (discord.HTTPException, AttributeError, TypeError) as e:
            print(f"Could not ask for an attack count in "
                  f"{getattr(channel, 'id', '?')}: {e}")
            return
        view.prompt = sent
        self.pending_prompts[key] = sent

    async def _reply_then_delete(self, message, content, delay=15):
        """Answer a mistaken report briefly, then remove the reply again."""
        try:
            sent = await message.reply(content, mention_author=False)
        except (discord.HTTPException, AttributeError, TypeError) as e:
            print(f"Could not answer an attack report in {message.channel.id}: {e}")
            return

        async def _later():
            try:
                await asyncio.sleep(delay)
                await sent.delete()
            except Exception:
                pass

        try:
            asyncio.get_running_loop().create_task(_later())
        except RuntimeError:
            pass

    async def _record_text_report(self, message, war, reported):
        """Apply one plain "attacks done" report; return what the reply needs.

        Returns ``(alias, total, required, completed, was_missing)`` or None when
        the author has no alias (the player is told how to get one).
        """
        cfg = await get_settings(message.guild.id, message.channel.id)
        required = cfg["attacks_required"]

        # Sub-team channels only accept reports from that team's members (role
        # first, roster fallback) so a report can never land in the wrong war.
        blocked = await self._team_report_block(
            message.guild, message.channel.id, message.author, war)
        if blocked:
            await self._reply_then_delete(message, blocked)
            return None
        if reported and reported > MAX_REQUIRED_ATTACKS:
            await self._reply_then_delete(
                message,
                f"❌ A war only allows {MAX_REQUIRED_ATTACKS} attacks per player.")
            return None

        # Aliases are the single player identity: without one, nothing is logged.
        my_alias = await self._pick_alias(
            message.guild.id, message.author.id, war.get("missing_list") or [],
            war.get("attack_counts") or {})
        if not my_alias:
            try:
                await message.reply(
                    "❌ You don't have an alias yet — ask staff to add you with "
                    "`!alias add @user <alias>` so your attacks can be tracked.",
                    mention_author=False,
                )
            except discord.HTTPException:
                pass
            return None

        key = my_alias.lower()
        was_missing = any(
            _entry_name(entry) == key
            or (isinstance(entry, dict) and str(entry.get("id")) == str(message.author.id))
            for entry in war.get("missing_list") or [])
        done = reported or required
        names = await self._player_attack_names(
            message.guild.id, message.author.id, war, my_alias)

        # Absolute text count, capped at the requirement: pressing the button
        # as well can never push the total over the cap. A downward correction
        # puts the player back on the missing list while the list is open.
        counts, missing, old_total = set_player_total(
            war, my_alias, message.author.id, names, done, required,
            missing_window_open(to_utc(war.get("war_start")), war_end=war_end_at(war)))
        total = int(counts.get(key) or 0)

        await update_war(message.channel.id, message.guild.id, {
            "missing_list": missing,
            "attack_counts": counts,
            "missing_excluded": _without_exclusion(
                war, my_alias, *sorted(names)),
        })
        # A lower text count is a correction, not a new attack: never log a
        # negative delta from the text path (only the staff undo is negative).
        log_delta = max(0, total - old_total)
        if log_delta:
            await _log_attack_safely(
                message.guild.id, message.channel.id,
                war.get("war_start"), message.author.id, my_alias,
                log_delta, "self", message_id=message.id,
            )
        completed = required > 0 and total >= required
        return my_alias, total, required, completed, was_missing

    @commands.Cog.listener()
    async def on_message(self, message):
        if message.author.bot or not message.guild: return
        text = (message.content or "").strip()
        if not DONE_ANY_RE.search(text): return
        plain, reported = parse_done_report(text)
        blocked = nudge = ended = False
        result = None
        async with self.locks[message.channel.id]:
            war = await get_war(message.channel.id, getattr(getattr(message.channel, "guild", None), "id", None))
            if not war:
                return
            start = to_utc(war.get("war_start"))
            war_end = war_end_at(war) or (start + WAR if start else None)
            phase = phase_at(start, datetime.now(timezone.utc), war_end)
            if not war.get("is_active") or phase == "ended":
                # The row may linger until the updater closes it; reporting is
                # over either way, so tell the player instead of asking a count.
                ended = True
            elif phase != "attack":
                blocked = True
            elif not plain:
                # A chat line that mentions the phrase is not a report: prompt
                # only a member who still owes attacks, and record nothing.
                nudge = await self._owes_attacks(message, war)
            elif reported is None:
                # A bare "attacks done" is a claim, not a count: ask the player
                # privately how many they did instead of assuming the maximum.
                pass
            else:
                result = await self._record_text_report(message, war, reported)

        if ended:
            if not plain:
                return
            return await self._reply_then_delete(
                message,
                "🏁 The war has ended — wait for staff to start a new war. "
                "Nothing was recorded.")
        if blocked:
            return await self._reply_then_delete(
                message,
                "⏳ Attacks can only be reported once the attack phase starts "
                f"(<t:{int((war_end - ATTACK).timestamp())}:R>).")
        if nudge:
            return await self._ask_for_plain_report(message)
        if plain and reported is None:
            blocked = await self._team_report_block(
                message.guild, message.channel.id, message.author, war)
            if blocked:
                return await self._reply_then_delete(message, blocked)
            alias = await self._pick_alias(
                message.guild.id, message.author.id,
                war.get("missing_list") or [], war.get("attack_counts") or {})
            if not alias:
                return await self._reply_then_delete(
                    message,
                    "❌ You don't have an alias yet — ask staff to add you with "
                    "`!alias add @user <name>` so your attacks can be tracked.")
            return await self._ask_for_count(message.author, message.channel)
        if result is None:
            return
        my_alias, total, required, completed, was_missing = result
        # Quiet acknowledgement: one reaction on the player's own report, no
        # confirmation line in the channel.
        try:
            await message.add_reaction("✅")
        except (discord.HTTPException, AttributeError, TypeError) as e:
            print(f"Could not acknowledge an attack log in {message.channel.id}: {e}")
        if completed and was_missing:
            # Staff can still undo a wrong report by reacting ❌ to it (the
            # reaction listener below), keeping the channel clean otherwise.
            if len(self.done_replies) > 500:
                self.done_replies.pop(next(iter(self.done_replies)), None)
            self.done_replies[message.id] = {
                "name": my_alias,
                "id": message.author.id,
                "war_start": war.get("war_start"),
            }
            try:
                await message.add_reaction("❌")
            except (discord.HTTPException, AttributeError, TypeError) as e:
                print(f"Could not add undo reaction in {message.channel.id}: {e}")

    @commands.Cog.listener()
    async def on_raw_reaction_add(self, payload):
        if payload.user_id == self.bot.user.id: return
        emoji = str(payload.emoji)
        if emoji == "❌":
            return await self._undo_attack_report(payload)

    async def _undo_attack_report(self, payload):
        """A staff ❌ on a report undoes it (a wrong completion goes back missing)."""
        entry = self.done_replies.get(payload.message_id)
        if not entry:
            # A restart wipes memory: the self-report war_logs row still carries
            # the message id, so rebuild the entry from there (never raises).
            entry = await asyncio.to_thread(
                _load_persisted_undo_entry, payload.message_id)
            if not entry: return
        if isinstance(entry, str):
            # Entries from before the stored-shape change are plain names.
            entry = {"name": entry}
        name = (entry.get("name") or "").lower()
        if not name: return
        guild = self.bot.get_guild(payload.guild_id)
        reactor = guild.get_member(payload.user_id) if guild else None
        if not reactor or not await is_team_staff(reactor, payload.channel_id, "war"): return

        async with self.locks[payload.channel_id]:
            war = await get_war(payload.channel_id, payload.guild_id)
            if not war or not war.get("is_active"): return
            if not _war_start_matches(entry.get("war_start"), war.get("war_start")):
                # A new war owns this channel now; leave the old reply alone.
                self.done_replies.pop(payload.message_id, None)
                return
            missing = war.get("missing_list") or []
            counts = dict(war.get("attack_counts") or {})
            old_total = int(counts.get(name) or 0)
            if not any(_entry_name(m) == name for m in missing):
                # Keep the stored Discord id so the reminder mentions survive
                # an alias rename. Outside the last 12h the list stays silent:
                # the undo still clears the count and writes its log entry.
                update = {
                    "attack_counts": counts,
                    "missing_excluded": _without_exclusion(war, name),
                }
                counts[name] = 0
                if missing_window_open(to_utc(war.get("war_start")), war_end=war_end_at(war)):
                    missing = list(missing) + [dict(entry)]
                    update["missing_list"] = missing
                await update_war(
                    payload.channel_id, payload.guild_id, update)
                if old_total:
                    await _log_attack_safely(
                        payload.guild_id, payload.channel_id,
                        war.get("war_start"), entry.get("id") or reactor.id,
                        name, -old_total, "undo",
                    )

        self.done_replies.pop(payload.message_id, None)
        # Clear the persisted marker so a second ❌ on the same report is a no-op.
        await asyncio.to_thread(_clear_persisted_undo_marker, payload.message_id)
        channel = self.bot.get_channel(payload.channel_id)
        if channel: await channel.send(f"↩️ **{name}** re-added to missing by {reactor.display_name}.")

    async def show_help(self, ctx):
        from cogs.help import build_topic

        is_staff = await is_staff_member(ctx.author)
        await ctx.send(embed=build_topic("war", is_staff))

async def setup(bot):
    await bot.add_cog(WarTracker(bot))
