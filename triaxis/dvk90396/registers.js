// MLX90396 register map, datasheet Revision 001 §3.9 (tables 38-40), and the
// NVRAM dump: decode, CRC-16 check, CSV and text export. DOM-free.

// [address, offset, bits, name, description]
const FIELD_TABLE = [
  [0x00, 0, 6, 'NV_GAINSEL_1PX', 'Gain single-pixel measurement'],
  [0x00, 6, 6, 'NV_GAINSEL_2PX', 'Gain dual-pixel measurement'],
  [0x01, 0, 8, 'NV_MAG_SCALE_Y', 'Sensitivity Y single-pixel measurement'],
  [0x01, 8, 8, 'NV_MAG_SCALE_Z', 'Sensitivity Z single-pixel measurement'],
  [0x02, 0, 8, 'NV_MAG_SCALE_X02', 'Sensitivity X dual-pixel measurement'],
  [0x02, 8, 8, 'NV_MAG_SCALE_Y02', 'Sensitivity Y dual-pixel measurement'],
  [0x03, 0, 8, 'NV_MAG_SCALE_Z02', 'Sensitivity Z dual-pixel measurement'],
  [0x03, 8, 8, 'NV_MAG_SCALE_X13', 'Sensitivity X dual-pixel measurement'],
  [0x04, 0, 8, 'NV_MAG_SCALE_Y13', 'Sensitivity Y dual-pixel measurement'],
  [0x04, 8, 8, 'NV_MAG_SCALE_Z13', 'Sensitivity Z dual-pixel measurement'],
  [0x05, 0, 8, 'NV_MAG_K_TCL', 'Thermal sensitivity correction (cold)'],
  [0x05, 8, 8, 'NV_MAG_K_TCH', 'Thermal sensitivity correction (hot)'],
  [0x06, 0, 9, 'NV_MAG_K_TREF', 'Thermal sensitivity correction reference'],
  [0x06, 9, 1, 'NV_K_COMP_EN', 'Sensitivity compensation enable'],
  [0x07, 0, 8, 'NV_MAG_O_OREF_X0', 'Offset X single-pixel (PX0 and PX2)'],
  [0x07, 8, 8, 'NV_MAG_O_OREF_Y0', 'Offset Y single-pixel (PX0 and PX2)'],
  [0x08, 0, 8, 'NV_MAG_O_OREF_Z0', 'Offset Z single-pixel (PX0 and PX2)'],
  [0x08, 8, 8, 'NV_MAG_O_OREF_X1', 'Offset X single-pixel (PX1 and PX3)'],
  [0x09, 0, 8, 'NV_MAG_O_OREF_Y1', 'Offset Y single-pixel (PX1 and PX3)'],
  [0x09, 8, 8, 'NV_MAG_O_OREF_Z1', 'Offset Z single-pixel (PX1 and PX3)'],
  [0x0A, 0, 8, 'NV_MAG_O_OREF_X02', 'Offset X dual-pixel measurement'],
  [0x0A, 8, 8, 'NV_MAG_O_OREF_Y02', 'Offset Y dual-pixel measurement'],
  [0x0B, 0, 8, 'NV_MAG_O_OREF_Z02', 'Offset Z dual-pixel measurement'],
  [0x0B, 8, 8, 'NV_MAG_O_OREF_X13', 'Offset X dual-pixel measurement'],
  [0x0C, 0, 8, 'NV_MAG_O_OREF_Y13', 'Offset Y dual-pixel measurement'],
  [0x0C, 8, 8, 'NV_MAG_O_OREF_Z13', 'Offset Z dual-pixel measurement'],
  [0x0D, 0, 9, 'NV_MAG_O_TREF', 'Thermal offset reference temperature'],
  [0x0D, 9, 1, 'NV_O_COMP_EN', 'Offset and offset drift compensation enable'],
  [0x0D, 10, 2, 'NV_RANGE_O_TCLH', 'Offset drift compensation range'],
  [0x0D, 12, 2, 'NV_RANGE_O_OREF', 'Offset compensation parameters'],
];

const TC_CHANNELS = ['X0', 'Y0', 'Z0', 'X1', 'Y1', 'Z1', 'X02', 'Y02', 'Z02', 'X13', 'Y13', 'Z13'];
TC_CHANNELS.forEach((ch, i) => {
  FIELD_TABLE.push([0x0E + i, 0, 8, `NV_MAG_O_TCL_${ch}`, 'Thermal offset correction (cold)']);
  FIELD_TABLE.push([0x0E + i, 8, 8, `NV_MAG_O_TCH_${ch}`, 'Thermal offset correction (hot)']);
});

FIELD_TABLE.push(
  [0x1A, 0, 8, 'NV_MAG_T_TCL', 'Temperature sensor slope correction (cold)'],
  [0x1A, 8, 8, 'NV_MAG_T_TCH', 'Temperature sensor slope correction (hot)'],
  [0x1B, 0, 9, 'NV_MAG_T_TREF', 'Temperature sensor reference'],
  [0x1B, 9, 7, 'NV_MAG_RO_XYZ01', 'Rough offset correction pixel 0 and 1'],
  [0x1C, 0, 7, 'NV_MAG_RO_XYZ23', 'Rough offset correction pixel 2 and 3'],
  [0x1C, 7, 7, 'NV_MAG_RO_XYZ0213', 'Rough offset correction pixels 02 and 13'],
  [0x1D, 0, 8, 'NV_SUP_VDD_CORR', 'Offset VDD measurement readout'],
  [0x1E, 0, 7, 'NV_COMM_I2C_ADDR', 'I²C address (5 MSBs used; 2 LSBs from MS_A0_A1)'],
  [0x1E, 7, 3, 'NV_PHY_MISO_CONFIG', 'MISO driver configuration'],
  [0x1E, 10, 6, 'NV_BURST_DATA_RATE', 'Time between burst measurements'],
  [0x1F, 0, 12, 'NV_WOC_MEAS1_THRESH', 'WOC threshold measurement 1'],
  [0x1F, 12, 4, 'NV_ALGO_HP_COMP', 'Diagnostic configuration'],
  [0x20, 0, 12, 'NV_WOC_MEAS2_THRESH', 'WOC threshold measurement 2'],
  [0x20, 12, 4, 'NV_ALGO_HP_DEMOD', 'Modulation configuration'],
  [0x21, 0, 12, 'NV_WOC_MEAS3_THRESH', 'WOC threshold measurement 3'],
  [0x21, 12, 1, 'NV_RETURN_TO_IDLE', 'Return to IDLE enable'],
  [0x21, 13, 1, 'NV_WOC_MODE', 'WOC mode (0 absolute, 1 relative)'],
  [0x21, 14, 1, 'NV_BURST_DATA_RATE_STEP', 'Burst step (0: 0.5 ms, 1: 20 ms)'],
  [0x21, 15, 1, 'NV_MEAS_COUNTER_MODE', 'Measurement counter behavior'],
  [0x22, 0, 12, 'NV_WOC_MEAS4_THRESH', 'WOC threshold measurement 4'],
  [0x22, 12, 1, 'NV_RESET_INT_B', 'INT_B behavior'],
  [0x22, 13, 1, 'NV_SINGLE_TRIG_DIS', 'CS_B trigger disable (single mode)'],
  [0x22, 14, 1, 'NV_COMM_CRC', 'Communication CRC enable'],
  [0x22, 15, 1, 'NV_PHY_RC_EN', 'EMC filters enable (limits SPI to 7 MHz)'],
  [0x23, 0, 12, 'NV_WOC_MEAS5_THRESH', 'WOC threshold measurement 5'],
  [0x23, 12, 2, 'NV_COMM_SEL', 'Bus select (00/11 auto, 01 SPI, 10 I²C)'],
  [0x23, 14, 1, 'NV_IA1_IN_SHORT_1PX', 'Short inputs single-pixel measurement'],
  [0x23, 15, 1, 'NV_IA1_IN_SHORT_2PX', 'Short inputs dual-pixel measurement'],
  [0x24, 0, 12, 'NV_WOC_MEAS6_THRESH', 'WOC threshold measurement 6'],
  [0x25, 0, 12, 'NV_WOC_TEMP_THRESH', 'WOC threshold temperature'],
  [0x25, 12, 2, 'NV_AFE_T_ADC_CNT_LSB', 'ADC count configuration'],
  [0x25, 14, 1, 'NV_AFE_VDD_INPUT_MEAS', 'VDD/INPUT channel measures (0 VDD, 1 INPUT)'],
  [0x26, 0, 4, 'NV_DIAG_UNDERTEMP_THRESH', 'Undertemperature threshold (−8 °C/LSB)'],
  [0x26, 4, 4, 'NV_DIAG_OVERTEMP_THRESH', 'Overtemperature threshold (16 °C/LSB)'],
  [0x27, 0, 4, 'NV_NVRAM_CRC_DIS', 'NVRAM CRC check disable (0xD disables)'],
  [0x27, 4, 1, 'NV_DIAG_ADC_DIS', 'Disable ADC diagnostic'],
  [0x27, 5, 1, 'NV_DIAG_HP_DIS', 'Disable magnetic signal diagnostic'],
  [0x27, 6, 1, 'NV_DIAG_IDLE_REF_DIS', 'Disable idle_ref diagnostic'],
  [0x27, 7, 1, 'NV_DIAG_INTB_DIS', 'Disable INT_B readout diagnostic'],
  [0x27, 8, 1, 'NV_DIAG_LFO_DIS', 'Disable LFO diagnostic'],
  [0x27, 9, 1, 'NV_DIAG_OSC_DIS', 'Disable main oscillator diagnostic'],
  [0x27, 10, 1, 'NV_DIAG_RING_DIS', 'Disable cracked ring diagnostic'],
  [0x27, 11, 1, 'NV_DIAG_TEMP_DIS', 'Disable temperature diagnostic'],
  [0x27, 12, 1, 'NV_PHY_ANA_INT_DIS', 'Disable analog fault reporting on INT_B'],
  [0x27, 13, 1, 'NV_PHY_DIG_INT_DIS', 'Disable digital fault reporting on INT_B'],
);

for (let a = 0x28; a <= 0x2E; a++) FIELD_TABLE.push([a, 0, 16, 'MLX-RESERVED', 'Melexis area, read-only (in NVRAM CRC)']);
FIELD_TABLE.push(
  [0x2F, 0, 8, 'NV_D_XPOS_ID', 'Traceability: die X position (read-only)'],
  [0x2F, 8, 8, 'NV_D_YPOS_ID', 'Traceability: die Y position (read-only)'],
  [0x30, 0, 5, 'NV_D_WFR_ID', 'Traceability: wafer (read-only)'],
  [0x30, 5, 11, 'NV_D_LOT_ID_LSB11', 'Traceability: lot, low 11 bits (read-only)'],
  [0x31, 0, 6, 'NV_D_LOT_ID_MSB6', 'Traceability: lot, high 6 bits (read-only)'],
  [0x31, 6, 4, 'NV_D_FAB_ID', 'Traceability: fab (read-only)'],
  [0x31, 10, 6, 'NV_D_CORDAT_ID', 'Traceability: date code (read-only)'],
);
for (let a = 0x32; a <= 0x37; a++) FIELD_TABLE.push([a, 0, 16, 'RESERVED', 'Application free space']);
FIELD_TABLE.push([0x38, 0, 16, 'NV_NVRAM_CRC16', 'NVRAM CRC-16 over 0x00-0x37']);

export const FIELDS = Object.freeze(FIELD_TABLE.map(([addr, offset, bits, name, description]) => Object.freeze({
  addr, offset, bits, name, description,
  readOnly: addr >= 0x28 && addr <= 0x31,
})));

export const NVRAM_FIRST = 0x00;
export const NVRAM_LAST = 0x38;
export const NVRAM_ADDRESSES = Object.freeze(
  Array.from({ length: NVRAM_LAST - NVRAM_FIRST + 1 }, (_, i) => NVRAM_FIRST + i),
);

export function fieldsAt(addr) {
  return FIELDS.filter(f => f.addr === addr);
}

export function fieldByName(name) {
  return FIELDS.find(f => f.name === name) || null;
}

export function fieldValue(field, word) {
  return (word >> field.offset) & ((1 << field.bits) - 1);
}

// --- NVRAM CRC-16 (§3.9.4.11): poly 0x8821, init 0x0001, final XOR 0x0000 ---
// The datasheet gives neither the bit order nor the byte order. This feeds each
// word MSB first, unreflected; a match with 0x38 confirms it, a mismatch may
// only mean the assumption is wrong.
export function nvramCrc16(words) {
  let crc = 0x0001;
  for (const word of words) {
    for (const byte of [(word >> 8) & 0xFF, word & 0xFF]) {
      crc ^= byte << 8;
      for (let i = 0; i < 8; i++) {
        crc = (crc & 0x8000) ? ((crc << 1) ^ 0x8821) & 0xFFFF : (crc << 1) & 0xFFFF;
      }
    }
  }
  return crc;
}

const hex = (v, d) => '0x' + v.toString(16).toUpperCase().padStart(d, '0');

/**
 * Rows for display/export. `words` maps address -> 16-bit value (missing or
 * null = not read).
 */
export function dumpRows(words) {
  return FIELDS.map(f => {
    const word = words.get(f.addr);
    const has = Number.isInteger(word);
    const value = has ? fieldValue(f, word) : null;
    return {
      address: hex(f.addr, 2),
      offset: f.offset,
      bits: f.bits,
      name: f.name,
      description: f.description,
      readOnly: f.readOnly,
      word: has ? hex(word, 4) : '',
      valueHex: has ? hex(value, Math.max(1, Math.ceil(f.bits / 4))) : '',
      valueDec: has ? String(value) : '',
    };
  });
}

function csvCell(text) {
  const s = String(text);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(rows, meta = {}) {
  const lines = [];
  for (const [k, v] of Object.entries(meta)) lines.push(`# ${k}: ${v}`);
  lines.push(['Address', 'Offset', 'Bits', 'Parameter', 'Description', 'Word', 'Value (hex)', 'Value (dec)'].join(','));
  for (const r of rows) {
    lines.push([r.address, r.offset, r.bits, r.name, r.description, r.word, r.valueHex, r.valueDec].map(csvCell).join(','));
  }
  return lines.join('\r\n') + '\r\n';
}

// --- Configuration import ---
// A CSV exported by the NVRAM tab is also a configuration file: its Word column
// carries every register. Not every register should be written back, though:
// - 0x01-0x1D are the part's factory trim (sensitivity, offsets, thermal
//   drift). Each part is trimmed on its own, so another part's trim would
//   de-calibrate this one. Only on request, and only from the same part.
// - 0x28-0x31 are Melexis read-only (traceability; used to recognise the part).
// - 0x38 is the NVRAM CRC: left to the part.
// - The communication fields decide how the page reaches the part (CRC on the
//   bus, bus select, I²C address, MISO driver). The part's own values are kept,
//   or an import could cut the page off from it.
export const TRIM_FIRST = 0x01;
export const TRIM_LAST = 0x1D;
export const IDENTITY_ADDRESSES = Object.freeze([0x2F, 0x30, 0x31]);
export const COMM_FIELDS = Object.freeze(['NV_COMM_I2C_ADDR', 'NV_PHY_MISO_CONFIG', 'NV_COMM_CRC', 'NV_COMM_SEL']);

export function registerRole(addr) {
  if (addr >= 0x28 && addr <= 0x31) return 'readonly';
  if (addr === 0x38) return 'crc';
  if (addr >= TRIM_FIRST && addr <= TRIM_LAST) return 'trim';
  if (addr >= NVRAM_FIRST && addr <= 0x37) return 'config';
  return 'outside';
}

const fieldMask = f => ((1 << f.bits) - 1) << f.offset;

function commMaskAt(addr) {
  return FIELDS.filter(f => f.addr === addr && COMM_FIELDS.includes(f.name)).reduce((m, f) => m | fieldMask(f), 0);
}

// Accepts 0x12, 12h or decimal.
function parseNum(text) {
  const s = String(text ?? '').trim().toLowerCase();
  if (/^0x[0-9a-f]+$/.test(s)) return parseInt(s.slice(2), 16);
  if (/^[0-9a-f]+h$/.test(s)) return parseInt(s.slice(0, -1), 16);
  if (/^\d+$/.test(s)) return parseInt(s, 10);
  return NaN;
}

function splitCsvLine(line, sep) {
  const cells = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) { cells.push(cur); cur = ''; }
    else cur += ch;
  }
  cells.push(cur);
  return cells.map(c => c.trim());
}

/**
 * Reads a configuration CSV into address -> word. Understands:
 * - the NVRAM tab's export (Address and Word columns; one row per field, so
 *   an address repeats and must carry the same word every time);
 * - the same file saved again by Excel, which may use ';' as the separator;
 * - a plain "address,value" list, with or without a header.
 * Lines starting with '#' are comments; "# key: value" ones are kept as meta.
 * Returns { words, meta, errors }; errors name the line.
 */
export function parseConfigCsv(text) {
  const words = new Map();
  const meta = {};
  const errors = [];
  const lines = String(text ?? '').replace(/^﻿/, '').split(/\r?\n/);
  let sep = null;
  let addrCol = 0;
  let wordCol = 1;
  let started = false;
  lines.forEach((raw, i) => {
    const line = raw.trim();
    const at = `line ${i + 1}`;
    if (!line) return;
    if (line.startsWith('#')) {
      const m = /^#\s*([^:]+):\s*(.*)$/.exec(line);
      if (m) meta[m[1].trim()] = m[2].trim();
      return;
    }
    if (sep === null) sep = (line.split(';').length > line.split(',').length) ? ';' : ',';
    const cells = splitCsvLine(line, sep);
    if (!started) {
      started = true;
      const lower = cells.map(c => c.toLowerCase());
      if (lower.includes('address')) {
        addrCol = lower.indexOf('address');
        wordCol = lower.indexOf('word') >= 0 ? lower.indexOf('word') : lower.findIndex(c => c.startsWith('value'));
        if (wordCol < 0) errors.push(`${at}: no Word or Value column`);
        return;
      }
    }
    const addrText = cells[addrCol] ?? '';
    const wordText = cells[wordCol] ?? '';
    if (!wordText) return;   // a register that was not read when exported
    const addr = parseNum(addrText);
    const word = parseNum(wordText);
    if (!(addr >= 0 && addr <= 0xFF)) { errors.push(`${at}: address "${addrText}" is not 0x00-0xFF`); return; }
    if (!(word >= 0 && word <= 0xFFFF)) { errors.push(`${at}: value "${wordText}" is not a 16-bit word`); return; }
    if (words.has(addr) && words.get(addr) !== word) {
      errors.push(`${at}: ${hex(addr, 2)} has ${hex(word, 4)} here but ${hex(words.get(addr), 4)} earlier`);
      return;
    }
    words.set(addr, word);
  });
  if (!words.size && !errors.length) errors.push('no register values found');
  return { words, meta, errors };
}

// True when both sets hold the same traceability words (0x2F-0x31).
export function samePart(a, b) {
  return IDENTITY_ADDRESSES.every(r => Number.isInteger(a.get(r)) && a.get(r) === b.get(r));
}

/**
 * What an import would write. `fileWords` and `chipWords` map address -> word
 * (chipWords freshly read). Returns { writes, skipped }:
 * - writes: [{ addr, from, to, fields: [{ name, from, to }] }], only words
 *   that change;
 * - skipped: [{ reason, addr, fields? }] with reason 'trim' (not asked for),
 *   'other-part' (trim from another part), 'comm' (the part's own
 *   communication fields kept; the rest of that word is still imported),
 *   'unread' (the chip's word is unknown).
 */
export function planImport(fileWords, chipWords, { includeTrim = false } = {}) {
  const writes = [];
  const skipped = [];
  const same = samePart(fileWords, chipWords);
  for (const addr of NVRAM_ADDRESSES) {
    if (!fileWords.has(addr)) continue;
    const role = registerRole(addr);
    if (role !== 'config' && role !== 'trim') continue;
    const from = chipWords.get(addr);
    let to = fileWords.get(addr);
    if (!Number.isInteger(from)) { skipped.push({ reason: 'unread', addr }); continue; }
    if (to === from) continue;
    if (role === 'trim' && !includeTrim) { skipped.push({ reason: 'trim', addr }); continue; }
    if (role === 'trim' && !same) { skipped.push({ reason: 'other-part', addr }); continue; }
    const mask = commMaskAt(addr);
    if ((to & mask) !== (from & mask)) {
      const kept = FIELDS.filter(f => f.addr === addr && COMM_FIELDS.includes(f.name)
        && fieldValue(f, to) !== fieldValue(f, from));
      skipped.push({ reason: 'comm', addr, fields: kept.map(f => ({ name: f.name, from: fieldValue(f, from), to: fieldValue(f, to) })) });
      to = (to & ~mask) | (from & mask);
    }
    if (to === from) continue;
    const fields = FIELDS.filter(f => f.addr === addr && fieldValue(f, from) !== fieldValue(f, to))
      .map(f => ({ name: f.name, from: fieldValue(f, from), to: fieldValue(f, to) }));
    writes.push({ addr, from, to, fields });
  }
  return { writes, skipped };
}

export function toText(rows, meta = {}) {
  const head = ['Address', 'Offset', 'Bits', 'Parameter', 'Word', 'Value (hex)', 'Value (dec)'];
  const body = rows.map(r => [r.address, String(r.offset), String(r.bits), r.name, r.word || '-', r.valueHex || '-', r.valueDec || '-']);
  const widths = head.map((h, i) => Math.max(h.length, ...body.map(row => row[i].length)));
  const fmt = row => row.map((cell, i) => cell.padEnd(widths[i])).join('  ').trimEnd();
  const lines = [];
  for (const [k, v] of Object.entries(meta)) lines.push(`${k}: ${v}`);
  if (lines.length) lines.push('');
  lines.push(fmt(head), widths.map(w => '-'.repeat(w)).join('  '), ...body.map(fmt));
  return lines.join('\r\n') + '\r\n';
}
