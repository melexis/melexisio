// Small DOM helpers shared by the tab modules.

export const $ = id => document.getElementById(id);

// Writes only when the text differs, so a steady value causes no relayout.
export function setText(el, text) {
  if (typeof el === 'string') el = $(el);
  if (el && el.textContent !== text) el.textContent = text;
}

export function setTone(el, tone) {
  if (typeof el === 'string') el = $(el);
  if (!el) return;
  el.classList.remove('tone-good', 'tone-warn', 'tone-bad');
  if (tone) el.classList.add(`tone-${tone}`);
}

// Accepts 0x12, 12h or decimal.
export function parseNumber(text) {
  const s = String(text ?? '').trim().toLowerCase();
  if (/^0x[0-9a-f]+$/.test(s)) return parseInt(s.slice(2), 16);
  if (/^[0-9a-f]+h$/.test(s)) return parseInt(s.slice(0, -1), 16);
  if (/^\d+$/.test(s)) return parseInt(s, 10);
  return NaN;
}

export function download(filename, text, type = 'text/plain') {
  const blob = new Blob([text], { type: `${type};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function timestamp() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export const sleep = ms => new Promise(r => setTimeout(r, ms));

// A button that opens a small menu (the design system's .ds-menu). The panel
// holds <button role="menuitem">; onPick(item) runs when one is chosen.
// Keyboard: Enter/Space/Down open on the first item, Up on the last; arrows,
// Home and End move; Escape closes and returns to the button; Tab closes.
export function initMenu(trigger, onPick) {
  const root = trigger.closest('.ds-menu');
  const panel = $(trigger.getAttribute('aria-controls'));
  const items = () => [...panel.querySelectorAll('[role="menuitem"]:not(:disabled)')];
  const isOpen = () => !panel.hidden;

  function open(index = 0) {
    if (trigger.disabled) return;
    const viewport = document.documentElement.clientWidth;   // before the panel can widen the page
    panel.style.left = '';
    panel.hidden = false;
    root.classList.add('ds-menu--open');
    trigger.setAttribute('aria-expanded', 'true');
    fitToViewport(viewport);
    const list = items();
    list[(index + list.length) % list.length]?.focus();
    document.addEventListener('pointerdown', onOutside, true);
  }
  function close(refocus) {
    if (!isOpen()) return;
    panel.hidden = true;
    root.classList.remove('ds-menu--open');
    trigger.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', onOutside, true);
    if (refocus) trigger.focus();
  }
  // Keep the panel on screen: a phone may be narrower than the button's left
  // edge plus the panel's width, so move it left by the overhang. Layout
  // sizes only (offsetWidth), not the opening animation's scaled box.
  function fitToViewport(viewport) {
    const over = root.getBoundingClientRect().left + panel.offsetWidth - (viewport - 8);
    if (over > 0) panel.style.left = `${-Math.ceil(over)}px`;
  }
  function onOutside(e) { if (!root.contains(e.target)) close(false); }

  trigger.addEventListener('click', () => (isOpen() ? close(true) : open(0)));
  trigger.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { e.preventDefault(); open(0); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); open(-1); }
    else if (e.key === 'Escape' && isOpen()) { e.stopPropagation(); close(true); }
  });
  panel.addEventListener('keydown', e => {
    const list = items();
    const at = list.indexOf(document.activeElement);
    const move = i => { e.preventDefault(); list[(i + list.length) % list.length]?.focus(); };
    if (e.key === 'ArrowDown') move(at + 1);
    else if (e.key === 'ArrowUp') move(at - 1);
    else if (e.key === 'Home') move(0);
    else if (e.key === 'End') move(-1);
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); }   // not the Help panel too
    else if (e.key === 'Tab') close(false);
  });
  panel.addEventListener('click', e => {
    const item = e.target.closest('[role="menuitem"]');
    if (!item || item.disabled) return;
    close(true);
    onPick(item);
  });
  return { close };
}

// Per-viewer conveniences only; the page works without storage.
export function loadPref(key, fallback) {
  try {
    const raw = localStorage.getItem(`dvk90396.${key}`);
    return raw === null ? fallback : JSON.parse(raw);
  } catch (_) {
    return fallback;
  }
}

export function savePref(key, value) {
  try { localStorage.setItem(`dvk90396.${key}`, JSON.stringify(value)); } catch (_) { /* storage unavailable */ }
}
