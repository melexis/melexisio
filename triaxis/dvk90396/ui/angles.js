// Angles tab: the magnet's angle three ways, Legacy and SFI side by side.
// What it shows follows the magnet picked (ctx.magnet, ../magnets.js):
//   joystick:              the deflection from the zero (X from α, Y from β)
//                          on a round pad;
//   knob, slider, off-axis: one angle per side, from its own zero, on a dial.
// In both: numbers, the pad or dial, and the angle over time. A magnet with a
// push (joystick, knob) also says when it is pushed.
//
// No loop of its own: it listens to the Joystick Calibration loop through
// ctx.joystick (ui/calibration.js), which reads every channel any magnet
// needs (the 12 pixel channels and X02 Z02 Y13 Z13). For the joystick the
// zero, the constants, the SFI formula and the gains are that tab's.
//
// Colours: Legacy red #ef4444 and SFI green #10b981, the SFI demo's radar
// colours (mlx90396-voxdale/sfi_demo.js) and this page's Calibration Tuning
// radars. Red and green merge for red-green colour blindness, so a shape
// (circle / square) on the pad, a line pattern per series in the plot and
// the labels keep them apart: nothing is told apart by colour alone.

import { $, setText, loadPref, savePref } from './common.js';
import { initPlot } from './plot.js';
import { deflection, padPoint, formatDeg, wrapDelta } from '../angles.js';
import { dialAngles, isPushed, formulaLines } from '../magnets.js';
import { drawDisc } from './magnet-art.js';

const LEGACY_COLOR = '#ef4444';   // as the SFI demo's Legacy radar (sfi_demo.js)
const SFI_COLOR = '#10b981';      // as the SFI demo's SFI radar
const PLOT_BG = '#030816';
const RING = '#1e293b';
const RING_TICK = '#475569';
const POINTER = '#e2e8f0';
const INK_MUTED = '#9fb3c1';
const TRAIL = 30;          // frames of trail behind each point
const SCALES = [15, 30, 45, 60, 90];
const STICK_SERIES = ['Legacy X', 'Legacy Y', 'SFI X', 'SFI Y'];
const DIAL_SERIES = ['Legacy θ', 'SFI θ'];
const DASH = { 'Legacy X': null, 'Legacy Y': [6, 4], 'SFI X': [2, 3], 'SFI Y': [10, 3], 'Legacy θ': null, 'SFI θ': [6, 4] };
// Push: rise above the strength at Zero. Starting values (the voxdale page
// uses 6 mT on its legacy side); check them on the bench.
const PUSH_DEFAULTS = { legacy: 6, sfi: 5 };

// An angle as text with a real minus sign ("−171.2°").
const degText = v => `${v.toFixed(1).replace('-', '−')}°`;

const SIDES = [
  { key: 'std', id: 'legacy', name: 'Legacy', color: LEGACY_COLOR, shape: 'circle', magUnit: 'mT', magDigits: 1 },
  { key: 'sfi', id: 'sfi', name: 'SFI', color: SFI_COLOR, shape: 'square', magUnit: 'mT/mm', magDigits: 2 },
];

export function initAnglesTab(ctx) {
  const joy = ctx.joystick;
  const magnet = ctx.magnet;
  const pad = $('ang-pad');
  const scaleSel = $('ang-scale');
  const saved = Number(loadPref('angScale', 60));
  scaleSel.value = String(SCALES.includes(saved) ? saved : 60);
  const scale = () => Number(scaleSel.value) || 60;
  const isDial = () => magnet.info.kind === 'dial';
  const key = () => `${magnet.id}:${magnet.plane}`;

  const savedPush = loadPref('angPush', PUSH_DEFAULTS) || {};
  const push = {
    legacy: savedPush.legacy > 0 ? savedPush.legacy : PUSH_DEFAULTS.legacy,
    sfi: savedPush.sfi > 0 ? savedPush.sfi : PUSH_DEFAULTS.sfi,
  };
  // Per magnet (and plane): the raw angles and the push strengths at Zero.
  const zeros = new Map();
  const trails = { legacy: [], sfi: [] };   // stick: { x, y }; dial: { a } (degrees from zero)
  const last = { legacy: null, sfi: null };
  let lastFrame = null;
  let padDirty = true;
  let wasRunning = false;

  const plot = initPlot({
    prefix: 'ang-plot',
    prefKey: 'anglePlot',
    styleOf: k => ({ color: k.startsWith('Legacy') ? LEGACY_COLOR : SFI_COLOR, dash: DASH[k] ?? null }),
    fixedRange: () => (isDial() ? [-180, 180] : [-scale(), scale()]),
    limits: [],
    minSpan: 2,
    format: v => formatDeg(v, 1),
    noun: 'frames',
    countLabel: 'frame #',
    csvName: 'mlx90396-angles',
    csvHeader: 'Frame',
    empty: '',
  });

  // --- The magnet picked: labels, series, what the pad draws ---
  function applyMagnet() {
    const dial = isDial();
    const m = magnet.info;
    plot.setChannels(dial ? DIAL_SERIES : STICK_SERIES);
    trails.legacy.length = 0; trails.sfi.length = 0;
    last.legacy = null; last.sfi = null;
    for (const side of SIDES) {
      $(`ang-${side.id}-xl`).innerHTML = dial ? 'Angle <small>from zero</small>' : 'X <small>from &alpha;</small>';
      $(`ang-${side.id}-yl`).innerHTML = 'Y <small>from &beta;</small>';
      $(`ang-${side.id}-y`).parentElement.hidden = dial;
      setText(`ang-${side.id}-al`, dial ? 'θ' : 'α');
      setText(`ang-${side.id}-bl`, dial ? 'zero' : 'β');
      for (const s of ['x', 'y', 'a', 'b']) setText(`ang-${side.id}-${s}`, '--');
      const card = $(`ang-${side.id}-state`).closest('.angle-card');
      card.dataset.state = '';
      setText(`ang-${side.id}-state`, '');
    }
    const lines = formulaLines(magnet.id, magnet.plane);
    setText('ang-legacy-formula', lines ? lines.legacy[0].replace('θ = ', '') : '');
    $('ang-scale-wrap').hidden = dial;
    $('ang-leg-magnet').hidden = !dial;
    $('ang-leg-sfi').hidden = dial;
    setText('ang-pad-note', dial ? '0° up, + anticlockwise (seen from above)' : 'hollow: beyond the rim');
    $('ang-pad-note').title = dial ? 'Angles from the zero, as seen from above the chip.' : 'A point beyond the rim is drawn hollow, on the rim, in its own direction.';
    $('ang-push-set').hidden = !m.push;
    $('ang-push-gauge').hidden = !m.push;
    showGauge({ legacy: null, sfi: null }, false);
    $('ang-pad').closest('section').setAttribute('aria-label', dial ? 'Magnet angle' : 'Stick position');
    padDirty = true;
    showState();
  }
  magnet.onChange(applyMagnet);

  scaleSel.addEventListener('change', () => {
    savePref('angScale', scale());
    padDirty = true;
    plot.redraw();
  });

  for (const side of ['legacy', 'sfi']) {
    const inp = $(`ang-push-${side}`);
    inp.value = String(push[side]);
    inp.addEventListener('change', () => {
      const v = parseFloat(inp.value);
      if (!(v > 0)) { inp.value = String(push[side]); return; }
      push[side] = v;
      savePref('angPush', push);
      joy.setPressRise(push.sfi);
    });
  }
  // The Joystick view's Press uses the SFI threshold too.
  joy.setPressRise(push.sfi);

  // --- Controls: the Joystick Calibration loop's own ---
  $('ang-start').addEventListener('click', () => joy.start());
  $('ang-stop').addEventListener('click', () => joy.stop());
  $('ang-zero').addEventListener('click', () => {
    if (!isDial()) joy.zero();
    if (!lastFrame) { showState(); return; }
    // Dial magnets: the angles now are the zero. Every magnet: the push
    // strengths now are the rest.
    const d = dialAngles(magnet.id, magnet.plane, lastFrame.field);
    zeros.set(key(), {
      legacy: d.legacy.has ? d.legacy.angle : NaN,
      sfi: d.sfi.has ? d.sfi.angle : NaN,
      rest: { legacy: d.legacy.push, sfi: d.sfi.push },
    });
    trails.legacy.length = 0; trails.sfi.length = 0;
    showState();
  });

  function zeroText() {
    if (!isDial()) return joy.zeroText();
    const z = zeros.get(key());
    if (!z) return 'no zero yet: raw angles (press Zero Position with the magnet at rest)';
    const f = v => (Number.isFinite(v) ? degText(v) : '--');
    return `zero at Legacy ${f(z.legacy)}, SFI ${f(z.sfi)}`;
  }

  function showState() {
    const running = joy.running;
    $('ang-stop').disabled = !running;
    if (running) $('ang-start').disabled = true;
    if (running && !wasRunning) { trails.legacy.length = 0; trails.sfi.length = 0; padDirty = true; }
    wasRunning = running;
    setText('ang-status', `${running ? 'Running' : 'Stopped'} · ${zeroText()}`);
    if (isDial()) {
      const lines = formulaLines(magnet.id, magnet.plane);
      setText('ang-sfi-formula', lines.sfi[0].replace('θ = ', ''));
    } else {
      setText('ang-sfi-formula', joy.formula === 'normal' ? '(Normal)' : '(Enhanced)');
    }
  }
  joy.onState(showState);
  ctx.onChange(showState);

  // --- One frame ---
  function sideState(card, id, state, text) {
    if (card.dataset.state === state && $(`ang-${id}-state`).textContent === text) return;
    card.dataset.state = state;
    setText(`ang-${id}-state`, text);
  }

  // The push gauge: per side, the rise above rest as a fraction of that
  // side's threshold (null: no rest yet). Full height is 1.5 thresholds, the
  // line sits at 1 (2/3 up, in dvk.css).
  const GAUGE_FULL = 1.5;
  let gaugeSaid = '';
  function showGauge(frac, pushedAny) {
    const gauge = $('ang-push-gauge');
    for (const side of SIDES) {
      const f = frac[side.id];
      const h = Number.isFinite(f) ? Math.min(Math.max(f / GAUGE_FULL, 0), 1) : 0;
      $(`ang-push-${side.id}-fill`).style.height = `${(h * 100).toFixed(1)}%`;
    }
    const pushed = String(Boolean(pushedAny));
    if (gauge.dataset.pushed !== pushed) gauge.dataset.pushed = pushed;
    setText('ang-push-label', pushedAny ? 'Pushed' : 'Push');
    const pct = f => `${Math.max(0, Math.round(f * 100))} %`;
    const said = SIDES.every(s => !Number.isFinite(frac[s.id]))
      ? 'Push: press Zero Position with the magnet at rest first'
      : `Push${pushedAny ? 'ed' : ''}: ${SIDES.map(s => `${s.name} ${Number.isFinite(frac[s.id]) ? pct(frac[s.id]) : '--'}`).join(', ')} of the threshold`;
    if (said !== gaugeSaid) {
      gaugeSaid = said;
      gauge.setAttribute('aria-label', said);
      gauge.title = `${said}. The line is the threshold (Push at, in the run bar).`;
    }
  }

  const NO_MAGNET = 'No magnet: the field is too weak for an angle.';
  const CLIPPED = 'Clipped: a channel is at full scale (±2047), so this angle is wrong. Raise the magnet or lower the gain.';

  joy.onFrame(frame => {
    lastFrame = frame;
    const dial = isDial();
    const values = {};
    const z = zeros.get(key());
    const d = frame.field ? dialAngles(magnet.id, magnet.plane, frame.field) : null;
    const gauge = { legacy: null, sfi: null };
    let pushedAny = false;
    for (const side of SIDES) {
      const card = $(`ang-${side.id}-state`).closest('.angle-card');
      const clipped = frame[side.key].clipped;
      const r = v => (Number.isFinite(v) ? Math.round(v * 100) / 100 : NaN);
      const sd = d?.[side.id];
      // The push strength and its rest: the knob's from magnets.js and this
      // view's Zero; the joystick's from every channel of the side (|B|,
      // |∇B|: tilt only turns the field between them) and the shared Zero.
      const strength = dial ? sd?.push : frame[side.key].mag;
      const restOf = dial ? z?.rest?.[side.id] : frame.rest?.[side.key];
      const pushed = magnet.info.push && (dial ? sd : true) ? isPushed(strength, restOf, push[side.id]) : null;
      const pushText = pushed ? `Pushed: the field is ${(strength - restOf).toFixed(1)} ${side.magUnit} above rest.` : '';
      if (pushed !== null) gauge[side.id] = (strength - restOf) / push[side.id];
      if (pushed) pushedAny = true;

      if (dial) {
        const has = Boolean(sd?.has);
        const ok = has && !clipped;
        const zero = Number.isFinite(z?.[side.id]) ? z[side.id] : 0;
        const rel = ok ? wrapDelta(sd.angle, zero) : NaN;
        setText(`ang-${side.id}-x`, formatDeg(rel));
        setText(`ang-${side.id}-a`, has ? degText(sd.angle) : '--');
        setText(`ang-${side.id}-b`, Number.isFinite(z?.[side.id]) ? degText(z[side.id]) : '--');
        setText(`ang-${side.id}-mag`, sd && Number.isFinite(sd.mag) ? `${sd.mag.toFixed(side.magDigits)} ${side.magUnit}` : '--');
        sideState(card, side.id, !has ? 'none' : clipped ? 'clipped' : pushed ? 'pushed' : '',
          !has ? NO_MAGNET : clipped ? CLIPPED : pushText);
        last[side.id] = ok ? { a: rel, pushed } : null;
        trails[side.id].push(ok ? { a: rel } : null);
        values[`${side.name} θ`] = r(rel);
      } else {
        const s = frame[side.key];
        const ok = s.has && !clipped;
        const defl = ok ? deflection(s.alpha, s.beta, frame.zero[side.key]) : { x: NaN, y: NaN };
        setText(`ang-${side.id}-x`, formatDeg(defl.x));
        setText(`ang-${side.id}-y`, formatDeg(defl.y));
        setText(`ang-${side.id}-a`, s.has && Number.isFinite(s.alpha) ? `${s.alpha.toFixed(1)}°` : '--');
        setText(`ang-${side.id}-b`, s.has && Number.isFinite(s.beta) ? `${s.beta.toFixed(1)}°` : '--');
        setText(`ang-${side.id}-mag`, Number.isFinite(s.mag) ? `${s.mag.toFixed(side.magDigits)} ${side.magUnit}` : '--');
        sideState(card, side.id, !s.has ? 'none' : clipped ? 'clipped' : pushed ? 'pushed' : '',
          !s.has ? NO_MAGNET : clipped ? CLIPPED : pushText);
        last[side.id] = ok ? { ...defl, pushed } : null;
        trails[side.id].push(ok ? defl : null);
        values[`${side.name} X`] = r(defl.x);
        values[`${side.name} Y`] = r(defl.y);
      }
      if (trails[side.id].length > TRAIL) trails[side.id].shift();
    }
    plot.push(values);
    if (magnet.info.push) showGauge(gauge, pushedAny);
    padDirty = true;
  });

  // --- Drawing ---
  function marker(g, side, px, py, size, hollow) {
    g.lineWidth = 2;
    g.beginPath();
    if (side.shape === 'circle') g.arc(px, py, size, 0, Math.PI * 2);
    else g.rect(px - size, py - size, size * 2, size * 2);
    if (hollow) {
      g.strokeStyle = side.color;
      g.lineWidth = 2.5;
      g.stroke();
    } else {
      g.fillStyle = side.color;
      g.fill();
      g.strokeStyle = PLOT_BG;   // a ring of the surface, so overlapping points stay apart
      g.stroke();
    }
  }

  function prepare() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = pad.clientWidth, h = pad.clientHeight;
    if (!w || !h) return null;
    if (pad.width !== Math.round(w * dpr) || pad.height !== Math.round(h * dpr)) {
      pad.width = Math.round(w * dpr);
      pad.height = Math.round(h * dpr);
    }
    const g = pad.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const radius = Math.min(w, h) / 2 - 9;   // room for a marker on the rim
    if (radius < 12) return null;             // a canvas squeezed mid-layout: nothing to draw yet
    const cx = w / 2, cy = h / 2;
    g.fillStyle = PLOT_BG;
    g.beginPath(); g.arc(cx, cy, radius, 0, Math.PI * 2); g.fill();
    g.strokeStyle = RING;
    g.lineWidth = 1;
    return { g, cx, cy, radius };
  }

  function drawPad() {
    const c = prepare();
    if (!c) return;
    const { g, cx, cy, radius } = c;
    const full = scale();
    for (const f of [0.25, 0.5, 0.75, 1]) { g.beginPath(); g.arc(cx, cy, radius * f, 0, Math.PI * 2); g.stroke(); }
    g.beginPath();
    g.moveTo(cx - radius, cy); g.lineTo(cx + radius, cy);
    g.moveTo(cx, cy - radius); g.lineTo(cx, cy + radius);
    g.stroke();

    // Labels inside the rim, as on the radars, so nothing is cut at the edge.
    g.fillStyle = INK_MUTED;
    g.font = '11px ui-monospace, Consolas, monospace';
    g.textBaseline = 'middle';
    g.textAlign = 'right'; g.fillText(`X +${full}°`, cx + radius - 8, cy - 9);
    g.textAlign = 'left';  g.fillText(`X −${full}°`, cx - radius + 8, cy - 9);
    g.textAlign = 'left';
    g.fillText(`Y +${full}°`, cx + 6, cy - radius + 12);
    g.fillText(`Y −${full}°`, cx + 6, cy + radius - 12);
    g.fillText(`${full / 2}°`, cx + radius / 2 + 4, cy + 9);

    const at = p => ({ x: cx + p.u * radius, y: cy - p.v * radius });
    // Trails first, faint, so the live points sit on top.
    for (const side of SIDES) {
      const pts = trails[side.id];
      g.strokeStyle = side.color;
      g.lineWidth = 1.5;
      let prev = null;
      pts.forEach((d, i) => {
        const p = d && padPoint(d.x, d.y, full);
        if (p && prev) {
          g.globalAlpha = 0.08 + 0.4 * (i / pts.length);
          const a = at(prev), b = at(p);
          g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke();
        }
        prev = p;
      });
      g.globalAlpha = 1;
    }
    const said = [];
    for (const side of SIDES) {
      const d = last[side.id];
      const p = d && padPoint(d.x, d.y, full);
      if (!p) { said.push(`${side.name}: no angle`); continue; }
      const { x, y } = at(p);
      marker(g, side, x, y, side.shape === 'circle' ? 6.5 : 5.5, p.out);
      said.push(`${side.name}: X ${formatDeg(d.x)}, Y ${formatDeg(d.y)}${p.out ? ' (beyond the rim)' : ''}${d.pushed ? ', pushed' : ''}`);
    }
    pad.setAttribute('aria-label', `Stick position, ±${full}°. ${said.join('; ')}`);
  }

  // The dial: 0° up, positive anticlockwise, as atan2 turns seen from above
  // the chip (Z towards the viewer). One magnet, a golden/black diametric
  // disc (the twist demo's colours, N charcoal, S gold) whose N side points
  // along the SFI angle; the Legacy angle is a dot on the rim to
  // compare against. Both values are on the side cards.
  function drawDial() {
    const c = prepare();
    if (!c) return;
    const { g, cx, cy, radius } = c;
    g.beginPath(); g.arc(cx, cy, radius, 0, Math.PI * 2); g.stroke();
    // Degree scale: a tick every 10°, longer every 30°, longest every 90°.
    const dir = a => { const r = (a * Math.PI) / 180; return { dx: -Math.sin(r), dy: -Math.cos(r) }; };
    for (let a = -170; a <= 180; a += 10) {
      const { dx, dy } = dir(a);
      const len = a % 90 === 0 ? 12 : a % 30 === 0 ? 8 : 4;
      g.strokeStyle = a % 30 === 0 ? INK_MUTED : RING_TICK;
      g.lineWidth = a % 90 === 0 ? 1.5 : 1;
      g.beginPath();
      g.moveTo(cx + dx * radius, cy + dy * radius);
      g.lineTo(cx + dx * (radius - len), cy + dy * (radius - len));
      g.stroke();
    }
    g.fillStyle = INK_MUTED;
    g.font = '11px ui-monospace, Consolas, monospace';
    g.textBaseline = 'middle';
    g.textAlign = 'center';
    const lab = (a, text) => { const { dx, dy } = dir(a); g.fillText(text, cx + dx * (radius - 24), cy + dy * (radius - 24)); };
    const every = radius >= 120 ? 30 : 90;   // a small dial labels only the quarters
    for (let a = -180 + every; a <= 180; a += every) lab(a, a === 180 ? '±180°' : `${a > 0 ? '+' : a < 0 ? '−' : ''}${Math.abs(a)}°`);

    const sfi = last.sfi, legacy = last.legacy;
    const pushedAny = SIDES.some(s => last[s.id]?.pushed);
    const rm = radius * (every === 30 ? 0.52 : 0.5);
    const point = a => { const { dx, dy } = dir(a); return { x: cx + dx * radius, y: cy + dy * radius }; };
    const said = [];
    if (sfi) {
      drawDisc(g, cx, cy, rm, sfi.a, { ring: pushedAny });
      // A pointer from the N side to the scale, to read the angle.
      const { dx, dy } = dir(sfi.a);
      g.strokeStyle = POINTER; g.lineWidth = 2;
      g.beginPath(); g.moveTo(cx + dx * (rm + 3), cy + dy * (rm + 3)); g.lineTo(cx + dx * (radius - 14), cy + dy * (radius - 14)); g.stroke();
      const tip = point(sfi.a), side = { x: -dy, y: dx };
      const base = { x: cx + dx * (radius - 14), y: cy + dy * (radius - 14) };
      g.fillStyle = POINTER;
      g.beginPath(); g.moveTo(tip.x, tip.y); g.lineTo(base.x + side.x * 6, base.y + side.y * 6); g.lineTo(base.x - side.x * 6, base.y - side.y * 6); g.closePath(); g.fill();
      said.push(`magnet at the SFI angle ${formatDeg(sfi.a)}${sfi.pushed ? ', pushed' : ''}`);
    } else {
      g.fillStyle = INK_MUTED;
      g.fillText('No SFI angle', cx, cy);
      said.push('SFI: no angle');
    }
    if (legacy) {
      const p = point(legacy.a);
      marker(g, SIDES[0], p.x, p.y, 5.5, false);
      said.push(`Legacy ${formatDeg(legacy.a)}${legacy.pushed ? ', pushed' : ''}`);
    } else said.push('Legacy: no angle');
    if (pushedAny) { g.fillStyle = '#e2e8f0'; g.fillText('pushed', cx, cy + rm + 14); }
    pad.setAttribute('aria-label', `Magnet angle from the zero: ${said.join('; ')}`);
  }

  function frameLoop() {
    if (padDirty && pad.offsetParent !== null) {
      padDirty = false;
      if (isDial()) drawDial(); else drawPad();
    }
    requestAnimationFrame(frameLoop);
  }
  requestAnimationFrame(frameLoop);
  window.addEventListener('resize', () => { padDirty = true; });
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => { padDirty = true; }).observe(pad);

  applyMagnet();
}
