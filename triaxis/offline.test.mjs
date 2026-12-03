// node triaxis/offline.test.mjs
// The offline copy of the Triaxis section built from the real files: every page
// inlined, the bundles parse, the links point at the other files, the zip
// unpacks, and the bundler refuses what it cannot handle. No network: the CDN
// files stay links here (fetchExternal is left out).
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { inflateRawSync } from 'node:zlib';
import {
  buildOfflinePage, buildOfflineZip, transformModule, joinPath, crc32, makeZip, PAGES, MENU, ZIP_FOLDER,
} from './offline.js';
import { readFromDisk } from './build-offline.mjs';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (err) { console.error(`FAIL ${name}\n     ${err.stack}`); process.exitCode = 1; }
}

const builtAt = '2026-01-01T00:00:00.000Z';
const page = name => PAGES.find(p => p.name === name);
const links = { '../index.html': 'index.html' };
const markupOf = html => html.replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
const bundleOf = html => /<script type="module">\n([\s\S]*)\n<\/script>/.exec(html)?.[1];

// Reads the zip's central directory and inflates every entry.
function unzip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocd = bytes.length - 22;
  assert.equal(view.getUint32(eocd, true), 0x06054b50, 'end of central directory');
  const count = view.getUint16(eocd + 10, true);
  let pos = view.getUint32(eocd + 16, true);
  const out = new Map();
  for (let i = 0; i < count; i++) {
    assert.equal(view.getUint32(pos, true), 0x02014b50, 'central header');
    const method = view.getUint16(pos + 10, true);
    const crc = view.getUint32(pos + 16, true);
    const packed = view.getUint32(pos + 20, true);
    const nameLen = view.getUint16(pos + 28, true);
    const offset = view.getUint32(pos + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
    const localName = view.getUint16(offset + 26, true) + view.getUint16(offset + 28, true);
    const body = bytes.subarray(offset + 30 + localName, offset + 30 + localName + packed);
    const data = method === 8 ? new Uint8Array(inflateRawSync(body)) : body;
    assert.equal(crc32(data), crc, `CRC of ${name}`);
    out.set(name, new TextDecoder().decode(data));
    pos += 46 + nameLen;
  }
  return out;
}

const dvk = await buildOfflinePage(readFromDisk, page('DVK90396'), { builtAt, links });

await test('offline copy: every module of the DVK page is in the bundle', async () => {
  for (const m of ['help.js', 'app.js', 'link.js', 'mlx90396.js', 'registers.js', 'position.js',
    'ui/common.js', 'ui/connection.js', 'ui/measurement.js', 'ui/position.js', 'ui/nvram.js',
    'ui/calibration.js', 'ui/radar.js', 'ui/terminal.js', 'ui/plot.js', 'ui/diagnostics.js', '../angle_calib.js']) {
    assert.ok(dvk.modules.includes(m), `missing ${m}`);
  }
  // Dependencies come first.
  assert.ok(dvk.modules.indexOf('ui/common.js') < dvk.modules.indexOf('app.js'));
  assert.ok(dvk.modules.indexOf('../angle_calib.js') < dvk.modules.indexOf('ui/calibration.js'));
});

await test('offline copy: DVK has nothing local left, images and help inline, home link to the menu', async () => {
  const { html } = dvk;
  const markup = markupOf(html);
  assert.doesNotMatch(markup, /<link\s+rel="stylesheet"\s+href="(?!https?:)/);
  assert.doesNotMatch(markup, /<script[^>]+\ssrc=/);
  assert.doesNotMatch(markup, /\ssrc="resources\//);
  assert.match(html, /<img class="header-logo" src="data:image\/png;base64,/);
  assert.match(html, /srcset="data:image\/png;base64,[^"]+ 1x, data:image\/png;base64,[^"]+ 2x, data:image\/png;base64,[^"]+ 3x"/);
  assert.match(html, /background-image: url\("data:image\/jpeg;base64,/);
  assert.match(html, /<link rel="icon" type="image\/svg\+xml" href="data:image\/svg\+xml;base64,/);
  assert.match(html, /<script type="text\/markdown" id="help-source">\n# /);
  assert.match(html, /<html lang="en" data-theme="dark" data-offline="2026-01-01T00:00:00.000Z">/);
  assert.match(html, /<title>DVK90396 \(offline copy\)<\/title>/);
  assert.match(html, /<a class="home-link" href="index.html">/);
});

await test('offline copy: the bundles parse and cannot close their element early', async () => {
  for (const name of ['DVK90396', 'MLX90396 Thumbstick']) {
    const { html } = name === 'DVK90396' ? dvk : await buildOfflinePage(readFromDisk, page(name), { builtAt, links });
    const code = bundleOf(html);
    assert.ok(code, `${name}: bundle script not found`);
    assert.doesNotMatch(code, /<\/script/i);
    assert.doesNotThrow(() => new vm.Script(code), name);
    assert.equal((html.match(/^\s*<script type="module">$/gm) || []).length, 1, name);
  }
});

await test('offline copy: the thumbstick and SFI help carry their pictures inline', async () => {
  for (const name of ['MLX90396 Thumbstick', 'MLX90396 SFI demo']) {
    const { html } = await buildOfflinePage(readFromDisk, page(name), { builtAt, links });
    const md = /<script type="text\/markdown" id="help-source">\n([\s\S]*?)\n<\/script>/.exec(html)?.[1];
    assert.ok(md, `${name}: no inline help`);
    assert.match(md, /!\[[^\]]*\]\(data:image\/(png|jpeg);base64,/, name);
    assert.doesNotMatch(md, /\]\(resources\//, name);
    assert.match(html, /<a class="home-link" href="index.html">/, name);
    assert.match(html, /#btn-popout-help \{ display: none !important; \}/, name);
  }
});

await test('offline copy: the SFI demo carries its 3D model and texture, and keeps the CDN links without a network', async () => {
  const { html, modules } = await buildOfflinePage(readFromDisk, page('MLX90396 SFI demo'), { builtAt, links });
  assert.ok(modules.includes('sfi_demo.js') && modules.includes('../angle_calib.js'));
  const code = bundleOf(html);
  assert.match(code, /const MODEL_URL = "data:model\/gltf-binary;base64,Z2xURg/); // "glTF"
  assert.match(code, /url: "data:image\/png;base64,/);
  assert.doesNotMatch(code, /['"]resources\//);
  assert.match(html, /<script src="https:\/\/cdnjs\.cloudflare\.com\/ajax\/libs\/three\.js\/r128\/three\.min\.js">/);
  assert.match(html, /url\("data:image\/jpeg;base64,/);
});

await test('offline copy: with the CDN files, scripts and stylesheets go inline and the extra loader follows three.js', async () => {
  const fetched = [];
  const fetchExternal = async url => { fetched.push(url); return `/* ${url} */`; };
  const { html } = await buildOfflinePage(readFromDisk, page('MLX90396 SFI demo'), { builtAt, links, fetchExternal });
  assert.doesNotMatch(markupOf(html), /<script[^>]+\ssrc=/);
  const order = [...html.matchAll(/<script data-from="([^"]+)">/g)].map(m => m[1].split('/').pop());
  assert.deepEqual(order, ['three.min.js', 'OrbitControls.js', 'GLTFLoader.js']);
  // Google Fonts stays a link: it points at further font files.
  assert.ok(!fetched.some(u => u.includes('fonts.googleapis.com')));

  const readout = await buildOfflinePage(readFromDisk, page('MLX90396 readout'), { builtAt, links: { './': 'index.html' }, fetchExternal });
  assert.match(readout.html, /<style data-from="https:\/\/cdn\.jsdelivr\.net\/npm\/bootstrap@5\.3\.3\/dist\/css\/bootstrap\.min\.css">/);
  assert.match(readout.html, /<style data-from="\.\.\/css\/theme\.css">/);
  assert.match(readout.html, /<script data-from="\.\.\/js\/serial-port\.js">/);
  assert.doesNotMatch(readout.html, /rel="manifest"/);
  assert.match(readout.html, /<a class="home-link" href="index.html">/);
});

await test('offline copy: a failed CDN download is a warning, and the link stays', async () => {
  const warnings = [];
  const { html } = await buildOfflinePage(readFromDisk, page('MLX90396 SFI demo'), {
    builtAt, links, warn: w => warnings.push(w), fetchExternal: async () => { throw new Error('offline'); },
  });
  assert.ok(warnings.length >= 2);
  assert.match(html, /<script src="https:\/\/cdnjs\.cloudflare\.com\/ajax\/libs\/three\.js\/r128\/three\.min\.js">/);
  assert.doesNotMatch(html, /GLTFLoader\.js">/);
});

await test('offline copy: the menu links to the files in the copy and drops its Download script', async () => {
  const links = Object.fromEntries(PAGES.map(p => [p.site, p.out]));
  const { html } = await buildOfflinePage(readFromDisk, MENU, { builtAt, links });
  const hrefs = [...html.matchAll(/<a class="tool" href="([^"]+)">/g)].map(m => m[1]);
  assert.deepEqual(hrefs.sort(), PAGES.map(p => p.out).sort());
  assert.doesNotMatch(html, /<script[^>]*\ssrc="menu\.js"/);
  assert.doesNotMatch(html, /<script type="module"/);
  assert.match(html, /<a class="home-link online-only" href="\.\.\/index\.html">/);
  assert.match(html, /<div class="offline online-only">/);
});

await test('offline copy: the zip holds the menu and every page, and unpacks with matching CRCs', async () => {
  const { zip, files } = await buildOfflineZip(readFromDisk, { builtAt });
  const entries = unzip(zip);
  assert.deepEqual([...entries.keys()], [MENU, ...PAGES].map(p => `${ZIP_FOLDER}/${p.out}`));
  for (const f of files) assert.equal(entries.get(`${ZIP_FOLDER}/${f.name}`), f.data);
});

await test('offline copy: the zip writer stores what does not shrink', async () => {
  const noise = new Uint8Array(64).map((_, i) => (i * 97 + 13) & 0xFF);
  const entries = unzip(await makeZip([{ name: 'a.txt', data: 'hello hello hello hello' }, { name: 'b.bin', data: noise }]));
  assert.equal(entries.get('a.txt'), 'hello hello hello hello');
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xCBF43926);
});

await test('offline copy: the bundler rewrites imports and exports, and refuses the rest', async () => {
  const t = transformModule(
    "import { a, b as c } from './x.js';\nimport {\n  d,\n} from '../y.js';\nexport const K = 1;\nexport async function f() {}\nexport class C {}\nconst g = 2, h = 3;\nexport { g, h as H };\nconst p = 'resources/pic.png';\nexport default { K };\n",
    'ui/m.js');
  assert.deepEqual(t.deps, ['ui/x.js', 'y.js']);
  assert.match(t.code, /const \{ a, b: c \} = __m\["ui\/x.js"\];/);
  assert.deepEqual(t.exports, ['f', 'C', 'K', 'g', 'H: h', 'default: __default']);
  assert.deepEqual(t.assets, ['resources/pic.png']);
  for (const bad of ["export * from './x.js';", "export { a } from './x.js';", "import x from './x.js';",
    "const m = await import('./x.js');", "const u = import.meta.url;"]) {
    assert.throws(() => transformModule(bad, 'bad.js'), /offline copy/, bad);
  }
  assert.equal(joinPath('ui/calibration.js', '../../angle_calib.js'), '../angle_calib.js');
});

console.log(`\n${passed} passed`);
