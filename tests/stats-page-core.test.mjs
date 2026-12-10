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
  energy: {
    since: '2026-12-01',
    kwhByDay: { '2026-12-01': 1.5, '2026-12-08': 0.5 },
    // generating [kWh, secs, tokens], idle [kWh, secs], off [kWh, secs]; each day's states add up to its kWh
    splitByDay: {
      '2026-12-01': { generating: [0.5, 1800, 15], idle: [0.9, 20000], off: [0.1, 50000] },
      '2026-12-08': { generating: [0.3, 900, 30], idle: [0.2, 3600], off: [0, 0] },
    },
  },
};

const PRICING = [
  { id: 'cheap', label: 'Cheap · P', input: 1e-7, output: 1e-6, cache_read: 1e-8 },
  { id: 'dear', label: 'Dear · Q', input: 4e-6, output: 2e-5, cache_read: 4e-7 },
];
const settings = { pricing: PRICING, tariff: 0.3, cacheHit: 0.5 };
const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps * Math.max(1, Math.abs(b)), `${a} ≈ ${b}`);

/** Seeded PRNG (mulberry32), so a property failure replays exactly. */
const rng = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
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

test('calendar counts generated tokens, not prompt tokens', () => {
  const cells = C.calendarCells(data, '2026-12-08');
  assert.equal(cells.find((c) => c.d === '2026-12-08').gen, 30); // the day's u is [model, prompt 10, gen 30, req 1]
  assert.equal(cells.find((c) => c.d === '2026-12-01').gen, 20);
});

test('efficiency: a metered range puts tokens per kWh against hosted prices, the machine and everyday units', () => {
  const e = C.efficiency(data, '2026-12-01', '2026-12-08', settings);
  assert.equal(e.kind, 'measured');
  assert.deepEqual(e.cover, { from: '2026-12-01', to: '2026-12-08', days: 8, partial: false });
  assert.equal(e.kwh, 2);
  assert.equal(e.gen, 50);
  close(e.perKwh, 25);
  close(e.whPerThousand, 40_000); // 2 kWh for 50 tokens
  close(e.powerCost, 0.6);
  close(e.powerPerMillion, 12_000);
  close(e.generating.perKwh, 45 / 0.8);
  close(e.generating.watts, (0.8 * 3.6e6) / 2700);
  close(e.idle.watts, (1.1 * 3.6e6) / 23600);
  close(e.idle.costPerDay, (e.idle.watts * 24 / 1000) * 0.3);
  assert.deepEqual(e.cloud.map((r) => r.id), ['dear', 'cheap']); // most expensive first
  close(e.cloud[0].cost, C.costEstimate(60, 50, PRICING[1], 0.5).total);
});

test('efficiency: a range that starts before metering compares only the metered days', () => {
  const e = C.efficiency(data, '2026-11-01', '2026-12-08', settings);
  assert.deepEqual(e.cover, { from: '2026-12-01', to: '2026-12-08', days: 8, partial: true });
  assert.equal(e.gen, 50); // November's 1000 tokens had no metered energy, so they stay out of the ratio
});

test('efficiency: each shortfall of data is its own case, never a misleading number', () => {
  assert.equal(C.efficiency(data, '2026-11-01', '2026-11-30', settings).kind, 'unmetered');
  assert.equal(C.efficiency({ ...data, energy: { since: null, kwhByDay: {}, splitByDay: {} } }, '2026-12-01', '2026-12-08', settings).kind, 'unmetered');
  const short = C.efficiency(data, '2026-12-01', '2026-12-01', settings);
  assert.deepEqual([short.kind, short.cover.days], ['too-short', 1]);
  const quiet = C.efficiency(data, '2026-12-02', '2026-12-07', settings);
  assert.deepEqual([quiet.kind, quiet.kwh], ['no-tokens', 0]);
});

test('efficiency without a tariff has no ratio rather than an infinite one', () => {
  const e = C.efficiency(data, '2026-12-01', '2026-12-08', { ...settings, tariff: 0 });
  assert.ok(e.cloud.every((r) => r.ratio === null));
});

test('property: the energy split partitions the energy of any range', () => {
  const days = Object.keys(data.energy.kwhByDay).concat(['2026-11-30', '2026-12-05', '2026-12-31']).sort();
  for (const a of days) for (const b of days) {
    if (a > b) continue;
    const split = C.energySplit(data, a, b);
    close(split.generating.kwh + split.idle.kwh + split.off.kwh, C.energyRange(data, a, b));
  }
});

test('property: cloud ratios scale inversely with the tariff and agree with the cost ordering', () => {
  const next = rng(20261210);
  for (let i = 0; i < 300; i++) {
    const tariff = 0.01 + next();
    const cacheHit = next();
    const pricing = Array.from({ length: 1 + Math.floor(next() * 5) }, (_, k) => {
      const input = next() * 1e-5;
      return { id: `p${k}`, label: `P${k}`, input, output: input * (1 + next() * 9), cache_read: input * next() };
    });
    const e = C.efficiency(data, '2026-12-01', '2026-12-08', { pricing, tariff, cacheHit });
    const doubled = C.efficiency(data, '2026-12-01', '2026-12-08', { pricing, tariff: tariff * 2, cacheHit });
    e.cloud.forEach((r, k) => {
      close(r.ratio * e.powerCost, r.cost); // a ratio is the hosted cost in units of the power bill
      close(doubled.cloud[k].ratio, r.ratio / 2); // dearer power, smaller advantage, exactly in proportion
      assert.equal(r.ratio >= 1, r.cost >= e.powerCost);
      if (k > 0) assert.ok(e.cloud[k - 1].cost >= r.cost);
    });
    close(doubled.perKwh, e.perKwh); // the tariff prices energy, it does not change it
  }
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
