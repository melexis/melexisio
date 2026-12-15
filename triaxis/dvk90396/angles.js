// Angles tab maths (pure; the page is ui/angles.js).
//
// atan2 gives about 90° with the stick at rest, so the tab shows the
// deflection from the zero instead: X from α, Y from β, in real degrees,
// signed the way the radars on the Joystick Calibration tab point
// (calculateDifferentialGimbalInput: x = −Δα, y = −Δβ).

/** Signed difference a − zero, wrapped to −180…+180°. */
export function wrapDelta(angleDeg, zeroDeg) {
  return ((((angleDeg - zeroDeg + 180) % 360) + 360) % 360) - 180;
}

/** Deflection { x, y } in degrees from α/β and the zero, or NaNs. */
export function deflection(alphaDeg, betaDeg, zero) {
  if (![alphaDeg, betaDeg, zero?.alpha, zero?.beta].every(Number.isFinite)) return { x: NaN, y: NaN };
  return { x: -wrapDelta(alphaDeg, zero.alpha), y: -wrapDelta(betaDeg, zero.beta) };
}

/**
 * Where a deflection lands on the round pad of ±fullDeg: { u, v, out } with
 * u, v in −1…+1 (v up). Beyond the rim the point is pulled back along its
 * own direction (length clamp, as on the radars), and `out` says so.
 */
export function padPoint(x, y, fullDeg) {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !(fullDeg > 0)) return null;
  let u = x / fullDeg, v = y / fullDeg;
  const len = Math.hypot(u, v);
  const out = len > 1;
  if (out) { u /= len; v /= len; }
  return { u, v, out };
}

/** A 12-bit word at either end of its range (±2047, −2048) is clipped. */
export const isClipped = v => Number.isFinite(v) && (v >= 2047 || v <= -2047);

/** Text for one deflection value: "+12.4°", "−3.1°", "0.0°". */
export function formatDeg(v, digits = 1) {
  if (!Number.isFinite(v)) return '--';
  const r = Number(v.toFixed(digits));
  if (r === 0) return `${(0).toFixed(digits)}°`;
  return `${r > 0 ? '+' : '−'}${Math.abs(r).toFixed(digits)}°`;
}
