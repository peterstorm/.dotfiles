/* Stats page — pure core. No DOM, no clock: everything takes `today` and `data` as arguments,
 * so the same functions run in the browser and under `node --test` (tests/stats-page-core.test.mjs).
 *
 * Days are ISO strings ("2026-12-08") compared lexically. Date arithmetic goes through UTC
 * so a daylight-saving shift can never move a day. */
const StatsCore = (() => {
  const DAY = 86400000;

  // ---- days -----------------------------------------------------------------
  const toUtc = (iso) => {
    const [y, m, d] = iso.split('-').map(Number);
    return Date.UTC(y, m - 1, d);
  };
  const fromUtc = (ms) => new Date(ms).toISOString().slice(0, 10);
  const addDays = (iso, n) => fromUtc(toUtc(iso) + n * DAY);
  const daysBetween = (a, b) => Math.round((toUtc(b) - toUtc(a)) / DAY);
  const monthOf = (iso) => iso.slice(0, 7);
  const monthStart = (month) => `${month}-01`;
  const monthEnd = (month) => {
    const [y, m] = month.split('-').map(Number);
    return fromUtc(Date.UTC(y, m, 0));
  };
  const addMonths = (month, n) => {
    const [y, m] = month.split('-').map(Number);
    const t = y * 12 + (m - 1) + n;
    return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
  };
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const monthName = (month, short = false) => {
    const name = MONTHS[Number(month.slice(5, 7)) - 1];
    return short ? name.slice(0, 3) : name;
  };
  const monthLabel = (month) => `${monthName(month)} ${month.slice(0, 4)}`;
  const shortDay = (iso) => `${Number(iso.slice(8, 10))} ${monthName(monthOf(iso), true)}`;
  const weekday = (iso) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(toUtc(iso)).getUTCDay()];

  // ---- periods ---------------------------------------------------------------
  // A spec is what the URL hash carries: "2026-12" (month), "30d", "2026" (year), "all".
  const SPEC = /^(\d{4}-(0[1-9]|1[0-2])|30d|\d{4}|all)$/;
  const defaultSpec = (today) => monthOf(today);

  /** Resolve a spec to a period; an unparseable spec falls back to the current month. */
  function resolvePeriod(spec, today, data) {
    const s = SPEC.test(spec || '') ? spec : defaultSpec(today);
    let period;
    if (s === 'all') {
      period = { spec: s, kind: 'all', label: 'All time', start: data.firstDay, end: today, prev: null, prevSpec: null, nextSpec: null };
    } else if (s === '30d') {
      const start = addDays(today, -29);
      period = { spec: s, kind: 'rolling', label: 'Last 30 days', start, end: today,
        prev: { start: addDays(start, -30), end: addDays(start, -1), label: 'the 30 days before' }, prevSpec: null, nextSpec: null };
    } else if (s.length === 4) {
      const y = Number(s);
      const start = `${y}-01-01`;
      const sameYear = today.startsWith(String(y));
      const pStart = `${y - 1}-01-01`;
      period = { spec: s, kind: 'year', label: String(y), start, end: `${y}-12-31`,
        prev: { start: pStart, end: sameYear ? addDays(pStart, daysBetween(start, today)) : `${y - 1}-12-31`, label: sameYear ? `${y - 1} to date` : String(y - 1) },
        prevSpec: String(y - 1), nextSpec: String(y + 1) };
    } else {
      const start = monthStart(s);
      const end = monthEnd(s);
      const pm = addMonths(s, -1);
      const current = monthOf(today) === s;
      const elapsed = current ? Number(today.slice(8, 10)) : null;
      const pStart = monthStart(pm);
      const pEnd = current ? addDays(pStart, Math.min(elapsed, Number(monthEnd(pm).slice(8, 10))) - 1) : monthEnd(pm);
      period = { spec: s, kind: 'month', label: monthLabel(s), start, end,
        prev: { start: pStart, end: pEnd, label: current ? `${monthName(pm, true)} 1–${Number(pEnd.slice(8, 10))}` : monthName(pm, true) },
        prevSpec: pm, nextSpec: addMonths(s, 1) };
    }
    const span = daysBetween(period.start, period.end) + 1;
    period.granularity = span <= 62 ? 'day' : 'month';
    // Data only exists up to today; the axis of a month in progress still spans the whole month.
    period.dataEnd = period.end > today ? today : period.end;
    period.phrase = period.kind === 'rolling' ? 'in the last 30 days' : period.kind === 'all' ? 'so far' : `in ${period.label}`;
    return period;
  }

  const latestMonthWithTraffic = (data) => {
    const days = data.days.filter((d) => d.u.some((u) => u[2] > 0));
    return days.length ? monthOf(days[days.length - 1].d) : null;
  };

  // ---- aggregation -----------------------------------------------------------
  const familyOfModel = (data) => {
    const byName = new Map(data.models.map((m, i) => [i, m.family]));
    return (mi) => byName.get(mi);
  };

  const emptyTotals = () => ({ prompt: 0, gen: 0, req: 0 });

  /** Totals and per-family / per-model splits for days in [start, end]. */
  function sumRange(data, start, end) {
    const famOf = familyOfModel(data);
    const total = emptyTotals();
    const byFamily = {};
    const byModel = {};
    const active = { gen: 0, prompt: 0, secs: 0 };
    let activeDays = 0;
    for (const day of data.days) {
      if (day.d < start || day.d > end) continue;
      let dayGen = 0;
      for (const [mi, p, g, r] of day.u) {
        total.prompt += p; total.gen += g; total.req += r;
        const f = (byFamily[famOf(mi)] ||= emptyTotals());
        f.prompt += p; f.gen += g; f.req += r;
        const m = (byModel[mi] ||= emptyTotals());
        m.prompt += p; m.gen += g; m.req += r;
        dayGen += g;
      }
      active.gen += day.a[0]; active.prompt += day.a[1]; active.secs += day.a[2];
      if (dayGen > 0) activeDays += 1;
    }
    return { ...total, byFamily, byModel, active, activeDays };
  }

  const energyRange = (data, start, end) => {
    let kwh = 0;
    for (const [day, v] of Object.entries(data.energy.kwhByDay)) if (day >= start && day <= end) kwh += v;
    return kwh;
  };

  /** Bars for a period: one per day, or one per month for long spans. Empty buckets stay in. */
  function buckets(data, period) {
    const famOf = familyOfModel(data);
    const out = [];
    if (period.granularity === 'day') {
      const n = daysBetween(period.start, period.end) + 1;
      for (let i = 0; i < n; i++) out.push({ key: addDays(period.start, i), start: addDays(period.start, i), end: addDays(period.start, i) });
    } else {
      for (let m = monthOf(period.start); m <= monthOf(period.end); m = addMonths(m, 1)) {
        out.push({ key: m, start: m < monthOf(period.start) ? period.start : monthStart(m), end: monthEnd(m) });
      }
    }
    const idx = new Map();
    out.forEach((b, i) => { b.byFamily = {}; b.total = 0; b.kwh = 0; idx.set(b.key, i); });
    const keyOf = period.granularity === 'day' ? (d) => d : monthOf;
    for (const day of data.days) {
      const b = out[idx.get(keyOf(day.d))];
      if (!b) continue;
      for (const [mi, , g] of day.u) {
        const f = famOf(mi);
        b.byFamily[f] = (b.byFamily[f] || 0) + g;
        b.total += g;
      }
    }
    for (const [day, v] of Object.entries(data.energy.kwhByDay)) {
      const b = out[idx.get(keyOf(day))];
      if (b) b.kwh += v;
    }
    return out;
  }

  // ---- cost ------------------------------------------------------------------
  function costEstimate(prompt, gen, pricing, cacheHit) {
    const effIn = (1 - cacheHit) * pricing.input + cacheHit * pricing.cache_read;
    const inputCost = prompt * effIn;
    const outputCost = gen * pricing.output;
    return { inputCost, outputCost, total: inputCost + outputCost, effInPerM: effIn * 1e6 };
  }

  /** Families that served tokens in the range (biggest first), their builds, and the builds that did not. */
  function modelBreakdown(data, range, pricing, cacheHit) {
    const labels = new Map(data.families.map((f, i) => [f.id, { label: f.label, rank: i }]));
    const families = new Map();
    const idle = [];
    data.models.forEach((m, mi) => {
      const u = range.byModel[mi];
      if (!u || u.gen + u.prompt + u.req <= 0) { idle.push({ name: m.name, family: m.family, lastDay: m.lastDay }); return; }
      const fam = families.get(m.family) || { id: m.family, label: labels.get(m.family).label, rank: labels.get(m.family).rank, prompt: 0, gen: 0, req: 0, variants: [] };
      fam.prompt += u.prompt; fam.gen += u.gen; fam.req += u.req;
      fam.variants.push({ mi, name: m.name, variant: m.variant, engine: m.engine, prompt: u.prompt, gen: u.gen, req: u.req,
        cost: costEstimate(u.prompt, u.gen, pricing, cacheHit).total });
      families.set(m.family, fam);
    });
    const list = [...families.values()];
    for (const f of list) {
      f.cost = costEstimate(f.prompt, f.gen, pricing, cacheHit).total;
      f.variants.sort((a, b) => b.gen - a.gen);
    }
    list.sort((a, b) => b.gen - a.gen || a.rank - b.rank);
    return { families: list, idle };
  }

  // ---- chart scales -----------------------------------------------------------------
  /** Axis for values up to `max`: 2-5 intervals of 1, 2, 2.5 or 5 times a power of ten, so ticks read 0, 50K, 100K ... */
  function niceScale(max) {
    if (!(max > 0)) return { max: 1, step: 0.25, n: 4 };
    const mag = 10 ** Math.floor(Math.log10(max));
    for (const decade of [mag / 10, mag, mag * 10]) {
      for (const m of [1, 2, 2.5, 5]) {
        const step = Number((m * decade).toPrecision(12));
        const n = Math.ceil(max / step - 1e-9);
        if (n >= 2 && n <= 5) return { max: Number((n * step).toPrecision(12)), step, n };
      }
    }
    return { max, step: max / 4, n: 4 };
  }

  // ---- derived figures ------------------------------------------------------------
  const perKwh = (gen, kwh) => (kwh > 0 && gen > 0 ? gen / kwh : null);
  const activeHourRate = (active) => (active.secs > 0 ? (active.gen / active.secs) * 3600 : null);

  /** Relative change as a signed percent, or null when there is nothing to compare against. */
  const change = (cur, prev) => (prev > 0 ? ((cur - prev) / prev) * 100 : null);

  // ---- energy in perspective ------------------------------------------------------
  /** Fewer metered days than this and one odd day (a reload, a benchmark) decides the figure. */
  const MIN_METERED_DAYS = 2;

  /** The days of [start, end] the power ledger covers: {from, to, days, partial}, or null when it covers none. */
  function energyCoverage(data, start, end) {
    const since = data.energy.since;
    if (since == null || since > end) return null;
    const from = since > start ? since : start;
    return { from, to: end, days: daysBetween(from, end) + 1, partial: from > start };
  }

  /** The range's energy split by what the machine was doing. The three states partition energyRange. */
  function energySplit(data, start, end) {
    const out = { generating: { kwh: 0, secs: 0, tokens: 0 }, idle: { kwh: 0, secs: 0 }, off: { kwh: 0, secs: 0 } };
    for (const [day, s] of Object.entries(data.energy.splitByDay || {})) {
      if (day < start || day > end) continue;
      out.generating.kwh += s.generating[0]; out.generating.secs += s.generating[1]; out.generating.tokens += s.generating[2];
      out.idle.kwh += s.idle[0]; out.idle.secs += s.idle[1];
      out.off.kwh += s.off[0]; out.off.secs += s.off[1];
    }
    return out;
  }

  const avgWatts = (kwh, secs) => (secs > 0 && kwh > 0 ? (kwh * 3.6e6) / secs : null);

  /**
   * What a range's tokens per kWh means, measured three ways: against hosted APIs (what the same work
   * would have cost there, next to what the power cost), against the machine itself (energy spent
   * generating vs idle vs off) and in everyday units (Wh per 1,000 tokens, power cost per million).
   *
   * Tagged by what the ledgers can support:
   *   unmetered   power metering had not begun by the end of the range
   *   too-short   fewer than MIN_METERED_DAYS metered days in the range
   *   no-tokens   metered energy, but nothing generated
   *   measured    the full picture, over the metered days only (work and energy cover the same days)
   */
  function efficiency(data, start, end, { pricing, tariff, cacheHit }) {
    const cover = energyCoverage(data, start, end);
    if (!cover) return { kind: 'unmetered', since: data.energy.since };
    if (cover.days < MIN_METERED_DAYS) return { kind: 'too-short', since: data.energy.since, cover };
    const kwh = energyRange(data, cover.from, cover.to);
    const work = sumRange(data, cover.from, cover.to);
    if (!(kwh > 0) || !(work.gen > 0)) return { kind: 'no-tokens', cover, kwh };
    const powerCost = kwh * tariff;
    const split = energySplit(data, cover.from, cover.to);
    const idleWatts = avgWatts(split.idle.kwh, split.idle.secs);
    const ratio = (cost) => (powerCost > 0 ? cost / powerCost : null);
    return {
      kind: 'measured', cover, kwh, gen: work.gen, prompt: work.prompt, tariff, powerCost,
      perKwh: work.gen / kwh,
      whPerThousand: (kwh * 1e6) / work.gen,
      powerPerMillion: (powerCost / work.gen) * 1e6,
      generating: { ...split.generating, perKwh: perKwh(split.generating.tokens, split.generating.kwh), watts: avgWatts(split.generating.kwh, split.generating.secs) },
      idle: { ...split.idle, watts: idleWatts, costPerDay: idleWatts == null ? null : (idleWatts * 24 / 1000) * tariff },
      off: split.off,
      cloud: pricing
        .map((p) => { const cost = costEstimate(work.prompt, work.gen, p, cacheHit).total; return { id: p.id, label: p.label, cost, ratio: ratio(cost) }; })
        .sort((a, b) => b.cost - a.cost),
    };
  }

  // ---- electricity -----------------------------------------------------------------
  // data.electricity (electricity-price.py, may be null). Slots are {start, seconds, total, spot, grid,
  // transmission, system, tax, markup}: start in epoch seconds, prices in DKK/kWh, total incl. VAT and the
  // parts excl. VAT. Days are keyed by Danish date with their [start, end) bounds, median, expensive
  // windows {start, end, peak, mean} and cheapest 3 hours {start, end, mean}.

  /** Readings older than this say nothing about the draw now. */
  const POWER_STALE_SECS = 1800;

  /**
   * What the energy of days [start, end] cost. Priced energy counts at what it cost slot by slot; energy
   * on days without prices counts at the flat fallback tariff (USD). `tariff` is the blended USD per kWh
   * the cloud comparison divides by; `avgDkk` is null when no energy in the range was priced.
   */
  function energyCost(data, start, end) {
    const el = data.electricity;
    const kwh = energyRange(data, start, end);
    const inRange = (map) => Object.entries(map || {}).reduce((sum, [day, v]) => (day >= start && day <= end ? sum + v : sum), 0);
    const dkk = el ? inRange(el.costByDay) : 0;
    const pricedKwh = el ? Math.min(kwh, inRange(el.pricedKwhByDay)) : 0;
    const rate = el && el.fx ? el.fx.usdPerDkk : null;
    const priced = rate != null && pricedKwh > 0;
    const usd = priced ? dkk * rate + (kwh - pricedKwh) * data.tariff : kwh * data.tariff;
    return { kwh, pricedKwh, dkk: pricedKwh > 0 ? dkk : null, avgDkk: pricedKwh > 0 ? dkk / pricedKwh : null,
      usd, tariff: priced && kwh > 0 ? usd / kwh : data.tariff, priced };
  }

  /** The price slot in force at `ts` (epoch seconds), or null. */
  const slotAt = (el, ts) => (el ? el.slots.find((s) => s.start <= ts && ts < s.start + s.seconds) || null : null);

  /** The Danish day containing `ts`, as [date, entry], or null when that day is not fully priced. */
  const dayAt = (el, ts) => (el ? Object.entries(el.days).find(([, d]) => d.bounds[0] <= ts && ts < d.bounds[1]) || null : null);

  /** A slot's total as the bill splits it. VAT is its own part, so the parts add up to the total. */
  function slotParts(slot) {
    const net = slot.spot + slot.grid + slot.transmission + slot.system + slot.tax + slot.markup;
    return [
      { key: 'spot', label: 'Spot', value: slot.spot },
      { key: 'grid', label: 'Grid tariff', value: slot.grid },
      { key: 'energinet', label: 'Energinet', value: slot.transmission + slot.system },
      { key: 'tax', label: 'Elafgift', value: slot.tax },
      { key: 'markup', label: 'Supplier markup', value: slot.markup },
      { key: 'vat', label: 'VAT', value: slot.total - net },
    ].filter((p) => p.key !== 'markup' || slot.markup !== 0);
  }

  /** The expensive window in force at `ts` or the next to start, among the days carried; null if none. */
  const nextWindow = (el, ts) => (el
    ? Object.values(el.days).flatMap((d) => d.windows).sort((a, b) => a.start - b.start).find((w) => w.end > ts) || null
    : null);

  /**
   * Everything the price panel says about `now`, decided here so the view only draws it.
   *   none     no price for this moment (nothing fetched yet, or prices stale)
   *   priced   the slot in force; the draw now (null if the last reading is stale); today's metered cost
   *            (Danish day); the window in force or next, whether it is under way or tomorrow's
   */
  function priceNow(data, now) {
    const el = data.electricity;
    const slot = slotAt(el, now);
    if (!slot) return { kind: 'none', updatedTs: el ? el.updatedTs : null };
    const day = dayAt(el, now);
    const tomorrow = day ? Object.values(el.days).find((d) => d.bounds[0] === day[1].bounds[1]) || null : null;
    const last = data.recent.watts.length ? data.recent.watts[data.recent.watts.length - 1] : null;
    const watts = last && now - last[0] < POWER_STALE_SECS ? last[2] : null;
    const key = day ? day[0] : null;
    const cost = key != null ? el.costByDay[key] : undefined;
    const kwh = key != null ? el.pricedKwhByDay[key] : undefined;
    const window = nextWindow(el, now);
    return {
      kind: 'priced', slot, median: day ? day[1].median : null, watts,
      costPerHour: watts == null ? null : (watts / 1000) * slot.total,
      today: cost != null && kwh > 0 ? { cost, kwh, avg: cost / kwh } : null,
      window, windowNow: window != null && window.start <= now,
      windowTomorrow: window != null && tomorrow != null && window.start >= tomorrow.bounds[0],
      tomorrowKnown: tomorrow != null, day: day ? day[1] : null, tomorrow,
    };
  }

  // ---- calendar ------------------------------------------------------------------
  /** 53 weeks x 7 days ending at the week containing `today`, with a 0..4 intensity per day. */
  function calendarCells(data, today) {
    const gen = new Map(data.days.map((d) => [d.d, d.u.reduce((s, u) => s + u[2], 0)])); // u = [model, prompt, gen, req]
    const todayDow = new Date(toUtc(today)).getUTCDay();
    const lastSat = addDays(today, 6 - todayDow);
    const first = addDays(lastSat, -(53 * 7 - 1));
    const values = [];
    const cells = [];
    for (let i = 0; i < 53 * 7; i++) {
      const d = addDays(first, i);
      const g = d > today ? null : gen.get(d) || 0;
      cells.push({ d, gen: g, week: Math.floor(i / 7), dow: i % 7 });
      if (g) values.push(g);
    }
    values.sort((a, b) => a - b);
    const q = (p) => values[Math.min(values.length - 1, Math.floor(values.length * p))] || 0;
    const bounds = [q(0.25), q(0.5), q(0.75)];
    for (const c of cells) c.level = c.gen == null ? -1 : c.gen === 0 ? 0 : 1 + bounds.filter((b) => c.gen > b).length;
    return cells;
  }

  // ---- formatting ----------------------------------------------------------------
  const compact = (n) => {
    n = Math.round(n);
    const sig = (v) => (v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2));
    if (n >= 1e9) return `${sig(n / 1e9)}B`;
    if (n >= 1e6) return `${sig(n / 1e6)}M`;
    if (n >= 1e4) return `${Math.round(n / 1e3)}K`;
    if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
    return String(n);
  };
  const kwh = (v) => (v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2));
  /** Wall-clock time in Copenhagen, where the prices and the Telegram warnings are, whatever the viewer's zone. */
  const clockFormat = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Europe/Copenhagen' });
  const clock = (ts) => clockFormat.format(new Date(ts * 1000));
  const dkk = (v) => `${Math.abs(v) >= 100 ? Math.round(v).toLocaleString('en-US') : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2)} kr`;
  const usd = (v) => (v >= 1000 ? `$${Math.round(v).toLocaleString('en-US')}` : v >= 1 ? `$${v.toFixed(2)}` : `$${v.toFixed(3)}`);
  const percent = (v) => `${v >= 0 ? '+' : '−'}${Math.abs(v) >= 10 ? Math.abs(v).toFixed(0) : Math.abs(v).toFixed(1)}%`;
  const ago = (seconds) => {
    if (seconds < 90) return 'just now';
    if (seconds < 5400) return `${Math.round(seconds / 60)} min ago`;
    if (seconds < 172800) return `${Math.round(seconds / 3600)} h ago`;
    return `${Math.round(seconds / 86400)} days ago`;
  };

  return {
    toUtc, fromUtc, addDays, daysBetween, monthOf, monthStart, monthEnd, addMonths, monthName, monthLabel, shortDay, weekday,
    SPEC, defaultSpec, resolvePeriod, latestMonthWithTraffic,
    sumRange, energyRange, buckets, costEstimate, modelBreakdown,
    niceScale, perKwh, activeHourRate, change, calendarCells,
    MIN_METERED_DAYS, energyCoverage, energySplit, efficiency,
    POWER_STALE_SECS, energyCost, slotAt, dayAt, slotParts, nextWindow, priceNow,
    fmt: { compact, kwh, usd, dkk, clock, percent, ago },
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = StatsCore;
