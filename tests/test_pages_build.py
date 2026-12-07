import sys
import subprocess
import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

from scripts.build_pages import build_site


ROOT = Path(__file__).resolve().parents[1]


class PagesBuildTests(unittest.TestCase):
    def test_build_rejects_symlinked_output_without_writing_to_target(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            target = root / 'existing'
            target.mkdir()
            sentinel = target / 'keep.txt'
            sentinel.write_text('user data', encoding='utf-8')
            output = root / 'site'
            output.symlink_to(target, target_is_directory=True)
            with self.assertRaisesRegex(ValueError, 'symbolic link'):
                build_site(output)
            self.assertEqual(sentinel.read_text(encoding='utf-8'), 'user data')
            self.assertFalse((target / 'index.html').exists())

    def test_build_rejects_symlinked_asset_directory_without_writing_outside_output(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            output = root / 'site'
            outside = root / 'outside'
            outside.mkdir()
            sentinel = outside / 'site.js'
            sentinel.write_text('user data', encoding='utf-8')
            (output / 'assets').mkdir(parents=True)
            (output / 'assets' / 'js').symlink_to(outside, target_is_directory=True)

            with self.assertRaisesRegex(ValueError, 'symbolic links'):
                build_site(output)

            self.assertEqual(sentinel.read_text(encoding='utf-8'), 'user data')

    def test_build_rejects_symlinked_sitemap_without_writing_outside_output(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            output = root / 'site'
            outside = root / 'outside'
            outside.mkdir()
            sentinel = outside / 'sitemap.xml'
            sentinel.write_text('user data', encoding='utf-8')
            output.mkdir()
            (output / 'sitemap.xml').symlink_to(sentinel)

            with self.assertRaisesRegex(ValueError, 'symbolic links'):
                build_site(output)

            self.assertEqual(sentinel.read_text(encoding='utf-8'), 'user data')

    def test_build_emits_static_page_and_all_local_runtime_assets(self):
        with tempfile.TemporaryDirectory() as temporary:
            output = Path(temporary) / 'site'
            result = subprocess.run(
                [sys.executable, str(ROOT / 'scripts' / 'build_pages.py'), '--output', str(output)],
                cwd=ROOT,
                text=True,
                capture_output=True,
                check=False,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            html = (output / 'index.html').read_text(encoding='utf-8')
            self.assertIn('assets/css/site.css', html)
            self.assertIn('assets/js/site.js', html)
            self.assertNotIn('/static/', html)
            self.assertNotIn('action="/convert"', html)
            self.assertTrue((output / 'assets' / 'js' / 'converter.js').is_file())
            self.assertTrue((output / 'assets' / 'js' / 'site.js').is_file())
            self.assertTrue((output / 'assets' / 'css' / 'site.css').is_file())
            self.assertTrue((output / '.nojekyll').is_file())
            sitemap = ET.parse(output / 'sitemap.xml').getroot()
            namespace = {'sm': 'http://www.sitemaps.org/schemas/sitemap/0.9'}
            location = sitemap.find('sm:url/sm:loc', namespace)
            self.assertIsNotNone(location)
            assert location is not None
            self.assertEqual(location.text, 'https://kishoradean.github.io/GitBookify/')


if __name__ == '__main__':
    unittest.main()
