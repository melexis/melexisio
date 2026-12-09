// Builds the offline copy of the Triaxis section: the menu and every GUI, each
// as one HTML file that runs straight from disk, packed in one .zip. Chrome and
// Edge treat file:// as a secure context, so Web Serial still works there.
//
// Pure: no DOM and no fetch. The caller passes `read(path, 'text' | 'bytes')`,
// with paths relative to this folder (triaxis/), so the same code runs behind
// the menu's Download button (fetch) and in Node (build-offline.mjs and the
// tests, fs). `fetchExternal(url)`, optional, returns a CDN file's text; when it
// is given, CDN scripts and stylesheets go into the copy too, so the copy runs
// without a network. Without it, or when a download fails, they stay links and
// the page needs a network for them.
//
// What it does to each page:
// - stylesheets inlined as <style>; url(...) images in them and in the page's
//   own <style> blocks as data URIs;
// - <img src/srcset> and the favicon as data URIs;
// - the ES modules (help.js, app.js and everything they import) bundled into
//   one inline <script type="module">, each module wrapped in its own function;
//   classic local scripts inlined as they are;
// - quoted 'resources/…' paths in the modules (a texture, the 3D model) as data
//   URIs, because file:// blocks fetching them and WebGL refuses local images;
// - the help Markdown embedded as <script type="text/markdown" id="help-source">,
//   with its pictures as data URIs; help.js reads it instead of fetching;
// - links between the pages pointed at the other files in the copy;
// - <html data-offline="…">, so `.online-only` items and the help pop-out are
//   hidden: they need the site around the page.
//
// The bundler only knows the import/export forms these pages use:
//   import { a, b as c } from './x.js';
//   export const | let | function | async function | class <name>
//   export { a, b as c };
//   export default <expression>;
// Anything else (export *, re-exports, default or namespace imports, dynamic
// import(), import.meta, cycles) throws, so a change that the bundler cannot
// handle fails the tests instead of producing a broken copy.

// The pages in the copy. `dir` is the page's folder, `entry` its HTML file in
// it, `out` the file name in the copy, `help` its help Markdown (in `dir`).
export const PAGES = [
  { name: 'DVK90396', dir: 'dvk90396', entry: 'index.html', out: 'dvk90396.html',
    help: 'dvk_help_readme.md', site: 'dvk90396/' },
  { name: 'MLX90396 Thumbstick', dir: 'mlx90396', entry: 'index.html', out: 'mlx90396-thumbstick.html',
    help: 'joystick_help_readme.md', site: 'mlx90396/' },
  { name: 'MLX90396 SFI demo', dir: 'mlx90396-voxdale', entry: 'index.html', out: 'mlx90396-sfi-demo.html',
    help: 'sfi_help_readme.md', site: 'mlx90396-voxdale/',
    // Loaded at run time by sfi_demo.js; in the copy so it needs no network.
    extraScripts: ['https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/loaders/GLTFLoader.js'] },
  { name: 'MLX90396 readout', dir: '', entry: 'mlx90396-2.html', out: 'mlx90396-readout.html',
    site: 'mlx90396-2.html' },
];

export const MENU = { name: 'Triaxis menu', dir: '', entry: 'index.html', out: 'index.html', menu: true };

// The folder the zip unpacks into.
export const ZIP_FOLDER = 'Triaxis-offline';

const MIME = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  svg: 'image/svg+xml', webp: 'image/webp', woff2: 'font/woff2', woff: 'font/woff',
  glb: 'model/gltf-binary',
};

const isExternal = url => /^(?:[a-z]+:|\/\/|#)/i.test(url);
// Google Fonts CSS points at further font files per browser: left as a link.
// Offline, the pages fall back to the system fonts.
const isFontCss = url => /^https?:\/\/fonts\.googleapis\.com\//.test(url);

// Joins and normalises relative paths ('ui/x.js' + '../y.js' -> 'y.js').
export function joinPath(base, rel) {
  const parts = base.split('/').slice(0, -1).concat(rel.split('/'));
  const out = [];
  for (const p of parts) {
    if (p === '' || p === '.') continue;
    if (p === '..' && out.length && out[out.length - 1] !== '..') out.pop();
    else out.push(p);
  }
  return out.join('/');
}

export function toBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

async function dataUri(read, path) {
  const ext = path.split('.').pop().toLowerCase();
  const type = MIME[ext];
  if (!type) throw new Error(`offline copy: no media type for ${path}`);
  return `data:${type};base64,${toBase64(await read(path, 'bytes'))}`;
}

// Text that goes inside a <script> element must not close it early.
const scriptSafe = text => text.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');

const attr = (tag, name) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];

// --- CSS ---
// `base` is the path the url()s are relative to: the stylesheet, or the page
// for its own <style> blocks.
async function inlineCssUrls(read, css, base) {
  const urls = new Map();
  for (const m of css.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g)) {
    const url = m[2].trim();
    if (!isExternal(url)) urls.set(url, null);
  }
  for (const url of urls.keys()) urls.set(url, await dataUri(read, joinPath(base, url)));
  return css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (all, q, url) => {
    const data = urls.get(url.trim());
    return data ? `url("${data}")` : all;
  });
}

// --- JS ---
const IMPORT_RE = /^import\s*\{([^}]*)\}\s*from\s*(['"])([^'"]+)\2\s*;?[ \t]*$/gm;
const IDENT = '[A-Za-z_$][\\w$]*';
// A quoted page-relative asset in a module, such as 'resources/model.glb'.
const ASSET_RE = /(['"])((?:\.\/)?resources\/[^'"\s]+\.(?:png|jpe?g|gif|svg|webp|glb))\1/g;

// One module's source -> { code, deps, exports, assets } with imports and
// exports rewritten. `assets` are the quoted resources/ paths, which the
// bundler swaps for data URIs.
export function transformModule(source, key) {
  const fail = why => { throw new Error(`offline copy: ${key}: ${why}`); };
  // Scanned without comments, which may mention these forms. The messages
  // avoid spelling them out, or this file would trip its own check.
  const uncommented = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  if (/\bimport\s*\(/.test(uncommented)) fail('dynamic imports are not supported');
  if (/\bimport\s*\.\s*meta\b/.test(uncommented)) fail('the module meta object is not supported');

  const deps = [];
  const asName = n => {
    const m = new RegExp(`^(${IDENT})(?:\\s+as\\s+(${IDENT}))?$`).exec(n);
    if (!m) fail(`cannot read the name "${n}"`);
    return m;
  };
  let code = source.replace(IMPORT_RE, (_, names, __, spec) => {
    if (!spec.startsWith('.')) fail(`only relative imports are supported (${spec})`);
    const dep = joinPath(key, spec);
    deps.push(dep);
    const fields = names.split(',').map(s => s.trim()).filter(Boolean).map(n => {
      const m = asName(n);
      return m[2] ? `${m[1]}: ${m[2]}` : m[1];
    });
    return `const { ${fields.join(', ')} } = __m[${JSON.stringify(dep)}];`;
  });

  const names = [];
  code = code.replace(new RegExp(`^export\\s+((?:async\\s+)?function\\s*\\*?|class)\\s+(${IDENT})`, 'gm'),
    (_, kind, name) => { names.push(name); return `${kind} ${name}`; });
  code = code.replace(new RegExp(`^export\\s+(const|let|var)\\s+(${IDENT})(?![\\w$])`, 'gm'),
    (_, kind, name) => { names.push(name); return `${kind} ${name}`; });
  // export { a, b as c };  (a local list, not a re-export)
  code = code.replace(/^export\s*\{([^}]*)\}\s*;?[ \t]*$/gm, (_, list) => {
    for (const n of list.split(',').map(s => s.trim()).filter(Boolean)) {
      const m = asName(n);
      names.push(m[2] ? `${m[2]}: ${m[1]}` : m[1]);
    }
    return '';
  });
  let hasDefault = false;
  code = code.replace(/^export\s+default\s+/m, () => { hasDefault = true; return 'const __default = '; });

  const left = /^\s*(import|export)\b.*$/m.exec(code);
  if (left) fail(`unsupported statement: ${left[0].trim().slice(0, 80)}`);

  const assets = [...new Set([...code.matchAll(ASSET_RE)].map(m => m[2]))];
  const exported = names.concat(hasDefault ? ['default: __default'] : []);
  return { code, deps, exports: exported, assets };
}

// Reads the graph from the entry modules and returns one script, modules in
// dependency order. Module keys are relative to the page; so are the assets.
export async function bundleModules(read, entries) {
  const mods = new Map();
  const order = [];
  const visiting = new Set();
  async function visit(key, from) {
    if (mods.has(key)) return;
    if (visiting.has(key)) throw new Error(`offline copy: import cycle at ${key} (from ${from})`);
    visiting.add(key);
    const mod = transformModule(await read(key, 'text'), key);
    for (const dep of mod.deps) await visit(dep, key);
    visiting.delete(key);
    mods.set(key, mod);
    order.push(key);
  }
  for (const e of entries) await visit(e, 'the page');

  const parts = ['const __m = Object.create(null);'];
  for (const key of order) {
    const m = mods.get(key);
    let code = m.code;
    for (const asset of m.assets) {
      const uri = JSON.stringify(await dataUri(read, joinPath('page.html', asset)));
      code = code.replace(ASSET_RE, (all, q, path) => (path === asset ? uri : all));
    }
    parts.push(`// ---- ${key} ----\n__m[${JSON.stringify(key)}] = (() => {\n"use strict";\n${code}\nreturn { ${m.exports.join(', ')} };\n})();`);
  }
  return { script: parts.join('\n\n'), modules: order };
}

// The help Markdown with its pictures as data URIs.
async function inlineHelp(read, md) {
  const pics = new Map();
  for (const m of md.matchAll(/!\[[^\]]*\]\(\s*([^)\s]+)/g)) {
    if (!isExternal(m[1])) pics.set(m[1], null);
  }
  for (const p of pics.keys()) pics.set(p, await dataUri(read, joinPath('page.html', p)));
  return md.replace(/(!\[[^\]]*\]\(\s*)([^)\s]+)/g, (all, head, p) => (pics.has(p) ? head + pics.get(p) : all));
}

// --- One page ---
// `read` takes paths relative to triaxis/. `links` maps the page's own hrefs
// (as written in its HTML) to the file names in the copy.
export async function buildOfflinePage(read, page, {
  builtAt = new Date().toISOString(), sourceUrl = '', fetchExternal = null, links = {}, warn = () => {},
} = {}) {
  // Everything below reads relative to the page's folder.
  const at = page.dir ? `${page.dir}/` : '';
  const readHere = (path, kind) => read(joinPath(`${at}page.html`, path), kind);
  let html = await readHere(page.entry, 'text');

  // The web app manifest needs a server.
  html = html.replace(/[ \t]*<link\s+rel="manifest"[^>]*>\s*\n?/g, '');

  // The page's own <style> blocks: their url()s are relative to the page.
  const blocks = [...html.matchAll(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/g)];
  for (const [all, open, css, close] of blocks) {
    if (!/url\(/.test(css)) continue;
    const out = await inlineCssUrls(readHere, css, page.entry);
    html = html.replace(all, () => open + out + close);
  }

  // Stylesheets -> <style>
  let externalsOk = true;
  for (const [tag] of [...html.matchAll(/<link\b[^>]*>/g)]) {
    if (!/\srel="stylesheet"/.test(tag)) continue;
    const href = attr(tag, 'href');
    if (!href) continue;
    let css;
    if (!isExternal(href)) {
      css = await inlineCssUrls(readHere, await readHere(href, 'text'), href);
    } else if (fetchExternal && !isFontCss(href)) {
      try { css = await fetchExternal(href); } catch (err) {
        externalsOk = false;
        warn(`${page.name}: ${href} could not be downloaded (${err.message}); the copy loads it from the network.`);
      }
    }
    // data-from keeps the source for orientation in the copy.
    if (css != null) html = html.replace(tag, () => `<style data-from="${href}">\n${css}\n</style>`);
  }

  // Classic scripts -> inline
  for (const [tag, src] of [...html.matchAll(/<script\s+src="([^"]+)"[^>]*><\/script>/g)]) {
    let js;
    if (!isExternal(src)) {
      js = await readHere(src, 'text');
    } else if (fetchExternal) {
      try { js = await fetchExternal(src); } catch (err) {
        externalsOk = false;
        warn(`${page.name}: ${src} could not be downloaded (${err.message}); the copy loads it from the network.`);
      }
    }
    if (js != null) html = html.replace(tag, () => `<script data-from="${src}">\n${scriptSafe(js)}\n</script>`);
  }
  // Scripts the page loads at run time, put after its own: only when all of
  // its own came in, since they build on them.
  if (page.extraScripts && fetchExternal && externalsOk) {
    let extra = '';
    for (const src of page.extraScripts) {
      try {
        extra += `<script data-from="${src}">\n${scriptSafe(await fetchExternal(src))}\n</script>\n`;
      } catch (err) {
        warn(`${page.name}: ${src} could not be downloaded (${err.message}); the copy loads it from the network.`);
      }
    }
    const lastClassic = [...html.matchAll(/<script data-from="[^"]+">[\s\S]*?<\/script>\n?/g)].pop();
    if (extra && lastClassic) {
      const end = lastClassic.index + lastClassic[0].length;
      html = html.slice(0, end) + extra + html.slice(end);
    }
  }

  // Favicon and images -> data URIs
  const icon = /<link\s+rel="icon"([^>]*?)href="([^"]+)"/.exec(html);
  if (icon && !isExternal(icon[2])) {
    const uri = await dataUri(readHere, icon[2]);
    html = html.replace(icon[0], () => `<link rel="icon"${icon[1]}href="${uri}"`);
  }
  const imgs = [...html.matchAll(/<img\b[^>]*>/g)].map(m => m[0]);
  for (const tag of new Set(imgs)) {
    let out = tag;
    const src = /\ssrc="([^"]+)"/.exec(tag);
    if (src && !isExternal(src[1])) out = out.replace(src[0], ` src="${await dataUri(readHere, src[1])}"`);
    const set = /\ssrcset="([^"]+)"/.exec(tag);
    if (set) {
      const items = [];
      for (const item of set[1].split(',')) {
        const [url, size] = item.trim().split(/\s+/);
        items.push(`${isExternal(url) ? url : await dataUri(readHere, url)}${size ? ' ' + size : ''}`);
      }
      out = out.replace(set[0], ` srcset="${items.join(', ')}"`);
    }
    html = html.split(tag).join(out);
  }

  // Links to the other pages -> the files in the copy. A link that works in the
  // copy is no longer online-only.
  html = html.replace(/<a\b[^>]*>/g, tag => {
    const href = attr(tag, 'href');
    if (href == null || !(href in links)) return tag;
    return tag.replace(/\shref="[^"]*"/, ` href="${links[href]}"`)
      .replace(/\sclass="([^"]*)"/, (_, c) => ` class="${c.split(/\s+/).filter(x => x !== 'online-only').join(' ')}"`);
  });

  // Module scripts -> one bundle at the place of the last one. The menu's
  // only module is the Download button, which the copy has no use for.
  const scripts = [...html.matchAll(/<script\s+type="module"\s+src="([^"]+)"\s*><\/script>\s*/g)];
  let modules = [];
  if (page.menu) {
    for (const [tag] of scripts) html = html.replace(tag, '');
  } else if (scripts.length) {
    const bundle = await bundleModules(readHere, scripts.map(s => s[1]));
    modules = bundle.modules;
    let tail = '';
    if (page.help) {
      const md = await inlineHelp(readHere, await readHere(page.help, 'text'));
      tail += `<script type="text/markdown" id="help-source">\n${scriptSafe(md)}\n</script>\n`;
    }
    tail += `  <script type="module">\n${scriptSafe(bundle.script)}\n</script>\n`;
    scripts.forEach(([tag], i) => {
      html = html.replace(tag, () => (i === scripts.length - 1 ? tail : ''));
    });
  }

  // Mark the copy, and hide what needs the site.
  html = html.replace(/<html\b([^>]*)>/, (_, attrs) => `<html${attrs} data-offline="${builtAt}">`);
  html = html.replace(/<title>([^<]*)<\/title>/, (_, t) => `<title>${t} (offline copy)</title>`);
  html = html.replace(/<\/head>/, () =>
    '  <style data-from="offline.js">html[data-offline] .online-only, html[data-offline] #btn-popout-help ' +
    '{ display: none !important; }</style>\n</head>');
  html = html.replace(/^<!DOCTYPE html>/i, d =>
    `${d}\n<!-- ${page.name}: offline copy, built ${builtAt}${sourceUrl ? ` from ${sourceUrl}` : ''}.\n` +
    `     Open it in Chrome or Edge; it needs no server. It does not update itself:\n` +
    `     download a new copy from the Triaxis page for changes. -->`);

  // Nothing local may be left behind: a missed reference would fail silently
  // in the copy (a missing image or style), so it fails here instead. Only the
  // markup is checked: inlined CSS and JS may quote such tags in comments.
  const markup = html.replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  const stray = /<link\b[^>]*\shref="(?![a-z]+:|#)[^"]+"[^>]*>|<script[^>]+\ssrc="(?![a-z]+:)[^"]+"|<img\b[^>]*\ssrc="(?!data:|[a-z]+:)[^"]+"/i.exec(markup);
  if (stray) throw new Error(`offline copy: ${page.name}: a local reference is left: ${stray[0].slice(0, 120)}`);

  return { html, modules };
}

// --- The whole section ---
// Resolves to { files: [{ name, data }], warnings }. `onProgress(text)` reports
// which page is being built.
export async function buildOfflineSection(read, { onProgress = () => {}, ...opts } = {}) {
  const warnings = [];
  const warn = text => warnings.push(text);
  const files = [];
  const all = [MENU, ...PAGES];
  for (const [i, page] of all.entries()) {
    onProgress(`${page.name} (${i + 1}/${all.length})`);
    // The menu links to the pages by their site paths; the pages link back up.
    const links = page.menu
      ? Object.fromEntries(PAGES.map(p => [p.site, p.out]))
      : { [page.dir ? '../index.html' : './']: MENU.out };
    const { html } = await buildOfflinePage(read, page, { ...opts, links, warn });
    files.push({ name: page.out, data: html });
  }
  return { files, warnings };
}

// --- Zip ---
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

async function deflateRaw(bytes) {
  if (typeof CompressionStream !== 'function') return null;
  try {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch { return null; }
}

// files: [{ name, data: string | Uint8Array }] -> the .zip as a Uint8Array.
// Deflated where the platform can (CompressionStream), stored otherwise.
export async function makeZip(files, { date = new Date() } = {}) {
  const enc = new TextEncoder();
  const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  const dosDate = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const entries = [];
  for (const f of files) {
    const raw = typeof f.data === 'string' ? enc.encode(f.data) : f.data;
    const packed = await deflateRaw(raw);
    const deflated = packed && packed.length < raw.length;
    entries.push({
      name: enc.encode(f.name), crc: crc32(raw), size: raw.length,
      body: deflated ? packed : raw, method: deflated ? 8 : 0,
    });
  }
  const local = e => 30 + e.name.length + e.body.length;
  const central = e => 46 + e.name.length;
  const total = entries.reduce((n, e) => n + local(e) + central(e), 0) + 22;
  if (total > 0xFFFFFFFF) throw new Error('offline copy: the zip is over 4 GB');
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  let pos = 0;
  const u16 = v => { view.setUint16(pos, v, true); pos += 2; };
  const u32 = v => { view.setUint32(pos, v, true); pos += 4; };
  const head = e => { u16(20); u16(0x0800); u16(e.method); u16(dosTime); u16(dosDate); u32(e.crc); u32(e.body.length); u32(e.size); u16(e.name.length); u16(0); };
  for (const e of entries) {
    e.offset = pos;
    u32(0x04034b50); head(e);
    out.set(e.name, pos); pos += e.name.length;
    out.set(e.body, pos); pos += e.body.length;
  }
  const cdStart = pos;
  for (const e of entries) {
    u32(0x02014b50); u16(20); head(e); u16(0); u16(0); u16(0); u32(0); u32(e.offset);
    out.set(e.name, pos); pos += e.name.length;
  }
  const cdSize = pos - cdStart;
  u32(0x06054b50); u16(0); u16(0); u16(entries.length); u16(entries.length); u32(cdSize); u32(cdStart); u16(0);
  return out;
}

// The section as a zip that unpacks into one folder.
export async function buildOfflineZip(read, opts = {}) {
  const { files, warnings } = await buildOfflineSection(read, opts);
  (opts.onProgress || (() => {}))('Packing the zip');
  const zip = await makeZip(files.map(f => ({ name: `${ZIP_FOLDER}/${f.name}`, data: f.data })));
  return { zip, files, warnings };
}
