import { fromDayNumber, toDayNumber } from './calendar.ts';
import { checkZone, parseLocal, parseRule } from './parse.ts';
import { type ExpandInput, HORIZON, MAX_OCCURRENCES } from './types.ts';
import { formatUtc, localToUtc } from './zone.ts';

// expand: the occurrences of the rule, as UTC instants "YYYY-MM-DDTHH:MM:SSZ", ascending.
// So far only FREQ=DAILY without BYDAY or BYMONTHDAY is implemented.
export function expand(input: ExpandInput): string[] {
  const rule = parseRule(input.rrule);
  const start = parseLocal(input.dtstart);
  const tz = checkZone(input.tzid);
  if (rule.freq !== 'DAILY' || rule.byDay !== null || rule.byMonthDay !== null) {
    throw new Error('not implemented yet');
  }

  const out: string[] = [];
  const last = toDayNumber(HORIZON.year, HORIZON.month, HORIZON.day);
  for (let n = toDayNumber(start.year, start.month, start.day); n <= last; n += rule.interval) {
    if (out.length === (rule.count ?? MAX_OCCURRENCES)) break;
    const utc = localToUtc(tz, { ...start, ...fromDayNumber(n) });
    if (rule.until !== null && utc > rule.until) break;
    out.push(formatUtc(utc));
  }
  return out;
}
