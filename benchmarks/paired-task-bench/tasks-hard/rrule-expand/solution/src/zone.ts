import type { LocalDateTime } from './types.ts';

const formatters = new Map<string, Intl.DateTimeFormat>();

// formatter: a cached formatter that shows wall-clock fields in TZ. Throws RangeError
// for a zone name Intl does not know.
function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (f === undefined) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formatters.set(tz, f);
  }
  return f;
}

export function isKnownZone(tz: string): boolean {
  try {
    formatter(tz);
    return true;
  } catch {
    return false;
  }
}

// offsetAt: the UTC offset in milliseconds (local minus UTC) in effect in TZ at the UTC
// instant UTC_MS. Correct for any instant, including those next to a transition.
export function offsetAt(tz: string, utcMs: number): number {
  const parts = formatter(tz).formatToParts(new Date(utcMs));
  const field = (type: Intl.DateTimeFormatPartTypes): number => Number(parts.find((p) => p.type === type)!.value);
  const wall = Date.UTC(field('year'), field('month') - 1, field('day'), field('hour'), field('minute'), field('second'));
  return wall - Math.floor(utcMs / 1000) * 1000;
}

// wallMs: the wall-clock time as if it were UTC, in epoch milliseconds.
export const wallMs = (t: LocalDateTime): number => Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute, t.second);


// formatUtc: "YYYY-MM-DDTHH:MM:SSZ".
export const formatUtc = (utcMs: number): string => new Date(utcMs).toISOString().replace(/\.\d{3}Z$/, 'Z');

const DAY_MS = 86_400_000;

// localToUtc: the UTC instant of wall-clock time T in TZ. Around a transition, with `before`
// and `after` the offsets on either side of it:
// - a time that occurs twice (clocks went back) takes the earlier instant;
// - a time that does not exist (clocks jumped forward) moves forward by the length of the
//   gap, which is the same as reading it with the offset in effect before the gap.
// Offsets lie within ±1 day, so the transitions that matter fall within a day of the wall time.
export function localToUtc(tz: string, t: LocalDateTime): number {
  const wall = wallMs(t);
  const before = offsetAt(tz, wall - DAY_MS);
  const after = offsetAt(tz, wall + DAY_MS);
  const valid = [wall - before, wall - after].filter((utc) => offsetAt(tz, utc) === wall - utc);
  return valid.length > 0 ? Math.min(...valid) : wall - before;
}
