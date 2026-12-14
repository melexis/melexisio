// Measurement tab (REQT-5), after the former ReadOut demo (mlx90396-2.html, removed):
// measurement command, channel picker, live bars, temperature, VDD / INPUT.

import { $, setText, sleep, loadPref, savePref } from './common.js';
import {
  CHANNELS, MAX_MEASUREMENTS, maskOf, channelsOf, decodeStatus, describeStatus,
  STATUS, vddVolts, LSB_PER_MT_1PX, LSB_PER_MT_PER_MM_2PX, T_BLANK_BIT, hex,
} from '../mlx90396.js';
import { initPositionCard } from './position.js';
import { initPlot } from './plot.js';
import { initDiagnostics } from './diagnostics.js';

const FULL_SCALE = 2047;
// Automatic flag reads (REQT-8) at most this often, so a flag that stays set
// (an overflow on every sample, say) cannot stall a stream.
const AUTO_FLAG_MS = 500;

export function initMeasurementTab(ctx) {
  const { activity } = ctx;
  const selected = new Set(loadPref('channels', ['X0', 'Y0', 'Z0']));
  const rows = new Map();
  let running = false;
  let loopDone = Promise.resolve();
  let inputMode = 0;      // 0: the VDD channel measures VDD, 1: the INPUT pin
  const position = initPositionCard(ctx);
  const stateListeners = new Set();   // the Position tab's run bar
  const notify = () => stateListeners.forEach(fn => fn());
  const plot = initPlot();
  const diag = initDiagnostics();
  ctx.diagnostics = diag;   // the Connection window's Read flags lands here too

  const modeSel = $('meas-mode');
  const intervalInp = $('meas-interval');
  const tempChk = $('meas-temp');
  const tBlankChk = $('meas-tblank');
  const unitsSel = $('meas-units');
  const btnStart = $('meas-start');
  const btnOnce = $('meas-once');
  const btnStop = $('meas-stop');

  const prefs = loadPref('measure', {});
  if (prefs.mode) modeSel.value = prefs.mode;
  if (Number.isFinite(prefs.interval)) intervalInp.value = prefs.interval;
  if (typeof prefs.temp === 'boolean') tempChk.checked = prefs.temp;
  if (prefs.units) unitsSel.value = prefs.units;

  function savePrefs() {
    savePref('measure', {
      mode: modeSel.value,
      interval: Number(intervalInp.value),
      temp: tempChk.checked,
      units: unitsSel.value,
    });
    savePref('channels', [...selected]);
  }

  // --- Channel picker ---
  const grid = $('meas-channels');
  const boxes = new Map();

  function buildPicker() {
    grid.replaceChildren();
    let group = null;
    for (const c of CHANNELS) {
      if (c.group !== group) {
        group = c.group;
        const label = document.createElement('div');
        label.className = 'group-label';
        label.textContent = group;
        grid.appendChild(label);
      }
      const label = document.createElement('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = selected.has(c.key);
      box.addEventListener('change', () => {
        if (box.checked && selected.size >= MAX_MEASUREMENTS) {
          box.checked = false;
          ctx.log(`[MEASURE] At most ${MAX_MEASUREMENTS} measurements per command; VDD/INPUT counts as one (§3.5.1).\n`, 'log-badprompt');
          return;
        }
        if (box.checked) selected.add(c.key); else selected.delete(c.key);
        selectionChanged();
      });
      boxes.set(c.key, box);
      label.append(box, document.createTextNode(c.key === 'VDD' ? 'VDD / INPUT' : c.key));
      grid.appendChild(label);
    }
  }

  function selectionChanged() {
    for (const [key, box] of boxes) box.checked = selected.has(key);
    setText('meas-count', `${selected.size} of ${MAX_MEASUREMENTS} measurements selected (the temperature is extra).`);
    buildReadings();
    savePrefs();
    notify();
  }

  document.querySelectorAll('[data-preset]').forEach(btn => {
    btn.addEventListener('click', () => {
      selected.clear();
      for (const c of channelsOf(parseInt(btn.dataset.preset, 16))) selected.add(c.key);
      selectionChanged();
    });
  });

  // --- Readings ---
  const readings = $('meas-readings');

  function buildReadings() {
    readings.replaceChildren();
    rows.clear();
    for (const c of CHANNELS.filter(ch => selected.has(ch.key))) {
      const row = document.createElement('div');
      row.className = `reading reading--${c.kind === 'supply' ? 'supply' : c.axis}`;
      const name = document.createElement('span');
      name.className = 'reading__name';
      name.textContent = c.key === 'VDD' ? (inputMode ? 'INPUT' : 'VDD') : c.key;
      const track = document.createElement('span');
      track.className = 'reading__track';
      const zero = document.createElement('span');
      zero.className = 'reading__zero';
      const fill = document.createElement('span');
      fill.className = 'reading__fill';
      track.append(zero, fill);
      const value = document.createElement('span');
      value.className = 'reading__value';
      value.textContent = '--';
      row.append(name, track, value);
      readings.appendChild(row);
      rows.set(c.key, { fill, value, zero, channel: c, name });
    }
    plot.setChannels(CHANNELS.filter(ch => selected.has(ch.key)).map(ch => ch.key));
    if (!rows.size) {
      const empty = document.createElement('p');
      empty.className = 'field-note';
      empty.textContent = 'Pick channels on the left.';
      readings.appendChild(empty);
    }
  }

  function formatValue(c, v) {
    if (c.kind === 'supply') {
      if (inputMode) return `${v} · ${((v / 2047) * 100).toFixed(1)}% VDD`;
      return `${v} · ${vddVolts(v).toFixed(3)} V`;
    }
    if (unitsSel.value === 'phys') {
      return c.kind === 'abs'
        ? `${(v / LSB_PER_MT_1PX).toFixed(2)} mT`
        : `${(v / LSB_PER_MT_PER_MM_2PX).toFixed(3)} mT/mm`;
    }
    return String(v);
  }

  function paint(res) {
    for (const [key, row] of rows) {
      const v = res.values[key];
      if (!Number.isFinite(v)) continue;
      const c = row.channel;
      setText(row.value, formatValue(c, v));
      const clipped = Math.abs(v) >= FULL_SCALE;
      row.fill.classList.toggle('is-clipped', clipped);
      if (c.kind === 'supply') {
        row.zero.style.left = '0%';
        row.fill.style.left = '0%';
        row.fill.style.width = `${Math.min(100, (v / FULL_SCALE) * 100)}%`;
      } else {
        const half = Math.min(50, (Math.abs(v) / FULL_SCALE) * 50);
        row.fill.style.left = v >= 0 ? '50%' : `${50 - half}%`;
        row.fill.style.width = `${half}%`;
      }
    }
    if (res.temperatureC !== null && res.temperatureC !== undefined) {
      setText('meas-temp-val', `${res.temperatureC} °C (${hex(res.temperatureWord, 4)})`);
    } else if (tBlankOn()) {
      setText('meas-temp-val', TBLANK_TEMP);
    }
    setText('meas-status', describeStatus(res.status));
    position.sample(res.values);
    plot.push(res.values);
  }

  // --- Running ---
  function setRunning(on) {
    running = on;
    btnStop.disabled = !on;
    modeSel.disabled = on;
    syncTBlank();
    grid.querySelectorAll('input').forEach(b => { b.disabled = on; });
    // data-needs-chip buttons are re-enabled by the shell's render().
    if (on) { btnStart.disabled = true; btnOnce.disabled = true; }
    else if (ctx.chip()) { btnStart.disabled = false; btnOnce.disabled = false; }
    notify();
  }

  // T_BLANK = 1 makes the temperature "not stored, not readable" (§3.5.1).
  // It exists only for SM, so in SB / SWOC the box is greyed out and says why.
  const tBlankOn = () => modeSel.value === 'sm' && tBlankChk.checked;
  const TBLANK_TEMP = 'not stored (T_BLANK)';
  const tBlankWrap = $('wrap-tblank');
  const tBlankTitle = tBlankWrap.title;

  function syncTBlank() {
    const sm = modeSel.value === 'sm';
    tBlankChk.disabled = running || !sm;
    tBlankWrap.title = sm ? tBlankTitle : 'T_BLANK works only with SM · single: pick that command to use it.';
    if (tBlankOn()) setText('meas-temp-val', TBLANK_TEMP);
    else if ($('meas-temp-val').textContent === TBLANK_TEMP) setText('meas-temp-val', '--');
  }

  function currentMask() {
    let mask = maskOf([...selected]);
    if (tBlankOn()) mask |= 1 << T_BLANK_BIT;
    return mask;
  }

  const wantTemperature = () => tempChk.checked && !tBlankOn();

  function checkSelection() {
    if (!selected.size && !wantTemperature()) {
      setText('meas-note', 'Pick at least one channel.');
      return false;
    }
    if (!selected.size) {
      setText('meas-note', 'A measurement command needs at least one channel; the temperature comes with it.');
      return false;
    }
    return true;
  }

  async function singleShot() {
    const chip = ctx.chip();
    if (!chip || !checkSelection()) return;
    await activity.stop();
    try {
      const res = await chip.measureOnce(currentMask(), { temperature: wantTemperature() });
      if (!res.crcOk) { setText('meas-note', 'Reply failed its CRC; nothing shown.'); return; }
      paint(res);
      setText('meas-note', (res.status & STATUS.DRDY ? 'Single measurement.' : 'Single measurement, but DRDY was not set: the data may be old.')
        + (tBlankOn() ? ' T_BLANK: the temperature was measured but not stored, so the last stored one compensates.' : ''));
      const d = decodeStatus(res.status);
      if ((d.error || d.warn) && diag.auto) {
        const f = await chip.readFlags();
        diag.record(f, 'Single shot');
        setText('meas-note', `${d.error ? 'ERROR' : 'WARN'} flag: ${[...f.error, ...f.warn].join(', ') || 'cleared before the read'} (see Diagnostics).`);
      }
    } catch (err) {
      setText('meas-note', `Measurement failed: ${err.message}`);
    }
  }

  async function runLoop() {
    const chip = ctx.chip();
    const mode = modeSel.value;
    const mask = currentMask();
    const temperature = wantTemperature();
    let lastAt = null;
    let period = null;
    let lastCounter = null;
    let missed = 0;
    let shown = 0;
    setText('meas-missed', mode === 'sm' ? 'n/a (SM)' : '0');

    // Burst sample period from NV_BURST_DATA_RATE (0x1E bits 15:10) and its
    // step (0x21 bit 14: 0.5 or 20 ms per LSB). The status counter is 3 bits,
    // so once the part makes more than 7 samples per read the counter wraps
    // unseen and only this rate can say how many were missed. On the bench
    // the factory rate is 1 (0.5 ms): every read misses dozens.
    let burstMs = null;
    let failed = false;
    let flagged = null;
    let lastFlagRead = -Infinity;

    try {
      if (mode !== 'sm') {
        await chip.exit();
        if (mode === 'sb') {
          const r1e = await chip.readRegister(0x1E);
          const r21 = await chip.readRegister(0x21);
          const rate = (r1e.value >> 10) & 0x3F;
          if (r1e.crcOk && r21.crcOk && rate > 0) burstMs = rate * ((r21.value >> 14) & 1 ? 20 : 0.5);
        }
        const started = mode === 'sb' ? await chip.startBurst(mask) : await chip.startWoc(mask);
        const d = decodeStatus(started.status);
        if (!started.crcOk || d.error) {
          setText('meas-note', `The ${mode.toUpperCase()} command was not accepted: ${describeStatus(started.status)}${started.crcOk ? '' : ' (CRC mismatch)'}.`);
          return;
        }
        setText('meas-note', mode === 'sb'
          ? `Burst running. The part measures ${burstMs ? `every ${burstMs} ms` : 'at the NV_BURST_DATA_RATE interval'}; the page reads at its own interval and counts samples it missed.`
          : 'Wake-up on change running. Values update when a channel moves past its NV_WOC_MEASx_THRESH; INT_B is not wired to the page, so it polls.');
      } else {
        setText('meas-note', 'Single measurements in a loop: SM, then RM until DRDY.'
          + (tBlankOn() ? ' T_BLANK on: the temperature is not stored or read.' : ''));
      }

      while (running) {
        const res = mode === 'sm'
          ? await chip.measureOnce(mask, { temperature })
          : await chip.readMeasurement(mask, { temperature });
        if (!running) break;
        if (!res.crcOk) {
          setText('meas-note', `Reply failed its CRC (${res.rx.map(b => hex(b)).join(' ')}).`);
        } else {
          const d = decodeStatus(res.status);
          const fresh = mode === 'sm' || d.drdy;
          if (fresh) {
            paint(res);
            shown++;
            const now = performance.now();
            let dt = null;
            if (lastAt !== null) {
              dt = now - lastAt;
              period = period === null ? dt : period * 0.8 + dt * 0.2;
              setText('meas-period', `${period.toFixed(0)} ms`);
            }
            lastAt = now;
            if (mode === 'sb' && burstMs && dt !== null && dt > 7 * burstMs) {
              // Too fast for the 3-bit counter: estimate from the rate instead.
              missed += Math.max(0, Math.round(dt / burstMs) - 1);
              lastCounter = d.counter;
              setText('meas-missed', `≈${missed} (part ${burstMs} ms, ~${Math.round(period / burstMs)} per read)`);
            } else if (mode !== 'sm') {
              if (lastCounter !== null) {
                const step = (d.counter - lastCounter + 8) % 8;
                if (step > 1) missed += step - 1;
              }
              lastCounter = d.counter;
              setText('meas-missed', String(missed));
            }
          } else {
            setText('meas-status', describeStatus(res.status));
          }
          if (d.error || d.warn) {
            flagged = d.error ? 'ERROR' : 'WARN';
            const nowMs = performance.now();
            if (diag.auto && nowMs - lastFlagRead >= AUTO_FLAG_MS) {
              lastFlagRead = nowMs;
              // Single mode allows the register reads between measurements
              // (bench). Burst and WOC reject them, so exit, read, restart;
              // the gap is not counted as missed samples.
              if (mode !== 'sm') await chip.exit();
              const f = await chip.readFlags();
              diag.record(f, `${mode.toUpperCase()} loop`);
              if (mode !== 'sm' && running) {
                await (mode === 'sb' ? chip.startBurst(mask) : chip.startWoc(mask));
                lastCounter = null;
                lastAt = null;
              }
              setText('meas-note', `${flagged} flag: ${[...f.error, ...f.warn].join(', ') || 'cleared before the read'} (read automatically; see Diagnostics).`);
            } else if (!diag.auto) {
              setText('meas-note', `${flagged} flag set - press Stop, then Read flags in the Connection window (or tick "Read when WARN / ERROR is flagged" under Diagnostics).`);
            }
          }
        }
        const wait = Math.max(0, Number(intervalInp.value) || 0);
        if (wait) await sleep(wait);
      }
    } catch (err) {
      failed = true;
      setText('meas-note', `Stopped: ${err.message}`);
      ctx.log(`[MEASURE] ${err.message}\n`, 'log-badprompt');
    } finally {
      // Leave the part in READY whatever happened, so the next command is
      // not rejected as invalid for the current mode.
      try { await chip.exit(); } catch (_) { /* port may be gone */ }
      if (shown === 0 && mode === 'swoc') setText('meas-note', 'No change crossed a WOC threshold while running.');
      else if (!failed && shown > 0) {
        setText('meas-note', `Stopped after ${shown} samples. The part is back in READY.`
          + (flagged ? ` ${flagged === 'ERROR' ? 'An' : 'A'} ${flagged} flag was set while running: ${diag.auto ? 'see Diagnostics' : 'Read flags in the Connection window'}.` : ''));
      }
    }
  }

  async function start() {
    if (!ctx.chip() || !checkSelection()) return;
    savePrefs();
    await activity.start('Measurement', async () => {
      running = false;
      await loopDone;
    });
    setRunning(true);
    loopDone = runLoop().finally(() => {
      setRunning(false);
      activity.end('Measurement');
    });
  }

  btnStart.addEventListener('click', start);
  btnOnce.addEventListener('click', singleShot);
  btnStop.addEventListener('click', () => activity.stop());
  modeSel.addEventListener('change', () => { syncTBlank(); savePrefs(); });
  tBlankChk.addEventListener('change', syncTBlank);
  [intervalInp, tempChk, unitsSel].forEach(el => el.addEventListener('change', savePrefs));
  syncTBlank();

  // The VDD / INPUT source is set on the NVRAM tab (register 0x25 bit 14);
  // this only renames the VDD row to match.
  ctx.setVddInput = mode => {
    inputMode = mode;
    for (const row of rows.values()) {
      if (row.channel.key === 'VDD') row.name.textContent = inputMode ? 'INPUT' : 'VDD';
    }
  };

  // For the Position tab: start and stop this stream, and pick its channels.
  ctx.measurement = {
    start: () => start(),
    stop: () => activity.stop(),
    get running() { return running; },
    get channels() { return [...selected]; },
    // Replaces the selection; refused while running, as the picker is.
    select(keys) {
      if (running) return false;
      selected.clear();
      for (const k of keys.slice(0, MAX_MEASUREMENTS)) selected.add(k);
      selectionChanged();
      return true;
    },
    onChange(fn) { stateListeners.add(fn); },
  };
  position.attach(ctx.measurement);

  ctx.onChange(() => {
    if (!ctx.chip() && running) running = false;
  });

  buildPicker();
  selectionChanged();
}
