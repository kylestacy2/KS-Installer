# KS Installer

[Open the radio installer](https://kylestacy2.github.io/KS-Installer/) · [Browse the artwork gallery](https://kylestacy2.github.io/KS-Installer/gallery/)

**Just adding images?** Open **Wallpapers & images** in desktop Chrome or Edge, choose **Add all to radio** and select the root of the radio’s SD card. This copies and verifies all three collections without a release ZIP or firmware update. It creates missing folders, skips identical files and keeps a separate copy when a name is already taken. The gallery lists any alternate filenames.

KSE Touch is a closed beta. Download `EdgeTXKSE.zip` from the private KSE-Touch release named on the installer page (beta access required), then choose it in step 01 on a TX16S MK3 or MK3 MAX from a supported desktop browser. The installer never offers release files itself. It accepts **every KSE Touch version**: the release in `release.json` is matched exactly (whole-ZIP SHA-256 and every file), and any other `EdgeTXKSE.zip` is checked against the `SHA256SUMS.txt` inside it, the same list `release.json` is built from (every SD file, the RF2 settings defaults and the firmware). Such a package may not write models, radio settings or RF preferences, its firmware must carry a KSE Touch `2.12.1-KS…` tag, and the UF2 must keep the bootloader. The page labels it "checked against its own checksums", since that proves the download is complete and unchanged but not who built it.

**Upgrading from 1.0.3-dev?** Use the complete **EdgeTXKSE.zip** from the [1.0.22-dev beta release](https://github.com/kylestacy2/KSE-Touch/releases/tag/v1.0.22-dev) in step 01. You can go directly to this version. Back up first and finish the reconnect check in step 05. The package includes the firmware, RF Setup, dashboard, **Tools → Model Image** and its helper, Flight Modifier, KSE Alloy and KSE Alloy Light with their wallpapers. The optional image gallery is separate. See the [upgrade guide](https://github.com/kylestacy2/KSE-Touch/blob/v1.0.22-dev/docs/Upgrading-from-1.0.3-dev.md) for the steps and main changes.

KS Installer keeps your existing pictures, including `/IMAGES/default.png`. If that file is missing, the installer supplies the M7R helicopter outline. If your version differs, it keeps your default active and adds the outline under a separate filename. The widget fallback and theme files are filled in only when missing. Older firmware keeps its own lookup rules.

1. Open **Choose images** before or after loading your release ZIP. Filter by collection or model brand, then search by name, color or filename. Check individual pictures or use **Add … shown** to add just the matches. **Selected** shows your choices across all collections. Uncheck anything you want to leave out. **Add all** on the installer page selects the entire library. You can also continue without extra images.
2. After the ZIP passes verification, select the SD card and EDGETX_UF2 drive from the same radio in bootloader mode. **Check radio & preview changes** downloads and verifies the selected PNGs. Pictures labeled **Included in ZIP** are included automatically. KS Installer checks those PNGs directly from the release ZIP and downloads the others up to four at a time. A wallpaper and startup screen sharing the same file copy once. Review alternate filenames before backup. Changing the selection requires a new check.
3. Save a backup (recommended) or confirm **Skip backup**, then choose **Install update**. KS Installer copies your choices to the SD card and verifies the files before transferring firmware. Follow the reconnect instructions for final verification.
4. On the radio, open **Tools → Model Image** (1.0.17-dev or later) or **Appearance → Wallpaper & Startup** to use the new images.

The activity log shows how long the installer spends identifying the radio, listing SD files, checking firmware and verifying SD files. During each check it reuses the file handles from that directory listing and reads up to four small files at a time. Each new check opens files again. Large file contents and all writes are processed one at a time.

Confirming **Skip backup** uses the preview already in this tab. It does not read either drive or create recovery files. **Install update** rechecks the selected drives, SD file list, program and settings checksums, and current firmware before writing. If you reselect either drive after skipping, preview the changes again.

When a model picture, wallpaper or startup screen has the same filename as a different image on the card, Step 03 shows the original name and the separate name the installer will use. Look under **All images** in Model Image for a picture saved under a new name. Matching copies are verified and reused, including when you skip backup. Backups still allow restoration of SD changes before firmware transfer. If an older backup was prepared to overwrite pictures, keep that backup and check the card again with a new backup folder. You can still verify or restore an installation that has already written its SD files, subject to the normal recovery checks.

After installation, use **Appearance → Wallpaper & Startup** on the radio to apply a wallpaper or startup screen. Starting with 1.0.15-dev, Electric and Nitro dashboards and flight recaps first look for a PNG or BMP in `/IMAGES/` matching the displayed aircraft name, then try the gallery’s short filename. If neither matches, they use the default picture. The picture saved in model settings stays unchanged. Fixed Wing and OMPHOBBY still support the model image picker. The gallery preserves original downloads on the preview pages and resizes oversized PNGs for the radio.

If **Tools → Model Image** has an unfinished save, the installer and the gallery’s **Add all to radio** check the names of the files they would change, including any missing image the radio expects to restore. A conflict stops the copy before writing and lists the affected paths. Leave `/SCRIPTS/IMGR/pending.txt` and the images in place. Finish recovery on the radio or deselect the listed images in KS Installer and check the radio again. Unrelated images and files that already match can stay selected.

The gallery also offers individual PNGs, model thumbnails and ZIP packs. You can preview a model against a wallpaper on the dashboard, or preview a startup image by itself.

## Recovering an interrupted installation

Keep the entire backup folder, including the original files, ZIP, `installation.json` and `installation-plan.json` when present. The installer verifies the full plan once, then saves and checks a small progress record before each SD change. To reopen a backed-up installation, choose the **same original release ZIP** even if the website now lists a newer release. Select the original radio drives and backup folder. The backup ZIP alone is a snapshot of the original radio and does not track later changes.

After an interrupted first install, the next scan might flag an empty settings or artwork file. Keep a copy and restore a known-good original if you have one. If this was a brand-new installation with no previous file at that path, move just the empty file off the SD card and scan again. Never remove personal settings or recovery copies to force an update.

## If the firmware copy reports an error

Keep the installer tab open, especially after **Skip backup**. The activity report identifies the failed operation. A browser byte count alone cannot confirm what the bootloader programmed.

1. Leave USB connected while the radio is writing. Once writing finishes or the radio is idle, eject both drives, unplug USB and power off. Restart in bootloader mode, reconnect USB, select both drives again and run step 05.
2. If verification passes, the update is complete. If the SD files pass and the firmware exactly matches the original, step 04 offers **Download UF2 for manual recovery**. Use Finder or File Explorer to copy that file once to the same radio’s **EDGETX_UF2** drive. Wait for **Writing complete**, then repeat the restart and step 05.
3. If the firmware matches neither version, the bootloader differs, or verification cannot finish, stop and save the activity report. Do not repeat the installation or restore only the SD files. Verify the firmware and check the radio on the bench before flying.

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
