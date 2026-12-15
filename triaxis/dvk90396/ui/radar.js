// Tilt radar, as drawn on the voxdale page (sfi_demo.js drawTiltRadar):
// centre = neutral, 60° of tilt reaches the rim, the needle clamped by its
// length so a diagonal keeps its direction.

export const RADAR_TILT_FULL_DEG = 60;

export class TiltRadar {
  constructor(canvas, color) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.color = color;
    this.last = [NaN, NaN];
    this.resize();
    if (typeof ResizeObserver === 'function') {
      new ResizeObserver(() => { this.resize(); this.draw(...this.last); }).observe(canvas);
    }
  }

  // Drawn in CSS pixels on a backing store scaled by the device pixel ratio.
  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = this.canvas.clientWidth || 300;
    const h = this.canvas.clientHeight || w;
    this.w = w;
    this.h = h;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  draw(tiltXDeg, tiltYDeg) {
    this.last = [tiltXDeg, tiltYDeg];
    const { ctx, w, h } = this;
    const k = Math.max(1, Math.min(w, h) / 340);
    const cx = w / 2;
    const cy = h / 2;
    const radius = Math.min(w, h) / 2 - 25 * k;
    const full = RADAR_TILT_FULL_DEG;

    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#030816';
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = '#1e293b';
    ctx.lineWidth = 1;
    for (let r = 0.25; r <= 1.0; r += 0.25) {
      ctx.beginPath();
      ctx.arc(cx, cy, radius * r, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(cx - radius, cy); ctx.lineTo(cx + radius, cy);
    ctx.moveTo(cx, cy - radius); ctx.lineTo(cx, cy + radius);
    ctx.stroke();

    ctx.fillStyle = '#64748b';
    ctx.font = `${Math.round(10 * k)}px monospace`;
    ctx.textAlign = 'center';
    ctx.fillText(`Y -${full}°`, cx, cy + radius - 8 * k);
    ctx.fillText(`Y +${full}°`, cx, cy - radius + 14 * k);
    ctx.textAlign = 'left';
    ctx.fillText(`X -${full}°`, cx - radius + 6 * k, cy - 6 * k);
    ctx.textAlign = 'right';
    ctx.fillText(`X +${full}°`, cx + radius - 6 * k, cy - 6 * k);

    if (!Number.isFinite(tiltXDeg) || !Number.isFinite(tiltYDeg)) return;
    let mx = tiltXDeg / full;
    let my = tiltYDeg / full;
    const dist = Math.hypot(mx, my);
    if (dist > 1) { mx /= dist; my /= dist; }
    const px = cx + mx * radius;
    const py = cy - my * radius;

    ctx.strokeStyle = this.color;
    ctx.lineWidth = 2.5 * k;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(px, py);
    ctx.stroke();

    ctx.fillStyle = this.color;
    ctx.shadowColor = this.color;
    ctx.shadowBlur = 10 * k;
    ctx.beginPath();
    ctx.arc(px, py, 5.5 * k, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;
  }
}
