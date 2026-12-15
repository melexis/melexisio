// The terminal's command builder (review slide of 2026-11-30): a chip command
// button that takes arguments opens a row of fields for them instead of an
// example to edit. The row shows the line it makes ("WR 0x43 0x9952"), which
// can also be typed in the input, and the bytes that go on the bus with the
// CRC of this connection. Send goes through the terminal's own send(), so the
// line lands in the history and the decoded reply in the log.

import { $, setText } from './common.js';
import { parseChipCommand, frameBytes, KEY_LINES } from '../chipcmd.js';
import { CHANNELS, MAX_MEASUREMENTS, maskOf, hex } from '../mlx90396.js';
import { NVRAM_ADDRESSES, fieldsAt } from '../registers.js';

const EXTRA_REGISTERS = [
  [0x41, 'ERROR flags (reading clears them)'],
  [0x42, 'INFO / WARN flags (reading clears them)'],
  [0x43, 'Key 1 (write protection)'],
  [0x44, 'Key 2 (write protection)'],
];

function registerOptions() {
  const opts = NVRAM_ADDRESSES.map(a => {
    const names = fieldsAt(a).map(f => f.name).filter(n => n !== 'RESERVED');
    const text = names.length ? names.slice(0, 2).join(', ') + (names.length > 2 ? ', …' : '') : 'free (application)';
    return [a, text];
  });
  return [...opts, ...EXTRA_REGISTERS].map(([a, text]) => new Option(`${hex(a)} · ${text}`, hex(a)));
}

const hexBytes = bytes => bytes.map(b => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');

export function initBuilder(ctx, { send }) {
  const row = $('term-builder');
  const fields = $('tb-fields');
  const preview = $('tb-preview');
  const sendBtn = $('tb-send');
  let current = null;          // command name
  let lineOf = () => '';       // builds the line from the fields
  const remembered = { reg: '0x25', wrReg: '0x43', value: '0x9952', temp: true, channels: null };

  const el = (tag, props = {}, ...kids) => {
    const n = Object.assign(document.createElement(tag), props);
    n.append(...kids);
    return n;
  };
  const labelled = (text, control) => el('label', { className: 'angle-scale' }, el('span', { textContent: text }), control);
  const registerSelect = value => {
    const s = el('select', { className: 'ds-field__input tb-reg' });
    s.append(...registerOptions());
    s.value = value;
    return s;
  };

  function update() {
    const line = lineOf();
    const lastMask = ctx.chip()?.lastMask ?? (ctx.measurement?.channels.length ? maskOf(ctx.measurement.channels) : null);
    const cmd = parseChipCommand(line, { lastMask });
    setText('tb-line', line);
    if (!cmd || cmd.error) {
      preview.textContent = cmd?.error || '';
      preview.classList.add('terminal__builder-preview--bad');
      sendBtn.disabled = true;
      return;
    }
    preview.classList.remove('terminal__builder-preview--bad');
    sendBtn.disabled = false;
    const i2c = ctx.busKind() === 'i2c';
    const addr = i2c ? (ctx.chip()?.i2cAddress ?? null) : null;
    const tx = frameBytes(cmd.bytes, { crc: ctx.crc, i2cAddress: addr });
    const head = i2c && addr !== null ? `${hex((addr << 1) & 0xFE)} 80 | ` : '';
    preview.textContent = `${i2c ? 'SDA' : 'MOSI'} ${head}${hexBytes(tx)}${ctx.crc ? ` (CRC ${hex(tx[tx.length - 1])}${i2c ? ', over the address too' : ''})` : ' (CRC off)'}`;
  }

  function open(name) {
    current = name;
    fields.replaceChildren();
    setText('tb-name', name);
    if (name === 'SM' || name === 'SB' || name === 'SWOC') {
      const start = remembered.channels ?? (ctx.measurement?.channels.length ? ctx.measurement.channels : ['X0', 'Y0', 'Z0']);
      const box = el('span', { className: 'tb-channels' });
      const count = el('span', { className: 'field-note tb-count' });
      for (const c of CHANNELS) {
        const cb = el('input', { type: 'checkbox', value: c.key, checked: start.includes(c.key) });
        box.append(el('label', { className: 'tb-ch' }, cb, el('span', { textContent: c.key })));
      }
      fields.append(box, count);
      lineOf = () => {
        const keys = [...box.querySelectorAll('input:checked')].map(i => i.value);
        remembered.channels = keys;
        count.textContent = `${keys.length} of ${MAX_MEASUREMENTS}${keys.length > MAX_MEASUREMENTS ? ': too many, the part sets MI6' : ''}`;
        return `${name} ${keys.join(' ')}`.trim();
      };
    } else if (name === 'RM') {
      const t = el('input', { type: 'checkbox', checked: remembered.temp });
      fields.append(el('label', { className: 'tb-ch' }, t, el('span', { textContent: 'T (temperature first)' })),
        el('span', { className: 'field-note', textContent: 'Reads the channels of the last SM / SB / SWOC.' }));
      lineOf = () => { remembered.temp = t.checked; return t.checked ? 'RM T' : 'RM'; };
    } else if (name === 'RR') {
      const reg = registerSelect(remembered.reg);
      fields.append(labelled('Register', reg));
      lineOf = () => { remembered.reg = reg.value; return `RR ${reg.value}`; };
    } else if (name === 'WR') {
      const reg = registerSelect(remembered.wrReg);
      const val = el('input', { className: 'ds-field__input tb-val', value: remembered.value, spellcheck: false });
      val.setAttribute('aria-label', 'Value (16 bits): 0x1234, 1234h or decimal');
      val.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); sendBtn.click(); } });
      const keys = el('span', { className: 'tb-keys' },
        el('span', { className: 'field-note', textContent: 'Keys:' }),
        el('button', { type: 'button', className: 'ds-button ds-button--ghost ds-button--sm', textContent: 'Unlock', title: `Sends ${KEY_LINES.unlock.join(', then ')}: NVRAM registers take writes until Lock`, onclick: () => sendLines(KEY_LINES.unlock) }),
        el('button', { type: 'button', className: 'ds-button ds-button--ghost ds-button--sm', textContent: 'Lock', title: `Sends ${KEY_LINES.lock.join(', then ')}`, onclick: () => sendLines(KEY_LINES.lock) }));
      fields.append(labelled('Register', reg), labelled('Value', val), keys);
      lineOf = () => { remembered.wrReg = reg.value; remembered.value = val.value.trim(); return `WR ${reg.value} ${val.value.trim()}`; };
    }
    row.hidden = false;
    update();
    fields.querySelector('select, input:not([type=checkbox])')?.focus();
  }

  async function sendLines(lines) {
    for (const l of lines) await send(l);
  }

  fields.addEventListener('input', update);
  fields.addEventListener('change', update);
  sendBtn.addEventListener('click', () => { if (current) send(lineOf()); });
  $('tb-close').addEventListener('click', () => { row.hidden = true; current = null; });
  ctx.onChange(() => { if (current) update(); });

  return { open, close: () => { row.hidden = true; current = null; } };
}
