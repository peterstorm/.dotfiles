// Unit tests for the stats page's pure core: node --test tests/stats-page-core.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const C = require('../scripts/inference/shared/stats-page/core.js');

// models: 0,1 in family "a" (two builds); 2 in family "b"; 3 never served
const data = {
  firstDay: '2026-08-30',
  families: [{ id: 'a', label: 'Alpha', gen: 900 }, { id: 'b', label: 'Beta', gen: 100 }],
  models: [
    { name: 'a-v1', family: 'a', engine: 'vllm', variant: 'v1' },
    { name: 'a-v2', family: 'a', engine: 'vllm', variant: 'v2' },
    { name: 'b-x', family: 'b', engine: 'sglang', variant: 'x' },
    { name: 'a-old', family: 'a', engine: 'vllm', variant: 'old' },
  ],
  days: [
    { d: '2026-08-30', u: [[3, 5, 5, 1]], a: [0, 0, 0] },
    { d: '2026-11-02', u: [[0, 1000, 400, 10]], a: [400, 1000, 1800] },
    { d: '2026-11-03', u: [[1, 500, 500, 5], [2, 100, 100, 2]], a: [600, 600, 3600] },
    { d: '2026-12-01', u: [[2, 50, 20, 1]], a: [20, 50, 600] },
    { d: '2026-12-08', u: [[1, 10, 30, 1]], a: [30, 10, 900] },
  ],
  energy: { since: '2026-12-01', kwhByDay: { '2026-12-01': 1.5, '2026-12-08': 0.5 } },
};

test('date helpers are DST-safe and exact', () => {
  assert.equal(C.addDays('2026-03-28', 2), '2026-03-30'); // EU DST start weekend
  assert.equal(C.addDays('2026-10-24', 2), '2026-10-26'); // EU DST end weekend
  assert.equal(C.daysBetween('2026-12-01', '2026-12-31'), 30);
  assert.equal(C.monthEnd('2026-02'), '2026-02-28');
  assert.equal(C.monthEnd('2028-02'), '2028-02-29');
  assert.equal(C.addMonths('2026-12', 1), '2027-01');
  assert.equal(C.addMonths('2026-01', -1), '2025-12');
});

test('the default period is the current month, and junk specs fall back to it', () => {
  assert.equal(C.defaultSpec('2026-12-08'), '2026-12');
  for (const junk of ['', undefined, 'nonsense', '2026-13', '99d']) {
    assert.equal(C.resolvePeriod(junk, '2026-12-08', data).spec, '2026-12');
  }
});

test('current month spans the whole month but data ends today; its comparison is the same elapsed days last month', () => {
  const p = C.resolvePeriod('2026-12', '2026-12-08', data);
  assert.equal(p.start, '2026-12-01');
  assert.equal(p.end, '2026-12-31');
  assert.equal(p.dataEnd, '2026-12-08');
  assert.equal(p.granularity, 'day');
  assert.deepEqual([p.prev.start, p.prev.end, p.prev.label], ['2026-11-01', '2026-11-08', 'Nov 1–8']);
  assert.equal(p.prevSpec, '2026-11');
  assert.equal(p.nextSpec, '2027-01');
});

test('a finished month compares against the whole previous month', () => {
  const p = C.resolvePeriod('2026-11', '2026-12-08', data);
  assert.equal(p.dataEnd, '2026-11-30');
  assert.deepEqual([p.prev.start, p.prev.end, p.prev.label], ['2026-10-01', '2026-10-31', 'Oct']);
});

test('rolling 30 days, year and all time resolve with the right granularity', () => {
  const r = C.resolvePeriod('30d', '2026-12-08', data);
  assert.deepEqual([r.start, r.end, r.granularity], ['2026-11-09', '2026-12-08', 'day']);
  assert.deepEqual([r.prev.start, r.prev.end], ['2026-10-10', '2026-11-08']);
  const y = C.resolvePeriod('2026', '2026-12-08', data);
  assert.deepEqual([y.start, y.end, y.granularity, y.prev.label], ['2026-01-01', '2026-12-31', 'month', '2025 to date']);
  const a = C.resolvePeriod('all', '2026-12-08', data);
  assert.deepEqual([a.start, a.end, a.granularity, a.prev], ['2026-08-30', '2026-12-08', 'month', null]);
});

test('sumRange adds tokens per family and per build, and ignores days outside the range', () => {
  const s = C.sumRange(data, '2026-11-01', '2026-11-30');
  assert.equal(s.gen, 1000);
  assert.equal(s.prompt, 1600);
  assert.equal(s.req, 17);
  assert.deepEqual(s.byFamily.a, { prompt: 1500, gen: 900, req: 15 });
  assert.equal(s.byFamily.b.gen, 100);
  assert.equal(s.byModel[1].gen, 500);
  assert.equal(s.activeDays, 2);
  assert.deepEqual(s.active, { gen: 1000, prompt: 1600, secs: 5400 });
});

test('range sums partition: month totals add up to the whole', () => {
  const all = C.sumRange(data, '2000-01-01', '2100-01-01');
  const parts = ['2026-08', '2026-09', '2026-10', '2026-11', '2026-12'].map((m) => C.sumRange(data, C.monthStart(m), C.monthEnd(m)));
  for (const key of ['prompt', 'gen', 'req']) assert.equal(parts.reduce((s, p) => s + p[key], 0), all[key]);
});

test('buckets: a day bar per day with empty days kept, month bars for long spans', () => {
  const p = C.resolvePeriod('2026-12', '2026-12-08', data);
  const b = C.buckets(data, p);
  assert.equal(b.length, 31);
  assert.equal(b[0].total, 20);
  assert.equal(b[7].byFamily.a, 30);
  assert.equal(b[7].kwh, 0.5);
  assert.equal(b[3].total, 0);
  const all = C.buckets(data, C.resolvePeriod('all', '2026-12-08', data));
  assert.deepEqual(all.map((x) => x.key), ['2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
  assert.equal(all[3].total, 1000);
});

test('modelBreakdown shows only builds with traffic, grouped by family, and lists the idle ones', () => {
  const range = C.sumRange(data, '2026-11-01', '2026-11-30');
  const pricing = { input: 1e-6, output: 1e-5, cache_read: 1e-7 };
  const { families, idle } = C.modelBreakdown(data, range, pricing, 0);
  assert.deepEqual(families.map((f) => f.id), ['a', 'b']);
  assert.deepEqual(families[0].variants.map((v) => v.variant), ['v2', 'v1']); // biggest build first
  assert.deepEqual(idle.map((m) => m.name), ['a-old']);
  assert.ok(Math.abs(families[0].cost - (1500 * 1e-6 + 900 * 1e-5)) < 1e-12);
});

test('cost: cache hits move input cost toward the cache-read price and never touch output cost', () => {
  const pricing = { input: 4e-6, output: 2e-5, cache_read: 4e-7 };
  const cold = C.costEstimate(1e6, 1e5, pricing, 0);
  const warm = C.costEstimate(1e6, 1e5, pricing, 0.8);
  assert.ok(Math.abs(cold.inputCost - 4) < 1e-9);
  assert.ok(Math.abs(warm.inputCost - (0.2 * 4 + 0.8 * 0.4)) < 1e-9);
  assert.equal(cold.outputCost, warm.outputCost);
});

test('derived figures return null instead of dividing by zero', () => {
  assert.equal(C.perKwh(1000, 0), null);
  assert.equal(C.perKwh(0, 5), null);
  assert.equal(C.perKwh(1000, 2), 500);
  assert.equal(C.activeHourRate({ gen: 0, prompt: 0, secs: 0 }), null);
  assert.equal(C.activeHourRate({ gen: 100, prompt: 0, secs: 1800 }), 200);
  assert.equal(C.change(5, 0), null);
  assert.equal(C.change(150, 100), 50);
});

test('latest month with traffic ignores idle days', () => {
  assert.equal(C.latestMonthWithTraffic(data), '2026-12');
  assert.equal(C.latestMonthWithTraffic({ days: [{ d: '2026-05-01', u: [[0, 0, 0, 0]], a: [0, 0, 0] }] }), null);
});

test('calendar: 53 whole weeks ending this week, future days excluded, levels 0..4', () => {
  const cells = C.calendarCells(data, '2026-12-08'); // a Tuesday
  assert.equal(cells.length, 53 * 7);
  assert.equal(cells[0].dow, 0);
  assert.equal(cells.find((c) => c.d === '2026-12-08').level >= 1, true);
  assert.equal(cells.find((c) => c.d === '2026-12-09').level, -1);
  assert.ok(cells.every((c) => c.level >= -1 && c.level <= 4));
});

test('formatters', () => {
  assert.equal(C.fmt.compact(176_700_000), '177M');
  assert.equal(C.fmt.compact(18_260_000_000), '18.3B');
  assert.equal(C.fmt.compact(34_600_000), '34.6M');
  assert.equal(C.fmt.compact(4_153), '4.2K');
  assert.equal(C.fmt.compact(61_000), '61K');
  assert.equal(C.fmt.usd(0.285), '$0.285');
  assert.equal(C.fmt.usd(15.8), '$15.80');
  assert.equal(C.fmt.usd(1234.5), '$1,235');
  assert.equal(C.fmt.percent(34.4), '+34%');
  assert.equal(C.fmt.percent(-3.25), '−3.3%');
  assert.equal(C.fmt.ago(30), 'just now');
  assert.equal(C.fmt.ago(3600), '60 min ago');
  assert.equal(C.fmt.ago(3 * 3600), '3 h ago');
});

test('niceScale: round ticks, 2–5 intervals, always covers the data, no float noise', () => {
  const maxes = [0.0042, 0.02, 0.3, 0.9, 1, 1.0001, 7, 42, 99, 100, 101, 2500, 76214, 222_000, 250_001, 8_200_000, 5.2e9];
  for (const v of maxes) {
    const s = C.niceScale(v);
    assert.ok(s.max >= v, `${v} fits under ${s.max}`);
    assert.ok(s.n >= 2 && s.n <= 5, `${v}: ${s.n} intervals`);
    assert.equal(Number((s.step * s.n).toPrecision(12)), s.max);
    const clean = (x) => Number(x.toPrecision(3)) === x; // at most three significant digits: no 0.30000000000000004
    assert.ok(clean(s.max) && clean(s.step), `${v}: clean numbers, got ${s.max} / ${s.step}`);
    for (let i = 0; i <= s.n; i++) assert.ok(clean(Number((s.step * i).toPrecision(12))), `tick ${i} of ${v}`);
  }
  assert.deepEqual(C.niceScale(222_000), { max: 250000, step: 50000, n: 5 });
  assert.deepEqual(C.niceScale(0.3), { max: 0.3, step: 0.1, n: 3 });
  assert.deepEqual(C.niceScale(0), { max: 1, step: 0.25, n: 4 });
});
