"""Offline FastAPI route tests for homepage and repository conversion."""

import asyncio
import json
import unittest
import urllib.error
import xml.etree.ElementTree as ET
import zipfile
from email.message import Message
from io import BytesIO
from urllib.parse import urlencode
from unittest.mock import patch

from app.main import app


def asgi_request(method, path, fields=None):
    body = urlencode(fields or {}).encode("utf-8")
    headers = [(b"host", b"testserver")]
    if method == "POST":
        headers.extend(
            [
                (b"content-type", b"application/x-www-form-urlencoded"),
                (b"content-length", str(len(body)).encode("ascii")),
            ]
        )
    messages = [{"type": "http.request", "body": body, "more_body": False}]
    output = []

    async def receive():
        if messages:
            return messages.pop(0)
        return {"type": "http.disconnect"}

    async def send(message):
        output.append(message)

    async def run():
        await app(
            {
                "type": "http",
                "asgi": {"version": "3.0", "spec_version": "2.3"},
                "http_version": "1.1",
                "method": method,
                "scheme": "http",
                "path": path,
                "raw_path": path.encode("ascii"),
                "query_string": b"",
                "root_path": "",
                "headers": headers,
                "client": ("127.0.0.1", 12345),
                "server": ("testserver", 80),
            },
            receive,
            send,
        )

    asyncio.run(run())
    status = next(message["status"] for message in output if message["type"] == "http.response.start")
    response_headers = dict(next(message["headers"] for message in output if message["type"] == "http.response.start"))
    response_body = b"".join(message.get("body", b"") for message in output if message["type"] == "http.response.body")
    return status, response_headers, response_body


class FastAPIRouteTests(unittest.TestCase):
    def test_homepage_renders_form_and_local_assets(self):
        status, headers, body = asgi_request("GET", "/")
        html = body.decode("utf-8")
        self.assertEqual(status, 200)
        self.assertIn("text/html", headers[b"content-type"].decode("latin-1"))
        self.assertIn('name="repository_url"', html)
        self.assertIn("/static/css/site.css", html)
        self.assertIn("/static/js/site.js", html)

    def test_conversion_route_returns_epub_with_readable_ordered_chapters(self):
        metadata = json.dumps({"default_branch": "main", "name": "demo"}).encode()
        tree = json.dumps(
            {
                "tree": [
                    {"path": "docs/guide.md", "type": "blob"},
                    {"path": "README.md", "type": "blob"},
                ]
            }
        ).encode()

        def fake_request(url, accept, **kwargs):
            if url.endswith("/repos/example/demo"):
                return metadata
            if "/git/trees/" in url:
                return tree
            if url.endswith("/README.md"):
                return b"# Demo README\n\nReadable first chapter."
            if url.endswith("/docs/guide.md"):
                return b"# Guide\n\nReadable second chapter."
            raise AssertionError("Unexpected GitHub URL: %s" % url)

        form = {"repository_url": "https://github.com/example/demo"}
        with patch("app.converter._request", side_effect=fake_request):
            status, headers, body = asgi_request("POST", "/convert", form)

        self.assertEqual(status, 200)
        self.assertIn("application/epub+zip", headers[b"content-type"].decode("latin-1"))
        self.assertIn(b'filename="demo.epub"', headers[b"content-disposition"])
        with zipfile.ZipFile(BytesIO(body)) as book:
            self.assertIsNone(book.testzip())
            self.assertEqual(book.namelist()[0], "mimetype")
            self.assertEqual(book.getinfo("mimetype").compress_type, zipfile.ZIP_STORED)
            self.assertEqual(book.read("mimetype"), b"application/epub+zip")
            container = ET.fromstring(book.read("META-INF/container.xml"))
            rootfile = container.find(".//{urn:oasis:names:tc:opendocument:xmlns:container}rootfile")
            assert rootfile is not None
            self.assertTrue(rootfile.attrib["full-path"].endswith("content.opf"))
            package = ET.fromstring(book.read("OEBPS/content.opf"))
            self.assertEqual(package.attrib["version"], "3.0")
            nav = ET.fromstring(book.read("OEBPS/nav.xhtml"))
            nav_text = " ".join(nav.itertext())
            self.assertLess(nav_text.index("README"), nav_text.index("guide"))
            first = ET.fromstring(book.read("OEBPS/chapter1.xhtml"))
            second = ET.fromstring(book.read("OEBPS/chapter2.xhtml"))
            self.assertIn("Readable first chapter", " ".join(first.itertext()))
            self.assertIn("Readable second chapter", " ".join(second.itertext()))

    def test_invalid_url_is_returned_as_form_error(self):
        status, _, body = asgi_request("POST", "/convert", {"repository_url": "https://example.test/owner/repo"})
        html = body.decode("utf-8")
        self.assertEqual(status, 400)
        self.assertIn("Only github.com repository URLs are supported", html)
        self.assertIn('value="https://example.test/owner/repo"', html)

    def test_rate_limit_is_returned_as_form_error(self):
        rate_limit = urllib.error.HTTPError(
            "https://api.github.com/repos/example/demo", 429, "Too Many Requests", Message(), None
        )
        with patch("app.converter.urllib.request.urlopen", side_effect=rate_limit):
            status, _, body = asgi_request(
                "POST", "/convert", {"repository_url": "https://github.com/example/demo"}
            )
        self.assertEqual(status, 400)
        self.assertIn(b"GitHub rate limit reached", body)

    def test_missing_repository_is_returned_as_form_error(self):
        missing = urllib.error.HTTPError(
            "https://api.github.com/repos/example/missing", 404, "Not Found", Message(), None
        )
        with patch("app.converter.urllib.request.urlopen", side_effect=missing):
            status, headers, body = asgi_request(
                "POST", "/convert", {"repository_url": "https://github.com/example/missing"}
            )
        html = body.decode("utf-8")
        self.assertEqual(status, 400)
        self.assertIn("Repository not found", html)
        self.assertIn('value="https://github.com/example/missing"', html)


if __name__ == "__main__":
    unittest.main()
