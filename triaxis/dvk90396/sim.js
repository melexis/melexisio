// Simulated Melexis IO board with an MLX90396 behind it, for tests: it speaks
// the SCPI the page sends and answers like the part does per datasheet
// Revision 001, checking the CRC of every command it receives. Not loaded by
// the page itself; link.test.mjs uses it in Node, and a browser test can hand
// createSimulatedPort() to the page in place of navigator.serial.

import { crc8, STATUS } from './mlx90396.js';

const KEYS = ['X0', 'Y0', 'Z0', 'X1', 'Y1', 'Z1', 'X2', 'Y2', 'Z2', 'X3', 'Y3', 'Z3', 'X02', 'Y02', 'Z02', 'X13', 'Y13', 'Z13', 'VDD'];

const STATIC_FIELD = {
  X0: 100, Y0: -200, Z0: 300, X1: 110, Y1: -210, Z1: 310, X2: 90, Y2: -190, Z2: 290,
  X3: 95, Y3: -195, Z3: 295, X02: 10, Y02: -10, Z02: 20, X13: 15, Y13: -15, Z13: 25, VDD: 1100,
};

// A magnet over a joystick sweeping a slow circle: Z large at rest, the
// in-plane and Z-gradient components following the tilt.
function movingField(t) {
  const tx = Math.sin(t * 0.8) * 0.6;
  const ty = Math.cos(t * 0.8) * 0.6;
  const f = {};
  for (let p = 0; p < 4; p++) {
    f[`X${p}`] = Math.round(500 * tx + (p === 0 || p === 1 ? 20 : -20));
    f[`Y${p}`] = Math.round(500 * ty + (p === 1 || p === 2 ? 20 : -20));
    f[`Z${p}`] = Math.round(900 - 250 * Math.hypot(tx, ty));
  }
  f.X02 = 780; f.Y02 = 10; f.Z02 = Math.round(600 * tx);
  f.X13 = 10; f.Y13 = 780; f.Z13 = Math.round(600 * ty);
  f.VDD = 1100;
  return f;
}

// The DVK's magnet slide: a small axial magnet at height SLIDE_H_MM moving
// ±SLIDE_HALF_MM along X over the chip (dipole field, Z about 900 counts on
// top). Pixels 0 and 2 sit ∓0.25 mm along X. slideX(t) is the truth the
// Position tab's tests compare against.
export const SLIDE_H_MM = 2;
export const SLIDE_HALF_MM = 6;
const SLIDE_K = 3600;   // Bz(0) = 2k/h³ = 900 counts
export const slideX = t => SLIDE_HALF_MM * Math.sin(t * 0.6);
const clip12 = v => Math.max(-2048, Math.min(2047, Math.round(v)));
// flip: the magnet turned over (Z negative on top), as on a part whose
// polarity the page must find before the ends make sense. axis 'y': the
// slide runs along Y instead (makeChip({ slide: 'y' })).
function slideField(t, flip = false, axis = 'x') {
  const xm = slideX(t);
  const h = SLIDE_H_MM;
  const k = flip ? -SLIDE_K : SLIDE_K;
  const at = dx => {
    const x = xm - dx;
    const r5 = (x * x + h * h) ** 2.5;
    return { x: (k * 3 * x * h) / r5, z: (k * (2 * h * h - x * x)) / r5 };
  };
  const f = {};
  if (axis === 'y') {
    // Along Y: pixels 1 and 3 sit ±0.25 mm along Y, the field turns in Y-Z.
    const py = [at(0), at(0.25), at(0), at(-0.25)];
    py.forEach((p, i) => { f[`X${i}`] = 0; f[`Y${i}`] = clip12(p.x); f[`Z${i}`] = clip12(p.z); });
    f.X02 = 0; f.Y02 = 0; f.Z02 = 0;
    f.X13 = 0; f.Y13 = clip12(4 * (py[1].x - py[3].x)); f.Z13 = clip12(4 * (py[1].z - py[3].z));
  } else {
    const px = [at(-0.25), at(0), at(0.25), at(0)];
    px.forEach((p, i) => { f[`X${i}`] = clip12(p.x); f[`Y${i}`] = 0; f[`Z${i}`] = clip12(p.z); });
    f.X02 = clip12(4 * (px[0].x - px[2].x)); f.Y02 = 0; f.Z02 = clip12(4 * (px[0].z - px[2].z));
    f.X13 = 0; f.Y13 = 0; f.Z13 = 0;
  }
  f.VDD = 1100;
  return f;
}

// superKey: [key1, key2] that also opens the Melexis rows 0x28-0x31 (tests
// only, made-up values; the factory keys never open them here).
export function makeChip({ addr = 0x13, crc = true, moving = false, slide = false, storeNeedsUnlock = true, storeIgnored = false, superKey = null } = {}) {
  const regs = new Map();
  for (let a = 0; a <= 0x38; a++) regs.set(a, (a * 0x0111) & 0xFFFF);
  regs.set(0x00, (9 << 6) | 37);
  regs.set(0x1E, 0x12);
  regs.set(0x22, crc ? 0x4000 : 0x0000);
  regs.set(0x23, 0x0000);
  regs.set(0x42, 0x0002);          // RST after power-up
  regs.set(0x41, 0x0000);
  // NVRAM behind the registers: HS copies 0x00-0x38 in, HR and RT copy them
  // back. A store while the write protection is on is ignored when
  // storeNeedsUnlock (what a user saw on the bench, 2026-11-19).
  const nvram = new Map();
  for (let a = 0; a <= 0x38; a++) nvram.set(a, regs.get(a));
  const recall = () => { for (let a = 0; a <= 0x38; a++) regs.set(a, nvram.get(a)); };
  let mode = 0;
  let unlocked = 0;          // 2: the factory keys are in, 3: the super key
  const keyIn = [null, null];
  let mask = 0;
  let drdy = false;
  let counter = 0;
  const t0 = Date.now();
  // press(k) scales the magnetic channels, as a magnet pushed closer would
  // (tests of the push on the Angles tab).
  let pressScale = 1;
  const rawField = () => (slide ? slideField((Date.now() - t0) / 1000, slide === 'flipped', slide === 'y' ? 'y' : 'x')
    : moving ? movingField((Date.now() - t0) / 1000) : STATIC_FIELD);
  const field = () => {
    const f = rawField();
    if (pressScale === 1) return f;
    const g = {};
    for (const [k, v] of Object.entries(f)) g[k] = k === 'VDD' ? v : Math.max(-2048, Math.min(2047, Math.round(v * pressScale)));
    return g;
  };
  // ERROR and INFO/WARN follow the flag registers 0x41/0x42 (§3.4); reading
  // those registers clears them.
  const flagBits = () => (regs.get(0x41) ? STATUS.ERROR : 0) | (regs.get(0x42) ? STATUS.WARN : 0);
  const status = (extra = 0) => ((mode << 6) | ((mode === 1 || mode === 2 ? counter : 0) << 3) | flagBits() | extra) & 0xFF;

  function handle(bytes) {
    const cmd = bytes[0] & 0xF0;
    switch (cmd) {
      // SM/SB/SWOC and EX answer with the mode the part was in when the
      // command arrived, as the part does on the bench (an EX during a single
      // measurement answers 0xC1).
      case 0x10: case 0x20: case 0x30: {
        const before = status(drdy ? STATUS.DRDY : 0);
        mask = ((bytes[0] & 0x0F) << 16) | (bytes[1] << 8) | bytes[2];
        mode = cmd === 0x10 ? 2 : cmd === 0x20 ? 1 : 3;
        drdy = true;
        counter = 0;
        return [before];
      }
      case 0x40: {
        if (mode === 2 || mode === 1) { counter = (counter + 1) & 7; drdy = true; }
        const out = [status(drdy ? STATUS.DRDY : 0)];
        const words = [];
        if (bytes[0] & 0x01) words.push(35);
        const f = field();
        KEYS.forEach((k, i) => { if (mask & (1 << (19 - i))) words.push(f[k] & 0x0FFF); });
        for (const w of words) out.push((w >> 8) & 0xFF, w & 0xFF);
        drdy = false;
        return out;
      }
      case 0x50: {
        if (mode !== 0 && mode !== 3) return [status(STATUS.ERROR), 0, 0];
        const v = regs.get(bytes[1]) ?? 0;
        if (bytes[1] === 0x41 || bytes[1] === 0x42) regs.set(bytes[1], 0);
        return [0x00, (v >> 8) & 0xFF, v & 0xFF];
      }
      case 0x60: {
        const reg = bytes[1];
        const v = (bytes[2] << 8) | bytes[3];
        if (reg === 0x43 || reg === 0x44) {
          if (reg === 0x43) { keyIn[0] = v; keyIn[1] = null; } else keyIn[1] = v;
          unlocked = keyIn[0] === 0x9952 && keyIn[1] === 0x84DE ? 2
            : superKey && keyIn[0] === superKey[0] && keyIn[1] === superKey[1] ? 3 : 0;
          return [0x00];
        }
        const melexis = reg >= 0x28 && reg <= 0x31;
        if (melexis ? unlocked === 3 : unlocked >= 2) { regs.set(reg, v); return [0x00]; }
        return [status(STATUS.ERROR)];
      }
      case 0x80: { const before = status(drdy ? STATUS.DRDY : 0); mode = 0; drdy = false; return [before]; }
      case 0xD0: recall(); return [0x00];
      case 0xE0:
        if (!storeIgnored && (!storeNeedsUnlock || unlocked >= 2)) for (let a = 0; a <= 0x38; a++) nvram.set(a, regs.get(a));
        return [0x00];
      case 0xF0: mode = 0; recall(); regs.set(0x42, 0x0002); return [0x02];
      default: return [status(STATUS.ERROR)];
    }
  }

  const cmdLength = b0 => ({ 0x10: 3, 0x20: 3, 0x30: 3, 0x40: 1, 0x50: 2, 0x60: 4 })[b0 & 0xF0] ?? 1;

  // A command with a bad or missing CRC is rejected the way the part does it
  // on the bench: CE_CRC and CE_INVALID set, and a reply of 0x00 followed by
  // zeros, with no CRC of its own. That 0x00 reads as a plausible
  // exit/memory status to a page that has the CRC off.
  const rejected = () => {
    regs.set(0x41, (regs.get(0x41) ?? 0) | 0x0003);
  };

  return {
    addr,
    regs,
    nvram,
    // Where the simulated slide magnet is now (mm along X), for tests.
    slideX: () => slideX((Date.now() - t0) / 1000),
    press: (k = 1) => { pressScale = k; },
    spi(mosi) {
      const n = cmdLength(mosi[0]);
      const command = mosi.slice(0, n);
      const bad = crc && mosi[n] !== crc8(command);
      const echoLen = n + (crc ? 1 : 0);
      if (bad) { rejected(); return new Array(mosi.length).fill(0x00); }
      let reply = handle(command);
      if (crc) reply = [...reply, crc8(reply)];
      const out = new Array(mosi.length).fill(0xFF);
      reply.forEach((b, i) => { if (echoLen + i < out.length) out[echoLen + i] = b; });
      return out;
    },
    i2c(a, written, readCount) {
      if (a !== addr) return null;
      if (written[0] !== 0x80) throw new Error('I²C command must go to register 0x80');
      const body = written.slice(1);
      const n = cmdLength(body[0]);
      const command = body.slice(0, n);
      const bad = crc && body[n] !== crc8([(a << 1) & 0xFE, 0x80, ...command]);
      if (bad) { rejected(); return new Array(readCount).fill(0x00); }
      let reply = handle(command);
      // Bench (2026-11-26): RT over I²C resets the part, but the board's read
      // of the reply fails with (ERROR) - the part is restarting.
      if ((command[0] & 0xF0) === 0xF0) return 'ERROR';
      if (crc) reply = [...reply, crc8([((a << 1) | 1) & 0xFF, ...reply])];
      while (reply.length < readCount) reply.push(0xFF);
      return reply.slice(0, readCount);
    },
  };
}

// lines: idle levels of SCL / SDA for :CON:SCL:GPIO? (tests of the I²C line
// check); i2cDead: the part never answers over I²C (:I2C:EXCHange → ERROR).
export function makeBoard(chip, { echo = false, lines = {}, i2cDead = false } = {}) {
  let push;
  const readable = new ReadableStream({ start(c) { push = t => c.enqueue(new TextEncoder().encode(t)); } });
  let buf = '';
  const parseNum = t => (/^0x/i.test(t) ? parseInt(t, 16) : parseInt(t, 10));
  const hx = b => '0x' + b.toString(16).toUpperCase().padStart(2, '0');
  let vdd = '3.30';
  const respond = line => {
    if (echo) push(line + '\r\n');
    const [head, ...rest] = line.split(' ');
    const args = rest.join(' ').split(',').map(s => s.trim()).filter(Boolean);
    if (head === '*IDN?') return push('Melexis,MelexisIO,SIMULATED,1.0\r\n(OK)>');
    if (head === ':VDD?') return push(`${vdd}\r\n(OK)>`);
    if (head === ':VDD:OFF') { vdd = '0.00'; return push('(OK)>'); }
    if (head === ':VDD:3V3') { vdd = '3.30'; return push('(OK)>'); }
    if (/^:SPI2?:WriteReaD$/i.test(head)) return push(chip.spi(args.map(parseNum)).map(hx).join(',') + '\r\n(OK)>');
    const gpio = /^:CON:(SCL|SDA):GPIO\?$/i.exec(head);
    if (gpio) return push(`${lines[gpio[1].toUpperCase()] ?? 1}\r\n(OK)>`);
    if (/^:I2C:EXCHange$/i.test(head)) {
      if (i2cDead) return push('(ERROR)>');
      const [a, n, ...bytes] = args.map(parseNum);
      const r = chip.i2c(a, bytes, n);
      if (r === 'ERROR') return push('(ERROR)>');
      return push(r ? r.map(hx).join(',') + '\r\n(OK)>' : '(NACK)>');
    }
    if (/^:I2C:ReaD$/i.test(head)) return push(parseNum(args[0]) === chip.addr ? '0xFF\r\n(OK)>' : '(NACK)>');
    return push('(OK)>');
  };
  const writable = new WritableStream({
    write(chunk) {
      buf += new TextDecoder().decode(chunk);
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line) setTimeout(() => respond(line), 1);
      }
    },
  });
  return {
    readable,
    writable,
    open: async () => {},
    close: async () => {},
    getInfo: () => ({ usbVendorId: 0x0483, usbProductId: 0x5740 }),
  };
}

export function createSimulatedPort(options = {}) {
  const chip = makeChip(options);
  return { port: makeBoard(chip, options), chip };
}
