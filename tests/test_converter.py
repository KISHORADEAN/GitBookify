"""Unit tests for the GitHub-to-EPUB converter (no network access)."""

import json
import unittest
import urllib.error
import xml.etree.ElementTree as ET
import zipfile
from email.message import Message
from io import BytesIO
from unittest.mock import patch

from app.converter import (
    ConversionError,
    MAX_METADATA_RESPONSE_BYTES,
    MAX_TREE_RESPONSE_BYTES,
    build_epub,
    fetch_markdown,
    markdown_to_xhtml,
    parse_repo_url,
)


class ParseRepoUrlTests(unittest.TestCase):
    def test_accepts_common_forms(self):
        for url in (
            "https://github.com/owner/repo",
            "https://github.com/owner/repo/",
            "https://github.com/owner/repo.git",
            "http://www.github.com/owner/repo",
        ):
            self.assertEqual(parse_repo_url(url), ("owner", "repo"), url)

    def test_rejects_other_hosts_and_shapes(self):
        for url in (
            "",
            "not a url",
            "https://gitlab.com/owner/repo",
            "https://github.com/owner",
            "https://github.com/owner/repo/tree/main",
            "https://github.com/owner/repo with space",
            "https://github.com/../repo",
            "https://github.com/owner/..",
            "https://github.com/owner//repo",
        ):
            with self.assertRaises(ConversionError, msg=url):
                parse_repo_url(url)


class MarkdownTests(unittest.TestCase):
    def test_renders_headings_paragraphs_and_lists(self):
        html = markdown_to_xhtml("# Title\n\nSome text.\n\n- one\n- two\n\n1. first\n2. second")
        self.assertIn("<h1>Title</h1>", html)
        self.assertIn("<p>Some text.</p>", html)
        self.assertIn("<ul><li>one</li><li>two</li></ul>", html)
        self.assertIn("<ol><li>first</li><li>second</li></ol>", html)

    def test_escapes_html_and_keeps_code_fences(self):
        html = markdown_to_xhtml("Use <script>alert(1)</script>\n\n```python\nif a < b:\n    pass\n```")
        self.assertNotIn("<script>", html)
        self.assertIn("&lt;script&gt;", html)
        self.assertIn('<pre><code class="language-python">if a &lt; b:', html)

    def test_escapes_code_fence_language_as_an_attribute(self):
        html = markdown_to_xhtml('```x" onmouseover="alert(1)\nexample\n```')
        self.assertIn('class="language-x&quot; onmouseover=&quot;alert(1)"', html)
        self.assertNotIn('<code class="language-x" onmouseover=', html)

    def test_renders_inline_markup(self):
        html = markdown_to_xhtml("Run `npm test` and **read** the *docs*.")
        self.assertIn("<code>npm test</code>", html)
        self.assertIn("<strong>read</strong>", html)
        self.assertIn("<em>docs</em>", html)

    def test_images_become_alt_text_not_broken_links(self):
        html = markdown_to_xhtml("![diagram](images/flow.png)")
        self.assertEqual(html, "<p>diagram</p>")

    def test_unsafe_link_schemes_are_not_rendered_as_links(self):
        html = markdown_to_xhtml("[click](javascript:alert(1))")
        self.assertNotIn("href", html)
        self.assertIn("click", html)

    def test_link_targets_with_quotes_remain_well_formed(self):
        html = markdown_to_xhtml('[external](https://example.test/a"b)')
        ET.fromstring("<body>%s</body>" % html)

    def test_renders_links_with_case_insensitive_url_schemes(self):
        html = markdown_to_xhtml("[secure](HTTPS://example.test) [email](MAILTO:team@example.test)")
        self.assertIn('<a href="HTTPS://example.test">secure</a>', html)
        self.assertIn('<a href="MAILTO:team@example.test">email</a>', html)

    def test_unbundled_relative_links_are_plain_text(self):
        html = markdown_to_xhtml("[guide](../docs/guide.md) [external](//example.test/page)")
        self.assertNotIn("href", html)
        self.assertIn("guide", html)
        self.assertIn("external", html)


class BuildEpubTests(unittest.TestCase):
    def test_builds_a_valid_container_and_chapters(self):
        epub = build_epub("Demo", [("README.md", "# Hello"), ("docs/guide.md", "## Guide")])

        with zipfile.ZipFile(BytesIO(epub)) as book:
            self.assertEqual(book.namelist()[0], "mimetype")
            self.assertEqual(book.getinfo("mimetype").compress_type, zipfile.ZIP_STORED)
            self.assertEqual(book.read("mimetype"), b"application/epub+zip")
            self.assertIn("OEBPS/content.opf", book.namelist())
            self.assertIn("OEBPS/nav.xhtml", book.namelist())

            container = book.read("META-INF/container.xml").decode()
            self.assertIn('full-path="OEBPS/content.opf"', container)

            package = book.read("OEBPS/content.opf").decode()
            self.assertIn("<dc:title>Demo</dc:title>", package)
            self.assertIn('href="chapter2.xhtml"', package)

            first_chapter = book.read("OEBPS/chapter1.xhtml").decode()
            self.assertIn("<h1>Hello</h1>", first_chapter)

            nav = book.read("OEBPS/nav.xhtml").decode()
            self.assertIn("README", nav)
            self.assertIn("guide", nav)

    def test_rejects_empty_book(self):
        with self.assertRaises(ConversionError):
            build_epub("Empty", [])

    def test_generated_epub_xml_drops_disallowed_control_characters(self):
        epub = build_epub("Bad\x01Title", [("README.md", "Text\x01content")])
        with zipfile.ZipFile(BytesIO(epub)) as book:
            for name in book.namelist():
                if name.endswith((".xml", ".opf", ".xhtml")):
                    ET.fromstring(book.read(name))
            package = ET.fromstring(book.read("OEBPS/content.opf"))
            chapter = ET.fromstring(book.read("OEBPS/chapter1.xhtml"))
            self.assertIn("BadTitle", "".join(package.itertext()))
            self.assertIn("Textcontent", "".join(chapter.itertext()))


class FetchMarkdownTests(unittest.TestCase):
    def test_puts_readme_first_and_skips_non_markdown(self):
        metadata = b'{"default_branch": "main", "name": "demo"}'
        tree = (
            b'{"tree": ['
            b'{"path": "docs/guide.md", "type": "blob"},'
            b'{"path": "src/app.py", "type": "blob"},'
            b'{"path": "README.md", "type": "blob"}'
            b"]}"
        )

        def fake_request(url, accept, **kwargs):
            if url.endswith("/repos/owner/demo"):
                return metadata
            if "/git/trees/" in url:
                return tree
            return ("# " + url.rsplit("/", 1)[-1]).encode()

        with patch("app.converter._request", side_effect=fake_request):
            name, chapters = fetch_markdown("owner", "demo")

        self.assertEqual(name, "demo")
        self.assertEqual([path for path, _ in chapters], ["README.md", "docs/guide.md"])

    def test_skips_markdown_symlinks(self):
        metadata = b'{"default_branch": "main", "name": "demo"}'
        tree = json.dumps(
            {
                "tree": [
                    {"path": "README.md", "type": "blob", "mode": "100644"},
                    {"path": "linked.md", "type": "blob", "mode": "120000"},
                ]
            }
        ).encode()

        def fake_request(url, accept, **kwargs):
            if url.endswith("/repos/owner/demo"):
                return metadata
            if "/git/trees/" in url:
                return tree
            return b"# README"

        with patch("app.converter._request", side_effect=fake_request):
            _, chapters = fetch_markdown("owner", "demo")
        self.assertEqual([path for path, _ in chapters], ["README.md"])

    def test_fetch_limits_github_json_response_sizes(self):
        metadata = b'{"default_branch": "main", "name": "demo"}'
        tree = b'{"tree": [{"path": "README.md", "type": "blob"}]}'

        def fake_request(url, accept, **kwargs):
            if url.endswith("/repos/owner/demo"):
                return metadata
            if "/git/trees/" in url:
                return tree
            return b"# chapter"

        with patch("app.converter._request", side_effect=fake_request) as request:
            fetch_markdown("owner", "demo")

        self.assertEqual(request.call_args_list[0].kwargs["max_bytes"], MAX_METADATA_RESPONSE_BYTES)
        self.assertEqual(request.call_args_list[1].kwargs["max_bytes"], MAX_TREE_RESPONSE_BYTES)

    def test_root_readme_precedes_other_readme_named_chapters(self):
        metadata = b'{"default_branch": "main", "name": "demo"}'
        tree = json.dumps(
            {
                "tree": [
                    {"path": "README-appendix.md", "type": "blob"},
                    {"path": "docs/guide.md", "type": "blob"},
                    {"path": "README.md", "type": "blob"},
                ]
            }
        ).encode()

        def fake_request(url, accept, **kwargs):
            if url.endswith("/repos/owner/demo"):
                return metadata
            if "/git/trees/" in url:
                return tree
            return b"# chapter"

        with patch("app.converter._request", side_effect=fake_request):
            _, chapters = fetch_markdown("owner", "demo")
        self.assertEqual([path for path, _ in chapters], ["README.md", "README-appendix.md", "docs/guide.md"])

    def test_rejects_repository_with_more_than_file_limit(self):
        metadata = b'{"default_branch": "main", "name": "demo"}'
        paths = [
            {"path": "docs/chapter-%03d.md" % number, "type": "blob"}
            for number in range(201)
        ]
        tree = json.dumps({"tree": paths}).encode()

        def fake_request(url, accept, **kwargs):
            if url.endswith("/repos/owner/demo"):
                return metadata
            if "/git/trees/" in url:
                return tree
            return b"# chapter"

        with patch("app.converter._request", side_effect=fake_request):
            with self.assertRaisesRegex(ConversionError, "200"):
                fetch_markdown("owner", "demo")

    def test_rejects_truncated_repository_tree(self):
        metadata = b'{"default_branch": "main", "name": "demo"}'
        tree = b'{"truncated": true, "tree": [{"path": "README.md", "type": "blob"}]}'

        def fake_request(url, accept, **kwargs):
            return metadata if url.endswith("/repos/owner/demo") else tree

        with patch("app.converter._request", side_effect=fake_request):
            with self.assertRaisesRegex(ConversionError, "incomplete"):
                fetch_markdown("owner", "demo")

    def test_rejects_malformed_github_metadata(self):
        with patch("app.converter._request", return_value=b"not-json"):
            with self.assertRaisesRegex(ConversionError, "GitHub.*response"):
                fetch_markdown("owner", "demo")

    def test_rejects_metadata_without_default_branch(self):
        with patch("app.converter._request", return_value=b'{"name":"demo"}'):
            with self.assertRaisesRegex(ConversionError, "default branch"):
                fetch_markdown("owner", "demo")

    def test_rejects_github_tree_without_file_list(self):
        metadata = b'{"default_branch": "main", "name": "demo"}'

        def fake_request(url, accept, **kwargs):
            return metadata if url.endswith("/repos/owner/demo") else b"{}"

        with patch("app.converter._request", side_effect=fake_request):
            with self.assertRaisesRegex(ConversionError, "invalid.*file list"):
                fetch_markdown("owner", "demo")

    def test_rejects_malformed_repository_file_path(self):
        metadata = b'{"default_branch": "main", "name": "demo"}'
        tree = json.dumps({"tree": [{"path": "../README.md", "type": "blob"}]}).encode()

        def fake_request(url, accept, **kwargs):
            if url.endswith("/repos/owner/demo"):
                return metadata
            if "/git/trees/" in url:
                return tree
            return b"# should never be fetched"

        with patch("app.converter._request", side_effect=fake_request):
            with self.assertRaisesRegex(ConversionError, "invalid.*file path"):
                fetch_markdown("owner", "demo")

    def test_reports_repositories_without_markdown(self):
        metadata = b'{"default_branch": "main", "name": "demo"}'
        tree = b'{"tree": [{"path": "main.py", "type": "blob"}]}'

        def fake_request(url, accept, **kwargs):
            return metadata if url.endswith("/repos/owner/demo") else tree

        with patch("app.converter._request", side_effect=fake_request):
            with self.assertRaises(ConversionError):
                fetch_markdown("owner", "demo")

    def test_request_rejects_response_over_byte_limit(self):
        from unittest.mock import MagicMock

        from app.converter import _request

        response = MagicMock()
        response.__enter__.return_value = response
        response.read.return_value = b"1234"
        with patch("app.converter.urllib.request.urlopen", return_value=response):
            with self.assertRaises(ConversionError):
                _request("https://example.test/large.md", "text/plain", max_bytes=3)

        response.read.assert_called_once_with(4)

    def test_request_maps_incomplete_response_reads_to_connection_errors(self):
        import http.client
        from unittest.mock import MagicMock

        from app.converter import _request

        response = MagicMock()
        response.__enter__.return_value = response
        response.read.side_effect = http.client.IncompleteRead(b"partial")
        with patch("app.converter.urllib.request.urlopen", return_value=response):
            with self.assertRaisesRegex(ConversionError, "Could not reach GitHub"):
                _request("https://api.github.com/repos/owner/repo", "application/vnd.github+json")

    def test_request_maps_socket_timeouts_to_connection_errors(self):
        from app.converter import _request

        with patch("app.converter.urllib.request.urlopen", side_effect=TimeoutError("timed out")):
            with self.assertRaisesRegex(ConversionError, "Could not reach GitHub"):
                _request("https://api.github.com/repos/owner/repo", "application/vnd.github+json")

    def test_request_does_not_label_every_403_as_a_rate_limit(self):
        from app.converter import _request

        headers = Message()
        headers["X-RateLimit-Remaining"] = "42"
        denied = urllib.error.HTTPError(
            "https://api.github.com/repos/owner/repo", 403, "Forbidden", headers, BytesIO(b'{"message":"denied"}')
        )
        with patch("app.converter.urllib.request.urlopen", side_effect=denied):
            with self.assertRaises(ConversionError) as caught:
                _request("https://api.github.com/repos/owner/repo", "application/vnd.github+json")
        self.assertIn("public", str(caught.exception))
        self.assertNotIn("rate limit", str(caught.exception).lower())

    def test_request_recognizes_secondary_rate_limit_403(self):
        from app.converter import _request

        headers = Message()
        headers["X-RateLimit-Remaining"] = "42"
        rate_limited = urllib.error.HTTPError(
            "https://api.github.com/repos/owner/repo",
            403,
            "Forbidden",
            headers,
            BytesIO(b'{"message":"You have exceeded a secondary rate limit"}'),
        )
        with patch("app.converter.urllib.request.urlopen", side_effect=rate_limited):
            with self.assertRaisesRegex(ConversionError, "rate limit"):
                _request("https://api.github.com/repos/owner/repo", "application/vnd.github+json")


if __name__ == "__main__":
    unittest.main()
