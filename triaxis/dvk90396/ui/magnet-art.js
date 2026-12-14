// How a magnet is drawn on this page, in the colours of the twist demo
// (triaxis/mlx90396/index.html .magnet-disk, sfi_demo.js): N dark charcoal,
// S gold, a dark rim with a faint white inner ring. Used wherever a magnet
// itself is shown (the dial's diametric disc, the slide's bar). Points,
// markers and plot lines keep their own colours.
// Drawing only, on a 2D canvas context already scaled to CSS pixels.

export const MAGNET_S = '#EAA320';      // gold
export const MAGNET_N = '#1E242B';      // dark charcoal
export const MAGNET_RIM = '#1A1F26';
export const MAGNET_INNER = 'rgba(255,255,255,0.2)';

/**
 * A diametrically magnetised disc seen from above, turned so its N half
 * points along `deg` (0° up, positive anticlockwise, as the dial), as the
 * twist demo's disc: "the north side tracks the orientation".
 */
export function drawDisc(g, cx, cy, r, deg, { ring = false } = {}) {
  const a = -Math.PI / 2 - (deg * Math.PI) / 180;   // canvas angle of the N pole's middle
  g.save();
  g.beginPath(); g.arc(cx, cy, r, a - Math.PI / 2, a + Math.PI / 2); g.closePath();
  g.fillStyle = MAGNET_N; g.fill();
  g.beginPath(); g.arc(cx, cy, r, a + Math.PI / 2, a + Math.PI * 1.5); g.closePath();
  g.fillStyle = MAGNET_S; g.fill();
  // The rim (4 px) and the faint inner ring, as .magnet-disk.
  const bw = Math.max(2, Math.min(4, r / 25));
  g.beginPath(); g.arc(cx, cy, r - bw / 2, 0, Math.PI * 2);
  g.lineWidth = bw; g.strokeStyle = MAGNET_RIM; g.stroke();
  g.beginPath(); g.arc(cx, cy, r - bw - 1.5, 0, Math.PI * 2);
  g.lineWidth = 3; g.strokeStyle = MAGNET_INNER; g.stroke();
  if (ring) {   // pushed
    g.beginPath(); g.arc(cx, cy, r + 2, 0, Math.PI * 2);
    g.lineWidth = 3; g.strokeStyle = '#ffffff'; g.stroke();
  }
  // N and S on their halves, upright.
  const fs = Math.max(11, Math.round(r * 0.32));
  g.font = `800 ${fs}px system-ui, sans-serif`;
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.shadowColor = 'rgba(0,0,0,0.6)'; g.shadowBlur = 4; g.shadowOffsetY = 2;
  g.fillStyle = '#ffffff';
  const d = r * 0.5, ux = Math.cos(a), uy = Math.sin(a);
  g.fillText('N', cx + ux * d, cy + uy * d);
  g.fillText('S', cx - ux * d, cy - uy * d);
  g.restore();
}

/**
 * The slide's magnet in cross-section: magnetised through its height, so one
 * pole on top (S, gold) and the other underneath (N, charcoal). Hollow (gold
 * outline) when it is drawn at a stop it has gone past.
 */
export function drawBar(g, x, y, w, h, { hollow = false } = {}) {
  const shape = () => {
    g.beginPath();
    if (g.roundRect) g.roundRect(x, y, w, h, 3); else g.rect(x, y, w, h);
  };
  g.save();
  if (hollow) {
    shape();
    g.strokeStyle = MAGNET_S; g.lineWidth = 2.5; g.stroke();
    g.restore();
    return;
  }
  shape(); g.clip();
  g.fillStyle = MAGNET_S; g.fillRect(x, y, w, h / 2);
  g.fillStyle = MAGNET_N; g.fillRect(x, y + h / 2, w, h / 2);
  g.strokeStyle = MAGNET_INNER; g.lineWidth = 2;
  if (g.roundRect) { g.beginPath(); g.roundRect(x + 1.5, y + 1.5, w - 3, h - 3, 2); g.stroke(); }
  g.restore();
  shape();
  g.strokeStyle = MAGNET_RIM; g.lineWidth = 1.5; g.stroke();
}
