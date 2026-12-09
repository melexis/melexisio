// The DVK's magnets and the angle each one gives (pure; the page is
// ui/magnet.js and ui/angles.js). From the GUI review slides of 2026-11-30.
// Numbers are the slides' own: 0 joystick, 1 knob, 2 slider, 3 off-axis.
// The 4-pole knob is left out on purpose.
//
//   0 Joystick with push      α/β, as before (Legacy 3D Hall and SFI Normal /
//                             Enhanced, ../angle_calib.js, Joystick Calibration tab)
//   1 2-pole knob with push   Legacy atan2(By, Bx)    SFI atan2(Z13, Z02)
//   2 Linear slider, XZ       Legacy atan2(Bz, Bx)    SFI atan2(Z02, X02)
//                    YZ       Legacy atan2(Bz, By)    SFI atan2(Z13, Y13)
//   3 Off-axis holder         as the slider
//
// Two slide typos, each settled by the other side of its own equation:
//  - knob Legacy is written "ATAN2(By, Bz) = ATAN2(Y0, X0)": the right-hand
//    side, and a knob turning in the chip plane, give atan2(By, Bx);
//  - slider YZ SFI is written "ATAN2(dBz/dy, dBy/dy) = ATAN2(Z13, X13)": dBy/dy
//    is Y13 (pixel pair 1-3 lies along Y), and X13 is not read by the loop.
// Bx, By, Bz are the four-pixel average (the slides' "or average").

// `views`: the Magnet tab's views that make sense for this magnet, the best
// first (it opens when the magnet is picked). The joystick's radars and
// constants are its own; Position turns a slide into mm, so only the slider,
// which has no Angle view (its position is what matters). `fixedPlane`: the
// slider on the DVK runs along Y, so its field always turns in Y-Z.
export const MAGNETS = Object.freeze([
  { id: 'joystick', n: 0, name: 'Joystick with push', kind: 'stick', push: true, plane: false, views: ['joystick', 'angles'] },
  { id: 'knob', n: 1, name: '2-pole magnet knob with push', kind: 'dial', push: true, plane: false, views: ['angles'] },
  { id: 'slider', n: 2, name: 'Linear slider', kind: 'dial', push: false, plane: false, fixedPlane: 'yz', views: ['position'] },
  { id: 'offaxis', n: 3, name: 'Off-axis magnet holder', kind: 'dial', push: false, plane: true, views: ['angles'] },
]);

// The Magnet tab's views and the <div> each one shows.
export const VIEWS = Object.freeze({
  joystick: { label: 'Joystick', pane: 'tab-calib' },
  position: { label: 'Position', pane: 'tab-position' },
  angles: { label: 'Angle', pane: 'tab-angles' },
});

export const PLANES = Object.freeze(['xz', 'yz']);

export function magnetById(id) {
  return MAGNETS.find(m => m.id === id) || MAGNETS[0];
}

// The view to show for a magnet: the one asked for if this magnet offers it,
// otherwise the magnet's best one.
// The plane a magnet's field turns in: its own fixed one, or the one picked.
export function planeFor(id, picked) {
  return magnetById(id).fixedPlane || picked;
}

export function viewFor(id, wanted) {
  const { views } = magnetById(id);
  return views.includes(wanted) ? wanted : views[0];
}

// Below these the field is too weak for an angle (the Joystick Calibration
// tab's own thresholds, from the voxdale page).
export const MIN_LEGACY_MT = 2;
export const MIN_SFI_MT_MM = 1;

const deg = (y, x) => (Math.atan2(y, x) * 180) / Math.PI;

/**
 * The formula text per side, for the formula block: { legacy, sfi }, each a
 * list of lines. Joystick returns null (its α/β block stays as it was).
 */
export function formulaLines(id, plane = 'xz') {
  const m = magnetById(id);
  if (m.kind === 'stick') return null;
  if (m.id === 'knob') {
    return { legacy: ['θ = atan2(By, Bx)'], sfi: ['θ = atan2(Z13, Z02)'] };
  }
  return plane === 'yz'
    ? { legacy: ['θ = atan2(Bz, By)'], sfi: ['θ = atan2(Z13, Y13)'] }
    : { legacy: ['θ = atan2(Bz, Bx)'], sfi: ['θ = atan2(Z02, X02)'] };
}

/**
 * One frame's angle for a dial magnet (knob, slider, off-axis).
 * s: { bx, by, bz } in mT (four-pixel average), { x02, z02, y13, z13 } in
 * mT/mm. Returns { legacy, sfi }, each { angle, has, mag, push }:
 *   angle: degrees, −180…+180, NaN without a field;
 *   mag:   the strength of the two components the angle uses;
 *   push:  the strength the push compares (all three axes on the legacy side,
 *          both Z gradients on the SFI side: a magnet pushed closer raises them).
 */
export function dialAngles(id, plane, s) {
  const m = magnetById(id);
  let l, f;
  if (m.id === 'knob') {
    l = [s.by, s.bx];
    f = [s.z13, s.z02];
  } else if (plane === 'yz') {
    l = [s.bz, s.by];
    f = [s.z13, s.y13];
  } else {
    l = [s.bz, s.bx];
    f = [s.z02, s.x02];
  }
  const side = ([y, x], min, push) => {
    const mag = Math.hypot(y, x);
    const has = Number.isFinite(mag) && mag > min;
    return { angle: has ? deg(y, x) : NaN, has, mag, push };
  };
  return {
    legacy: side(l, MIN_LEGACY_MT, Math.hypot(s.bx, s.by, s.bz)),
    sfi: side(f, MIN_SFI_MT_MM, Math.hypot(s.z02, s.z13)),
  };
}

/**
 * Push: the field strength risen by at least `rise` above its value at rest
 * (taken at Zero). null when there is no rest value yet.
 */
export function isPushed(strength, rest, rise) {
  if (!Number.isFinite(rest) || !Number.isFinite(strength) || !(rise > 0)) return null;
  return strength - rest >= rise;
}
