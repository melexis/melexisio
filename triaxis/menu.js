// The Triaxis menu's Download button: builds the offline copy of the section
// (offline.js) from the files this site serves, and saves it as one .zip.
import { buildOfflineZip, ZIP_FOLDER } from './offline.js';

const btn = document.getElementById('btn-offline');
const status = document.getElementById('offline-status');

// One of the site's own files. A request that dies at the network level gives
// only "Failed to fetch", with no file name (a user hit exactly that,
// 2026-11-30), so: try three times, then name the file and the likely cause.
const read = async (path, kind) => {
  const url = new URL(path, location.href);
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    let res;
    try {
      res = await fetch(url, { cache: 'no-cache' });
    } catch (err) {
      lastErr = err;
      await new Promise(r => setTimeout(r, 500 * attempt));
      continue;
    }
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status} (${url.href})`);
    try {
      return kind === 'bytes' ? new Uint8Array(await res.arrayBuffer()) : await res.text();
    } catch (err) {   // the download broke off part way
      lastErr = err;
      await new Promise(r => setTimeout(r, 500 * attempt));
    }
  }
  const why = location.protocol === 'file:'
    ? 'this page is opened from disk; serve the folder (for example `npx serve` or `python -m http.server` in the repo) and open it over http://localhost'
    : 'the server did not answer or broke off; check it is still running, then try again';
  throw new Error(`${path}: ${lastErr?.message || 'no answer'} after 3 tries (${why})`);
};

// The CDN files (three.js, Bootstrap) go into the copy too, so it runs without
// a network. If one cannot be downloaded the copy still works online.
const fetchExternal = async (url) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
};

function stamp() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

function save(name, bytes) {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function setStatus(text, error = false) {
  status.textContent = text;
  status.classList.toggle('offline__status--error', error);
}

btn?.addEventListener('click', async () => {
  btn.disabled = true;
  try {
    const { zip, warnings } = await buildOfflineZip(read, {
      sourceUrl: location.href.split('#')[0],
      fetchExternal,
      onProgress: text => setStatus(`Building ${text}…`),
    });
    save(`${ZIP_FOLDER}-${stamp()}.zip`, zip);
    const mb = (zip.length / 1024 / 1024).toFixed(0);
    setStatus(`Saved (${mb} MB). Unzip it and open index.html in Chrome or Edge.` +
      (warnings.length ? ` Note: ${warnings.join(' ')}` : ''));
  } catch (err) {
    setStatus(`The offline copy failed: ${err.message}`, true);
  } finally {
    btn.disabled = false;
  }
});
