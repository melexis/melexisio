// Position tab: the DVK's magnet slide. Fed every sample the Measurement tab
// paints (its stream runs whichever tab is shown); the run bar at the top
// starts and stops that stream. See ../position.js for the maths and why X
// alone is not enough.
//
// Calibration comes from the slide's two end stops (the slide has no scale):
// the field angle at each stop, plus the travel in mm if known (else the
// position is % of the travel). Extra points at known mm refine it.
// Points recorded before ends existed keep working on their own ("legacy").

import { $, setText, download, timestamp, loadPref, savePref } from './common.js';
import {
  wrapDeg, detectPolarity, fieldAngles, fitDipole, dipolePosition,
  prepareTable, interpolatePosition, endsModel,
} from '../position.js';
import { LSB_PER_MT_1PX } from '../mlx90396.js';
import { initPlot } from './plot.js';
import { drawTrack } from './track.js';

const RECORD_WINDOW_MS = 400;   // a recorded point averages the samples this recent
const BUFFER = 16;
const FULL_SCALE = 2047;        // 12-bit output; -2048 counts as clipped too
const LINE = '#3987e5';

const finite = Number.isFinite;
const parseNum = s => parseFloat(String(s).trim().replace(',', '.'));

export function initPositionCard(ctx) {
  const saved = loadPref('position', {});
  const endOk = e => e && finite(e.ax);
  const state = {
    pixel: ['0', '1', '2', '3', 'avg'].includes(saved.pixel) ? saved.pixel : '0',
    axis: 'y',   // the DVK's slide runs along Y only (magnets.js fixedPlane)
    polarity: saved.polarity === 1 || saved.polarity === -1 ? saved.polarity : null,
    zero: saved.zero && finite(saved.zero.ax) ? saved.zero : { ax: 0, ay: 0 },
    points: Array.isArray(saved.points) ? saved.points.filter(p => finite(p.mm)) : [],
    ends: { a: endOk(saved.ends?.a) ? saved.ends.a : null, b: endOk(saved.ends?.b) ? saved.ends.b : null },
    travel: finite(saved.travel) && saved.travel > 0 ? saved.travel : null,
    // 'ends' once an end was recorded: the points are then mm from end A.
    frame: saved.frame === 'ends' ? 'ends' : (saved.ends ? 'ends' : null),
  };
  let recent = [];   // { t, x, y, z, clipped }
  let model = null;  // endsModel(...) or the legacy { legacy: true, fit, table }
  let last = { pos: NaN, table: NaN, angle: NaN };
  let trackDirty = true;

  const pixelSel = $('pos-pixel');
  const mmInp = $('pos-mm');
  const travelInp = $('pos-travel');
  const body = $('pos-body');
  const panel = $('pos-calib-panel');
  const calibBtn = $('pos-calib');
  pixelSel.value = state.pixel;
  travelInp.value = state.travel ? String(state.travel) : '';

  const save = () => savePref('position', state);
  const angleKey = () => (state.axis === 'y' ? 'ay' : 'ax');
  const note = text => setText('pos-note', text);           // result of the last table action
  const zeroNote = text => setText('pos-zero-state', text); // under "set zero"
  const hint = text => setText('pos-hint', text);           // live: what the samples need
  const unit = () => (model && !model.legacy ? model.unit : 'mm');
  const fmtPos = v => (finite(v) ? `${v.toFixed(unit() === '%' ? 1 : 2)} ${unit()}` : '--');

  // --- Plot: the position (or, before calibration, the field angle) ---
  const plot = initPlot({
    prefix: 'pos-plot',
    prefKey: 'posPlot',
    styleOf: key => ({ color: LINE, dash: key.startsWith('Table') ? [6, 4] : null }),
    fixedRange: () => (model?.ok ? [0, model.span] : [-180, 180]),
    fixedDefault: true,   // the whole travel: a magnet at rest is a flat line, not noise zoomed in
    limits: [],
    // Zoomed in (Whole travel off): never closer than a tenth of the travel.
    minSpan: () => (model?.ok ? model.span / 10 : 5),
    format: v => (Math.abs(v) >= 100 ? v.toFixed(1) : v.toFixed(2)),
    noun: 'samples',
    countLabel: 'sample #',
    csvName: 'mlx90396-position',
    csvHeader: 'Sample',
    empty: '',
  });
  function plotKeys() {
    if (model?.ok) return model.hasTable ? [`Dipole (${model.unit})`, `Table (${model.unit})`] : [`Position (${model.unit})`];
    if (model?.legacy) return [`Dipole (mm)`, `Table (mm)`];
    return [`Field angle (°)`];
  }

  // One pixel, or the mean of every pixel whose X and Z are both selected.
  function vectorOf(values) {
    const pixels = state.pixel === 'avg' ? ['0', '1', '2', '3'] : [state.pixel];
    const acc = { x: [], y: [], z: [] };
    for (const n of pixels) {
      const x = values[`X${n}`], y = values[`Y${n}`], z = values[`Z${n}`];
      if (!finite(z)) continue;
      if (finite(x)) acc.x.push(x);
      if (finite(y)) acc.y.push(y);
      acc.z.push(z);
    }
    const mean = a => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : NaN);
    return { x: mean(acc.x), y: mean(acc.y), z: mean(acc.z) };
  }

  function averageRecent() {
    if (!recent.length) return null;
    const lastT = recent[recent.length - 1].t;
    const win = recent.filter(s => lastT - s.t <= RECORD_WINDOW_MS);
    const mean = k => win.reduce((s, v) => s + v[k], 0) / win.length;
    return { x: mean('x'), y: mean('y'), z: mean('z'), n: win.length, clipped: win.some(s => s.clipped) };
  }

  // The angle of a recorded end or point, from its stored X, Y, Z with the
  // polarity known now. Recorded before the polarity was known (a stop is
  // too far to the side to tell), it is right as soon as the magnet has
  // passed over the chip once; turning the magnet over and setting zero again
  // fixes it the same way.
  const anglesOf = p => fieldAngles(p, state.polarity ?? 1);
  const angleOf = p => anglesOf(p)[angleKey()];

  // --- The model: from the ends, or the old points on their own ---
  function rebuildModel() {
    const extras = state.points.map(p => ({ mm: p.mm, angle: angleOf(p) }));
    const hasEnds = state.ends.a || state.ends.b;
    if (state.frame === 'ends' || hasEnds || !state.points.length) {
      model = endsModel({ a: state.ends.a && { angle: angleOf(state.ends.a) }, b: state.ends.b && { angle: angleOf(state.ends.b) } }, state.travel, extras);
      // Without the polarity the angles may be off by 180°, which puts the
      // ±180° jump right over the chip: no position until it is known.
      if (model.ok && state.polarity === null) {
        model = { ...model, ok: false, reason: 'slide the magnet over the chip once, so the page can tell which pole faces it (or press Set zero there)' };
      }
      if (model.ok) {
        const where = model.unit === '%' ? `${model.chip.toFixed(0)}% of the travel` : `${model.chip.toFixed(2)} mm`;
        const h = model.unit === 'mm' ? `, magnet height ≈ ${Math.abs(model.fit.h).toFixed(2)} mm` : '';
        const used = model.points.length - 2;
        const rms = used ? `; ${used} extra point${used === 1 ? '' : 's'}, fit error ${model.fit.rms.toFixed(3)} mm RMS` : '';
        const ignored = !state.travel && state.points.length ? ` The ${state.points.length} extra point(s) are not used without the travel.` : '';
        setText('pos-fit', `Calibrated from the two ends: the chip is at ${where} from end A${h}${rms}.${model.reason ? ` ${model.reason}.` : ''}${ignored}`);
      } else {
        setText('pos-fit', `Not calibrated: ${model.reason}.`);
      }
    } else {
      const pts = state.points.map(p => ({ mm: p.mm, angle: angleOf(p) }));
      const fit = fitDipole(pts);
      const table = prepareTable(pts);
      model = { legacy: true, ok: false, fit, table };
      setText('pos-fit', `Using ${pts.length} point${pts.length === 1 ? '' : 's'} recorded before the end stops (their own zero). `
        + (fit.ok ? `Dipole fit: height ≈ ${Math.abs(fit.h).toFixed(2)} mm, error ${fit.rms.toFixed(3)} mm RMS. ` : '')
        + 'Record the two ends to calibrate the slide.');
      if (!table.monotonic) note('The recorded positions do not move one way as the angle rises. Check the points: one was probably recorded at the wrong position, or with the magnet still moving.');
    }
    plot.setChannels(plotKeys());
    trackDirty = true;
    showEnds();
  }

  function showEnds() {
    const txt = (name, e) => (e ? `${name}: ✓ ${wrapDeg(angleOf(e)).toFixed(1)}°` : `${name}: not recorded`);
    setText('pos-end-a-state', txt('A', state.ends.a));
    setText('pos-end-b-state', txt('B', state.ends.b));
    $('pos-ends-clear').disabled = !(state.ends.a || state.ends.b);
  }

  function renderTable() {
    const frag = document.createDocumentFragment();
    const order = state.points.map((p, i) => ({ p, i })).sort((a, b) => angleOf(a.p) - angleOf(b.p));
    for (const { p, i } of order) {
      const tr = document.createElement('tr');
      const an = anglesOf(p);
      const cells = [p.mm.toFixed(3), finite(an.ax) ? wrapDeg(an.ax).toFixed(2) : '--', finite(an.ay) ? wrapDeg(an.ay).toFixed(2) : '--',
        Math.round(p.x), finite(p.y) ? Math.round(p.y) : '--', Math.round(p.z)];
      for (const text of cells) {
        const td = document.createElement('td');
        td.textContent = String(text);
        tr.appendChild(td);
      }
      const td = document.createElement('td');
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'ds-button ds-button--ghost ds-button--sm';
      del.textContent = 'Remove';
      del.addEventListener('click', () => {
        state.points.splice(i, 1);
        save();
        rebuildModel();
        renderTable();
      });
      td.appendChild(del);
      tr.appendChild(td);
      frag.appendChild(tr);
    }
    if (!state.points.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 7;
      td.className = 'empty';
      td.textContent = 'No extra points. Put the magnet at a known distance from end A, type it in mm and press Record point.';
      tr.appendChild(td);
      frag.appendChild(tr);
    }
    body.replaceChildren(frag);
    $('pos-csv').disabled = !state.points.length && !(state.ends.a || state.ends.b);
    $('pos-clear').disabled = !state.points.length;
  }

  function showPolarity() {
    setText('pos-polarity', state.polarity === null
      ? 'not set'
      : `Z ${state.polarity > 0 ? 'positive' : 'negative'} on top`);
  }

  // --- Calibration panel: open until the ends are recorded ---
  function setPanel(open) {
    panel.classList.toggle('hidden', !open);
    calibBtn.setAttribute('aria-expanded', String(open));
    calibBtn.classList.toggle('is-on', open);
  }
  calibBtn.addEventListener('click', () => setPanel(panel.classList.contains('hidden')));

  // Called by the Measurement tab for every sample it paints.
  function sample(values) {
    if (ctx.magnet && ctx.magnet.id !== 'slider') return;   // this tab is the slider's only
    const v = vectorOf(values);
    if (!finite(v.z) || !finite(v.x) && !finite(v.y)) {
      setText('pos-big-label', 'Channels missing');
      setText('pos-big', '--');
      hint(state.pixel === 'avg'
        ? 'Select X and Z (and Y for the Y angle) of at least one pixel on the Measurement tab.'
        : `The running measurement has no X${state.pixel} and Z${state.pixel}. Press Stop, then Start here: it selects them.`);
      return;
    }
    // A channel at the 12-bit end (±2047, -2048) is clipped, and the angle
    // from it is wrong. On the bench a magnet resting on the chip drove Z0 to
    // -2048 at the factory gain (GAINSEL_1PX 9), showing ~105 mT and a wrong
    // angle with no warning.
    const pixels = state.pixel === 'avg' ? ['0', '1', '2', '3'] : [state.pixel];
    const clipped = pixels.flatMap(n => ['X', 'Y', 'Z'].map(a => values[a + n]))
      .some(c => finite(c) && Math.abs(c) >= FULL_SCALE);
    recent.push({ t: performance.now(), clipped, ...v });
    if (recent.length > BUFFER) recent.shift();

    if (state.polarity === null) {
      const p = detectPolarity(v);
      if (p !== null) { state.polarity = p; save(); showPolarity(); rebuildModel(); renderTable(); }
    }
    const pol = state.polarity ?? 1;
    const a = fieldAngles(v, pol);
    const shown = k => (finite(a[k]) ? `${wrapDeg(a[k] - state.zero[k]).toFixed(1)}°` : '--');
    setText('pos-ax', shown('ax'));
    setText('pos-ay', shown('ay'));
    const mag = Math.hypot(v.x, finite(v.y) ? v.y : 0, v.z);
    setText('pos-mag', `${clipped ? '≥ ' : ''}${(mag / LSB_PER_MT_1PX).toFixed(1)} mT`);

    const angle = a[angleKey()];
    const good = finite(angle) && !clipped;
    let pos = NaN, tab = NaN, outside = false;
    if (good && model?.ok) {
      pos = dipolePosition(model.fit, angle);
      if (model.hasTable) tab = interpolatePosition(model.table, angle).mm;
      // Within 2% of a stop is "at the end": noise there is not a warning.
      const tol = model.span * 0.02;
      outside = pos < -tol || pos > model.span + tol;
    } else if (good && model?.legacy) {
      pos = dipolePosition(model.fit, angle);
      const t = interpolatePosition(model.table, angle);
      tab = t.mm;
      outside = t.outside;
    }

    const calibrated = model?.ok || model?.legacy;
    setText('pos-big-label', model?.ok ? 'Position from end A' : model?.legacy ? 'Position (recorded points)' : `Field angle ${state.axis === 'y' ? 'β (Y-Z)' : 'α (X-Z)'}`);
    setText('pos-big', !good ? '--'
      : calibrated ? fmtPos(finite(pos) ? pos : tab)
        : `${wrapDeg(angle - state.zero[angleKey()]).toFixed(1)}°`);
    setText('pos-dipole-mm', fmtPos(pos));
    setText('pos-table-mm', fmtPos(tab));
    // Only what this slide uses: its own angle; the table with extra points.
    $('pos-ax-wrap').hidden = state.axis === 'y';
    $('pos-ay-wrap').hidden = state.axis !== 'y';
    $('pos-models').hidden = !(model?.legacy || model?.hasTable);

    const card = $('pos-big').closest('.pos-num-card');
    const st = clipped ? 'clipped' : outside ? 'outside' : '';
    if (card.dataset.state !== st) card.dataset.state = st;
    hint(clipped
      ? 'Clipped: a channel is at full scale (±2047), so the angle and position are wrong here. Raise the magnet or lower GAINSEL_1PX.'
      : outside
        ? (model?.ok ? `Beyond end ${pos < 0 ? 'A' : 'B'}: the position is extrapolated.` : 'Outside the recorded points: extrapolated.')
        : !calibrated
          ? (state.ends.a && state.ends.b ? `Not calibrated yet: ${model.reason}.` : 'Not calibrated: press Calibrate and record both ends to get a position.')
          : state.polarity === null ? 'Polarity not set yet: slide the magnet over the chip once.' : '');

    // Plot and track.
    const keys = plotKeys();
    const out = {};
    if (keys.length === 1 && keys[0].startsWith('Field')) out[keys[0]] = good ? Math.round(wrapDeg(angle - state.zero[angleKey()]) * 100) / 100 : NaN;
    else if (keys.length === 1) out[keys[0]] = finite(pos) ? Math.round(pos * 1000) / 1000 : NaN;
    else { out[keys[0]] = finite(pos) ? Math.round(pos * 1000) / 1000 : NaN; out[keys[1]] = finite(tab) ? Math.round(tab * 1000) / 1000 : NaN; }
    plot.push(out);
    last = { pos, table: tab, angle: good ? angle : NaN };
    trackDirty = true;
  }

  // --- Track: drawn when something changed and the tab is shown ---
  const track = $('pos-track');
  // The drawn magnet glides toward each new sample instead of jumping to it
  // (samples come every 10-100 ms): an exponential ease with this time
  // constant.
  const EASE_MS = 100;
  let shown = NaN;
  let shownAt = 0;
  let ariaSaid = '';
  function paintTrack(now) {
    const ok = Boolean(model?.ok);
    const target = ok ? last.pos : NaN;
    if (!finite(target)) shown = NaN;
    else if (!finite(shown)) shown = target;
    else shown += (target - shown) * (1 - Math.exp(-Math.max(0, now - shownAt) / EASE_MS));
    shownAt = now;
    const tol = ok ? model.span * 0.02 : 0;
    const beyond = !finite(last.pos) ? '' : last.pos < -tol ? ' · beyond A' : ok && last.pos > model.span + tol ? ' · beyond B' : '';
    drawTrack(track, {
      ok,
      unit: model?.unit, span: model?.span, chip: model?.chip,
      pos: shown, table: last.table,
      ends: { a: Boolean(state.ends.a), b: Boolean(state.ends.b) },
      axis: state.axis.toUpperCase(),
      label: finite(last.pos) ? `${fmtPos(last.pos)}${beyond}` : '',
      note: model?.legacy ? 'Record the two ends to draw the slide'
        : !(state.ends.a && state.ends.b) ? 'Slide the magnet against each stop and record end A and end B'
          : model?.reason ? `Not calibrated: ${model.reason}` : undefined,
    });
    const said = ok
      ? `The slide along ${state.axis.toUpperCase()}, end A to end B (${model.span} ${model.unit}). Magnet at ${fmtPos(last.pos)}${beyond}; chip at ${fmtPos(model.chip)}.`
      : 'The slide: not calibrated. Record both ends.';
    if (said !== ariaSaid) { ariaSaid = said; track.setAttribute('aria-label', said); }
    // Keep drawing while the magnet is still gliding.
    return finite(shown) && Math.abs(target - shown) > model.span * 1e-3;
  }
  (function loop(now) {
    if (track.offsetParent !== null && trackDirty) trackDirty = paintTrack(now ?? performance.now());
    requestAnimationFrame(loop);
  })();
  window.addEventListener('resize', () => { trackDirty = true; });
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => { trackDirty = true; }).observe(track);

  // --- Controls ---
  pixelSel.addEventListener('change', () => {
    state.pixel = pixelSel.value;
    recent = [];
    save();
  });

  // This tab works only with the linear slider (magnet 2). Another magnet
  // picked: the tab shows only a note offering the slider, and ignores the
  // samples. The slider runs along Y only.
  function followMagnet() {
    const mg = ctx.magnet;
    if (!mg) return;
    const slider = mg.id === 'slider';
    $('pos-magnet-note').hidden = slider;
    $('tab-position').classList.toggle('is-off', !slider);
    setText('pos-magnet-text', `The Position tab works with magnet 2, the linear slider. Magnet picked: ${mg.info.n} · ${mg.info.name}.`);
    if (slider) trackDirty = true;
  }
  $('pos-use-slider').addEventListener('click', () => ctx.magnet?.set('slider'));
  ctx.magnet?.onChange(followMagnet);
  followMagnet();

  $('pos-zero').addEventListener('click', () => {
    const avg = averageRecent();
    if (!avg) { zeroNote('Measure first (Start above), with the magnet over the chip.'); return; }
    const p = detectPolarity(avg);
    if (p === null) {
      zeroNote('The field is not mostly along Z: put the magnet over the chip and try again.');
      return;
    }
    const flipped = state.polarity !== null && p !== state.polarity && (state.points.length || state.ends.a || state.ends.b);
    state.polarity = p;
    const a = fieldAngles(avg, p);
    state.zero = { ax: a.ax, ay: a.ay };
    save();
    showPolarity();
    rebuildModel();
    renderTable();
    zeroNote(`Zero set at α ${a.ax.toFixed(1)}°, β ${a.ay.toFixed(1)}° (for the angle readout only).`
      + (flipped ? ' The polarity changed since the calibration: if the magnet was turned over, record the ends again.' : ''));
  });

  function recordEnd(which) {
    const avg = averageRecent();
    if (!avg) { setText('pos-fit', 'Measure first: press Start, then hold the magnet against the stop.'); return; }
    if (avg.clipped) { setText('pos-fit', 'Not recorded: a channel is at full scale here. Raise the magnet or lower GAINSEL_1PX.'); return; }
    if (state.frame !== 'ends' && state.points.length) {
      if (!window.confirm('The points recorded before use their own zero, not end A. Remove them and calibrate from the ends?')) return;
      state.points = [];
      renderTable();
    }
    // At a stop the field is mostly sideways, so the polarity cannot be read
    // there. The end keeps its raw X, Y, Z; its angle follows the polarity
    // once the magnet has passed over the chip (see angleOf).
    const a = anglesOf(avg);
    if (!finite(a[angleKey()])) { setText('pos-fit', `The ${state.axis.toUpperCase()} angle needs ${state.axis.toUpperCase()} and Z selected.`); return; }
    state.ends[which] = { ax: a.ax, ay: a.ay, x: avg.x, y: avg.y, z: avg.z, n: avg.n };
    state.frame = 'ends';
    save();
    rebuildModel();
    if (model.ok) setPanel(false);   // both ends in: show the slide
  }
  $('pos-end-a').addEventListener('click', () => recordEnd('a'));
  $('pos-end-b').addEventListener('click', () => recordEnd('b'));
  $('pos-ends-clear').addEventListener('click', () => {
    if (!window.confirm('Forget both recorded ends?')) return;
    state.ends = { a: null, b: null };
    save();
    rebuildModel();
    renderTable();
  });

  travelInp.addEventListener('change', () => {
    const v = parseNum(travelInp.value);
    state.travel = finite(v) && v > 0 ? v : null;
    travelInp.value = state.travel ? String(state.travel) : '';
    save();
    rebuildModel();
  });

  $('pos-record').addEventListener('click', () => {
    const mm = parseNum(mmInp.value);
    if (!finite(mm)) { note('Type the magnet\'s distance from end A in mm first.'); return; }
    if (state.frame === 'ends' && !state.travel) { note('Enter the travel between the stops first: extra points are in mm.'); return; }
    const avg = averageRecent();
    if (!avg) { note('Measure first: press Start above, then record with the magnet held still at this position.'); return; }
    if (avg.clipped) {
      note('Not recorded: a channel is at full scale here, so the angle is wrong. Raise the magnet or lower GAINSEL_1PX, then record again.');
      return;
    }
    if (state.polarity === null) {
      note('Polarity not set yet: put the magnet over the chip once (or press Set zero there) before recording.');
      return;
    }
    const a = fieldAngles(avg, state.polarity);
    if (!finite(a[angleKey()])) { note(`The ${state.axis.toUpperCase()} angle needs ${state.axis.toUpperCase()} and Z selected.`); return; }
    state.points.push({ mm, ax: a.ax, ay: a.ay, x: avg.x, y: avg.y, z: avg.z, n: avg.n });
    save();
    rebuildModel();
    renderTable();
    note(`Recorded ${mm} mm at ${a[angleKey()].toFixed(2)}° (mean of ${avg.n} sample${avg.n === 1 ? '' : 's'}).`);
  });

  $('pos-clear').addEventListener('click', () => {
    if (!window.confirm('Remove all extra points?')) return;
    state.points = [];
    save();
    rebuildModel();
    renderTable();
  });

  $('pos-csv').addEventListener('click', () => {
    const row = (label, p) => {
      const an = anglesOf(p);
      return [label, finite(an.ax) ? an.ax.toFixed(4) : '', finite(an.ay) ? an.ay.toFixed(4) : '', p.x.toFixed(1), finite(p.y) ? p.y.toFixed(1) : '', p.z.toFixed(1), p.n ?? ''].join(',');
    };
    const fit = model?.fit;
    const lines = [
      '# MLX90396 slide calibration',
      `# Pixel ${state.pixel === 'avg' ? 'average' : state.pixel}, polarity ${state.polarity === null ? 'unset' : (state.polarity > 0 ? 'Z positive on top' : 'Z negative on top')}, along ${state.axis.toUpperCase()}`,
      `# Travel between the stops: ${state.travel ? `${state.travel} mm` : 'not given (positions in % of the travel)'}; positions are from end A`,
      '# Angles are raw (no zero applied), degrees',
      fit && fit.ok ? `# Dipole fit: h = ${Math.abs(fit.h).toFixed(4)}, x0 = ${fit.x0.toFixed(4)}, rms = ${fit.rms.toFixed(4)} (${unit()})` : '# Dipole fit: none',
      'position,angle_x_deg,angle_y_deg,x_counts,y_counts,z_counts,samples',
      ...(state.ends.a ? [row('end A', state.ends.a)] : []),
      ...(state.ends.b ? [row('end B', state.ends.b)] : []),
      ...state.points.slice().sort((a, b) => angleOf(a) - angleOf(b)).map(p => row(p.mm, p)),
    ];
    download(`mlx90396-position-${timestamp()}.csv`, lines.join('\r\n') + '\r\n', 'text/csv');
  });

  showPolarity();
  rebuildModel();
  renderTable();
  setPanel(!(model.ok || model.legacy));

  // --- Run bar: drives the Measurement tab's stream from here ---
  const runStart = $('pos-run-start');
  const runStop = $('pos-run-stop');
  const runSelect = $('pos-run-select');
  let measurement = null;

  function pixelKeys() {
    if (state.pixel === 'avg') return null;   // 4 pixels x 3 axes is more than 6 measurements
    const n = state.pixel;
    return [`X${n}`, `Y${n}`, `Z${n}`];
  }

  function renderRunBar() {
    if (!measurement) return;
    const chip = Boolean(ctx.chip());
    const running = measurement.running;
    runStart.disabled = !chip || running;
    runStop.disabled = !running;
    const keys = pixelKeys();
    runSelect.disabled = running || !keys;
    runSelect.textContent = keys ? `Select X, Y, Z of pixel ${state.pixel}` : 'Select X, Y, Z of this pixel';
    runSelect.title = keys ? '' : 'Pick one pixel: the average needs more than the six measurements one command can take. Choose the channels on the Measurement tab.';
    setText('pos-run-state', running ? 'Running' : chip ? 'Stopped' : 'Not connected');
    const chans = measurement.channels;
    setText('pos-run-channels', chans.length ? chans.join(' ') : 'no channels selected');
    // Say in the number card why there is no number, not only in the bar.
    if (!running) {
      setText('pos-big-label', chip ? 'Stopped' : 'Not connected');
      setText('pos-big', '--');
      hint(chip ? 'Press Start (top left) to measure.' : 'Connect the board first (Connection, top right).');
    }
  }

  // Start from here measures what this tab needs: if the Measurement tab is
  // set to other channels (the gradients for the joystick, say), the pixel's
  // X, Y, Z are selected first. Otherwise the tab stayed at "--" with only a
  // small note saying why (seen on the bench, 2026-11-30).
  runStart.addEventListener('click', () => {
    if (!measurement) return;
    const keys = pixelKeys();
    if (keys) {
      const [kx, ky, kz] = keys;
      const need = state.axis === 'y' ? [ky, kz] : [kx, kz];
      if (!need.every(k => measurement.channels.includes(k))) measurement.select(keys);
    }
    measurement.start();
  });
  runStop.addEventListener('click', () => measurement?.stop());
  runSelect.addEventListener('click', () => {
    const keys = pixelKeys();
    if (keys) measurement?.select(keys);   // the run bar shows the new channels
  });
  pixelSel.addEventListener('change', renderRunBar);
  ctx.onChange(renderRunBar);

  // The Measurement tab's own messages (nothing selected, a refused mode, a
  // stop on error) would be out of sight from here: show them in the bar too.
  const measNote = $('meas-note');
  new MutationObserver(() => setText('pos-run-note', measNote.textContent ? `· ${measNote.textContent}` : ''))
    .observe(measNote, { childList: true, characterData: true, subtree: true });

  return {
    sample,
    // The Measurement tab hands over its controls once it has built them.
    attach(m) {
      measurement = m;
      let wasRunning = m.running;
      m.onChange(() => {
        // A start or a stop drops the buffer: Record point after Stop must not
        // use samples from where the magnet was before (Single shot refills it).
        if (m.running !== wasRunning) recent = [];
        wasRunning = m.running;
        renderRunBar();
      });
      renderRunBar();
    },
  };
}
