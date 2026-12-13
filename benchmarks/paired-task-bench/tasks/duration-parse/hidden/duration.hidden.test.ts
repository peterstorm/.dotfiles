import { describe, expect, test } from 'bun:test';
import { parseDuration } from '../src/duration.ts';

const value = (s: string) => {
  const r = parseDuration(s);
  if (!r.ok) throw new Error(`expected ok for ${JSON.stringify(s)}, got ${r.error}`);
  return r.value;
};
const fails = (s: string) => {
  const r = parseDuration(s);
  expect(r.ok).toBe(false);
  if (!r.ok) expect(typeof r.error).toBe('string');
};

describe('valid durations', () => {
  test.each([
    ['45s', 45_000], ['2d', 172_800_000], ['1h30m', 5_400_000], ['250ms', 250], ['1.5h', 5_400_000],
    ['1d2h3m4s5ms', 93_784_005], ['0s', 0], ['0.25s', 250], ['1m1ms', 60_001], ['10m', 600_000],
    ['3h0.5m', 10_830_000], ['007s', 7_000], ['1d1ms', 86_400_001],
  ])('%s', (s, ms) => expect(value(s)).toBe(ms));
  test('rounds to the nearest millisecond', () => {
    expect(value('0.0004s')).toBe(0);
    expect(value('0.0006s')).toBe(1);
  });
});

describe('invalid durations', () => {
  test.each([
    '', ' ', '1h 30m', ' 1h', '1h ', 'h', '10', '1x', '1H', '-1s', '+1s', '30m1h', '1h1h', '1s1m', '.5s', '1.s',
    '1e3ms', '1ms1s', '1sms', 'ms', '1d1d', '1.5.5h', '1h30', 'abc', '1m30s15', '1hm',
  ])('%p', (s) => fails(s));
});

test('never throws', () => {
  for (const s of ['\n', '1 h', '🙂', '1h\t', '9'.repeat(400) + 's']) expect(() => parseDuration(s)).not.toThrow();
});
