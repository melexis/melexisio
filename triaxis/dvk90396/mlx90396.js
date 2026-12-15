// MLX90396 command layer, datasheet Revision 001 (29 Oct 2026).
//
// Transport-agnostic and DOM-free: the constructor takes a transfer function
// (bytes out, reply length in) and whether the bus is I²C, which only changes
// what the CRC covers. See .claude/skills/mlx90396/SKILL.md for the protocol;
// the section numbers below are the datasheet's.

export const CMD = Object.freeze({
  SB: 0x10, SWOC: 0x20, SM: 0x30, RM: 0x40, RR: 0x50, WR: 0x60,
  EX: 0x80, HR: 0xD0, HS: 0xE0, RT: 0xF0,
});

// §3.5.2 table 29: 0x4, 0, 0, 0, T. Rev 001 settles V0.5's 0x41/0x48 split.
export const RM_TEMP_BIT = 0x01;

export const EX_TARGET = Object.freeze({ ready: 0, idle: 1, sleep: 2 });

export const STATUS = Object.freeze({ DRDY: 0x01, WARN: 0x02, ERROR: 0x04 });

// The 20-bit measurement mask, bit 19 first (tables 27-28). Bit 0 is T_BLANK.
export const CHANNELS = Object.freeze([
  { key: 'X0', bit: 19, kind: 'abs', axis: 'x', group: 'Pixel 0' },
  { key: 'Y0', bit: 18, kind: 'abs', axis: 'y', group: 'Pixel 0' },
  { key: 'Z0', bit: 17, kind: 'abs', axis: 'z', group: 'Pixel 0' },
  { key: 'X1', bit: 16, kind: 'abs', axis: 'x', group: 'Pixel 1' },
  { key: 'Y1', bit: 15, kind: 'abs', axis: 'y', group: 'Pixel 1' },
  { key: 'Z1', bit: 14, kind: 'abs', axis: 'z', group: 'Pixel 1' },
  { key: 'X2', bit: 13, kind: 'abs', axis: 'x', group: 'Pixel 2' },
  { key: 'Y2', bit: 12, kind: 'abs', axis: 'y', group: 'Pixel 2' },
  { key: 'Z2', bit: 11, kind: 'abs', axis: 'z', group: 'Pixel 2' },
  { key: 'X3', bit: 10, kind: 'abs', axis: 'x', group: 'Pixel 3' },
  { key: 'Y3', bit: 9, kind: 'abs', axis: 'y', group: 'Pixel 3' },
  { key: 'Z3', bit: 8, kind: 'abs', axis: 'z', group: 'Pixel 3' },
  { key: 'X02', bit: 7, kind: 'diff', axis: 'x', group: 'Gradient 0-2' },
  { key: 'Y02', bit: 6, kind: 'diff', axis: 'y', group: 'Gradient 0-2' },
  { key: 'Z02', bit: 5, kind: 'diff', axis: 'z', group: 'Gradient 0-2' },
  { key: 'X13', bit: 4, kind: 'diff', axis: 'x', group: 'Gradient 1-3' },
  { key: 'Y13', bit: 3, kind: 'diff', axis: 'y', group: 'Gradient 1-3' },
  { key: 'Z13', bit: 2, kind: 'diff', axis: 'z', group: 'Gradient 1-3' },
  { key: 'VDD', bit: 1, kind: 'supply', axis: null, group: 'Supply / input' },
]);

export const T_BLANK_BIT = 0;

// §3.5.1: "a maximum of 6 measurements (magnetic and VDD/INPUT)" - VDD counts.
export const MAX_MEASUREMENTS = 6;

export function maskOf(keys) {
  const wanted = new Set(keys);
  return CHANNELS.reduce((mask, c) => (wanted.has(c.key) ? mask | (1 << c.bit) : mask), 0);
}

export function channelsOf(mask) {
  return CHANNELS.filter(c => mask & (1 << c.bit));
}

export function measurementCount(mask) {
  return channelsOf(mask).length;
}

// --- CRC-8 (§3.8): poly 0x2F, init 0xFF, final XOR 0xFF ---
export function crc8(bytes, init = 0xFF, xorout = 0xFF) {
  let crc = init;
  for (const byte of bytes) {
    crc ^= byte & 0xFF;
    for (let i = 0; i < 8; i++) {
      crc = (crc & 0x80) ? ((crc << 1) ^ 0x2F) & 0xFF : (crc << 1) & 0xFF;
    }
  }
  return (crc ^ xorout) & 0xFF;
}

// --- Status byte (§3.4) ---
const FUNCTION_NAMES = ['exit/memory', 'WOC', 'burst', 'single'];

export function decodeStatus(s) {
  const raw = s & 0xFF;
  return {
    raw,
    functionId: (raw >> 6) & 0x03,
    mode: FUNCTION_NAMES[(raw >> 6) & 0x03],
    counter: (raw >> 3) & 0x07,
    error: Boolean(raw & STATUS.ERROR),
    warn: Boolean(raw & STATUS.WARN),
    drdy: Boolean(raw & STATUS.DRDY),
  };
}

export function describeStatus(s) {
  const d = decodeStatus(s);
  const flags = [d.drdy && 'DRDY', d.warn && 'WARN', d.error && 'ERROR'].filter(Boolean);
  const counter = d.functionId === 1 || d.functionId === 2 ? ` · #${d.counter}` : '';
  return `${hex(raw8(s), 2)} · ${d.mode}${counter}${flags.length ? ' · ' + flags.join(' ') : ''}`;
}

// --- Warning (0x42) and error (0x41) registers, bit 0 first (tables 20-25) ---
export const REG_ERROR = 0x41;
export const REG_WARN = 0x42;

export const WARN_FLAGS = ['MI6', 'RST', 'OVF', 'SEC', 'OV_VDDD', 'UV_VDD', 'OV_VDD', 'UV_TEMP',
  'OV_TEMP', 'WOC_M1', 'WOC_M2', 'WOC_M3', 'WOC_M4', 'WOC_M5', 'WOC_M6', 'WOC_T'];
export const ERROR_FLAGS = ['CE_CRC', 'CE_INVALID', 'DED', 'CRCERR', 'BUS_ERROR', 'DIAG_ADC',
  'DIAG_LFO', 'DIAG_OSC', 'DIAG_DIE', 'DIAG_HP', 'DIAG_INTB'];

export const FLAG_TEXT = {
  MI6: 'more than 6 measurements requested',
  RST: 'reset (normal after power-up or RT)',
  OVF: 'ADC overflow - field too strong for the gain',
  SEC: 'NVRAM single error corrected on recall',
  OV_VDDD: 'digital supply overvoltage',
  UV_VDD: 'supply undervoltage',
  OV_VDD: 'supply overvoltage',
  UV_TEMP: 'undertemperature',
  OV_TEMP: 'overtemperature',
  WOC_T: 'wake-up on change by temperature',
  CE_CRC: 'command CRC error',
  CE_INVALID: 'command rejected (invalid now, or during memory access)',
  DED: 'NVRAM double error on recall',
  CRCERR: 'port CRC error',
  BUS_ERROR: 'internal bus error - often a register access during a measurement',
  DIAG_ADC: 'ADC diagnostic failed',
  DIAG_LFO: 'low-frequency oscillator fault',
  DIAG_OSC: 'oscillator fault',
  DIAG_DIE: 'die ring crack',
  DIAG_HP: 'Hall element or gain chain fault',
  DIAG_INTB: 'INT_B readback fault (set NV_DIAG_INTB_DIS if INT_B is not wired)',
};
for (let m = 1; m <= 6; m++) FLAG_TEXT[`WOC_M${m}`] = `wake-up on change by measurement ${m}`;

// The one transfer failure that is expected: an RT over I²C, answered by the
// board's (ERROR) prompt because the part restarted before the read (bench).
// Shared with link.js so the log and the chip layer agree.
export function isRestartError(i2c, tx, err) {
  return Boolean(i2c) && (tx[0] & 0xF0) === CMD.RT && /\(ERROR(?::[A-Za-z0-9]+)?\)\s*$/.test(String(err?.message ?? ''));
}

// After an RT that got no reply: true when RST (0x42 bit 1) is set, so the
// reset took; false when 0x42 read without it; null when 0x42 did not read.
export function resetTook(flags) {
  if (!flags || flags.warnWord === null) return null;
  return flags.warn.includes('RST');
}

export function flagNames(table, value) {
  return table.filter((_, bit) => (value >> bit) & 1);
}

// --- Write protection (§3.5.3) ---
export const REG_KEY1 = 0x43;
export const REG_KEY2 = 0x44;
const STORE_MS = 15;   // Tstore is 12 ms typical (table 17)
const UNLOCK = [[REG_KEY1, 0x9952], [REG_KEY2, 0x84DE]];
const LOCK = [[REG_KEY1, 0x0000], [REG_KEY2, 0x0000]];
// A key typed on the page ({ keys: [key1, key2] } on the protected writes
// and the store) replaces the factory keys. The page holds no key of its own
// and checks nothing: the part either takes the writes or does not.
const validKeys = keys => Array.isArray(keys) && keys.length === 2
  && keys.every(k => Number.isInteger(k) && k >= 0 && k <= 0xFFFF);

// --- Value conversions ---
// Magnetic words are 12-bit two's complement (sign bit 11).
export function s12(word) {
  const v = word & 0x0FFF;
  return v & 0x800 ? v - 0x1000 : v;
}

// Temperature is a 9-bit quantity, 1 LSB/°C, 0 LSB = 0 °C (§2.4). Taking the
// low 9 bits as signed gives the same answer whether the chip sign-extends the
// word or not, for anything inside the part's range.
export function temperatureC(word) {
  const v = word & 0x1FF;
  return v & 0x100 ? v - 0x200 : v;
}

// §2.5: the ADC converts a fixed reference against VDD, trimmed to 1100 LSB at
// 3.3 V, so the count falls as VDD rises. The inverse is derived, not quoted.
export const VDD_COUNT_AT_3V3 = 1100;
export function vddVolts(count) {
  return count > 0 ? (3.3 * VDD_COUNT_AT_3V3) / count : NaN;
}

// Factory-trim scales (§2.3), valid only at the factory gain.
export const LSB_PER_MT_1PX = 20;
export const LSB_PER_MT_PER_MM_2PX = 120;

export function hex(value, digits = 2) {
  return '0x' + (value >>> 0).toString(16).toUpperCase().padStart(digits, '0');
}

function raw8(v) { return v & 0xFF; }

// --- The device ---
export class Mlx90396 {
  /**
   * @param {(tx:number[], rxCount:number) => Promise<number[]>} transfer
   *        sends tx and returns exactly rxCount reply bytes (status first)
   * @param {{crc?:boolean, i2cAddress?:number|null}} options
   *        i2cAddress set means I²C framing: the CRCs then include the address
   *        byte and, on the write side, the 0x80 command register
   */
  constructor(transfer, { crc = true, i2cAddress = null } = {}) {
    this.transfer = transfer;
    this.crc = crc;
    this.i2cAddress = i2cAddress;
    this._lock = Promise.resolve();
    // Kept from every command that goes out, whoever sends it (page or
    // terminal): the channels of the last SM/SB/SWOC, which is what an RM
    // reads, and whether a burst or WOC is still running.
    this.lastMask = null;
    this.continuous = false;
  }

  // One command at a time: a second caller waits for the bus.
  _op(fn) {
    const run = this._lock.then(fn);
    this._lock = run.then(() => {}, () => {});
    return run;
  }

  _writePrefix() {
    return this.i2cAddress === null ? [] : [(this.i2cAddress << 1) & 0xFE, 0x80];
  }

  _readPrefix() {
    return this.i2cAddress === null ? [] : [((this.i2cAddress << 1) | 1) & 0xFF];
  }

  // Sends one command, returns { status, data, crcOk }. dataLen excludes the
  // status byte and the CRC. secret: the bytes after the register address
  // (and so the CRC, which would give them away) are kept out of every log.
  async _command(bytes, dataLen = 0, { secret = false } = {}) {
    const tx = this.crc ? [...bytes, crc8([...this._writePrefix(), ...bytes])] : [...bytes];
    const rxLen = 1 + dataLen + (this.crc ? 1 : 0);
    let rx;
    try {
      rx = await this.transfer(tx, rxLen, secret ? { secret: true } : undefined);
    } catch (err) {
      // Bench, I²C (2026-11-26): RT resets the part before the board reads
      // the reply (:I2C:EXCHange stops between write and read), so the
      // exchange fails with (ERROR) although the reset took: RST was set
      // afterwards. Reported as sent with no reply; whether it took is for
      // the caller to check with readFlags (resetTook). Anything else - a
      // NACK (wrong address, no power), a timeout, a closed port, any SPI
      // failure - is a real fault and still throws.
      if (!isRestartError(this.i2cAddress !== null, bytes, err)) throw err;
      return { status: null, data: [], crcOk: false, noReply: true, error: err.message, tx, rx: [] };
    }
    const body = rx.slice(0, 1 + dataLen);
    // All 0xFF is a floating MISO or nobody answering, and it would pass: the
    // CRC of a lone 0xFF is 0xFF. A real status is never 0xFF (single mode
    // always reports counter 0), so it is refused with the CRC on or off.
    const floating = rx.every(b => b === 0xFF);
    const crcOk = !floating && (!this.crc || crc8([...this._readPrefix(), ...body]) === rx[1 + dataLen]);
    this._track(bytes, crcOk);
    return { status: rx[0], data: body.slice(1), crcOk, tx, rx };
  }

  _track(bytes, crcOk) {
    const op = bytes[0] & 0xF0;
    if (op === CMD.SM || op === CMD.SB || op === CMD.SWOC) {
      this.lastMask = ((bytes[0] & 0x0F) << 16) | ((bytes[1] ?? 0) << 8) | (bytes[2] ?? 0);
      if (op !== CMD.SM && crcOk) this.continuous = true;
    } else if ((op === CMD.EX || op === CMD.RT) && crcOk) {
      this.continuous = false;
    }
  }

  // Burst and WOC reject register access and SM (bench), so anything that
  // needs READY exits first when one was left running, e.g. by an SB typed
  // in the terminal. A no-op otherwise.
  async _leaveContinuous() {
    if (this.continuous) await this._command([CMD.EX]);
  }

  command(bytes, dataLen = 0) {
    return this._op(() => this._command(bytes, dataLen));
  }

  // --- Measurement commands ---
  _start(cmd, mask) {
    const m = mask & 0xFFFFF;
    return this._command([cmd | ((m >> 16) & 0x0F), (m >> 8) & 0xFF, m & 0xFF]);
  }

  startSingle(mask) { return this._op(() => this._start(CMD.SM, mask)); }
  startBurst(mask) { return this._op(() => this._start(CMD.SB, mask)); }
  startWoc(mask) { return this._op(() => this._start(CMD.SWOC, mask)); }

  async _readMeasurement(mask, temperature) {
    const channels = channelsOf(mask);
    const words = channels.length + (temperature ? 1 : 0);
    const res = await this._command([CMD.RM | (temperature ? RM_TEMP_BIT : 0)], words * 2);
    const word = i => (res.data[i * 2] << 8) | res.data[i * 2 + 1];
    let i = 0;
    // Temperature is converted first and is read first; no figure in Rev 001
    // shows an RM with T set, so this order is the reference app's.
    const tempWord = temperature ? word(i++) : null;
    const values = {};
    const rawWords = {};
    for (const c of channels) {
      const w = word(i++);
      rawWords[c.key] = w;
      // VDD/INPUT is a magnitude, not a signed field component.
      values[c.key] = c.kind === 'supply' ? (w & 0x0FFF) : s12(w);
    }
    return {
      ...res,
      temperatureWord: tempWord,
      temperatureC: tempWord === null ? null : temperatureC(tempWord),
      values,
      rawWords,
    };
  }

  readMeasurement(mask, { temperature = false } = {}) {
    return this._op(() => this._readMeasurement(mask, temperature));
  }

  // SM, then RM until DRDY (or `tries` runs out). Over the Melexis IO one SCPI
  // round trip already outlasts the conversion, so the first RM normally has it.
  measureOnce(mask, { temperature = false, tries = 4 } = {}) {
    return this._op(async () => {
      await this._leaveContinuous();
      const started = await this._start(CMD.SM, mask);
      if (!started.crcOk) return { ...started, values: {}, started };
      let res;
      for (let n = 0; n < tries; n++) {
        res = await this._readMeasurement(mask, temperature);
        if (!res.crcOk || res.status & STATUS.DRDY) break;
      }
      return { ...res, started };
    });
  }

  // --- Registers ---
  async _readRegister(reg) {
    await this._leaveContinuous();
    const res = await this._command([CMD.RR, reg & 0xFF], 2);
    return { ...res, value: (res.data[0] << 8) | res.data[1] };
  }

  readRegister(reg) { return this._op(() => this._readRegister(reg)); }

  async _writeRegister(reg, value, opts) {
    await this._leaveContinuous();
    return this._command([CMD.WR, reg & 0xFF, (value >> 8) & 0xFF, value & 0xFF], 0, opts);
  }

  // The factory keys, or the ones given (kept out of the logs).
  async _unlock(keys) {
    if (keys === undefined || keys === null) {
      for (const [r, v] of UNLOCK) await this._writeRegister(r, v);
      return;
    }
    if (!validKeys(keys)) throw new Error('a key is two 16-bit words');
    await this._writeRegister(REG_KEY1, keys[0], { secret: true });
    await this._writeRegister(REG_KEY2, keys[1], { secret: true });
  }

  writeRegister(reg, value) { return this._op(() => this._writeRegister(reg, value)); }

  // Unlock, write, read back, lock again. Returns the read-back value.
  writeProtected(reg, value, { keys } = {}) {
    return this._op(async () => {
      await this._unlock(keys);
      try {
        const w = await this._writeRegister(reg, value);
        const back = await this._readRegister(reg);
        return { ok: w.crcOk && back.crcOk && back.value === (value & 0xFFFF), write: w, readBack: back, value: back.value };
      } finally {
        for (const [r, v] of LOCK) await this._writeRegister(r, v);
      }
    });
  }

  // Read-modify-write of one field, protected. Fails without writing when the
  // read is bad: substituting 0 would wipe the neighbouring fields.
  updateField(reg, offset, bits, fieldValue, { keys } = {}) {
    return this._op(async () => {
      const cur = await this._readRegister(reg);
      if (!cur.crcOk) return { ok: false, reason: 'read failed (CRC)', readBack: cur };
      const fieldMask = ((1 << bits) - 1) << offset;
      const next = (cur.value & ~fieldMask) | ((fieldValue << offset) & fieldMask);
      await this._unlock(keys);
      try {
        const w = await this._writeRegister(reg, next & 0xFFFF);
        const back = await this._readRegister(reg);
        const got = (back.value & fieldMask) >> offset;
        return { ok: w.crcOk && back.crcOk && got === (fieldValue & ((1 << bits) - 1)), value: got, word: back.value, write: w, readBack: back };
      } finally {
        for (const [r, v] of LOCK) await this._writeRegister(r, v);
      }
    });
  }

  // --- Mode and memory ---
  exit(target = EX_TARGET.ready) { return this.command([CMD.EX | (target & 0x0F)]); }
  recall() { return this._op(async () => { await this._leaveContinuous(); return this._command([CMD.HR]); }); }

  // HS inside an unlock/lock pair. §3.5.3 only says the keys release the
  // protection "to edit some registers"; on the bench (2026-11-19) a user's
  // HS sent while locked did not stick. Unlocking costs nothing if HS does
  // not need it. The store takes 12 ms (Tstore, table 17), so the lock waits.
  // The reply status is the mode at arrival (bench), so it cannot tell whether
  // the store was accepted: verify with a recall (see the NVRAM tab).
  store({ keys } = {}) {
    return this._op(async () => {
      await this._unlock(keys);
      try {
        const res = await this._command([CMD.HS]);
        await new Promise(r => setTimeout(r, STORE_MS));
        return res;
      } finally {
        for (const [r, v] of LOCK) await this._writeRegister(r, v);
      }
    });
  }
  reset() { return this.command([CMD.RT]); }

  // Connection test: is a real MLX90396 answering with this CRC setting?
  // Exits to READY and returns { ok, res, why }.
  //
  // The status carries the mode the part was in when the command arrived
  // (bench): an EX sent while a single or burst measurement still runs answers
  // with that mode's ID. A valid reply with another ID therefore gets a second
  // EX, which comes from READY and answers exit/memory.
  //
  // Without a CRC an exit/memory status proves little: a part that expects a
  // CRC still answers 0x00 to a CRC-less command (bench), and so would a MISO
  // held low. A real CRC-off part reads back its I²C address field (factory
  // 0x12, one of 0x10-0x13) and NV_COMM_CRC = 0; the rejected reads on the
  // bench came back as 0x0000 and 0x0400.
  async verifyAnswer() {
    let res = await this.exit(EX_TARGET.ready);
    if (res.crcOk && decodeStatus(res.status).functionId !== 0) res = await this.exit(EX_TARGET.ready);
    if (!res.crcOk || decodeStatus(res.status).functionId !== 0) return { ok: false, res };
    if (this.crc) return { ok: true, res };
    const r1e = await this.readRegister(0x1E);
    const r22 = await this.readRegister(0x22);
    const addrOk = (r1e.value & 0x7C) === 0x10;   // NV_COMM_I2C_ADDR = 0b00100xx
    const crcOff = ((r22.value >> 14) & 1) === 0;
    if (addrOk && crcOff) return { ok: true, res };
    return {
      ok: false, res,
      why: `with the CRC off the replies look rejected (0x1E reads ${hex(r1e.value, 4)}, 0x22 reads ${hex(r22.value, 4)})`,
    };
  }

  // Reads (and so clears) the warning and/or error register.
  readFlags({ warn = true, error = true } = {}) {
    return this._op(async () => {
      const out = { warn: [], error: [], warnWord: null, errorWord: null, failed: false };
      if (warn) {
        const r = await this._readRegister(REG_WARN);
        if (r.crcOk) { out.warnWord = r.value; out.warn = flagNames(WARN_FLAGS, r.value); } else out.failed = true;
      }
      if (error) {
        const r = await this._readRegister(REG_ERROR);
        if (r.crcOk) { out.errorWord = r.value; out.error = flagNames(ERROR_FLAGS, r.value); } else out.failed = true;
      }
      return out;
    });
  }
}
