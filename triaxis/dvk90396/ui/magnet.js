// Which DVK magnet is on the board (../magnets.js), one choice for the whole
// page: the formula block on the Measurement tab, the Angles tab and the
// Position tab follow it. Every <select data-magnet-select> and
// <select data-magnet-plane> on the page is a control for the same setting.
//
// ctx.magnet = { id, plane, info, set(id, plane), onChange(fn) }

import { loadPref, savePref, setText } from './common.js';
import { MAGNETS, VIEWS, PLANES, magnetById, viewFor, planeFor, formulaLines } from '../magnets.js';

export function initMagnet(ctx) {
  const saved = loadPref('magnet', {}) || {};
  let id = magnetById(saved.id).id;
  // YZ by default: the DVK's slide runs along Y.
  let plane = PLANES.includes(saved.plane) ? saved.plane : 'yz';
  // The view last used with each magnet, e.g. { joystick: 'angles' }.
  const lastView = (saved.views && typeof saved.views === 'object') ? { ...saved.views } : {};
  let view = viewFor(id, lastView[id]);
  const listeners = new Set();
  const save = () => savePref('magnet', { id, plane, views: lastView });

  // The Magnet tab: the magnet decides which views are offered (magnets.js
  // `views`, the best first). Each view is one of the old tabs' <div>s.
  const viewBtns = [...document.querySelectorAll('.magnet-view-btn')];
  for (const btn of viewBtns) btn.addEventListener('click', () => showView(btn.dataset.view));

  function showView(next) {
    view = viewFor(id, next);
    lastView[id] = view;
    save();
    render();
    window.dispatchEvent(new Event('resize'));   // canvases size themselves on resize
  }

  const selects = [...document.querySelectorAll('select[data-magnet-select]')];
  const planes = [...document.querySelectorAll('select[data-magnet-plane]')];
  for (const sel of selects) {
    sel.replaceChildren(...MAGNETS.map(m => new Option(`${m.n} · ${m.name}`, m.id)));
    sel.addEventListener('change', () => set(sel.value, plane));
  }
  for (const sel of planes) sel.addEventListener('change', () => set(id, sel.value));

  function set(nextId, nextPlane = plane) {
    const m = magnetById(nextId);
    const p = PLANES.includes(nextPlane) ? nextPlane : plane;
    if (m.id === id && p === plane) { render(); return; }
    const newMagnet = m.id !== id;
    id = m.id;
    plane = p;
    // A new magnet opens the view last used with it, or its best one.
    if (newMagnet) view = viewFor(id, lastView[id]);
    save();
    render();
    if (newMagnet) window.dispatchEvent(new Event('resize'));
    for (const fn of listeners) {
      try { fn(api); } catch (err) { console.error(err); }
    }
  }

  // The formula block: the joystick keeps its α/β formulas (and the SFI
  // Normal / Enhanced switch, which only changes the SFI side); the other
  // magnets show their one angle per side.
  function render() {
    const m = magnetById(id);
    for (const sel of selects) sel.value = id;
    const eff = planeFor(id, plane);   // the slider's is fixed (YZ)
    for (const sel of planes) {
      sel.value = eff;
      const wrap = sel.closest('[data-plane-wrap]');
      if (wrap) wrap.hidden = !m.plane;
    }
    const stick = m.kind === 'stick';
    for (const el of document.querySelectorAll('[data-magnet-eq]')) el.hidden = (el.dataset.magnetEq === 'stick') !== stick;
    for (const el of document.querySelectorAll('[data-joystick-only]')) el.hidden = !stick;
    const lines = formulaLines(id, eff);
    if (lines) {
      setText('formula-legacy-dial', lines.legacy.join('\n'));
      setText('formula-sfi-dial', lines.sfi.join('\n'));
    }
    const notes = {
      joystick: 'Push: the field rising above its value at Zero (Magnet tab, Angle view).',
      knob: 'Turning knob: the field turns in the chip plane. Push: the field rising above its value at Zero (Magnet tab, Angle view).',
      slider: `The magnet slides along Y: the field turns in the YZ plane. The Magnet tab's Position view turns this into mm.`,
      offaxis: `The magnet turns beside the chip: the field turns in the ${plane.toUpperCase()} plane.`,
    };
    setText('formula-note', notes[id]);
    // The Joystick Calibration tab's radars and constants are the joystick's.
    const calNote = document.getElementById('cal-magnet-note');
    if (calNote) {
      calNote.hidden = stick;
      setText('cal-magnet-text', `Magnet picked: ${m.n} · ${m.name}. This tab and its radars are for the joystick; the Angles tab shows this magnet's angle.`);
    }
    document.body.dataset.magnet = id;

    // Views: only this magnet's buttons, and only the chosen view's <div>.
    for (const btn of viewBtns) {
      const offered = m.views.includes(btn.dataset.view);
      btn.hidden = !offered;
      const on = offered && btn.dataset.view === view;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-selected', String(on));
      btn.setAttribute('aria-controls', VIEWS[btn.dataset.view].pane);
    }
    for (const [key, v] of Object.entries(VIEWS)) {
      document.getElementById(v.pane)?.classList.toggle('active', key === view);
    }
    const missing = Object.keys(VIEWS).filter(k => !m.views.includes(k));
    const needs = { joystick: 'Joystick needs the joystick (0)', position: 'Position needs the linear slider (2)' };
    setText('magnet-views-note', missing.map(k => needs[k]).filter(Boolean).join(' · '));
  }
  document.getElementById('cal-use-joystick')?.addEventListener('click', () => set('joystick', plane));

  const api = {
    get id() { return id; },
    get plane() { return planeFor(id, plane); },
    get info() { return magnetById(id); },
    get view() { return view; },
    set,
    showView,
    onChange(fn) { listeners.add(fn); },
  };
  ctx.magnet = api;
  render();
  return api;
}
