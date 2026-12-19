"""Build and validate the installer and gallery as one GitHub Pages artifact."""
import importlib.util
import hashlib
import json
import re
import shutil
import sys
from html.parser import HTMLParser
from pathlib import Path, PurePosixPath
from tempfile import TemporaryDirectory
from urllib.parse import unquote, urlsplit
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
INSTALLER_ASSETS = {
    '.nojekyll', 'index.html', 'styles.css', 'site-nav.css', 'app.js', 'default.png', 'default-legacy.png',
    'core.js', 'distribution.js', 'fs.js', 'zip.js', 'backup-zip.js', 'demo.js', 'release.json', 'artwork.js', 'gallery-radio.js',
}
GALLERY_FOLDERS = {'wallpapers', 'model-images', 'startup-screens', 'preview', 'thumbnails', 'packs', 'tiles', 'radio'}
MODULE_IMPORT = re.compile(r"""(\b(?:from|import)\s*['"])([^'"]+)(?=['"])""")
PAGE_ASSET = re.compile(r"""(\b(?:src|href)=['"](?:\.\.?/)*[\w.-]+\.(?:js|css))(?=['"])""")


def version_assets(site):
    # Browsers do not propagate the entrypoint query to its imports. Give the
    # entire module graph one version, including shared dependencies.
    assets = sorted(p for p in site.rglob('*') if p.suffix in {'.js', '.css'})
    digest = hashlib.sha256()
    for path in assets:
        digest.update(path.relative_to(site).as_posix().encode() + b'\0')
        digest.update(hashlib.sha256(path.read_bytes()).digest())
    query = '?v=' + digest.hexdigest()[:16]
    for path in assets:
        if path.suffix == '.js':
            text = path.read_text(encoding='utf-8')
            path.write_text(MODULE_IMPORT.sub(r'\1\2' + query, text), encoding='utf-8')
    for path in site.rglob('*.html'):
        text = path.read_text(encoding='utf-8')
        path.write_text(PAGE_ASSET.sub(r'\1' + query, text), encoding='utf-8')


class Page(HTMLParser):
    def __init__(self, text):
        super().__init__()
        self.links = []
        self.ids = set()
        self.inline_scripts = False
        self.feed(text)

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if 'id' in attrs:
            assert attrs['id'] not in self.ids, f'Duplicate element id: {attrs["id"]}'
            self.ids.add(attrs['id'])
        if tag == 'script' and not attrs.get('src'):
            self.inline_scripts = True
        for attr in ('href', 'src'):
            if attrs.get(attr):
                self.links.append(attrs[attr])
        if tag == 'option' and attrs.get('value') and attrs['value'] not in {'model-images', 'wallpapers', 'startup-screens'}:
            self.links.append(attrs['value'])


def validate_site(site):
    site = site.resolve()
    assert {p.name for p in site.iterdir()} == INSTALLER_ASSETS | {'gallery'}, 'Unexpected publish root'
    files = [p for p in site.rglob('*') if p.is_file()]
    assert not any(p.is_symlink() for p in site.rglob('*')), 'Symlink in publish artifact'
    outlines = {
        'default.png': (8504, '82d6691e754350d3f63db1b21d0ffa9260447843e67aae8ae1626adf93d5ce25'),
        'default-legacy.png': (5963, 'f1a468a688d11c598778151352c0e8a3717016a747343913d06e616c48360868'),
    }
    for name, expected in outlines.items():
        data = (site / name).read_bytes()
        assert (len(data), hashlib.sha256(data).hexdigest()) == expected, name
    assert sum(p.stat().st_size for p in files) < 512 * 1024 * 1024, 'Unexpected publish size'
    pages = {}
    for path in files:
        relative = path.relative_to(site)
        if relative.parts[0] == 'gallery':
            assert path.suffix in {'.html', '.css', '.js', '.png', '.webp', '.zip', '.json'}, relative
            if path.suffix == '.json':
                assert relative.as_posix() == 'gallery/catalog.json', relative
            if len(relative.parts) > 2:
                assert relative.parts[1] in GALLERY_FOLDERS, relative
        if path.suffix in {'.html', '.css', '.js', '.json'}:
            text = path.read_text(encoding='utf-8')
            assert not re.search(r'(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]+|-----BEGIN .*PRIVATE KEY|/Users/|/Volumes/)', text), relative
            if path.suffix == '.html':
                pages[path] = Page(text)
                assert not pages[path].inline_scripts, f'Inline script in {relative}'
                assert 'Content-Security-Policy' in text, f'Missing CSP in {relative}'
            if path.suffix == '.js':
                for _, imported in MODULE_IMPORT.findall(text):
                    target = (path.parent / unquote(urlsplit(imported).path)).resolve()
                    assert imported.startswith('./') and target.is_relative_to(site), imported
                    assert target.suffix == '.js' and target.is_file(), imported
        if path.suffix == '.zip':
            assert relative.parts[:2] == ('gallery', 'packs'), 'Unexpected ZIP in publish artifact'
            with ZipFile(path) as archive:
                members = archive.namelist()
                assert len({n.casefold() for n in members}) == len(members), f'Duplicate SD paths in {relative}'
                for member in members:
                    parsed = PurePosixPath(member)
                    assert parsed.parts[0] == 'IMAGES' and '..' not in parsed.parts and parsed.suffix.lower() == '.png', member
                    assert not any(c in member for c in ':\\*?"<>|'), member
                assert archive.testzip() is None, f'Corrupt ZIP: {relative}'
    for path, page in pages.items():
        for link in page.links:
            parsed = urlsplit(link)
            if parsed.scheme or parsed.netloc:
                continue
            target = (path.parent / unquote(parsed.path)).resolve() if parsed.path else path
            assert target.is_relative_to(site), f'Link escapes site: {path}: {link}'
            if target.is_dir():
                target /= 'index.html'
            assert target.is_file(), f'Broken link: {path.relative_to(site)}: {link}'
            if parsed.fragment and target in pages:
                assert unquote(parsed.fragment) in pages[target].ids, f'Broken anchor: {link}'
    catalog = json.loads((site / 'gallery/catalog.json').read_text())
    assert catalog['schema'] == 1
    assert len({item['id'] for item in catalog['items']}) == len(catalog['items'])
    for item in catalog['items']:
        assert item['group'] in {'model-images', 'wallpapers', 'startup-screens'}
        assert item['id'] == item['group'] + '/' + item['file']
        assert '/' not in item['file'] and '\\' not in item['file'] and item['file'].lower().endswith('.png')
        asset = site / 'gallery' / item['id']
        if item['group'] == 'model-images':
            assert hashlib.sha256(asset.read_bytes()).hexdigest() == item['original']['sha256']
            assert asset.stat().st_size == item['original']['size']
            name = item['radioFile']
            assert len(name.encode()) <= 14 and Path(name).name == name
            assert item['path'] == 'IMAGES/' + name
            asset = site / 'gallery/radio' / name
        else:
            assert item['path'] == 'IMAGES/Wallpapers/' + item['file']
        assert 0 < item['width'] <= 800 and 0 < item['height'] <= 480
        assert asset.is_file() and asset.stat().st_size == item['size']
        assert hashlib.sha256(asset.read_bytes()).hexdigest() == item['sha256']
        assert (site / 'gallery/tiles' / Path(item['id']).with_suffix('.webp')).is_file()
    manifest = json.loads((site / 'release.json').read_text())
    assert manifest['board'] == 'tx16smk3' and manifest['firmwareWriteEnabled'] is True
    assert manifest['zip']['name'] == 'EdgeTXKSE.zip'
    assert re.fullmatch('[0-9a-f]{64}', manifest['zip']['sha256'])
    assert manifest['releaseURL'] == 'https://github.com/kylestacy2/KSE-Touch/releases/tag/' + manifest['id']
    # Closed beta: release files come only from the private KSE-Touch release.
    # Never publish an install bundle or a download pointer on Pages.
    assert 'download' not in manifest, 'release.json must not offer a public download'
    print(f'Validated {len(files)} published files and {len(pages)} pages; all local links and image ZIPs checked.')


def main():
    spec = importlib.util.spec_from_file_location('build_gallery', ROOT / 'gallery/build_gallery.py')
    gallery = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(gallery)
    with TemporaryDirectory(dir=ROOT) as temporary:
        staged = Path(temporary) / 'site'
        staged.mkdir()
        for name in INSTALLER_ASSETS:
            shutil.copyfile(ROOT / name, staged / name)
        gallery.main(destination=staged / 'gallery')
        version_assets(staged)
        validate_site(staged)
        destination = ROOT / '_site'
        if destination.exists():
            shutil.rmtree(destination)
        staged.rename(destination)
    print(f'Built installer and gallery: {destination}')


if __name__ == '__main__':
    main()
