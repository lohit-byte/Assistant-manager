"""Pure helpers for the absence channel.

Players (or staff) post an absence in the configured absence channel, one
absence per line, naming the player's alias and the period they are away::

    sam 19 Nov - 21 Nov
    sam, bob 2026-11-19 18:00 to 2026-11-21 22:00
    <@200> 19/11/2026 - 21/11/2026

The parsed entry is stored in ``wars.absent_list`` as::

    {"name": "sam", "id": 200,
     "start": "2026-11-19T00:00:00+00:00", "end": "2026-11-21T23:59:59+00:00",
     "raw": "sam 19 Nov - 21 Nov"}

Entries written by ``!war absent add`` have no ``start``/``end`` and always
count as excused (legacy manual entry). A dated entry excuses the player only
while ``start <= now <= end``; after the end the player is chased again and the
entry is pruned from the war row.

Everything here is dependency-free so the bot tests can exercise it offline.
Dates without a year resolve to the next reasonable year (an absence starting
more than ~6 months in the past rolls to next year), and a missing time means
the whole day. Dates are wall-clock dates in the server's configured time zone
(``guilds.timezone``); with no valid zone they are UTC as before. Periods are
always stored as UTC timestamps, matching the war clock.
"""

from __future__ import annotations

import re
from datetime import date, datetime, time, timedelta, timezone, tzinfo
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError, available_timezones

UTC = timezone.utc
MONTHS = {
    "jan": 1, "january": 1,
    "feb": 2, "february": 2,
    "mar": 3, "march": 3,
    "apr": 4, "april": 4,
    "may": 5,
    "jun": 6, "june": 6,
    "jul": 7, "july": 7,
    "aug": 8, "august": 8,
    "sep": 9, "sept": 9, "september": 9,
    "oct": 10, "october": 10,
    "nov": 11, "november": 11,
    "dec": 12, "december": 12,
}
_MONTH_RE = "|".join(sorted(MONTHS, key=len, reverse=True))
_RANGE_SEP = r"(?:-|–|—|to|until|through|→|->)"
_TIME = r"(?:\s+(?:at\s+)?(?P<time>\d{1,2})(?::(?P<min>\d{2}))?\s*(?P<meridiem>am|pm|h)?)?"
_DATE_PATTERNS = [
    # 2026-11-19
    re.compile(r"(?P<iso>\d{4}-\d{1,2}-\d{1,2})" + _TIME, re.I),
    # 19/11/2026, 19.11.2026, 19-11-2026, 19/11, 23-11
    re.compile(r"(?P<num>\d{1,2}[/.\-]\d{1,2}(?:[/.\-]\d{2,4})?)" + _TIME, re.I),
    # 19 Nov 2026 / 19 November
    re.compile(r"(?P<day>\d{1,2})\s+(?P<month>" + _MONTH_RE + r")\.?(?:\s+(?P<year>\d{2,4})(?!:))?" + _TIME, re.I),
    # Nov 19, 2026 / November 19
    re.compile(r"(?P<month>" + _MONTH_RE + r")\.?\s+(?P<day>\d{1,2})(?:,?\s+(?P<year>\d{2,4})(?!:))?" + _TIME, re.I),
]
_MENTION_RE = re.compile(r"<@!?(\d+)>")
_ALIAS_SPLIT_RE = re.compile(r"\s*(?:,|;|\band\b|&|/|\+)\s*", re.I)


def resolve_timezone(name) -> tzinfo | None:
    """The ``ZoneInfo`` for a valid IANA name, else ``None`` (no zone = UTC)."""
    if name is None:
        return None
    text = str(name).strip()
    if not text:
        return None
    try:
        return ZoneInfo(text)
    except (ZoneInfoNotFoundError, ValueError, OSError):
        pass
    # Staff type the name by hand, so accept a natural spelling such as
    # ``asia/kolkata``; the database stores the canonical key.
    wanted = text.lower()
    try:
        candidates = available_timezones()
    except Exception:
        return None
    for candidate in sorted(candidates):
        if candidate.lower() == wanted:
            try:
                return ZoneInfo(candidate)
            except (ZoneInfoNotFoundError, ValueError, OSError):
                return None
    return None


def _coerce_tz(value) -> tzinfo:
    """A zone name or tzinfo as a usable zone; anything else is UTC."""
    if value is None:
        return UTC
    if isinstance(value, tzinfo):
        return value
    return resolve_timezone(value) or UTC


def _zone_label(dt: datetime, tz: tzinfo) -> str:
    """Short label for a rendered time: ``IST``, ``UTC``, else the IANA key."""
    name = dt.tzname()
    if name and name not in ("UTC", "+00:00"):
        return name
    return getattr(tz, "key", None) or name or "UTC"


def _parse_time(match) -> time | None:
    raw = match.groupdict().get("time")
    if raw is None:
        return None
    hour = int(raw)
    minute = int(match.groupdict().get("min") or 0)
    meridiem = (match.groupdict().get("meridiem") or "").lower()
    if meridiem == "pm" and hour < 12:
        hour += 12
    if meridiem == "am" and hour == 12:
        hour = 0
    if not (0 <= hour <= 23 and 0 <= minute <= 59):
        return None
    return time(hour, minute)


def _year(now: datetime) -> int:
    return now.year


def _infer_year(day: int, month: int, raw_year, now: datetime) -> int:
    if raw_year is not None:
        year = int(raw_year)
        return year + 2000 if year < 100 else year
    year = _year(now)
    candidate = date(year, month, day)
    # An absence named in the past is almost certainly next year's (e.g. posted
    # in December for January); allow a small grace so "today" stays today.
    if candidate < (now.date() - timedelta(days=180)):
        return year + 1
    return year


def _parse_date_token(match, now: datetime) -> tuple[date, time | None]:
    groups = match.groupdict()
    if groups.get("iso"):
        year, month, day = (int(part) for part in groups["iso"].split("-"))
        return date(year, month, day), _parse_time(match)
    if groups.get("num"):
        parts = re.split(r"[/.\-]", groups["num"])
        first, second = int(parts[0]), int(parts[1])
        raw_year = parts[2] if len(parts) > 2 else None
        if first > 31:
            # 2026/11/19 written with slashes. Without the third part this is a
            # nonsense day like 32/11: fall through to date() so the bad value
            # becomes a readable parse error instead of an IndexError.
            if len(parts) < 3:
                raise ValueError(f"invalid numeric date {groups['num']!r}")
            year, month, day = first, second, int(parts[2])
            return date(year, month, day), _parse_time(match)
        if second > 12 and first <= 12:
            month, day = first, second
        else:
            day, month = first, second
        return date(_infer_year(day, month, raw_year, now), month, day), _parse_time(match)
    day = int(groups["day"])
    month = MONTHS[groups["month"].lower()]
    return date(_infer_year(day, month, groups.get("year"), now), month, day), _parse_time(match)


def _find_date(text: str, now: datetime, start: int = 0):
    """First date token at/after ``start``: (match, date, time) or None."""
    best = None
    for pattern in _DATE_PATTERNS:
        match = pattern.search(text, start)
        if match is None:
            continue
        if best is None or match.start() < best[0].start():
            best = (match, *_parse_date_token(match, now))
    return best


def _find_range(text: str, now: datetime, tz: tzinfo = UTC):
    """Locate the first date range: (start_index, end_index, start_dt, end_dt).

    The parsed dates are wall-clock in ``tz``; both edges are converted to UTC so
    the stored window keeps the war clock.
    """
    found = _find_date(text, now)
    if not found:
        return None
    match, first_day, first_time = found
    cursor = match.end()
    separator = re.compile(r"\s*" + _RANGE_SEP + r"\s*", re.I).match(text, cursor)
    if separator:
        second = _find_date(text, now, separator.end())
        if second:
            second_match, second_day, second_time = second
            start_dt = datetime.combine(first_day, first_time or time(0, 0), tz)
            end_dt = datetime.combine(
                second_day, second_time or time(23, 59, 59), tz)
            if (end_dt < start_dt and second_match.groupdict().get("year") is None
                    and second_day.month < first_day.month):
                # Genuine New-Year wrap (Dec -> Jan): the end date belongs to
                # the following year. A same-month reversed range is a typo, so
                # leave it for the caller to report instead of stretching the
                # absence a whole year.
                end_dt = end_dt.replace(year=end_dt.year + 1)
            return (match.start(), second_match.end(),
                    start_dt.astimezone(UTC), end_dt.astimezone(UTC))
    # A single date means "away that whole day".
    start_dt = datetime.combine(first_day, time(0, 0), tz)
    end_dt = datetime.combine(first_day, time(23, 59, 59), tz)
    return (match.start(), match.end(),
            start_dt.astimezone(UTC), end_dt.astimezone(UTC))


def format_period(entry, tz=None) -> str:
    """Human period for an entry: ``19 Nov 00:00 → 21 Nov 22:00 UTC``.

    With ``tz`` the stored UTC window is rendered back in that zone (the label
    becomes the zone abbreviation, e.g. ``IST``); without it the old UTC text is
    unchanged.
    """
    if not isinstance(entry, dict):
        return ""
    start, end = entry.get("start"), entry.get("end")
    if not start or not end:
        return ""
    try:
        start_dt = to_datetime(start)
        end_dt = to_datetime(end)
    except (TypeError, ValueError):
        return ""
    if tz is not None:
        zone = _coerce_tz(tz)
        start_dt = start_dt.astimezone(zone)
        end_dt = end_dt.astimezone(zone)
        label = _zone_label(start_dt, zone)
        if end_dt.hour == 23 and end_dt.minute == 59:
            return f"{start_dt.strftime('%-d %b')} → {end_dt.strftime('%-d %b')} ({label})"
        if start_dt.time() == time(0, 0):
            return f"{start_dt.strftime('%-d %b')} → {end_dt.strftime('%-d %b %H:%M')} {label}"
        return (f"{start_dt.strftime('%-d %b %H:%M')} → "
                f"{end_dt.strftime('%-d %b %H:%M')} {label}")
    if end_dt.hour == 23 and end_dt.minute == 59:
        return f"{start_dt.strftime('%-d %b')} → {end_dt.strftime('%-d %b')} (UTC)"
    if start_dt.time() == time(0, 0):
        return f"{start_dt.strftime('%-d %b')} → {end_dt.strftime('%-d %b %H:%M')} UTC"
    return (f"{start_dt.strftime('%-d %b %H:%M')} → "
            f"{end_dt.strftime('%-d %b %H:%M')} UTC")


def to_datetime(value) -> datetime:
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=UTC)
    parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)


def is_active(entry, now: datetime | None = None) -> bool:
    """True while the absence excuses the player.

    Manual entries (``!war absent add``) carry no period and always count.
    """
    if not isinstance(entry, dict):
        return False
    start, end = entry.get("start"), entry.get("end")
    if not start or not end:
        return True
    now = now or datetime.now(UTC)
    try:
        return to_datetime(start) <= now <= to_datetime(end)
    except (TypeError, ValueError):
        return True


def entry_identity(entry, name: str | None = None,
                   discord_id=None) -> tuple[str, str]:
    """Identity used to replace one player's absence entry."""
    if isinstance(entry, dict):
        if entry.get("id") is not None and str(entry.get("id")).strip():
            return ("id", str(entry["id"]).strip())
        if entry.get("name"):
            return ("name", str(entry["name"]).strip().lower())
    if discord_id is not None and str(discord_id).strip():
        return ("id", str(discord_id).strip())
    return ("name", str(name or "").strip().lower())


def prune_ended(entries, now: datetime | None = None):
    """Drop dated entries whose period ended; manual and future entries stay.

    A future-dated absence was posted in advance, so it must survive until its
    period starts (``is_active`` is what decides whether it excuses the player).
    """
    now = now or datetime.now(UTC)
    kept = []
    for entry in entries or []:
        if not isinstance(entry, dict):
            continue
        start, end = entry.get("start"), entry.get("end")
        if start and end:
            try:
                if to_datetime(end) < now:
                    continue
            except (TypeError, ValueError):
                pass
        kept.append(entry)
    return kept


def merge_absence(entries, new_entry):
    """Replace the same player's existing absence with ``new_entry``."""
    wanted = entry_identity(new_entry)
    kept = [entry for entry in entries or [] if entry_identity(entry) != wanted]
    kept.append(dict(new_entry))
    return kept


def remove_absence(entries, name: str | None = None, discord_id=None):
    """Remove one player's absence entries, by Discord id or by alias name.

    An entry that carries a Discord id still matches a name-only removal: the
    alias label is what staff see and type, so both routes must find it.
    """
    wanted_name = str(name or "").strip().lower()
    wanted_id = str(discord_id).strip() if discord_id is not None else None
    matched, kept = [], []
    for entry in entries or []:
        identity = entry_identity(entry)
        drop = (wanted_id is not None and identity == ("id", wanted_id))
        if not drop and wanted_name:
            label = (entry.get("name") if isinstance(entry, dict) else entry)
            drop = str(label or "").strip().lower() == wanted_name
        (matched if drop else kept).append(entry)
    return kept, matched


def _resolve_alias(token, aliases):
    """Match one alias token (name or @mention) to an alias row."""
    token = (token or "").strip().strip("`*_ :")
    mention = _MENTION_RE.fullmatch(token)
    if mention:
        discord_id = mention.group(1)
        for row in aliases or []:
            if str(row.get("discord_id")) == discord_id:
                return row
        return None
    wanted = token.lower()
    matches = [row for row in aliases or []
               if (row.get("alias_name") or "").strip().lower() == wanted]
    if not matches:
        return None
    return sorted(matches, key=lambda row: (row.get("alias_name") or ""))[0]


def _split_aliases(text):
    return [part for part in _ALIAS_SPLIT_RE.split(text) if part.strip()]


def parse_absence_message(text, aliases, now: datetime | None = None, tz=None):
    """Parse one absence-channel message.

    Returns ``(entries, errors)``. Each line names one or more aliases and a
    date range; an unparsable line is reported in ``errors`` and skipped so one
    typo never drops the whole post. Aliases come from the guild's alias table,
    so a name containing spaces is matched whole and unknown names are refused.

    ``tz`` is the server's zone (a ``tzinfo`` or IANA name). It decides the
    wall-clock day an absence names; the stored ``start``/``end`` are always UTC.
    With no zone (or an unknown one) dates are read in UTC exactly as before.
    """
    now = now or datetime.now(UTC)
    if now.tzinfo is None:
        now = now.replace(tzinfo=UTC)
    zone = _coerce_tz(tz)
    local_now = now.astimezone(zone)
    entries, errors = [], []
    for raw_line in (text or "").splitlines():
        line = raw_line.strip().lstrip("-*• ").strip()
        if not line:
            continue
        try:
            found = _find_range(line, local_now, zone)
        except ValueError:
            # A date-shaped token that is not a real date ("31 Nov", "29 Feb"
            # in a non-leap year, "2026-13-01"): guide the player, never crash
            # the listener.
            errors.append(
                f"`{raw_line.strip()[:80]}` — that date doesn't exist. "
                "Check the day and month, e.g. `sam 19 Nov - 21 Nov`.")
            continue
        if not found:
            errors.append(
                f"`{raw_line.strip()[:80]}` — couldn't read a date range. "
                "Try `sam 19 Nov - 21 Nov` or `sam 2026-11-19 to 2026-11-21`.")
            continue
        start_index, end_index, start_dt, end_dt = found
        if end_dt < start_dt:
            errors.append(f"`{raw_line.strip()[:80]}` — the absence ends before it starts.")
            continue
        alias_text = line[:start_index].strip()
        alias_text = re.sub(r"^(?:from|starting)\s+", "", alias_text, flags=re.I)
        alias_text = re.sub(r"\s+(?:from|starting)$", "", alias_text, flags=re.I)
        raw_aliases = _split_aliases(alias_text)
        if not raw_aliases:
            errors.append(
                f"`{raw_line.strip()[:80]}` — name the player before the dates, "
                "e.g. `sam 19 Nov - 21 Nov`.")
            continue
        unknown = []
        rows = []
        for token in raw_aliases:
            row = _resolve_alias(token, aliases)
            if row is None:
                unknown.append(token)
            elif row not in rows:
                rows.append(row)
        if unknown:
            errors.append(
                "❌ No alias " + ", ".join(f"`{name}`" for name in unknown)
                + " in this server. Add one with `!alias add @user <alias>` first.")
            continue
        for row in rows:
            entry = {
                "name": (row.get("alias_name") or "").strip().lower(),
                "start": start_dt.isoformat(),
                "end": end_dt.isoformat(),
                "raw": raw_line.strip()[:200],
            }
            if row.get("discord_id") is not None:
                entry["id"] = row["discord_id"]
            entries.append(entry)
    return entries, errors
