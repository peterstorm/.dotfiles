import { expect, test } from 'bun:test';
import { expand, RRuleError } from './index.ts';

test('daily in UTC', () => {
  expect(expand({ dtstart: '2026-01-30T09:15:00', tzid: 'UTC', rrule: 'FREQ=DAILY;COUNT=3' })).toEqual([
    '2026-01-30T09:15:00Z',
    '2026-01-31T09:15:00Z',
    '2026-02-01T09:15:00Z',
  ]);
});

test('every other day until an instant', () => {
  expect(expand({ dtstart: '2026-06-01T12:00:00', tzid: 'Asia/Kolkata', rrule: 'FREQ=DAILY;INTERVAL=2;UNTIL=20260605T063000Z' })).toEqual([
    '2026-06-01T06:30:00Z',
    '2026-06-03T06:30:00Z',
    '2026-06-05T06:30:00Z',
  ]);
});

test('rule errors', () => {
  expect(() => expand({ dtstart: '2026-01-01T00:00:00', tzid: 'UTC', rrule: 'FREQ=DAILY;COUNT=2;UNTIL=20260105T000000Z' })).toThrow(RRuleError);
  expect(() => expand({ dtstart: '2026-01-01T00:00:00', tzid: 'Nowhere/Special', rrule: 'FREQ=DAILY' })).toThrow(RRuleError);
});
