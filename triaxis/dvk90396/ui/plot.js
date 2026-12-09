// Raw data plot on the Measurement tab (REQT-9): the raw LSB of every
// selected data word against the read number, one line per channel, the last
// 100-1000 reads. Temperature stays out: it is °C, and one chart has one axis.
//
// Colours: the categorical order validated for this dark plot surface
// (dataviz palette, dark steps; validator passes against #030816). A colour
// follows its channel for as long as the selection stays the same; hiding a
// line from the legend does not repaint the others.

import { $, setText, download, timestamp, loadPref, savePref } from './common.js';

const SERIES_COLORS = ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#0ca30c', '#9085e9'];
const PLOT_BG = '#030816';
const GRID = 'rgba(255,255,255,0.08)';
const AXIS = 'rgba(255,255,255,0.22)';
const INK_MUTED = '#9fb3c1';
const FULL_SCALE = 2047;
const LENGTHS = [100, 250, 500, 1000];

// Round tick steps (1, 2, 5 x 10^n) for about `count` ticks over a span.
export function niceStep(span, count) {
  const raw = span / Math.max(1, count);
  const mag = 10 ** Math.floor(Math.log10(raw || 1));
  for (const m of [1, 2, 5, 10]) if (raw <= m * mag) return m * mag;
  return 10 * mag;
}

// Decimals for a tick step: 0 for 1 and up, 1 for 0.5, 2 for 0.05 ...
export function stepDecimals(step) {
  return step >= 1 ? 0 : Math.min(6, Math.ceil(-Math.log10(step) - 1e-9));
}

// Defaults are the Measurement tab's raw plot; the Angles tab passes its own
// element prefix, units and line styles (see ui/angles.js).
const RAW_PLOT = {
  prefix: 'plot',             // element ids: <prefix>-canvas, -tip, -legend, ...
  prefKey: 'plot',
  styleOf: (key, index) => ({ color: SERIES_COLORS[index % SERIES_COLORS.length], dash: null }),
  fixedRange: () => [-2048, 2048],
  limits: [FULL_SCALE, -2048],   // dashed red lines where the 12-bit word clips
  minSpan: 10,
  format: v => String(v),
  noun: 'reads',
  countLabel: 'read #',
  csvName: 'mlx90396-plot',
  csvHeader: 'Read',
  empty: 'Pick channels to plot.',
};

export function initPlot(options = {}) {
  const opt = { ...RAW_PLOT, ...options };
  const id = name => `${opt.prefix}-${name}`;
  const canvas = $(id('canvas'));
  const wrap = canvas.parentElement;
  const tip = $(id('tip'));
  const legend = $(id('legend'));
  const lengthSel = $(id('length'));
  const pauseBtn = $(id('pause'));
  const fixedChk = $(id('fixed'));

  const prefs = loadPref(opt.prefKey, {});
  if (LENGTHS.includes(prefs.length)) lengthSel.value = String(prefs.length);
  // Never toggled in this browser: the page's own default.
  fixedChk.checked = typeof prefs.fixed === 'boolean' ? prefs.fixed : Boolean(opt.fixedDefault);
  const savePrefs = () => savePref(opt.prefKey, { length: Number(lengthSel.value), fixed: fixedChk.checked });

  let keys = [];                 // channel keys, in selection order
  let data = new Map();          // key -> number[] (oldest first)
  let reads = [];                // read number for each stored sample
  let readNo = 0;
  const hidden = new Set();
  let paused = false;
  let hoverX = null;             // css px inside the canvas, or null
  let dirty = true;
  let geom = null;               // last layout, for the hover lookup

  const maxLen = () => Number(lengthSel.value) || 500;
  const styleOf = key => opt.styleOf(key, keys.indexOf(key));
  const colorOf = key => styleOf(key).color;
  // A swatch shows the line's dash too, so a dashed line is not told apart
  // by colour alone.
  const swatchBg = key => {
    const { color, dash } = styleOf(key);
    return dash ? `repeating-linear-gradient(90deg, ${color} 0 ${dash[0]}px, transparent ${dash[0]}px ${dash[0] + dash[1]}px)` : color;
  };

  // --- Legend: one toggle per channel, its swatch carries the colour and
  // the text stays in ink.
  function buildLegend() {
    legend.replaceChildren();
    for (const key of keys) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'plot-legend__item';
      b.dataset.key = key;
      b.setAttribute('aria-pressed', String(!hidden.has(key)));
      b.title = 'Show or hide this line';
      const sw = document.createElement('span');
      sw.className = 'plot-legend__swatch';
      sw.style.background = swatchBg(key);
      const name = document.createElement('span');
      name.textContent = key;
      const val = document.createElement('b');
      val.className = 'plot-legend__value';
      val.textContent = '--';
      b.append(sw, name, val);
      b.addEventListener('click', () => {
        if (hidden.has(key)) hidden.delete(key); else hidden.add(key);
        b.setAttribute('aria-pressed', String(!hidden.has(key)));
        dirty = true;
      });
      legend.appendChild(b);
    }
    if (!keys.length) {
      const p = document.createElement('span');
      p.className = 'field-note';
      p.textContent = opt.empty;
      legend.appendChild(p);
    }
  }

  function updateLegendValues() {
    for (const b of legend.querySelectorAll('.plot-legend__item')) {
      const arr = data.get(b.dataset.key);
      const last = arr && arr.length ? arr[arr.length - 1] : NaN;
      setText(b.querySelector('.plot-legend__value'), Number.isFinite(last) ? opt.format(last) : '--');
    }
  }

  function setChannels(next) {
    const same = next.length === keys.length && next.every((k, i) => k === keys[i]);
    if (same) return;
    keys = [...next];
    for (const k of [...hidden]) if (!keys.includes(k)) hidden.delete(k);
    clear();
    buildLegend();
  }

  function clear() {
    data = new Map(keys.map(k => [k, []]));
    reads = [];
    readNo = 0;
    hoverX = null;
    tip.classList.add('hidden');
    updateLegendValues();
    setText(id('count'), `0 ${opt.noun}`);
    dirty = true;
  }

  function trim() {
    const n = maxLen();
    const extra = reads.length - n;
    if (extra > 0) {
      reads.splice(0, extra);
      for (const arr of data.values()) arr.splice(0, extra);
    }
  }

  // One painted sample: values = { key: raw LSB }.
  function push(values) {
    if (paused || !keys.length) return;
    readNo++;
    reads.push(readNo);
    for (const k of keys) data.get(k).push(Number.isFinite(values[k]) ? values[k] : NaN);
    trim();
    updateLegendValues();
    setText(id('count'), `${reads.length} of ${maxLen()} ${opt.noun} (${opt.countLabel}${readNo})`);
    dirty = true;
  }

  // --- Drawing ---
  function yRange() {
    if (fixedChk.checked) return opt.fixedRange();
    let lo = Infinity, hi = -Infinity;
    for (const k of keys) {
      if (hidden.has(k)) continue;
      for (const v of data.get(k)) if (Number.isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; }
    }
    if (!Number.isFinite(lo)) return [-100, 100];
    const minSpan = typeof opt.minSpan === 'function' ? opt.minSpan() : opt.minSpan;
    if (hi - lo < minSpan) { const mid = (hi + lo) / 2; lo = mid - minSpan / 2; hi = mid + minSpan / 2; }
    const pad = (hi - lo) * 0.08;
    return [lo - pad, hi + pad];
  }

  function draw() {
    const dpr = window.devicePixelRatio || 1;
    const w = wrap.clientWidth;
    const h = wrap.clientHeight;
    if (!w || !h) return;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = PLOT_BG;
    g.fillRect(0, 0, w, h);

    const left = 52, right = 12, top = 10, bottom = 24;
    const pw = Math.max(10, w - left - right);
    const ph = Math.max(10, h - top - bottom);
    const [y0, y1] = yRange();
    const n = maxLen();
    const first = reads.length ? reads[0] : 1;
    const xOf = i => left + (n <= 1 ? 0 : (i / (n - 1)) * pw);   // i = index in the buffer
    const yOf = v => top + (1 - (v - y0) / (y1 - y0)) * ph;
    geom = { left, pw, n, xOf };

    // Grid and y labels
    g.font = '11px ui-monospace, Consolas, monospace';
    g.fillStyle = INK_MUTED;
    g.textAlign = 'right';
    g.textBaseline = 'middle';
    const ys = niceStep(y1 - y0, 5);
    const yd = stepDecimals(ys);
    g.lineWidth = 1;
    for (let i = Math.ceil(y0 / ys); i * ys <= y1; i++) {
      const v = i * ys;
      const y = Math.round(yOf(v)) + 0.5;
      g.strokeStyle = i === 0 ? AXIS : GRID;
      g.beginPath(); g.moveTo(left, y); g.lineTo(left + pw, y); g.stroke();
      g.fillText((Math.abs(v) < ys / 2 ? 0 : v).toFixed(yd), left - 6, y);
    }
    // Full scale: the 12-bit word clips here.
    g.setLineDash([4, 4]);
    g.strokeStyle = 'rgba(230,103,103,0.55)';
    for (const fs of opt.limits) {
      if (fs >= y0 && fs <= y1) {
        const y = Math.round(yOf(fs)) + 0.5;
        g.beginPath(); g.moveTo(left, y); g.lineTo(left + pw, y); g.stroke();
      }
    }
    g.setLineDash([]);

    // x labels: read numbers
    g.textAlign = 'center';
    g.textBaseline = 'top';
    const xs = niceStep(n, 6);
    for (let i = 0; i < n; i += xs) {
      g.fillText(String(first + i), xOf(i), top + ph + 6);
    }
    g.strokeStyle = AXIS;
    g.beginPath(); g.moveTo(left, top + ph + 0.5); g.lineTo(left + pw, top + ph + 0.5); g.stroke();

    // Lines, 2px, clipped to the plot area
    g.save();
    g.beginPath(); g.rect(left, top, pw, ph); g.clip();
    g.lineWidth = 2;
    g.lineJoin = 'round';
    for (const k of keys) {
      if (hidden.has(k)) continue;
      const arr = data.get(k);
      const st = styleOf(k);
      g.strokeStyle = st.color;
      g.setLineDash(st.dash || []);
      g.beginPath();
      let pen = false;
      for (let i = 0; i < arr.length; i++) {
        const v = arr[i];
        if (!Number.isFinite(v)) { pen = false; continue; }
        const x = xOf(i), y = yOf(v);
        if (pen) g.lineTo(x, y); else { g.moveTo(x, y); pen = true; }
      }
      g.stroke();
    }
    g.setLineDash([]);
    g.restore();

    // Hover: crosshair and the values at that read
    if (hoverX !== null && reads.length) {
      const i = Math.max(0, Math.min(reads.length - 1, Math.round(((hoverX - left) / pw) * (n - 1))));
      const x = Math.round(xOf(i)) + 0.5;
      g.strokeStyle = 'rgba(255,255,255,0.35)';
      g.beginPath(); g.moveTo(x, top); g.lineTo(x, top + ph); g.stroke();
      const rows = [];
      for (const k of keys) {
        if (hidden.has(k)) continue;
        const v = data.get(k)[i];
        if (!Number.isFinite(v)) continue;
        const y = yOf(v);
        g.fillStyle = colorOf(k);
        g.beginPath(); g.arc(x, y, 4, 0, Math.PI * 2); g.fill();
        g.strokeStyle = PLOT_BG; g.lineWidth = 2; g.stroke();
        rows.push(`<div><i style="background:${swatchBg(k)}"></i>${k}<b>${opt.format(v)}</b></div>`);
      }
      tip.innerHTML = `<div class="plot-tip__head">${opt.csvHeader} #${reads[i]}</div>${rows.join('')}`;
      tip.classList.remove('hidden');
      const tw = tip.offsetWidth;
      tip.style.left = `${x + 12 + tw > w ? x - 12 - tw : x + 12}px`;
      tip.style.top = `${top + 4}px`;
    } else {
      tip.classList.add('hidden');
    }
  }

  function frame() {
    if (dirty && canvas.offsetParent !== null) { dirty = false; draw(); }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  window.addEventListener('resize', () => { dirty = true; });
  // The plot box also changes height without a window resize (it takes the
  // spare height beside the Command card), so watch the box itself.
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => { dirty = true; }).observe(wrap);

  canvas.addEventListener('pointermove', e => {
    const r = canvas.getBoundingClientRect();
    hoverX = e.clientX - r.left;
    dirty = true;
  });
  canvas.addEventListener('pointerleave', () => { hoverX = null; dirty = true; });

  // --- Controls ---
  lengthSel.addEventListener('change', () => { trim(); savePrefs(); dirty = true; });
  fixedChk.addEventListener('change', () => { savePrefs(); dirty = true; });
  pauseBtn.addEventListener('click', () => {
    paused = !paused;
    pauseBtn.textContent = paused ? 'Resume' : 'Pause';
    pauseBtn.setAttribute('aria-pressed', String(paused));
  });
  $(id('clear')).addEventListener('click', clear);
  $(id('csv')).addEventListener('click', () => {
    const lines = [`${opt.csvHeader},${keys.join(',')}`];
    reads.forEach((r, i) => lines.push([r, ...keys.map(k => (Number.isFinite(data.get(k)[i]) ? data.get(k)[i] : ''))].join(',')));
    download(`${opt.csvName}-${timestamp()}.csv`, lines.join('\r\n') + '\r\n', 'text/csv');
  });

  buildLegend();
  return { setChannels, push, clear, redraw: () => { dirty = true; } };
}
