# KSE Image Gallery for the TX16S MK3

[Open the gallery](https://kylestacy2.github.io/KS-Installer/gallery/) · [Radio installer](https://kylestacy2.github.io/KS-Installer/)

Select an image to preview it on the 800 × 480 KSE Touch dashboard in Transparent mode. Try different model and wallpaper combinations using the selector below the screen. Splash screens also have an **At startup** view. The preview uses the electric dashboard layout with sample telemetry.

## Add all to radio

In desktop Chrome or Edge, connect the radio over USB and choose **Add all to radio**. Select the SD card root containing `RADIO` and `MODELS`. Leave the card connected until verification finishes. The gallery creates missing directories, skips identical images and writes shared wallpaper and startup files once. A different file with the same name stays in place. The gallery lists the new image’s alternate name after copying. If interrupted, reconnect and run **Add all to radio** again.

This action leaves firmware and appearance settings alone. When installing a firmware update, use **Choose images** to pick individual images or filter by collection and brand. **Add all** in the installer includes the same collections in the normal preview, backup and verification process. The installer can replace same-named files.

| Collection | Files to copy onto the radio |
| --- | --- |
| [Model images](model-images/) | Radio PNGs in `/IMAGES/`. In 1.0.17-dev, open **Tools → Model Image** and select a picture. Choose **All images** if it isn’t in the matches. |
| [Wallpapers](wallpapers/) | 800 × 480 backgrounds in `/IMAGES/Wallpapers/`. Choose **Appearance → Wallpaper & Startup** and apply the background. |
| [Startup screens](startup-screens/) | 800 × 480 splash screens in `/IMAGES/Wallpapers/`. Choose and apply the startup image on the same settings page. |

Use **Download PNG** on a card or preview page to save one image. Each collection has a ZIP. **Download all images** includes all three collections. Unzip a pack and merge its `IMAGES` folder into your SD card. The model pack fits aircraft within 800 × 480 while preserving proportions and transparency. Each preview page also offers the full-size original and a 192 × 114 thumbnail for the EdgeTX model picker.

For transparent tiles on the radio, set **Dashboard → Options → Dashboard theme** to **Transparent** and turn off shared theme matching. For a standard EdgeTX theme, save a copy of its current background and place your chosen wallpaper in the theme folder as `background_800x480.png`.

[KSE Touch guide](https://github.com/kylestacy2/KSE-Touch#appearance) · [EdgeTX theme files](https://github.com/EdgeTX/themes/blob/main/structure.md) · [EdgeTX model images](https://manual.edgetx.org/color-radios/radio-settings/storage)

## Sync artwork

Maintain the artwork in `../artwork/KSE Images` relative to the KS Installer checkout. Its `Model Images`, `Wallpapers` and `Splash` subfolders map to `gallery/model-images/`, `gallery/wallpapers/` and `gallery/startup-screens/`. From the KS Installer checkout, run `python3 gallery/sync_images.py`, then `python3 tools/build-site.py`. Commit the changes, including deletions, and push to `main` to publish the combined site. Sync preserves PNG bytes except for the optional `File` text field, which can expose a local project path. It removes catalog rows for deleted files. An empty collection clears that category. A missing master subfolder stops the sync.

The build preserves model PNGs and fits wallpaper and startup downloads to 800 × 480. The complete SD pack stores identical files with the same installation path once. Different images with the same installation path get an `alt-` prefix for the additional copy. To supply a display title or a short EdgeTX thumbnail filename, add a row to `catalog.csv`.

For a large model with a separately sharpened radio image, store that RGBA PNG in `gallery/radio-ready/<alias>-<sha256>.png`. Use the thumbnail alias and the full SHA-256 of the matching master in `gallery/model-images/`. The radio image must have the same dimensions as the automatic resize. The build copies it unchanged into the installer and both image packs. Changing the master restores automatic resizing until a new matching export is supplied.

## Preview locally

From the KS Installer checkout, install Pillow with `python3 -m pip install -r gallery/requirements.txt`, run `python3 tools/build-site.py`, then open `_site/gallery/index.html` in a browser. The artwork previews and downloads work offline. To use the installer too, serve `_site` on localhost; see the main README.

## Publish on GitHub Pages

The KS Installer repository owns hosting. In **Settings → Pages → Build and deployment**, select **GitHub Actions** as the source. Push to `main` or run **Actions → Publish KS Installer → Run workflow**. The workflow rebuilds the installer, gallery, per-image previews and ZIP packs from one repository.
