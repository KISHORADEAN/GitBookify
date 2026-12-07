#!/usr/bin/env python3
"""Render the existing Jinja UI and copy local assets for GitHub Pages."""

import argparse
import os
from pathlib import Path
import shutil

from jinja2 import Environment, FileSystemLoader, select_autoescape

ROOT = Path(__file__).resolve().parents[1]
TEMPLATE_DIR = ROOT / "app" / "templates"
STATIC_DIR = ROOT / "app" / "static"


def _reject_symlink_path(path: Path, output: Path) -> None:
    """Reject pre-existing output symlinks so writes stay inside the build tree."""
    current = output
    for part in path.relative_to(output).parts:
        current = current / part
        if current.is_symlink():
            raise ValueError(f"Build output cannot contain symbolic links: {current}")


def build_site(output: Path) -> Path:
    output = Path(output).expanduser()
    if not output.is_absolute():
        output = Path.cwd() / output
    output = Path(os.path.abspath(output))
    if output.is_symlink():
        raise ValueError("Build output cannot be a symbolic link.")
    output = output.resolve()
    if output == ROOT or output in ROOT.parents or (ROOT in output.parents and output != ROOT / 'site-build'):
        raise ValueError("Build output inside the repository must be the dedicated site-build directory.")

    environment = Environment(
        loader=FileSystemLoader(str(TEMPLATE_DIR)),
        autoescape=select_autoescape(['html', 'xml']),
    )
    environment.globals['url_for'] = lambda _endpoint, path: 'assets' + path
    html = environment.get_template('index.html').render(
        message=None,
        repository_url='',
        static_site=True,
    )
    output.mkdir(parents=True, exist_ok=True)
    _reject_symlink_path(output / 'index.html', output)
    (output / 'index.html').write_text(html, encoding='utf-8')
    _reject_symlink_path(output / '.nojekyll', output)
    (output / '.nojekyll').write_text('', encoding='utf-8')
    _reject_symlink_path(output / 'sitemap.xml', output)
    (output / 'sitemap.xml').write_text(
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'
        '<url><loc>https://kishoradean.github.io/GitBookify/</loc></url>'
        '</urlset>',
        encoding='utf-8',
    )

    for kind in ('css', 'js'):
        source = STATIC_DIR / kind
        destination = output / 'assets' / kind
        _reject_symlink_path(destination, output)
        destination.mkdir(parents=True, exist_ok=True)
        for file in source.rglob('*'):
            if not file.is_file() or file.name.endswith('.test.js'):
                continue
            relative = file.relative_to(source)
            target = destination / relative
            _reject_symlink_path(target, output)
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(file, target)
    return output


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=ROOT / 'site-build')
    args = parser.parse_args()
    destination = build_site(args.output)
    print(f'Pages site built at {destination}')


if __name__ == '__main__':
    main()
