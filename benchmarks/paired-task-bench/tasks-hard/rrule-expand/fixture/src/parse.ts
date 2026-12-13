import { isValidDate } from './calendar.ts';
import { type ByDay, type Frequency, type LocalDateTime, type Rule, RRuleError, type Weekday, WEEKDAYS } from './types.ts';
import { isKnownZone } from './zone.ts';

// The RRULE parts this module understands. Anything else is an error.
const NAMES = new Set(['FREQ', 'INTERVAL', 'COUNT', 'UNTIL', 'BYDAY', 'BYMONTHDAY', 'WKST']);
const FREQUENCIES = new Set<string>(['DAILY', 'WEEKLY', 'MONTHLY']);

const POSITIVE = /^[1-9]\d*$/;
const UNTIL = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/;
const BYDAY = /^([+-]?)([1-5]?)(MO|TU|WE|TH|FR|SA|SU)$/;
const MONTHDAY = /^([+-]?)([1-9]|[12]\d|3[01])$/;
const LOCAL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/;

const isTime = (h: number, m: number, s: number): boolean => h <= 23 && m <= 59 && s <= 59;

const positive = (name: string, value: string): number => {
  if (!POSITIVE.test(value)) throw new RRuleError(`${name} must be a positive integer, got "${value}"`);
  return Number(value);
};

const parseUntil = (value: string): number => {
  const m = UNTIL.exec(value);
  const [y, mo, d, h, mi, s] = (m ?? []).slice(1).map(Number);
  if (m === null || !isValidDate(y!, mo!, d!) || !isTime(h!, mi!, s!)) {
    throw new RRuleError(`UNTIL must be a UTC date-time YYYYMMDDTHHMMSSZ, got "${value}"`);
  }
  return Date.UTC(y!, mo! - 1, d!, h!, mi!, s!);
};

const parseByDay = (value: string, freq: Frequency): ByDay[] =>
  value.split(',').map((entry) => {
    const m = BYDAY.exec(entry);
    if (m === null || (m[1] !== '' && m[2] === '')) throw new RRuleError(`bad BYDAY entry "${entry}"`);
    if (m[2] === '') return { weekday: m[3] as Weekday, ordinal: null };
    if (freq !== 'MONTHLY') throw new RRuleError(`BYDAY ordinals ("${entry}") need FREQ=MONTHLY`);
    return { weekday: m[3] as Weekday, ordinal: (m[1] === '-' ? -1 : 1) * Number(m[2]) };
  });

const parseByMonthDay = (value: string, freq: Frequency): number[] => {
  if (freq === 'WEEKLY') throw new RRuleError('BYMONTHDAY cannot be used with FREQ=WEEKLY');
  return value.split(',').map((entry) => {
    const m = MONTHDAY.exec(entry);
    if (m === null) throw new RRuleError(`bad BYMONTHDAY entry "${entry}"`);
    return (m[1] === '-' ? -1 : 1) * Number(m[2]);
  });
};

// parseRule: a validated Rule, or an RRuleError. TEXT is NAME=VALUE parts joined by ";",
// in any order, each name at most once, names and values in upper case.
export function parseRule(text: string): Rule {
  const parts = new Map<string, string>();
  for (const part of text.split(';')) {
    const eq = part.indexOf('=');
    const name = eq < 0 ? part : part.slice(0, eq);
    const value = eq < 0 ? '' : part.slice(eq + 1);
    if (!NAMES.has(name)) throw new RRuleError(`unknown or malformed rule part "${part}"`);
    if (parts.has(name)) throw new RRuleError(`${name} given twice`);
    if (value === '') throw new RRuleError(`${name} has no value`);
    parts.set(name, value);
  }

  const freqText = parts.get('FREQ');
  if (freqText === undefined) throw new RRuleError('FREQ is required');
  if (!FREQUENCIES.has(freqText)) throw new RRuleError(`unsupported FREQ "${freqText}"`);
  const freq = freqText as Frequency;

  const get = <T>(name: string, read: (value: string) => T): T | null => {
    const value = parts.get(name);
    return value === undefined ? null : read(value);
  };
  const count = get('COUNT', (v) => positive('COUNT', v));
  const until = get('UNTIL', parseUntil);
  if (count !== null && until !== null) throw new RRuleError('COUNT and UNTIL cannot both be given');
  const wkst = get('WKST', (v) => {
    if (!(WEEKDAYS as readonly string[]).includes(v)) throw new RRuleError(`bad WKST "${v}"`);
    return v as Weekday;
  });

  return {
    freq,
    interval: get('INTERVAL', (v) => positive('INTERVAL', v)) ?? 1,
    count,
    until,
    byDay: get('BYDAY', (v) => parseByDay(v, freq)),
    byMonthDay: get('BYMONTHDAY', (v) => parseByMonthDay(v, freq)),
    wkst: wkst ?? 'MO',
  };
}

// parseLocal: DTSTART as "YYYY-MM-DDTHH:MM:SS", a real calendar date and time, year
// 1900..2200; otherwise an RRuleError.
export function parseLocal(text: string): LocalDateTime {
  const m = LOCAL.exec(text);
  const [year, month, day, hour, minute, second] = (m ?? []).slice(1).map(Number);
  if (m === null || !isValidDate(year!, month!, day!) || !isTime(hour!, minute!, second!) || year! < 1900 || year! > 2200) {
    throw new RRuleError(`DTSTART must be YYYY-MM-DDTHH:MM:SS between 1900 and 2200, got "${text}"`);
  }
  return { year: year!, month: month!, day: day!, hour: hour!, minute: minute!, second: second! };
}

// checkZone: TZ itself, or an RRuleError when Intl does not know the zone.
export function checkZone(tz: string): string {
  if (!isKnownZone(tz)) throw new RRuleError(`unknown time zone "${tz}"`);
  return tz;
}
