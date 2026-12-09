// Connection window (REQT-1, REQT-4), opened from the header's Connect
// button: connection test, CRC, flags, I²C address, speed and scan, board
// supply. The shell runs the test by itself once the bus is up.

import { $, setText, setTone, parseNumber } from './common.js';
import { hex, MLX90396_I2C_ADDRESSES } from '../link.js';
import { describeStatus, FLAG_TEXT, resetTook } from '../mlx90396.js';
import { fieldByName, fieldValue } from '../registers.js';

export function initConnectionTab(ctx) {
  const { link, activity } = ctx;

  // --- Chip test ---
  // Mlx90396.verifyAnswer() holds the checks and why they are needed (a part
  // left measuring answers the first EX with its old mode; a CRC-less reply
  // has to be cross-checked against two registers). With the CRC on, a valid
  // reply CRC proves a real answer; with it off the result is reported as
  // not verified by a checksum.
  async function tryExit(chip) {
    try {
      return await chip.verifyAnswer();
    } catch (err) {
      return { ok: false, err };
    }
  }

  function showFlags(flags, source = 'Read flags') {
    ctx.diagnostics?.record(flags, source);
    const fmt = names => (names.length ? names.join(', ') : 'none');
    setText('chip-warn', flags.failed && flags.warnWord === null ? 'read failed' : `${hex(flags.warnWord ?? 0, 4)} · ${fmt(flags.warn)}`);
    setText('chip-error', flags.failed && flags.errorWord === null ? 'read failed' : `${hex(flags.errorWord ?? 0, 4)} · ${fmt(flags.error)}`);
    $('chip-warn').title = flags.warn.map(n => `${n}: ${FLAG_TEXT[n] || ''}`).join('\n');
    $('chip-error').title = flags.error.map(n => `${n}: ${FLAG_TEXT[n] || ''}`).join('\n');
    setTone('chip-error', flags.error.length ? 'bad' : null);
    setTone('chip-warn', flags.warn.filter(n => n !== 'RST').length ? 'warn' : null);
  }

  // I²C gave no answer: read the idle level of SCL and SDA to say whether
  // something holds the lines (with the SPI cable plugged too, its SCLK and
  // MOSI are the same pins of the part) or the lines are free and the part
  // is not answering as I²C.
  async function diagnoseI2c(why) {
    let lines;
    try { lines = await link.checkI2cLines(); } catch (_) { return; }
    const { scl, sda } = lines;
    const lv = v => (v === null ? '?' : v ? 'high' : 'low');
    const header = link.config?.bus === 'i2ch';
    let text;
    if (scl === 0 || sda === 0) {
      const held = [scl === 0 && 'SCL', sda === 0 && 'SDA'].filter(Boolean);
      text = `${held.join(' and ')} ${held.length > 1 ? 'are' : 'is'} held low while the bus is idle. `
        + (header
          ? 'Something on the header wiring holds it: check SCL / SDA and their pull-ups, and that no SPI wiring (SCK / MOSI) is on the same pins of the part.'
          : 'With the SPI cable plugged too, its SCLK and MOSI are the same pins of the part and it holds them: unplug the SPI cable for I²C (no setting on the board releases them).');
    } else if (scl === 1 && sda === 1) {
      text = 'SCL and SDA are both free (high), so the lines are fine and the part is not answering as I²C at this address. Try Scan 0x10–0x13 below. '
        + (header
          ? 'If nothing answers: check that the EVB has 3.3 V (A1 low switches relay S1 on the DMB on) and that A0 (MS_A0_A1) is high. The part reads MS only when it powers up: disconnect and connect again to power-cycle it.'
          : 'If nothing answers, the part is probably not on I²C. NV_COMM_SEL forced to I²C answers at 0x12. On auto it answers at 0x13, but only if it started without the SPI cable. Otherwise try connecting over SPI.');
    } else {
      text = 'Could not read the SCL / SDA levels from the board.';
    }
    setText('chip-result', `No valid answer: ${why}. Lines: SCL ${lv(scl)}, SDA ${lv(sda)}. ${text}`);
    ctx.log(`[TEST] I²C lines idle: SCL ${lv(scl)}, SDA ${lv(sda)}. ${text}\n`, 'log-badprompt');
  }

  // SPI gave a flat reply: MISO never moved. On auto the part picks its bus
  // once, at power-up (seen on a part, 2026-12-04). On the DMB the page
  // power-cycles it with MS (A0) low, so a flat reply there means no supply,
  // old firmware, or the bus forced to I²C.
  function diagnoseSpi(why, rx) {
    const flat = rx.every(b => b === 0x00) ? 'low' : rx.every(b => b === 0xFF) ? 'high' : null;
    if (!flat) return;
    const header = link.config?.bus === 'spi2';
    const text = `MISO stayed ${flat} for the whole reply, so the part is not answering on SPI. `
      + (header
        ? 'Measure the EVB\'s +3.3V pin: 0 V means relay S1 on the DMB is off (A1 must be low). '
          + 'With 3.3 V there, check that the board runs firmware v1.4.0 or newer (*IDN?) and that NV_COMM_SEL is not forced to I²C (try the I²C header connection).'
        : 'Check that NV_COMM_SEL is not forced to I²C (it then answers on I²C at 0x12), and that the SPI cable is in.');
    setText('chip-result', `No valid answer: ${why}. ${text}`);
    ctx.log(`[TEST] ${text}\n`, 'log-badprompt');
  }

  async function testConnection() {
    const chip = ctx.chip();
    if (!chip) return;
    await activity.stop();
    setText('chip-result', 'Testing…');
    setTone('chip-result', null);

    let attempt = await tryExit(chip);
    let crcNote = '';
    if (!attempt.ok) {
      // Try the other CRC setting before giving up: NV_COMM_CRC cannot be
      // read without talking to the part first.
      const before = ctx.crc;
      ctx.setCrc(!before);
      const other = await tryExit(chip);
      if (other.ok) {
        attempt = other;
        crcNote = ` · CRC ${ctx.crc ? 'on' : 'off'} (switched)`;
      } else {
        ctx.setCrc(before);
      }
    }

    if (!attempt.ok) {
      const why = attempt.err ? attempt.err.message
        : attempt.why ? attempt.why
        : `reply ${attempt.res.rx.map(b => hex(b)).join(' ')}${attempt.res.crcOk ? '' : ' (CRC mismatch)'}`;
      setText('chip-result', `No valid answer: ${why}`);
      setTone('chip-result', 'bad');
      setText('chip-status', attempt.res ? describeStatus(attempt.res.status) : '--');
      ctx.log(`[TEST] No valid answer from the MLX90396: ${why}\n`, 'log-badprompt');
      if (ctx.busKind() === 'i2c') await diagnoseI2c(why);
      else if (attempt.res?.rx?.length) diagnoseSpi(why, attempt.res.rx);
      return;
    }

    setText('chip-status', describeStatus(attempt.res.status));
    const unverified = ctx.crc ? '' : ' (CRC off, so not verified by a checksum)';
    setText('chip-result', `MLX90396 answered${crcNote}${unverified}`);
    setTone('chip-result', ctx.crc ? 'good' : 'warn');

    try {
      const reg22 = await chip.readRegister(0x22);
      const reg23 = await chip.readRegister(0x23);
      const reg1e = await chip.readRegister(0x1E);
      const commCrc = fieldValue(fieldByName('NV_COMM_CRC'), reg22.value);
      const commSel = fieldValue(fieldByName('NV_COMM_SEL'), reg23.value);
      const selText = ['auto (MS_A0_A1)', 'SPI', 'I²C', 'auto (MS_A0_A1)'][commSel];
      setText('chip-commcrc', reg22.crcOk ? `${commCrc} · ${commCrc ? 'enabled' : 'disabled'}` : 'read failed');
      setText('chip-commsel', reg23.crcOk ? `0b${commSel.toString(2).padStart(2, '0')} · ${selText}` : 'read failed');
      setText('chip-i2caddr', reg1e.crcOk ? hex(fieldValue(fieldByName('NV_COMM_I2C_ADDR'), reg1e.value)) : 'read failed');
      if (reg22.crcOk && Boolean(commCrc) !== ctx.crc) {
        ctx.log(`[TEST] NV_COMM_CRC reads ${commCrc} but the page has CRC ${ctx.crc ? 'on' : 'off'}.\n`, 'log-badprompt');
      }
      // Trying the wrong CRC setting first leaves CE_CRC and CE_INVALID set:
      // clear those once so the flags shown are the part's own.
      if (crcNote) await chip.readFlags();
      showFlags(await chip.readFlags(), 'Connection test');
      ctx.log(`[TEST] MLX90396 answered on ${link.busText()}.\n`, 'log-okprompt');
    } catch (err) {
      ctx.log(`[TEST] register read failed: ${err.message}\n`, 'log-badprompt');
    }
  }

  $('btn-test').addEventListener('click', testConnection);
  ctx.testConnection = testConnection;

  $('btn-flags').addEventListener('click', async () => {
    const chip = ctx.chip();
    if (!chip) return;
    await activity.stop();
    try { showFlags(await chip.readFlags()); }
    catch (err) { ctx.log(`[FLAGS] ${err.message}\n`, 'log-badprompt'); }
  });

  $('btn-reset-chip').addEventListener('click', async () => {
    const chip = ctx.chip();
    if (!chip) return;
    await activity.stop();
    let res = null;
    try {
      res = await chip.reset();
      if (res.noReply) {
        // I²C: the part restarts before the board reads its answer (bench).
        setText('chip-status', 'no reply (restarting)');
        ctx.log(`[RESET] RT sent, no reply: over I²C the part restarts before the board reads its answer. Checking RST…\n`, 'log-warn');
      } else {
        setText('chip-status', describeStatus(res.status));
        ctx.log(`[RESET] RT answered ${describeStatus(res.status)}${res.crcOk ? '' : ' (CRC mismatch)'}.\n`, res.crcOk ? 'log-okprompt' : 'log-badprompt');
      }
      // POR/RT to READY takes up to 1.2 ms (§2.7).
      await new Promise(r => setTimeout(r, 5));
      const flags = await chip.readFlags();
      showFlags(flags, 'Reset chip');
      if (res.noReply) {
        const took = resetTook(flags);
        setText('chip-status', took === null ? 'no reply · reset not confirmed' : took ? 'no reply · reset confirmed (RST)' : 'no reply · did not reset');
        ctx.log(took === null ? '[RESET] Could not read 0x42 to check the reset.\n'
          : took ? '[RESET] RST is set: the reset took.\n'
            : '[RESET] RST is not set: the part did not reset.\n', took ? 'log-okprompt' : 'log-badprompt');
      }
      // RT reloads every register from NVRAM: the NVRAM tab drops its
      // "changed here" marks and reads its table again (0x25, VDD / INPUT, too).
      if (ctx.nvramReloaded) await ctx.nvramReloaded('Reset chip');
      else await ctx.refreshVddInput?.();
    } catch (err) {
      // The status line must not keep saying "restarting" after a failure.
      if (!res) setText('chip-status', 'RT failed');
      else if (res.noReply) setText('chip-status', 'no reply · reset not confirmed');
      ctx.log(`[RESET] ${err.message}\n`, 'log-badprompt');
    }
  });

  const chkCrc = $('chk-crc');
  chkCrc.checked = ctx.crc;
  chkCrc.addEventListener('change', () => ctx.setCrc(chkCrc.checked));

  // --- I²C ---
  const addrInput = $('i2c-addr');
  const speedSel = $('i2c-speed');

  $('btn-i2c-addr').addEventListener('click', () => {
    const addr = parseNumber(addrInput.value);
    if (!(addr >= 0x08 && addr <= 0x77)) {
      ctx.log('[I2C] The address must be 0x08-0x77.\n', 'log-badprompt');
      return;
    }
    ctx.setI2cAddress(addr);
    addrInput.value = hex(addr);
    ctx.log(`[I2C] Using address ${hex(addr)}.\n`, 'log-okprompt');
  });

  speedSel.addEventListener('change', async () => {
    await activity.stop();
    try {
      await link.setI2cSpeed(speedSel.value);
      ctx.log(`[I2C] Clock ${speedSel.value}Hz.\n`, 'log-okprompt');
    } catch (err) {
      ctx.log(`[I2C] ${err.message}\n`, 'log-badprompt');
    }
  });

  const scanResult = $('scan-result');
  const scanProgress = $('scan-progress');
  const scanFill = $('scan-fill');
  const scanStop = $('btn-scan-stop');
  let scanning = false;

  function addHit(addr) {
    const row = document.createElement('div');
    row.className = 'scan-hit';
    const label = document.createElement('span');
    const likely = MLX90396_I2C_ADDRESSES.includes(addr);
    label.textContent = `${hex(addr)}${likely ? ' · an MLX90396 address' : ''}`;
    const use = document.createElement('button');
    use.className = 'ds-button ds-button--secondary ds-button--sm';
    use.textContent = 'Use';
    use.addEventListener('click', () => {
      addrInput.value = hex(addr);
      ctx.setI2cAddress(addr);
      ctx.log(`[I2C] Using address ${hex(addr)}.\n`, 'log-okprompt');
    });
    row.append(label, use);
    scanResult.appendChild(row);
  }

  async function scan(addresses) {
    await activity.start('I²C scan', async () => { scanning = false; });
    scanning = true;
    scanResult.replaceChildren();
    scanProgress.classList.remove('hidden');
    scanStop.classList.remove('hidden');
    // How the board answered each address: tells "nothing on the bus" (all
    // NACK) apart from "the board is not answering" (timeouts) or a bus fault.
    const tally = { ack: 0, nack: 0, timeout: 0, error: 0 };
    const sample = {};
    let done = 0;
    try {
      for (let i = 0; i < addresses.length && scanning; i++) {
        const r = await link.probeI2cDetail(addresses[i]);
        tally[r.kind]++;
        done++;
        if (!(r.kind in sample)) sample[r.kind] = `${hex(addresses[i])}: ${r.text}`;
        if (r.kind === 'ack') addHit(addresses[i]);
        scanFill.style.width = `${Math.round(((i + 1) / addresses.length) * 100)}%`;
      }
      const lines = [scanning
        ? `${tally.ack} device${tally.ack === 1 ? '' : 's'} answered at ${link.config.i2cSpeed}Hz (${done} addresses tried).`
        : `Scan stopped after ${done} addresses; ${tally.ack} answered.`];
      const counts = [`${tally.ack} acknowledged`, `${tally.nack} NACK`, `${tally.timeout} no reply`, `${tally.error} other error`];
      lines.push(`Board replies: ${counts.join(', ')}.`);
      if (!tally.ack && done) lines.push(scanDiagnosis(tally, done, sample));
      for (const text of lines) {
        const note = document.createElement('div');
        note.className = 'field-note';
        note.textContent = text;
        scanResult.appendChild(note);
      }
      ctx.log(`[I2C] Scan: ${lines.join(' ')}
`, tally.ack ? 'log-okprompt' : 'log-badprompt');
      for (const [kind, text] of Object.entries(sample)) ctx.log(`[I2C]   first ${kind}: ${text}
`);
    } finally {
      scanning = false;
      scanProgress.classList.add('hidden');
      scanStop.classList.add('hidden');
      activity.end('I²C scan');
    }
  }

  // Nothing answered: say where to look.
  function scanDiagnosis(tally, done, sample) {
    if (tally.nack === done) {
      return 'Every address was NACKed: the board drives the bus but no device acknowledges. That points at the hardware: '
        + 'the MS_A0_A1 strap (below 1/8 VDD the part speaks SPI, not I²C), the supply, the SDA/SCL wiring or the pull-ups. '
        + 'With the SPI cable plugged too, I²C does not work on the DVK: unplug the SPI cable. '
        + 'Also try 100 kHz.';
    }
    if (tally.timeout === done) {
      return 'The board did not answer any probe: check the USB connection and that no other program has the port, then reconnect.';
    }
    return `Mixed or unexpected replies (first: ${sample.error || sample.timeout || sample.nack}). `
      + 'A stuck bus (SDA held low) or a board firmware without :I2C:ReaD would look like this; the terminal shows each reply.';
  }

  $('btn-scan-quick').addEventListener('click', () => scan(MLX90396_I2C_ADDRESSES));
  $('btn-scan-full').addEventListener('click', () => {
    const all = [];
    for (let a = 0x00; a <= 0x7F; a++) all.push(a);
    scan(all);
  });
  scanStop.addEventListener('click', () => { scanning = false; });

  // --- Supply ---
  async function readVdd() {
    const v = await link.readBoardVdd();
    setText('board-vdd', v ?? 'no answer to :VDD?');
  }
  $('btn-vdd-read').addEventListener('click', readVdd);
  // On the DMB the part's 3.3 V is relay S1 (A1), not the board's :VDD.
  const onHeader = () => Boolean(link.bus?.header);
  async function supply(on) {
    await activity.stop();
    try {
      await (on ? link.supplyOn() : link.supplyOff());
      ctx.log(on ? `[SUPPLY] 3.3 V on${onHeader() ? ' (A1 low, relay S1)' : ''}.\n`
        : `[SUPPLY] Supply off${onHeader() ? ' (A1 high, A0 low)' : ''}. The part restarts with its NVRAM settings when powered again.\n`, 'log-okprompt');
    } catch (err) {
      ctx.log(`[SUPPLY] ${err.message}\n`, 'log-badprompt');
    }
    if (onHeader()) setText('board-vdd', on ? '3.3 V through relay S1 (A1 low)' : 'off (A1 high)');
    else await readVdd();
  }
  $('btn-vdd-on').addEventListener('click', () => supply(true));
  $('btn-vdd-off').addEventListener('click', () => supply(false));

  // Keep the I²C fields in step with the session.
  let lastConfig = null;
  ctx.onChange(() => {
    const cfg = link.config;
    if (cfg && cfg !== lastConfig && cfg.i2cAddr !== null && cfg.i2cAddr !== undefined) {
      addrInput.value = hex(cfg.i2cAddr);
      speedSel.value = cfg.i2cSpeed;
    }
    if (!cfg) {
      for (const id of ['chip-result', 'chip-status', 'chip-commcrc', 'chip-commsel', 'chip-i2caddr', 'chip-warn', 'chip-error', 'board-vdd']) {
        setText(id, '--');
        setTone(id, null);
      }
    }
    lastConfig = cfg;
    chkCrc.checked = ctx.crc;
  });
}
