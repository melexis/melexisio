// Field angle and position from one pixel's X, Y, Z. No DOM: usable from
// Node tests.
//
// A magnet sliding over the chip makes X rise and then fall again (it peaks
// at an offset of about half the magnet's height), so X alone cannot give a
// position. The angle of the field in the X-Z plane keeps rising instead:
// 0° with the magnet on top, 90° where Z crosses zero, and on from there.
// Being a ratio, it also ignores the magnet's strength and temperature.
//
// Two ways from that angle to millimetres:
//   - a table of points recorded at known positions, interpolated;
//   - the dipole formula, tan(theta) = 3*x*h / (2*h^2 - x^2), for a small
//     axially magnetised magnet at height h moving along one axis. Fitted to
//     the same points as x = x0 + h * t(theta).

const DEG = 180 / Math.PI;

/** Wrap an angle in degrees to (-180, 180]. */
export function wrapDeg(a) {
  const w = ((a + 180) % 360 + 360) % 360 - 180;
  return w === -180 ? 180 : w;
}

/**
 * Magnet polarity: +1 when Z is positive with the magnet on top, -1 when
 * negative. Only decided when the field is mostly along Z (within 45° of
 * the top) and above the noise, so a far-off magnet does not flip it.
 * @returns {number|null} +1, -1, or null when undecided.
 */
export function detectPolarity({ x, y, z }, minCounts = 20) {
  if (![x, y, z].every(Number.isFinite)) return null;
  const inPlane = Math.hypot(x, y);
  if (Math.hypot(inPlane, z) < minCounts || Math.abs(z) <= inPlane) return null;
  return z >= 0 ? 1 : -1;
}

/**
 * Field angles in degrees: ax in the X-Z plane, ay in the Y-Z plane, 0 with
 * the magnet on top. The polarity multiplies X, Y and Z alike, so turning
 * the magnet over (and setting the polarity again) gives the same angles.
 */
export function fieldAngles({ x, y, z }, polarity = 1) {
  const s = polarity < 0 ? -1 : 1;
  return {
    ax: Number.isFinite(x) && Number.isFinite(z) ? Math.atan2(s * x, s * z) * DEG : NaN,
    ay: Number.isFinite(y) && Number.isFinite(z) ? Math.atan2(s * y, s * z) * DEG : NaN,
  };
}

/**
 * Dipole model: the offset over height, t = x / h, for a field angle in
 * degrees. From sin(th)*t^2 + 3*cos(th)*t - 2*sin(th) = 0, written in the
 * form that stays exact at 0°. t(0°) = 0, t(90°) = sqrt(2), and t grows
 * without limit towards 180°.
 */
export function dipoleOffsetRatio(angleDeg) {
  const th = angleDeg / DEG;
  const s = Math.sin(th), c = Math.cos(th);
  const den = 3 * c + Math.sqrt(9 * c * c + 8 * s * s);
  return den > 1e-12 ? (4 * s) / den : Math.sign(s || 1) * Infinity;
}

/**
 * Least-squares fit of position = x0 + h * t(angle) to recorded points.
 * One point: x0 is taken as 0 (that point's position over its t).
 * @param {{mm:number, angle:number}[]} points
 * @returns {{ok:boolean, h?:number, x0?:number, rms?:number, reason?:string}}
 */
export function fitDipole(points) {
  const pts = points
    .map(p => ({ mm: p.mm, t: dipoleOffsetRatio(p.angle) }))
    .filter(p => Number.isFinite(p.mm) && Number.isFinite(p.t));
  if (!pts.length) return { ok: false, reason: 'no points' };
  let h, x0;
  if (pts.length === 1) {
    if (Math.abs(pts[0].t) < 1e-6) return { ok: false, reason: 'the only point is at the centre' };
    x0 = 0;
    h = pts[0].mm / pts[0].t;
  } else {
    const n = pts.length;
    const mt = pts.reduce((a, p) => a + p.t, 0) / n;
    const mx = pts.reduce((a, p) => a + p.mm, 0) / n;
    const stt = pts.reduce((a, p) => a + (p.t - mt) ** 2, 0);
    if (stt < 1e-12) return { ok: false, reason: 'all points have the same angle' };
    h = pts.reduce((a, p) => a + (p.t - mt) * (p.mm - mx), 0) / stt;
    x0 = mx - h * mt;
  }
  const rms = Math.sqrt(pts.reduce((a, p) => a + (x0 + h * p.t - p.mm) ** 2, 0) / pts.length);
  return { ok: true, h, x0, rms };
}

/** Position from the fitted dipole model. */
export function dipolePosition(fit, angleDeg) {
  if (!fit || !fit.ok || !Number.isFinite(angleDeg)) return NaN;
  return fit.x0 + fit.h * dipoleOffsetRatio(angleDeg);
}

/**
 * Sorts the points by angle and checks that the position moves one way
 * only. A table that turns back means a point was recorded wrongly (or the
 * angle went round past 180°).
 */
export function prepareTable(points) {
  const pts = points
    .filter(p => Number.isFinite(p.mm) && Number.isFinite(p.angle))
    .slice()
    .sort((a, b) => a.angle - b.angle);
  let rising = true, falling = true;
  for (let i = 1; i < pts.length; i++) {
    if (pts[i].angle === pts[i - 1].angle) { rising = false; falling = false; }
    if (pts[i].mm <= pts[i - 1].mm) rising = false;
    if (pts[i].mm >= pts[i - 1].mm) falling = false;
  }
  return { pts, monotonic: pts.length < 2 || rising || falling };
}

/**
 * Position by straight lines between the recorded points. Outside the
 * recorded range it carries on along the end segment and says so.
 * @returns {{mm:number, outside:boolean}}
 */
export function interpolatePosition(table, angleDeg) {
  const { pts } = table;
  if (pts.length < 2 || !Number.isFinite(angleDeg)) return { mm: NaN, outside: false };
  let i = 1;
  while (i < pts.length - 1 && angleDeg > pts[i].angle) i++;
  const a = pts[i - 1], b = pts[i];
  const mm = a.mm + ((angleDeg - a.angle) / (b.angle - a.angle)) * (b.mm - a.mm);
  return { mm, outside: angleDeg < pts[0].angle || angleDeg > pts[pts.length - 1].angle };
}

/**
 * Calibration from a slide's two end stops, for a slide with stops but no
 * scale (the DVK's). The ends become points at 0 and the travel, and the
 * dipole model is fitted through them: exact with two points, so x0 is where
 * the chip centre sits on the track. Without a travel length the positions
 * are % of the travel (0 at end A, 100 at end B).
 *
 * @param {{a?:{angle:number}, b?:{angle:number}}} ends raw field angles (deg)
 *   along the slide's axis, magnet against each stop
 * @param {number|null} travelMm distance between the stops; empty → %
 * @param {{mm:number, angle:number}[]} [extras] more points, mm from end A;
 *   used only with a travel length (they are in mm)
 * @returns {{ok:boolean, reason:string, unit:'mm'|'%', span:number,
 *   points:object[], fit:object|null, table:object|null, chip:number,
 *   hasTable:boolean}}
 */
export function endsModel(ends, travelMm, extras = []) {
  const travel = Number.isFinite(travelMm) && travelMm > 0 ? travelMm : null;
  const unit = travel ? 'mm' : '%';
  const span = travel ?? 100;
  const base = { ok: false, unit, span, points: [], fit: null, table: null, chip: NaN, hasTable: false };
  const A = ends?.a?.angle, B = ends?.b?.angle;
  if (!Number.isFinite(A) || !Number.isFinite(B)) {
    const reason = Number.isFinite(A) ? 'record end B' : Number.isFinite(B) ? 'record end A' : 'record both ends';
    return { ...base, reason };
  }
  if (Math.abs(dipoleOffsetRatio(A) - dipoleOffsetRatio(B)) < 1e-3) {
    return { ...base, reason: 'both ends read the same angle: the magnet did not move between them, or the slide runs along the other axis' };
  }
  const extra = travel ? extras.filter(p => Number.isFinite(p.mm) && Number.isFinite(p.angle)) : [];
  const points = [{ mm: 0, angle: A }, { mm: span, angle: B }, ...extra];
  const fit = fitDipole(points);
  if (!fit.ok) return { ...base, points, reason: fit.reason };
  const table = prepareTable(points);
  return {
    ok: true,
    reason: table.monotonic ? '' : 'the extra points do not move one way along the slide: one was probably recorded at the wrong position',
    unit, span, points, fit, table,
    chip: fit.x0,
    hasTable: extra.length > 0 && table.monotonic,
  };
}
