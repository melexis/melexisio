// The slide on the Position tab, drawn to scale: the rail from end A to end
// B with its ticks, the chip where the fit puts it, the measured field
// direction as an arrow at the chip, and the magnet (with a faint trail).
// Drawing only; ui/position.js decides what to show.

import { niceStep } from './plot.js';

const BG = '#030816';
const RAIL = '#334155';
const TICK = '#475569';
const INK = '#cbd5e1';
const INK_MUTED = '#9fb3c1';
const MAGNET = '#3987e5';
const CHIP = '#94a3b8';
const ARROW = '#e2e8f0';

/**
 * @param {HTMLCanvasElement} canvas
 * @param {object} s
 *   ok: calibrated (ends recorded); unit 'mm' | '%'; span: travel in unit
 *   chip: chip centre on the track (unit), pos / table: positions or NaN
 *   trail: recent positions, oldest first; angle: field angle (deg) or NaN
 *   note: a line of text for the empty state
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
  g.clearRect(0, 0, w, h);
  g.fillStyle = BG;
  g.fillRect(0, 0, w, h);

  const left = 40, right = w - 40;
  // Sizes follow the card's height, so a tall card is not mostly empty.
  const k = Math.max(1, Math.min(2, h / 180));
  const railY = Math.round(h * 0.42) + 0.5;
  const chipY = railY + 26 * k;
  g.font = `${Math.round(11 * Math.min(k, 1.3))}px ui-monospace, Consolas, monospace`;
  g.textBaseline = 'middle';

  const fieldArrow = (cx, angle) => {
    if (!Number.isFinite(angle)) return;
    // 0° points straight up at the magnet; positive leans toward +X (end B).
    const a = (angle * Math.PI) / 180, len = 30 * k;
    const tx = cx + Math.sin(a) * len, ty = chipY - 8 - Math.cos(a) * len;
    g.strokeStyle = ARROW; g.fillStyle = ARROW; g.lineWidth = 2;
    g.beginPath(); g.moveTo(cx, chipY - 8); g.lineTo(tx, ty); g.stroke();
    const back = a + Math.PI;
    g.beginPath();
    g.moveTo(tx, ty);
    g.lineTo(tx + Math.sin(back - 0.45) * 8, ty - Math.cos(back - 0.45) * 8);
    g.lineTo(tx + Math.sin(back + 0.45) * 8, ty - Math.cos(back + 0.45) * 8);
    g.closePath(); g.fill();
  };
  const chipAt = (cx, label) => {
    const c = 7 * k;
    g.fillStyle = CHIP;
    g.fillRect(cx - c, chipY - c, 2 * c, 2 * c);
    g.fillStyle = INK_MUTED; g.textAlign = 'center';
    g.fillText(label, cx, chipY + c + 11);
  };

  // Rail and end stops.
  g.strokeStyle = RAIL; g.lineWidth = 4; g.lineCap = 'round';
  g.beginPath(); g.moveTo(left, railY); g.lineTo(right, railY); g.stroke();
  g.lineCap = 'butt';
  g.fillStyle = RAIL;
  g.fillRect(left - 8, railY - 16, 5, 32);
  g.fillRect(right + 3, railY - 16, 5, 32);
  // A and B above where the magnet sits, so it never covers them.
  g.fillStyle = INK; g.textAlign = 'center';
  g.fillText('A', left - 6, railY - 20 * k - 12);
  g.fillText('B', right + 6, railY - 20 * k - 12);

  if (!s.ok) {
    // Not calibrated: the chip in the middle and the field direction only.
    chipAt((left + right) / 2, 'chip');
    fieldArrow((left + right) / 2, s.angle);
    g.fillStyle = INK_MUTED; g.textAlign = 'center';
    g.fillText(s.note || 'Record both ends to place the magnet', (left + right) / 2, 16);
    return;
  }

  const span = s.span;
  const xOf = v => left + (v / span) * (right - left);
  // Ticks under the rail.
  const step = niceStep(span, Math.max(2, Math.floor((right - left) / 70)));
  g.strokeStyle = TICK; g.lineWidth = 1; g.fillStyle = INK_MUTED; g.textAlign = 'center';
  for (let i = 0; i * step <= span + 1e-9; i++) {
    const v = i * step, x = Math.round(xOf(v)) + 0.5;
    g.beginPath(); g.moveTo(x, railY + 4); g.lineTo(x, railY + 9); g.stroke();
  }
  const lab = v => (s.unit === '%' ? `${Math.round(v)}%` : `${Number(v.toFixed(2))}`);
  g.fillText(lab(0), left, railY + 19);
  g.textAlign = 'right';   // the end label ends at the stop, so it is never cut off
  g.fillText(`${lab(span)}${s.unit === 'mm' ? ' mm' : ''}`, right + 8, railY + 19);

  // The chip where the fit puts it (clamped to the drawing, labelled if off).
  const chipIn = s.chip >= 0 && s.chip <= span;
  const cx = Math.max(left, Math.min(right, xOf(s.chip)));
  chipAt(cx, chipIn ? 'chip' : (s.chip < 0 ? '‹ chip' : 'chip ›'));
  fieldArrow(cx, s.angle);

  // Trail, then the table marker, then the magnet on top.
  const trail = s.trail || [];
  trail.forEach((v, i) => {
    if (!Number.isFinite(v)) return;
    g.globalAlpha = 0.06 + 0.3 * (i / trail.length);
    g.fillStyle = MAGNET;
    g.beginPath(); g.arc(Math.max(left, Math.min(right, xOf(v))), railY - 13 * k, 2.5, 0, Math.PI * 2); g.fill();
  });
  g.globalAlpha = 1;
  if (Number.isFinite(s.table)) {
    const tx = Math.max(left, Math.min(right, xOf(s.table))), ty = railY - 13 * k - 22 * k, d = 6 * k;
    g.strokeStyle = MAGNET; g.lineWidth = 2;
    g.beginPath(); g.moveTo(tx, ty - d); g.lineTo(tx + d, ty); g.lineTo(tx, ty + d); g.lineTo(tx - d, ty); g.closePath(); g.stroke();
  }
  if (Number.isFinite(s.pos)) {
    const tol = span * 0.02;   // as ui/position.js: within 2% of a stop is at the end
    const out = s.pos < -tol || s.pos > span + tol;
    const mx = Math.max(left, Math.min(right, xOf(s.pos)));
    const bw = 24 * k, bh = 14 * k, by = railY - 13 * k - bh / 2;
    g.beginPath(); g.rect(mx - bw / 2, by, bw, bh);
    if (out) {
      g.strokeStyle = MAGNET; g.lineWidth = 2.5; g.stroke();
      g.fillStyle = INK; g.textAlign = s.pos < 0 ? 'left' : 'right';
      g.fillText(s.pos < 0 ? '‹ beyond A' : 'beyond B ›', s.pos < 0 ? left : right, 16);
    } else {
      g.fillStyle = MAGNET; g.fill();
      g.strokeStyle = BG; g.lineWidth = 2; g.stroke();
    }
  }
}
