import {loadCatalog, loadArtwork, selectArtwork} from './artwork.js';
import {BrowserFS} from './fs.js';
import {readRadioSettings, writeVerified} from './core.js';
import {sha256} from './zip.js';

// Resolve the installer's gallery URLs relative to this module, including
// when Pages hosts the site below a repository prefix.
const fetchAsset = (path, options) => fetch(new URL(path, import.meta.url), options);

async function checkCard(sd) {
  const wrongDrive = 'Select the root of the TX16S MK3 SD card containing RADIO and MODELS.';
  if (!await sd.exists('RADIO/radio.yml')) throw Error(wrongDrive);
  const radio = await readRadioSettings(sd);
  // An artwork-only copy need not walk the radio's sounds, scripts or logs.
  try {
    const models = await sd.handle.getDirectoryHandle('MODELS');
    for await (const [name, entry] of models.entries()) {
      if (entry.kind === 'file' && /\.yml$/i.test(name)) return sha256(radio);
    }
  } catch (error) {
    if (error.name !== 'NotFoundError') throw error;
  }
  throw Error(wrongDrive);
}

// Never overwrite a personal image. Keep alternate names stable across retries.
async function destination(sd, item, reserved) {
  const folder = item.path.slice(0, item.path.lastIndexOf('/') + 1);
  const alternate = folder + 'KSE-' + item.sha256.slice(0, 16) + '.png';
  for (const path of [item.path, alternate]) {
    if (path !== item.path && reserved.has(path.toLowerCase())) break;
    let file;
    try {
      file = await sd.blob(path);
    } catch (error) {
      if (error.name === 'NotFoundError') return {path, exists: false};
      throw error;
    }
    if (file.size === item.size && await sha256(await file.arrayBuffer()) === item.sha256) {
      return {path, exists: true};
    }
  }
  throw Error('Another file already uses /' + alternate);
}

async function copyGallery(sd, report) {
  const identity = await checkCard(sd);
  const catalog = await loadCatalog(fetchAsset);
  const items = selectArtwork({files: []}, catalog);
  if (!items.length) throw Error('The gallery has no images to copy.');
  const reserved = new Set(items.map(item => item.path.toLowerCase()));
  const destinations = new Map(), pending = [], renamed = [];
  for (const item of items) {
    const {path, exists} = await destination(sd, item, reserved);
    if (path !== item.path) renamed.push(item.file + ' → /' + path);
    // Identical images under different names can share a checksum-based
    // alternate. Keep both notices, but download and count the file once.
    const key = path.toLowerCase();
    if (destinations.has(key)) {
      if (destinations.get(key) !== item.sha256) throw Error('Conflicting artwork destination: /' + path);
      continue;
    }
    destinations.set(key, item.sha256);
    if (!exists) pending.push({...item, path});
  }

  // Download and check the entire payload before creating even one folder.
  const files = await loadArtwork(pending, {
    fetcher: fetchAsset,
    progress: (n, total) => report('Checking downloads… ' + n + ' of ' + total)
  });
  if (await checkCard(sd) !== identity) throw Error('The radio changed. Select the SD card again.');
  let added = 0;
  for (const {path} of pending) {
    report('Copying and verifying ' + (added + 1) + ' of ' + pending.length + '… /' + path);
    let created;
    try {
      // The creation callback makes BrowserFS reject files that appeared
      // after the check. Opening a writer can leave an empty file on failure.
      await writeVerified(sd, path, files.get(path), modified => { created = modified; });
      added++;
    } catch (error) {
      if (Number.isSafeInteger(created)) {
        try {
          const file = await sd.blob(path);
          if (file.size === 0 && file.lastModified === created) await sd.remove(path);
        } catch { /* The card may have disconnected. Preserve anything uncertain. */ }
      }
      throw Error('Stopped at /' + path + ' after adding ' + added + '. ' + error.message +
        ' Reconnect and try again. Verified images will be skipped.');
    }
  }
  return {total: catalog.length, added, existing: destinations.size - added, renamed};
}

const button = document.getElementById('add-all-radio');
const status = document.getElementById('radio-status');
const details = document.getElementById('radio-renamed');
const report = text => { status.textContent = text; };
if (isSecureContext && window.showDirectoryPicker && crypto.subtle) {
  button.hidden = false;
  report('Select the radio’s SD card to add all three collections. Existing files are kept. No firmware update is needed.');
  button.onclick = async () => {
    if (button.disabled) return;
    button.disabled = true;
    details.hidden = true;
    let handle;
    try {
      handle = await window.showDirectoryPicker({id: 'kse-sd', mode: 'readwrite'});
      report('Checking the SD card and existing images…');
      const {total, added, existing, renamed} = await copyGallery(new BrowserFS(handle), report);
      report('All ' + total + ' images verified. ' + added + ' added, ' + existing + ' already on the card. ' +
        (total > added + existing ? 'Shared images are stored once. ' : '') + 'You can eject the radio.');
      if (renamed.length) {
        details.querySelector('ul').replaceChildren(...renamed.map(name => {
          const li = document.createElement('li');
          li.textContent = name;
          return li;
        }));
        details.hidden = false;
      }
    } catch (error) {
      report(!handle && error.name === 'AbortError' ? 'Selection cancelled. Nothing was copied.' : error.message);
    } finally {
      button.disabled = false;
    }
  };
} else {
  report('Use desktop Chrome or Edge to add all images directly to the radio, or download the ZIP.');
}
