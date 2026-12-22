import importlib.util
import json
import hashlib
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile

from PIL import Image
from PIL.PngImagePlugin import PngInfo

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'gallery'))
import build_gallery as gallery
import sync_images as sync


class GalleryTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name) / 'gallery'
        self.root.mkdir()
        for name in ('gallery.html', 'detail.html', 'gallery.css', 'gallery.js', 'preview.js'):
            shutil.copyfile(ROOT / 'gallery' / name, self.root / name)
        (self.root / 'catalog.csv').write_text('path,title,radio_name\n')
        for folder, *_ in gallery.COLLECTIONS:
            (self.root / folder).mkdir()
        self.master = Path(self.temporary.name) / 'KSE Images'
        for folder in sync.FOLDERS:
            (self.master / folder).mkdir(parents=True)
        self.patch = patch.object(gallery, 'ROOT', self.root)
        self.patch.start()
        self.addCleanup(self.patch.stop)
        self.sync_patch = patch.object(sync, 'ROOT', self.root)
        self.sync_patch.start()
        self.addCleanup(self.sync_patch.stop)

    def image(self, path, size=(800, 480), color=(20, 80, 180, 130)):
        Image.new('RGBA', size, color).save(path)
        return path.read_bytes()

    def test_sync_keeps_original_bytes_and_mirrors_deletions(self):
        original = self.image(self.master / 'Model Images/Aircraft #1.png', (1600, 900))
        self.image(self.root / 'model-images/Removed.png')
        (self.root / 'catalog.csv').write_text('path,title,radio_name\nmodel-images/Removed.png,Old,old\nmodel-images/Aircraft #1.png,Kept,kept\n')
        sync.main(self.master)
        self.assertEqual((self.root / 'model-images/Aircraft #1.png').read_bytes(), original)
        self.assertFalse((self.root / 'model-images/Removed.png').exists())
        self.assertNotIn('Removed.png', (self.root / 'catalog.csv').read_text())
        self.assertIn('Aircraft #1.png', (self.root / 'catalog.csv').read_text())
        (self.master / 'Model Images/Aircraft #1.png').unlink()
        sync.main(self.master)
        self.assertEqual(gallery.png_files(self.root / 'model-images'), [])

    def test_sync_removes_private_render_path_but_preserves_other_chunks(self):
        source = self.master / 'Model Images/Render.png'
        metadata = PngInfo()
        metadata.add_text('Author', 'Studio')
        image = Image.new('RGBA', (64, 48), (22, 33, 88, 99))
        image.save(source, pnginfo=metadata)
        expected = source.read_bytes()
        metadata.add_text('File', '/Users/artist/private.blend', zip=True)
        image.save(source, pnginfo=metadata)
        sync.main(self.master)
        self.assertEqual((self.root / 'model-images/Render.png').read_bytes(), expected)
        self.assertNotEqual(source.read_bytes(), expected)

    def test_missing_master_folder_stops_before_changing_any_collection(self):
        original = self.image(self.root / 'model-images/Keep.png')
        self.image(self.master / 'Model Images/New.png')
        (self.master / 'Splash').rmdir()
        with self.assertRaisesRegex(SystemExit, 'Missing master folder'):
            sync.main(self.master)
        self.assertEqual((self.root / 'model-images/Keep.png').read_bytes(), original)
        self.assertFalse((self.root / 'model-images/New.png').exists())

    def test_radio_export_matches_master_and_is_used_in_both_packs(self):
        source = self.root / 'model-images/Gold.png'
        master = self.image(source, (1200, 600))
        digest = hashlib.sha256(master).hexdigest()
        export = self.root / 'radio-ready' / f'gold-{digest}.png'
        export.parent.mkdir()
        ready = self.image(export, (800, 400), (120, 140, 240, 130))
        gallery.main()
        out = self.root / '_site'
        self.assertEqual((out / 'model-images/Gold.png').read_bytes(), master)
        self.assertEqual((out / 'radio/Gold.png').read_bytes(), ready)
        item, = json.loads((out / 'catalog.json').read_text())['items']
        self.assertEqual(item['sha256'], hashlib.sha256(ready).hexdigest())
        self.assertEqual(item['original']['sha256'], digest)
        for name in ('model-images', 'complete'):
            with ZipFile(out / f'packs/{name}.zip') as archive:
                self.assertEqual(archive.read('IMAGES/Gold.png'), ready)

        self.image(export, (800, 480))
        with self.assertRaisesRegex(ValueError, 'Invalid radio export'):
            gallery.main()
        # Replacing the master must never select the previous radio export.
        self.image(source, (1200, 600), (60, 40, 170, 255))
        gallery.main()
        with Image.open(out / 'radio/Gold.png') as radio:
            self.assertEqual(radio.size, (800, 400))
            self.assertEqual(radio.getpixel((0, 0)), (60, 40, 170, 255))

    def test_build_preserves_models_and_sizes_backgrounds_and_downloads(self):
        original = self.image(self.root / 'model-images/Nimbus Blue:Purple.png', (1200, 700))
        self.image(self.root / 'wallpapers/Color #1.png', (1600, 900))
        self.image(self.root / 'startup-screens/Startup.png')
        gallery.main()
        out = self.root / '_site'
        self.assertEqual((out / 'model-images/Nimbus Blue-Purple.png').read_bytes(), original)
        with Image.open(out / 'wallpapers/Color #1.png') as image:
            self.assertEqual(image.size, (800, 480))
            self.assertEqual(image.mode, 'RGBA')
        with Image.open(next((out / 'thumbnails').glob('*.png'))) as image:
            self.assertEqual(image.size, (192, 114))
        with ZipFile(out / 'packs/model-images.zip') as archive:
            name = archive.namelist()[0]
            self.assertLessEqual(len(Path(name).name.encode()), 14)
            self.assertEqual(archive.read(name), (out / 'radio' / Path(name).name).read_bytes())
            self.assertNotEqual(archive.read(name), original)
        index = (out / 'index.html').read_text()
        self.assertIn('src="tiles/model-images/Nimbus%20Blue-Purple.webp"', index)
        self.assertIn('href="radio/' + Path(name).name + '" download', index)
        detail = (out / 'preview/model-images/Nimbus Blue-Purple.html').read_text()
        self.assertIn('../../../site-nav.css', detail)
        self.assertIn('src="../../preview.js"', detail)
        self.assertIn('Color%20%231.png', detail)
        self.assertNotIn('<script>', detail)
        catalog = json.loads((out / 'catalog.json').read_text())
        self.assertEqual(catalog['schema'], 1)
        self.assertEqual(len(catalog['items']), 3)
        for item in catalog['items']:
            image_path = out / item['id']
            if item['group'] == 'model-images':
                self.assertEqual(item['brand'], 'XLPower')
                self.assertEqual(item['original'], {'width': 1200, 'height': 700, 'size': len(original),
                                                    'sha256': hashlib.sha256(original).hexdigest()})
                image_path = out / 'radio' / item['radioFile']
            self.assertEqual(item['sha256'], hashlib.sha256(image_path.read_bytes()).hexdigest())
            self.assertEqual(item['size'], image_path.stat().st_size)
            with Image.open(image_path) as image:
                self.assertEqual((item['width'], item['height']), image.size)
            with Image.open(out / 'tiles' / Path(item['id']).with_suffix('.webp')) as tile:
                self.assertLessEqual(tile.width, 320)
                self.assertLessEqual(tile.height, 192)
        self.assertEqual(catalog['items'][1]['path'], name)

    def test_model_brands_include_legacy_names_and_avoid_partial_matches(self):
        for name, expected in [
            ('OMP M2 V3 Sport', 'OMPHOBBY'), ('OMPHOBBY M1', 'OMPHOBBY'),
            ('Competizione', 'SAB'), ('Tron 5.5', 'Tron'), ('Elite 700', 'Tron'),
            ('Whiplash 730E', 'Miniature Aircraft'), ('Stratos 200', 'XLPower'),
            ('SABre', 'Other'), ('Edge 540', 'Other'),
        ]:
            with self.subTest(name=name):
                self.assertEqual(gallery.model_brand(name), expected)

    def test_radio_png_bounds_and_alpha_preserve_originals(self):
        for w in (2047, 2048, 2170):
            self.image(self.root / f'model-images/Long name {w}.png', (w, 725))
        gallery.main()
        site = self.root / '_site'
        with ZipFile(site / 'packs/complete.zip') as archive:
            for item in json.loads((site / 'catalog.json').read_text())['items']:
                radio = site / 'radio' / item['radioFile']
                self.assertEqual(archive.read(item['path']), radio.read_bytes())
                self.assertLessEqual(len(radio.name.encode()), 14)
                with Image.open(radio) as image, Image.open(site / item['id']) as original:
                    self.assertEqual(original.width, int(Path(item['file']).stem.split()[-1]))
                    self.assertEqual(image.width, 800)
                    self.assertEqual(image.getpixel((10, 10))[3], 130)
                    self.assertEqual((item['width'], item['height']), image.size)
                self.assertEqual(item['sha256'], hashlib.sha256(radio.read_bytes()).hexdigest())

    def test_radio_png_fits_both_axes_without_upscaling_or_reencoding_small_files(self):
        sizes = [(800, 480), (480, 272), (1666, 944), (1199, 362), (360, 740)]
        for w, h in sizes:
            self.image(self.root / f'model-images/plane{w}.png', (w, h))
        gallery.main()
        site = self.root / '_site'
        for item in json.loads((site / 'catalog.json').read_text())['items']:
            w, h = item['original']['width'], item['original']['height']
            radio = site / 'radio' / item['radioFile']
            with Image.open(radio) as image:
                self.assertLessEqual(image.width, 800)
                self.assertLessEqual(image.height, 480)
                self.assertAlmostEqual(image.width * h, image.height * w, delta=max(w, h))
                self.assertEqual(image.getpixel((10, 10))[3], 130)
                if w <= 800 and h <= 480:
                    self.assertEqual(image.size, (w, h))
                    self.assertEqual(radio.read_bytes(), (site / item['id']).read_bytes())
                else:
                    self.assertTrue(image.width == 800 or image.height == 480)

    def test_radio_alias_collision_stops_build(self):
        self.image(self.root / 'model-images/Some long name.png')
        self.image(self.root / 'model-images/DUP.png')
        (self.root / 'catalog.csv').write_text('path,title,radio_name\nmodel-images/Some long name.png,Name,dup\nmodel-images/DUP.png,Dup,short\n')
        with self.assertRaisesRegex(ValueError, 'Duplicate radio filename'):
            gallery.main()

    def test_combined_pack_deduplicates_same_content_and_retains_different_collisions(self):
        self.image(self.root / 'wallpapers/Same.png')
        self.image(self.root / 'startup-screens/Same.png')
        self.image(self.root / 'wallpapers/Different.png')
        self.image(self.root / 'startup-screens/Different.png', color=(200, 50, 10, 255))
        gallery.main()
        with ZipFile(self.root / '_site/packs/complete.zip') as archive:
            self.assertEqual(len(archive.namelist()), 3)
            self.assertIn('IMAGES/Wallpapers/alt-Different.png', archive.namelist())

    def test_empty_gallery_builds_without_broken_default_image_urls(self):
        gallery.main()
        out = self.root / '_site'
        self.assertTrue((out / 'cover.webp').is_file())
        self.assertIn('Browse 0 wallpapers', (out / 'index.html').read_text())
        self.assertEqual(json.loads((out / 'catalog.json').read_text())['items'], [])
        with ZipFile(out / 'packs/complete.zip') as archive:
            self.assertEqual(archive.namelist(), [])

    def test_failed_build_leaves_previous_output_intact(self):
        gallery.main()
        before = (self.root / '_site/index.html').read_bytes()
        (self.root / 'wallpapers/Invalid.png').write_bytes(b'not an image')
        with self.assertRaises(Exception):
            gallery.main()
        self.assertEqual((self.root / '_site/index.html').read_bytes(), before)


if __name__ == '__main__':
    unittest.main()
