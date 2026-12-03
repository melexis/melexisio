// MLX90396 commands typed in the serial terminal (SM X0 Y0 Z0, RR 0x25, ...).
// DOM-free: parseChipCommand() turns a line into the command bytes, the
// terminal sends them with chip.command() (which adds the CRC and the I²C
// framing), and describeReply() decodes what came back.

import { CMD, CHANNELS, EX_TARGET, RM_TEMP_BIT, MAX_MEASUREMENTS, WARN_FLAGS, ERROR_FLAGS, REG_WARN, REG_ERROR,
  maskOf, channelsOf, describeStatus, decodeStatus, flagNames, s12, temperatureC, hex, crc8 } from './mlx90396.js';
import { fieldsAt, fieldValue } from './registers.js';

// What the terminal's buttons offer. `template` is put in the input to edit;
// a command without one is sent at once.
export const CHIP_COMMANDS = Object.freeze([
  // args: the short argument hint the terminal button shows.
  { name: 'SM', args: 'ch', template: 'SM X0 Y0 Z0', help: 'Start single measurement: channel names or a 20-bit mask' },
  { name: 'SB', args: 'ch', template: 'SB X0 Y0 Z0', help: 'Start burst mode: channel names or a 20-bit mask' },
  { name: 'SWOC', args: 'ch', template: 'SWOC X0 Y0 Z0', help: 'Start wake-up on change: channel names or a 20-bit mask' },
  { name: 'RM', args: '[T]', template: 'RM T', help: 'Read measurement: the channels of the last SM/SB/SWOC; T adds the temperature' },
  { name: 'RR', args: 'addr', template: 'RR 0x25', help: 'Read register: RR <address>' },
  { name: 'WR', args: 'addr val', template: 'WR 0x25 0x0000', help: 'Write register: WR <address> <value>. NVRAM registers need the keys first (WR 0x43 0x9952, WR 0x44 0x84DE)' },
  { name: 'EX', template: null, help: 'Exit to READY (EX idle / EX sleep for the others)' },
  { name: 'HR', template: null, help: 'Memory recall: NVRAM to the registers' },
  { name: 'HS', template: null, help: 'Memory store: the registers to NVRAM, permanently' },
  { name: 'RT', template: null, help: 'Reset' },
]);

const NAMES = new Set(CHIP_COMMANDS.map(c => c.name));

/**
 * The bytes that go on the bus for a command, as Mlx90396._command sends
 * them: the CRC (when on) over the I²C write header (address + W, 0x80) and
 * the command. Over I²C the header itself goes first on the wire, before
 * these bytes. For the terminal's command builder preview.
 */
export function frameBytes(bytes, { crc = true, i2cAddress = null } = {}) {
  const prefix = i2cAddress === null || i2cAddress === undefined ? [] : [(i2cAddress << 1) & 0xFE, 0x80];
  return crc ? [...bytes, crc8([...prefix, ...bytes])] : [...bytes];
}

// The write-protection keys (§3.5.3): unlock, then lock again with zeros.
export const KEY_LINES = Object.freeze({
  unlock: Object.freeze(['WR 0x43 0x9952', 'WR 0x44 0x84DE']),
  lock: Object.freeze(['WR 0x43 0x0000', 'WR 0x44 0x0000']),
});
const CHANNEL_KEYS = new Map(CHANNELS.map(c => [c.key.toUpperCase(), c.key]));

export function isChipCommand(line) {
  return NAMES.has(String(line).trim().split(/\s+/)[0].toUpperCase());
}

// Accepts 0x25, 25h or decimal.
function number(token) {
  const s = String(token ?? '').toLowerCase();
  if (/^0x[0-9a-f]+$/.test(s)) return parseInt(s.slice(2), 16);
  if (/^[0-9a-f]+h$/.test(s)) return parseInt(s.slice(0, -1), 16);
  if (/^\d+$/.test(s)) return parseInt(s, 10);
  return NaN;
}

// Channel names (X0 Y0 Z0, VDD, ...) or one number. Returns { mask } or { error }.
function parseMask(tokens) {
  if (tokens.length === 1 && !CHANNEL_KEYS.has(tokens[0].toUpperCase())) {
    const n = number(tokens[0]);
    if (!(n >= 0 && n <= 0xFFFFF)) return { error: `"${tokens[0]}" is neither a channel name nor a 20-bit mask` };
    return { mask: n };
  }
  const keys = [];
  for (const t of tokens) {
    const key = CHANNEL_KEYS.get(t.toUpperCase());
    if (!key) return { error: `unknown channel "${t}" (channels: ${CHANNELS.map(c => c.key).join(' ')})` };
    keys.push(key);
  }
  return { mask: maskOf(keys) };
}

/**
 * Parses one terminal line. Returns null when it is not a chip command,
 * { error } when it is one with bad arguments, otherwise
 * { name, bytes, dataLen, mask?, temperature?, reg?, value?, permanent? }.
 * lastMask: the mask RM reads when none is given (that of the last start).
 */
export function parseChipCommand(line, { lastMask = null } = {}) {
  const [head, ...args] = String(line).trim().split(/[\s,]+/).filter(Boolean);
  const name = (head || '').toUpperCase();
  if (!NAMES.has(name)) return null;
  const fail = error => ({ name, error });

  switch (name) {
    case 'SM': case 'SB': case 'SWOC': {
      if (!args.length) return fail(`say which channels, e.g. ${name} X0 Y0 Z0, or give a mask`);
      const m = parseMask(args);
      if (m.error) return fail(m.error);
      const op = CMD[name];
      return { name, mask: m.mask, bytes: [op | ((m.mask >> 16) & 0x0F), (m.mask >> 8) & 0xFF, m.mask & 0xFF], dataLen: 0 };
    }
    case 'RM': {
      const temperature = args.some(a => a.toUpperCase() === 'T');
      const rest = args.filter(a => a.toUpperCase() !== 'T');
      let mask = lastMask;
      if (rest.length) {
        const m = parseMask(rest);
        if (m.error) return fail(m.error);
        mask = m.mask;
      }
      if (mask === null || mask === undefined) return fail('no measurement started yet: send SM first, or name the channels, e.g. RM T X0 Y0 Z0');
      const words = channelsOf(mask).length + (temperature ? 1 : 0);
      if (!words) return fail('nothing to read: the mask has no channels; add T for the temperature');
      return { name, mask, temperature, bytes: [CMD.RM | (temperature ? RM_TEMP_BIT : 0)], dataLen: words * 2 };
    }
    case 'RR': {
      const reg = number(args[0]);
      if (args.length !== 1 || !(reg >= 0 && reg <= 0xFF)) return fail('give one register address, e.g. RR 0x25');
      return { name, reg, bytes: [CMD.RR, reg], dataLen: 2 };
    }
    case 'WR': {
      const reg = number(args[0]);
      const value = number(args[1]);
      if (args.length !== 2 || !(reg >= 0 && reg <= 0xFF) || !(value >= 0 && value <= 0xFFFF)) {
        return fail('give an address and a 16-bit value, e.g. WR 0x25 0x4000');
      }
      return { name, reg, value, bytes: [CMD.WR, reg, (value >> 8) & 0xFF, value & 0xFF], dataLen: 0 };
    }
    case 'EX': {
      const t = (args[0] || 'ready').toLowerCase();
      const target = Object.hasOwn(EX_TARGET, t) ? EX_TARGET[t] : number(t);
      if (args.length > 1 || !(target >= 0 && target <= 0x0F)) return fail('EX, EX idle or EX sleep');
      return { name, bytes: [CMD.EX | target], dataLen: 0 };
    }
    case 'HR': case 'HS': case 'RT': {
      if (args.length) return fail(`${name} takes no arguments`);
      return { name, bytes: [CMD[name]], dataLen: 0, permanent: name === 'HS' };
    }
    default:
      return null;
  }
}

/**
 * Decodes a reply ({ status, data, crcOk, rx } from chip.command) for the log.
 * crc: whether the connection uses the CRC (off: nothing was checked).
 * Returns { text, tone } with tone 'good', 'warn' or 'bad'.
 */
export function describeReply(cmd, res, { crc = true } = {}) {
  if (res.noReply) {
    return { text: `${cmd.name} → sent, no reply (${res.error}): over I²C the part restarts before the board reads its answer`, tone: 'warn' };
  }
  if (res.rx && res.rx.every(b => b === 0xFF)) {
    return { text: `${cmd.name} → no reply (all 0xFF): nothing answering, or MISO floating`, tone: 'bad' };
  }
  const status = describeStatus(res.status);
  const crcText = !crc ? 'CRC off' : res.crcOk ? 'CRC ok' : 'CRC WRONG';
  const parts = [];
  const word = i => (res.data[i * 2] << 8) | res.data[i * 2 + 1];

  if (cmd.name === 'RR') {
    const v = word(0);
    parts.push(`${hex(cmd.reg)} = ${hex(v, 4)}`);
    if (cmd.reg === REG_WARN || cmd.reg === REG_ERROR) {
      const names = flagNames(cmd.reg === REG_WARN ? WARN_FLAGS : ERROR_FLAGS, v);
      parts.push(names.length ? names.join(' ') : 'no flags');
    } else {
      const fields = fieldsAt(cmd.reg).filter(f => f.name !== 'RESERVED');
      if (fields.length) parts.push(fields.map(f => `${f.name}=${fieldValue(f, v)}`).join(' '));
    }
  } else if (cmd.name === 'RM') {
    let i = 0;
    if (cmd.temperature) parts.push(`T ${temperatureC(word(i++))} °C`);
    for (const c of channelsOf(cmd.mask)) {
      const w = word(i++);
      parts.push(`${c.key} ${c.kind === 'supply' ? w & 0x0FFF : s12(w)}`);
    }
  } else if (cmd.name === 'WR') {
    parts.push(`${hex(cmd.reg)} ← ${hex(cmd.value, 4)}`);
  } else if (cmd.mask !== undefined) {
    const n = channelsOf(cmd.mask).length;
    parts.push(`mask ${hex(cmd.mask, 5)} (${channelsOf(cmd.mask).map(c => c.key).join(' ') || 'no channels'})`);
    if (n > MAX_MEASUREMENTS) parts.push(`more than ${MAX_MEASUREMENTS}: expect MI6`);
  }

  const d = decodeStatus(res.status);
  const hints = [];
  if (d.error) hints.push('ERROR set: RR 0x41 says why');
  if (d.warn) hints.push('WARN set: RR 0x42 says why');
  if (cmd.name === 'RM' && res.crcOk && !d.drdy) hints.push('no DRDY: data not ready, send RM again');
  const tone = !res.crcOk || d.error ? 'bad' : d.warn || hints.length ? 'warn' : 'good';
  const body = parts.length ? `${parts.join(' · ')}  |  ` : '';
  return { text: `${cmd.name} → ${body}status ${status} · ${crcText}${hints.length ? '  (' + hints.join('; ') + ')' : ''}`, tone };
}
