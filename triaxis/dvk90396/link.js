// Serial link to the Melexis IO board: Web Serial port, SCPI transport, bus
// bring-up, and the SPI / I²C byte transfers the chip layer runs on.
//
// The SCPI engine is the one from ../mlx90396-voxdale/app.js (one query at a
// time, a reply ends at its `(<status>)>` prompt, unplug handled), except that
// it returns every line received before the prompt instead of guessing which
// one holds the data; parseBytes() then picks the byte line out.

import { isRestartError } from './mlx90396.js';

// DMB_Melexis.IO rev1.0, the daughter board that carries the EVB90396 on the
// board's headers (from the CesTest driver evb90396_py_api.py):
// - 3V3_EN on A1 and 5V_EN on A2 drive the LEDs of photo relays S1 / S2,
//   anode on 3.3 V through 560 Ω: a supply is on only while its pin is LOW.
// - MS_A0_A1 on A0: low = SPI, released or high = I²C at 0x13.
// - The part reads MS at power-up, so every bring-up power-cycles it. A0 is
//   driven low while the supply is off: left high it powers the part through
//   its MS pin, which then keeps its state and its old bus.
// Init steps are SCPI strings, { wait: ms }, or { cmd, optional: true } for
// one whose failure does not matter.
const DMB_OFF_MS = 300;   // 0.3 s worked on the DMB; shorter not tried
const DMB_UP_MS = 50;     // the part answered 16-20 ms after 3V3_EN went low
// A2 left floating keeps S2 dark (no 5 V) whichever way it was driven before.
const DMB_RELEASE_5V = [{ cmd: ':A2:GPIO:DEINIT', optional: true }];
export const dmbPowerOff = () => [':A1:GPIO:INIT:OUT 1', ':A0:GPIO:INIT:OUT 0', { wait: DMB_OFF_MS }];
export const dmbPowerOn = kind => (kind === 'spi'
  ? [':A0:GPIO:INIT:OUT 0', ':A1:GPIO:INIT:OUT 0', { wait: DMB_UP_MS }]
  : [':A0:GPIO:INIT:IN', ':A1:GPIO:INIT:OUT 0', { wait: DMB_UP_MS }, ':A0:GPIO:INIT:OUT 1']);

// 'Melexis,MelexisIO,<serial>,v1.4.2' -> [1, 4, 2]; null when not found.
export function firmwareVersion(idn) {
  const f = String(idn ?? '').split(',').map(x => x.trim());
  const m = f.length > 3 && /^v?(\d+)\.(\d+)(?:\.(\d+))?/i.exec(f[3]);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)] : null;
}
const versionBelow = (v, min) => { for (let i = 0; i < 3; i++) if (v[i] !== min[i]) return v[i] < min[i]; return false; };

export const BUSES = Object.freeze({
  spi: {
    label: 'SPI, cable (:SPI)',
    prefix: ':SPI',
    kind: 'spi',
    vdd: '3.3 V',
    init: () => [':SPI:Init 0', ':CON:CS1:GPIO:INIT:OUT 0', ':SPI:BUFfer 1,1,1,1,0', ':VDD:3V3'],
  },
  spi2: {
    label: 'SPI, header (:SPI2, DMB_Melexis.IO)',
    prefix: ':SPI2',
    kind: 'spi',
    header: true,
    vdd: '3.3 V (A1, photo relay S1)',
    // The EVB90396 on the DMB_Melexis.IO rev1.0 on the board's headers, as
    // the CesTest driver that passed on it does it (evb90396_py_api.py,
    // CONNECTOR_HEADERS, 2026-12-02): SPI2 on H5, chip select CS0 on RX,
    // mode 3, ~1 MHz, MS_A0_A1 on A0 held low, then a power cycle so the
    // part starts in SPI.
    // ':SPI2:Init 3' (no CS pins), not 'Init 0': SPI2's default CS0 is A2,
    // which on the DMB is 5V_EN - an active-low relay - so 'Init 0' would put
    // 5 V on the EVB on every transfer. RX idles high before it becomes CS0.
    // Needs firmware v1.4.0 or newer: v1.0.1 reads all 0x00 on SPI2, and
    // v0.5.1 also breaks ':SPI2:CPHA 1' (stores 2: mode 2 instead of 3).
    minFirmware: [1, 4, 0],
    init: () => [
      ...DMB_RELEASE_5V,
      ':SPI2:Init 3', ':RX:GPIO:INIT:OUT 1', ':SPI2:SET:CS0 0',
      ':SPI2:CPOL 1', ':SPI2:CPHA 1', ':SPI2:FirstBit 0', ':SPI2:DATAsize 0', ':SPI2:PRESCaler 64',
      ...dmbPowerOff(), ...dmbPowerOn('spi'),
    ],
  },
  i2ch: {
    label: 'I²C, header (DMB_Melexis.IO)',
    prefix: ':I2C',
    kind: 'i2c',
    header: true,
    vdd: '3.3 V (A1, photo relay S1)',
    // The same daughter board, I²C on H4 (SDA, SCL: the board's main :I2C
    // bus). The part powers up with MS_A0_A1 released (A0 an input, the EVB's
    // pull-up takes it to VDD: I²C, address 0x13), then A0 is driven high.
    minFirmware: [1, 4, 0],
    init: (cfg) => [
      ...DMB_RELEASE_5V,
      ':I2C:INIT', `:I2C:FREQuency ${cfg.i2cSpeed}`,
      ...dmbPowerOff(), ...dmbPowerOn('i2c'),
    ],
  },
  i2c: {
    label: 'I²C (:I2C)',
    prefix: ':I2C',
    kind: 'i2c',
    vdd: '3.3 V',
    // With the SPI cable plugged too, I²C does not work on the DVK: the SPI
    // cable holds SCL (= SCLK) low, and nothing the board can be told
    // releases it (:SPI:DeInit, the pins as inputs, :SPI:BUFfer 0,0,0,0,0 all
    // tried on a part, 2026-12-01). Unplug the SPI cable for I²C.
    init: (cfg) => [':I2C:INIT', `:I2C:FREQuency ${cfg.i2cSpeed}`, ':VDD:3V3'],
  },
});

// The board's I²C speeds, as the fir/ and tools/ pages use them.
export const I2C_SPEEDS = ['100k', '400k', '1000k'];

// The four addresses MS_A0_A1 can give (upper bits 0b00100 from register 0x1E).
export const MLX90396_I2C_ADDRESSES = [0x10, 0x11, 0x12, 0x13];

const SCPI_PROMPT_RE = /\(([A-Za-z_][A-Za-z0-9_]*(?::[A-Za-z0-9]+)?)\)>\s*$/;
const BYTE_RE = /^(?:0x)?[0-9a-f]{1,2}$/i;

export const hex = (v, d = 2) => '0x' + (v >>> 0).toString(16).toUpperCase().padStart(d, '0');
const hexBytes = bytes => bytes.map(b => (b >>> 0).toString(16).toUpperCase().padStart(2, '0')).join(' ');

// The MLX90396 command in the first byte's high nibble (§3.5), for the log.
const COMMAND_NAMES = { 0x1: 'SB', 0x2: 'SWOC', 0x3: 'SM', 0x4: 'RM', 0x5: 'RR', 0x6: 'WR', 0x8: 'EX', 0xD: 'HR', 0xE: 'HS', 0xF: 'RT' };
const commandName = tx => COMMAND_NAMES[(tx[0] >> 4) & 0xF] || '?';

// The last line that is nothing but byte tokens. An echoed command line has
// commas too, but its first field is not a byte, which keeps it out.
export function parseBytes(text) {
  const lines = String(text ?? '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const tokens = lines[i].split(/[,\s]+/).filter(Boolean);
    if (tokens.length && tokens.every(t => BYTE_RE.test(t))) {
      return tokens.map(t => parseInt(t.replace(/^0x/i, ''), 16));
    }
  }
  return [];
}

export class Link extends EventTarget {
  constructor() {
    super();
    this.port = null;
    this.reader = null;
    this.writer = null;
    this.readableClosed = null;
    this.writableClosed = null;
    this.reading = false;
    this.config = null;          // { driver, baudRate, bus, i2cAddr, i2cSpeed, portText }
    this.busState = 'idle';      // idle | starting | ready | failed
    this.busError = '';
    this.boardIdn = '';
    this._lock = Promise.resolve();
    this._waiter = null;
    this._rx = '';
    this._closing = false;
  }

  get connected() { return Boolean(this.port && this.config); }
  get isScpi() { return this.connected && this.config.driver === 'scpi'; }
  get bus() { return this.config && this.config.bus ? BUSES[this.config.bus] : null; }

  // source: 'system' for the link's own messages, otherwise who sent the
  // query the line belongs to - 'page' or 'user' (the terminal).
  log(text, cls = 'log-rx', source = 'system') {
    this.dispatchEvent(new CustomEvent('log', { detail: { text, cls, source } }));
  }

  _changed() {
    this.dispatchEvent(new Event('change'));
  }

  // --- Port ---
  async open(config) {
    const port = await navigator.serial.requestPort();
    await port.open({ baudRate: config.baudRate });
    this.port = port;

    const decoder = new TextDecoderStream();
    const encoder = new TextEncoderStream();
    this.readableClosed = port.readable.pipeTo(decoder.writable);
    this.writableClosed = encoder.readable.pipeTo(port.writable);
    this.reader = decoder.readable.getReader();
    this.writer = encoder.writable.getWriter();
    this.reading = true;

    const info = port.getInfo ? port.getInfo() : {};
    const h4 = v => hex(v, 4);
    const portText = Number.isInteger(info.usbVendorId)
      ? `VID ${h4(info.usbVendorId)} · PID ${h4(info.usbProductId)}` : 'Serial port';
    this.config = { ...config, portText };
    this.busState = 'idle';
    this.busError = '';
    this.boardIdn = '';
    this._readLoop();
    this.log(`[SYSTEM] Port open at ${config.baudRate} baud.\n`, 'log-okprompt');
    this._changed();
  }

  async _readLoop() {
    try {
      while (this.reading) {
        const { value, done } = await this.reader.read();
        if (done) break;
        if (value) this._onText(value);
      }
    } catch (err) {
      if (!this._closing) this.log(`[RX ERROR]: ${err.message}\n`, 'log-badprompt');
    } finally {
      try { this.reader?.releaseLock(); } catch (_) { /* already released */ }
    }
  }

  async close(reason = 'manual') {
    if (this._closing || !this.port) return;
    this._closing = true;
    try {
      this.reading = false;
      this._settle(w => w.reject(new Error('Port closed')));
      this._lock = Promise.resolve();
      // Guarded: after an unplug these reject with NetworkError, and an
      // unguarded await would leave the page stuck on "Disconnect".
      try { if (this.reader) { await this.reader.cancel(); this.reader.releaseLock(); } } catch (_) { /* gone */ }
      try { if (this.writer) { await this.writer.close(); this.writer.releaseLock(); } } catch (_) { /* gone */ }
      if (this.readableClosed) await this.readableClosed.catch(() => {});
      if (this.writableClosed) await this.writableClosed.catch(() => {});
      try { await this.port.close(); } catch (_) { /* gone */ }
    } finally {
      this.port = null; this.reader = null; this.writer = null;
      this.readableClosed = null; this.writableClosed = null;
      this.config = null;
      this.busState = 'idle';
      this.busError = '';
      this.boardIdn = '';
      this._rx = '';
      this._closing = false;
      this.log(`[SYSTEM] Port closed${reason === 'unplugged' ? ' (device removed)' : ''}.\n`, 'log-badprompt');
      this._changed();
    }
  }

  // --- SCPI ---
  _onText(text) {
    for (const ch of text) {
      if (ch === '\n' || ch === '\r') {
        const line = this._rx.trim();
        this._rx = '';
        if (!line) continue;
        if (this.config?.driver === 'arduino') {
          this.dispatchEvent(new CustomEvent('line', { detail: line }));
        } else {
          this._onLine(line);
        }
      } else {
        this._rx += ch;
        if (this.config?.driver === 'scpi' && SCPI_PROMPT_RE.test(this._rx)) {
          const line = this._rx.trim();
          this._rx = '';
          this._onLine(line);
        }
      }
    }
  }

  _onLine(line) {
    const prompt = SCPI_PROMPT_RE.exec(line);
    const w = this._waiter;
    // A line with no query waiting is the board talking on its own.
    const source = w ? w.source : 'page';
    // A board that echoes a secret command would put it back in the log.
    const echo = text => w && w.secret && text === w.cmd;
    if (!prompt) {
      if (!echo(line)) this.log(line + '\n', 'log-rx', source);
      if (w && line !== w.cmd) w.lines.push(line);
      return;
    }
    const data = line.slice(0, prompt.index).trim();
    if (data) {
      if (!echo(data)) this.log(data + '\n', 'log-rx', source);
      if (w && data !== w.cmd) w.lines.push(data);
    }
    if (prompt[1] === 'OK') {
      this.log('(OK)>\n', 'log-okprompt', source);
      this._settle(x => x.resolve(x.lines.join('\n')));
    } else {
      this.log(`(${prompt[1]})>\n`, 'log-badprompt', source);
      this._settle(x => x.reject(new Error(`${x.cmd.split(' ')[0]} → (${prompt[1]})`)));
    }
  }

  _settle(fn) {
    const w = this._waiter;
    if (!w) return;
    clearTimeout(w.timer);
    this._waiter = null;
    fn(w);
    w.release();
  }

  // One query at a time. Joins the queue before awaiting so two callers
  // behind the same in-flight query cannot both claim the next reply.
  // source 'user' marks a command typed in the terminal, so its traffic can be
  // shown apart from the page's own. secret: the command's arguments carry a
  // key, so only its name is logged.
  async query(cmd, { timeoutMs = 2500, source = 'page', secret = false } = {}) {
    let release;
    const mine = new Promise(r => { release = r; });
    const prev = this._lock;
    this._lock = mine;
    await prev;

    if (!this.writer || !this.isScpi) {
      release();
      throw new Error('Not connected to an SCPI board');
    }

    return new Promise((resolve, reject) => {
      const w = { cmd: cmd.trim(), lines: [], resolve, reject, release, source, secret };
      this._waiter = w;
      this.log(`> ${secret ? `${w.cmd.split(' ')[0]} (key, not shown)` : w.cmd}\n`, 'log-tx', source);
      this.writer.write(w.cmd + '\n').catch(err => {
        if (this._waiter === w) this._settle(x => x.reject(err));
      });
      w.timer = setTimeout(() => {
        if (this._waiter !== w) return;
        this._waiter = null;
        w.reject(new Error(`Timeout on ${w.cmd.split(' ')[0]}`));
        w.release();
      }, timeoutMs);
    });
  }

  // Raw line for a stream device (the Arduino driver): no prompt, no reply to
  // wait for; whatever comes back arrives as 'line' events.
  async sendLine(text) {
    if (!this.writer) throw new Error('Not connected');
    this.log(`> ${text}\n`, 'log-tx', 'user');
    await this.writer.write(text + '\n');
  }

  async tryQuery(cmd, options) {
    try { return { ok: true, text: await this.query(cmd, options) }; }
    catch (err) { return { ok: false, text: err.message }; }
  }

  // --- Bus ---
  async bringUp() {
    const cfg = this.config;
    if (!this.isScpi) return;
    this.busState = 'starting';
    this.busError = '';
    this._changed();
    await new Promise(r => setTimeout(r, 200));

    const idn = await this.tryQuery('*IDN?');
    if (this.config !== cfg) return;
    this.boardIdn = idn.ok ? (idn.text.split(/\r?\n/).find(l => l.trim()) || 'answered, no identity') : 'no reply to *IDN?';

    try {
      const bus = BUSES[cfg.bus];
      if (bus.minFirmware) {
        const v = firmwareVersion(this.boardIdn);
        const need = 'v' + bus.minFirmware.join('.');
        if (!v) this.log(`[SYSTEM] Firmware version not found in *IDN?; ${bus.label} needs ${need} or newer.
`, 'log-warn');
        else if (versionBelow(v, bus.minFirmware)) {
          throw new Error(`Melexis IO firmware v${v.join('.')} is too old for ${bus.label}: ${need} or newer is needed `
            + '(older firmware reads all 0x00 on the header). Update it with Tools → DFU update.');
        }
      }
      await this.runSteps(bus.init(cfg));
      // POR to READY is 0.6-1.2 ms (§2.7); the SCPI round trips already cover
      // it, this only makes the margin explicit.
      await new Promise(r => setTimeout(r, 5));
      if (this.config !== cfg) return;
      this.busState = 'ready';
      this.log(`[SYSTEM] ${this.busText()} ready.\n`, 'log-okprompt');
    } catch (err) {
      if (this.config !== cfg) return;
      this.busState = 'failed';
      this.busError = err.message;
      this.log(`[INIT ERROR]: ${err.message}\n`, 'log-badprompt');
    }
    this._changed();
  }

  // Runs init steps (see dmbPowerOff): strings, { wait }, { cmd, optional }.
  async runSteps(steps) {
    for (const step of steps) {
      if (typeof step === 'string') await this.query(step);
      else if (step.wait) await new Promise(r => setTimeout(r, step.wait));
      else if (step.optional) await this.tryQuery(step.cmd);
      else await this.query(step.cmd);
    }
  }

  // The part's supply: :VDD on the cable, the S1 relay (A1) on the DMB.
  async supplyOn() {
    const bus = this.bus;
    if (bus?.header) await this.runSteps(dmbPowerOn(bus.kind));
    else await this.query(':VDD:3V3');
  }

  async supplyOff() {
    if (this.bus?.header) await this.runSteps(dmbPowerOff());
    else await this.query(':VDD:OFF');
  }

  busText() {
    const c = this.config;
    if (!c || c.driver !== 'scpi') return '--';
    if (BUSES[c.bus].kind === 'i2c') {
      return `I²C${c.bus === 'i2ch' ? ' (header)' : ''}, address ${hex(c.i2cAddr)}, ${c.i2cSpeed}Hz`;
    }
    return BUSES[c.bus].label;
  }

  // One chip command on the wire: tx out, rxCount reply bytes back. Each one
  // is logged as a MOSI/MISO line (source 'chip', REQT-7): the command bytes
  // the chip got and the reply it gave, without the SCPI wrapping.
  // secret: a key write; only the command and register bytes are shown (the
  // CRC would give the value away too).
  async transfer(tx, rxCount, { secret = false } = {}) {
    const bus = this.bus;
    if (!bus) throw new Error('No bus');
    const shown = secret ? `${hexBytes(tx.slice(0, 2))} ${tx.slice(2).map(() => '··').join(' ')}` : hexBytes(tx);
    const head = bus.kind === 'i2c'
      ? `I²C ${hex(this.config.i2cAddr)} ${commandName(tx).padEnd(4)} MOSI 80 ${shown}`
      : `${bus.prefix.slice(1)} ${commandName(tx).padEnd(4)} MOSI ${shown}`;
    try {
      const rx = await (bus.kind === 'i2c' ? this._i2cTransfer(tx, rxCount, secret) : this._spiTransfer(bus.prefix, tx, rxCount, secret));
      this.log(`${head}  ·  MISO ${hexBytes(rx)}\n`, 'log-chip', 'chip');
      return rx;
    } catch (err) {
      // RT over I²C answered (ERROR): the part restarts before the board
      // reads the reply, so this failure is expected (bench); Mlx90396
      // reports it as no reply. A NACK or timeout stays a failure.
      const restart = isRestartError(bus.kind === 'i2c', tx, err);
      this.log(restart
        ? `${head}  ·  MISO none: ${err.message} (RT: the part is restarting)\n`
        : `${head}  ·  MISO failed: ${err.message}\n`, restart ? 'log-warn' : 'log-badprompt', 'chip');
      throw err;
    }
  }

  // SPI: one CS-low window; the reply is clocked out by padding zeros and
  // comes back full duplex, so it is the tail of what WriteReaD returns.
  async _spiTransfer(prefix, tx, rxCount, secret = false) {
    const out = [...tx, ...new Array(rxCount).fill(0)];
    let reply;
    await this.query(`${prefix}:CS0 0`);
    try {
      reply = await this.query(`${prefix}:WriteReaD ${out.join(',')}`, { secret });
    } finally {
      // Release chip select even when the transfer failed: a part left
      // selected misreads every following frame.
      await this.query(`${prefix}:CS0 1`).catch(() => {});
    }
    const bytes = parseBytes(reply);
    if (bytes.length >= out.length) return bytes.slice(tx.length, tx.length + rxCount);
    if (bytes.length >= rxCount) return bytes.slice(-rxCount);
    throw new Error(`short SPI reply: ${bytes.length} of ${out.length} bytes`);
  }

  // I²C: the command goes to RAM register 0x80 and the reply is read back.
  // The datasheet shows a repeated start between the two; :I2C:EXCHange is
  // the board command that writes then reads in one go. Whether it holds the
  // bus with a repeated start is not documented here - the connection test
  // shows at once whether the part answers this way.
  async _i2cTransfer(tx, rxCount, secret = false) {
    const addr = this.config.i2cAddr;
    const reply = await this.query(`:I2C:EXCHange ${hex(addr)},${rxCount},${[0x80, ...tx].map(b => hex(b)).join(',')}`, { secret });
    const bytes = parseBytes(reply);
    if (bytes.length >= rxCount) return bytes.slice(-rxCount);
    throw new Error(`short I²C reply: ${bytes.length} of ${rxCount} bytes`);
  }

  // The idle level of SCL and SDA, read as GPIO inputs (as tools/i2cdebug.html
  // does), then I²C set up again. Both should idle high (pull-ups); a line
  // held low means something else drives it. Returns { scl, sda }, each
  // 0, 1 or null (no reading).
  async checkI2cLines() {
    const level = r => { const m = r.ok && /^\s*([01])\b/m.exec(r.text); return m ? Number(m[1]) : null; };
    let scl = null, sda = null;
    try {
      await this.tryQuery(':I2C:DEINIT');
      await this.tryQuery(':CON:SCL:GPIO:INIT:IN');
      await this.tryQuery(':CON:SDA:GPIO:INIT:IN');
      scl = level(await this.tryQuery(':CON:SCL:GPIO?'));
      sda = level(await this.tryQuery(':CON:SDA:GPIO?'));
    } finally {
      await this.tryQuery(':CON:SCL:GPIO:DEINIT');
      await this.tryQuery(':CON:SDA:GPIO:DEINIT');
      await this.tryQuery(':I2C:INIT');
      if (this.config?.i2cSpeed) await this.tryQuery(`:I2C:FREQuency ${this.config.i2cSpeed}`);
    }
    return { scl, sda };
  }

  async setI2cSpeed(speed) {
    if (!I2C_SPEEDS.includes(speed)) throw new Error(`unsupported I²C speed ${speed}`);
    await this.query(`:I2C:FREQuency ${speed}`);
    this.config.i2cSpeed = speed;
    this._changed();
  }

  setI2cAddress(addr) {
    this.config.i2cAddr = addr;
    this._changed();
  }

  // Presence only: an address that acknowledges makes :I2C:ReaD return OK.
  async probeI2c(addr, timeoutMs = 800) {
    return (await this.probeI2cDetail(addr, timeoutMs)).kind === 'ack';
  }

  // The same probe, with how the board answered: 'ack', 'nack' (nobody
  // acknowledged), 'timeout' (the board did not answer at all) or 'error'
  // (any other prompt, e.g. a bus fault), plus the board's text.
  async probeI2cDetail(addr, timeoutMs = 800) {
    const r = await this.tryQuery(`:I2C:ReaD ${hex(addr)},1`, { timeoutMs });
    const kind = r.ok ? 'ack' : /\(NACK\)/i.test(r.text) ? 'nack' : /^Timeout/i.test(r.text) ? 'timeout' : 'error';
    return { kind, text: r.text };
  }

  async readBoardVdd() {
    const r = await this.tryQuery(':VDD?', { timeoutMs: 1500 });
    return r.ok ? (r.text.split(/\r?\n/).find(l => l.trim()) || '(no value)') : null;
  }
}
