# KS Installer

[Open the radio installer](https://kylestacy2.github.io/KS-Installer/) · [Browse the artwork gallery](https://kylestacy2.github.io/KS-Installer/gallery/)

**Just adding images?** Open **Wallpapers & images** in desktop Chrome or Edge, choose **Add all to radio** and select the root of the radio’s SD card. This copies and verifies all three collections without a release ZIP or firmware update. It creates missing folders, skips identical files and keeps a separate copy when a name is already taken. The gallery lists any alternate filenames.

KSE Touch is a closed beta. Download `EdgeTXKSE.zip` from the private KSE-Touch release named on the installer page (beta access required), then choose it in step 01 on a TX16S MK3 or MK3 MAX from a supported desktop browser. The installer never offers release files itself. It accepts **every KSE Touch version**: the release in `release.json` is matched exactly (whole-ZIP SHA-256 and every file), and any other `EdgeTXKSE.zip` is checked against the `SHA256SUMS.txt` inside it, the same list `release.json` is built from (every SD file, the RF2 settings defaults and the firmware). Such a package may not write models, radio settings or RF preferences, its firmware must carry a KSE Touch `2.12.1-KS…` tag, and the UF2 must keep the bootloader. The page labels it "checked against its own checksums", since that proves the download is complete and unchanged but not who built it.

1. In **Make it yours**, choose **Add all** before or after loading the release ZIP. This clears filters and shows every model image, wallpaper and startup screen checked. Uncheck any you want to leave out, or skip artwork entirely. The installer verifies your ZIP before you can select radio drives.
2. In bootloader mode, select the SD card and EDGETX_UF2 drive from the same radio and preview the changes.
3. Save a backup (recommended) or confirm **Skip backup**, then choose **Install update**. The installer verifies the SD files before transferring firmware. Follow the reconnect instructions for final verification.

Confirming **Skip backup** uses the preview already in this tab. It does not read either drive or create recovery files. **Install update** rechecks the selected drives, SD file list, program and settings checksums, and current firmware before writing. If you reselect either drive after skipping, preview the changes again.

Selected artwork with the same filename replaces the SD copy. The backup includes those originals so the installer can restore them if an SD write fails before the firmware transfer. If you skip the backup, restoration is unavailable. If you resume a saved installation, its selected images must still match the gallery checksums recorded in the backup.

After installation, use **Appearance → Wallpaper & Startup** on the radio to apply a wallpaper or startup screen. For automatic model images, use a PNG in `/IMAGES/` whose filename matches the aircraft name.

The gallery also offers individual PNGs, model thumbnails and ZIP packs. You can preview a model against a wallpaper on the dashboard, or preview a startup image by itself.

## Local build

```sh
python3 -m pip install -r gallery/requirements.txt
python3 -m unittest discover -s tests -p 'test_*.py'
npm test
python3 tools/build-site.py
python3 -m http.server 8790 --directory _site
```

Open `http://localhost:8790/` to test the installer and gallery. The build verifies local links, gallery checksums and ZIP packs, and fails if `release.json` offers a public download. GitHub Actions publishes the generated site on pushes to `main`.

To update artwork from the master PNG collections, run `python3 gallery/sync_images.py` before building. See the [gallery guide](gallery/README.md).
