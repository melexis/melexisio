// NVRAM tab (REQT-3): one table of every register with its bit map
// (REQT-3.3) and its fields, edited in place; CSV / TXT export; recall,
// store and configuration import.

import { $, setText, parseNumber, download, timestamp, initMenu } from './common.js';
import {
  NVRAM_ADDRESSES, dumpRows, toCsv, toText, nvramCrc16, parseConfigCsv, planImport, samePart,
  fieldsAt, fieldValue, registerRole, COMM_FIELDS,
} from '../registers.js';
import { describeStatus, hex, STATUS } from '../mlx90396.js';

export function initNvramTab(ctx) {
  const { link, activity } = ctx;
  const words = new Map();        // address -> word, for reads that passed
  const failed = new Set();       // addresses whose read failed its CRC
  let readAt = null;
  let reading = false;

  const filter = $('nv-filter');
  const progress = $('nv-progress');
  const fill = $('nv-fill');
  const btnExport = $('nv-export');
  // One Export button; the menu picks the format.
  const exportMenu = initMenu(btnExport, item => {
    if (item.dataset.format === 'csv') {
      download(`mlx90396-nvram-${timestamp()}.csv`, toCsv(dumpRows(words), meta()), 'text/csv');
    } else {
      download(`mlx90396-nvram-${timestamp()}.txt`, toText(dumpRows(words), meta()));
    }
  });

  // --- The register table (REQT-3, bit map REQT-3.3) ---
  // One <tbody> per register: its first row carries the address, the word
  // and the 16-bit map (rowspan over the fields), then one row per field.
  // Built once from the register map; renderTable() only updates values and
  // classes, so an input being typed in keeps its focus across refreshes.
  // Words and values are edited in place: Enter (change) writes, Esc undoes
  // the typing, a click on a bit toggles it.
  const regs = new Map();         // address -> { tbody, wordEl, leds[16], fields[] }
  const edited = new Set();       // written here since the last Store / Recall
  let trimOk = false;             // factory-trim warning acknowledged this session
  const writing = new Set();      // addresses with a write in flight
  let busy = false;               // Store or Import writing several registers

  const bitRange = f => (f.bits === 1 ? String(f.offset) : `${f.offset + f.bits - 1}:${f.offset}`);
  const fieldOfBit = (addr, bit) => fieldsAt(addr).find(f => bit >= f.offset && bit < f.offset + f.bits) || null;
  // A key typed on the page (the Key button): two 16-bit words, kept in
  // memory for this visit only, never saved, shown or logged. The page has
  // no key of its own and checks nothing: with one in use the Melexis rows
  // (0x28-0x31) become editable, their writes unlock with it, and the part
  // decides. A key it does not take leaves those registers as they were.
  let sessionKey = null;
  let melexisOk = false;          // the Melexis-row warning acknowledged this session
  const editable = addr => {
    const r = registerRole(addr);
    return r === 'readonly' ? Boolean(sessionKey) : r !== 'crc';
  };
  const keysFor = addr => (sessionKey && registerRole(addr) === 'readonly' ? { keys: sessionKey } : {});
  const isComm = f => COMM_FIELDS.includes(f.name);

  function cellInput(kind, addr, label) {
    const input = document.createElement('input');
    input.type = 'text';
    input.className = `nv-edit nv-edit--${kind}`;
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.dataset.addr = String(addr);
    input.dataset.kind = kind;
    input.setAttribute('aria-label', label);
    return input;
  }

  function buildTable() {
    const scale = $('nv-scale');
    for (let bit = 15; bit >= 0; bit--) {
      const b = document.createElement('b');
      if (bit % 4 === 3 && bit !== 15) b.className = 'nibble';
      b.textContent = String(bit);
      scale.appendChild(b);
    }
    const frag = document.createDocumentFragment();
    for (const addr of NVRAM_ADDRESSES) {
      const fields = fieldsAt(addr);
      const canEdit = editable(addr);
      const tbody = document.createElement('tbody');
      tbody.className = 'nv-reg';
      if (!canEdit) tbody.classList.add('is-ro');
      tbody.dataset.addr = String(addr);
      tbody.dataset.search = `${hex(addr)} ${fields.map(f => `${f.name} ${f.description}`).join(' ')}`.toLowerCase();

      const head = document.createElement('th');
      head.scope = 'rowgroup';
      head.rowSpan = fields.length;
      head.className = 'nv-addr';
      head.textContent = hex(addr);
      if (!canEdit) head.title = registerRole(addr) === 'crc' ? 'NVRAM CRC-16: not edited here' : 'Melexis read-only';

      const wordTd = document.createElement('td');
      wordTd.rowSpan = fields.length;
      wordTd.className = 'nv-word';
      const wordEl = canEdit ? cellInput('word', addr, `${hex(addr)} word`) : document.createElement('span');
      if (canEdit) wordEl.title = 'The whole 16-bit word: 0x0000 to 0xFFFF; Enter writes.';
      wordTd.appendChild(wordEl);

      const ledTd = document.createElement('td');
      ledTd.rowSpan = fields.length;
      ledTd.className = 'nv-bitcol';
      const strip = document.createElement('span');
      strip.className = 'nv-leds';
      strip.setAttribute('role', 'group');
      strip.setAttribute('aria-label', `${hex(addr)} bits 15 to 0`);
      const leds = [];
      for (let bit = 15; bit >= 0; bit--) {
        const f = fieldOfBit(addr, bit);
        const led = document.createElement(canEdit && f ? 'button' : 'i');
        led.className = 'nv-bit';
        if (bit % 4 === 3 && bit !== 15) led.classList.add('nibble');
        if (!f) led.classList.add('is-unused');
        else if (fields.indexOf(f) % 2) led.classList.add('f-odd');
        if (led.tagName === 'BUTTON') {
          led.type = 'button';
          led.tabIndex = -1;            // the Value and Word inputs are the keyboard path
          led.dataset.addr = String(addr);
          led.dataset.bit = String(bit);
        }
        led.dataset.label = `${hex(addr)} bit ${bit}${f ? ` · ${f.name}` : ' · unused'}`;
        leds[bit] = led;
        strip.appendChild(led);
      }
      ledTd.appendChild(strip);

      const rows = fields.map((f, i) => {
        const tr = document.createElement('tr');
        tr.dataset.field = String(i);
        tr.title = f.description;
        if (i === 0) tr.append(head, wordTd, ledTd);
        const bitsTd = document.createElement('td');
        bitsTd.className = 'nv-range';
        bitsTd.textContent = bitRange(f);
        const nameTd = document.createElement('td');
        nameTd.className = 'nv-name';
        nameTd.textContent = f.name;
        const valTd = document.createElement('td');
        valTd.className = 'nv-value';
        const valueEl = canEdit
          ? cellInput('field', addr, `${f.name}, ${hex(addr)} bits ${bitRange(f)}`)
          : document.createElement('span');
        if (canEdit) { valueEl.dataset.field = String(i); valueEl.title = `${f.description}. 0 to ${(2 ** f.bits) - 1}; Enter writes.`; }
        const hexEl = document.createElement('small');
        hexEl.className = 'nv-hex';
        valTd.append(valueEl, hexEl);
        const descTd = document.createElement('td');
        descTd.className = 'nv-desc';
        descTd.textContent = f.description;
        tr.append(bitsTd, nameTd, valTd, descTd);
        tbody.appendChild(tr);
        return { f, tr, valueEl, hexEl };
      });
      frag.appendChild(tbody);
      regs.set(addr, { tbody, wordEl, leds, fields: rows });
    }
    $('nv-table').appendChild(frag);
  }

  // Shows the word, its bits and its fields; an input that is being edited
  // (focused, and its text differs from what was last shown) is left alone.
  function setShown(el, text) {
    if (el.tagName === 'INPUT') {
      const typing = document.activeElement === el && el.value !== el.dataset.shown;
      el.dataset.shown = text;
      if (!typing) { el.value = text; el.removeAttribute('aria-invalid'); }
    } else el.textContent = text || '--';
  }

  // Nothing can be edited without a value to edit or a part to write to
  // (disabled). While a write, a read or a bulk operation runs the inputs
  // only turn read-only: disabling the focused input would throw keyboard
  // focus back to the top of the page after every Enter.
  const isBusy = addr => reading || busy || writing.has(addr);
  function updateReg(addr) {
    const r = regs.get(addr);
    const word = words.get(addr);
    const known = Number.isInteger(word) && !failed.has(addr);
    const off = !known || !ctx.chip();
    const hold = isBusy(addr);
    r.tbody.classList.toggle('is-unread', !known);
    r.tbody.classList.toggle('is-bad', failed.has(addr));
    r.tbody.classList.toggle('is-edited', edited.has(addr));
    r.tbody.classList.toggle('is-writing', writing.has(addr));
    r.tbody.setAttribute('aria-busy', String(hold));
    const lock = el => {
      el.disabled = off;
      if (el.tagName === 'INPUT') { el.readOnly = hold; el.placeholder = '--'; }
      else el.setAttribute('aria-disabled', String(hold));
    };
    setShown(r.wordEl, failed.has(addr) ? 'read failed' : known ? hex(word, 4) : '');
    if (r.wordEl.tagName === 'INPUT') lock(r.wordEl);
    for (let bit = 0; bit < 16; bit++) {
      const led = r.leds[bit];
      const on = known && ((word >> bit) & 1) === 1;
      led.classList.toggle('is-1', on);
      const state = known ? (on ? '1' : '0') : 'not read';
      led.title = `${led.dataset.label}: ${state}${led.tagName === 'BUTTON' && known ? ' (click to toggle)' : ''}`;
      led.setAttribute('aria-label', led.title);
      if (led.tagName === 'BUTTON') lock(led);
    }
    for (const { f, valueEl, hexEl } of r.fields) {
      const v = known ? fieldValue(f, word) : null;
      setShown(valueEl, known ? String(v) : '');
      if (valueEl.tagName === 'INPUT') lock(valueEl);
      hexEl.textContent = known && f.bits > 3 ? hex(v, Math.ceil(f.bits / 4)) : '';
    }
  }

  function renderTable() {
    const needle = filter.value.trim().toLowerCase();
    for (const [addr, r] of regs) {
      r.tbody.hidden = Boolean(needle) && !r.tbody.dataset.search.includes(needle);
      updateReg(addr);
    }
    if (words.has(0x25)) syncVddInput((words.get(0x25) >> 14) & 1);
    btnExport.disabled = reading || !words.size;
    if (btnExport.disabled) exportMenu.close(false);
  }

  // Hovering or focusing a field's cells, or one of its bits, lights up its
  // bits in the map. The address and Word cells (rowspan, in the first row)
  // belong to no single field and light nothing.
  function highlight(target, on) {
    const tbody = target?.closest?.('tbody.nv-reg');
    if (!tbody) return;
    const r = regs.get(Number(tbody.dataset.addr));
    let f = null;
    const led = target.closest('.nv-bit');
    if (led) f = fieldOfBit(Number(tbody.dataset.addr), Number(led.dataset.bit ?? r.leds.indexOf(led)));
    else if (target.closest('td.nv-range, td.nv-name, td.nv-value, td.nv-desc')) {
      const tr = target.closest('tr');
      f = r.fields[Number(tr.dataset.field)]?.f ?? null;
    }
    if (!f) return;
    for (let bit = f.offset; bit < f.offset + f.bits; bit++) r.leds[bit].classList.toggle('is-hl', on);
  }
  const table = $('nv-table');
  table.addEventListener('mouseover', e => highlight(e.target, true));
  table.addEventListener('mouseout', e => highlight(e.target, false));
  table.addEventListener('focusin', e => highlight(e.target, true));
  table.addEventListener('focusout', e => highlight(e.target, false));

  // Accepts 0x1F, 1Fh, 0b101 or decimal.
  function parseEntry(text) {
    const s = String(text ?? '').trim().toLowerCase().replace(/_/g, '');
    if (/^0b[01]+$/.test(s)) return parseInt(s.slice(2), 2);
    return parseNumber(s);
  }

  // The fields a new word would change, for the log and the guards.
  function changedFields(addr, from, to) {
    return fieldsAt(addr).filter(f => fieldValue(f, from) !== fieldValue(f, to));
  }

  // Asks before writes that can cut the page off or de-calibrate the part.
  function allowed(addr, fields) {
    const comm = fields.filter(isComm);
    if (comm.length && !window.confirm(
      `${comm.map(f => f.name).join(', ')} decide how the page reaches the part (CRC, bus select, I²C address, MISO driver).\n\n`
      + 'After this write the page may no longer get answers: run the connection test, or Reset chip / power-cycle to undo it '
      + '(it is a register write only; nothing is permanent before Store).\n\nWrite anyway?')) return false;
    if (registerRole(addr) === 'readonly' && !melexisOk) {
      if (!window.confirm(
        '0x28-0x31 are Melexis registers (trim and traceability), written with the key you entered.\n\n'
        + 'If the part does not take the key, nothing changes. It is a register write only until Store.\n\n'
        + 'Edit these registers? (asked once per session)')) return false;
      melexisOk = true;
    }
    if (registerRole(addr) === 'trim' && !trimOk) {
      if (!window.confirm(
        '0x01-0x1D are this part\'s factory trim (sensitivities, offsets, thermal drift). Changing them de-calibrates the readings.\n\n'
        + 'It is a register write only: Recall (HR) brings the stored trim back, as long as you do not Store.\n\n'
        + 'Edit the trim? (asked once per session)')) return false;
      trimOk = true;
    }
    return true;
  }

  function summarize(addr, from, to, ok) {
    const fields = changedFields(addr, from, to);
    const what = fields.length ? fields.map(f => `${f.name} ${fieldValue(f, from)} → ${fieldValue(f, to)}`).join(', ') : `${hex(from, 4)} → ${hex(to, 4)}`;
    return `${hex(addr)}: ${what}${ok ? '' : ' (not confirmed)'}`;
  }

  // One protected write: unlock, write, read back, lock. A whole Word is
  // written as typed. A field or a bit (part = { offset, bits, value }) is a
  // read-modify-write on the part itself (chip.updateField), so the other
  // fields keep what the part holds now even if the table is out of date
  // (a terminal WR, a reset). `next` is the word the table expects, for the
  // guards and the log; what the part reads back is what is shown.
  async function writeWord(addr, next, part = null) {
    const from = words.get(addr);
    if (!Number.isInteger(from) || next === from || isBusy(addr)) { revert(addr); return; }
    if (!allowed(addr, changedFields(addr, from, next))) { revert(addr); return; }
    writing.add(addr);                 // before any await: a second click waits its turn
    updateReg(addr);
    let sent = false;
    try {
      const chip = await prepare();
      if (!chip) return;
      sent = true;
      const res = part
        ? await chip.updateField(addr, part.offset, part.bits, part.value, keysFor(addr))
        : await chip.writeProtected(addr, next, keysFor(addr));
      const back = res.readBack;
      const got = part ? res.word : res.value;
      const wrote = Boolean(res.write);
      if (back?.crcOk) {
        words.set(addr, got);
        failed.delete(addr);
        if (got !== from) edited.add(addr);
        if (addr === 0x25) syncVddInput((got >> 14) & 1);
      } else if (wrote) {
        // Written, but what the register holds now is unknown.
        failed.add(addr);
        edited.add(addr);
      }
      const asked = back?.crcOk && (part
        ? ((got >> part.offset) & ((2 ** part.bits) - 1)) === part.value
        : got === next);
      const line = summarize(addr, from, back?.crcOk ? got : next, res.ok);
      let text;
      let good = res.ok;
      if (res.ok) text = `Wrote ${line}; it reads back the same. Registers only: Store (HS) makes it permanent.`;
      else if (!wrote) text = `Not written to ${hex(addr)}: ${res.reason || 'the register could not be read first'}.`;
      else if (asked) { good = true; text = `Wrote ${line}; it reads back the same, but the write reply failed its CRC. Registers only: Store (HS) makes it permanent.`; }
      else if (back?.crcOk && registerRole(addr) === 'readonly' && got === from) {
        // Say how the part refused it (for the AE): the WR's status, and the
        // error / warning registers read right after (reading clears them).
        let why = `WR status ${describeStatus(res.write.status)}`;
        try {
          const f = await chip.readFlags();
          ctx.diagnostics?.record(f, `NVRAM key write ${hex(addr)}`);
          const names = [...f.error, ...f.warn];
          why += f.failed ? '; flags could not be read' : `; flags after it: ${names.length ? names.join(', ') : 'none'}`;
        } catch (_) { /* the reason is optional */ }
        text = `${hex(addr)} did not change: the part did not take the write (${why}).`;
      }
      else if (back?.crcOk) text = `Wrote ${hex(addr)}, but it reads back ${hex(got, 4)}, not ${hex(next, 4)} (status ${describeStatus(res.write.status)}). Some bits are read-only on the part.`;
      else text = `Wrote ${hex(addr)}, but the read-back failed its CRC, so its value is unknown. Read all to check.`;
      setText('nv-summary', text);
      ctx.log(`[NVRAM] ${wrote && back?.crcOk ? line : text}\n`, good ? 'log-okprompt' : 'log-badprompt');
    } catch (err) {
      // The bus failed somewhere in unlock / write / read back / lock: the
      // register may or may not have changed.
      if (sent) { failed.add(addr); edited.add(addr); }
      setText('nv-summary', `Write to ${hex(addr)} failed: ${err.message}.${sent ? ' Its value is unknown now: Read all to check.' : ''}`);
      ctx.log(`[NVRAM] write ${hex(addr)} failed: ${err.message}\n`, 'log-badprompt');
    } finally {
      writing.delete(addr);
      revert(addr);
    }
  }

  // Puts every input of a register back to the part's value (after a write,
  // a refused confirm, or Esc).
  function revert(addr) {
    const r = regs.get(addr);
    for (const el of [r.wordEl, ...r.fields.map(x => x.valueEl)]) {
      if (el.tagName === 'INPUT') { el.dataset.shown = ''; el.value = ''; }
    }
    updateReg(addr);
  }

  function commit(input) {
    const addr = Number(input.dataset.addr);
    const word = words.get(addr);
    if (!Number.isInteger(word) || isBusy(addr) || input.readOnly) return;
    const r = regs.get(addr);
    const f = input.dataset.kind === 'field' ? r.fields[Number(input.dataset.field)].f : null;
    const max = f ? (2 ** f.bits) - 1 : 0xFFFF;
    const v = parseEntry(input.value);
    if (!Number.isInteger(v) || v < 0 || v > max) {
      input.setAttribute('aria-invalid', 'true');
      setText('nv-summary', `${f ? f.name : `${hex(addr)} word`}: "${input.value.trim()}" is not a number from 0 to ${max} (${hex(max, f ? Math.ceil(f.bits / 4) : 4)}). Use decimal, 0x.., ..h or 0b... Esc puts the value back.`);
      return;
    }
    input.removeAttribute('aria-invalid');
    const mask = f ? ((2 ** f.bits) - 1) * (2 ** f.offset) : 0xFFFF;
    const next = f ? ((word & ~mask) | (v << f.offset)) & 0xFFFF : v;
    writeWord(addr, next, f ? { offset: f.offset, bits: f.bits, value: v } : null);
  }

  table.addEventListener('change', e => {
    if (e.target.matches('input.nv-edit')) commit(e.target);
  });
  table.addEventListener('keydown', e => {
    if (!e.target.matches('input.nv-edit')) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      const addr = Number(e.target.dataset.addr);
      e.target.value = e.target.dataset.shown ?? '';
      e.target.removeAttribute('aria-invalid');
      updateReg(addr);
    }
  });
  table.addEventListener('click', e => {
    const led = e.target.closest('button.nv-bit');
    if (!led || led.disabled) return;
    const addr = Number(led.dataset.addr);
    const word = words.get(addr);
    if (!Number.isInteger(word) || isBusy(addr)) return;
    const bit = Number(led.dataset.bit);
    const next = word ^ (1 << bit);
    writeWord(addr, next, { offset: bit, bits: 1, value: (next >> bit) & 1 });
  });

  function crcLine() {
    const stored = words.get(0x38);
    const covered = NVRAM_ADDRESSES.filter(a => a < 0x38);
    if (!Number.isInteger(stored) || !covered.every(a => words.has(a))) return 'CRC-16: not all words read.';
    const computed = nvramCrc16(covered.map(a => words.get(a)));
    // NV_NVRAM_CRC_DIS (0x27 bits 3:0) = 0xD switches the part's own NVRAM
    // check off. The DVK part on the bench (2026-11-18) has it so, and its
    // 0x38 matched no CRC variant tried (init, reflection, byte order, range):
    // with the check off a mismatch says nothing about this page's CRC.
    const checkOff = words.has(0x27) && (words.get(0x27) & 0x0F) === 0xD;
    if (computed === stored) return `CRC-16 ${hex(stored, 4)} matches the words read.`;
    if (checkOff) return `CRC-16 stored ${hex(stored, 4)}, computed ${hex(computed, 4)}. NV_NVRAM_CRC_DIS = 0xD: this part does not check its NVRAM CRC, so 0x38 need not match and the mismatch is expected.`;
    return `CRC-16 stored ${hex(stored, 4)}, computed ${hex(computed, 4)}. The datasheet does not give the bit order; a mismatch may only mean this page assumes the wrong one (MSB first, unreflected).`;
  }

  function summary() {
    if (!words.size && !failed.size) return 'Registers 0x00-0x38 hold the RAM copy of the NVRAM. Read them to fill the table.';
    const parts = [`${words.size} of ${NVRAM_ADDRESSES.length} words read${readAt ? ` at ${readAt.toLocaleTimeString()}` : ''}.`];
    if (failed.size) parts.push(`${failed.size} failed their CRC: ${[...failed].map(a => hex(a)).join(', ')}.`);
    parts.push(crcLine());
    if (edited.size) parts.push(`Changed here and not stored yet: ${[...edited].sort((a, b) => a - b).map(a => hex(a)).join(', ')}. Store (HS) keeps them; Recall (HR) undoes them.`);
    return parts.join(' ');
  }

  // Register commands are memory commands: rejected (CE_INVALID) while the
  // part is in a measurement mode, so stop any stream and exit first.
  async function prepare() {
    await activity.stop();
    const chip = ctx.chip();
    if (!chip) return null;
    await chip.exit();
    return chip;
  }

  async function readAll() {
    const chip = await prepare();
    if (!chip) return;
    await activity.start('NVRAM read', async () => { reading = false; });
    reading = true;
    words.clear();
    failed.clear();
    readAt = null;
    renderTable();            // empties the table and disables Export until the read ends
    progress.classList.remove('hidden');
    try {
      for (let i = 0; i < NVRAM_ADDRESSES.length && reading; i++) {
        const addr = NVRAM_ADDRESSES[i];
        const res = await chip.readRegister(addr);
        if (res.crcOk) words.set(addr, res.value); else failed.add(addr);
        if (res.status & STATUS.ERROR) ctx.log(`[NVRAM] ${hex(addr)}: status ${describeStatus(res.status)}\n`, 'log-badprompt');
        fill.style.width = `${Math.round(((i + 1) / NVRAM_ADDRESSES.length) * 100)}%`;
        if (i % 8 === 7) renderTable();
      }
    } catch (err) {
      ctx.log(`[NVRAM] read stopped: ${err.message}\n`, 'log-badprompt');
    } finally {
      reading = false;
      readAt = words.size ? new Date() : null;   // a stopped read still exports what it got
      progress.classList.add('hidden');
      activity.end('NVRAM read');
      renderTable();
      setText('nv-summary', summary());
    }
  }

  function meta() {
    return {
      Part: 'MLX90396',
      Read: readAt ? readAt.toISOString() : 'not read',
      Bus: link.connected ? link.busText() : '--',
      Board: link.boardIdn || '--',
      'NVRAM CRC': crcLine(),
      Source: 'registers 0x00-0x38 (RAM copy of the NVRAM), datasheet Revision 001 map',
    };
  }

  // --- VDD / INPUT source (optional REQT-5.3) ---
  // NV_AFE_VDD_INPUT_MEAS (0x25 bit 14) points the VDD channel at the supply or
  // at the MS_A0_A1 pin; the Measurement tab renames its row to match.
  const srcSel = $('vddin-source');
  let inputMode = 0;
  // This tab owns the mode; it follows the part's register wherever 0x25 is
  // seen (Read all, Write, Import, a read after Recall or Reset chip, a new
  // connection), so the select and the Measurement row never disagree.
  function syncVddInput(mode) {
    if (mode === inputMode && srcSel.value === String(mode)) return;
    inputMode = mode;
    srcSel.value = String(mode);
    ctx.setVddInput?.(mode);
  }
  async function refreshVddInput() {
    const chip = ctx.chip();
    if (!chip || reading) return;
    try {
      const r = await chip.readRegister(0x25);
      if (!r.crcOk) return;
      syncVddInput((r.value >> 14) & 1);
      if (words.size) { words.set(0x25, r.value); renderTable(); }
    } catch (_) { /* the part is busy or gone: keep what is shown */ }
  }
  ctx.refreshVddInput = refreshVddInput;
  // RT and HR from elsewhere (Reset chip, the terminal) reload every register
  // from NVRAM: edits made here are gone, so their marks go too and a table
  // that was read is read again.
  async function nvramReloaded(source) {
    edited.clear();
    if (!words.size && !failed.size) { renderTable(); await refreshVddInput(); return; }
    await readAll();
    setText('nv-summary', `${source} reloaded the registers from NVRAM; the table was read again. ${summary()}`);
  }
  ctx.nvramReloaded = nvramReloaded;
  const shown = (addr, word) => {        // keep the table in step with the write
    if (!words.size || !Number.isFinite(word)) return;
    if (words.get(addr) !== word) edited.add(addr);
    words.set(addr, word);
    renderTable();
  };
  srcSel.addEventListener('change', async () => {
    const chip = ctx.chip();
    if (!chip) return;
    await activity.stop();
    const want = Number(srcSel.value);
    try {
      const res = await chip.updateField(0x25, 14, 1, want);
      if (res.ok) {
        syncVddInput(want);
        shown(0x25, res.word);
        setText('vddin-state', want
          ? 'The VDD channel now measures the MS_A0_A1 pin (11-bit, 0 to VDD). If NV_COMM_SEL is still on auto, pin it to this bus first.'
          : 'The VDD channel measures the supply.');
      } else {
        setText('vddin-state', `Write not confirmed: ${res.reason || `read back ${hex(res.word ?? 0, 4)}`}.`);
        srcSel.value = String(inputMode);
      }
    } catch (err) {
      setText('vddin-state', `Write failed: ${err.message}`);
      srcSel.value = String(inputMode);
    }
  });

  $('btn-commsel').addEventListener('click', async () => {
    const chip = ctx.chip();
    if (!chip) return;
    await activity.stop();
    const kind = ctx.busKind();
    const value = kind === 'i2c' ? 0b10 : 0b01;
    try {
      const res = await chip.updateField(0x23, 12, 2, value);
      if (res.ok) shown(0x23, res.word);
      setText('vddin-state', res.ok
        ? `NV_COMM_SEL = 0b${value.toString(2).padStart(2, '0')} (${kind === 'i2c' ? 'I²C' : 'SPI'}): the pin is free for the INPUT measurement until a reset.`
        : `Write not confirmed (read back ${hex(res.word ?? 0, 4)}).`);
    } catch (err) {
      setText('vddin-state', `Write failed: ${err.message}`);
    }
  });

  $('nv-read').addEventListener('click', readAll);
  filter.addEventListener('input', renderTable);

  $('nv-recall').addEventListener('click', async () => {
    const chip = await prepare();
    if (!chip) return;
    try {
      const res = await chip.recall();
      if (res.crcOk) edited.clear();
      await readAll();
      const complete = !failed.size && NVRAM_ADDRESSES.every(a => words.has(a));
      setText('nv-summary', `Recall (HR) answered ${describeStatus(res.status)}${res.crcOk ? '' : ' (CRC mismatch)'}.${complete ? ' The table shows the values recalled from NVRAM.' : ''} ${summary()}`);
    } catch (err) {
      setText('nv-summary', `Recall failed: ${err.message}`);
    }
  });

  // Store, then prove it: the HS reply cannot say whether the store was
  // accepted (its status is the mode at arrival), so the registers are read,
  // stored, recalled from NVRAM (HR) and read again. Equal means the NVRAM now
  // holds them. Different means the store did not take; the recall has then
  // overwritten the unsaved working copy, so it is written back.
  $('nv-store').addEventListener('click', async () => {
    const ok = window.confirm(
      'Store (HS) writes ALL current registers into the NVRAM permanently, not only the ones you changed.\n\n'
      + 'The page unlocks the write protection, stores, locks again, then checks the result by recalling '
      + 'the NVRAM and comparing. Store now?');
    if (!ok) return;
    await bulk(storeAndVerify);
  });

  async function storeAndVerify() {
    await readAll();
    if (failed.size || NVRAM_ADDRESSES.some(a => !words.has(a))) {
      setText('nv-summary', 'Not stored: reading the registers first failed. Check the connection and try again.');
      return;
    }
    const before = new Map(words);
    const chip = await prepare();
    if (!chip) return;
    let flags = null;
    try {
      // With a key in use the store unlocks with it too, so Melexis rows edited here can stick.
      await chip.store(sessionKey ? { keys: sessionKey } : {});
      flags = await chip.readFlags();
      await chip.recall();
    } catch (err) {
      setText('nv-summary', `Store failed: ${err.message}`);
      return;
    }
    await readAll();
    const crcText = `0x38 was ${hex(before.get(0x38), 4)}, now ${hex(words.get(0x38) ?? 0, 4)}.`;
    const flagText = flags && (flags.error.length || flags.warn.length)
      ? ` Flags after the store: ${[...flags.error, ...flags.warn].join(', ')}.` : '';
    const lost = NVRAM_ADDRESSES.filter(a => a !== 0x38 && words.get(a) !== before.get(a));

    if (!lost.length) {
      edited.clear();
      renderTable();
      setText('nv-summary', `Stored and checked: a recall from NVRAM gives back every register. ${crcText}${flagText}`);
      ctx.log(`[NVRAM] Store (HS) verified. ${crcText}\n`, 'log-okprompt');
      return;
    }
    const restore = lost.filter(a => a < 0x28 || (a >= 0x32 && a <= 0x37) || (sessionKey && a <= 0x31));
    const bad = [];
    for (const a of restore) {
      try {
        const r = await chip.writeProtected(a, before.get(a), keysFor(a));
        if (!r.ok) bad.push(hex(a));
      } catch (err) { bad.push(`${hex(a)} (${err.message})`); }
    }
    await readAll();
    setText('nv-summary',
      `Store did NOT take: after a recall ${lost.length} register(s) came back with the NVRAM's older values `
      + `(${lost.map(a => hex(a)).join(', ')}).${flagText} `
      + (bad.length ? `Restoring the working copy failed for ${bad.join(', ')}.` : 'Your working copy has been written back.'));
    ctx.log(`[NVRAM] Store (HS) did not take: ${lost.map(a => hex(a)).join(', ')} differ after recall.${flagText}\n`, 'log-badprompt');
  }

  // Store and Import write several registers in a row: the table is
  // read-only meanwhile, so an edit cannot slip in between and be undone (or
  // undo theirs).
  async function bulk(fn) {
    busy = true;
    renderTable();
    try { return await fn(); } finally { busy = false; renderTable(); }
  }

  // --- Import a configuration ---
  // registers.js (parseConfigCsv, planImport) decides what may be written and
  // why the rest is left alone; this only reads the part, asks, and writes.
  const importFile = $('nv-import-file');
  $('nv-import').addEventListener('click', () => importFile.click());

  function skippedNotes(skipped) {
    const notes = [];
    const by = r => skipped.filter(s => s.reason === r);
    const list = items => items.map(s => hex(s.addr)).join(', ');
    if (by('trim').length) notes.push(`Factory trim differs in ${by('trim').length} register(s) (${list(by('trim'))}) and was left alone; tick "Also restore the factory trim" to restore it on the same part.`);
    if (by('other-part').length) notes.push(`Factory trim not restored: the file comes from another part (traceability 0x2F-0x31 differ).`);
    for (const s of by('comm')) {
      notes.push(`Kept this part's ${s.fields.map(f => `${f.name} = ${f.from} (file: ${f.to})`).join(', ')}: it decides how the page reaches the part. Edit it in the table if you really mean to change it.`);
    }
    if (by('unread').length) notes.push(`Not written, the part's value could not be read: ${list(by('unread'))}.`);
    return notes;
  }

  importFile.addEventListener('change', async () => {
    const file = importFile.files[0];
    importFile.value = '';   // the same file can be picked again
    if (!file) return;
    const parsed = parseConfigCsv(await file.text());
    if (parsed.errors.length) {
      setText('nv-summary', `Not imported, ${file.name} could not be read: ${parsed.errors.slice(0, 3).join('; ')}${parsed.errors.length > 3 ? ` (and ${parsed.errors.length - 3} more)` : ''}.`);
      return;
    }
    await bulk(() => importWords(file, parsed));
  });

  async function importWords(file, parsed) {
    // Compare against what the part holds now, not against an old table.
    await readAll();
    if (failed.size || NVRAM_ADDRESSES.some(a => !words.has(a))) {
      setText('nv-summary', 'Not imported: reading the part first failed. Check the connection and try again.');
      return;
    }
    const plan = planImport(parsed.words, words, { includeTrim: $('nv-import-trim').checked });
    const notes = skippedNotes(plan.skipped);
    const fromPart = samePart(parsed.words, words) ? 'this part' : 'another part (or no traceability in the file)';
    if (!plan.writes.length) {
      setText('nv-summary', `${file.name} matches the part already: nothing to write. ${notes.join(' ')}`);
      return;
    }

    const lines = plan.writes.map(w => `${hex(w.addr)}  ${w.fields.map(f => `${f.name} ${f.from} → ${f.to}`).join(', ')}`);
    const shown = lines.slice(0, 14).concat(lines.length > 14 ? [`… and ${lines.length - 14} more`] : []);
    const ok = window.confirm(
      `Import ${file.name} (from ${fromPart})?\n\n`
      + `${plan.writes.length} register(s) change, in the working copy only:\n\n${shown.join('\n')}`
      + (notes.length ? `\n\n${notes.join('\n')}` : '')
      + '\n\nNothing is permanent until Store (HS).');
    if (!ok) return;

    const chip = await prepare();
    if (!chip) return;
    const bad = [];
    try {
      for (const w of plan.writes) {
        const res = await chip.writeProtected(w.addr, w.to);
        if (res.readBack.crcOk && res.value !== w.from) edited.add(w.addr);
        if (!res.ok) bad.push(`${hex(w.addr)} reads back ${hex(res.value, 4)}`);
      }
    } catch (err) {
      bad.push(err.message);
    }
    await readAll();
    const done = plan.writes.length - bad.length;
    setText('nv-summary',
      `Imported ${done} of ${plan.writes.length} register(s) from ${file.name} into the working copy.`
      + (bad.length ? ` Failed: ${bad.join('; ')}.` : '')
      + ` Store (HS) makes it permanent; Recall (HR) or Reset undoes it. ${notes.join(' ')}`);
    ctx.log(`[NVRAM] Imported ${done}/${plan.writes.length} registers from ${file.name}${bad.length ? ` (${bad.length} failed)` : ''}.\n`, bad.length ? 'log-badprompt' : 'log-okprompt');
  }

  let hadChip = false;
  ctx.onChange(() => {
    const has = Boolean(ctx.chip());
    if (has && !hadChip) refreshVddInput();   // a new connection: read the part's own setting
    hadChip = has;
    if (!has) edited.clear();
    renderTable();
    if (has) return;
    reading = false;
    syncVddInput(0);
    setText('vddin-state', '');
  });
  // --- Key ---
  const keyBtn = $('nv-key');
  const keyForm = $('nv-key-form');
  const keyInputs = [$('nv-key-1'), $('nv-key-2')];
  function rebuildTable() {
    for (const t of table.querySelectorAll('tbody.nv-reg')) t.remove();
    $('nv-scale').replaceChildren();   // buildTable() draws the bit numbers again
    regs.clear();
    buildTable();
    renderTable();
  }
  function showKey(text = '') {
    keyBtn.classList.toggle('is-on', Boolean(sessionKey));
    keyBtn.textContent = sessionKey ? 'Key ✓' : 'Key';
    $('nv-key-forget').disabled = !sessionKey;
    setText('nv-key-state', text || (sessionKey
      ? 'In use for this visit: 0x28-0x31 can be edited in the table below. If the part does not take the key, nothing changes.'
      : 'Two 16-bit words in hex (0x optional): the first goes to 0x43, the second to 0x44. Kept only until you reload or Forget; never saved or logged.'));
  }
  // A key word is always hex: "1234", "0x1234", "1234h", spaces ignored.
  // (Read as a plain number, "9952" would be decimal: a wrong key, silently.)
  const keyWord = text => {
    const s = String(text).replace(/\s+/g, '').toLowerCase().replace(/^0x/, '').replace(/h$/, '');
    return /^[0-9a-f]{1,4}$/.test(s) ? parseInt(s, 16) : NaN;
  };
  keyBtn.addEventListener('click', () => {
    keyForm.hidden = !keyForm.hidden;
    keyBtn.setAttribute('aria-expanded', String(!keyForm.hidden));
    if (!keyForm.hidden) keyInputs[0].focus();
  });
  keyForm.addEventListener('submit', e => {
    e.preventDefault();
    const k = keyInputs.map(i => keyWord(i.value));
    if (!k.every(Number.isInteger)) { showKey('Each word is 1 to 4 hex digits, e.g. 1A2B or 0x1A2B. Nothing was changed.'); return; }
    sessionKey = k;
    for (const i of keyInputs) i.value = '';
    rebuildTable();
    showKey();
  });
  $('nv-key-forget').addEventListener('click', () => {
    sessionKey = null;
    melexisOk = false;
    for (const i of keyInputs) i.value = '';
    rebuildTable();
    showKey('Forgotten. 0x28-0x31 are read-only again.');
  });
  showKey();

  buildTable();
  renderTable();
}
