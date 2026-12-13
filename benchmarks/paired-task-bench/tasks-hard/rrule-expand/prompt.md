`src/` expands iCalendar recurrence rules (a subset of RFC 5545 `RRULE`) into concrete UTC instants. Finish it so that `expand` meets the specification below.

What is there: the rule parser (`src/parse.ts`), civil-date arithmetic (`src/calendar.ts`) and the `Intl`-based offset lookup `offsetAt` (`src/zone.ts`) are complete and correct; keep their behaviour. `expand` (`src/expand.ts`) handles only `FREQ=DAILY` without `BYDAY` or `BYMONTHDAY`, and `localToUtc` (`src/zone.ts`) predates the time-zone rules below. The public API is what `src/index.ts` exports: `expand`, `RRuleError`, `MAX_OCCURRENCES` and `HORIZON`. The hidden tests use only these.

## Input

`expand({ dtstart, tzid, rrule })`, all three strings:

- `dtstart`: `YYYY-MM-DDTHH:MM:SS`, a wall-clock date and time in `tzid`: a real calendar date, hour `00`–`23`, minute and second `00`–`59`, year 1900–2200.
- `tzid`: an IANA time zone name that `Intl` knows (`Europe/Oslo`, `America/New_York`, `UTC`, …).
- `rrule`: `NAME=VALUE` parts joined by `;`, in any order, each name at most once, names and values in upper case, no `RRULE:` prefix and no empty parts. The parts:
  - `FREQ` (required): `DAILY`, `WEEKLY` or `MONTHLY`.
  - `INTERVAL`: a positive integer, digits only (no sign, no leading zero). Default 1.
  - `COUNT`: a positive integer, written the same way.
  - `UNTIL`: a UTC date-time `YYYYMMDDTHHMMSSZ` (a real date and time). Not allowed together with `COUNT`.
  - `BYDAY`: a comma-separated list of weekdays `MO TU WE TH FR SA SU`, each optionally preceded by an ordinal `1`–`5` with an optional `+` or `-` sign (`TU`, `2TU`, `+1MO`, `-1FR`). Ordinals are allowed only with `FREQ=MONTHLY`.
  - `BYMONTHDAY`: a comma-separated list of day numbers `1`–`31` or `-31`–`-1` (an optional `+` is allowed). Not allowed with `FREQ=WEEKLY`.
  - `WKST`: the weekday a week starts on. Default `MO`.

Any input that breaks these rules (an unknown or repeated part, a malformed value, a bad date, an unknown zone, …) makes `expand` throw `RRuleError`. The parser already implements exactly this.

## Which dates

Every occurrence has DTSTART's wall-clock time of day; the rule chooses the dates. The rule walks *periods*, starting with the period that contains DTSTART's date (period 0), and visits periods 0, INTERVAL, 2·INTERVAL, …:

- **DAILY**: a period is one day, and a visited day is a candidate. `BYDAY` and `BYMONTHDAY` only filter: when `BYDAY` is given, the day's weekday must be in it; when `BYMONTHDAY` is given, it must name the day (see MONTHLY for how values name days, counting negative values back from the end of that day's own month); when both are given, both must hold.
- **WEEKLY**: a period is a week that begins on `WKST`. The candidates are the days of a visited week whose weekday is in `BYDAY`, or, without `BYDAY`, DTSTART's weekday.
- **MONTHLY**: a period is a calendar month. In a visited month:
  - `BYMONTHDAY` names days: `n > 0` is day n; `n < 0` counts from the end (`-1` is the last day of the month, `-2` the day before). A value naming a day the month does not have (31 in April, -30 in February) names nothing.
  - `BYDAY` names days: a plain weekday names every such weekday of the month; `n` or `+n` names the n-th such weekday of the month, and `-n` the n-th counting back from the end of the month. When the month has no such day (a fifth Monday), the entry names nothing. The entries of a list form a union.
  - With both `BYDAY` and `BYMONTHDAY`, the candidates are the days both name. With neither, the candidate is DTSTART's day of the month, and a month that does not have that day has no candidate (DTSTART on the 31st gives only 31-day months).

A day named more than once is one candidate. Candidates dated before DTSTART's date are not occurrences, and DTSTART itself is an occurrence only if it is a candidate.

## Time zones

Each candidate's wall-clock date and time is converted to a UTC instant in `tzid`, using the zone data `Intl` provides (`offsetAt` reads it):

- A wall-clock time that does not exist, because the clocks jump forward over it, moves forward by the length of the gap; that is, it is read with the UTC offset in effect before the gap. Europe/Oslo 2026-03-29 02:30 (clocks go from 02:00 to 03:00) becomes 03:30+02:00, `2026-03-29T01:30:00Z`.
- A wall-clock time that occurs twice, because the clocks go back, takes the earlier of its two instants (the one with the offset in effect before the change). Europe/Oslo 2026-10-25 02:30 is 02:30+02:00, `2026-10-25T00:30:00Z`.

Gaps and overlaps are not always one hour long or at 02:00 (Australia/Lord_Howe shifts by 30 minutes; America/Sao_Paulo once jumped from 00:00 to 01:00; Pacific/Apia skipped the whole of 2011-12-30).

## Output

- An array of UTC instants formatted `YYYY-MM-DDTHH:MM:SSZ`, strictly ascending.
- Candidates that convert to the same instant are one occurrence (this happens when a gap is a day long).
- With `COUNT`, the result is the first COUNT occurrences, counting distinct instants.
- With `UNTIL`, the result is the occurrences whose instant is at or before UNTIL (inclusive), compared as UTC instants.
- Caps (`src/types.ts`): never more than `MAX_OCCURRENCES` (1000) occurrences, whatever COUNT says and when neither COUNT nor UNTIL is given; and no candidate whose local date is after `HORIZON` (2200-12-31). A rule with no candidates before the horizon returns `[]`, so expansion always ends.

Run the existing tests with `bun test`, and add your own.
