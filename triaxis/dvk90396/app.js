// DVK90396 page shell: connection window, tabs, serial terminal, and the
// shared context the tab modules run on. Each tab lives in ui/<name>.js and gets the
// same context, so a new tab is one module and one <section>.

import { Link, BUSES, hex } from './link.js';
import { Mlx90396 } from './mlx90396.js';
import { $, setText, parseNumber, loadPref, savePref } from './ui/common.js';
import { initConnectionTab } from './ui/connection.js';
import { initMeasurementTab } from './ui/measurement.js';
import { initNvramTab } from './ui/nvram.js';
import { initCalibrationTab } from './ui/calibration.js';
import { initAnglesTab } from './ui/angles.js';
import { initMagnet } from './ui/magnet.js';
import { initTerminal } from './ui/terminal.js';

const link = new Link();
let chip = null;
let crcEnabled = loadPref('crc', true);
let arduinoFrames = 0;
let arduinoLastLine = '';

const DRIVER_LABELS = {
  scpi: 'SCPI bridge (Melexis IO)',
  arduino: 'Arduino telemetry stream',
};

// --- Activity: one thing drives the bus at a time ---
// A stream, a scan or a dump registers how to stop itself; starting anything
// else stops it first. A register access in the middle of a measurement makes
// the part answer BUS_ERROR, so this is not only about tidiness.
const listeners = new Set();
const activity = {
  current: null,
  async start(name, stop) {
    await this.stop();
    this.current = { name, stop };
    emit();
  },
  async stop() {
    const c = this.current;
    this.current = null;
    if (c) {
      try { await c.stop(); } catch (err) { log(`[${c.name}] stop failed: ${err.message}\n`, 'log-badprompt'); }
    }
    emit();
  },
  end(name) {
    if (this.current && this.current.name === name) {
      this.current = null;
      emit();
    }
  },
};

function emit() {
  for (const fn of listeners) {
    try { fn(); } catch (err) { console.error(err); }
  }
  render();
}

const ctx = {
  link,
  activity,
  chip: () => chip,
  log,
  onChange(fn) { listeners.add(fn); },
  get crc() { return crcEnabled; },
  setCrc(on) {
    crcEnabled = Boolean(on);
    savePref('crc', crcEnabled);
    if (chip) chip.crc = crcEnabled;
    emit();
  },
  setI2cAddress(addr) {
    link.setI2cAddress(addr);
    if (chip && chip.i2cAddress !== null) chip.i2cAddress = addr;
    emit();
  },
  busKind: () => (link.bus ? link.bus.kind : null),
};

// --- Log: everything goes to the serial terminal (ui/terminal.js) ---
let terminal = null;

// source: 'system' (the page's own messages), 'page' (its bus traffic) or
// 'user' (what was typed in the terminal).
function log(text, cls = 'log-rx', source = 'system') {
  if (!text) return;
  // The page's own [TAG] lines go to the console too. Per-command traffic,
  // including the NACKs a scan collects by design, stays in the terminal.
  const clean = String(text).replace(/\s+$/, '');
  if (clean.startsWith('[')) {
    if (cls === 'log-badprompt') console.warn(clean); else console.log(clean);
  }
  if (terminal) terminal.add(text, cls, source);
}

link.addEventListener('log', e => log(e.detail.text, e.detail.cls, e.detail.source));

link.addEventListener('line', e => {
  arduinoFrames++;
  arduinoLastLine = e.detail;
  queueRender();
});

link.addEventListener('change', () => {
  rebuildChip();
  emit();
});

function rebuildChip() {
  if (link.isScpi && link.busState === 'ready') {
    const i2c = link.bus.kind === 'i2c';
    if (!chip) {
      chip = new Mlx90396((tx, n, opts) => link.transfer(tx, n, opts), {
        crc: crcEnabled,
        i2cAddress: i2c ? link.config.i2cAddr : null,
      });
    } else {
      chip.i2cAddress = i2c ? link.config.i2cAddr : null;
    }
  } else {
    chip = null;
  }
}

// --- Rendering of the shared state ---
let renderQueued = false;
function queueRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; render(); });
}

function connectionState() {
  if (!link.connected) return { text: 'Not connected', tone: '' };
  if (link.config.driver === 'arduino') {
    return arduinoFrames
      ? { text: 'Receiving stream', tone: 'good' }
      : { text: 'Port open, waiting for data', tone: 'warn' };
  }
  switch (link.busState) {
    case 'ready': return { text: 'Bus ready', tone: 'good' };
    case 'failed': return { text: `Bus bring-up failed: ${link.busError}`, tone: 'bad' };
    default: return { text: 'Bringing up the bus…', tone: 'warn' };
  }
}

function render() {
  const connected = link.connected;
  const arduino = connected && link.config.driver === 'arduino';
  const scpi = link.isScpi;

  setText('conn-driver', connected ? DRIVER_LABELS[link.config.driver] : '--');
  setText('conn-port', connected ? link.config.portText : '--');
  setText('conn-baud', connected ? String(link.config.baudRate) : '--');
  // *IDN? has no spaces; one after each comma lets a narrow window wrap it.
  setText('conn-board', scpi ? (link.boardIdn ? link.boardIdn.replace(/,\s*/g, ', ') : '…') : '--');
  setText('conn-bus', scpi ? link.busText() : '--');
  setText('conn-vdd', scpi ? BUSES[link.config.bus].vdd : '--');
  $('row-frames').classList.toggle('hidden', !arduino);
  $('row-last-line').classList.toggle('hidden', !arduino);
  if (arduino) {
    setText('conn-frames', String(arduinoFrames));
    setText('conn-last-line', arduinoLastLine || '--');
  }

  const state = connectionState();
  const chipEl = $('conn-state');
  setText(chipEl, state.text);
  chipEl.className = 'state-chip' + (state.tone ? ` state-chip--${state.tone}` : '');

  const parts = [];
  if (connected) parts.push(scpi ? link.busText() : DRIVER_LABELS.arduino, `${link.config.baudRate} baud`);
  setText('status-mode-txt', connected ? `${state.text} (${parts.join(', ')})` : 'Not connected - press Connect USB');

  // The header button opens the connection window either way: the setup form
  // before connecting, the connection, chip, bus and supply cards after.
  const btn = $('btn-connect');
  btn.textContent = connected ? 'Connection' : 'Connect USB';
  btn.className = connected ? 'ds-button ds-button--secondary ds-button--md' : 'ds-button ds-button--primary ds-button--md';
  $('connect-dialog').classList.toggle('is-live', connected);
  $('conn-live').classList.toggle('hidden', !connected);
  $('conn-setup').classList.toggle('hidden', connected);
  $('btn-modal-connect').classList.toggle('hidden', connected);
  $('btn-modal-disconnect').classList.toggle('hidden', !connected);
  $('btn-modal-done').classList.toggle('hidden', !connected);
  setText('connect-modal-title', connected ? 'Connection' : 'Hardware Connection');

  // Enable controls by what they need.
  const chipReady = Boolean(chip);
  const busy = Boolean(activity.current);
  document.querySelectorAll('[data-needs-chip]').forEach(el => { el.disabled = !chipReady; });
  document.querySelectorAll('[data-needs-i2c]').forEach(el => { el.disabled = !(scpi && link.bus && link.bus.kind === 'i2c' && link.busState !== 'starting'); });
  document.querySelectorAll('[data-needs-scpi]').forEach(el => { el.disabled = !scpi; });
  // A Start button marked data-run="<activity>" stays off while that activity runs.
  document.querySelectorAll('[data-needs-data]').forEach(el => {
    el.disabled = !(chipReady || arduino) || (busy && el.dataset.run === activity.current.name);
  });
  $('card-i2c').classList.toggle('hidden', !(scpi && link.bus.kind === 'i2c'));
  $('card-spi').classList.toggle('hidden', !(scpi && link.bus.kind === 'spi'));
  $('card-chip').classList.toggle('hidden', !scpi);
  $('card-supply').classList.toggle('hidden', !scpi);

  const badge = $('activity-badge');
  badge.classList.toggle('hidden', !busy);
  if (busy) {
    badge.textContent = activity.current.name;
    badge.className = 'ds-badge ds-badge--sm ds-badge--accent';
  }
}

// --- Tabs and layout ---
let hashView = null;   // a view asked for in the URL, opened once ui/magnet.js runs
function initTabs() {
  const buttons = document.querySelectorAll('.view-tab-btn');
  const panes = document.querySelectorAll('.tab-content');
  buttons.forEach(btn => {
    btn.addEventListener('click', () => {
      buttons.forEach(b => b.classList.remove('active'));
      panes.forEach(p => p.classList.remove('active'));
      btn.classList.add('active');
      $(btn.dataset.tab)?.classList.add('active');
      savePref('tab', btn.dataset.tab);
      window.dispatchEvent(new Event('resize'));
    });
  });
  // #measure, #nvram or #magnet opens that tab; otherwise the one used last
  // (a saved tab that no longer exists falls back to the first).
  // #position, #joystick (or #calib) and #angles open the Magnet tab at that
  // view, when the magnet picked offers it (ui/magnet.js).
  // #tab-… works too, but the browser then also scrolls to it.
  const hash = location.hash.slice(1).replace(/^tab-/, '');
  const views = { position: 'position', calib: 'joystick', joystick: 'joystick', angles: 'angles' };
  if (views[hash]) hashView = views[hash];
  const old = ['tab-position', 'tab-calib', 'tab-angles'];   // the tabs the Magnet tab replaced
  let wanted = hash ? (views[hash] ? 'tab-magnet' : `tab-${hash}`) : loadPref('tab', null);
  if (old.includes(wanted)) wanted = 'tab-magnet';
  const wantedBtn = wanted && document.querySelector(`.view-tab-btn[data-tab="${CSS.escape(wanted)}"]`);
  if (wantedBtn) {
    wantedBtn.click();
    window.scrollTo(0, 0);
  }
}

function initMenuToggle() {
  const btn = $('btn-toggle-menus');
  btn.addEventListener('click', () => {
    const hidden = document.body.classList.toggle('menus-hidden');
    btn.textContent = hidden ? 'Show menus' : 'Hide menus';
    btn.setAttribute('aria-pressed', String(hidden));
    window.dispatchEvent(new Event('resize'));
  });
}

// The design system draws the tick from an inner SVG.
function addCheckboxTicks() {
  document.querySelectorAll('.ds-checkbox__control').forEach(ctrl => {
    if (ctrl.firstChild) return;
    ctrl.innerHTML = '<svg class="ds-checkbox__check" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  });
}

// --- Connection modal ---
const modal = $('connect-modal');
const selDriver = $('sel-driver-type');
const selBus = $('sel-bus');
const connectError = $('connect-error');
const btnModalConnect = $('btn-modal-connect');

function syncModalFields() {
  const scpi = selDriver.value === 'scpi';
  $('wrap-scpi-options').classList.toggle('hidden', !scpi);
  $('wrap-i2c-options').classList.toggle('hidden', !(scpi && BUSES[selBus.value]?.kind === 'i2c'));
}

function showConnectError(message) {
  connectError.textContent = message;
  connectError.classList.remove('hidden');
}

function openModal() {
  connectError.classList.add('hidden');
  if (!link.connected && !('serial' in navigator)) {
    btnModalConnect.disabled = true;
    showConnectError('This browser has no Web Serial. Use Chrome or Edge on a desktop, over https:// or http://localhost. Nothing needs installing and no admin rights are needed.');
  }
  modal.classList.remove('hidden');
}

function closeModal() {
  modal.classList.add('hidden');
}

function readModalConfig() {
  const driver = selDriver.value === 'arduino' ? 'arduino' : 'scpi';
  const config = { driver, baudRate: parseInt($('sel-baud-rate').value, 10) || 115200, bus: null, i2cAddr: null, i2cSpeed: null };
  if (driver === 'scpi') {
    config.bus = BUSES[selBus.value] ? selBus.value : 'spi';
    if (BUSES[config.bus].kind === 'i2c') {
      const addr = parseNumber($('inp-i2c-addr').value);
      if (!(addr >= 0x08 && addr <= 0x77)) {
        return { error: 'The I²C address must be a 7-bit address between 0x08 and 0x77, for example 0x13.' };
      }
      config.i2cAddr = addr;
      config.i2cSpeed = $('sel-i2c-speed').value;
    }
  }
  return config;
}

async function connect() {
  connectError.classList.add('hidden');
  const config = readModalConfig();
  if (config.error) { showConnectError(config.error); return; }

  try {
    await link.open(config);
  } catch (err) {
    if (err && err.name === 'NotFoundError') return;   // picker closed
    showConnectError(/failed to open/i.test(err.message)
      ? 'Failed to open the serial port. Another program probably holds it: close the Arduino IDE Serial Monitor or other serial tools, or unplug and replug the board.'
      : `Could not open the port: ${err.message}`);
    return;
  }
  savePref('modal', { driver: config.driver, bus: config.bus, i2cAddr: config.i2cAddr, i2cSpeed: config.i2cSpeed, baudRate: config.baudRate });
  arduinoFrames = 0;
  arduinoLastLine = '';
  // The window stays open and turns into the connection view, so the bus
  // bring-up and the chip test are seen as they happen.
  if (config.driver === 'scpi') {
    await link.bringUp();
    if (chip && ctx.testConnection) await ctx.testConnection();
  }
}

async function disconnect(reason) {
  await activity.stop();
  await link.close(reason);
}

function restoreModal() {
  const saved = loadPref('modal', null);
  if (!saved) return;
  if (saved.driver) selDriver.value = saved.driver;
  if (saved.baudRate) $('sel-baud-rate').value = String(saved.baudRate);
  if (saved.bus && BUSES[saved.bus]) selBus.value = saved.bus;
  if (Number.isInteger(saved.i2cAddr)) $('inp-i2c-addr').value = hex(saved.i2cAddr);
  if (saved.i2cSpeed) $('sel-i2c-speed').value = saved.i2cSpeed;
}

function initModal() {
  restoreModal();
  syncModalFields();
  selDriver.addEventListener('change', syncModalFields);
  selBus.addEventListener('change', syncModalFields);
  $('btn-connect').addEventListener('click', openModal);
  $('btn-modal-disconnect').addEventListener('click', () => disconnect('manual'));
  $('btn-modal-done').addEventListener('click', closeModal);
  $('btn-close-modal').addEventListener('click', closeModal);
  modal.querySelector('.ds-modal__backdrop').addEventListener('click', closeModal);
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !modal.classList.contains('hidden')) closeModal();
  });
  btnModalConnect.addEventListener('click', async () => {
    btnModalConnect.disabled = true;
    try { await connect(); } finally { btnModalConnect.disabled = !('serial' in navigator); }
  });
}

function initSerialEvents() {
  if (!navigator.serial || typeof navigator.serial.addEventListener !== 'function') return;
  navigator.serial.addEventListener('disconnect', e => {
    if (!link.port || e.target !== link.port) return;
    log('[SYSTEM] Serial device disconnected.\n', 'log-badprompt');
    disconnect('unplugged');
  });
  navigator.serial.addEventListener('connect', () => {
    log('[SYSTEM] Serial device available - press Connect USB.\n', 'log-okprompt');
  });
}

window.addEventListener('beforeunload', () => {
  if (link.port) { try { link.port.close(); } catch (_) { /* nothing left to close */ } }
});

// --- Start ---
addCheckboxTicks();
terminal = initTerminal(ctx);
initTabs();
initMenuToggle();
initModal();
initSerialEvents();
initMagnet(ctx);   // before the views that follow the magnet (Position, Angles)
if (hashView) ctx.magnet.showView(hashView);
initConnectionTab(ctx);
initMeasurementTab(ctx);
initNvramTab(ctx);
initCalibrationTab(ctx);
initAnglesTab(ctx);   // after Calibration: it listens to ctx.joystick
render();
