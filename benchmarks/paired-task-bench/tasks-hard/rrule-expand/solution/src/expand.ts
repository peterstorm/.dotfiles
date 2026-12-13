import { addMonths, daysInMonth, fromDayNumber, toDayNumber, weekdayOf } from './calendar.ts';
import { checkZone, parseLocal, parseRule } from './parse.ts';
import { type ByDay, type ExpandInput, HORIZON, MAX_OCCURRENCES, type Rule, WEEKDAYS } from './types.ts';
import { formatUtc, localToUtc } from './zone.ts';

const LAST_DAY = toDayNumber(HORIZON.year, HORIZON.month, HORIZON.day);

const monthDayMatches = (values: readonly number[], day: number, dim: number): boolean =>
  values.some((v) => (v > 0 ? v : dim + 1 + v) === day);

// byDayMatches: whether DAY of (YEAR, MONTH) is named by the entry: its weekday, and for an
// ordinal the n-th such weekday from the start (n > 0) or from the end (n < 0) of the month.
const byDayMatches = (e: ByDay, year: number, month: number, day: number, dim: number): boolean => {
  if (WEEKDAYS[weekdayOf(toDayNumber(year, month, day))] !== e.weekday) return false;
  if (e.ordinal === null) return true;
  return e.ordinal > 0 ? Math.floor((day - 1) / 7) + 1 === e.ordinal : Math.floor((dim - day) / 7) + 1 === -e.ordinal;
};

// monthDays: the days of (YEAR, MONTH) a MONTHLY rule names, ascending.
function monthDays(rule: Rule, year: number, month: number, startDayOfMonth: number): number[] {
  const dim = daysInMonth(year, month);
  if (rule.byDay === null && rule.byMonthDay === null) return startDayOfMonth <= dim ? [startDayOfMonth] : [];
  const out: number[] = [];
  for (let d = 1; d <= dim; d++) {
    if (rule.byMonthDay !== null && !monthDayMatches(rule.byMonthDay, d, dim)) continue;
    if (rule.byDay !== null && !rule.byDay.some((e) => byDayMatches(e, year, month, d, dim))) continue;
    out.push(d);
  }
  return out;
}

// dailyMatches: the BYDAY and BYMONTHDAY filters of a DAILY rule.
const dailyMatches = (rule: Rule, n: number): boolean => {
  const { year, month, day } = fromDayNumber(n);
  if (rule.byDay !== null && !rule.byDay.some((e) => e.weekday === WEEKDAYS[weekdayOf(n)])) return false;
  return rule.byMonthDay === null || monthDayMatches(rule.byMonthDay, day, daysInMonth(year, month));
};

// candidateDays: the day numbers the rule names, ascending, period by period from the period
// holding START, until the periods begin after the horizon. Days before START are included
// (the caller drops them).
function* candidateDays(rule: Rule, start: number): Generator<number> {
  switch (rule.freq) {
    case 'DAILY':
      for (let n = start; n <= LAST_DAY; n += rule.interval) if (dailyMatches(rule, n)) yield n;
      return;
    case 'WEEKLY': {
      const wkst = WEEKDAYS.indexOf(rule.wkst);
      const weekdays = rule.byDay?.map((e) => WEEKDAYS.indexOf(e.weekday)) ?? [weekdayOf(start)];
      const offsets = [...new Set(weekdays.map((w) => (w - wkst + 7) % 7))].sort((x, y) => x - y);
      for (let week = start - ((weekdayOf(start) - wkst + 7) % 7); week <= LAST_DAY; week += 7 * rule.interval) {
        for (const o of offsets) yield week + o;
      }
      return;
    }
    case 'MONTHLY': {
      const s = fromDayNumber(start);
      for (let k = 0; ; k += rule.interval) {
        const { year, month } = addMonths(s.year, s.month, k);
        if (toDayNumber(year, month, 1) > LAST_DAY) return;
        for (const d of monthDays(rule, year, month, s.day)) yield toDayNumber(year, month, d);
      }
    }
  }
}

// expand: the occurrences of the rule, as UTC instants "YYYY-MM-DDTHH:MM:SSZ", ascending and
// distinct. COUNT counts distinct instants; UNTIL is inclusive.
export function expand(input: ExpandInput): string[] {
  const rule = parseRule(input.rrule);
  const start = parseLocal(input.dtstart);
  const tz = checkZone(input.tzid);
  const startDay = toDayNumber(start.year, start.month, start.day);
  const limit = Math.min(rule.count ?? MAX_OCCURRENCES, MAX_OCCURRENCES);

  const out: string[] = [];
  let previous: number | null = null;
  for (const n of candidateDays(rule, startDay)) {
    if (n < startDay) continue;
    if (n > LAST_DAY || out.length >= limit) break;
    const utc = localToUtc(tz, { ...start, ...fromDayNumber(n) });
    if (utc === previous) continue;
    if (rule.until !== null && utc > rule.until) break;
    out.push(formatUtc(utc));
    previous = utc;
  }
  return out;
}
