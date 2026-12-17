import importlib.util
import re
import shutil
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('build_site', ROOT / 'tools/build-site.py')
build = importlib.util.module_from_spec(spec)
spec.loader.exec_module(build)


class AssetVersionTests(unittest.TestCase):
    def staged_version(self, change_core=False):
        with TemporaryDirectory() as directory:
            site = Path(directory)
            (site / 'gallery').mkdir()
            for name in build.INSTALLER_ASSETS:
                if name.endswith(('.js', '.css', '.html')):
                    shutil.copyfile(ROOT / name, site / name)
            shutil.copyfile(ROOT / 'gallery/gallery.html', site / 'gallery/index.html')
            if change_core:
                with (site / 'core.js').open('a') as stream:
                    stream.write('\n// new dependency version\n')
            build.version_assets(site)
            index = (site / 'index.html').read_text()
            version = re.search(r'app\.js(\?v=[a-f0-9]{16})"', index).group(1)
            self.assertIn('../gallery-radio.js' + version, (site / 'gallery/index.html').read_text())
            for script in site.glob('*.js'):
                for dependency in re.findall(r"""from\s*['"](\./[^'"]+)['"]""", script.read_text()):
                    self.assertTrue(dependency.endswith(version), dependency)
            return version

    def test_dependency_change_invalidates_both_pages_and_all_imports(self):
        version = self.staged_version()
        self.assertEqual(version, self.staged_version())
        self.assertNotEqual(version, self.staged_version(change_core=True))
