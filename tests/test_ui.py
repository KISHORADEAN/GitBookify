"""UI contract tests for the server-rendered GitBookify page."""

import unittest
from pathlib import Path

from jinja2 import Environment, FileSystemLoader


TEMPLATE_DIR = Path(__file__).resolve().parents[1] / "app" / "templates"


class HomepageTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        environment = Environment(loader=FileSystemLoader(TEMPLATE_DIR))
        environment.globals["url_for"] = lambda endpoint, path: "/static" + path
        cls.template = environment.get_template("index.html")

    def test_keeps_conversion_form_contract_and_preserves_input(self):
        html = self.template.render(message=None, repository_url="https://github.com/example/repo")
        self.assertIn('action="/convert"', html)
        self.assertIn('method="post"', html)
        self.assertIn('name="repository_url"', html)
        self.assertIn('value="https://github.com/example/repo"', html)

    def test_static_page_has_no_backend_route_dependency(self):
        html = self.template.render(message=None, repository_url="", static_site=True)
        self.assertIn('action=""', html)
        self.assertIn('method="get"', html)
        self.assertIn('type="module"', html)
        self.assertIn('href="./"', html)
        self.assertNotIn('action="/convert"', html)

    def test_homepage_has_search_metadata_and_canonical_url(self):
        for context in ({}, {"static_site": True}):
            html = self.template.render(message=None, repository_url="", **context)
            self.assertIn('<title>GitBookify — Convert GitHub Markdown to EPUB</title>', html)
            self.assertIn('name="description"', html)
            self.assertIn('Turn Markdown documentation from public GitHub repositories into downloadable EPUB 3 books.', html)
            self.assertIn('rel="canonical" href="https://kishoradean.github.io/GitBookify/"', html)
            self.assertIn('property="og:title"', html)

    def test_homepage_has_live_feedback_region(self):
        html = self.template.render(message=None, repository_url="")
        self.assertIn('id="form-status"', html)
        self.assertIn('aria-live="polite"', html)
        self.assertIn('type="module"', html)


if __name__ == "__main__":
    unittest.main()
