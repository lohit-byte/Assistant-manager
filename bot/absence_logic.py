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
_RANGE_RE = re.compile(r"\s*" + _RANGE_SEP + r"\s*", re.I)
_TIME = r"(?:\s+(?:at\s+)?(?P<time>\d{1,2})(?::(?P<min>\d{2}))?\s*(?P<meridiem>am|pm|h)?)?"
_ORDINAL = r"(?:st|nd|rd|th)"
_DAY_TOKEN = r"\d{1,2}" + _ORDINAL + r"?"
# A bare ordinal followed by one of these is a count/rank, not a date
# ("2nd sem", "1st year", "3rd attempt", "2nd time", ...).
_NON_DATE_UNIT_RE = (
    r"(?:sem|sems|semester|semesters|year|years|yr|yrs|attempt|attempts|"
    r"time|times|round|rounds|term|terms|paper|papers|exam|exams|test|tests|"
    r"class|classes|grade|grades|standard|standards|std|place|position|rank|"
    r"part|chapter|period|lesson|lecture|interview|interviews|meeting|meetings|"
    r"project|projects|assignment|assignments|submission|submissions|"
    r"presentation|presentations|quiz|quizzes|question|questions|problem|"
    r"problems|stage|phase|step|level|edition|batch|shift|week|weeks|month|"
    r"months|day|days|hour|hours|minute|minutes)"
)
# "1st-2nd year", "1st and 2nd sem": an ordinal range that counts semesters or
# years, not calendar days, must not be read as a date range either.
_ORDINAL_UNIT_RANGE_RE = (
    r"\s*(?:[-–—/]|to|until|through|and|&)\s*\d{1,2}" + _ORDINAL + r"?\s+"
    + _NON_DATE_UNIT_RE + r"\b"
)
_DATE_PATTERNS = [
    # 2026-11-19
    re.compile(r"(?P<iso>\d{4}-\d{1,2}-\d{1,2})" + _TIME, re.I),
    # 19/11/2026, 19.11.2026, 19-11-2026, 19/11, 23-11
    re.compile(r"(?P<num>\d{1,2}[/.\-]\d{1,2}(?:[/.\-]\d{2,4})?)" + _TIME, re.I),
    # 19 Nov 2026 / 19 November / 19th Nov
    re.compile(r"(?P<day>" + _DAY_TOKEN + r")\s+(?P<month>" + _MONTH_RE + r")\.?(?:\s+(?P<year>\d{2,4})(?!:))?" + _TIME, re.I),
    # Nov 19, 2026 / November 19 / Nov 19th
    re.compile(r"(?P<month>" + _MONTH_RE + r")\.?\s+(?P<day>" + _DAY_TOKEN + r")(?:,?\s+(?P<year>\d{2,4})(?!:))?" + _TIME, re.I),
    # 18th: a bare ordinal day; its month is inferred from the range or now.
    re.compile(r"(?<![\w])(?P<ord_day>\d{1,2})" + _ORDINAL
               + r"(?![\w])(?!\s*" + _NON_DATE_UNIT_RE + r"\b)"
               + r"(?!" + _ORDINAL_UNIT_RANGE_RE + r")" + _TIME, re.I),
]
# "18-21 Dec" / "18th to 21st Dec" (month belongs to the end day) and
# "Dec 18-21" / "Dec 18th to 21st" (month belongs to the start day). These
# carry a month on one side only, so they cannot be read as two full dates.
_COMPACT_RANGE_PATTERNS = [
    (re.compile(
        r"(?<![\w])(?P<day1>" + _DAY_TOKEN + r")\s*(?:-|–|—|to|until|through)\s*"
        r"(?P<day2>" + _DAY_TOKEN + r")(?![\w])\s+(?P<month>" + _MONTH_RE + r")\.?"
        r"(?:\s+(?P<year>\d{2,4})(?!:))?", re.I), "end"),
    (re.compile(
        r"(?<![\w])(?P<month>" + _MONTH_RE + r")\.?\s+(?P<day1>" + _DAY_TOKEN + r")"
        r"\s*(?:-|–|—|to|until|through)\s*(?P<day2>" + _DAY_TOKEN + r")(?![\w])"
        r"(?!\s*(?:" + _MONTH_RE + r"))"
        r"(?:\s+(?P<year>\d{2,4})(?!:))?", re.I), "start"),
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


def _day_number(raw) -> int:
    match = re.match(r"\d+", str(raw))
    return int(match.group()) if match else 0


def _parse_date_token(match, now: datetime) -> dict:
    """Describe a date token: an explicit date, or a monthless ordinal day."""
    groups = match.groupdict()
    tm = _parse_time(match)
    if groups.get("iso"):
        year, month, day = (int(part) for part in groups["iso"].split("-"))
        return {"date": date(year, month, day), "time": tm, "month": month,
                "day": day, "year": year, "has_month": True, "year_group": None}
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
            return {"date": date(year, month, day), "time": tm, "month": month,
                    "day": day, "year": year, "has_month": True,
                    "year_group": None}
        if second > 12 and first <= 12:
            month, day = first, second
        else:
            day, month = first, second
        year = _infer_year(day, month, raw_year, now)
        return {"date": date(year, month, day), "time": tm, "month": month,
                "day": day, "year": year, "has_month": True, "year_group": None}
    if groups.get("ord_day"):
        day = int(groups["ord_day"])
        if not 1 <= day <= 31:
            raise ValueError(f"invalid day {day}")
        return {"date": None, "time": tm, "month": None, "day": day,
                "year": None, "has_month": False, "year_group": None}
    day = _day_number(groups["day"])
    month = MONTHS[groups["month"].lower()]
    year_raw = groups.get("year")
    year = _infer_year(day, month, year_raw, now)
    return {"date": date(year, month, day), "time": tm, "month": month,
            "day": day, "year": year, "has_month": True,
            "year_group": year_raw}


def _add_months(year: int, month: int, delta: int) -> tuple[int, int]:
    total = year * 12 + (month - 1) + delta
    return total // 12, total % 12 + 1


def _find_date_match(text: str, start: int = 0):
    best = None
    for pattern in _DATE_PATTERNS:
        match = pattern.search(text, start)
        if match is None:
            continue
        if best is None or match.start() < best.start():
            best = match
    return best


def _find_date(text: str, now: datetime, start: int = 0):
    """First date token at/after start: (match, spec) or None."""
    match = _find_date_match(text, start)
    if match is None:
        return None
    return match, _parse_date_token(match, now)


def _resolve_single(spec, now: datetime) -> date:
    if spec["has_month"]:
        return spec["date"]
    day = spec["day"]
    for offset in range(13):
        year, month = _add_months(now.year, now.month, offset)
        try:
            candidate = date(year, month, day)
        except ValueError:
            continue
        if candidate >= now.date():
            return candidate
    raise ValueError(f"invalid day {day}")


def _resolve_range_dates(first, second, now: datetime) -> tuple[date, date]:
    if first["has_month"] and second["has_month"]:
        return first["date"], second["date"]
    if first["has_month"]:
        # The month is only on the start; a smaller end day crosses into the
        # following month (and year when the start is December).
        year, month = first["date"].year, first["date"].month
        if second["day"] < first["day"]:
            year, month = _add_months(year, month, 1)
        try:
            return first["date"], date(year, month, second["day"])
        except ValueError as exc:
            raise ValueError(f"invalid day {second['day']}") from exc
    if second["has_month"]:
        # The month is only on the end; a larger start day belongs to the
        # previous month.
        year, month = second["date"].year, second["date"].month
        if first["day"] > second["day"]:
            year, month = _add_months(year, month, -1)
        try:
            return date(year, month, first["day"]), second["date"]
        except ValueError as exc:
            raise ValueError(f"invalid day {first['day']}") from exc
    # Neither end names a month: use the occurrence that overlaps today or is
    # upcoming, rolling the whole range forward one month at a time.
    first_day, second_day = first["day"], second["day"]
    for offset in range(13):
        year, month = _add_months(now.year, now.month, offset)
        try:
            start = date(year, month, first_day)
        except ValueError:
            continue
        end_year, end_month = year, month
        if second_day < first_day:
            end_year, end_month = _add_months(year, month, 1)
        try:
            end = date(end_year, end_month, second_day)
        except ValueError:
            continue
        if end >= now.date():
            return start, end
    raise ValueError(f"invalid day range {first_day}-{second_day}")


def _find_compact_match(text: str):
    best = None
    for pattern, anchor in _COMPACT_RANGE_PATTERNS:
        match = pattern.search(text)
        if match is None:
            continue
        if best is None or match.start() < best[0].start():
            best = (match, anchor)
    return best


def _parse_compact_range(match, anchor: str, now: datetime):
    groups = match.groupdict()
    month = MONTHS[groups["month"].lower()]
    day1, day2 = _day_number(groups["day1"]), _day_number(groups["day2"])
    if not (1 <= day1 <= 31 and 1 <= day2 <= 31):
        raise ValueError(f"invalid day range {day1}-{day2}")
    year_raw = groups.get("year")
    if anchor == "start":
        # "Dec 18-21": the month belongs to the start; the end may wrap.
        year = _infer_year(day1, month, year_raw, now)
        start = date(year, month, day1)
        end_year, end_month = year, month
        if day2 < day1:
            end_year, end_month = _add_months(year, month, 1)
        end = date(end_year, end_month, day2)
    else:
        # "18-21 Dec": the month belongs to the end; a larger start day
        # belongs to the previous month.
        year = _infer_year(day2, month, year_raw, now)
        end = date(year, month, day2)
        start_year, start_month = year, month
        if day1 > day2:
            start_year, start_month = _add_months(year, month, -1)
        start = date(start_year, start_month, day1)
    return start, end


def _find_normal_range(text: str, now: datetime, tz: tzinfo, compact_start):
    """Earliest normal date+date range, or None.

    Scanning stops at compact_start (a compact day range like "18-21 Dec")
    because that match already covers the text from there on. This also keeps
    an invalid token inside a compact range from raising before the compact
    range is parsed.
    """
    pos = 0
    while True:
        match = _find_date_match(text, pos)
        if match is None:
            return None
        if compact_start is not None and match.start() >= compact_start:
            return None
        first_spec = _parse_date_token(match, now)
        separator = _RANGE_RE.match(text, match.end())
        if separator:
            second = _find_date(text, now, separator.end())
            if second:
                second_match, second_spec = second
                first_day, second_day = _resolve_range_dates(
                    first_spec, second_spec, now)
                start_dt = datetime.combine(
                    first_day, first_spec["time"] or time(0, 0), tz)
                end_dt = datetime.combine(
                    second_day, second_spec["time"] or time(23, 59, 59), tz)
                if (end_dt < start_dt and second_spec["year_group"] is None
                        and second_spec["has_month"]
                        and second_day.month < first_day.month):
                    # Genuine New-Year wrap (Dec -> Jan): the end date belongs
                    # to the following year. A same-month reversed range is a
                    # typo, so leave it for the caller to report.
                    end_dt = end_dt.replace(year=end_dt.year + 1)
                return (match.start(), second_match.end(),
                        start_dt.astimezone(UTC), end_dt.astimezone(UTC))
        pos = match.end()


def _find_range(text: str, now: datetime, tz: tzinfo = UTC):
    """Locate the first date range: (start_index, end_index, start_dt, end_dt).

    The parsed dates are wall-clock in tz; both edges are converted to UTC so
    the stored window keeps the war clock. A real range (two dates, or a
    compact day range such as "18-21 Dec") wins over an earlier stray date, so
    "2nd sem exams from 9th to 24th" records 9th-24th rather than a one-day
    absence on the 2nd. A lone date still works when no range exists.
    """
    compact = _find_compact_match(text)
    compact_start = compact[0].start() if compact is not None else None
    normal_range = _find_normal_range(text, now, tz, compact_start)
    if normal_range is not None:
        return normal_range
    if compact is not None:
        match, anchor = compact
        start_day, end_day = _parse_compact_range(match, anchor, now)
        start_dt = datetime.combine(start_day, time(0, 0), tz)
        end_dt = datetime.combine(end_day, time(23, 59, 59), tz)
        return (match.start(), match.end(),
                start_dt.astimezone(UTC), end_dt.astimezone(UTC))
    # No range anywhere: the first single date is the absence.
    match = _find_date_match(text)
    if match is None:
        return None
    spec = _parse_date_token(match, now)
    first_day = _resolve_single(spec, now)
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


def period_days(entry, tz=None) -> int | None:
    """Inclusive calendar-day count for a dated entry, in the server zone.

    A whole-day range (18 Dec -> 21 Dec) is 4 days; the same day is 1. Manual
    entries without a period, and entries whose dates cannot be read or are
    reversed, return ``None``.
    """
    if not isinstance(entry, dict):
        return None
    start, end = entry.get("start"), entry.get("end")
    if not start or not end:
        return None
    try:
        start_dt = to_datetime(start)
        end_dt = to_datetime(end)
    except (TypeError, ValueError):
        return None
    if end_dt < start_dt:
        return None
    zone = _coerce_tz(tz)
    start_day = start_dt.astimezone(zone).date()
    end_day = end_dt.astimezone(zone).date()
    return (end_day - start_day).days + 1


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


def _author_alias(aliases, author_id):
    """The alias row whose Discord id is author_id, if any."""
    wanted = str(author_id).strip()
    if not wanted:
        return None
    matches = [row for row in aliases or []
               if row.get("discord_id") is not None
               and str(row.get("discord_id")).strip() == wanted]
    if not matches:
        return None
    return sorted(matches, key=lambda row: (row.get("alias_name") or ""))[0]


def _alias_matcher(aliases):
    """Longest-first alias-name matcher and a lowercase name-to-row map."""
    named = []
    for row in aliases or []:
        name = (row.get("alias_name") or "").strip()
        if name:
            named.append((name, row))
    named.sort(key=lambda pair: len(pair[0]), reverse=True)
    by_name = {}
    for name, row in named:
        by_name.setdefault(name.lower(), row)
    if not named:
        return None, None, by_name
    alternation = "|".join(re.escape(name) for name, _ in named)
    pattern = re.compile(
        r"(?<![\w])(?:" + alternation + r")(?![\w])", re.I)
    return pattern, alternation, by_name


def _alias_at(subtext, pattern, by_name):
    """Longest alias matching at the start of subtext (optional leading @)."""
    if pattern is None:
        return None
    offset = 1 if subtext.startswith("@") else 0
    match = pattern.match(subtext, offset)
    if match is None:
        return None
    row = by_name.get(match.group(0).lower())
    if row is None:
        return None
    return row, match.end()


def _alias_list_at(text, pos, pattern, by_name):
    """Parse aliases separated by list punctuation from pos; return (rows, end)."""
    found = []
    while True:
        while pos < len(text) and text[pos].isspace():
            pos += 1
        hit = _alias_at(text[pos:], pattern, by_name)
        if hit is None:
            break
        row, consumed = hit
        found.append((pos, row))
        pos += consumed
        separator = _ALIAS_SPLIT_RE.match(text, pos)
        if separator is None:
            break
        pos = separator.end()
    return found, pos


def _find_named_aliases(text, aliases):
    """Explicit alias targets in text, ignoring aliases buried in prose.

    A known alias counts only in a filing position: the start of the line as
    an alias list, immediately after "for " (optionally "for the"), a mention
    anywhere before the dates, or immediately before a colon. This keeps
    "I am out with sam ..." and common-word aliases such as "leave" or "will"
    from hijacking the author's fallback alias.
    """
    pattern, alternation, by_name = _alias_matcher(aliases)

    # 1. Start of the line as an alias list ("sam ...", "sam, bob ...").
    start_rows, start_end = _alias_list_at(text, 0, pattern, by_name)

    # 2. Immediately after "for " (or "for the ").
    for_rows = []
    if pattern is not None:
        for match in re.finditer(r"\bfor\b\s+", text, re.I):
            pos = match.end()
            the = re.match(r"the\s+", text[pos:], re.I)
            rows = []
            if the:
                rows, _ = _alias_list_at(
                    text, pos + the.end(), pattern, by_name)
            if not rows:
                rows, _ = _alias_list_at(text, pos, pattern, by_name)
            for_rows.extend(rows)

    # 3. A mention anywhere before the dates.
    mention_rows = []
    for match in _MENTION_RE.finditer(text):
        row = _resolve_alias(match.group(0), aliases)
        if row is not None:
            mention_rows.append((match.start(), row))

    # A lone word at the start followed by "for <target>" is prose ("Leave for
    # sam ..."), not a second target: the explicit for/mention target wins.
    if (len(start_rows) == 1 and (for_rows or mention_rows)
            and re.match(r"\s*for\b", text[start_end:], re.I)):
        start_rows = []

    found = list(start_rows) + list(for_rows) + list(mention_rows)

    # 4. An alias immediately before a colon ("sam: ...").
    if pattern is not None and alternation:
        colon_pattern = re.compile(
            r"(?<![\w])@?(?:" + alternation + r")(?![\w])\s*:", re.I)
        for match in colon_pattern.finditer(text):
            name = re.sub(
                r"[\s:]+$", "", match.group(0)).lstrip("@").strip().lower()
            row = by_name.get(name)
            if row is not None:
                found.append((match.start(), row))

    found.sort(key=lambda pair: pair[0])
    rows = []
    for _, row in found:
        if row not in rows:
            rows.append(row)
    return rows


def _no_alias_error(raw_line):
    return (
        f"`{raw_line.strip()[:80]}` — No alias found for your post. "
        "Add one with `!alias add @user <alias>`, or write the alias before "
        "the dates (e.g. `sam 18th to 21st`).")


def parse_absence_message(text, aliases, now: datetime | None = None, tz=None,
                          author_id=None):
    """Parse one absence-channel message.

    Returns (entries, errors). Each line names one or more aliases and a date
    range; an unparsable line is reported in errors and skipped so one typo
    never drops the whole post. Aliases come from the guild's alias table, so a
    name containing spaces is matched whole and unknown names are refused.

    tz is the server's zone (a tzinfo or IANA name). It decides the wall-clock
    day an absence names; the stored start/end are always UTC. With no zone (or
    an unknown one) dates are read in UTC exactly as before.

    With author_id, a post that names no known alias falls back to that
    author's alias row, and prose before the dates is never treated as an
    unknown alias. Without author_id the original strict alias rules apply.
    """
    now = now or datetime.now(UTC)
    if now.tzinfo is None:
        now = now.replace(tzinfo=UTC)
    zone = _coerce_tz(tz)
    local_now = now.astimezone(zone)
    entries, errors = [], []

    def _date_error(default):
        # An author with no alias row and no named alias still needs the alias
        # guidance, even when the date itself is missing or unreadable.
        if (author_id is not None
                and not _find_named_aliases(line, aliases)
                and _author_alias(aliases, author_id) is None):
            return _no_alias_error(raw_line)
        return default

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
            errors.append(_date_error(
                f"`{raw_line.strip()[:80]}` — that date doesn't exist. "
                "Check the day and month, e.g. `sam 19 Nov - 21 Nov`."))
            continue
        if not found:
            errors.append(_date_error(
                f"`{raw_line.strip()[:80]}` — couldn't read a date range. "
                "Try `sam 19 Nov - 21 Nov` or `sam 2026-11-19 to 2026-11-21`."))
            continue
        start_index, end_index, start_dt, end_dt = found
        if end_dt < start_dt:
            errors.append(f"`{raw_line.strip()[:80]}` — the absence ends before it starts.")
            continue
        alias_text = line[:start_index].strip()
        alias_text = re.sub(r"^(?:from|starting)\s+", "", alias_text, flags=re.I)
        alias_text = re.sub(r"\s+(?:from|starting)$", "", alias_text, flags=re.I)
        if author_id is None:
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
        else:
            rows = _find_named_aliases(alias_text, aliases)
            if not rows:
                row = _author_alias(aliases, author_id)
                if row is None:
                    errors.append(_no_alias_error(raw_line))
                    continue
                rows = [row]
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
