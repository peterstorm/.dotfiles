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
    const since = data.energy.since;
    const tracked = since != null && since <= period.dataEnd;
    const coveredFrom = tracked ? (since > period.start ? since : period.start) : null;
    const coveredDays = tracked ? C.daysBetween(coveredFrom, period.dataEnd) + 1 : 0;
    const coveredGen = tracked ? C.sumRange(data, coveredFrom, period.dataEnd).gen : 0;
    return { today, period, range, prev, pricing, cost, kwh, since, tracked, coveredDays, coveredGen,
      hasTraffic: range.gen + range.prompt + range.req > 0 };
  }

  // ---- shell -----------------------------------------------------------------------
  const el = {};
  function buildShell() {
    el.top = h('header', { class: 'top' });
    el.summary = h('section', { id: 'summary', 'aria-label': 'Summary' });
    el.activity = h('section', { id: 'activity', 'aria-labelledby': 'activity-h' });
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
      h('p', {}, h('b', { text: 'Cloud equivalent ' }), 'prices the same tokens at a hosted API’s list price (', data.pricingSource, ', ', data.pricingAsOf, '), with the cache-hit share you choose. It is a what-if, not a bill.'),
      h('p', {}, h('b', { text: 'Tokens per kWh ' }), 'divides generated tokens by wall-socket energy over the days power was tracked, idle time included.'),
      h('p', { text: `Ledger rebuilt ${new Date(data.generatedTs * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}; it refreshes every 15 minutes.` }));
    put(app, el.top, h('main', {}, el.summary, el.activity, el.models, el.now, el.year, about));
  }

  // ---- top bar ---------------------------------------------------------------------
  const go = (spec) => { location.hash = spec; };

  function renderTop(c) {
    const { period, today } = c;
    const thisMonth = C.monthOf(today);
    const presets = [
      ['This month', thisMonth], ['Last month', C.addMonths(thisMonth, -1)], ['30 days', '30d'], ['This year', today.slice(0, 4)], ['All time', 'all'],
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
          presets.map(([label, spec]) => h('button', { type: 'button', 'aria-pressed': String(period.spec === spec), 'data-fk': `p-${spec}`, onclick: () => go(spec), text: label }))))));
    document.title = `${period.label} · Local inference`;
  }

  // ---- summary ---------------------------------------------------------------------
  const delta = (cur, prev, label) => {
    const v = prev ? C.change(cur, prev) : null;
    if (v == null) return null;
    return h('span', {}, h('span', { class: `delta ${v >= 0 ? 'up' : 'down'}`, text: C.fmt.percent(v) }), ` vs ${label}`);
  };

  function renderSummary(c) {
    const { period, range, prev, cost, kwh, pricing, tariff = data.tariff } = c;
    const vs = period.prev ? period.prev.label : '';
    const energyKnown = c.tracked && kwh > 0;
    const perKwh = c.tracked && c.coveredDays >= 2 && kwh > 0 ? C.perKwh(c.coveredGen, kwh) : null;
    const metric = (label, value, unit, note, empty) => h('div', { class: `metric${empty ? ' na' : ''}` },
      h('dt', { text: label }), h('dd', {}, h('span', { class: 'value' }, value, unit ? h('small', { text: ` ${unit}` }) : null), h('span', { class: 'note' }, note)));
    put(el.summary, h('dl', { class: 'metrics' },
      metric('Generated', C.fmt.compact(range.gen), 'tokens', delta(range.gen, prev && prev.gen, vs) || (period.kind === 'all' ? 'output tokens' : ' ')),
      metric('Prompt', C.fmt.compact(range.prompt), 'tokens', delta(range.prompt, prev && prev.prompt, vs) || (period.kind === 'all' ? 'input tokens' : ' ')),
      metric('Requests', C.fmt.compact(range.req), '', delta(range.req, prev && prev.req, vs) || (period.kind === 'all' ? 'completed' : ' ')),
      energyKnown
        ? metric('Energy', C.fmt.kwh(kwh), 'kWh', `≈ ${C.fmt.usd(kwh * tariff)} at $${tariff.toFixed(2)}/kWh`)
        : metric('Energy', '—', '', c.since ? (c.tracked ? 'no energy recorded' : `tracking began ${C.shortDay(c.since)}`) : 'power tracking not started', true),
      perKwh != null
        ? metric('Tokens per kWh', C.fmt.compact(perKwh), '', c.since > period.start ? `since ${C.shortDay(c.since)}` : 'generated, wall-socket')
        : metric('Tokens per kWh', '—', '', c.tracked ? 'needs 2 days of power data' : 'needs power data', true),
      metric('Cloud equivalent', C.fmt.usd(cost.total), '', `${pricing.label.split(' · ')[0]}, ${Math.round(state.cacheHit * 100)}% cached`, !c.hasTraffic)));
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
      showEnergy ? null : h('span', { text: c.since ? `No energy recorded for this period · power tracking began ${C.shortDay(c.since)}` : 'Power tracking has not started' })));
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
      const show = (evt) => {
        const rows = fams.filter((f) => b.byFamily[f.id] > 0).sort((a, z) => b.byFamily[z.id] - b.byFamily[a.id]);
        tip.show([h('b', { text: bucketTitle(b, period) }),
          rows.length ? rows.map((f) => h('div', { class: 'row' }, h('span', {}, h('i', { class: 'dot', style: `background:${famColor(f.id)}` }), f.label), h('span', { class: 'num', text: C.fmt.compact(b.byFamily[f.id]) }))) : h('div', { class: 'row', text: 'No tokens' }),
          rows.length > 1 ? h('div', { class: 'row total' }, h('span', { text: 'Total' }), h('span', { class: 'num', text: C.fmt.compact(b.total) })) : null,
          b.kwh > 0 ? h('div', { class: 'row' }, h('span', { text: 'Energy' }), h('span', { class: 'num', text: `${C.fmt.kwh(b.kwh)} kWh` })) : null], evt, hit);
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
        onchange: (e) => { state.pricingId = e.target.value; update(['summary', 'models']); } },
      data.pricing.map((p) => h('option', { value: p.id, selected: p.id === state.pricingId, text: p.label })));
      const hitLabel = h('output', { class: 'num', id: 'hit-label', text: `${Math.round(state.cacheHit * 100)}%` });
      const range_ = h('input', { type: 'range', min: 0, max: 99, step: 1, value: Math.round(state.cacheHit * 100), 'aria-label': 'Cache hit share', 'data-fk': 'hit',
        oninput: (e) => { state.cacheHit = Number(e.target.value) / 100; hitLabel.textContent = `${e.target.value}%`; update(['summary', 'models-body']); } });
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
  function lineChart(host, opts) {
    const W = widthOf(host);
    const mobile = W < 520;
    const xLabels = opts.xLabels !== false; const H = opts.height ? (mobile ? Math.min(opts.height, 200) : opts.height) : (mobile ? 170 : 190); const top = 10; const bottom = xLabels ? 26 : 8;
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
          h('div', { class: 'mini-head' }, h('h3', { text: 'Power draw' }), h('span', { class: 'unit num', text: lastW ? `${Math.round(lastW[2])} W now · ${C.fmt.ago(age)}` : 'watts' })), watts)));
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
        h('span', { class: 'scale' }, 'Less', [0, 1, 2, 3, 4].map((n) => h('i', { style: `background:${n === 0 ? 'var(--sunken)' : `color-mix(in oklch, var(--accent) ${[0, 22, 42, 68, 100][n]}%, var(--sunken))`}` })), 'More')));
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
    if (want('activity')) renderActivity(c);
    if (want('models') || want('models-body')) renderModels(c, all);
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
  update();
})();
