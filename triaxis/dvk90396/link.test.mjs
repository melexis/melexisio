// node triaxis/dvk90396/link.test.mjs
// End-to-end through the real Link (Web Serial streams, SCPI prompts, reply
// parsing, SPI and I²C framing) against the simulated Melexis IO board in
// sim.js. The simulator checks the CRC of every command it receives, so a
// framing bug fails here.
import assert from 'node:assert/strict';
import { Link, firmwareVersion } from './link.js';
import { Mlx90396, maskOf, decodeStatus, resetTook } from './mlx90396.js';
import { makeChip, makeBoard } from './sim.js';

function useBoard(port) {
  Object.defineProperty(globalThis, 'navigator', {
    value: { serial: { requestPort: async () => port } },
    configurable: true,
  });
}

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (err) { console.error(`FAIL ${name}\n     ${err.stack}`); process.exitCode = 1; }
}

async function session(config, chipOptions = {}, boardOptions = {}) {
  const sim = makeChip(chipOptions);
  useBoard(makeBoard(sim, boardOptions));
  const link = new Link();
  await link.open(config);
  await link.bringUp();
  const chip = new Mlx90396((tx, n) => link.transfer(tx, n), {
    crc: chipOptions.crc ?? true,
    i2cAddress: config.bus === 'i2c' ? config.i2cAddr : null,
  });
  return { sim, link, chip };
}

const SPI = { driver: 'scpi', baudRate: 115200, bus: 'spi' };
const I2C = addr => ({ driver: 'scpi', baudRate: 115200, bus: 'i2c', i2cAddr: addr, i2cSpeed: '400k' });

for (const echo of [false, true]) {
  const tag = echo ? ' (board echoes commands)' : '';

  await test(`SPI: bring-up, exit, register read, measurement${tag}`, async () => {
    const { link, chip } = await session(SPI, {}, { echo });
    assert.equal(link.busState, 'ready');
    assert.match(link.boardIdn, /MelexisIO/);
    const ex = await chip.exit();
    assert.equal(ex.crcOk, true);
    assert.equal(decodeStatus(ex.status).functionId, 0);
    const r = await chip.readRegister(0x00);
    assert.equal(r.crcOk, true);
    assert.equal(r.value, (9 << 6) | 37);
    const m = await chip.measureOnce(maskOf(['X0', 'Y0', 'Z0', 'VDD']), { temperature: true });
    assert.equal(m.crcOk, true);
    assert.equal(m.temperatureC, 35);
    assert.deepEqual(m.values, { X0: 100, Y0: -200, Z0: 300, VDD: 1100 });
    await link.close();
  });

  await test(`I²C at 0x13: exit, protected write, gradients, flags, scan${tag}`, async () => {
    const { link, chip, sim } = await session(I2C(0x13), { addr: 0x13 }, { echo });
    assert.equal(link.busState, 'ready');
    assert.equal((await chip.exit()).crcOk, true);
    const w = await chip.updateField(0x00, 6, 6, 37);
    assert.equal(w.ok, true);
    assert.equal(sim.regs.get(0x00), (37 << 6) | 37);
    const m = await chip.measureOnce(0x000AC);
    assert.deepEqual(m.values, { X02: 10, Z02: 20, Y13: -15, Z13: 25 });
    const flags = await chip.readFlags();
    assert.deepEqual(flags.warn, ['RST']);
    assert.equal(await link.probeI2c(0x13), true);
    assert.equal(await link.probeI2c(0x12), false);
    assert.deepEqual(await link.probeI2cDetail(0x13), { kind: 'ack', text: '0xFF' });
    assert.equal((await link.probeI2cDetail(0x12)).kind, 'nack');
    await link.close();
  });
}

await test('burst: SB, then RM reports DRDY and a running counter', async () => {
  const { link, chip } = await session(SPI);
  const sb = await chip.startBurst(maskOf(['Z0']));
  // Answered from READY: the status is the mode at arrival (bench).
  assert.equal(decodeStatus(sb.status).mode, 'exit/memory');
  const a = decodeStatus((await chip.readMeasurement(maskOf(['Z0']))).status);
  const b = decodeStatus((await chip.readMeasurement(maskOf(['Z0']))).status);
  assert.equal(a.drdy, true);
  assert.equal((b.counter - a.counter + 8) % 8, 1);
  assert.equal((await chip.exit()).crcOk, true);
  await link.close();
});

await test('I²C RT: the board answers (ERROR) as on the bench, the reset still takes', async () => {
  const { link, chip, sim } = await session(I2C(0x13), { addr: 0x13 });
  const lines = [];
  link.log = (text, cls) => lines.push({ text, cls });
  await chip.readFlags();                                   // clear the power-up RST
  assert.equal(sim.regs.get(0x42) & 0x0002, 0);
  const res = await chip.reset();
  assert.equal(res.noReply, true);
  assert.equal(sim.regs.get(0x42) & 0x0002, 0x0002);        // the part did reset
  const rt = lines.find(l => /RT /.test(l.text) && /MISO/.test(l.text));
  assert.match(rt.text, /MISO none: .*\(ERROR\).*restarting/);
  assert.equal(rt.cls, 'log-warn');
  assert.equal(resetTook(await chip.readFlags()), true);
  assert.equal((await chip.exit()).crcOk, true);            // and answers again
  await link.close();
});

await test('I²C at the wrong address: the transfer fails instead of returning junk', async () => {
  const { link, chip } = await session(I2C(0x12), { addr: 0x13 });
  await assert.rejects(() => chip.exit(), /NACK/);
  // An RT nobody acknowledged is a failure, not the expected restart.
  const lines = [];
  link.log = (text, cls) => lines.push({ text, cls });
  await assert.rejects(() => chip.reset(), /NACK/);
  const rt = lines.find(l => /RT /.test(l.text) && /MISO/.test(l.text));
  assert.match(rt.text, /MISO failed: .*\(NACK\)/);
  assert.equal(rt.cls, 'log-badprompt');
  await link.close();
});

await test('CRC off on the part, off on the page', async () => {
  const { link, chip } = await session(SPI, { crc: false });
  const r = await chip.readRegister(0x22);
  assert.equal(r.crcOk, true);
  assert.equal(r.value, 0x0000);
  await link.close();
});

await test('CRC off on the part but on in the page: replies are refused', async () => {
  const { link, chip } = await session(SPI, { crc: false });
  chip.crc = true;
  assert.equal((await chip.exit()).crcOk, false);
  await link.close();
});

await test('connection test on a part left measuring: two EX, CRC stays on', async () => {
  const { link, chip } = await session(SPI);
  await chip.startSingle(maskOf(['Z0']));
  const first = await chip.exit();
  assert.equal(decodeStatus(first.status).mode, 'single');   // as on the bench: 0xC1
  await chip.startBurst(maskOf(['Z0']));
  const v = await chip.verifyAnswer();
  assert.equal(v.ok, true);
  assert.equal(decodeStatus(v.res.status).mode, 'exit/memory');
  await link.close();
});

await test('connection test with the CRC off on the page but on in the part: refused', async () => {
  const { link, chip, sim } = await session(SPI);
  chip.crc = false;
  const v = await chip.verifyAnswer();
  assert.equal(v.ok, false);
  assert.match(v.why, /look rejected/);
  assert.equal(sim.regs.get(0x41) & 0x3, 0x3);                // CE_CRC, CE_INVALID
  chip.crc = true;
  assert.equal((await chip.verifyAnswer()).ok, true);
  await link.close();
});

await test('connection test with the CRC off on both sides: accepted', async () => {
  const { link, chip } = await session(SPI, { crc: false });
  assert.equal((await chip.verifyAnswer()).ok, true);
  await link.close();
});

await test('store (HS) unlocks first, survives a reset, and a locked HS does not', async () => {
  const { link, chip, sim } = await session(SPI);
  const orig = sim.nvram.get(0x32);
  // A raw HS while locked: ignored by the model, as on the bench.
  assert.equal((await chip.writeProtected(0x32, 0x1234)).ok, true);
  await chip.command([0xE0]);
  await chip.reset();
  assert.equal((await chip.readRegister(0x32)).value, orig);
  // The page's store: unlock, HS, lock.
  assert.equal((await chip.writeProtected(0x32, 0x1234)).ok, true);
  await chip.store();
  assert.equal(sim.nvram.get(0x32), 0x1234);
  await chip.reset();
  assert.equal((await chip.readRegister(0x32)).value, 0x1234);
  // Locked again afterwards: a plain WR is refused.
  await chip.writeRegister(0x32, orig);
  assert.equal((await chip.readRegister(0x32)).value, 0x1234);
  await link.close();
});

// The header buses on the DMB_Melexis.IO, without a port: the commands the
// page sends, in order, against what the CesTest driver does on that board.
async function headerBringUp(bus, idn) {
  const link = new Link();
  const sent = [];
  link.port = {};
  link.config = { driver: 'scpi', bus, i2cAddr: 0x13, i2cSpeed: '400k' };
  link.query = async cmd => { sent.push(cmd); return cmd === '*IDN?' ? idn : ''; };
  await link.bringUp();
  return { link, sent: sent.filter(c => c !== '*IDN?') };
}

await test('firmware version from *IDN?', () => {
  assert.deepEqual(firmwareVersion('Melexis,MelexisIO,123,v1.4.2'), [1, 4, 2]);
  assert.deepEqual(firmwareVersion('Melexis,MelexisIO,SIMULATED,1.0'), [1, 0, 0]);
  assert.equal(firmwareVersion('garbage'), null);
});

await test('SPI header (DMB): never drives A2, mode 3, MS low through a power cycle', async () => {
  const { link, sent } = await headerBringUp('spi2', 'Melexis,MelexisIO,1,v1.4.2');
  assert.equal(link.busState, 'ready');
  assert.ok(sent.includes(':SPI2:Init 3') && !sent.some(c => /^:SPI2:Init [012]$/.test(c)), 'Init 3: SPI2 default CS0 is A2 = 5V_EN');
  assert.ok(!sent.some(c => /^:A2:GPIO:(INIT|\d)/.test(c)), 'A2 (5V_EN) is never driven');
  assert.ok(sent.indexOf(':RX:GPIO:INIT:OUT 1') < sent.indexOf(':SPI2:SET:CS0 0'));
  assert.ok(sent.includes(':SPI2:CPOL 1') && sent.includes(':SPI2:CPHA 1'));
  const off = sent.indexOf(':A1:GPIO:INIT:OUT 1'), on = sent.lastIndexOf(':A1:GPIO:INIT:OUT 0');
  assert.ok(off >= 0 && on > off, 'power off, then on');
  assert.ok(sent.slice(off, on).includes(':A0:GPIO:INIT:OUT 0'), 'MS low before the supply comes');
  assert.ok(!sent.slice(on).some(c => /^:A0:/.test(c)), 'MS not moved after power-up');
});

await test('I²C header (DMB): MS released at power-up, then driven high', async () => {
  const { link, sent } = await headerBringUp('i2ch', 'Melexis,MelexisIO,1,v1.4.2');
  assert.equal(link.busState, 'ready');
  const on = sent.lastIndexOf(':A1:GPIO:INIT:OUT 0');
  assert.ok(sent.slice(0, on).includes(':A0:GPIO:INIT:IN'));
  assert.equal(sent[sent.length - 1], ':A0:GPIO:INIT:OUT 1');
  assert.ok(!sent.some(c => /^:A2:GPIO:(INIT|\d)/.test(c)));
});

await test('header buses refuse firmware older than v1.4.0', async () => {
  const { link, sent } = await headerBringUp('spi2', 'Melexis,MelexisIO,1,v1.0.1');
  assert.equal(link.busState, 'failed');
  assert.match(link.busError, /v1\.0\.1 is too old/);
  assert.equal(sent.length, 0);
});

console.log(`\n${passed} passed`);
