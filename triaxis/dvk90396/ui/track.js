// The slide on the Position view, drawn to scale: the rail from end A to end
// B with its ticks, the two stops (lit once recorded), the chip where the
// fit puts it, and the magnet riding on the rail with its position above it.
// Drawing only: ui/position.js decides
// what to show and eases the magnet from sample to sample.

import { niceStep } from './plot.js';
import { drawBar } from './magnet-art.js';

const BG = '#030816';
const RAIL = '#334155';
const TICK = '#475569';
const INK = '#cbd5e1';
const INK_MUTED = '#9fb3c1';
const TABLE = '#3987e5';   // the table estimate: a marker, not the magnet, so it keeps the series blue
const CHIP = '#94a3b8';
const STOP_ON = '#e2e8f0';

/**
 * @param {HTMLCanvasElement} canvas
 * @param {object} s
 *   ok: calibrated; unit 'mm' | '%'; span: travel in unit
 *   chip: chip centre on the track (unit); pos: magnet (unit, eased) or NaN
 *   table: table position or NaN
 *   ends: { a, b } recorded; axis: 'X' | 'Y'; note: text for the empty state
 *   label: text above the magnet
 */
export function drawTrack(canvas, s) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = BG;
  g.fillRect(0, 0, w, h);

  // Sizes follow the card's height, so a tall card is not mostly empty.
  const k = Math.max(1, Math.min(1.8, h / 200));
  const fs = Math.round(11 * Math.min(k, 1.3));
  const font = (px, bold = false) => `${bold ? '600 ' : ''}${px}px ui-monospace, Consolas, monospace`;
  // The magnet's size; the rail ends leave room for half of it before each
  // stop, so a magnet at an end never covers the stop or its letter.
  const bw = 44 * k, bh = 30 * k;
  const stopGap = Math.round(bw / 2 + 6);
  const left = stopGap + 22, right = w - left;
  const railY = Math.round(h * 0.5) + 0.5;
  g.textBaseline = 'middle';

  // Header: what is drawn.
  g.font = font(fs);
  g.fillStyle = INK_MUTED;
  g.textAlign = 'left';
  g.fillText(`Slide along ${s.axis || 'X'}: end A → end B${s.ok ? ` (${s.unit})` : ''}`, 12, 14);

  // Rail.
  g.strokeStyle = RAIL; g.lineWidth = 4; g.lineCap = 'round';
  g.beginPath(); g.moveTo(left, railY); g.lineTo(right, railY); g.stroke();
  g.lineCap = 'butt';

  // End stops: lit once recorded.
  const stop = (x, name, on) => {
    g.fillStyle = on ? STOP_ON : RAIL;
    g.fillRect(x - 2.5, railY - 18 * k, 5, 36 * k);
    g.font = font(fs + 1, true);
    g.fillStyle = on ? INK : INK_MUTED;
    g.textAlign = 'center';
    g.fillText(name, x, railY - 18 * k - 10);
  };
  stop(left - stopGap, 'A', s.ends?.a);
  stop(right + stopGap, 'B', s.ends?.b);

  if (!s.ok) {
    g.font = font(fs);
    g.fillStyle = INK_MUTED; g.textAlign = 'center';
    g.fillText(s.note || 'Record end A and end B to place the magnet', (left + right) / 2, railY + 30 * k);
    return;
  }

  const span = s.span;
  const xOf = v => left + (v / span) * (right - left);
  const clampX = v => Math.max(left, Math.min(right, xOf(v)));

  // Ticks and their values under the rail.
  const step = niceStep(span, Math.max(2, Math.floor((right - left) / 64)));
  const lab = v => (s.unit === '%' ? `${Math.round(v)}` : `${Number(v.toFixed(2))}`);
  g.strokeStyle = TICK; g.lineWidth = 1;
  g.font = font(fs);
  g.fillStyle = INK_MUTED;
  g.textAlign = 'center';
  for (let i = 0; i * step <= span + 1e-9; i++) {
    const v = i * step, x = Math.round(xOf(v)) + 0.5;
    g.beginPath(); g.moveTo(x, railY + 4); g.lineTo(x, railY + 9); g.stroke();
    if (xOf(span) - x > 24) g.fillText(lab(v), x, railY + 19);
  }
  g.fillText(lab(span), right, railY + 19);

  // The chip, under the rail where the fit puts it, with a guide up to it.
  const chipIn = s.chip >= 0 && s.chip <= span;
  const cx = clampX(s.chip);
  const chipY = railY + 42 * k;
  g.strokeStyle = CHIP; g.lineWidth = 1; g.setLineDash([3, 3]);
  g.beginPath(); g.moveTo(cx, railY + 4); g.lineTo(cx, chipY - 7 * k); g.stroke();
  g.setLineDash([]);
  g.fillStyle = CHIP;
  g.fillRect(cx - 6 * k, chipY - 6 * k, 12 * k, 12 * k);
  g.fillStyle = INK_MUTED; g.textAlign = 'center';
  g.fillText(chipIn ? 'chip' : (s.chip < 0 ? '‹ chip' : 'chip ›'), cx, chipY + 6 * k + 11);

  // The magnet, in cross-section, riding on the rail (golden pole on top).
  const by = railY - 3 - bh;
  if (Number.isFinite(s.table)) {
    const tx = clampX(s.table), ty = by - 22 * k, d = 5 * k;
    g.strokeStyle = TABLE; g.lineWidth = 2;
    g.beginPath(); g.moveTo(tx, ty - d); g.lineTo(tx + d, ty); g.lineTo(tx, ty + d); g.lineTo(tx - d, ty); g.closePath(); g.stroke();
  }
  if (Number.isFinite(s.pos)) {
    const tol = span * 0.02;   // as ui/position.js: within 2% of a stop is at the end
    const out = s.pos < -tol || s.pos > span + tol;
    const mx = clampX(s.pos);
    drawBar(g, mx - bw / 2, by, bw, bh, { hollow: out });
    if (!out) {
      // The measured point: the magnet's centre, marked through the block
      // and down across the rail to the ruler, with a caret on the scale.
      const px = Math.round(mx) + 0.5;
      g.strokeStyle = INK; g.lineWidth = 1;
      g.beginPath(); g.moveTo(px, by + 3); g.lineTo(px, railY + 7); g.stroke();
      g.fillStyle = INK;
      g.beginPath(); g.moveTo(px, railY + 5); g.lineTo(px + 4, railY + 11); g.lineTo(px - 4, railY + 11); g.closePath(); g.fill();
    }
    // The value rides above the block; kept inside the canvas at the ends.
    if (s.label) {
      g.font = font(fs + 1, true);
      const tw = g.measureText(s.label).width;
      const lx = Math.max(tw / 2 + 4, Math.min(w - tw / 2 - 4, mx));
      g.fillStyle = INK; g.textAlign = 'center';
      g.fillText(s.label, lx, by - 12);
    }
  }
}
