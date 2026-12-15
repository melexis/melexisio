// node triaxis/dvk90396/dvk.test.mjs
// Checks the command layer and the register map against the examples printed
// in datasheet Revision 001.
import assert from 'node:assert/strict';
import {
  Mlx90396, crc8, maskOf, measurementCount, decodeStatus, s12, temperatureC, CHANNELS, resetTook, isRestartError,
} from './mlx90396.js';
import {
  FIELDS, NVRAM_ADDRESSES, dumpRows, toCsv, toText, fieldValue, fieldByName, parseConfigCsv, planImport,
} from './registers.js';
import {
  wrapDeg, detectPolarity, fieldAngles, dipoleOffsetRatio, fitDipole, dipolePosition,
  prepareTable, interpolatePosition, endsModel,
} from './position.js';
import { parseChipCommand, describeReply, isChipCommand, CHIP_COMMANDS, frameBytes, KEY_LINES } from './chipcmd.js';
import { makeChip } from './sim.js';
import { wrapDelta, deflection, padPoint, isClipped, formatDeg } from './angles.js';
import { stepDecimals } from './ui/plot.js';
import { MAGNETS, VIEWS, magnetById, viewFor, planeFor, dialAngles, formulaLines, isPushed } from './magnets.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (err) { console.error(`FAIL ${name}\n     ${err.message}`); process.exitCode = 1; }
}

// A fake bus: records what was sent and replies with canned bytes.
function fakeBus(reply) {
  const sent = [];
  const transfer = async (tx, n) => { sent.push({ tx, n }); return reply(tx, n); };
  return { transfer, sent };
}

await test('CRC-8 matches the four datasheet examples (§3.8)', () => {
  assert.equal(crc8([0xF0]), 0x65);                 // SPI RT command
  assert.equal(crc8([0x02]), 0xE3);                 // SPI RT reply
  assert.equal(crc8([0x26, 0x80, 0xF0]), 0x82);     // I²C RT write at 0x13
  assert.equal(crc8([0x27, 0x02]), 0x92);           // I²C RT read at 0x13
});

await test('SB mask for Z0-Z3, Z02, Z13 gives 0x12 0x49 0x24 (fig. 8)', async () => {
  const mask = maskOf(['Z0', 'Z1', 'Z2', 'Z3', 'Z02', 'Z13']);
  const bus = fakeBus(() => [0x80, crc8([0x80])]);
  const chip = new Mlx90396(bus.transfer);
  await chip.startBurst(mask);
  assert.deepEqual(bus.sent[0].tx.slice(0, 3), [0x12, 0x49, 0x24]);
  assert.equal(bus.sent[0].tx[3], crc8([0x12, 0x49, 0x24]));
});

await test('SPI reset: sends F0 65, accepts 02 E3', async () => {
  const bus = fakeBus(() => [0x02, 0xE3]);
  const chip = new Mlx90396(bus.transfer);
  const res = await chip.reset();
  assert.deepEqual(bus.sent[0].tx, [0xF0, 0x65]);
  assert.equal(bus.sent[0].n, 2);
  assert.equal(res.crcOk, true);
  assert.equal(decodeStatus(res.status).warn, true);
});

await test('I²C reset at 0x13: sends F0 82, accepts 02 92', async () => {
  const bus = fakeBus(() => [0x02, 0x92]);
  const chip = new Mlx90396(bus.transfer, { i2cAddress: 0x13 });
  const res = await chip.reset();
  assert.deepEqual(bus.sent[0].tx, [0xF0, 0x82]);
  assert.equal(res.crcOk, true);
});

await test('I²C RT whose reply read fails is "sent, no reply"; anything else still throws', async () => {
  const boardError = () => { throw new Error(':I2C:EXCHange → (ERROR)'); };
  const i2c = new Mlx90396(fakeBus(boardError).transfer, { i2cAddress: 0x13 });
  const res = await i2c.reset();
  assert.equal(res.noReply, true);
  assert.equal(res.crcOk, false);
  assert.deepEqual(res.tx, [0xF0, 0x82]);
  assert.match(res.error, /ERROR/);
  // Typed in the terminal: the same path.
  assert.equal((await i2c.command([0xF0])).noReply, true);
  await assert.rejects(() => i2c.exit(), /ERROR/);
  await assert.rejects(() => i2c.readRegister(0x00), /ERROR/);
  const spi = new Mlx90396(fakeBus(boardError).transfer);
  await assert.rejects(() => spi.reset(), /ERROR/);
  // Only the board's (ERROR) is the restart: a NACK (wrong address, no
  // power), a timeout or a closed port is a real fault.
  for (const msg of [':I2C:EXCHange → (NACK)', 'Timeout on :I2C:EXCHange', 'Not connected to an SCPI board', 'short I²C reply: 0 of 2 bytes']) {
    const bad = new Mlx90396(fakeBus(() => { throw new Error(msg); }).transfer, { i2cAddress: 0x13 });
    await assert.rejects(() => bad.reset(), err => err.message === msg);
  }
  assert.equal(isRestartError(true, [0xF0], new Error(':I2C:EXCHange → (ERROR:42)')), true);
  assert.equal(isRestartError(false, [0xF0], new Error(':SPI:WriteReaD → (ERROR)')), false);
  assert.equal(isRestartError(true, [0x80], new Error(':I2C:EXCHange → (ERROR)')), false);
  // Whether it took is read from RST (0x42 bit 1).
  assert.equal(resetTook({ warn: ['RST'], warnWord: 0x0002 }), true);
  assert.equal(resetTook({ warn: [], warnWord: 0x0000 }), false);
  assert.equal(resetTook({ warn: [], warnWord: null, failed: true }), null);
  assert.equal(resetTook(null), null);
  const r = describeReply(parseChipCommand('RT'), res);
  assert.equal(r.tone, 'warn');
  assert.match(r.text, /^RT → sent, no reply \(.*ERROR.*\): over I²C the part restarts/);
});

await test('a corrupted reply fails the CRC', async () => {
  const chip = new Mlx90396(fakeBus(() => [0x02, 0xE4]).transfer);
  assert.equal((await chip.reset()).crcOk, false);
  const zeros = new Mlx90396(fakeBus(() => [0x00, 0x00]).transfer);
  assert.equal((await zeros.reset()).crcOk, false);
});

await test('an all-0xFF reply (nobody answering) is refused, CRC on or off', async () => {
  assert.equal(crc8([0xFF]), 0xFF);   // why this needs its own guard
  const on = new Mlx90396(fakeBus(() => [0xFF, 0xFF]).transfer);
  assert.equal((await on.exit()).crcOk, false);
  const off = new Mlx90396(fakeBus(() => [0xFF]).transfer, { crc: false });
  assert.equal((await off.exit()).crcOk, false);
});

await test('CRC off: no CRC byte out, none expected back', async () => {
  const bus = fakeBus(() => [0x02]);
  const chip = new Mlx90396(bus.transfer, { crc: false });
  const res = await chip.reset();
  assert.deepEqual(bus.sent[0].tx, [0xF0]);
  assert.equal(bus.sent[0].n, 1);
  assert.equal(res.crcOk, true);
});

await test('RM decodes temperature first, then the mask order, 12-bit signed', async () => {
  const mask = maskOf(['X0', 'Y0', 'Z0']);
  const body = [0xC1, 0x00, 0x23, 0x0F, 0xFF, 0x08, 0x00, 0x00, 0x14];  // T=35, -1, -2048, 20
  const bus = fakeBus(() => [...body, crc8(body)]);
  const chip = new Mlx90396(bus.transfer);
  const res = await chip.readMeasurement(mask, { temperature: true });
  assert.equal(bus.sent[0].tx[0], 0x41);
  assert.equal(res.crcOk, true);
  assert.equal(res.temperatureC, 35);
  assert.deepEqual(res.values, { X0: -1, Y0: -2048, Z0: 20 });
});

await test('VDD counts toward the six measurements (§3.5.1)', () => {
  assert.equal(measurementCount(maskOf(['X0', 'Y0', 'Z0', 'X1', 'Y1', 'VDD'])), 6);
  assert.equal(measurementCount(0xFC000), 6);
  assert.equal(measurementCount(0x000AC), 4);
  assert.equal(CHANNELS.length, 19);
});

await test('sign helpers', () => {
  assert.equal(s12(0x07FF), 2047);
  assert.equal(s12(0x0800), -2048);
  assert.equal(s12(0xFFFF), -1);
  assert.equal(temperatureC(0x1D8), -40);   // 9-bit -40
  assert.equal(temperatureC(0xFFD8), -40);  // same, sign-extended to 16 bits
});

await test('protected write unlocks, writes, reads back, locks', async () => {
  const regs = new Map();
  const bus = fakeBus((tx) => {
    if ((tx[0] & 0xF0) === 0x60) { regs.set(tx[1], (tx[2] << 8) | tx[3]); const b = [0x00]; return [...b, crc8(b)]; }
    if ((tx[0] & 0xF0) === 0x50) { const v = regs.get(tx[1]) ?? 0; const b = [0x00, v >> 8, v & 0xFF]; return [...b, crc8(b)]; }
    return [0x00, crc8([0x00])];
  });
  const chip = new Mlx90396(bus.transfer);
  regs.set(0x00, 0xF009);
  const res = await chip.updateField(0x00, 6, 6, 37);
  assert.equal(res.ok, true);
  assert.equal(regs.get(0x00), 0xF009 & ~0x0FC0 | (37 << 6));   // upper nibble and 1px field kept
  const order = bus.sent.map(s => [s.tx[0] & 0xF0, s.tx[1]]);
  assert.deepEqual(order, [[0x50, 0x00], [0x60, 0x43], [0x60, 0x44], [0x60, 0x00], [0x50, 0x00], [0x60, 0x43], [0x60, 0x44]]);
  assert.equal(regs.get(0x43), 0);
  assert.equal(regs.get(0x44), 0);
});

await test('register map covers 0x00-0x38 without overlaps', () => {
  for (const addr of NVRAM_ADDRESSES) {
    const fields = FIELDS.filter(f => f.addr === addr);
    assert.ok(fields.length > 0, `no field at 0x${addr.toString(16)}`);
    let used = 0;
    for (const f of fields) {
      const m = ((1 << f.bits) - 1) << f.offset;
      assert.equal(used & m, 0, `${f.name} overlaps`);
      assert.ok(f.offset + f.bits <= 16, `${f.name} past bit 15`);
      used |= m;
    }
  }
  assert.equal(fieldValue(fieldByName('NV_COMM_CRC'), 0x4000), 1);
});

await test('dump export: CSV and text carry every field', () => {
  const words = new Map(NVRAM_ADDRESSES.map(a => [a, a * 0x0101]));
  const rows = dumpRows(words);
  const csv = toCsv(rows, { Part: 'MLX90396' });
  assert.ok(csv.startsWith('# Part: MLX90396\r\nAddress,Offset,Bits,Parameter'));
  assert.equal(csv.trim().split('\r\n').length, 2 + FIELDS.length);
  assert.ok(toText(rows).includes('NV_GAINSEL_2PX'));
});

// A small axially magnetised magnet at height h, offset x along X, south pole
// down (Z negative on top, like the bench): Bx ~ 3xh/r^5, Bz ~ (2h^2 - x^2)/r^5.
function dipole(x, h, k = -1e5) {
  const r5 = (x * x + h * h) ** 2.5;
  return { x: (k * 3 * x * h) / r5, y: 0, z: (k * (2 * h * h - x * x)) / r5 };
}

await test('position: X peaks at h/2 and falls, the field angle keeps rising', () => {
  const h = 3;
  const xs = [0, 0.5, 1, 1.5, 2, 3, 4, 5, 6];
  const bx = xs.map(x => Math.abs(dipole(x, h).x));
  const peak = bx.indexOf(Math.max(...bx));
  assert.equal(xs[peak], 1.5);                     // h / 2
  assert.ok(bx.at(-1) < bx[peak]);                 // lower at the end of travel
  const pol = detectPolarity(dipole(0, h));
  assert.equal(pol, -1);
  const angles = xs.map(x => fieldAngles(dipole(x, h), pol).ax);
  assert.equal(angles[0], 0);
  for (let i = 1; i < angles.length; i++) assert.ok(angles[i] > angles[i - 1], `angle not rising at ${xs[i]} mm`);
  assert.ok(Math.abs(fieldAngles(dipole(h * Math.SQRT2, h), pol).ax - 90) < 1e-9);  // Z = 0 at h*sqrt(2)
  // Turning the magnet over gives the same angles once the polarity follows it.
  const flipped = v => ({ x: -v.x, y: -v.y, z: -v.z });
  assert.equal(detectPolarity(flipped(dipole(0, h))), 1);
  assert.ok(Math.abs(fieldAngles(flipped(dipole(2, h)), 1).ax - angles[4]) < 1e-9);
  // Far off to the side the field is mostly in-plane: polarity stays undecided.
  assert.equal(detectPolarity(dipole(4, h)), null);
});

await test('position: dipole formula inverts the angle and the fit finds the height', () => {
  assert.equal(dipoleOffsetRatio(0), 0);
  assert.ok(Math.abs(dipoleOffsetRatio(90) - Math.SQRT2) < 1e-12);
  assert.ok(Math.abs(dipoleOffsetRatio(-90) + Math.SQRT2) < 1e-12);
  const h = 2.4, x0 = 0.7;
  const pol = -1;
  const pts = [-3, -1, 0, 1, 2, 4].map(mm => ({ mm: mm + x0, angle: fieldAngles(dipole(mm, h), pol).ax }));
  const fit = fitDipole(pts);
  assert.ok(fit.ok);
  assert.ok(Math.abs(Math.abs(fit.h) - h) < 1e-9, `h = ${fit.h}`);
  assert.ok(Math.abs(fit.x0 - x0) < 1e-9, `x0 = ${fit.x0}`);
  assert.ok(fit.rms < 1e-9);
  assert.ok(Math.abs(dipolePosition(fit, fieldAngles(dipole(2.5, h), pol).ax) - (2.5 + x0)) < 1e-9);
  // One point: centre assumed at 0.
  const one = fitDipole([{ mm: 1.2, angle: fieldAngles(dipole(1.2, h), pol).ax }]);
  assert.ok(one.ok && Math.abs(Math.abs(one.h) - h) < 1e-9);
  assert.equal(fitDipole([{ mm: 0, angle: 0 }]).ok, false);
  assert.equal(fitDipole([]).ok, false);
});

await test('position: table interpolates, flags the outside and a table that turns back', () => {
  const table = prepareTable([{ mm: 2, angle: 40 }, { mm: 0, angle: 0 }, { mm: 4, angle: 95 }]);
  assert.ok(table.monotonic);
  assert.deepEqual(table.pts.map(p => p.mm), [0, 2, 4]);
  assert.equal(interpolatePosition(table, 20).mm, 1);
  assert.equal(interpolatePosition(table, 40).mm, 2);
  const out = interpolatePosition(table, 150);
  assert.ok(out.outside && out.mm > 4);
  assert.ok(!interpolatePosition(table, 60).outside);
  assert.ok(Number.isNaN(interpolatePosition(prepareTable([{ mm: 1, angle: 3 }]), 3).mm));
  assert.equal(prepareTable([{ mm: 0, angle: 0 }, { mm: 3, angle: 30 }, { mm: 2, angle: 60 }]).monotonic, false);
  assert.equal(wrapDeg(190), -170);
  assert.equal(wrapDeg(-180), 180);
});

await test('position: end stops calibrate the slide, in mm or % of travel', () => {
  const h = 2, pol = -1;                       // dipole() above has k < 0
  const ang = x => fieldAngles(dipole(x, h), pol).ax;
  // Stops at -5 and +7 mm (not centred on the chip), travel 12 mm.
  const ends = { a: { angle: ang(-5) }, b: { angle: ang(7) } };
  const m = endsModel(ends, 12);
  assert.ok(m.ok, m.reason);
  assert.equal(m.unit, 'mm');
  assert.ok(Math.abs(m.chip - 5) < 1e-9, `chip at ${m.chip}`);          // 5 mm from end A
  for (const x of [-5, -2, 0, 3.3, 7]) {
    const got = dipolePosition(m.fit, ang(x));
    assert.ok(Math.abs(got - (x + 5)) < 1e-9, `${x} mm → ${got}`);
  }
  assert.ok(!m.hasTable);                                               // the ends alone draw no table
  // No travel: % of the travel, same shape.
  const p = endsModel(ends, null);
  assert.equal(p.unit, '%');
  assert.ok(Math.abs(dipolePosition(p.fit, ang(1)) - 50) < 1e-9);
  assert.ok(Math.abs(p.chip - (100 * 5) / 12) < 1e-9);
  // Extras need the travel; with it they count and give a table.
  const extras = [{ mm: 3, angle: ang(-2) }, { mm: 9, angle: ang(4) }];
  assert.ok(endsModel(ends, 12, extras).hasTable);
  assert.equal(endsModel(ends, null, extras).points.length, 2);
  // A slightly wrong extra point moves the fit off zero error.
  assert.ok(endsModel(ends, 12, [{ mm: 3.4, angle: ang(-2) }]).fit.rms > 0.01);
  // Missing or useless ends.
  assert.equal(endsModel({ a: { angle: ang(-5) } }, 12).reason, 'record end B');
  assert.equal(endsModel({}, 12).reason, 'record both ends');
  assert.ok(!endsModel({ a: { angle: 30 }, b: { angle: 30 } }, 12).ok);
  // Travel 0 or nonsense is "no travel".
  assert.equal(endsModel(ends, 0).unit, '%');
});

// The bench part's factory NVRAM (2026-11-18).
const BENCH = [0x0F49, 0x8C7F, 0x7575, 0x757F, 0x8074, 0x6047, 0x0223, 0x0100, 0x0000, 0x0000, 0x07FF, 0xFDFF,
  0x0302, 0x1623, 0x0000, 0xFF00, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0xFB00, 0x0200, 0x0200, 0xFD00, 0x0000,
  0x3038, 0x7E72, 0x1FC2, 0x0000, 0x0712, 0x6FFF, 0xAFFF, 0x0FFF, 0x4FFF, 0x4FFF, 0x0FFF, 0x4FFF, 0x00C7, 0x3FFD,
  0x0311, 0x08E1, 0x0F20, 0x0600, 0x06B7, 0x007F, 0x4000, 0x4206, 0x5413, 0xF229, 0, 0, 0, 0, 0, 0, 0x7823];
const benchWords = () => new Map(BENCH.map((w, a) => [a, w]));

await test('config import: the CSV export reads back as the same words, also via Excel (;) and as a plain list', async () => {
  const chip = benchWords();
  const csv = toCsv(dumpRows(chip), { Part: 'MLX90396', Read: 'x' });
  const p = parseConfigCsv(csv);
  assert.deepEqual(p.errors, []);
  assert.equal(p.meta.Part, 'MLX90396');
  assert.deepEqual([...p.words], [...chip]);
  // Excel in a ';' locale: same columns, other separator.
  const semi = csv.split('\r\n').map(l => (l.startsWith('#') ? l : l.replace(/,/g, ';'))).join('\r\n');
  assert.deepEqual([...parseConfigCsv(semi).words], [...chip]);
  // Hand-written list, no header, mixed number styles.
  const plain = parseConfigCsv('0x00,0x0F65\n33, 4095\n0x32,1234h\n');
  assert.deepEqual([...plain.words], [[0x00, 0x0F65], [33, 4095], [0x32, 0x1234]]);
  // Rows of one address that disagree, and junk.
  assert.match(parseConfigCsv('Address,Word\n0x00,0x0001\n0x00,0x0002\n').errors[0], /0x00 has 0x0002 here but 0x0001/);
  assert.match(parseConfigCsv('Address,Word\nzz,1\n').errors[0], /address "zz"/);
  assert.match(parseConfigCsv('# only a comment\n').errors[0], /no register values/);
});

await test('config import: settings are written, trim only on request from the same part, comm fields kept', async () => {
  const chip = benchWords();
  const file = benchWords();
  file.set(0x00, (61 << 6) | 37);              // gain 1PX 9 -> 37
  file.set(0x1E, 0x0B12);                     // burst rate 1 -> 2, I2C address untouched
  file.set(0x22, 0x0FFF);                     // NV_COMM_CRC 1 -> 0 (comm: kept), nothing else
  file.set(0x23, 0x5FFF);                     // NV_COMM_SEL 0 -> 1 (comm: kept)
  file.set(0x07, 0x0101);                     // trim
  file.set(0x2F, 0x1111);                     // read-only: ignored, and makes it "another part"
  file.set(0x38, 0x1234);                     // CRC: ignored
  file.set(0x33, 0xBEEF);                     // application word

  let plan = planImport(file, chip);
  assert.deepEqual(plan.writes.map(w => w.addr), [0x00, 0x1E, 0x33]);
  assert.deepEqual(plan.writes[0].fields, [{ name: 'NV_GAINSEL_1PX', from: 9, to: 37 }]);
  assert.deepEqual(plan.writes[1].fields, [{ name: 'NV_BURST_DATA_RATE', from: 1, to: 2 }]);
  assert.deepEqual(plan.skipped.map(s => [s.reason, s.addr]), [['trim', 0x07], ['comm', 0x22], ['comm', 0x23]]);
  assert.deepEqual(plan.skipped[1].fields, [{ name: 'NV_COMM_CRC', from: 1, to: 0 }]);

  // Trim asked for, but the traceability says another part.
  plan = planImport(file, chip, { includeTrim: true });
  assert.ok(plan.skipped.some(s => s.reason === 'other-part' && s.addr === 0x07));
  // Same part: trim restored.
  file.set(0x2F, chip.get(0x2F));
  plan = planImport(file, chip, { includeTrim: true });
  assert.ok(plan.writes.some(w => w.addr === 0x07 && w.to === 0x0101));

  // A comm field and a normal field in one word: the normal one still goes.
  const f2 = benchWords();
  f2.set(0x22, 0x0FF0);                       // COMM_CRC 1 -> 0 and WOC4 threshold FFF -> FF0
  plan = planImport(f2, chip);
  assert.equal(plan.writes[0].to, 0x4FF0);
  assert.deepEqual(plan.writes[0].fields, [{ name: 'NV_WOC_MEAS4_THRESH', from: 0xFFF, to: 0xFF0 }]);

  // Nothing differs: nothing to write.
  assert.deepEqual(planImport(benchWords(), chip), { writes: [], skipped: [] });
});

await test('Terminal chip commands parse to the datasheet bytes', () => {
  assert.equal(isChipCommand('sm x0'), true);
  assert.equal(isChipCommand(':SPI:Init 0'), false);
  assert.equal(parseChipCommand('*IDN?'), null);
  // fig. 8: SB for Z0-Z3, Z02, Z13 is 0x12 0x49 0x24
  assert.deepEqual(parseChipCommand('SB Z0 Z1 Z2 Z3 Z02 Z13').bytes, [0x12, 0x49, 0x24]);
  assert.deepEqual(parseChipCommand('sm x0 y0 z0').bytes, [0x3E, 0x00, 0x00]);
  assert.deepEqual(parseChipCommand('SM 0xE0000').bytes, [0x3E, 0x00, 0x00]);
  assert.deepEqual(parseChipCommand('SWOC VDD').bytes, [0x20, 0x00, 0x02]);
  // RM reads the words of the last start's channels, the temperature first
  const rm = parseChipCommand('RM T', { lastMask: 0xE0000 });
  assert.deepEqual([rm.bytes, rm.dataLen], [[0x41], 8]);
  assert.deepEqual(parseChipCommand('RM X0').bytes, [0x40]);
  assert.match(parseChipCommand('RM').error, /SM first/);
  assert.deepEqual(parseChipCommand('RR 0x25').bytes, [0x50, 0x25]);
  assert.deepEqual(parseChipCommand('wr 25h 16384').bytes, [0x60, 0x25, 0x40, 0x00]);
  assert.deepEqual(parseChipCommand('EX').bytes, [0x80]);
  assert.deepEqual(parseChipCommand('EX sleep').bytes, [0x82]);
  assert.match(parseChipCommand('EX constructor').error, /EX idle/);
  assert.deepEqual(parseChipCommand('HR').bytes, [0xD0]);
  assert.equal(parseChipCommand('HS').permanent, true);
  assert.deepEqual(parseChipCommand('RT').bytes, [0xF0]);
  assert.match(parseChipCommand('SM X0 Q9').error, /unknown channel/);
  assert.match(parseChipCommand('SM Q9').error, /neither a channel name nor/);
  assert.match(parseChipCommand('WR 0x25').error, /address and a 16-bit value/);
  assert.match(parseChipCommand('RR 0x100').error, /one register address/);
  assert.equal(CHIP_COMMANDS.length, 10);
});

await test('Terminal chip commands run against the simulated part and decode', async () => {
  const sim = makeChip();
  const transfer = async (tx, n) => sim.spi([...tx, ...new Array(n).fill(0)]).slice(tx.length, tx.length + n);
  const chip = new Mlx90396(transfer);
  const run = async (line, opts) => { const cmd = parseChipCommand(line, opts); return describeReply(cmd, await chip.command(cmd.bytes, cmd.dataLen)); };

  assert.match((await run('RR 0x42')).text, /0x42 = 0x0002 · RST/);    // after power-up, then cleared
  assert.match((await run('RR 0x42')).text, /no flags/);
  assert.match((await run('RR 0x25')).text, /NV_AFE_VDD_INPUT_MEAS=/);
  // The status is the mode the part was in when SM arrived (bench).
  assert.match((await run('SM X0 Y0 Z0')).text, /mask 0xE0000 \(X0 Y0 Z0\) {2}\| {2}status 0x00 · exit\/memory · CRC ok/);
  const r = await run('RM T', { lastMask: 0xE0000 });
  assert.match(r.text, /^RM → T -?\d+ °C · X0 -?\d+ · Y0 -?\d+ · Z0 -?\d+ {2}\| {2}status .*DRDY · CRC ok$/);
  assert.equal(r.tone, 'good');
  assert.match((await run('EX')).text, /CRC ok/);
  assert.match((await run('SM X0 Y0 Z0 X1 Y1 Z1 X2')).text, /more than 6: expect MI6/);
  await run('EX');
  // A bad CRC shows as such; an all-0xFF reply as nobody answering.
  assert.equal(describeReply({ name: 'EX' }, { status: 0x00, data: [], crcOk: false, rx: [0, 0] }).tone, 'bad');
  assert.match(describeReply({ name: 'EX' }, { status: 0xFF, data: [], crcOk: false, rx: [0xFF, 0xFF] }).text, /no reply/);
  assert.match(describeReply({ name: 'EX' }, { status: 0x00, data: [], crcOk: true, rx: [0x00] }, { crc: false }).text, /CRC off/);
});

await test('The chip remembers the last start and leaves a burst before register access', async () => {
  const sim = makeChip();
  const sent = [];
  const transfer = async (tx, n) => { sent.push(tx[0]); return sim.spi([...tx, ...new Array(n).fill(0)]).slice(tx.length, tx.length + n); };
  const chip = new Mlx90396(transfer);
  // A page single shot sets the mask a terminal RM then reads.
  await chip.measureOnce(maskOf(['X1', 'Y1']));
  assert.equal(chip.lastMask, maskOf(['X1', 'Y1']));
  assert.equal(chip.continuous, false);
  // A raw SB (as the terminal sends it) leaves burst running...
  await chip.command(parseChipCommand('SB Z0').bytes);
  assert.deepEqual([chip.lastMask, chip.continuous], [maskOf(['Z0']), true]);
  // ...and a register read exits it first, once.
  sent.length = 0;
  const r = await chip.readRegister(0x25);
  assert.ok(r.crcOk);
  assert.deepEqual(sent, [0x80, 0x50]);
  assert.equal(chip.continuous, false);
  sent.length = 0;
  await chip.readRegister(0x25);
  assert.deepEqual(sent, [0x50]);                  // no extra EX from READY
  // RM is not register access: it does not exit.
  await chip.command(parseChipCommand('SWOC X0').bytes);
  sent.length = 0;
  await chip.readMeasurement(chip.lastMask);
  assert.deepEqual(sent, [0x40]);
  await chip.exit();
  assert.equal(chip.continuous, false);
});

await test('Angles tab: deflection from the zero, wrapped, radar sign', () => {
  assert.equal(wrapDelta(100, 90), 10);
  assert.equal(wrapDelta(-170, 170), 20);          // across ±180
  assert.equal(wrapDelta(170, -170), -20);
  assert.equal(wrapDelta(90, 90), 0);
  // x = −Δα, y = −Δβ, as calculateDifferentialGimbalInput points the radars
  assert.deepEqual(deflection(80, 95, { alpha: 90, beta: 90 }), { x: 10, y: -5 });
  const bad = deflection(NaN, 90, { alpha: 90, beta: 90 });
  assert.ok(Number.isNaN(bad.x) && Number.isNaN(bad.y));
  assert.ok(Number.isNaN(deflection(80, 90, null).x));
});

await test('Angles tab: pad point clamps by length and says so', () => {
  assert.deepEqual(padPoint(30, 0, 60), { u: 0.5, v: 0, out: false });
  const p = padPoint(120, 120, 60);                  // far out on the diagonal
  assert.ok(p.out);
  assert.ok(Math.abs(Math.hypot(p.u, p.v) - 1) < 1e-12);
  assert.ok(Math.abs(p.u - p.v) < 1e-12);            // direction kept
  assert.equal(padPoint(NaN, 0, 60), null);
  assert.equal(padPoint(1, 0, 0), null);
});

await test('Angles tab: clipped words and number text', () => {
  assert.ok(isClipped(2047) && isClipped(-2048) && isClipped(-2047));
  assert.ok(!isClipped(2046) && !isClipped(NaN));
  assert.equal(formatDeg(12.44), '+12.4°');
  assert.equal(formatDeg(-3.06), '−3.1°');
  assert.equal(formatDeg(-0.04), '0.0°');           // no "−0.0°"
  assert.equal(formatDeg(NaN), '--');
  assert.deepEqual([1, 2, 5, 10, 0.5, 0.2, 0.1, 0.05, 0.01].map(stepDecimals), [0, 0, 0, 0, 1, 1, 1, 2, 2]);
});

await test('Magnets: each magnet\'s angle per the 2026-11-30 slides, push from rest', () => {
  const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${msg}: ${a} vs ${b}`);
  const f = { bx: 10, by: 10, bz: 5, x02: 0, z02: 4, y13: 3, z13: 4 };
  // 1 knob: Legacy atan2(By, Bx), SFI atan2(Z13, Z02)
  let d = dialAngles('knob', 'xz', f);
  near(d.legacy.angle, 45, 'knob legacy');
  near(d.sfi.angle, 45, 'knob sfi');
  near(d.legacy.push, Math.hypot(10, 10, 5), 'knob legacy push uses |B|');
  near(d.sfi.push, Math.hypot(4, 4), 'knob sfi push uses both Z gradients');
  // 2 slider XZ: Legacy atan2(Bz, Bx), SFI atan2(Z02, X02)
  d = dialAngles('slider', 'xz', { ...f, bx: 5, bz: -5, x02: -2, z02: 0 });
  near(d.legacy.angle, -45, 'slider xz legacy');
  near(d.sfi.angle, 180, 'slider xz sfi');
  // YZ: Legacy atan2(Bz, By), SFI atan2(Z13, Y13) (Y13, not the slide's X13)
  d = dialAngles('slider', 'yz', { ...f, by: 0, bz: 7, y13: 0, z13: -3 });
  near(d.legacy.angle, 90, 'slider yz legacy');
  near(d.sfi.angle, -90, 'slider yz sfi');
  // 3 off-axis = the slider's formulas
  assert.deepEqual(dialAngles('offaxis', 'yz', f), dialAngles('slider', 'yz', f));
  // Too weak: no angle
  d = dialAngles('knob', 'xz', { bx: 1, by: 1, bz: 50, x02: 0, z02: 0.5, y13: 0, z13: 0.5 });
  assert.equal(d.legacy.has, false); assert.ok(Number.isNaN(d.legacy.angle));
  assert.equal(d.sfi.has, false);
  // Formula text, the joystick keeps its own block
  assert.equal(formulaLines('joystick'), null);
  assert.deepEqual(formulaLines('knob'), { legacy: ['θ = atan2(By, Bx)'], sfi: ['θ = atan2(Z13, Z02)'] });
  assert.deepEqual(formulaLines('offaxis', 'yz'), { legacy: ['θ = atan2(Bz, By)'], sfi: ['θ = atan2(Z13, Y13)'] });
  assert.equal(magnetById('nope').id, 'joystick');
  assert.deepEqual(MAGNETS.map(m => m.n), [0, 1, 2, 3]);
  // Magnet tab views: Angle for every magnet but the slider, Position for the slider only, Joystick for the joystick only
  assert.deepEqual(MAGNETS.map(m => m.views[0]), ['joystick', 'angles', 'position', 'angles']);
  for (const m of MAGNETS) assert.ok(m.views.includes('angles') === (m.id !== 'slider') && m.views.every(v => VIEWS[v]));
  assert.deepEqual(MAGNETS.filter(m => m.views.includes('position')).map(m => m.id), ['slider']);
  assert.deepEqual(MAGNETS.filter(m => m.views.includes('joystick')).map(m => m.id), ['joystick']);
  assert.deepEqual(MAGNETS.find(m => m.id === 'slider').views, ['position']);
  assert.equal(viewFor('slider', 'angles'), 'position');
  // The slider is YZ only; the off-axis holder keeps the choice.
  assert.equal(planeFor('slider', 'xz'), 'yz');
  assert.equal(planeFor('offaxis', 'xz'), 'xz');
  assert.equal(viewFor('knob', 'position'), 'angles');
  assert.equal(viewFor('joystick', undefined), 'joystick');
  // Push: a rise above rest
  assert.equal(isPushed(20, 13, 6), true);
  assert.equal(isPushed(18, 13, 6), false);
  assert.equal(isPushed(20, undefined, 6), null);
});

await test('Command builder: the bus bytes match the datasheet CRC examples', () => {
  // SPI RT: F0 65 (§3.8); I²C RT at 0x13: CRC over 26 80 F0 = 0x82.
  assert.deepEqual(frameBytes([0xF0]), [0xF0, 0x65]);
  assert.deepEqual(frameBytes([0xF0], { i2cAddress: 0x13 }), [0xF0, 0x82]);
  assert.deepEqual(frameBytes([0xF0], { crc: false, i2cAddress: 0x13 }), [0xF0]);
  // A WR: the command bytes, then the CRC over them.
  const sm = parseChipCommand('WR 0x43 0x9952');
  assert.deepEqual(frameBytes(sm.bytes).slice(0, 4), [0x60, 0x43, 0x99, 0x52]);
  assert.equal(frameBytes(sm.bytes)[4], crc8([0x60, 0x43, 0x99, 0x52]));
  // The key lines parse, and unlock/lock are the §3.5.3 values.
  assert.deepEqual(KEY_LINES.unlock.map(l => parseChipCommand(l).value), [0x9952, 0x84DE]);
  assert.deepEqual(KEY_LINES.lock.map(l => parseChipCommand(l).value), [0, 0]);
  // "RM 0x43 0x9952" (the slide's question) is not a register write: refused.
  assert.ok(parseChipCommand('RM 0x43 0x9952', { lastMask: 0xE0000 }).error);
});

await test('Key: a typed key unlocks the writes, the part decides, and the key bytes are marked secret', async () => {
  const KEY = [0x1111, 0x2222];   // made up: the simulator's stand-in, not a real key
  const sim = makeChip({ superKey: KEY });
  const secret = [];
  const transfer = async (tx, n, opts) => {
    if (opts?.secret) secret.push([...tx]);
    return sim.spi([...tx, ...new Array(n).fill(0)]).slice(tx.length, tx.length + n);
  };
  const chip = new Mlx90396(transfer);
  const before = (await chip.readRegister(0x28)).value;
  // Factory keys: the Melexis rows do not move.
  let r = await chip.writeProtected(0x28, 0x1234);
  assert.equal(r.ok, false); assert.equal(r.value, before);
  // A wrong key: nothing happens either.
  r = await chip.writeProtected(0x28, 0x1234, { keys: [0x1111, 0x2223] });
  assert.equal(r.ok, false); assert.equal(r.value, before);
  // The right one: written, read back, locked again.
  r = await chip.writeProtected(0x28, 0x1234, { keys: KEY });
  assert.equal(r.ok, true); assert.equal(r.value, 0x1234);
  assert.equal((await chip.writeRegister(0x28, 0x4321)).status & 0x04, 0x04);   // locked again: refused
  r = await chip.updateField(0x28, 0, 4, 0x9, { keys: KEY });
  assert.equal(r.ok, true);
  // Only the typed key's writes are secret (two per unlock), never the factory ones.
  assert.equal(secret.length, 6);
  assert.ok(secret.every(tx => tx[0] === 0x60 && (tx[1] === 0x43 || tx[1] === 0x44)));
  // A key must be two 16-bit words.
  await assert.rejects(chip.writeProtected(0x28, 1, { keys: [0x10000, 0] }), /two 16-bit words/);
  // The customer rows still take the factory keys.
  assert.equal((await chip.writeProtected(0x32, 0xBEEF)).ok, true);
});

console.log(`\n${passed} passed`);
