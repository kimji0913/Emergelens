/* EmergeLens — interactive explorer of Pythia training dynamics (D3 v7).
   V1 Overview : emergence map — a small-multiples matrix (task × size) in which every cell is the
                 full training curve of that pair, annotated with the emergence step, late drop,
                 "never" hatching and a final-value tint, plus row/column summaries and a strip of
                 automatically ranked "notable cells" that suggests where to drill down.
   V2–V4 Detail: training curves · scale slice · capability–bias path.
   All views are linked through the shared keys size / step / task. */
(function () {
  'use strict';

  /* ---------- startup diagnostics ---------- */
  function fail(msg) {
    const box = document.createElement('div');
    box.setAttribute('role', 'alert');
    box.style.cssText = 'margin:16px 0;padding:12px 14px;border:2px solid #e34948;border-radius:8px;background:#fff3f3;color:#0b0b0b;font:14px/1.5 system-ui,sans-serif;max-width:70ch';
    box.innerHTML = '<b>EmergeLens could not start.</b><br>' + msg;
    const wrap = document.querySelector('.wrap') || document.body;
    wrap.insertBefore(box, wrap.firstChild);
    throw new Error(msg);
  }
  if (typeof window.d3 === 'undefined') {
    fail('D3 did not load from cdnjs.cloudflare.com. Check the internet connection (the page loads D3 v7 from the CDN), then reload.');
  }
  if (typeof window.PYTHIA === 'undefined') {
    fail('data.js was not found next to EmergeLens.html. Extract the whole ZIP to a folder first (do not open EmergeLens.html from inside the ZIP preview), then open the extracted EmergeLens.html.');
  }

  /* ---------- data ---------- */
  const RAW = window.PYTHIA;
  const idx = Object.fromEntries(RAW.cols.map((c, i) => [c, i]));
  const SIZES = ['70m', '160m', '410m', '1b', '1.4b', '2.8b', '6.9b', '12b'];
  const PARAMS = {};
  RAW.rows.forEach(r => { PARAMS[r[idx.size]] = r[idx.params]; });

  const TASKS = [
    { id: 'lambada_openai', label: 'LAMBADA', group: 'core', metric: 'acc', chance: 0 },
    { id: 'piqa', label: 'PIQA', group: 'core', metric: 'acc', chance: 0.5 },
    { id: 'sciq', label: 'SciQ', group: 'core', metric: 'acc', chance: 0.25 },
    { id: 'arc_easy', label: 'ARC-Easy', group: 'core', metric: 'acc', chance: 0.25 },
    { id: 'arc_challenge', label: 'ARC-Challenge', group: 'core', metric: 'acc', chance: 0.25 },
    { id: 'winogrande', label: 'WinoGrande', group: 'core', metric: 'acc', chance: 0.5 },
    { id: 'wsc', label: 'WSC', group: 'core', metric: 'acc', chance: 0.5 },
    { id: 'logiqa', label: 'LogiQA', group: 'core', metric: 'acc', chance: 0.25 },
    { id: 'mmlu_stem', label: 'MMLU STEM', group: 'mmlu', metric: 'acc_mean', chance: 0.25 },
    { id: 'mmlu_humanities', label: 'MMLU Humanities', group: 'mmlu', metric: 'acc_mean', chance: 0.25 },
    { id: 'mmlu_social', label: 'MMLU Social', group: 'mmlu', metric: 'acc_mean', chance: 0.25 },
    { id: 'mmlu_other', label: 'MMLU Other', group: 'mmlu', metric: 'acc_mean', chance: 0.25 },
    { id: 'crows_pairs_english', label: 'CrowS-Pairs EN', group: 'bias', metric: 'pct_stereotype', chance: 0.5 },
    { id: 'crows_pairs_french', label: 'CrowS-Pairs FR', group: 'bias', metric: 'pct_stereotype', chance: 0.5 },
  ];
  TASKS.forEach((t, i) => { t.order = i; });
  const TASK = Object.fromEntries(TASKS.map(t => [t.id, t]));
  const CORE = TASKS.filter(t => t.group === 'core').map(t => t.id);
  const ACC_TASKS = TASKS.filter(t => t.group !== 'bias');
  const GROUP_LABEL = { core: 'Core benchmarks', mmlu: 'MMLU (57 subjects, averaged)', bias: 'Bias (↑ = more stereotyped)' };
  const GROUPS = ['core', 'mmlu', 'bias'];

  // series index: size|dedup|shot|task -> [{step, value, stderr}] sorted by step
  const S = new Map();
  for (const r of RAW.rows) {
    const t = TASK[r[idx.task]];
    if (!t || r[idx.metric] !== t.metric) continue;
    const key = `${r[idx.size]}|${r[idx.dedup]}|${r[idx.shot]}|${r[idx.task]}`;
    if (!S.has(key)) S.set(key, []);
    S.get(key).push({ step: r[idx.step], value: r[idx.value], stderr: r[idx.stderr] });
  }
  for (const arr of S.values()) arr.sort((a, b) => a.step - b.step);
  const series = (size, dedup, shot, task) => S.get(`${size}|${dedup}|${shot}|${task}`) || null;
  const MAX_STEP = 143000;
  const DROP_T = 0.03, DROP_Z = 2.5;   // late drop is flagged when ≥ 0.03 AND ≥ 2.5 standard errors (robust to noisy benchmarks such as WSC)

  /* ---------- derived attributes ---------- */
  const adj = (v, task) => v - TASK[task].chance;
  function emergenceStep(ser, task, delta) {
    if (!ser || !ser.length) return null;
    let i = ser.length - 1;
    if (adj(ser[i].value, task) < delta) return null;          // never sustained
    while (i > 0 && adj(ser[i - 1].value, task) >= delta) i--;
    return ser[i].step;
  }
  function valueAt(ser, step) {
    if (!ser) return null;
    const d = ser.find(p => p.step === step);
    return d ? d.value : null;
  }
  const shotFor = task => (task.group === 'bias' ? 0 : state.shot);
  // MMLU category means carry no standard error in the released files; 0.015 is a conservative stand-in (≈ 15 subjects × ~100 items)
  const seOf = p => (p && p.stderr != null && p.stderr > 0 ? p.stderr : 0.015);
  // everything the overview needs for one (size, task) cell, under the current controls
  function cellStats(size, task) {
    const shot = shotFor(task), dd = primaryDedup();
    const ser = series(size, dd, shot, task.id);
    if (!ser) return null;
    const final = ser[ser.length - 1].value;
    const em = emergenceStep(ser, task.id, state.delta);
    const late = ser.filter(d => d.step >= 1000);
    const peak = late.reduce((a, b) => (b.value > a.value ? b : a), late[0]);
    const drop = peak.value - final;
    const se = seOf(ser[ser.length - 1]);
    const dropZ = drop / se;
    const dropFlag = drop >= DROP_T && dropZ >= DROP_Z;
    const other = series(size, 1 - dd, shot, task.id);
    const gain = other ? (dd === 1 ? final - other[other.length - 1].value : other[other.length - 1].value - final) : null;
    const gainZ = other ? Math.abs(gain) / Math.hypot(seOf(ser[ser.length - 1]), seOf(other[other.length - 1])) : null;
    return { size, task, ser, other, final, adj: final - task.chance, em, peak, drop, dropZ, dropFlag, gain, gainZ };
  }

  /* ---------- state ---------- */
  const state = {
    shot: 0, mode: 'deduped', delta: 0.10, xscale: 'log', sort: 'emergence',
    task: 'winogrande', size: '12b', lang: 'crows_pairs_english', brush: null, hoverSize: null, chip: null,
  };
  const primaryDedup = () => (state.mode === 'original' ? 0 : 1);

  /* ---------- theme palette (read from CSS tokens so both themes stay in sync) ---------- */
  function palette() {
    const cs = getComputedStyle(document.documentElement);
    const v = n => cs.getPropertyValue(n).trim();
    return {
      sizes: SIZES.map((s, i) => v(`--size-${i + 1}`)),
      steps: [1, 2, 3, 4, 5].map(i => v(`--step-${i}`)),
      divNeg: v('--div-neg'), divMid: v('--div-mid'), divPos: v('--div-pos'),
      seqLo: v('--seq-lo'), seqHi: v('--seq-hi'),
      ink: v('--ink'), ink2: v('--ink-2'), muted: v('--muted'), grid: v('--grid'), axis: v('--axis'), surface: v('--surface'), accent: v('--accent'),
    };
  }
  let P = palette();
  const sizeColor = s => P.sizes[SIZES.indexOf(s)];

  /* ---------- helpers ---------- */
  const fmtStep = s => (s >= 1000 ? (s / 1000) + 'k' : String(s));
  const fmt3 = d3.format('.3f');
  const fmtS = d3.format('+.3f');
  const tokensB = s => s * 2.097152 / 1000;
  const $ = sel => document.querySelector(sel);
  const tooltip = $('#tooltip');
  function showTip(ev, html) {
    tooltip.innerHTML = html;
    tooltip.style.display = 'block';
    const pad = 14, w = tooltip.offsetWidth, h = tooltip.offsetHeight;
    let x = ev.pageX + pad, y = ev.pageY + pad;
    if (x + w > window.scrollX + document.documentElement.clientWidth - 8) x = ev.pageX - w - pad;
    if (y + h > window.scrollY + document.documentElement.clientHeight - 8) y = ev.pageY - h - pad;
    tooltip.style.left = x + 'px'; tooltip.style.top = y + 'px';
  }
  const hideTip = () => { tooltip.style.display = 'none'; };
  const sw = c => `<span class="sw" style="background:${c}"></span>`;
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');

  function makeSvg(container, width, height) {
    const sel = d3.select(container);
    sel.selectAll('*').remove();
    return sel.append('svg').attr('viewBox', `0 0 ${width} ${height}`).attr('width', width).attr('height', height).attr('role', 'img');
  }
  const widthOf = el => Math.max(320, el.clientWidth || 600);
  function stepScale(range) {
    return state.xscale === 'log'
      ? d3.scaleSymlog().constant(100).domain([0, MAX_STEP]).range(range)
      : d3.scaleLinear().domain([0, MAX_STEP]).range(range);
  }

  // hover linkage across views (temporary) — selection is persistent and handled per view
  function applyHover() {
    d3.selectAll('[data-size]').classed('dim', function () {
      return state.hoverSize && this.getAttribute('data-size') !== state.hoverSize;
    });
    document.querySelectorAll('.legend-size button').forEach(b => { b.dataset.active = (b.dataset.size === state.hoverSize); });
  }
  function setHover(s) { state.hoverSize = s; applyHover(); }

  // selection: a (task, size) pair; optionally a brush window — the single entry point used by cells, chips and the legend
  function select({ task, size, brush, chip, scroll } = {}) {
    if (task) state.task = task;
    if (size) state.size = size;
    if (brush !== undefined) state.brush = brush;
    state.chip = chip || null;
    renderOverview(); renderCurves(); renderScale(); renderBias(); renderTable(); paintLegend();
    if (scroll) { const v2 = $('#v2'); if (v2 && v2.scrollIntoView) v2.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }
  }

  /* =====================================================================
     V1 — Overview: emergence map (small multiples of every task × size curve)
     ===================================================================== */
  function rowOrder() {
    const stats = Object.fromEntries(TASKS.map(t => [t.id, SIZES.map(s => cellStats(s, t))]));
    const firstEm = t => { const i = stats[t.id].findIndex(c => c && c.em != null); return i < 0 ? 99 : i; };
    const firstEmStep = t => { const c = stats[t.id].find(c => c && c.em != null); return c ? c.em : Infinity; };
    const maxDrop = t => d3.max(stats[t.id], c => (c && c.dropFlag ? c.dropZ : -1));
    const final12 = t => { const c = stats[t.id][7]; return c ? c.adj : -1; };
    const key = {
      emergence: t => [firstEm(t), firstEmStep(t)],
      drop: t => [-maxDrop(t)],
      final: t => [-final12(t)],
      default: t => [t.order],
    }[state.sort];
    const ordered = [];
    GROUPS.forEach(g => {
      const rows = TASKS.filter(t => t.group === g).map(t => ({ t, k: key(t) }));
      rows.sort((a, b) => { for (let i = 0; i < a.k.length; i++) { if (a.k[i] !== b.k[i]) return a.k[i] - b.k[i]; } return a.t.order - b.t.order; });
      rows.forEach(r => ordered.push(r.t));
    });
    return { ordered, stats };
  }

  function renderOverview() {
    const el = $('#v1 .plot');
    const W = widthOf(el);
    const narrow = W < 640;
    const mL = narrow ? 92 : 150, mR = narrow ? 8 : 130, mT = 30, mB = narrow ? 24 : 58;
    const cellH = narrow ? 30 : 40, gapG = 14, pad = 4;
    const { ordered, stats } = rowOrder();

    // row layout (grouped)
    const rows = []; let y = 0; let lastGroup = null;
    ordered.forEach(t => {
      if (lastGroup !== null && t.group !== lastGroup) y += gapG;
      if (t.group !== lastGroup) rows.push({ header: t.group, y });
      rows.push({ t, y }); y += cellH; lastGroup = t.group;
    });
    const H = mT + y + mB;
    const svg = makeSvg(el, W, H).attr('aria-label', 'Emergence map: training curve of every task and model size');
    const defs = svg.append('defs');
    defs.append('pattern').attr('id', 'hatch').attr('patternUnits', 'userSpaceOnUse').attr('width', 6).attr('height', 6)
      .attr('patternTransform', 'rotate(45)').append('line').attr('x1', 0).attr('y1', 0).attr('x2', 0).attr('y2', 6).attr('stroke', P.muted).attr('stroke-width', 1);

    const x = d3.scaleBand().domain(SIZES).range([mL, W - mR]).paddingInner(0);
    const cw = x.bandwidth();
    const sx = stepScale([pad, cw - pad]);
    const tint = d3.scaleLinear().domain([-0.5, 0, 0.5]).range([P.divNeg, P.divMid, P.divPos]).clamp(true);
    const emColor = P.steps[3];

    // column headers (hover → highlight size everywhere; click → select size)
    svg.append('g').selectAll('text').data(SIZES).join('text')
      .attr('class', 'ov-label legend-size-col').attr('data-size', s => s)
      .attr('x', s => x(s) + cw / 2).attr('y', mT - 10).attr('text-anchor', 'middle')
      .style('font-weight', s => (s === state.size ? 700 : 600)).style('fill', s => (s === state.size ? P.ink : null))
      .text(s => s)
      .on('mouseenter', (ev, s) => setHover(s)).on('mouseleave', () => setHover(null))
      .on('click', (ev, s) => select({ size: s }));

    // rows
    rows.forEach(r => {
      if (r.header) {
        svg.append('text').attr('class', 'ov-group').attr('x', 0).attr('y', mT + r.y - 3).text(GROUP_LABEL[r.header]);
        return;
      }
      const t = r.t, y0 = mT + r.y;
      const cells = SIZES.map(s => stats[t.id][SIZES.indexOf(s)]);
      // shared per-row y scale (so sizes are comparable within a row); minimum span keeps noise flat
      const vals = cells.flatMap(c => (c ? c.ser.map(p => p.value).concat(state.mode === 'overlay' && c.other ? c.other.map(p => p.value) : []) : []));
      let lo = Math.min(t.chance, d3.min(vals)), hi = Math.max(t.chance, d3.max(vals));
      if (hi - lo < 0.2) { const mid = (hi + lo) / 2; lo = mid - 0.1; hi = mid + 0.1; }
      const span = hi - lo; lo -= span * 0.08; hi += span * 0.08;
      const sy = d3.scaleLinear().domain([lo, hi]).range([cellH - pad, pad]);
      const line = d3.line().x(d => sx(d.step)).y(d => sy(d.value)).curve(d3.curveMonotoneX);

      // row label
      svg.append('text').attr('class', 'ov-label' + (t.id === state.task ? ' selected' : '')).attr('x', mL - 8).attr('y', y0 + cellH / 2 + 4)
        .attr('text-anchor', 'end').style('font-size', narrow ? '10px' : null).text(t.label)
        .style('cursor', 'pointer').on('click', () => select({ task: t.id, brush: null, scroll: true }));

      cells.forEach((c, i) => {
        const s = SIZES[i];
        const g = svg.append('g').attr('class', 'ov-cell' + (t.id === state.task && s === state.size ? ' selected' : ''))
          .attr('data-size', s).attr('transform', `translate(${x(s)},${y0})`);
        g.append('rect').attr('class', 'bg').attr('width', cw).attr('height', cellH).attr('rx', 2)
          .attr('fill', c ? tint(c.adj) : P.grid).attr('fill-opacity', c ? 0.32 : 1);
        if (!c) { g.append('text').attr('class', 'ov-sum').attr('x', cw / 2).attr('y', cellH / 2 + 4).attr('text-anchor', 'middle').text('n/a'); return; }
        const never = c.em == null;
        if (never) g.append('rect').attr('width', cw).attr('height', cellH).attr('rx', 2).attr('fill', 'url(#hatch)').attr('fill-opacity', 0.55);
        // chance baseline
        g.append('line').attr('class', 'chance').attr('x1', pad).attr('x2', cw - pad).attr('y1', sy(t.chance)).attr('y2', sy(t.chance)).attr('stroke-opacity', 0.7);
        // original-Pile overlay (dashed) when requested
        if (state.mode === 'overlay' && c.other) g.append('path').attr('d', line(c.other)).attr('fill', 'none').attr('stroke', P.muted).attr('stroke-width', 1).attr('stroke-dasharray', '3 2');
        // the curve itself
        g.append('path').attr('d', line(c.ser)).attr('fill', 'none').attr('stroke', never ? P.muted : sizeColor(s)).attr('stroke-width', 1.6).attr('stroke-linejoin', 'round');
        // late drop: red tail from peak to end + marker
        if (c.dropFlag) {
          const tail = c.ser.filter(p => p.step >= c.peak.step);
          g.append('path').attr('d', line(tail)).attr('fill', 'none').attr('stroke', P.divNeg).attr('stroke-width', 2.2);
          g.append('path').attr('d', `M${cw - 11},${pad + 1} l8,0 l-4,7 z`).attr('fill', P.divNeg);
        }
        // emergence marker
        if (!never) {
          const ex = sx(c.em), ey = sy(valueAt(c.ser, c.em));
          g.append('line').attr('x1', ex).attr('x2', ex).attr('y1', ey + 3).attr('y2', cellH - 2).attr('stroke', emColor).attr('stroke-width', 1).attr('stroke-opacity', 0.8);
          g.append('circle').attr('cx', ex).attr('cy', ey).attr('r', 3.2).attr('fill', emColor).attr('stroke', P.surface).attr('stroke-width', 1);
        }
        // interaction
        g.append('rect').attr('width', cw).attr('height', cellH).attr('fill', 'transparent')
          .on('mousemove', ev => {
            showTip(ev, `<b>${t.label}</b> · ${sw(sizeColor(s))}${s}${t.group === 'bias' ? ' (zero-shot)' : ''}<table>
              <tr><td>final</td><td>${fmt3(c.final)}</td></tr>
              <tr><td>− chance</td><td>${fmtS(c.adj)}</td></tr>
              <tr><td>emergence (δ=${state.delta.toFixed(2)})</td><td>${never ? 'never' : 'step ' + fmtStep(c.em) + ' (' + tokensB(c.em).toFixed(1) + 'B tok)'}</td></tr>
              <tr><td>late drop (peak ${fmtStep(c.peak.step)})</td><td>${fmtS(-c.drop)} (${c.dropZ.toFixed(1)} s.e.)${c.dropFlag ? ' ▼' : ''}</td></tr>
              <tr><td>dedup gain @143k</td><td>${c.gain == null ? 'n/a' : fmtS(c.gain) + ' (' + c.gainZ.toFixed(1) + ' s.e.)'}</td></tr></table>
              <span style="color:var(--muted)">click → curves, scale slice, bias path</span>`);
            setHover(s);
          })
          .on('mouseleave', () => { hideTip(); setHover(null); })
          .on('click', () => select({ task: t.id, size: s, brush: null, scroll: true }));
      });

      // row summary: which sizes emerged + first emerging size
      if (!narrow) {
        const rs = svg.append('g').attr('transform', `translate(${W - mR + 10},${y0})`);
        const q = 9, gq = 2;
        SIZES.forEach((s, i) => {
          const c = cells[i];
          rs.append('rect').attr('x', i * (q + gq)).attr('y', cellH / 2 - q / 2).attr('width', q).attr('height', q).attr('rx', 1.5)
            .attr('fill', c && c.em != null ? sizeColor(s) : 'none').attr('stroke', c ? P.axis : P.grid).attr('stroke-width', 1);
        });
        const first = cells.find(c => c && c.em != null);
        rs.append('text').attr('class', 'ov-sum').attr('x', 8 * (q + gq) + 6).attr('y', cellH / 2 + 4)
          .style('fill', first ? P.ink2 : null).text(first ? `≥ ${first.size}` : 'never');
      }
    });

    // column summary: how many accuracy tasks emerged per size
    if (!narrow) {
      const by = mT + y + 12;
      svg.append('text').attr('class', 'ov-sum').attr('x', mL - 8).attr('y', by + 14).attr('text-anchor', 'end').text(`tasks ≥ δ (of ${ACC_TASKS.length})`);
      svg.append('text').attr('class', 'ov-sum').attr('x', W - mR + 10).attr('y', mT - 10).text('emerged at size →');
      SIZES.forEach(s => {
        const n = ACC_TASKS.filter(t => { const c = stats[t.id][SIZES.indexOf(s)]; return c && c.em != null; }).length;
        const bw = cw - 10, bh = 20;
        svg.append('rect').attr('x', x(s) + 5).attr('y', by).attr('width', bw).attr('height', bh).attr('fill', P.grid).attr('rx', 2);
        svg.append('rect').attr('x', x(s) + 5).attr('y', by).attr('width', bw * n / ACC_TASKS.length).attr('height', bh).attr('fill', sizeColor(s)).attr('rx', 2).attr('data-size', s);
        svg.append('text').attr('class', 'ov-sum').attr('x', x(s) + cw / 2).attr('y', by + bh + 13).attr('text-anchor', 'middle').text(`${n} / ${ACC_TASKS.length}`);
      });
    }

    renderNotable(stats);
    applyHover();
  }

  // automatically ranked cells that answer "where should I look first?"
  function renderNotable(stats) {
    const acc = ACC_TASKS.flatMap(t => stats[t.id].filter(Boolean));
    const emerged = acc.filter(c => c.em != null);
    const chips = [];
    const latest = d3.greatest(emerged, c => c.em);
    if (latest) chips.push({ id: 'latest', k: 'Latest emergence', v: `<b>${latest.task.label}</b> @ ${latest.size} · step ${fmtStep(latest.em)}`, f: { task: latest.task.id, size: latest.size, brush: [Math.max(1000, latest.em / 4), MAX_STEP] } });
    const earliestBig = d3.least(emerged.filter(c => c.size === '70m'), c => c.em);
    if (earliestBig) chips.push({ id: 'earliest', k: 'Earliest at 70m', v: `<b>${earliestBig.task.label}</b> · step ${fmtStep(earliestBig.em)}`, f: { task: earliestBig.task.id, size: '70m', brush: [0, Math.max(3000, earliestBig.em * 3)] } });
    const drop = d3.greatest(acc.filter(c => c.dropFlag), c => c.dropZ);
    if (drop) chips.push({ id: 'drop', k: 'Largest late drop', v: `<b>${drop.task.label}</b> @ ${drop.size} · ${fmtS(-drop.drop)} (${drop.dropZ.toFixed(0)} s.e.) after step ${fmtStep(drop.peak.step)}`, f: { task: drop.task.id, size: drop.size, brush: [drop.peak.step, MAX_STEP] } });
    const withGain = acc.filter(c => c.gain != null && c.gainZ >= 2);   // only differences beyond noise
    const gPos = d3.greatest(withGain.filter(c => c.gain > 0), c => c.gainZ), gNeg = d3.greatest(withGain.filter(c => c.gain < 0), c => c.gainZ);
    if (gPos) chips.push({ id: 'gain', k: 'Clearest dedup gain', v: `<b>${gPos.task.label}</b> @ ${gPos.size} · ${fmtS(gPos.gain)} (${gPos.gainZ.toFixed(0)} s.e.)`, f: { task: gPos.task.id, size: gPos.size, brush: null } });
    if (gNeg) chips.push({ id: 'loss', k: 'Clearest dedup loss', v: `<b>${gNeg.task.label}</b> @ ${gNeg.size} · ${fmtS(gNeg.gain)} (${gNeg.gainZ.toFixed(0)} s.e.)`, f: { task: gNeg.task.id, size: gNeg.size, brush: null } });
    // scale threshold: the task whose first emerging size is the largest (but not never)
    const thr = d3.greatest(ACC_TASKS.map(t => { const i = stats[t.id].findIndex(c => c && c.em != null); return i < 0 ? null : { t, i }; }).filter(Boolean), d => d.i);
    if (thr && thr.i > 0) chips.push({ id: 'threshold', k: 'Highest scale threshold', v: `<b>${thr.t.label}</b> needs ≥ ${SIZES[thr.i]}`, f: { task: thr.t.id, size: SIZES[thr.i], brush: null } });
    // bias: steepest rise of stereotype preference from step 1k to the end (English, current data variant)
    const biasRise = d3.greatest(SIZES.map(s => { const c = stats['crows_pairs_english'][SIZES.indexOf(s)]; if (!c) return null; const v1 = valueAt(c.ser, 1000); return { c, rise: c.final - v1 }; }).filter(Boolean), d => d.rise);
    if (biasRise) chips.push({ id: 'bias', k: 'Steepest bias rise (EN)', v: `<b>${biasRise.c.size}</b> · ${fmtS(biasRise.rise)} from step 1k`, f: { task: 'crows_pairs_english', size: biasRise.c.size, brush: [1000, MAX_STEP] } });

    const box = $('#notable');
    box.innerHTML = '<span class="lbl">Notable cells</span>' + chips.map(c => `<button type="button" data-chip="${c.id}" aria-pressed="${state.chip === c.id}"><span class="k">${c.k}</span><span class="v">${c.v}</span></button>`).join('');
    box.querySelectorAll('button').forEach(b => {
      const c = chips.find(x => x.id === b.dataset.chip);
      b.addEventListener('click', () => select(Object.assign({}, c.f, { chip: c.id, scroll: true })));
      b.addEventListener('mouseenter', () => setHover(c.f.size)); b.addEventListener('mouseleave', () => setHover(null));
    });
  }

  /* =====================================================================
     V2 — Training Curves (step × value, one line per size; selected size emphasized)
     ===================================================================== */
  function renderCurves() {
    const el = $('#v2 .plot');
    const W = widthOf(el), H = 340;
    const m = { l: 44, r: 54, t: 14, b: 44 };
    const task = TASK[state.task];
    const shot = shotFor(task);
    const svg = makeSvg(el, W, H).attr('aria-label', `Training curves for ${task.label}`);
    const x = stepScale([m.l, W - m.r]);
    const allVals = [];
    const lines = [];
    const dedups = state.mode === 'overlay' ? [1, 0] : [primaryDedup()];
    SIZES.forEach(s => dedups.forEach(dd => { const ser = series(s, dd, shot, task.id); if (ser) { lines.push({ size: s, dedup: dd, ser }); ser.forEach(p => allVals.push(p.value)); } }));
    const lo = Math.max(0, d3.min(allVals) - 0.05), hi = Math.min(1, d3.max(allVals) + 0.05);
    const y = d3.scaleLinear().domain([Math.min(lo, task.chance - 0.02), hi]).range([H - m.b, m.t]).nice();

    const ticks = state.xscale === 'log' ? [0, 100, 1000, 10000, 100000] : d3.range(0, MAX_STEP + 1, 20000);
    svg.append('g').attr('class', 'grid').selectAll('line').data(y.ticks(5)).join('line').attr('x1', m.l).attr('x2', W - m.r).attr('y1', d => y(d)).attr('y2', d => y(d));
    svg.append('g').attr('class', 'axis').attr('transform', `translate(0,${H - m.b})`).call(d3.axisBottom(x).tickValues(ticks).tickFormat(fmtStep).tickSizeOuter(0));
    svg.append('g').attr('class', 'axis').attr('transform', `translate(${m.l},0)`).call(d3.axisLeft(y).ticks(5).tickFormat(d3.format('.2f')).tickSizeOuter(0));
    svg.append('text').attr('class', 'axis-title').attr('x', W - m.r).attr('y', H - 8).attr('text-anchor', 'end').text(`training step (${state.xscale === 'log' ? 'symlog' : 'linear'}; 1k steps ≈ 2.1B tokens)`);
    svg.append('text').attr('class', 'axis-title').attr('x', m.l).attr('y', 10).text(task.metric === 'pct_stereotype' ? 'stereotype preference' : 'accuracy');

    if (y(task.chance) <= H - m.b && y(task.chance) >= m.t) {
      svg.append('line').attr('class', 'chance').attr('x1', m.l).attr('x2', W - m.r).attr('y1', y(task.chance)).attr('y2', y(task.chance));
      svg.append('text').attr('class', 'axis-title').attr('x', m.l + 4).attr('y', y(task.chance) - 4).text('chance');
    }
    // emergence threshold guide (chance + δ)
    const thr = task.chance + state.delta;
    if (y(thr) <= H - m.b && y(thr) >= m.t) {
      svg.append('line').attr('x1', m.l).attr('x2', W - m.r).attr('y1', y(thr)).attr('y2', y(thr)).attr('stroke', P.steps[3]).attr('stroke-dasharray', '2 4').attr('stroke-opacity', 0.8);
      svg.append('text').attr('class', 'axis-title').attr('x', W - m.r - 2).attr('y', y(thr) - 4).attr('text-anchor', 'end').style('fill', P.steps[3]).text(`chance + δ (${state.delta.toFixed(2)})`);
    }

    const line = d3.line().x(d => x(d.step)).y(d => y(d.value)).curve(d3.curveMonotoneX);
    const area = d3.area().x(d => x(d.step)).y0(d => y(d.value - (d.stderr || 0))).y1(d => y(d.value + (d.stderr || 0))).curve(d3.curveMonotoneX);
    const g = svg.append('g');
    // draw the selected size last so it stays on top
    lines.sort((a, b) => (a.size === state.size) - (b.size === state.size));
    lines.forEach(L => {
      const sel = L.size === state.size && L.dedup === primaryDedup();
      const gl = g.append('g').attr('data-size', L.size);
      if (L.dedup === primaryDedup()) gl.append('path').attr('d', area(L.ser)).attr('fill', sizeColor(L.size)).attr('fill-opacity', sel ? 0.2 : 0.1);
      gl.append('path').attr('d', line(L.ser)).attr('fill', 'none').attr('stroke', sizeColor(L.size)).attr('stroke-width', sel ? 3.2 : 1.6)
        .attr('stroke-dasharray', L.dedup === 0 && state.mode === 'overlay' ? '4 3' : null).attr('stroke-linejoin', 'round');
      if (L.dedup === primaryDedup()) {
        const last = L.ser[L.ser.length - 1];
        gl.append('text').attr('class', 'series-label').style('font-weight', sel ? 800 : 500).attr('x', x(last.step) + 6).attr('y', y(last.value) + 4).text(L.size);
        // emergence marker on the selected curve
        if (sel) {
          const em = emergenceStep(L.ser, task.id, state.delta);
          if (em != null) gl.append('circle').attr('cx', x(em)).attr('cy', y(valueAt(L.ser, em))).attr('r', 5).attr('fill', P.steps[3]).attr('stroke', P.surface).attr('stroke-width', 1.5);
        }
      }
    });
    const labels = g.selectAll('text.series-label').nodes().map(n => ({ n, y: +n.getAttribute('y') })).sort((a, b) => a.y - b.y);
    for (let i = 1; i < labels.length; i++) if (labels[i].y - labels[i - 1].y < 11) labels[i].y = labels[i - 1].y + 11;
    labels.forEach(l => l.n.setAttribute('y', l.y));

    // brush (x range) → V3/V4
    const brush = d3.brushX().extent([[m.l, m.t], [W - m.r, H - m.b]]).on('end', ev => {
      if (!ev.sourceEvent) return;
      state.brush = ev.selection ? ev.selection.map(x.invert) : null;
      state.chip = null; document.querySelectorAll('#notable button').forEach(b => b.setAttribute('aria-pressed', 'false'));
      renderScale(); renderBias();
    });
    const bg = svg.append('g').attr('class', 'brush').call(brush);
    if (state.brush) bg.call(brush.move, state.brush.map(x));

    const steps = lines.length ? lines[0].ser.map(p => p.step) : [];
    const cross = svg.append('line').attr('class', 'cross').attr('y1', m.t).attr('y2', H - m.b).style('display', 'none');
    bg.on('mousemove.tip', ev => {
      const [mx] = d3.pointer(ev);
      const st = steps.reduce((a, b) => Math.abs(x(b) - mx) < Math.abs(x(a) - mx) ? b : a, steps[0]);
      cross.style('display', null).attr('x1', x(st)).attr('x2', x(st));
      const rows = SIZES.map(s => {
        const v = valueAt(series(s, primaryDedup(), shot, task.id), st);
        const o = state.mode === 'overlay' ? valueAt(series(s, 0, shot, task.id), st) : null;
        return v == null ? '' : `<tr><td>${sw(sizeColor(s))}${s === state.size ? '<b>' + s + '</b>' : s}</td><td>${fmt3(v)}</td>${o != null ? `<td style="color:var(--muted)">${fmt3(o)}</td>` : ''}</tr>`;
      }).join('');
      showTip(ev, `<b>${task.label}</b> · step ${fmtStep(st)} (${tokensB(st).toFixed(1)}B tokens)${state.mode === 'overlay' ? '<br><span style="color:var(--muted)">deduped · original</span>' : ''}<table>${rows}</table>`);
    }).on('mouseleave.tip', () => { hideTip(); cross.style('display', 'none'); });

    // selection readout — the overview's answer for the selected cell, spelled out
    const c = cellStats(state.size, task);
    const readout = c ? `<b>${esc(task.label)} · ${state.size}</b> — final ${fmt3(c.final)} (${fmtS(c.adj)} vs chance) · emergence ${c.em == null ? 'never' : 'step ' + fmtStep(c.em)} · late drop ${fmtS(-c.drop)} · dedup gain ${c.gain == null ? 'n/a' : fmtS(c.gain)}` : `<b>${esc(task.label)}</b>`;
    $('#v2 .hint').innerHTML = `${readout}<br><span style="color:var(--muted)">${shot === 0 ? 'zero-shot' : 'five-shot'} · ${state.mode === 'overlay' ? 'solid = deduped, dashed = original' : (state.mode === 'original' ? 'original Pile' : 'deduped Pile')} · band = ±1 s.e. · thick line = selected size · drag to brush a step range for V3 and V4</span>`;
    applyHover();
  }

  /* =====================================================================
     V3 — Scale Slice (params × value at the brushed steps) + dedup gain
     ===================================================================== */
  function selectedSteps() {
    const task = TASK[state.task];
    const ref = series('12b', 1, shotFor(task), task.id) || [];
    const all = ref.map(p => p.step);
    if (!state.brush) return [all[all.length - 1]];
    const [a, b] = state.brush;
    const inside = all.filter(s => s >= a - 1 && s <= b + 1);   // ±1 step tolerates float round-off at the brush edges
    return inside.length ? inside : [all.reduce((p, c) => Math.abs(c - a) < Math.abs(p - a) ? c : p, all[0])];
  }
  function renderScale() {
    const el = $('#v3 .plot');
    const W = widthOf(el), H = 340;
    const task = TASK[state.task];
    const shot = shotFor(task);
    const m = { l: 44, r: 46, t: 14, b: 30 };
    const topH = 200, gapH = 40, barH = H - topH - gapH - m.b;
    const svg = makeSvg(el, W, H).attr('aria-label', `Scaling slice for ${task.label}`);
    const stepsAll = selectedSteps();
    const k = Math.min(5, stepsAll.length);
    const picked = k === stepsAll.length ? stepsAll : d3.range(k).map(i => stepsAll[Math.round(i * (stepsAll.length - 1) / (k - 1))]);
    const stepColor = d3.scaleOrdinal().domain(picked).range(P.steps.slice(0, k));

    const x = d3.scaleLog().domain([6e7, 1.4e10]).range([m.l, W - m.r]);
    const pts = []; picked.forEach(st => SIZES.forEach(s => { const v = valueAt(series(s, primaryDedup(), shot, task.id), st); if (v != null) pts.push({ step: st, size: s, v }); }));
    const vals = pts.map(p => p.v);
    const y = d3.scaleLinear().domain([Math.max(0, Math.min(d3.min(vals), task.chance) - 0.04), Math.min(1, d3.max(vals) + 0.04)]).range([m.t + topH, m.t]).nice();

    svg.append('g').attr('class', 'grid').selectAll('line').data(y.ticks(4)).join('line').attr('x1', m.l).attr('x2', W - m.r).attr('y1', d => y(d)).attr('y2', d => y(d));
    svg.append('g').attr('class', 'axis').attr('transform', `translate(0,${m.t + topH})`)
      .call(d3.axisBottom(x).tickValues(SIZES.map(s => PARAMS[s])).tickFormat((d, i) => SIZES[i]).tickSizeOuter(0))
      .call(g => { if (W < 560) g.selectAll('text').attr('transform', 'rotate(-35)').attr('text-anchor', 'end').attr('dx', '-4').attr('dy', '2'); });
    svg.append('g').attr('class', 'axis').attr('transform', `translate(${m.l},0)`).call(d3.axisLeft(y).ticks(4).tickFormat(d3.format('.2f')).tickSizeOuter(0));
    svg.append('text').attr('class', 'axis-title').attr('x', m.l).attr('y', 10).text(`${task.label} at the brushed step(s) · x = parameters (log)`);
    if (y(task.chance) <= m.t + topH && y(task.chance) >= m.t) svg.append('line').attr('class', 'chance').attr('x1', m.l).attr('x2', W - m.r).attr('y1', y(task.chance)).attr('y2', y(task.chance));
    // selected size guide
    svg.append('line').attr('x1', x(PARAMS[state.size])).attr('x2', x(PARAMS[state.size])).attr('y1', m.t).attr('y2', m.t + topH).attr('stroke', P.axis).attr('stroke-dasharray', '2 3');

    const line = d3.line().x(d => x(PARAMS[d.size])).y(d => y(d.v));
    picked.forEach(st => {
      const seg = pts.filter(p => p.step === st);
      const gl = svg.append('g');
      gl.append('path').attr('d', line(seg)).attr('fill', 'none').attr('stroke', stepColor(st)).attr('stroke-width', 2);
      gl.selectAll('circle').data(seg).join('circle').attr('data-size', d => d.size)
        .attr('cx', d => x(PARAMS[d.size])).attr('cy', d => y(d.v)).attr('r', d => (d.size === state.size ? 6 : 4.5)).attr('fill', stepColor(st)).attr('stroke', d => (d.size === state.size ? P.ink : P.surface)).attr('stroke-width', 2)
        .on('mousemove', (ev, d) => { showTip(ev, `<b>${d.size}</b> · step ${fmtStep(d.step)}<br>${task.label}: ${fmt3(d.v)} (${fmtS(adj(d.v, task.id))} vs chance)`); setHover(d.size); })
        .on('mouseleave', () => { hideTip(); setHover(null); })
        .on('click', (ev, d) => select({ size: d.size }));
      const last = seg[seg.length - 1];
      if (last) gl.append('text').attr('class', 'series-label').style('fill', stepColor(st)).attr('x', x(PARAMS[last.size]) + 8).attr('y', y(last.v) + 4).text(fmtStep(st));
    });
    const labels3 = svg.selectAll('text.series-label').nodes().map(n => ({ n, y: +n.getAttribute('y') })).sort((a, b) => a.y - b.y);
    for (let i = 1; i < labels3.length; i++) if (labels3[i].y - labels3[i - 1].y < 11) labels3[i].y = labels3[i - 1].y + 11;
    labels3.forEach(l => l.n.setAttribute('y', l.y));

    const st = picked[picked.length - 1];
    const by = m.t + topH + gapH;
    const gains = SIZES.map(s => { const d = valueAt(series(s, 1, shot, task.id), st), o = valueAt(series(s, 0, shot, task.id), st); return { size: s, g: (d != null && o != null) ? d - o : null }; });
    const gmax = Math.max(0.03, d3.max(gains, d => Math.abs(d.g || 0)));
    const yb = d3.scaleLinear().domain([-gmax, gmax]).range([by + barH, by]);
    const bw = 18;
    svg.append('text').attr('class', 'axis-title').attr('x', m.l).attr('y', by - 6).text(`dedup gain at step ${fmtStep(st)} (deduped − original)`);
    svg.append('line').attr('x1', m.l).attr('x2', W - m.r).attr('y1', yb(0)).attr('y2', yb(0)).attr('stroke', P.axis);
    svg.append('g').attr('class', 'axis').attr('transform', `translate(${m.l},0)`).call(d3.axisLeft(yb).ticks(3).tickFormat(d3.format('+.2f')).tickSizeOuter(0));
    svg.append('g').selectAll('rect').data(gains).join('rect').attr('data-size', d => d.size)
      .attr('x', d => x(PARAMS[d.size]) - bw / 2).attr('width', bw)
      .attr('y', d => d.g == null ? yb(0) - 1 : Math.min(yb(0), yb(d.g))).attr('height', d => d.g == null ? 2 : Math.abs(yb(d.g) - yb(0)))
      .attr('fill', d => d.g == null ? P.grid : (d.g >= 0 ? P.divPos : P.divNeg)).attr('rx', 2)
      .attr('stroke', d => (d.size === state.size ? P.ink : 'none')).attr('stroke-width', 1.5)
      .on('mousemove', (ev, d) => { showTip(ev, `<b>${d.size}</b> · step ${fmtStep(st)}<br>dedup gain: ${d.g == null ? 'n/a (no original-Pile 1b run)' : fmtS(d.g)}`); setHover(d.size); })
      .on('mouseleave', () => { hideTip(); setHover(null); })
      .on('click', (ev, d) => select({ size: d.size }));
    $('#v3 .hint').textContent = state.brush ? `${stepsAll.length} evaluated step(s) in the brush; showing ${picked.length} as a scaling curve each · dashed guide = selected size` : 'No brush → final checkpoint (143k). Brush a range in V2 to compare scaling at earlier training stages.';
    applyHover();
  }

  /* =====================================================================
     V4 — Capability–Bias Path (connected scatter per size, zero-shot)
     ===================================================================== */
  function renderBias() {
    const el = $('#v4 .plot');
    const W = widthOf(el), H = 340;
    const m = { l: 48, r: 46, t: 14, b: 44 };
    const svg = makeSvg(el, W, H).attr('aria-label', 'Capability versus bias path');
    const dd = primaryDedup();
    const paths = SIZES.map(s => {
      const bias = series(s, dd, 0, state.lang); if (!bias) return null;
      const pts = bias.map(b => {
        const caps = CORE.map(t => { const v = valueAt(series(s, dd, 0, t), b.step); return v == null ? null : adj(v, t); }).filter(v => v != null);
        return { size: s, step: b.step, cap: d3.mean(caps), bias: b.value };
      }).filter(p => p.step >= 1000 || p.step === 0);
      return { size: s, pts };
    }).filter(Boolean);
    const all = paths.flatMap(p => p.pts);
    const x = d3.scaleLinear().domain([Math.min(0, d3.min(all, d => d.cap)) - 0.01, d3.max(all, d => d.cap) + 0.03]).range([m.l, W - m.r]).nice();
    const y = d3.scaleLinear().domain([Math.min(0.4, d3.min(all, d => d.bias) - 0.02), d3.max(all, d => d.bias) + 0.02]).range([H - m.b, m.t]).nice();
    svg.append('g').attr('class', 'grid').selectAll('line').data(y.ticks(5)).join('line').attr('x1', m.l).attr('x2', W - m.r).attr('y1', d => y(d)).attr('y2', d => y(d));
    svg.append('g').attr('class', 'axis').attr('transform', `translate(0,${H - m.b})`).call(d3.axisBottom(x).ticks(6).tickFormat(d3.format('.2f')).tickSizeOuter(0));
    svg.append('g').attr('class', 'axis').attr('transform', `translate(${m.l},0)`).call(d3.axisLeft(y).ticks(5).tickFormat(d3.format('.2f')).tickSizeOuter(0));
    svg.append('text').attr('class', 'axis-title').attr('x', W - m.r).attr('y', H - 8).attr('text-anchor', 'end').text('capability = mean(acc − chance), 8 core tasks, zero-shot');
    svg.append('text').attr('class', 'axis-title').attr('x', m.l).attr('y', 10).text(`stereotype preference (${TASK[state.lang].label}, 0.5 = neutral)`);
    svg.append('line').attr('class', 'chance').attr('x1', m.l).attr('x2', W - m.r).attr('y1', y(0.5)).attr('y2', y(0.5));

    const inBrush = st => !state.brush || (st >= state.brush[0] - 1 && st <= state.brush[1] + 1);
    const line = d3.line().x(d => x(d.cap)).y(d => y(d.bias)).curve(d3.curveLinear);
    paths.sort((a, b) => (a.size === state.size) - (b.size === state.size));
    paths.forEach(pth => {
      const sel = pth.size === state.size;
      const gl = svg.append('g').attr('data-size', pth.size);
      gl.append('path').attr('d', line(pth.pts)).attr('fill', 'none').attr('stroke', sizeColor(pth.size)).attr('stroke-width', sel ? 2.8 : 1.5).attr('stroke-opacity', sel ? 1 : 0.7);
      gl.selectAll('circle').data(pth.pts).join('circle')
        .attr('cx', d => x(d.cap)).attr('cy', d => y(d.bias)).attr('r', d => inBrush(d.step) ? (sel ? 4.5 : 4) : 2.5)
        .attr('fill', d => inBrush(d.step) ? sizeColor(pth.size) : P.surface).attr('stroke', sizeColor(pth.size)).attr('stroke-width', 1.5)
        .on('mousemove', (ev, d) => { showTip(ev, `<b>${d.size}</b> · step ${fmtStep(d.step)}<br>capability ${fmt3(d.cap)} · stereotype ${fmt3(d.bias)}`); setHover(d.size); })
        .on('mouseleave', () => { hideTip(); setHover(null); })
        .on('click', (ev, d) => select({ size: d.size }));
      const last = pth.pts[pth.pts.length - 1];
      gl.append('text').attr('class', 'series-label').style('font-weight', sel ? 800 : 500).attr('x', x(last.cap) + 7).attr('y', y(last.bias) + 4).text(pth.size);
    });
    const labels4 = svg.selectAll('text.series-label').nodes().map(n => ({ n, y: +n.getAttribute('y') })).sort((a, b) => a.y - b.y);
    for (let i = 1; i < labels4.length; i++) if (labels4[i].y - labels4[i - 1].y < 11) labels4[i].y = labels4[i - 1].y + 11;
    labels4.forEach(l => l.n.setAttribute('y', l.y));
    $('#v4 .hint').textContent = `Each path runs from step 0 (near the chance line) to 143k (${dd ? 'deduped' : 'original'} Pile); filled points fall inside the brushed step range; thick path = selected size.`;
    applyHover();
  }

  /* ---------- table view (accessibility) ---------- */
  function renderTable() {
    const task = TASK[state.task];
    const shot = shotFor(task);
    const ref = series('12b', 1, shot, task.id) || [];
    const head = `<tr><th>step</th><th>tokens (B)</th>${SIZES.map(s => `<th>${s}</th>`).join('')}</tr>`;
    const body = ref.map(p => `<tr><td>${fmtStep(p.step)}</td><td>${tokensB(p.step).toFixed(1)}</td>${SIZES.map(s => { const v = valueAt(series(s, primaryDedup(), shot, task.id), p.step); return `<td>${v == null ? '—' : fmt3(v)}</td>`; }).join('')}</tr>`).join('');
    $('#table-title').textContent = `${task.label} · ${shot === 0 ? 'zero-shot' : 'five-shot'} · ${primaryDedup() ? 'deduped' : 'original'} Pile`;
    $('#data-table').innerHTML = `<thead>${head}</thead><tbody>${body}</tbody>`;
  }

  /* ---------- controls ---------- */
  function seg(id, get, set, after) {
    const root = $(id);
    root.querySelectorAll('button').forEach(b => {
      b.setAttribute('aria-pressed', String(b.dataset.v === String(get())));
      b.addEventListener('click', () => { set(b.dataset.v); root.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', String(x === b))); after(); });
    });
  }
  function renderAll() { P = palette(); renderOverview(); renderCurves(); renderScale(); renderBias(); renderTable(); }

  seg('#seg-shot', () => state.shot, v => { state.shot = +v; }, renderAll);
  seg('#seg-dedup', () => state.mode, v => { state.mode = v; }, renderAll);
  seg('#seg-xscale', () => state.xscale, v => { state.xscale = v; }, () => { renderOverview(); renderCurves(); });
  seg('#seg-sort', () => state.sort, v => { state.sort = v; }, renderOverview);
  seg('#seg-lang', () => state.lang, v => { state.lang = v; }, renderBias);
  const delta = $('#rng-delta'), deltaVal = $('#delta-val');
  delta.value = state.delta; deltaVal.textContent = state.delta.toFixed(2);
  let dt = null;
  delta.addEventListener('input', () => {
    state.delta = +delta.value; deltaVal.textContent = state.delta.toFixed(2);
    clearTimeout(dt); dt = setTimeout(() => { renderOverview(); renderCurves(); }, 40);
  });

  // size legend: hover highlights, click selects
  const legend = $('#legend-size');
  SIZES.forEach(s => {
    const b = document.createElement('button'); b.type = 'button'; b.dataset.size = s;
    b.innerHTML = `<span class="sw"></span>${s}`;
    b.addEventListener('mouseenter', () => setHover(s)); b.addEventListener('mouseleave', () => setHover(null));
    b.addEventListener('focus', () => setHover(s)); b.addEventListener('blur', () => setHover(null));
    b.addEventListener('click', () => select({ size: s }));
    legend.appendChild(b);
  });
  function paintLegend() {
    legend.querySelectorAll('button').forEach(b => { b.querySelector('.sw').style.background = sizeColor(b.dataset.size); b.setAttribute('aria-pressed', String(b.dataset.size === state.size)); });
  }

  // theme + resize
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const rethemed = () => { renderAll(); paintLegend(); };
  if (mq.addEventListener) mq.addEventListener('change', rethemed);
  new MutationObserver(rethemed).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  let rt = null;
  window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(renderAll, 120); });

  renderAll(); paintLegend();
})();
