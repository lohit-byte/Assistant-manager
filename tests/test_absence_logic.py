"""Offline tests for the pure absence-channel helpers in ``absence_logic``.

The parser is the only part of the absence feature that interprets player
text, so these tests cover the wording players actually type: one absence per
line, aliases (including names with spaces and @mentions), full-day ranges,
timed ranges, omitted years, a period that wraps New Year, and the error
guidance for anything that cannot be read.
"""

from datetime import datetime, timezone
from zoneinfo import ZoneInfo

import pytest

from absence_logic import (
    entry_identity,
    format_period,
    is_active,
    merge_absence,
    parse_absence_message,
    period_days,
    prune_ended,
    remove_absence,
    resolve_timezone,
)

NOW = datetime(2026, 11, 19, 12, 0, tzinfo=timezone.utc)
IST = ZoneInfo("Asia/Kolkata")

ALIASES = [
    {"alias_name": "sam", "discord_id": 200},
    {"alias_name": "bob", "discord_id": 201},
    {"alias_name": "big sam", "discord_id": 202},
]


def parse(text, now=NOW):
    return parse_absence_message(text, ALIASES, now)


# ---------------------------------------------------------------- date ranges


def test_single_date_is_the_whole_day():
    entries, errors = parse("sam 25 Dec")

    assert errors == []
    assert len(entries) == 1
    assert entries[0]["name"] == "sam"
    assert entries[0]["id"] == 200
    assert entries[0]["start"] == "2026-12-25T00:00:00+00:00"
    assert entries[0]["end"] == "2026-12-25T23:59:59+00:00"


def test_date_range_without_times_covers_both_whole_days():
    entries, errors = parse("sam 19 Nov - 21 Nov")

    assert errors == []
    entry = entries[0]
    assert entry["start"] == "2026-11-19T00:00:00+00:00"
    assert entry["end"] == "2026-11-21T23:59:59+00:00"
    assert entry["raw"] == "sam 19 Nov - 21 Nov"


def test_time_after_a_day_month_date_is_not_read_as_a_two_digit_year():
    """Regression: ``18:00`` used to be swallowed as the year ``2018``."""
    entries, errors = parse("sam 19 Nov 18:00 - 21 Nov 22:00")

    assert errors == []
    entry = entries[0]
    assert entry["start"] == "2026-11-19T18:00:00+00:00"
    assert entry["end"] == "2026-11-21T22:00:00+00:00"


def test_time_after_a_month_day_date_is_not_read_as_a_two_digit_year():
    entries, errors = parse("sam Nov 19 18:00 - Nov 21 22:00")

    assert errors == []
    entry = entries[0]
    assert entry["start"] == "2026-11-19T18:00:00+00:00"
    assert entry["end"] == "2026-11-21T22:00:00+00:00"


@pytest.mark.parametrize("text", [
    "sam 19 Nov at 18:00 - 21 Nov at 22:00",
    "sam 19/11 18:00 - 21/11 22:00",
    "sam 2026-11-19 18:00 to 2026-11-21 22:00",
])
def test_times_on_different_date_formats(text):
    entries, errors = parse(text)

    assert errors == []
    assert entries[0]["start"] == "2026-11-19T18:00:00+00:00"
    assert entries[0]["end"] == "2026-11-21T22:00:00+00:00"


def test_twelve_hour_times():
    entries, errors = parse("sam 19 Nov 6pm - 21 Nov 9pm")

    assert errors == []
    assert entries[0]["start"] == "2026-11-19T18:00:00+00:00"
    assert entries[0]["end"] == "2026-11-21T21:00:00+00:00"


def test_range_separators_and_numeric_dates():
    for text in (
        "sam 19 Nov until 21 Nov",
        "sam 19 Nov through 21 Nov",
        "sam 19.11.2026 - 21.11.2026",
        "sam 19/11/2026 - 21/11/2026",
        "sam 19-11-2026 to 21-11-2026",
        "sam Nov 19, 2026 - Nov 21, 2026",
    ):
        entries, errors = parse(text)
        assert errors == [], text
        assert entries[0]["start"] == "2026-11-19T00:00:00+00:00", text
        assert entries[0]["end"] == "2026-11-21T23:59:59+00:00", text


def test_hyphen_dates_without_a_year_are_read_as_day_month():
    entries, errors = parse("sam 23-11 to 25-11")

    assert errors == []
    assert entries[0]["start"].startswith("2026-11-23")
    assert entries[0]["end"].startswith("2026-11-25")


# ------------------------------------------------------------ year inference


def test_missing_year_resolves_to_this_year_when_not_yet_past():
    entries, _ = parse("sam 25 Dec")

    assert entries[0]["start"].startswith("2026-12-25")


def test_missing_year_rolls_forward_when_the_month_already_passed():
    entries, _ = parse("sam 10 Jan - 12 Jan")

    assert entries[0]["start"].startswith("2027-01-10")
    assert entries[0]["end"].startswith("2027-01-12")


def test_a_range_across_new_year_rolls_the_end_into_the_next_year():
    entries, _ = parse("sam Dec 30 - Jan 2")

    assert entries[0]["start"].startswith("2026-12-30")
    assert entries[0]["end"].startswith("2027-01-02")


def test_an_explicit_two_digit_year_is_expanded():
    entries, _ = parse("sam 19 Nov 26 - 21 Nov 26")

    assert entries[0]["start"].startswith("2026-11-19")
    assert entries[0]["end"].startswith("2026-11-21")


# ---------------------------------------------------------------- aliases


def test_alias_with_a_space_is_matched_whole():
    entries, errors = parse("big sam 19 Nov - 21 Nov")

    assert errors == []
    assert [entry["name"] for entry in entries] == ["big sam"]
    assert entries[0]["id"] == 202


def test_comma_separated_aliases_each_get_an_entry():
    entries, errors = parse("sam, bob 19 Nov - 21 Nov")

    assert errors == []
    assert {entry["name"] for entry in entries} == {"sam", "bob"}


def test_and_separated_aliases_each_get_an_entry():
    entries, errors = parse("sam and bob 19 Nov - 21 Nov")

    assert errors == []
    assert {entry["name"] for entry in entries} == {"sam", "bob"}


def test_mention_resolves_to_the_alias_name_and_id():
    entries, errors = parse("<@200> 19 Nov - 21 Nov")

    assert errors == []
    assert entries[0]["name"] == "sam"
    assert entries[0]["id"] == 200


def test_unknown_alias_is_an_error_and_adds_no_entry():
    entries, errors = parse("nobody 19 Nov - 21 Nov")

    assert entries == []
    assert any("nobody" in error for error in errors)


# ------------------------------------------------------------------- errors


def test_missing_date_is_an_error():
    entries, errors = parse("sam tomorrow")

    assert entries == []
    assert any("date" in error.lower() for error in errors)


def test_missing_name_is_an_error():
    entries, errors = parse("19 Nov - 21 Nov")

    assert entries == []
    assert any("name" in error.lower() for error in errors)


def test_one_bad_line_does_not_drop_the_rest_of_the_post():
    entries, errors = parse("sam 19 Nov - 21 Nov\nbob tomorrow")

    assert [entry["name"] for entry in entries] == ["sam"]
    assert len(errors) == 1


def test_range_whose_end_is_before_its_start_is_an_error_not_a_year_long_absence():
    entries, errors = parse("sam 21 Nov - 19 Nov")

    assert entries == []
    assert any("before it starts" in error for error in errors)


def test_same_day_range_whose_end_time_is_earlier_is_an_error():
    entries, errors = parse("sam 19 Nov 18:00 - 19 Nov 09:00")

    assert entries == []
    assert any("before it starts" in error for error in errors)


@pytest.mark.parametrize("text", [
    "sam 31 Nov - 2 Dec",
    "sam 29 Feb",
    "sam 2026-13-01",
    "sam 32/11",
])
def test_impossible_date_is_an_error_reply_not_a_crash(text):
    entries, errors = parse(text)

    assert entries == []
    assert errors, text


# ------------------------------------------------------------- is_active / prune


def test_is_active_is_inclusive_at_both_edges():
    entry = {
        "start": "2026-11-19T12:00:00+00:00",
        "end": "2026-11-19T12:00:00+00:00",
    }
    assert is_active(entry, NOW) is True


def test_is_active_false_outside_the_period():
    ended = {
        "start": "2026-11-17T00:00:00+00:00",
        "end": "2026-11-18T00:00:00+00:00",
    }
    future = {
        "start": "2026-11-20T00:00:00+00:00",
        "end": "2026-11-21T00:00:00+00:00",
    }
    assert is_active(ended, NOW) is False
    assert is_active(future, NOW) is False


def test_manual_entry_without_period_is_always_active():
    assert is_active({"name": "sam"}, NOW) is True


def test_prune_ended_drops_finished_absences_but_keeps_manual_and_future_ones():
    manual = {"name": "bob"}
    ended = {
        "name": "sam",
        "start": "2026-11-17T00:00:00+00:00",
        "end": "2026-11-18T00:00:00+00:00",
    }
    running = {
        "name": "big sam",
        "start": "2026-11-19T00:00:00+00:00",
        "end": "2026-11-21T00:00:00+00:00",
    }
    # Posted in advance for a later war: not active yet, but must not be deleted.
    future = {
        "name": "zoe",
        "start": "2026-11-25T00:00:00+00:00",
        "end": "2026-11-27T00:00:00+00:00",
    }
    assert prune_ended([manual, ended, running, future], NOW) == [
        manual, running, future]


# --------------------------------------------------------- format_period


def test_format_period_for_whole_days():
    entry = {
        "start": "2026-11-19T00:00:00+00:00",
        "end": "2026-11-21T23:59:59+00:00",
    }
    assert format_period(entry) == "19 Nov → 21 Nov (UTC)"


def test_format_period_for_timed_absence():
    entry = {
        "start": "2026-11-19T18:00:00+00:00",
        "end": "2026-11-21T22:00:00+00:00",
    }
    assert format_period(entry) == "19 Nov 18:00 → 21 Nov 22:00 UTC"


def test_format_period_for_a_whole_start_day_and_timed_end():
    entry = {
        "start": "2026-11-19T00:00:00+00:00",
        "end": "2026-11-21T22:00:00+00:00",
    }
    assert format_period(entry) == "19 Nov → 21 Nov 22:00 UTC"


def test_format_period_is_blank_for_manual_or_broken_entries():
    assert format_period({"name": "sam"}) == ""
    assert format_period({"start": "nonsense", "end": "nonsense"}) == ""


# ------------------------------------------------- merge / remove / identity


def test_merge_absence_replaces_the_same_players_entry():
    old = {"name": "sam", "id": 200, "start": "2026-11-19T00:00:00+00:00",
           "end": "2026-11-20T00:00:00+00:00"}
    new = {"name": "sam", "id": 200, "start": "2026-11-21T00:00:00+00:00",
           "end": "2026-11-22T00:00:00+00:00"}
    other = {"name": "bob", "id": 201}

    merged = merge_absence([old, other], new)

    assert [entry["name"] for entry in merged] == ["bob", "sam"]
    assert merged[1]["start"] == new["start"]


def test_merge_absence_matches_by_id_even_after_an_alias_rename():
    old = {"name": "old name", "id": 200}
    new = {"name": "sam", "id": 200, "start": "2026-11-21T00:00:00+00:00",
           "end": "2026-11-22T00:00:00+00:00"}

    merged = merge_absence([old], new)

    assert [entry["name"] for entry in merged] == ["sam"]


def test_remove_absence_by_name_and_by_id():
    entries = [
        {"name": "sam", "id": 200},
        {"name": "bob", "id": 201},
        {"name": "legacy"},
    ]

    kept, matched = remove_absence(entries, name="sam")
    assert [entry["name"] for entry in matched] == ["sam"]
    assert [entry["name"] for entry in kept] == ["bob", "legacy"]

    kept, matched = remove_absence(entries, discord_id=201)
    assert [entry["name"] for entry in matched] == ["bob"]
    assert [entry["name"] for entry in kept] == ["sam", "legacy"]


def test_entry_identity_prefers_id_then_name():
    assert entry_identity({"name": "Sam", "id": 200}) == ("id", "200")
    assert entry_identity({"name": "Sam"}) == ("name", "sam")
    assert entry_identity(None, name="Sam") == ("name", "sam")
    assert entry_identity(None, discord_id=201) == ("id", "201")


# ------------------------------------------------------------- server time zone
#
# ``guilds.timezone`` decides the wall-clock day a dated post names. The window
# is still stored as UTC, so the war clock never moves.


def test_a_dated_absence_is_the_wall_clock_day_in_the_server_time_zone():
    entries, errors = parse_absence_message("sam 5 Dec", ALIASES, NOW, tz=IST)

    assert errors == []
    # 5 Dec 00:00-23:59:59 IST -> 4 Dec 18:30Z .. 5 Dec 18:29:59Z.
    assert entries[0]["start"] == "2026-12-04T18:30:00+00:00"
    assert entries[0]["end"] == "2026-12-05T18:29:59+00:00"


def test_timed_ranges_are_converted_from_the_server_time_zone_to_utc():
    entries, errors = parse_absence_message(
        "sam 5 Dec 09:00 - 7 Dec 18:00", ALIASES, NOW, tz=IST)

    assert errors == []
    assert entries[0]["start"] == "2026-12-05T03:30:00+00:00"
    assert entries[0]["end"] == "2026-12-07T12:30:00+00:00"


def test_new_year_wrap_is_resolved_in_the_server_time_zone():
    entries, errors = parse_absence_message(
        "sam Dec 30 - Jan 2", ALIASES, NOW, tz=IST)

    assert errors == []
    assert entries[0]["start"] == "2026-12-29T18:30:00+00:00"
    assert entries[0]["end"] == "2027-01-02T18:29:59+00:00"


def test_an_unset_time_zone_still_reads_dates_as_utc():
    for kwargs in ({}, {"tz": None}, {"tz": "Nowhere/Invalid"}):
        entries, errors = parse_absence_message(
            "sam 25 Dec", ALIASES, NOW, **kwargs)
        assert errors == [], kwargs
        assert entries[0]["start"] == "2026-12-25T00:00:00+00:00", kwargs
        assert entries[0]["end"] == "2026-12-25T23:59:59+00:00", kwargs


def test_resolve_timezone_accepts_iana_names_and_rejects_unknown_ones():
    zone = resolve_timezone("Asia/Kolkata")
    assert zone is not None and zone.key == "Asia/Kolkata"
    # Staff type the name by hand, so a natural spelling is accepted too.
    assert resolve_timezone("asia/kolkata").key == "Asia/Kolkata"
    for bad in (None, "", "   ", "Mars/Olympus", "Asia/Nowhere"):
        assert resolve_timezone(bad) is None, bad


def test_format_period_renders_in_the_server_time_zone():
    entries, _ = parse_absence_message("sam 5 Dec", ALIASES, NOW, tz=IST)

    assert format_period(entries[0], IST) == "5 Dec → 5 Dec (IST)"

# ------------------------------------------------- natural-language absences
#
# Real absence-channel posts are prose, often with no alias in the text and
# with ordinal day-only dates ("18th to 21st"). The message author's alias is
# the fallback; explicit known aliases anywhere before the dates still win.

NOW_DEC17 = datetime(2026, 12, 17, 12, 0, tzinfo=timezone.utc)
NOW_DEC03 = datetime(2026, 12, 3, 12, 0, tzinfo=timezone.utc)


def test_screenshot_leave_request_without_alias_falls_back_to_the_author():
    entries, errors = parse_absence_message(
        "Requesting a leave from 18th to 21st", ALIASES, NOW_DEC17, author_id=200)

    assert errors == []
    assert len(entries) == 1
    entry = entries[0]
    assert entry["name"] == "sam"
    assert entry["id"] == 200
    assert entry["start"] == "2026-12-18T00:00:00+00:00"
    assert entry["end"] == "2026-12-21T23:59:59+00:00"
    assert entry["raw"] == "Requesting a leave from 18th to 21st"


def test_screenshot_sem_exam_post_has_prose_prefix_and_suffix():
    text = ("I have sem exams From 9th to 24th So I may not be able to "
            "participate in this race")
    entries, errors = parse_absence_message(
        text, ALIASES, NOW_DEC03, author_id=201)

    assert errors == []
    assert len(entries) == 1
    entry = entries[0]
    assert entry["name"] == "bob"
    assert entry["id"] == 201
    assert entry["start"] == "2026-12-09T00:00:00+00:00"
    assert entry["end"] == "2026-12-24T23:59:59+00:00"


def test_bare_numbers_in_prose_are_not_mistaken_for_dates():
    text = "I have 2 exams and 6 attacks from 9th to 24th"
    entries, errors = parse_absence_message(
        text, ALIASES, NOW_DEC03, author_id=200)

    assert errors == []
    assert entries[0]["start"] == "2026-12-09T00:00:00+00:00"
    assert entries[0]["end"] == "2026-12-24T23:59:59+00:00"


# A bare ordinal followed by a count/rank noun is prose, not a date. These
# used to become phantom one-day absences ("2nd sem" -> 2 Jan).
NON_DATE_UNIT_PHRASES = [
    "I have 2nd sem exams",
    "I'm in 1st year",
    "this is my 3rd attempt",
    "I have a 2nd time slot",
    "it is the 1st round",
    "this is the 2nd term",
    "I have a 2nd paper",
    "I have a 1st exam",
    "I am in 1st-2nd year",
    "I am in 1st and 2nd year",
]


@pytest.mark.parametrize("text", NON_DATE_UNIT_PHRASES)
def test_ordinal_before_a_non_date_unit_is_not_a_date(text):
    entries, errors = parse_absence_message(
        text, ALIASES, NOW_DEC17, author_id=200)

    assert entries == []
    assert any("date" in error.lower() for error in errors)


def test_non_date_unit_phrase_without_an_alias_gets_the_usual_errors():
    entries, errors = parse_absence_message(
        "I have 2nd sem exams", ALIASES, NOW_DEC17)
    assert entries == []
    assert any("date" in error.lower() for error in errors)

    entries, errors = parse_absence_message(
        "I have 2nd sem exams", ALIASES, NOW_DEC17, author_id=999)
    assert entries == []
    assert any("No alias" in error for error in errors)


@pytest.mark.parametrize("text, start, end", [
    ("I have 2nd sem exams from 9th to 24th",
     "2026-12-09T00:00:00+00:00", "2026-12-24T23:59:59+00:00"),
    ("I'm in 1st year, requesting leave from 18th to 21st",
     "2026-12-18T00:00:00+00:00", "2026-12-21T23:59:59+00:00"),
])
def test_real_range_after_a_non_date_ordinal_is_parsed(text, start, end):
    entries, errors = parse_absence_message(
        text, ALIASES, NOW_DEC03, author_id=200)

    assert errors == []
    assert len(entries) == 1
    assert entries[0]["start"] == start
    assert entries[0]["end"] == end


def test_real_range_beats_an_earlier_stray_ordinal():
    entries, errors = parse_absence_message(
        "I have 2nd thoughts from 9th to 24th", ALIASES, NOW_DEC03,
        author_id=200)

    assert errors == []
    assert entries[0]["start"] == "2026-12-09T00:00:00+00:00"
    assert entries[0]["end"] == "2026-12-24T23:59:59+00:00"


def test_real_compact_range_beats_an_earlier_stray_ordinal():
    entries, errors = parse_absence_message(
        "I have 2nd thoughts about 18-21 Dec", ALIASES, NOW_DEC17,
        author_id=200)

    assert errors == []
    assert entries[0]["start"] == "2026-12-18T00:00:00+00:00"
    assert entries[0]["end"] == "2026-12-21T23:59:59+00:00"


def test_lone_ordinal_day_still_works_when_there_is_no_range():
    entries, errors = parse_absence_message("sam 18th", ALIASES, NOW_DEC17)

    assert errors == []
    assert entries[0]["start"] == "2026-12-18T00:00:00+00:00"
    assert entries[0]["end"] == "2026-12-18T23:59:59+00:00"

    entries, errors = parse_absence_message(
        "I am on the 18th", ALIASES, NOW_DEC17, author_id=200)

    assert errors == []
    assert [entry["name"] for entry in entries] == ["sam"]
    assert entries[0]["start"] == "2026-12-18T00:00:00+00:00"


def test_alias_buried_after_with_does_not_hijack_the_author():
    entries, errors = parse_absence_message(
        "I am out with sam from 18th to 21st", ALIASES, NOW_DEC17,
        author_id=201)

    assert errors == []
    assert [entry["name"] for entry in entries] == ["bob"]
    assert entries[0]["id"] == 201


def test_alias_immediately_after_for_wins_over_the_author():
    entries, errors = parse_absence_message(
        "requesting leave for sam from 18th to 21st", ALIASES, NOW_DEC17,
        author_id=201)

    assert errors == []
    assert [entry["name"] for entry in entries] == ["sam"]
    assert entries[0]["id"] == 200


def test_alias_after_for_the_wins_over_the_author():
    entries, errors = parse_absence_message(
        "requesting leave for the bob from 18th to 21st", ALIASES,
        NOW_DEC17, author_id=200)

    assert errors == []
    assert [entry["name"] for entry in entries] == ["bob"]
    assert entries[0]["id"] == 201


def test_at_alias_after_for_wins_over_the_author():
    entries, errors = parse_absence_message(
        "leave for @sam from 18th to 21st", ALIASES, NOW_DEC17,
        author_id=201)

    assert errors == []
    assert [entry["name"] for entry in entries] == ["sam"]
    assert entries[0]["id"] == 200


def test_alias_with_spaces_after_for_matches_whole():
    aliases = ALIASES + [{"alias_name": "fbw oofer", "discord_id": 203}]
    entries, errors = parse_absence_message(
        "requesting leave for fbw oofer from 18th to 21st", aliases,
        NOW_DEC17, author_id=200)

    assert errors == []
    assert [entry["name"] for entry in entries] == ["fbw oofer"]
    assert entries[0]["id"] == 203


COMMON_WORD_ALIASES = ALIASES + [
    {"alias_name": "leave", "discord_id": 900},
    {"alias_name": "will", "discord_id": 901},
    {"alias_name": "may", "discord_id": 902},
]


def test_common_word_aliases_in_prose_do_not_hijack_the_author():
    entries, errors = parse_absence_message(
        "Requesting a leave from 18th to 21st", COMMON_WORD_ALIASES,
        NOW_DEC17, author_id=200)

    assert errors == []
    assert [entry["name"] for entry in entries] == ["sam"]

    entries, errors = parse_absence_message(
        "I will be away from 18th to 21st", COMMON_WORD_ALIASES,
        NOW_DEC17, author_id=201)

    assert errors == []
    assert [entry["name"] for entry in entries] == ["bob"]

    entries, errors = parse_absence_message(
        "I may not be able to participate from 9th to 24th",
        COMMON_WORD_ALIASES, NOW_DEC03, author_id=202)

    assert errors == []
    assert [entry["name"] for entry in entries] == ["big sam"]


def test_common_word_alias_before_for_does_not_add_a_target():
    entries, errors = parse_absence_message(
        "Leave for sam from 18th to 21st", COMMON_WORD_ALIASES,
        NOW_DEC17, author_id=201)

    assert errors == []
    assert [entry["name"] for entry in entries] == ["sam"]

    entries, errors = parse_absence_message(
        "Leave for <@201> from 18th to 21st", COMMON_WORD_ALIASES,
        NOW_DEC17, author_id=200)

    assert errors == []
    assert [entry["name"] for entry in entries] == ["bob"]


def test_line_start_alias_wins_over_the_author():
    entries, errors = parse_absence_message(
        "sam 18th to 21st", ALIASES, NOW_DEC17, author_id=201)

    assert errors == []
    assert [entry["name"] for entry in entries] == ["sam"]
    assert entries[0]["id"] == 200


def test_line_start_alias_list_wins_over_the_author():
    entries, errors = parse_absence_message(
        "sam, bob 19 Nov - 21 Nov", ALIASES, NOW_DEC17, author_id=202)

    assert errors == []
    assert {entry["name"] for entry in entries} == {"sam", "bob"}

    entries, errors = parse_absence_message(
        "sam and bob 19 Nov - 21 Nov", ALIASES, NOW_DEC17, author_id=202)

    assert errors == []
    assert {entry["name"] for entry in entries} == {"sam", "bob"}


def test_alias_before_a_colon_wins_over_the_author():
    entries, errors = parse_absence_message(
        "sam: 18th to 21st", ALIASES, NOW_DEC17, author_id=201)

    assert errors == []
    assert [entry["name"] for entry in entries] == ["sam"]
    assert entries[0]["id"] == 200


def test_mention_anywhere_before_the_dates_wins_over_the_author():
    entries, errors = parse_absence_message(
        "I am out with <@200> from 18th to 21st", ALIASES, NOW_DEC17,
        author_id=201)

    assert errors == []
    assert [entry["name"] for entry in entries] == ["sam"]
    assert entries[0]["id"] == 200


def test_longest_alias_match_wins_over_a_shorter_alias_inside_it():
    entries, errors = parse_absence_message(
        "big sam is away from 18th to 21st", ALIASES, NOW_DEC17,
        author_id=200)

    assert errors == []
    assert [entry["name"] for entry in entries] == ["big sam"]
    assert entries[0]["id"] == 202


def test_multiple_named_aliases_in_prose_each_get_an_entry():
    entries, errors = parse_absence_message(
        "sam and bob are away from 18th to 21st", ALIASES, NOW_DEC17,
        author_id=202)

    assert errors == []
    assert {entry["name"] for entry in entries} == {"sam", "bob"}


def test_mention_before_the_dates_wins_over_the_author():
    entries, errors = parse_absence_message(
        "leave for <@201> from 18th to 21st", ALIASES, NOW_DEC17,
        author_id=200)

    assert errors == []
    assert [entry["name"] for entry in entries] == ["bob"]


def test_unknown_words_before_dates_are_prose_when_author_fallback_applies():
    entries, errors = parse_absence_message(
        "nobody quite like me 18th to 21st", ALIASES, NOW_DEC17,
        author_id=200)

    assert errors == []
    assert [entry["name"] for entry in entries] == ["sam"]


def test_author_without_alias_and_no_named_alias_gets_guidance():
    entries, errors = parse_absence_message(
        "Requesting a leave from 18th to 21st", ALIASES, NOW_DEC17,
        author_id=999)

    assert entries == []
    assert any("No alias" in error and "!alias add" in error
               for error in errors)


def test_date_only_post_from_aliasless_author_gets_guidance():
    entries, errors = parse_absence_message(
        "18th to 21st", ALIASES, NOW_DEC17, author_id=999)

    assert entries == []
    assert any("alias" in error.lower() and "!alias add" in error
               for error in errors)


def test_without_author_id_the_old_strict_alias_rules_still_apply():
    entries, errors = parse_absence_message("18th to 21st", ALIASES, NOW_DEC17)
    assert entries == []
    assert any("name" in error.lower() for error in errors)

    entries, errors = parse_absence_message("nobody 18th to 21st", ALIASES, NOW_DEC17)
    assert entries == []
    assert any("nobody" in error for error in errors)


def test_without_author_id_a_named_alias_still_works_with_ordinal_dates():
    entries, errors = parse_absence_message("sam 18th to 21st", ALIASES, NOW_DEC17)

    assert errors == []
    assert [entry["name"] for entry in entries] == ["sam"]
    assert entries[0]["start"] == "2026-12-18T00:00:00+00:00"
    assert entries[0]["end"] == "2026-12-21T23:59:59+00:00"


# ------------------------------------------------------- ordinal date forms


@pytest.mark.parametrize("text", [
    "sam 18th to 21st",
    "sam 18th-21st",
    "sam 18th until 21st",
    "sam from 18th to 21st",
    "sam 18th to 21st Dec",
    "sam Dec 18th to 21st",
    "sam 18th Dec to 21st Dec",
    "sam 18th Dec to 21st",
    "sam Dec 18-21",
    "sam 18-21 Dec",
])
def test_day_range_forms_resolve_to_the_upcoming_dates(text):
    entries, errors = parse_absence_message(text, ALIASES, NOW_DEC17)

    assert errors == [], text
    assert len(entries) == 1, text
    assert entries[0]["start"] == "2026-12-18T00:00:00+00:00", text
    assert entries[0]["end"] == "2026-12-21T23:59:59+00:00", text


def test_single_ordinal_day_is_the_whole_upcoming_day():
    entries, errors = parse_absence_message("sam 18th", ALIASES, NOW_DEC17)

    assert errors == []
    assert entries[0]["start"] == "2026-12-18T00:00:00+00:00"
    assert entries[0]["end"] == "2026-12-18T23:59:59+00:00"


def test_day_only_range_rolls_the_end_into_the_next_month():
    entries, errors = parse_absence_message("sam 30th to 2nd", ALIASES, NOW_DEC17)

    assert errors == []
    assert entries[0]["start"] == "2026-12-30T00:00:00+00:00"
    assert entries[0]["end"] == "2027-01-02T23:59:59+00:00"


def test_month_inference_at_new_year_from_the_end_month():
    entries, errors = parse_absence_message(
        "sam 30th to 2nd Jan", ALIASES, NOW_DEC17)

    assert errors == []
    assert entries[0]["start"] == "2026-12-30T00:00:00+00:00"
    assert entries[0]["end"] == "2027-01-02T23:59:59+00:00"


def test_month_inference_at_new_year_from_the_start_month():
    entries, errors = parse_absence_message(
        "sam 30th Dec to 2nd", ALIASES, NOW_DEC17)

    assert errors == []
    assert entries[0]["start"] == "2026-12-30T00:00:00+00:00"
    assert entries[0]["end"] == "2027-01-02T23:59:59+00:00"


def test_day_only_range_already_past_rolls_to_the_next_month():
    entries, errors = parse_absence_message("sam 1st to 5th", ALIASES, NOW_DEC17)

    assert errors == []
    assert entries[0]["start"] == "2027-01-01T00:00:00+00:00"
    assert entries[0]["end"] == "2027-01-05T23:59:59+00:00"


def test_day_only_range_that_overlaps_today_stays_in_the_current_month():
    entries, errors = parse_absence_message("sam 15th to 20th", ALIASES, NOW_DEC17)

    assert errors == []
    assert entries[0]["start"] == "2026-12-15T00:00:00+00:00"
    assert entries[0]["end"] == "2026-12-20T23:59:59+00:00"


@pytest.mark.parametrize("text", [
    "sam 32nd to 21st",
    "sam 32nd",
    "sam 31st Nov - 2nd Dec",
])
def test_impossible_ordinal_dates_are_errors(text):
    entries, errors = parse_absence_message(text, ALIASES, NOW_DEC17)

    assert entries == []
    assert errors, text


def test_reversed_ordinal_range_with_explicit_months_is_an_error():
    entries, errors = parse_absence_message(
        "sam 21st Dec to 18th Dec", ALIASES, NOW_DEC17)

    assert entries == []
    assert any("before it starts" in error for error in errors)


def test_ordinal_day_range_uses_the_server_time_zone_wall_clock():
    entries, errors = parse_absence_message(
        "sam 18th to 21st", ALIASES, NOW_DEC17, tz=IST)

    assert errors == []
    assert entries[0]["start"] == "2026-12-17T18:30:00+00:00"
    assert entries[0]["end"] == "2026-12-21T18:29:59+00:00"


# --------------------------------------------------------------- period_days


def test_period_days_counts_inclusive_calendar_days():
    entries, errors = parse_absence_message("sam 18th to 21st", ALIASES, NOW_DEC17)
    assert errors == []
    assert period_days(entries[0]) == 4

    entries, errors = parse_absence_message("sam 9th to 24th", ALIASES, NOW_DEC03)
    assert errors == []
    assert period_days(entries[0]) == 16


def test_period_days_same_day_is_one():
    entries, errors = parse_absence_message("sam 18th", ALIASES, NOW_DEC17)
    assert errors == []
    assert period_days(entries[0]) == 1


def test_period_days_for_a_month_rollover():
    entries, errors = parse_absence_message("sam 30th to 2nd", ALIASES, NOW_DEC17)
    assert errors == []
    assert period_days(entries[0]) == 4


def test_period_days_is_none_for_manual_or_broken_entries():
    assert period_days({"name": "sam"}) is None
    assert period_days({"name": "sam", "start": "nonsense", "end": "nonsense"}) is None
    assert period_days({"start": "2026-12-21T00:00:00+00:00",
                        "end": "2026-12-18T23:59:59+00:00"}) is None


def test_period_days_uses_the_server_zone_not_the_utc_storage_dates():
    entries, errors = parse_absence_message(
        "sam 18th to 21st", ALIASES, NOW_DEC17, tz=IST)
    assert errors == []
    # 18-21 Dec IST is stored as 17-21 Dec UTC; the count follows the zone.
    assert period_days(entries[0], IST) == 4
    assert period_days(entries[0]) == 5
