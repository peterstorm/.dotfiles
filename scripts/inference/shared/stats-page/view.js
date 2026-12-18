/* Stats page — view. Draws everything from the embedded JSON with the pure helpers in core.js. */
(() => {
  const C = StatsCore;
  const data = JSON.parse(document.getElementById('stats-data').textContent);
  const app = document.getElementById('app');
  const SVG_NS = 'http://www.w3.org/2000/svg';

  // ---- tiny DOM helpers ----------------------------------------------------------
  const h = (tag, props = {}, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return el;
  };
  const s = (tag, attrs = {}, ...kids) => {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v);
    }
    for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return el;
  };
  const put = (node, ...kids) => node.replaceChildren(...kids.flat(Infinity).filter((k) => k != null && k !== false));
  const chevron = () => s('svg', { class: 'chev', viewBox: '0 0 16 16', 'aria-hidden': 'true' }, s('path', { d: 'M6 3.5 10.5 8 6 12.5' }));
  const arrow = (dir) => s('svg', { viewBox: '0 0 16 16', 'aria-hidden': 'true' }, s('path', { d: dir < 0 ? 'M10 3 5 8l5 5' : 'M6 3l5 5-5 5' }));

  // ---- state -----------------------------------------------------------------------
  const state = {
    cacheHit: data.defaultCacheHit,
    pricingId: data.pricing[0].id,
    hidden: new Set(),
    expanded: new Set(),
    showIdle: false,
  };
  const localToday = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const famIndex = new Map(data.families.map((f, i) => [f.id, i]));
  const famLabel = (id) => data.families[famIndex.get(id)].label;
  const famColor = (id) => {
    if (id === 'historical') return 'var(--f-hist)';
    const i = famIndex.get(id);
    return i < 6 ? `var(--f${i})` : 'var(--f-other)';
  };

  function context() {
    const today = localToday();
    const period = C.resolvePeriod(location.hash.slice(1), today, data);
    const range = C.sumRange(data, period.start, period.dataEnd);
    const prev = period.prev ? C.sumRange(data, period.prev.start, period.prev.end) : null;
    const pricing = data.pricing.find((p) => p.id === state.pricingId) || data.pricing[0];
    const cost = C.costEstimate(range.prompt, range.gen, pricing, state.cacheHit);
    const kwh = C.energyRange(data, period.start, period.dataEnd);
    // Energy is priced at what it cost, slot by slot, where electricity-price.py has prices; else the flat tariff.
    const power = C.energyCost(data, period.start, period.dataEnd);
    const settings = { pricing: data.pricing, tariff: power.tariff, cacheHit: state.cacheHit };
    const eff = C.efficiency(data, period.start, period.dataEnd, settings);
    const prevEff = period.prev
      ? C.efficiency(data, period.prev.start, period.prev.end, { ...settings, tariff: C.energyCost(data, period.prev.start, period.prev.end).tariff })
      : null;
    return { today, period, range, prev, pricing, cost, kwh, power, eff, prevEff,
      since: data.energy.since, metered: C.energyCoverage(data, period.start, period.dataEnd) != null,
      hasTraffic: range.gen + range.prompt + range.req > 0 };
  }

  // ---- shell -----------------------------------------------------------------------
  const el = {};
  function buildShell() {
    el.top = h('header', { class: 'top' });
    el.summary = h('section', { id: 'summary', 'aria-label': 'Summary' });
    el.price = h('section', { id: 'price', 'aria-labelledby': 'price-h' });
    el.activity = h('section', { id: 'activity', 'aria-labelledby': 'activity-h' });
    el.efficiency = h('section', { id: 'efficiency', 'aria-labelledby': 'efficiency-h' });
    el.modelsHead = h('div', { class: 'head' });
    el.table = h('div', { class: 'panel table-wrap' });
    el.idle = h('div', { class: 'idle' });
    el.models = h('section', { id: 'models', 'aria-labelledby': 'models-h' }, el.modelsHead, el.table, el.idle);
    el.now = h('section', { id: 'now', 'aria-labelledby': 'now-h' });
    el.year = h('section', { id: 'year', 'aria-labelledby': 'year-h' });
    const about = h('details', { class: 'about' },
      h('summary', { text: 'How to read this page' }),
      h('p', {}, h('b', { text: 'Totals are durable. ' }), 'Engine counters reset whenever a container restarts or the runtime changes. The ledger stores counter deltas on disk, so the numbers continue across engines and restarts. Raw rows: ', h('code', { text: '/var/lib/vllm-stats/stats.csv' }), '.'),
      h('p', {}, h('b', { text: 'Families and builds. ' }), 'Each served build is recorded under its own name (-v10, -v11.1, …). The page groups them into a family; open a row to see its builds. A build with no traffic in the chosen period is folded away. Rows from before model tracking began are one aggregate that cannot be split by model.'),
      h('p', {}, h('b', { text: 'Energy ' }), 'comes from the Shelly plug the workstation is plugged into: whole machine, at the wall. The plug keeps no history, only a lifetime counter, so each 15-minute row is the counter delta and the kWh is exact even across downtime. Raw rows: ', h('code', { text: '/var/lib/vllm-stats/power.csv' }), '.'),
      h('p', {}, h('b', { text: 'Electricity ' }), 'is the full Danish price of each 15-minute slot, as the bill adds it up: the day-ahead spot price, the grid company’s time-of-day tariff, Energinet’s transmission and system tariffs, the electricity tax and the supplier’s markup, plus VAT. All of it comes from Energi Data Service (Energinet), fetched only when a day the page needs is missing: tomorrow’s prices from about 13:00, retrying every 30 minutes until they are out, and any history once. Times are Copenhagen’s. Each power reading is priced at the slots it spans, so the cost of a day is what its energy cost, not an average. Raw rows: ', h('code', { text: '/var/lib/vllm-stats/prices.csv' }), '.'),
      h('p', {}, h('b', { text: 'Cloud equivalent ' }), 'prices the same tokens at a hosted API’s list price (', data.pricingSource, ', ', data.pricingAsOf, '), with the cache-hit share you choose. It is a what-if, not a bill.'),
      h('p', {}, h('b', { text: 'Tokens per kWh ' }), 'divides generated tokens by wall-socket energy over the days power was metered, idle time included. Prompt tokens are not counted, though prefill shares the same energy.'),
      h('p', {}, h('b', { text: 'Energy in perspective ' }), 'compares that figure three ways. Against hosted APIs: what the same prompts and outputs would have cost there, next to what the electricity cost; that is power only, not the hardware or its wear. Against the machine: each 15-minute power reading is matched to the token windows it overlaps, so energy splits into generating, on without tokens (idle, loading a model, restarting) and off. Tokens per kWh while generating is what the hardware does when busy; the blended figure approaches it as idle time shrinks.'),
      h('p', { text: `Ledger rebuilt ${new Date(data.generatedTs * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}; it refreshes every 15 minutes.` }));
    put(app, el.top, h('main', {}, el.summary, el.price, el.activity, el.efficiency, el.models, el.now, el.year, about));
  }

  // ---- top bar ---------------------------------------------------------------------
  const go = (spec) => { location.hash = spec; };

  function renderTop(c) {
    const { period, today } = c;
    const thisMonth = C.monthOf(today);
    // [label, short label for phones, spec]: five presets fit one row at 390 px only when short
    const presets = [
      ['This month', 'Month', thisMonth], ['Last month', 'Last', C.addMonths(thisMonth, -1)], ['30 days', '30 d', '30d'], ['This year', 'Year', today.slice(0, 4)], ['All time', 'All', 'all'],
    ];
    const canNext = period.nextSpec != null && (period.kind === 'month' ? period.nextSpec <= thisMonth : Number(period.nextSpec) <= Number(today.slice(0, 4)));
    const canPrev = period.prevSpec != null && (period.kind === 'month' ? period.prevSpec >= C.monthOf(data.firstDay) : Number(period.prevSpec) >= Number(data.firstDay.slice(0, 4)));

    let status;
    if (data.latest) {
      const m = data.models[data.latest.model];
      const age = Math.max(0, Math.floor(Date.now() / 1000) - data.latest.ts);
      const live = age < 20 * 60;
      status = h('p', { class: 'status' },
        h('span', { class: `pulse${live ? ' live' : ''}`, 'aria-hidden': 'true' }),
        live ? `Serving ${famLabel(m.family)}` : `Idle · last tokens ${C.fmt.ago(age)}`,
        m.variant !== m.name ? h('span', { class: 'mono', text: m.variant }) : null,
        live ? null : h('span', { text: `on ${famLabel(m.family)}` }));
    } else {
      status = h('p', { class: 'status' }, h('span', { class: 'pulse', 'aria-hidden': 'true' }), 'No traffic recorded yet');
    }

    put(el.top, h('div', { class: 'top-inner' },
      h('div', { class: 'brand' }, h('h1', { text: 'Local inference' }), status),
      h('nav', { class: 'period', 'aria-label': 'Period' },
        h('div', { class: 'stepper' },
          h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Previous period', disabled: !canPrev, 'data-fk': 'prev', onclick: () => go(period.prevSpec) }, arrow(-1)),
          h('span', { class: 'label', 'aria-live': 'polite', text: period.label }),
          h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Next period', disabled: !canNext, 'data-fk': 'next', onclick: () => go(period.nextSpec) }, arrow(1))),
        h('div', { class: 'seg', role: 'group', 'aria-label': 'Quick periods' },
          presets.map(([label, short, spec]) => h('button', { type: 'button', 'aria-pressed': String(period.spec === spec), 'aria-label': label, 'data-fk': `p-${spec}`, onclick: () => go(spec) },
            h('span', { class: 'hide-sm', text: label }), h('span', { class: 'show-sm', 'aria-hidden': 'true', text: short })))))));
    document.title = `${period.label} · Local inference`;
  }

  // ---- summary ---------------------------------------------------------------------
  /** A change against the comparison period. Volume is neither good nor bad, so it stays neutral;
   * only a figure where higher is better (efficiency) gets the good/bad colour. */
  const delta = (cur, prev, label, higherIsBetter = false) => {
    const v = prev ? C.change(cur, prev) : null;
    if (v == null) return null;
    const tone = higherIsBetter ? (v >= 0 ? ' up' : ' down') : '';
    return h('span', {}, h('span', { class: `delta${tone}`, text: C.fmt.percent(v) }), ` vs ${label}`);
  };

  const shortLabel = (label) => label.split(' · ')[0];

  /** One summary figure: a label, a value with its unit, and a note line; `empty` greys it out. */
  const metric = (label, value, unit, note, empty) => h('div', { class: `metric${empty ? ' na' : ''}` },
    h('dt', { text: label }), h('dd', {}, h('span', { class: 'value' }, value, unit ? h('small', { text: ` ${unit}` }) : null), h('span', { class: 'note' }, note)));

  function perKwhMetric(c, metric, vs) {
    const e = c.eff;
    if (e.kind === 'measured') {
      const trend = c.prevEff && c.prevEff.kind === 'measured' ? delta(e.perKwh, c.prevEff.perKwh, vs, true) : null;
      return metric('Tokens per kWh', C.fmt.compact(e.perKwh), '', [
        h('span', { class: 'note-line', text: `${C.fmt.usd(e.powerPerMillion)} power per 1M` }),
        trend ? h('span', { class: 'note-line' }, trend) : e.cover.partial ? h('span', { class: 'note-line', text: `since ${C.shortDay(e.cover.from)}` }) : null]);
    }
    const why = { unmetered: 'needs power data', 'too-short': `needs ${C.MIN_METERED_DAYS} days of power data`, 'no-tokens': 'nothing generated while metered' }[e.kind];
    return metric('Tokens per kWh', '—', '', why, true);
  }

  function renderSummary(c) {
    const { period, range, prev, cost, kwh, pricing, power } = c;
    const energyNote = power.dkk != null
      ? `${C.fmt.dkk(power.dkk)}${power.pricedKwh < kwh - 0.005 ? ' priced' : ''} · avg ${power.avgDkk.toFixed(2)} kr/kWh`
      : `≈ ${C.fmt.usd(kwh * data.tariff)} at $${data.tariff.toFixed(2)}/kWh`;
    const vs = period.prev ? period.prev.label : '';
    put(el.summary, h('dl', { class: 'metrics' },
      metric('Generated', C.fmt.compact(range.gen), 'tokens', delta(range.gen, prev && prev.gen, vs) || (period.kind === 'all' ? 'output tokens' : ' ')),
      metric('Prompt', C.fmt.compact(range.prompt), 'tokens', delta(range.prompt, prev && prev.prompt, vs) || (period.kind === 'all' ? 'input tokens' : ' ')),
      metric('Requests', C.fmt.compact(range.req), '', delta(range.req, prev && prev.req, vs) || (period.kind === 'all' ? 'completed' : ' ')),
      c.metered && kwh > 0
        ? metric('Energy', C.fmt.kwh(kwh), 'kWh', energyNote)
        : metric('Energy', '—', '', c.since ? (c.metered ? 'no energy recorded' : `metering began ${C.shortDay(c.since)}`) : 'power metering not started', true),
      perKwhMetric(c, metric, vs),
      metric('Cloud equivalent', C.fmt.usd(cost.total), '', `${shortLabel(pricing.label)}, ${Math.round(state.cacheHit * 100)}% cached`, !c.hasTraffic)));
  }

  // ---- electricity -------------------------------------------------------------------------------
  // Times are Copenhagen's, as in the prices and the Telegram warnings, whatever zone the viewer is in.
  const hm = C.fmt.clock;
  const kr = (v) => v.toFixed(2);

  function renderPrice() {
    delete redraws.price;
    const E = data.electricity;
    const where = E ? `${E.area} · ${E.gridOwner.replace(/ A\/S$/, '')} · ${E.supplier}` : 'Denmark';
    const head = h('div', { class: 'head' }, h('div', {},
      h('h2', { id: 'price-h', text: 'Electricity' }),
      h('p', { class: 'sub', text: `${where} · full price incl. ${E ? Math.round(E.vat * 100) : 25}% VAT, kr/kWh` })));
    const now = Math.floor(Date.now() / 1000);
    const p = C.priceNow(data, now);
    if (p.kind === 'none') {
      put(el.price, head, h('div', { class: 'panel empty' }, h('strong', { text: 'No price for this hour' }),
        h('span', { text: p.updatedTs != null ? `Prices were last updated ${C.fmt.ago(now - p.updatedTs)}.` : 'Prices are unavailable: electricity-price.py has produced nothing the page can draw.' })));
      return;
    }
    const { slot, window: win } = p;
    const metrics = h('dl', { class: 'metrics four' },
      metric('Price now', kr(slot.total), 'kr/kWh', `${p.median ? `${(slot.total / p.median).toFixed(1)}× today’s median · ` : ''}until ${hm(slot.start + slot.seconds)}`),
      p.costPerHour != null
        ? metric('Costing now', kr(p.costPerHour), 'kr/h', `at ${Math.round(p.watts)} W, the last reading`)
        : metric('Costing now', '—', '', `no power reading in the last ${C.POWER_STALE_SECS / 60} min`, true),
      p.today
        ? metric('Today so far', C.fmt.dkk(p.today.cost), '', `${C.fmt.kwh(p.today.kwh)} kWh · avg ${kr(p.today.avg)} kr/kWh`)
        : metric('Today so far', '—', '', 'no energy metered today', true),
      win
        ? metric(p.windowNow ? 'Expensive now' : 'Next expensive', `${hm(win.start)}–${hm(win.end)}`, '', `${p.windowTomorrow ? 'tomorrow ' : ''}up to ${kr(win.peak)} kr/kWh`)
        : metric('Next expensive', 'None', '', p.tomorrowKnown ? 'in the prices known' : 'left today · tomorrow’s prices due ~13:00', true));

    const chart = h('div', { class: 'chart' });
    const tipCard = h('div', { class: 'panel chart-card' },
      h('div', { class: 'mini-head' }, h('h3', { text: p.tomorrowKnown ? 'Today and tomorrow' : 'Today' }),
        h('span', { class: 'mini-key' },
          h('span', {}, h('i', { style: 'background:var(--bad)' }), `≥ ${E.factor}× the day’s median`),
          h('span', {}, h('i', { style: 'background:var(--good)' }), 'cheapest 3 h'))),
      chart);
    const parts = C.slotParts(slot);
    const breakdown = h('div', { class: 'panel chart-card' },
      h('div', { class: 'mini-head' }, h('h3', { text: 'This quarter hour' }), h('span', { class: 'unit num', text: `${hm(slot.start)}–${hm(slot.start + slot.seconds)}` })),
      h('div', { class: 'split-bar', role: 'img', 'aria-label': parts.map((q) => `${q.label} ${kr(q.value)} kr`).join(', ') },
        parts.filter((q) => q.value > 0).map((q) => h('span', { class: `seg-${q.key}`, style: `flex-grow:${q.value}` }))),
      h('ul', { class: 'split-legend price-legend' }, parts.map((q) => h('li', {},
        h('span', {}, h('i', { class: `key seg-${q.key}` }), q.label), h('span', { class: 'num', text: `${kr(q.value)} kr` }),
        h('span', { class: 'num pct', text: q.value > 0 ? `${Math.round((q.value / slot.total) * 100)}%` : '' })))),
      h('p', { class: 'fine', text: `${E.supplier} adds ${E.markup ? `${kr(E.markup)} kr` : 'nothing'} per kWh.${E.supplierNote ? ` ${E.supplierNote}` : ''}` }));
    put(el.price, head, metrics, h('div', { class: 'price-grid' }, tipCard, breakdown));

    const tip = makeTip(tipCard);
    redraws.price = () => drawPrices(chart, E, p, now, tip);
    redraws.price();
  }

  /** A broken price panel must not take the rest of the page with it (it also redraws every minute). */
  function renderPriceSafely() {
    try {
      renderPrice();
    } catch (error) {
      delete redraws.price;
      console.error('price panel failed', error);
      put(el.price, h('div', { class: 'head' }, h('div', {}, h('h2', { id: 'price-h', text: 'Electricity' }))),
        h('div', { class: 'panel empty' }, h('strong', { text: 'The price panel could not be drawn' }), h('span', { text: String(error && error.message) })));
    }
  }

  function drawPrices(host, E, p, now, tip) {
    const from = p.day ? p.day.bounds[0] : E.slots[0].start;
    const days = [p.day, p.tomorrow].filter(Boolean);
    const to = Math.max(from + 86400, ...days.map((d) => d.bounds[1]));
    const slots = E.slots.filter((sl) => sl.start >= from && sl.start < to);
    const W = widthOf(host);
    const mobile = W < 520;
    const H = onPhone() ? 200 : 236; const top = 10; const bottom = 26;
    const left = mobile ? 36 : 44; const right = 8;
    const plotW = W - left - right; const plotH = H - top - bottom;
    const x = (t) => left + ((t - from) / (to - from)) * plotW;
    const scale = C.niceScale(Math.max(...slots.map((sl) => sl.total)));
    const y = (v) => top + plotH - (Math.max(0, v) / scale.max) * plotH;
    const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Electricity price per quarter hour, today and tomorrow' });
    for (let i = 0; i <= scale.n; i++) {
      const v = scale.step * i;
      svg.append(s('line', { class: 'grid', x1: left, x2: W - right, y1: y(v), y2: y(v) }), s('text', { class: 'axis', x: left - 8, y: y(v) + 4, 'text-anchor': 'end' }, axisFmt(v)));
    }
    const lastEnd = slots.length ? slots[slots.length - 1].start + slots[slots.length - 1].seconds : from;
    if (lastEnd < to) {
      svg.append(s('rect', { class: 'future', x: x(lastEnd), y: top, width: x(to) - x(lastEnd), height: plotH, rx: 4 }));
      if (x(to) - x(lastEnd) > 150) svg.append(s('text', { class: 'axis', x: (x(lastEnd) + x(to)) / 2, y: top + plotH / 2 + 4, 'text-anchor': 'middle' }, 'no prices yet'));
    }
    const hot = days.flatMap((d) => d.windows);
    const cheap = days.map((d) => d.cheapest).filter(Boolean);
    const inAny = (list, t) => list.some((w) => w.start <= t && t < w.end);
    for (const sl of slots) {
      const cls = inAny(hot, sl.start) ? ' hot' : inAny(cheap, sl.start) ? ' cheap' : '';
      const x0 = x(sl.start); const w = Math.max(1, x(sl.start + sl.seconds) - x0 - (plotW / ((to - from) / sl.seconds) > 3 ? 0.6 : 0));
      svg.append(s('rect', { class: `pb${cls}${sl.start + sl.seconds <= now ? ' past' : ''}`, x: x0, y: y(sl.total), width: w, height: Math.max(0.75, y(0) - y(sl.total)) }));
    }
    for (const d of days) {
      svg.append(s('line', { class: 'median', x1: x(d.bounds[0]), x2: x(Math.min(d.bounds[1], to)), y1: y(d.median), y2: y(d.median) }));
      if (d.bounds[0] > from) svg.append(s('line', { class: 'grid strong-rule', x1: x(d.bounds[0]), x2: x(d.bounds[0]), y1: top, y2: top + plotH }));
    }
    // Ticks every 3 hours from each day's own midnight: a daylight-saving day is 23 or 25 hours long.
    const spans = days.length ? days.map((d) => d.bounds) : [[from, to]];
    const tomorrowStart = p.tomorrow ? p.tomorrow.bounds[0] : to;
    spans.forEach(([d0, d1], i) => {
      for (let t = d0; t < d1 && t < to; t += 3 * 3600) {
        const label = t === d0 ? (i === 0 ? 'Today' : 'Tomorrow') : hm(t);
        if (mobile && t !== d0 && (t - d0) % (6 * 3600) !== 0) continue;
        svg.append(s('text', { class: `axis${t === d0 ? ' strong' : ''}`, x: x(t), y: H - 8, 'text-anchor': t === from ? 'start' : 'middle' }, label));
      }
    });
    svg.append(s('line', { class: 'now', x1: x(now), x2: x(now), y1: top - 4, y2: top + plotH }));
    // One hit target per hour, so the tooltip carries the hour's four quarters
    for (let t = from; t < lastEnd; t += 3600) {
      const quarters = slots.filter((sl) => sl.start >= t && sl.start < t + 3600);
      if (!quarters.length) continue;
      const hit = s('rect', { class: 'hit', x: x(t), y: top, width: x(t + 3600) - x(t), height: plotH, tabindex: 0, role: 'img',
        'aria-label': `${hm(t)}: ${quarters.map((q) => kr(q.total)).join(', ')} kr/kWh` });
      const show = (evt) => tip.show([h('b', { text: `${hm(t)}–${hm(t + 3600)}${t >= tomorrowStart ? ' tomorrow' : ''}` }),
        quarters.map((q) => h('div', { class: 'row' }, h('span', { text: hm(q.start) }), h('span', { class: 'num', text: `${kr(q.total)} kr` }))),
        h('div', { class: 'row total' }, h('span', { text: 'of which spot' }), h('span', { class: 'num', text: `${kr(quarters.reduce((a, q) => a + q.spot, 0) / quarters.length)} kr` }))], evt, hit);
      hit.addEventListener('pointerenter', show); hit.addEventListener('pointermove', show); hit.addEventListener('focus', show);
      hit.addEventListener('pointerleave', () => tip.hide()); hit.addEventListener('blur', () => tip.hide());
      svg.append(hit);
    }
    put(host, svg);
  }

  // ---- energy in perspective ---------------------------------------------------------------------
  const share = (part, whole) => (whole > 0 ? Math.round((part / whole) * 100) : 0);
  const hours = (secs) => (secs >= 36000 ? `${Math.round(secs / 3600)} h` : `${(secs / 3600).toFixed(1)} h`);
  const times = (x) => `${x >= 10 ? Math.round(x) : x.toFixed(1)}×`;

  /** Hosted prices span two orders of magnitude, so bars are log-scaled, with the floor an octave under the cheapest. */
  const logScale = (values) => {
    const lo = Math.min(...values) / 2;
    const hi = Math.max(...values);
    return (v) => (hi > lo ? (Math.log(v / lo) / Math.log(hi / lo)) * 100 : 100);
  };

  function renderEfficiency(c) {
    const { eff: e, period } = c;
    const head = (sub) => h('div', { class: 'head' }, h('div', {}, h('h2', { id: 'efficiency-h', text: 'Energy in perspective' }), h('p', { class: 'sub', text: sub })));
    if (e.kind !== 'measured') {
      const why = {
        unmetered: e.since ? `Power metering began ${C.shortDay(e.since)} ${e.since.slice(0, 4)}, after this period.` : 'Power metering has not started.',
        'too-short': `This period has ${e.cover?.days} day of power data; the comparison needs ${C.MIN_METERED_DAYS}.`,
        'no-tokens': `${C.fmt.kwh(e.kwh ?? 0)} kWh metered and no tokens generated, so all of it was overhead.`,
      }[e.kind];
      put(el.efficiency, head(period.label), h('div', { class: 'panel empty' }, h('strong', { text: 'Nothing to put in perspective yet' }), h('span', { text: why })));
      return;
    }

    const selected = e.cloud.find((r) => r.id === state.pricingId) || e.cloud[0];
    const overhead = e.idle.kwh + e.off.kwh;
    const overheadShare = share(overhead, e.kwh);
    const b = (text) => h('b', { text });
    const verdict = selected.ratio == null ? null : selected.ratio >= 1
      ? [`For the same work, ${shortLabel(selected.label)} would have charged `, b(C.fmt.usd(selected.cost)), `, ${times(selected.ratio)} what the electricity cost.`]
      : [`${shortLabel(selected.label)} would have done the same work for `, b(C.fmt.usd(selected.cost)), `, less than the ${C.fmt.usd(e.powerCost)} the electricity cost.`];
    const lead = h('p', { class: 'lead' },
      b(`${C.fmt.compact(e.perKwh)} tokens per kWh`), ' comes to ', b(`${C.fmt.usd(e.powerPerMillion)} of electricity per million generated tokens`),
      ` (${e.whPerThousand.toFixed(1)} Wh per 1,000). `, verdict,
      overheadShare >= 40 && e.generating.perKwh
        ? [` ${overheadShare}% of the energy went to time without tokens; while generating, the machine made `, b(`${C.fmt.compact(e.generating.perKwh)} tokens per kWh`), '.']
        : null);

    // Against hosted APIs: every price for the same work, with the electricity as the reference row and line
    const pos = logScale([...e.cloud.map((r) => r.cost), e.powerCost].filter((v) => v > 0));
    const mark = e.powerCost > 0 ? pos(e.powerCost) : null;
    const track = (value, fillClass) => h('span', { class: 'track', 'aria-hidden': 'true' },
      h('span', { class: `fill ${fillClass}`, style: `width:${value > 0 ? pos(value) : 0}%` }),
      mark == null ? null : h('span', { class: 'mark', style: `left:${mark}%` }));
    const powerRow = h('li', {}, h('div', { class: 'cloud-row power' },
      h('span', { class: 'cloud-name' }, 'Your electricity', h('span', { class: 'provider', text: `${C.fmt.kwh(e.kwh)} kWh` })),
      track(e.powerCost, 'is-power'), h('span', { class: 'cost num', text: C.fmt.usd(e.powerCost) }), h('span', { class: 'ratio', text: 'reference' })));
    const rows = [];
    let powerPlaced = false;
    for (const r of e.cloud) {
      if (!powerPlaced && r.cost < e.powerCost) { rows.push(powerRow); powerPlaced = true; }
      const cheaper = r.ratio != null && r.ratio < 1;
      const [name, provider] = r.label.split(' · ');
      rows.push(h('li', {}, h('button', { class: 'cloud-row', type: 'button', 'aria-pressed': String(r.id === selected.id), 'data-fk': `cloud-${r.id}`,
        'aria-label': `${r.label}: ${C.fmt.usd(r.cost)}, ${r.ratio == null ? '' : cheaper ? `${times(1 / r.ratio)} less than the electricity` : `${times(r.ratio)} the electricity`}. Price the page against it.`,
        onclick: () => { state.pricingId = r.id; update(['summary', 'efficiency', 'models', 'models-head']); } },
      h('span', { class: 'cloud-name' }, name, provider ? h('span', { class: 'provider', text: provider }) : null),
      track(r.cost, r.id === selected.id ? 'is-selected' : ''), h('span', { class: 'cost num', text: C.fmt.usd(r.cost) }),
      h('span', { class: `ratio num ${cheaper ? 'bad' : 'good'}`, text: r.ratio == null ? '' : cheaper ? `power ${times(1 / r.ratio)} more` : `${times(r.ratio)} power` }))));
    }
    if (!powerPlaced) rows.push(powerRow);

    const cloudPanel = h('div', { class: 'panel chart-card' },
      h('div', { class: 'mini-head' }, h('h3', { text: 'Against hosted APIs' }), h('span', { class: 'unit', text: `same prompts and outputs · ${Math.round(state.cacheHit * 100)}% cached input` })),
      h('ul', { class: 'cloud-list' }, rows),
      h('p', { class: 'fine', text: 'Log scale; the orange line is your electricity. Power only: the hardware, its wear and your time are not in it. Choose a row to price the whole page against it.' }));

    // Against the machine: where the kWh went
    const states = [
      { key: 'generating', label: 'Generating', kwh: e.generating.kwh, detail: `${hours(e.generating.secs)}${e.generating.watts ? ` · ~${Math.round(e.generating.watts)} W` : ''}` },
      { key: 'idle', label: 'On, no tokens', kwh: e.idle.kwh, detail: `${hours(e.idle.secs)}${e.idle.watts ? ` · ~${Math.round(e.idle.watts)} W` : ''}`, title: 'Idle, loading a model or restarting' },
      { key: 'off', label: 'Off or unpolled', kwh: e.off.kwh, detail: hours(e.off.secs), title: 'Gaps between readings longer than 20 minutes: the machine was down' },
    ].filter((st) => st.kwh > 0);
    const stat = (label, value, unit, note) => h('div', {}, h('dt', { text: label }), h('dd', {}, h('span', { class: 'value num' }, value, unit ? h('small', { text: ` ${unit}` }) : null), note ? h('span', { class: 'note', text: note }) : null));
    const machinePanel = h('div', { class: 'panel chart-card' },
      h('div', { class: 'mini-head' }, h('h3', { text: 'Where the energy went' }), h('span', { class: 'unit num', text: `${C.fmt.kwh(e.kwh)} kWh over ${e.cover.days} days` })),
      h('div', { class: 'split-bar', role: 'img', 'aria-label': states.map((st) => `${st.label} ${share(st.kwh, e.kwh)}%`).join(', ') },
        states.map((st) => h('span', { class: `seg-${st.key}`, style: `flex-grow:${st.kwh}` }))),
      h('ul', { class: 'split-legend' }, states.map((st) => h('li', { title: st.title },
        h('span', {}, h('i', { class: `key seg-${st.key}` }), st.label), h('span', { class: 'num', text: `${C.fmt.kwh(st.kwh)} kWh` }),
        h('span', { class: 'num pct', text: `${share(st.kwh, e.kwh)}%` }), h('span', { class: 'num detail', text: st.detail })))),
      h('dl', { class: 'eff-stats' },
        stat('Generating', e.generating.perKwh ? C.fmt.compact(e.generating.perKwh) : '—', 'tok/kWh', 'the hardware when busy'),
        stat('No-token draw', e.idle.watts ? String(Math.round(e.idle.watts)) : '—', 'W', e.idle.costPerDay != null ? `${C.fmt.usd(e.idle.costPerDay)} a day, left on` : null),
        stat('Per 1K tokens', e.whPerThousand.toFixed(1), 'Wh', 'all energy, blended')),
      h('p', { class: 'fine', text: `Counts generated tokens only; the ${C.fmt.compact(e.prompt)} prompt tokens processed alongside share the same energy. The hosted prices include them.` }));

    const priced = c.power.priced && c.power.avgDkk != null;
    const sub = `${e.cover.partial ? `Metered days only, ${C.shortDay(e.cover.from)} – ${C.shortDay(e.cover.to)}` : period.label} · electricity at ${priced ? `${c.power.avgDkk.toFixed(2)} kr ($${e.tariff.toFixed(2)})/kWh, what it cost` : `$${e.tariff.toFixed(2)}/kWh, a flat estimate`}`;
    put(el.efficiency, head(sub), lead, h('div', { class: 'eff-grid' }, cloudPanel, machinePanel));
  }

  // ---- chart geometry -----------------------------------------------------------------
  const axisFmt = (v) => {
    const t = (x) => String(Number(x.toPrecision(3)));
    return v >= 1e9 ? `${t(v / 1e9)}B` : v >= 1e6 ? `${t(v / 1e6)}M` : v >= 1e3 ? `${t(v / 1e3)}K` : t(v);
  };
  const widthOf = (node) => Math.max(280, Math.floor(node.clientWidth || 760));

  function makeTip(card) {
    const tip = h('div', { class: 'tip', role: 'status' });
    card.append(tip);
    return {
      show(html, evt, target) {
        put(tip, ...html);
        const box = card.getBoundingClientRect();
        const t = target.getBoundingClientRect();
        const x = (evt && evt.clientX != null && evt.type !== 'focus' ? evt.clientX : t.left + t.width / 2) - box.left;
        const y = t.top - box.top;
        tip.classList.add('show');
        const w = tip.offsetWidth;
        const left = Math.min(Math.max(8, x - w / 2), box.width - w - 8);
        tip.style.left = `${left}px`;
        tip.style.top = `${Math.max(4, y - tip.offsetHeight - 8)}px`;
      },
      hide() { tip.classList.remove('show'); },
    };
  }

  // ---- activity (stacked bars + energy strip) ---------------------------------------------
  function renderActivity(c) {
    delete redraws.activity;
    const { period, today, range } = c;
    const bs = C.buckets(data, period);
    const fams = data.families.filter((f) => bs.some((b) => b.byFamily[f.id] > 0));
    const unit = period.granularity === 'day' ? 'day' : 'month';
    const head = h('div', { class: 'head' },
      h('div', {}, h('h2', { id: 'activity-h', text: `Tokens generated per ${unit}` }),
        h('p', { class: 'sub', text: c.hasTraffic ? `${period.label} · output tokens, stacked by model family` : period.label })),
      fams.length ? h('div', { class: 'legend', role: 'group', 'aria-label': 'Show model families' },
        fams.map((f) => h('button', { class: 'chip', type: 'button', 'aria-pressed': String(!state.hidden.has(f.id)), 'data-fk': `chip-${f.id}`,
          onclick: () => { state.hidden.has(f.id) ? state.hidden.delete(f.id) : state.hidden.add(f.id); update(['activity']); } },
        h('span', { class: 'dot', style: `background:${famColor(f.id)}` }), f.label))) : null);

    if (!c.hasTraffic) {
      const latest = C.latestMonthWithTraffic(data);
      const target = latest && latest !== period.spec ? latest : null;
      put(el.activity, head, h('div', { class: 'panel empty' },
        h('strong', { text: `No traffic ${period.phrase}` }),
        h('span', { text: period.kind === 'month' && period.start > today ? 'That month has not started.' : 'The ledger recorded no tokens for this period.' }),
        target ? h('button', { class: 'btn primary', type: 'button', onclick: () => go(target), text: `Go to ${C.monthLabel(target)}` }) : null));
      return;
    }

    const card = h('div', { class: 'panel chart-card' });
    const chart = h('div', { class: 'chart' });
    const energy = h('div', { class: 'chart' });
    card.append(chart);
    const showEnergy = bs.some((b) => b.kwh > 0);
    card.append(h('div', { class: 'chart-sub' }, h('span', { text: showEnergy ? `Energy per ${unit} (kWh, wall socket)` : '' }),
      showEnergy ? null : h('span', { text: c.since ? `No energy recorded for this period · power metering began ${C.shortDay(c.since)}` : 'Power metering has not started' })));
    if (showEnergy) card.append(energy);
    put(el.activity, head, card);

    const tip = makeTip(card);
    const draw = () => {
      drawStacked(chart, bs, fams, c, tip, card);
      if (showEnergy) drawEnergy(energy, bs, c);
    };
    redraws.activity = draw;
    draw();
  }

  function geometry(width, n, isMobile) {
    const left = isMobile ? 36 : 44;
    const right = 6;
    const plotW = width - left - right;
    return { left, right, plotW, pitch: plotW / n };
  }

  function tickLabelEvery(n, pitch, minPx) { return Math.max(1, Math.ceil(minPx / pitch)); }

  function bucketLabel(b, period, i) {
    if (period.granularity === 'day') {
      const dn = Number(b.key.slice(8, 10));
      return i === 0 || dn === 1 ? `${dn} ${C.monthName(C.monthOf(b.key), true)}` : String(dn);
    }
    const first = i === 0 || b.key.endsWith('-01');
    return first ? `${C.monthName(b.key, true)} ’${b.key.slice(2, 4)}` : C.monthName(b.key, true);
  }

  function bucketTitle(b, period) {
    if (period.granularity === 'day') return `${C.weekday(b.key)} ${C.shortDay(b.key)}`;
    return C.monthLabel(b.key);
  }

  function drawStacked(host, bs, fams, c, tip, card) {
    const { period, today } = c;
    const W = widthOf(host);
    const mobile = W < 520;
    const H = mobile ? 220 : 270;
    const top = 12; const bottom = 28;
    const g = geometry(W, bs.length, mobile);
    const plotH = H - top - bottom;
    const visible = fams.filter((f) => !state.hidden.has(f.id));
    const totalOf = (b) => visible.reduce((sum, f) => sum + (b.byFamily[f.id] || 0), 0);
    const scale = C.niceScale(Math.max(0, ...bs.map(totalOf)));
    const y = (v) => top + plotH - (v / scale.max) * plotH;
    const barW = Math.max(2, Math.min(40, g.pitch * (period.granularity === 'day' ? 0.72 : 0.6)));
    const every = tickLabelEvery(bs.length, g.pitch, period.granularity === 'day' ? 30 : 46);
    const nowIdx = bs.findIndex((b) => (period.granularity === 'day' ? b.key === today : b.key === C.monthOf(today)));

    const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, role: 'group', 'aria-label': `Tokens generated per ${period.granularity}, ${period.label}` });
    for (let i = 0; i <= scale.n; i++) {
      const v = scale.step * i;
      svg.append(s('line', { class: 'grid', x1: g.left, x2: W - g.right, y1: y(v), y2: y(v) }),
        s('text', { class: 'axis', x: g.left - 8, y: y(v) + 4, 'text-anchor': 'end' }, axisFmt(v)));
    }
    // The days of a month still to come
    const lastIdx = bs.findIndex((b) => b.start > period.dataEnd);
    if (lastIdx > 0) svg.append(s('rect', { class: 'future', x: g.left + lastIdx * g.pitch, y: top, width: W - g.right - (g.left + lastIdx * g.pitch), height: plotH, rx: 4 }));

    bs.forEach((b, i) => {
      const cx = g.left + g.pitch * (i + 0.5);
      let acc = 0;
      for (const f of visible) {
        const v = b.byFamily[f.id] || 0;
        if (v <= 0) continue;
        const y0 = y(acc); const y1 = y(acc + v);
        svg.append(s('rect', { class: 'bar', x: cx - barW / 2, y: y1, width: barW, height: Math.max(0.75, y0 - y1), fill: famColor(f.id), stroke: 'var(--surface)', 'stroke-width': 0.75 }));
        acc += v;
      }
      const isNow = i === nowIdx;
      const nearNow = nowIdx >= 0 && !isNow && Math.abs(i - nowIdx) < every;
      if (isNow || (i % every === 0 && !nearNow)) {
        svg.append(s('text', { class: `axis${isNow ? ' strong' : ''}`, x: cx, y: H - 8, 'text-anchor': 'middle' }, bucketLabel(b, period, i)));
      }
      const label = `${bucketTitle(b, period)}: ${C.fmt.compact(b.total)} tokens`;
      const hit = s('rect', { class: 'hit', x: g.left + g.pitch * i, y: top, width: g.pitch, height: plotH, tabindex: 0, role: 'img', 'aria-label': label });
      const bucketPerKwh = C.perKwh(b.total, b.kwh);
      const show = (evt) => {
        const rows = fams.filter((f) => b.byFamily[f.id] > 0).sort((a, z) => b.byFamily[z.id] - b.byFamily[a.id]);
        tip.show([h('b', { text: bucketTitle(b, period) }),
          rows.length ? rows.map((f) => h('div', { class: 'row' }, h('span', {}, h('i', { class: 'dot', style: `background:${famColor(f.id)}` }), f.label), h('span', { class: 'num', text: C.fmt.compact(b.byFamily[f.id]) }))) : h('div', { class: 'row', text: 'No tokens' }),
          rows.length > 1 ? h('div', { class: 'row total' }, h('span', { text: 'Total' }), h('span', { class: 'num', text: C.fmt.compact(b.total) })) : null,
          b.kwh > 0 ? h('div', { class: 'row' }, h('span', { text: 'Energy' }), h('span', { class: 'num', text: `${C.fmt.kwh(b.kwh)} kWh` })) : null,
          bucketPerKwh != null ? h('div', { class: 'row' }, h('span', { text: 'Tokens per kWh' }), h('span', { class: 'num', text: C.fmt.compact(bucketPerKwh) })) : null], evt, hit);
      };
      hit.addEventListener('pointerenter', show); hit.addEventListener('pointermove', show); hit.addEventListener('focus', show);
      hit.addEventListener('pointerleave', () => tip.hide()); hit.addEventListener('blur', () => tip.hide());
      svg.append(hit);
    });
    put(host, svg);
  }

  function drawEnergy(host, bs, c) {
    const { period } = c;
    const W = widthOf(host);
    const mobile = W < 520;
    const H = 84; const top = 6; const bottom = 6;
    const g = geometry(W, bs.length, mobile);
    const plotH = H - top - bottom;
    const max = Math.max(...bs.map((b) => b.kwh));
    const scale = C.niceScale(max);
    const barW = Math.max(2, Math.min(40, g.pitch * (period.granularity === 'day' ? 0.72 : 0.6)));
    const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `Energy per ${period.granularity}, kWh` });
    svg.append(s('line', { class: 'grid', x1: g.left, x2: W - g.right, y1: top + plotH, y2: top + plotH }),
      s('text', { class: 'axis', x: g.left - 8, y: top + 9, 'text-anchor': 'end' }, axisFmt(scale.max)),
      s('text', { class: 'axis', x: g.left - 8, y: top + plotH, 'text-anchor': 'end' }, '0'));
    bs.forEach((b, i) => {
      if (b.kwh <= 0) return;
      const hgt = Math.max(1.5, (b.kwh / scale.max) * plotH);
      svg.append(s('rect', { class: 'kwh', x: g.left + g.pitch * (i + 0.5) - barW / 2, y: top + plotH - hgt, width: barW, height: hgt, rx: 1.5 },
        s('title', {}, `${bucketTitle(b, period)}: ${C.fmt.kwh(b.kwh)} kWh`)));
    });
    put(host, svg);
  }

  // ---- models -------------------------------------------------------------------------------
  function renderModels(c, rebuildHead = false) {
    const { period, range, cost, pricing } = c;
    if (rebuildHead || !el.modelsHead.childNodes.length) {
      const select = h('select', { id: 'pricing', 'aria-label': 'Hosted model to price against', 'data-fk': 'pricing',
        onchange: (e) => { state.pricingId = e.target.value; update(['summary', 'efficiency', 'models']); } },
      data.pricing.map((p) => h('option', { value: p.id, selected: p.id === state.pricingId, text: p.label })));
      const hitLabel = h('output', { class: 'num', id: 'hit-label', text: `${Math.round(state.cacheHit * 100)}%` });
      const range_ = h('input', { type: 'range', min: 0, max: 99, step: 1, value: Math.round(state.cacheHit * 100), 'aria-label': 'Cache hit share', 'data-fk': 'hit',
        oninput: (e) => { state.cacheHit = Number(e.target.value) / 100; hitLabel.textContent = `${e.target.value}%`; update(['summary', 'efficiency', 'models-body']); } });
      put(el.modelsHead, 
        h('div', {}, h('h2', { id: 'models-h', text: 'Models' }), h('p', { class: 'sub', id: 'models-sub' })),
        h('div', { class: 'pricing' }, h('label', {}, 'Cloud equivalent priced as', select), h('label', {}, 'with', range_, hitLabel, 'cached input')));
    }
    const { families, idle } = C.modelBreakdown(data, range, pricing, state.cacheHit);
    document.getElementById('models-sub').textContent = c.hasTraffic
      ? `${families.length} ${families.length === 1 ? 'family' : 'families'} served tokens ${period.phrase}`
      : `Nothing served ${period.phrase}`;

    if (!families.length) {
      put(el.table, h('div', { class: 'empty' }, h('strong', { text: 'No models served tokens' }), h('span', { text: `${period.phrase}.` })));
    } else {
      const totalGen = range.gen || 1;
      const rows = [];
      for (const f of families) {
        const open = state.expanded.has(f.id);
        const multi = f.variants.length > 1;
        const name = multi
          ? h('button', { class: 'expander', type: 'button', 'aria-expanded': String(open), 'data-fk': `fam-${f.id}`,
            onclick: () => { open ? state.expanded.delete(f.id) : state.expanded.add(f.id); update(['models-body']); } },
          chevron(), h('i', { class: 'dot', style: `background:${famColor(f.id)};width:10px;height:10px;border-radius:3px` }), f.label, h('span', { class: 'builds', text: `${f.variants.length} builds` }))
          : h('span', { class: 'name' }, h('i', { class: 'spacer' }), h('i', { class: 'dot', style: `background:${famColor(f.id)}` }), f.label,
            f.id === 'historical' ? null : h('span', { class: 'builds mono', text: f.variants[0].variant }));
        rows.push(h('tr', { class: 'family' },
          h('td', {}, name),
          h('td', { class: 'col-share' }, h('span', { class: 'share' }, h('span', { class: 'track' }, h('span', { class: 'fill', style: `display:block;width:${(f.gen / totalGen) * 100}%;background:${famColor(f.id)}` })), h('span', { class: 'pct', text: `${Math.round((f.gen / totalGen) * 100)}%` }))),
          h('td', { text: C.fmt.compact(f.gen) }), h('td', { class: 'col-prompt', text: C.fmt.compact(f.prompt) }), h('td', { class: 'col-req', text: C.fmt.compact(f.req) }), h('td', { text: C.fmt.usd(f.cost) })));
        if (multi && open) {
          for (const v of f.variants) {
            rows.push(h('tr', { class: 'variant' },
              h('td', {}, h('span', { class: 'mono', text: v.variant }), h('span', { class: 'tag', text: v.engine })),
              h('td', { class: 'col-share' }), h('td', { text: C.fmt.compact(v.gen) }), h('td', { class: 'col-prompt', text: C.fmt.compact(v.prompt) }),
              h('td', { class: 'col-req', text: C.fmt.compact(v.req) }), h('td', { text: C.fmt.usd(v.cost) })));
          }
        }
      }
      put(el.table, h('table', {},
        h('thead', {}, h('tr', {}, h('th', { scope: 'col', text: 'Model family' }), h('th', { scope: 'col', class: 'col-share', text: 'Share of output' }), h('th', { scope: 'col', text: 'Generated' }),
          h('th', { scope: 'col', class: 'col-prompt', text: 'Prompt' }), h('th', { scope: 'col', class: 'col-req', text: 'Requests' }), h('th', { scope: 'col' }, h('span', { class: 'hide-sm', text: 'Cloud equivalent' }), h('span', { class: 'show-sm', text: 'Cloud-eq.' })))),
        h('tbody', {}, rows),
        h('tfoot', {}, h('tr', {}, h('td', { text: 'Total' }), h('td', { class: 'col-share' }), h('td', { text: C.fmt.compact(range.gen) }), h('td', { class: 'col-prompt', text: C.fmt.compact(range.prompt) }),
          h('td', { class: 'col-req', text: C.fmt.compact(range.req) }), h('td', { text: C.fmt.usd(cost.total) })))));
    }

    if (idle.length) {
      const sorted = idle.slice().sort((a, z) => (z.lastDay > a.lastDay ? 1 : -1));
      put(el.idle, 
        h('button', { type: 'button', 'aria-expanded': String(state.showIdle), 'data-fk': 'idle', onclick: () => { state.showIdle = !state.showIdle; update(['models-body']); },
          text: `${state.showIdle ? 'Hide' : 'Show'} ${idle.length} ${idle.length === 1 ? 'build' : 'builds'} with no traffic ${period.phrase}` }),
        state.showIdle ? h('ul', {}, sorted.map((m) => h('li', {}, m.name, h('span', { text: `last used ${C.shortDay(m.lastDay)} ${m.lastDay.slice(0, 4)}` })))) : null);
    } else put(el.idle, );
  }

  // ---- right now ---------------------------------------------------------------------------------
  // A narrow chart is not a phone: half-width cards on a desktop are under 520 px too, and must keep their height.
  const onPhone = () => window.matchMedia('(max-width: 620px)').matches;

  function lineChart(host, opts) {
    const W = widthOf(host);
    const mobile = W < 520;
    const xLabels = opts.xLabels !== false; const H = opts.height ? (onPhone() ? Math.min(opts.height, 200) : opts.height) : (mobile ? 170 : 190); const top = 10; const bottom = xLabels ? 26 : 8;
    const left = mobile ? 36 : 44; const right = 8;
    const plotW = W - left - right; const plotH = H - top - bottom;
    const { from, to } = opts;
    const x = (t) => left + ((t - from) / (to - from)) * plotW;
    const all = opts.series.flatMap((sr) => sr.points.map((p) => p[1]));
    if (!all.length) {
      put(host, h('div', { class: 'empty', style: 'padding:36px 12px' }, h('span', { text: opts.empty })));
      return;
    }
    const scale = C.niceScale(Math.max(...all));
    const y = (v) => top + plotH - (v / scale.max) * plotH;
    const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': opts.label });
    for (let i = 0; i <= scale.n; i++) {
      const v = scale.step * i;
      svg.append(s('line', { class: 'grid', x1: left, x2: W - right, y1: y(v), y2: y(v) }), s('text', { class: 'axis', x: left - 8, y: y(v) + 4, 'text-anchor': 'end' }, axisFmt(v)));
    }
    // Say so when the window starts empty (the machine was off), instead of leaving a blank stretch that reads as zero.
    const firstTs = Math.min(...opts.series.flatMap((sr) => sr.points.map((p) => p[0])));
    if (firstTs - from > 2 * 3600) {
      const x1 = x(firstTs) - 6;
      svg.append(s('rect', { class: 'future', x: left, y: top, width: Math.max(0, x1 - left), height: plotH, rx: 4 }));
      if (x1 - left > 90) svg.append(s('text', { class: 'axis', x: (left + x1) / 2, y: top + plotH / 2 + 4, 'text-anchor': 'middle' }, `no data before ${new Date(firstTs * 1000).toTimeString().slice(0, 5)}`));
    }
    for (let t = Math.ceil(from / 21600) * 21600; xLabels && t <= to; t += 21600) {
      const d = new Date(t * 1000);
      svg.append(s('text', { class: 'axis', x: x(t), y: H - 8, 'text-anchor': 'middle' }, `${String(d.getHours()).padStart(2, '0')}:00`));
    }
    for (const sr of opts.series) {
      let seg = [];
      const flush = () => { if (seg.length > 1) svg.append(s('polyline', { class: 'line', stroke: sr.color, points: seg.map((p) => `${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join(' ') })); seg = []; };
      for (const p of sr.points) {
        if (seg.length && p[0] - seg[seg.length - 1][0] > opts.gap) flush();
        seg.push(p);
      }
      flush();
      for (const p of sr.points) svg.append(s('circle', { cx: x(p[0]).toFixed(1), cy: y(p[1]).toFixed(1), r: 2.4, fill: sr.color }, s('title', {}, `${new Date(p[0] * 1000).toTimeString().slice(0, 5)} · ${sr.name}: ${opts.valueFmt(p[1])}`)));
    }
    put(host, svg);
  }

  function renderNow(c) {
    const r = data.recent;
    const gen = h('div', { class: 'chart' }); const pre = h('div', { class: 'chart' }); const watts = h('div', { class: 'chart' });
    const lastW = r.watts.length ? r.watts[r.watts.length - 1] : null;
    const age = lastW ? Math.floor(Date.now() / 1000) - lastW[0] : null;
    const rate = (v) => (v >= 1000 ? C.fmt.compact(v) : v >= 10 ? String(Math.round(v)) : v.toFixed(1));
    const peak = (i) => r.tp.reduce((m, p) => Math.max(m, p[i]), 0);
    const peakNote = (i) => (r.tp.length ? `peak ${rate(peak(i))} tok/s` : 'tokens/s');
    // Decode and prefill differ by orders of magnitude, so each gets its own chart and its own scale:
    // on one shared axis the generation line is flat against the floor.
    put(el.now,
      h('div', { class: 'head' }, h('div', {}, h('h2', { id: 'now-h', text: 'Last 24 hours' }), h('p', { class: 'sub', text: 'Live view, independent of the period above · interval averages, idle time included' }))),
      h('div', { class: 'pair' },
        h('div', { class: 'panel chart-card' },
          h('div', { class: 'mini-head' }, h('h3', {}, h('i', { class: 'key-dot', style: 'background:var(--f1)' }), 'Generation (decode)'), h('span', { class: 'unit num', text: peakNote(2) })), gen,
          h('div', { class: 'mini-head sep' }, h('h3', {}, h('i', { class: 'key-dot', style: 'background:var(--f0)' }), 'Prompt processing (prefill)'), h('span', { class: 'unit num', text: peakNote(1) })), pre),
        h('div', { class: 'panel chart-card' },
          h('div', { class: 'mini-head' }, h('h3', { text: 'Power draw · 15-min average' }), h('span', { class: 'unit num', text: lastW ? `${Math.round(lastW[2])} W at last reading, ${C.fmt.ago(age)}` : 'watts' })), watts)));
    redraws.now = () => {
      const common = { from: r.from, to: r.to, gap: 1800, empty: 'No traffic recorded in the last 24 hours.', valueFmt: (v) => `${rate(v)} tok/s` };
      lineChart(gen, { ...common, height: 140, xLabels: false, label: 'Generation throughput, last 24 hours',
        series: [{ name: 'generation', color: 'var(--f1)', points: r.tp.map((p) => [p[0], p[2]]) }] });
      lineChart(pre, { ...common, height: 136, label: 'Prompt processing throughput, last 24 hours',
        series: [{ name: 'prompt', color: 'var(--f0)', points: r.tp.map((p) => [p[0], p[1]]) }] });
      lineChart(watts, { from: r.from, to: r.to, gap: 1200, height: 306, label: 'Wall-socket power draw, last 24 hours', empty: 'No power samples in the last 24 hours.',
        valueFmt: (v) => `${Math.round(v)} W`,
        series: [{ name: 'average', color: 'var(--f2)', points: r.watts.map((p) => [p[0], p[1], p[3]]).filter((p) => p[2] <= 1200).map((p) => [p[0], p[1]]) }] });
    };
    redraws.now();
  }

  // ---- calendar -----------------------------------------------------------------------------------
  function renderYear(c) {
    const host = h('div', { class: 'cal' });
    put(el.year, 
      h('div', { class: 'head' }, h('div', {}, h('h2', { id: 'year-h', text: 'A year of activity' }), h('p', { class: 'sub', text: 'Tokens generated per day · select a day to open its month' }))),
      h('div', { class: 'panel' }, host));
    const cells = C.calendarCells(data, c.today);
    redraws.year = () => {
      const W = widthOf(host) - 36;
      const mobile = W < 520;
      const left = mobile ? 0 : 30; const gap = 3;
      const weeks = mobile ? Math.min(53, Math.floor((W - left) / 15)) : 53; // a phone shows the latest weeks at a tappable size
      const firstWeek = 53 - weeks;
      const cell = Math.max(5, Math.min(18, (W - left) / weeks - gap));
      const step = cell + gap;
      const top = 20;
      const svg = s('svg', { viewBox: `0 0 ${left + weeks * step} ${top + 7 * step}`, role: 'img', 'aria-label': 'Daily generated tokens over the last year' });
      if (!mobile) [['Mon', 1], ['Wed', 3], ['Fri', 5]].forEach(([n, d]) => svg.append(s('text', { class: 'axis', x: 0, y: top + d * step + cell - 2 }, n)));
      let lastMonth = '';
      for (const cl of cells) {
        if (cl.level < 0 || cl.week < firstWeek) continue;
        const col = cl.week - firstWeek;
        if (cl.dow === 0) {
          const m = cl.d.slice(0, 7);
          if (m !== lastMonth && (lastMonth === '' || cl.d.slice(8, 10) <= '07') && left + col * step < left + weeks * step - 22) { svg.append(s('text', { class: 'axis', x: left + col * step, y: 12 }, C.monthName(m, true))); lastMonth = m; }
        }
        const inPeriod = c.period.kind === 'all' || (cl.d >= c.period.start && cl.d <= c.period.end);
        svg.append(s('rect', { class: `cell lv${cl.level}`, x: left + col * step, y: top + cl.dow * step, width: cell, height: cell, rx: 3, opacity: inPeriod ? 1 : 0.4, onclick: () => go(C.monthOf(cl.d)) },
          s('title', {}, `${C.weekday(cl.d)} ${C.shortDay(cl.d)} ${cl.d.slice(0, 4)}: ${cl.gen ? `${C.fmt.compact(cl.gen)} tokens` : 'no tokens'}`)));
      }
      put(host, svg, h('div', { class: 'cal-legend' }, h('span', { text: 'Dimmed days are outside the period shown above.' }),
        h('span', { class: 'scale' }, 'Less', [0, 1, 2, 3, 4].map((n) => h('i', { class: `lv${n}` })), 'More')));
    };
    redraws.year();
  }

  // ---- orchestration ---------------------------------------------------------------------------------
  const redraws = {};
  let shellReady = false;

  function update(parts) {
    const fk = document.activeElement && document.activeElement.getAttribute && document.activeElement.getAttribute('data-fk');
    const c = context();
    const all = !parts;
    const want = (p) => all || parts.includes(p);
    if (!shellReady) { buildShell(); shellReady = true; }
    if (want('top')) renderTop(c);
    if (want('summary')) renderSummary(c);
    if (all) renderPriceSafely();
    if (want('activity')) renderActivity(c);
    if (want('efficiency')) renderEfficiency(c);
    if (want('models') || want('models-body')) renderModels(c, all || parts.includes('models-head'));
    if (all) { renderNow(c); renderYear(c); }
    if (fk) {
      const target = document.querySelector(`[data-fk="${CSS.escape(fk)}"]`);
      if (target && target !== document.activeElement) target.focus({ preventScroll: true });
    }
  }

  let raf = 0;
  window.addEventListener('resize', () => {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => Object.values(redraws).forEach((fn) => fn()));
  });
  window.addEventListener('hashchange', () => { update(); window.scrollTo({ top: 0 }); });
  // The price section is about now: move it with the clock between page rebuilds.
  setInterval(renderPriceSafely, 60000);
  update();
})();
