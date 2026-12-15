// node triaxis/build-offline.mjs [out.zip] [--no-cdn]
// Writes the offline copy of the Triaxis section from the files on disk: the
// same build the menu's Download button runs in the browser (offline.js).
// CDN scripts and stylesheets are downloaded into the copy unless --no-cdn.
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { buildOfflineZip } from './offline.js';

const here = dirname(fileURLToPath(import.meta.url));
export const readFromDisk = async (path, kind) => {
  const buf = await readFile(join(here, path));
  return kind === 'bytes' ? new Uint8Array(buf) : buf.toString('utf8');
};

export const fetchText = async (url) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const out = resolve(args.find(a => !a.startsWith('--')) || 'Triaxis-offline.zip');
  const { zip, files, warnings } = await buildOfflineZip(readFromDisk, {
    sourceUrl: 'local files',
    fetchExternal: args.includes('--no-cdn') ? null : fetchText,
    onProgress: text => console.log(`building ${text}`),
  });
  await writeFile(out, zip);
  for (const f of files) console.log(`  ${f.name}: ${(f.data.length / 1024 / 1024).toFixed(2)} MB`);
  for (const w of warnings) console.warn(`warning: ${w}`);
  console.log(`${out}: ${(zip.length / 1024 / 1024).toFixed(2)} MB`);
}
