// Diagnostic array (REQT-8): one LED per bit of the INFO/WARN register (0x42)
// and the ERROR register (0x41). The Measurement tab reads both by itself when
// a status byte has WARN or ERROR set (when "Read when WARN / ERROR is
// flagged" is ticked); the Connection window's reads land here too. An LED
// stays lit once its flag was seen (reading the registers clears them on the
// part), until Clear. Each LED carries its state and meaning in aria-label,
// since the dot alone is visual and the title is hover-only.

import { $, setText, loadPref, savePref } from './common.js';
import { WARN_FLAGS, ERROR_FLAGS, FLAG_TEXT, hex } from '../mlx90396.js';

const LOG_LINES = 12;

export function initDiagnostics() {
  const autoChk = $('diag-auto');
  autoChk.checked = loadPref('diagAuto', true);
  autoChk.addEventListener('change', () => savePref('diagAuto', autoChk.checked));

  const leds = new Map();        // flag name -> { el, count }
  const log = [];

  function buildArray(container, table, kind) {
    container.replaceChildren();
    table.forEach((name, bit) => {
      const el = document.createElement('span');
      el.className = `diag-led diag-led--${kind}`;
      el.title = `bit ${bit}: ${FLAG_TEXT[name] || name}`;
      el.setAttribute('role', 'img');
      const dot = document.createElement('i');
      const label = document.createElement('span');
      label.textContent = name;
      const count = document.createElement('b');
      el.append(dot, label, count);
      container.appendChild(el);
      const led = { name, el, count: 0, countEl: count };
      leds.set(name, led);
      describe(led);
    });
  }

  function describe(led) {
    const state = led.count ? `seen${led.count > 1 ? ` ${led.count} times` : ''}` : 'not seen';
    led.el.setAttribute('aria-label', `${led.name}, ${state}: ${FLAG_TEXT[led.name] || led.name}`);
  }
  buildArray($('diag-warn'), WARN_FLAGS, 'warn');
  buildArray($('diag-error'), ERROR_FLAGS, 'error');

  function renderLog() {
    const out = $('diag-log');
    out.replaceChildren(...log.map(line => {
      const div = document.createElement('div');
      div.textContent = line;
      return div;
    }));
  }

  // flags: { warn: [names], error: [names], warnWord, errorWord, failed }
  function record(flags, source) {
    if (!flags) return;
    const now = new Date().toLocaleTimeString();
    for (const name of [...flags.warn, ...flags.error]) {
      const led = leds.get(name);
      if (!led) continue;
      led.count++;
      led.el.classList.add('is-on');
      led.countEl.textContent = led.count > 1 ? `×${led.count}` : '';
      describe(led);
    }
    const words = `0x42 ${flags.warnWord === null ? '--' : hex(flags.warnWord, 4)}, 0x41 ${flags.errorWord === null ? '--' : hex(flags.errorWord, 4)}`;
    // Each flag with its meaning, so the log explains itself without hovering.
    const names = [...flags.error, ...flags.warn].map(n => (FLAG_TEXT[n] ? `${n} (${FLAG_TEXT[n]})` : n));
    log.unshift(`${now}  ${source}: ${flags.failed ? 'read failed' : names.length ? names.join(', ') : 'none'}  (${words})`);
    log.length = Math.min(log.length, LOG_LINES);
    renderLog();
    setText('diag-last', `Last read ${now} (${source}): ${words}.`);
  }

  $('diag-clear').addEventListener('click', () => {
    for (const led of leds.values()) {
      led.count = 0;
      led.el.classList.remove('is-on');
      led.countEl.textContent = '';
      describe(led);
    }
    log.length = 0;
    renderLog();
    setText('diag-last', 'No flags read yet.');
  });

  return {
    record,
    get auto() { return autoChk.checked; },
  };
}
