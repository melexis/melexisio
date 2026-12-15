// Joystick Calibration tab (REQT-2): the calibration view of the voxdale SFI
// page. Same data path (three reads per frame: 0xFC000, 0x03F00, 0x000AC),
// same model (../angle_calib.js, shared with both demo pages), same tilt
// mapping and the same 60° tilt radars, so both pages read alike.

import { $, setText, sleep, loadPref, savePref } from './common.js';
import { TiltRadar } from './radar.js';
import {
  calculate1pxAngles, calculateSfiDifferentialAngles, calculateDifferentialGimbalInput,
  normalizeParams, DEFAULT_CALIBRATION_PARAMS, SINGLE_PIXEL_LSB_PER_MT,
  setSensorPixelPitchMm, getSensorPixelPitchMm, lsbPerMtMm,
} from '../../angle_calib.js';
import { hex } from '../mlx90396.js';
import { isClipped } from '../angles.js';

// From ../mlx90396-voxdale/sfi_demo.js, so the thresholds mean the same here.
const GIMBAL_FULL_SCALE_DEG = 60;
const NO_MAG_STD_MT = 2;
const NO_MAG_DIFF_MT_MM = 1;
const SMOOTHING = 0.35;
// Press: the SFI strength risen this much (mT/mm) above its value at Zero.
// The Angle view sets it (its "Push at" field); 5 until it does.
const PRESS_RISE_DEFAULT = 5;

const MASK_PX01 = 0xFC000;   // X0 Y0 Z0 X1 Y1 Z1
const MASK_PX23 = 0x03F00;   // X2 Y2 Z2 X3 Y3 Z3
const MASK_SFI = 0x000AC;    // X02 Z02 Y13 Z13


export function initCalibrationTab(ctx) {
  const { link, activity } = ctx;
  let params = normalizeParams(loadPref('calParams', DEFAULT_CALIBRATION_PARAMS));
  // Only 'normal' or 'enhanced', so a stale saved value cannot leave the
  // select, the formula block and the maths disagreeing.
  let formula = loadPref('calFormula', 'enhanced') === 'normal' ? 'normal' : 'enhanced';
  setSensorPixelPitchMm(loadPref('calPitch', 1));

  let running = false;
  let starting = false;
  let loopDone = Promise.resolve();
  let arduinoHandler = null;
  let zeroSfi = { alpha: 90, beta: 90 };
  let zeroStd = { alpha: 90, beta: 90 };
  let live = { sfi: { alpha: 90, beta: 90 }, std: { alpha: 90, beta: 90 } };
  // The joystick's push: the field strengths at Zero (stick released), from
  // every channel of each side: |B| of Bx, By, Bz, and |∇B| of X02, Z02, Y13,
  // Z13. Tilting the stick only turns the field between those channels; a
  // push brings the magnet closer and raises all of them. (√(Z02² + Z13²)
  // alone, the voxdale Press, also moves with tilt.)
  let liveMag = { std: NaN, sfi: NaN };
  let rest = null;
  let pressRise = PRESS_RISE_DEFAULT;
  let smooth = null;
  // The Angles tab (ui/angles.js) shows the same frames another way; it
  // drives this loop through ctx.joystick rather than running its own.
  const frameListeners = new Set();
  const stateListeners = new Set();
  const emitState = () => stateListeners.forEach(fn => fn());

  const radarStd = new TiltRadar($('radar-std'), '#ef4444');
  const radarSfi = new TiltRadar($('radar-sfi'), '#10b981');
  radarStd.draw(NaN, NaN);
  radarSfi.draw(NaN, NaN);

  // --- Tuning panel ---
  const panel = $('cal-panel');
  $('cal-tuning').addEventListener('click', () => {
    const open = panel.classList.toggle('hidden') === false;
    $('cal-tuning').setAttribute('aria-expanded', String(open));
    window.dispatchEvent(new Event('resize'));
  });

  const paramInputs = [...document.querySelectorAll('#cal-panel [data-param]')];
  function showParams() {
    for (const inp of paramInputs) inp.value = String(params[inp.dataset.param]);
    showInUse();
  }

  // The formula block on the Measurement tab shows what this tab uses: only
  // the SFI formula picked (its Normal / Enhanced switch is a second control
  // for the same setting), and the constants in a tooltip.
  const fmt = v => String(Math.round(v * 1000) / 1000);
  const sfiRadios = [...document.querySelectorAll('input[name="sfi-formula"]')];
  function showInUse() {
    for (const el of document.querySelectorAll('[data-sfi-formula]')) el.hidden = el.dataset.sfiFormula !== formula;
    for (const r of sfiRadios) r.checked = r.value === formula;
    // Legacy always takes the six constants; SFI only in Enhanced.
    const { k1, k2, o11, o12, o21, o22 } = params;
    const consts = `k1 ${fmt(k1)}, k2 ${fmt(k2)}, o11 ${fmt(o11)}, o12 ${fmt(o12)}, o21 ${fmt(o21)}, o22 ${fmt(o22)}`;
    const block = document.querySelector('.formula-block');
    if (block) {
      block.title = `Constants from the Joystick view: ${consts}; pixel pitch ${fmt(getSensorPixelPitchMm())} mm. `
        + `Legacy always uses them, SFI only in Enhanced.`;
    }
    emitState();   // the Angles tab names the formula in use
  }
  for (const inp of paramInputs) {
    inp.addEventListener('input', () => {
      const v = parseFloat(inp.value);
      if (!Number.isFinite(v)) return;
      params = normalizeParams({ ...params, [inp.dataset.param]: v });
      savePref('calParams', params);
      showInUse();
    });
  }

  const formulaSel = $('cal-formula');
  formulaSel.value = formula;
  formulaSel.addEventListener('change', () => {
    formula = formulaSel.value === 'normal' ? 'normal' : 'enhanced';
    savePref('calFormula', formula);
    showInUse();
  });
  // The Measurement tab's switch sets the same thing.
  for (const r of sfiRadios) {
    r.addEventListener('change', () => {
      if (!r.checked) return;
      formulaSel.value = r.value;
      formulaSel.dispatchEvent(new Event('change'));
    });
  }

  const pitchInp = $('cal-pitch');
  pitchInp.value = String(getSensorPixelPitchMm());
  pitchInp.addEventListener('input', () => {
    savePref('calPitch', setSensorPixelPitchMm(pitchInp.value));
    showInUse();
  });

  $('cal-reset').addEventListener('click', () => {
    params = normalizeParams(DEFAULT_CALIBRATION_PARAMS);
    savePref('calParams', params);
    formula = 'enhanced';
    formulaSel.value = formula;
    savePref('calFormula', formula);
    pitchInp.value = String(setSensorPixelPitchMm(1));
    savePref('calPitch', 1);
    showParams();
  });

  // The gains are not set here: the NVRAM tab edits them (register 0x00,
  // GAINSEL_1PX bits 5:0, GAINSEL_2PX bits 11:6), and Start measures with
  // whatever the part holds.

  // --- Processing: one frame of counts to angles, tilt and radars ---
  function process(sample) {
    // sample: { abs: {x,y,z} counts (four-pixel average), diff: {x02,z02,y13,z13} counts }
    const lsbMm = lsbPerMtMm();
    const target = {
      bx: sample.abs.x / SINGLE_PIXEL_LSB_PER_MT,
      by: sample.abs.y / SINGLE_PIXEL_LSB_PER_MT,
      bz: sample.abs.z / SINGLE_PIXEL_LSB_PER_MT,
      x02: sample.diff.x02 / lsbMm,
      z02: sample.diff.z02 / lsbMm,
      y13: sample.diff.y13 / lsbMm,
      z13: sample.diff.z13 / lsbMm,
    };
    if (!smooth) smooth = { ...target };
    for (const k of Object.keys(target)) smooth[k] += (target[k] - smooth[k]) * SMOOTHING;
    const s = smooth;

    const std = calculate1pxAngles({ Bx: s.bx, By: s.by, Bz: s.bz }, params);
    const stdHas = std.signalStrength > NO_MAG_STD_MT;
    const stdAlpha = stdHas ? std.alphaDeg : 90;
    const stdBeta = stdHas ? std.betaDeg : 90;

    const sfi = calculateSfiDifferentialAngles({ X02: s.x02, Z02: s.z02, Y13: s.y13, Z13: s.z13 }, params, formula);
    const sfiMag = Math.hypot(s.x02, s.z02, s.y13, s.z13);
    const sfiHas = sfi.valid && sfiMag > NO_MAG_DIFF_MT_MM;
    const sfiAlpha = sfiHas ? sfi.alphaDeg : 90;
    const sfiBeta = sfiHas ? sfi.betaDeg : 90;

    live = { sfi: { alpha: sfiAlpha, beta: sfiBeta }, std: { alpha: stdAlpha, beta: stdBeta } };
    liveMag = { std: std.signalStrength, sfi: sfiMag };

    const frame = {
      std: { alpha: std.alphaDeg, beta: std.betaDeg, has: stdHas, mag: std.signalStrength, clipped: Boolean(sample.clipped?.std) },
      sfi: { alpha: sfi.alphaDeg, beta: sfi.betaDeg, has: sfiHas, mag: sfiMag, clipped: Boolean(sample.clipped?.sfi) },
      zero: { std: { ...zeroStd }, sfi: { ...zeroSfi } },
      rest: rest ? { ...rest } : null,   // { std, sfi } strengths at Zero
      formula,
      // The smoothed field (mT, mT/mm), for the other magnets' angles (../magnets.js).
      field: { ...s },
    };
    for (const fn of frameListeners) {
      try { fn(frame); } catch (err) { console.error(err); }
    }

    // voxdale maps the gimbal command (±1 at 60° from the zero) to tilt with
    // ×90; kept so the numbers match that page.
    const gs = calculateDifferentialGimbalInput(stdAlpha, stdBeta, zeroStd.alpha, zeroStd.beta, GIMBAL_FULL_SCALE_DEG);
    const gm = calculateDifferentialGimbalInput(sfiAlpha, sfiBeta, zeroSfi.alpha, zeroSfi.beta, GIMBAL_FULL_SCALE_DEG);
    const tiltStd = gs.valid ? [gs.x * 90, gs.y * 90] : [0, 0];
    const tiltSfi = gm.valid ? [gm.x * 90, gm.y * 90] : [0, 0];

    radarStd.draw(...tiltStd);
    radarSfi.draw(...tiltSfi);

    const deg = v => `${v.toFixed(1)}°`;
    setText('cal-mag-std', `${std.signalStrength.toFixed(1)} mT`);
    setText('cal-alpha-std', stdHas ? deg(stdAlpha) : 'no magnet');
    setText('cal-beta-std', stdHas ? deg(stdBeta) : '--');
    setText('cal-tilt-std', `${tiltStd[0].toFixed(0)}°, ${tiltStd[1].toFixed(0)}°`);
    setText('cal-mag-sfi', `${sfiMag.toFixed(2)} mT/mm`);
    setText('cal-alpha-sfi', sfiHas ? deg(sfiAlpha) : 'no magnet');
    setText('cal-beta-sfi', sfiHas ? deg(sfiBeta) : '--');
    setText('cal-tilt-sfi', `${tiltSfi[0].toFixed(0)}°, ${tiltSfi[1].toFixed(0)}°`);

    const c = v => String(Math.round(v));
    setText('sig-c-bx', c(sample.abs.x)); setText('sig-c-by', c(sample.abs.y)); setText('sig-c-bz', c(sample.abs.z));
    setText('sig-c-x02', c(sample.diff.x02)); setText('sig-c-z02', c(sample.diff.z02));
    setText('sig-c-y13', c(sample.diff.y13)); setText('sig-c-z13', c(sample.diff.z13));
    const u = (v, d) => v.toFixed(d);
    setText('sig-u-bx', u(s.bx, 1)); setText('sig-u-by', u(s.by, 1)); setText('sig-u-bz', u(s.bz, 1));
    setText('sig-u-x02', u(s.x02, 2)); setText('sig-u-z02', u(s.z02, 2));
    setText('sig-u-y13', u(s.y13, 2)); setText('sig-u-z13', u(s.z13, 2));
    // Press: |∇B| above its value at Zero, against the Angle view's Push at.
    const rise = rest && Number.isFinite(rest.sfi) ? sfiMag - rest.sfi : NaN;
    setText('sig-press-mag', Number.isFinite(rise) ? `${rise >= 0 ? '+' : '−'}${Math.abs(rise).toFixed(1)} mT/mm` : 'Zero first');
    setText('sig-press', Number.isFinite(rise) && rise >= pressRise ? 'PUSHED' : '--');
  }

  // --- Data sources ---
  async function runScpi() {
    const chip = ctx.chip();
    await chip.exit();
    setText('cal-source', `Live from the chip over ${link.busText()}: three SM/RM per frame. Bx/By/Bz are the four-pixel average in mT; X02…Z13 the chip's gradient channels in mT/mm on the display scale (20 × pitch counts).`);
    let bad = 0;
    while (running) {
      const r01 = await chip.measureOnce(MASK_PX01);
      const r23 = await chip.measureOnce(MASK_PX23);
      const rd = await chip.measureOnce(MASK_SFI);
      if (!running) break;
      if (r01.crcOk && r23.crcOk && rd.crcOk) {
        bad = 0;
        const a = r01.values, b = r23.values, d = rd.values;
        const anyClipped = (vals, keys) => keys.some(k => isClipped(vals[k]));
        process({
          clipped: {
            std: anyClipped(a, ['X0', 'Y0', 'Z0', 'X1', 'Y1', 'Z1']) || anyClipped(b, ['X2', 'Y2', 'Z2', 'X3', 'Y3', 'Z3']),
            sfi: anyClipped(d, ['X02', 'Z02', 'Y13', 'Z13']),
          },
          abs: {
            x: (a.X0 + a.X1 + b.X2 + b.X3) / 4,
            y: (a.Y0 + a.Y1 + b.Y2 + b.Y3) / 4,
            z: (a.Z0 + a.Z1 + b.Z2 + b.Z3) / 4,
          },
          diff: { x02: d.X02, z02: d.Z02, y13: d.Y13, z13: d.Z13 },
        });
      } else if (++bad === 5) {
        const which = [r01, r23, rd].find(r => !r.crcOk);
        ctx.log(`[CALIB] Replies keep failing their CRC (last ${which.rx.map(x => hex(x)).join(' ')}). Run Test connection in the Connection window.\n`, 'log-badprompt');
      }
      await sleep(10);
    }
  }

  // Arduino stream: x0|y0|z0|x1|y1|z1|x2|y2|z2|x3|y3|z3|X_mm|Y_mm|angle.
  // The gradients are rebuilt from the pixels the chip's way (X02 = X0 − X2,
  // §3.1), but at the 1-pixel gain, so they are smaller than the chip's own.
  function startArduino() {
    setText('cal-source', 'From the Arduino stream: gradients rebuilt from the four pixels (X02 = X0 − X2, Y13 = Y1 − Y3) at the 1-pixel gain, not the chip\'s 2-pixel channels.');
    arduinoHandler = e => {
      if (!running) return;
      const v = e.detail.split(e.detail.includes('|') ? '|' : ',').map(t => Number(t.trim()));
      if (v.length < 12 || v.slice(0, 12).some(n => !Number.isFinite(n))) return;
      const [x0, y0, z0, x1, y1, z1, x2, y2, z2, x3, y3, z3] = v;
      // The gradients are rebuilt from these pixels, so a clipped pixel
      // spoils both angles.
      const pxClipped = v.slice(0, 12).some(isClipped);
      process({
        clipped: { std: pxClipped, sfi: pxClipped },
        abs: { x: (x0 + x1 + x2 + x3) / 4, y: (y0 + y1 + y2 + y3) / 4, z: (z0 + z1 + z2 + z3) / 4 },
        diff: { x02: x0 - x2, z02: z0 - z2, y13: y1 - y3, z13: z1 - z3 },
      });
    };
    link.addEventListener('line', arduinoHandler);
    return new Promise(resolve => {
      const check = setInterval(() => {
        if (!running) { clearInterval(check); resolve(); }
      }, 100);
    });
  }

  function setRunning(on) {
    running = on;
    $('cal-stop').disabled = !on;
    if (on) $('cal-start').disabled = true;
    emitState();
  }

  async function start() {
    const scpi = Boolean(ctx.chip());
    const arduino = link.connected && link.config.driver === 'arduino';
    if (!scpi && !arduino) return;
    // Both tabs' Start buttons land here. `starting` is set before the first
    // await, so a second click while another activity is still stopping
    // cannot start a second loop on the same bus.
    if (running || starting) return;
    starting = true;
    try {
      await activity.start('Calibration', async () => { running = false; await loopDone; });
    } finally { starting = false; }
    smooth = null;
    setRunning(true);
    loopDone = (scpi ? runScpi() : startArduino())
      .catch(err => {
        ctx.log(`[CALIB] ${err.message}\n`, 'log-badprompt');
        setText('cal-source', `Stopped: ${err.message}`);
      })
      .finally(async () => {
        if (arduinoHandler) { link.removeEventListener('line', arduinoHandler); arduinoHandler = null; }
        if (scpi && ctx.chip()) { try { await ctx.chip().exit(); } catch (_) { /* port gone */ } }
        setRunning(false);
        activity.end('Calibration');
      });
  }

  $('cal-start').addEventListener('click', start);
  $('cal-stop').addEventListener('click', () => activity.stop());

  // Zero Position: the current alpha/beta of both sides become the centre.
  // Do it with the stick released, or the tilt is baked into the zero.
  const zeroText = () => `Zero: α ${zeroSfi.alpha.toFixed(1)}°, β ${zeroSfi.beta.toFixed(1)}° (SFI) · α ${zeroStd.alpha.toFixed(1)}°, β ${zeroStd.beta.toFixed(1)}° (1-pixel)`;
  function zero() {
    zeroSfi = { ...live.sfi };
    zeroStd = { ...live.std };
    rest = Number.isFinite(liveMag.std) || Number.isFinite(liveMag.sfi) ? { ...liveMag } : null;
    setText('cal-zero-status', zeroText());
    emitState();
  }
  $('cal-zero').addEventListener('click', zero);

  ctx.onChange(() => {
    if (running && !ctx.chip() && !(link.connected && link.config.driver === 'arduino')) running = false;
  });

  ctx.joystick = {
    start,
    stop: () => activity.stop(),
    zero,
    get running() { return running; },
    get formula() { return formula; },
    zeroText,
    setPressRise(v) { if (v > 0) pressRise = v; },
    onFrame(fn) { frameListeners.add(fn); },
    onState(fn) { stateListeners.add(fn); },
  };

  showParams();
}
