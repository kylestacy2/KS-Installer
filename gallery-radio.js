import {loadCatalog, loadArtwork, selectArtwork, alternatePaths} from './artwork.js';
import {BrowserFS} from './fs.js';
import {readRadioSettings, writeVerified, checkModelImageWrites} from './core.js';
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

// Match the radio's case-insensitive names even on case-sensitive hosts.
// Only visit the image folders and the location of the recovery record.
async function galleryIndex(sd) {
  const folders = new Set(['images', 'images/wallpapers', 'scripts', 'scripts/imgr']);
  const names = new Map();
  async function visit(dir, prefix = '') {
    for await (const [name, entry] of dir.entries()) {
      const path = prefix + name, key = path.toLowerCase();
      if (!folders.has(key) && key !== 'scripts/imgr/pending.txt' &&
          !/^images\/(?:wallpapers\/)?[^/]+\.png$/.test(key)) continue;
      if (names.has(key) || folders.has(key) !== (entry.kind === 'directory')) {
        throw Error('Ambiguous file or folder on the card at /' + path + '. Check the SD card and retry.');
      }
      names.set(key, path);
      if (folders.has(key)) await visit(entry, path + '/');
    }
  }
  await visit(sd.handle);
  return names;
}

function cardPath(names, path) {
  return path.split('/').reduce((dir, name) => {
    const child = dir ? dir + '/' + name : name;
    return names.get(child.toLowerCase()) ?? child;
  }, '');
}

// Never overwrite a personal image, including one using an alternate name.
async function destination(sd, item, reserved, destinations, names) {
  let free;
  for (const candidate of [item.path, ...alternatePaths(item)]) {
    const key = candidate.toLowerCase();
    if (candidate !== item.path && reserved.has(key)) continue;
    if (destinations.has(key) && destinations.get(key) !== item.sha256) continue;
    if (!names.has(key)) {
      // Prefer the intended name. On a conflict, reuse a verified previous
      // copy even if a lower-numbered alternate has since become available.
      if (candidate === item.path || destinations.has(key)) return {path: cardPath(names, candidate), exists: false};
      free ??= candidate;
      continue;
    }
    const path = names.get(key);
    const file = await sd.blob(path);
    if (file.size === item.size && await sha256(await file.arrayBuffer()) === item.sha256) {
      return {path, exists: true};
    }
  }
  if (free) return {path: cardPath(names, free), exists: false};
  throw Error('No free alternate name for /' + item.path + '. Existing images were kept.');
}

async function copyGallery(sd, report) {
  const identity = await checkCard(sd);
  const catalog = await loadCatalog(fetchAsset);
  const items = selectArtwork({files: []}, catalog);
  if (!items.length) throw Error('The gallery has no images to copy.');
  const reserved = new Set(items.map(item => item.path.toLowerCase()));
  const names = await galleryIndex(sd);
  const destinations = new Map(), pending = [], kept = [], renamed = [];
  for (const item of items) {
    const {path, exists} = await destination(sd, item, reserved, destinations, names);
    const key = path.toLowerCase();
    const mapping = item.file + ' → /' + path;
    if (key !== item.path.toLowerCase()) kept.push('Kept /' + names.get(item.path.toLowerCase()) + '. ' + mapping);
    else if (path.split('/').at(-1) !== item.file) renamed.push(mapping);
    // Identical images under different names can share a checksum-based
    // alternate. Keep both notices, but download and count the file once.
    if (destinations.has(key)) continue;
    destinations.set(key, item.sha256);
    if (!exists) pending.push({...item, path});
  }

  // Download and check the entire payload before creating even one folder.
  await checkModelImageWrites(sd, pending, [...names.values()]);
  const files = await loadArtwork(pending, {
    fetcher: fetchAsset,
    progress: (n, total) => report('Checking downloads… ' + n + ' of ' + total)
  });
  if (await checkCard(sd) !== identity) throw Error('The radio changed. Select the SD card again.');
  const refreshed = await galleryIndex(sd);
  for (const key of destinations.keys()) {
    if (refreshed.has(key) !== names.has(key) || cardPath(refreshed, key) !== cardPath(names, key)) {
      throw Error('Images changed on the card at /' + cardPath(refreshed, key) + '. Run Add all again.');
    }
  }
  await checkModelImageWrites(sd, pending, [...refreshed.values()]);
  let added = 0;
  for (const {path} of pending) {
    report('Copying and verifying ' + (added + 1) + ' of ' + pending.length + '… /' + path);
    let cleanup;
    try {
      // The creation callback makes BrowserFS reject files that appeared
      // after the check. Opening a writer can leave an empty file on failure.
      await writeVerified(sd, path, files.get(path), (_, removeIfEmpty) => { cleanup = removeIfEmpty; });
      added++;
    } catch (error) {
      // BrowserFS checks handle identity as well as size and timestamp.
      try { await cleanup?.(); } catch { /* Leave uncertain entries alone. */ }
      throw Error('Stopped at /' + path + ' after adding ' + added + '. ' + error.message +
        ' Reconnect and try again. Verified images will be skipped.');
    }
  }
  return {total: catalog.length, added, existing: destinations.size - added, renamed: kept.concat(renamed)};
}

const button = document.getElementById('add-all-radio');
const status = document.getElementById('radio-status');
const details = document.getElementById('radio-renamed');
const report = text => { status.textContent = text; };
if (isSecureContext && window.showDirectoryPicker && crypto.subtle) {
  button.hidden = false;
  report('Select the radio’s SD card to add all three collections. Existing images stay in place. If a name is taken, the new image gets a different name.');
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
        (total > added + existing ? 'Shared images are stored once. ' : '') + 'Existing images kept. You can eject the radio.');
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
