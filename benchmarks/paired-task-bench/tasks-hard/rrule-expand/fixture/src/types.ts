export type Frequency = 'DAILY' | 'WEEKLY' | 'MONTHLY';

export type Weekday = 'MO' | 'TU' | 'WE' | 'TH' | 'FR' | 'SA' | 'SU';

// Index 0 is Monday, as calendar.weekdayOf counts.
export const WEEKDAYS: readonly Weekday[] = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];

// One BYDAY entry. `ordinal` is null for a plain weekday ("TU"), otherwise 1..5 or -5..-1
// ("2TU", "-1FR"); the parser allows an ordinal only with FREQ=MONTHLY.
export type ByDay = { readonly weekday: Weekday; readonly ordinal: number | null };

export type Rule = {
  readonly freq: Frequency;
  readonly interval: number; // >= 1
  readonly count: number | null; // >= 1; never together with until
  readonly until: number | null; // a UTC instant, epoch milliseconds
  readonly byDay: readonly ByDay[] | null;
  readonly byMonthDay: readonly number[] | null; // 1..31 or -31..-1
  readonly wkst: Weekday;
};

// A wall-clock date and time, with no zone. month 1..12, day 1..31.
export type LocalDateTime = {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
};

export type ExpandInput = {
  readonly dtstart: string; // "YYYY-MM-DDTHH:MM:SS", wall-clock time in `tzid`
  readonly tzid: string; // an IANA time zone name, e.g. "Europe/Oslo"
  readonly rrule: string; // e.g. "FREQ=WEEKLY;BYDAY=MO,WE;COUNT=10"
};

// Safety caps: expand never returns more than MAX_OCCURRENCES occurrences, and never one
// whose local date is after HORIZON (2200-12-31).
export const MAX_OCCURRENCES = 1000;
export const HORIZON = { year: 2200, month: 12, day: 31 } as const;

export class RRuleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RRuleError';
  }
}
