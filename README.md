# GitBookify

GitBookify converts Markdown documentation in a **public GitHub repository** into an EPUB 3 book. The GitHub Pages app performs conversion in the visitor’s browser. It needs no GitBookify backend, account, or API token. A local FastAPI app is also provided for development and direct `POST /convert` requests. Neither flow stores the repository or EPUB, and neither executes repository code.

## Architecture and flow

The GitHub Pages release is static HTML, CSS, and JavaScript. The browser reads repository metadata and the recursive file tree from GitHub’s public REST API, fetches Markdown from `raw.githubusercontent.com`, and assembles/downloads an EPUB locally. It does not call the FastAPI `/convert` endpoint or send repository URLs to a GitBookify server.

Conversion steps:

1. Enter a public repository URL, for example `https://github.com/owner/repository`.
2. GitBookify reads the default branch and recursive file tree.
3. Regular Markdown files (`.md` and `.markdown`, case-insensitive) become chapters; symlinks are skipped. Root `README.md` or `README.markdown` comes first; other README-named files follow; remaining chapters sort by path depth and case-insensitive path.
4. The browser builds an EPUB 3 and downloads it. The local FastAPI endpoint can perform the same conversion as a server response.

GitHub REST and raw-content endpoints permit browser cross-origin reads, but GitHub’s unauthenticated API rate limits still apply. GitBookify does not include a token in client code. See [GitHub REST API CORS](https://docs.github.com/en/rest/using-the-rest-api/cors) and [rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api).

## Supported content

- Headings, paragraphs, ordered and unordered lists
- Inline code, bold, and italic text
- Fenced code blocks
- `https://`, `http://`, `mailto:`, and in-document fragment links
- Images become their alt text; image files are not embedded
- Raw HTML is escaped and displayed as text
- Relative links to files not included in the EPUB appear as plain text

Tables, block quotes, nested-list structure, task-list checkboxes, embedded images, and other advanced Markdown features are not fully rendered. Their formatting may be simplified.

## Limits and errors

- Only public repositories on `github.com` or `www.github.com` are supported.
- Maximum **200 Markdown chapters** and **5 MiB total Markdown** per book. Exceeding either limit returns an error; GitBookify does not silently create an incomplete book.
- Metadata responses are capped at 1 MiB, recursive tree responses at 8 MiB, and each Markdown response at the remaining 5 MiB budget.
- A truncated tree, malformed paths/responses, missing repository, no Markdown files, and network/API errors produce visible feedback.
- GitHub may return `403` or `429` for primary or secondary rate limits. The unauthenticated REST API’s primary limit is generally 60 requests per hour per source IP; actual availability can vary. Retry later if rate-limited.
- Conversion happens on the user’s device. Very large repositories can use browser memory and take time because files are fetched sequentially.

## Run locally

Requires Python 3.9+; Node.js 22+ is needed for the browser-converter test suite.

Run the FastAPI app and its local UI:

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
uvicorn app.main:app --reload
```

Open <http://127.0.0.1:8000>. The browser UI uses client-side conversion. The backend endpoint remains available for server-side conversion.

Build and serve the same static artifact shape used by Pages:

```bash
python scripts/build_pages.py
python -m http.server 8001 --directory site-build
```

Open <http://127.0.0.1:8001>. The generated `site-build/` directory is ignored by Git.

## Tests and build

```bash
python -m unittest discover -s tests -v
npm test
python scripts/build_pages.py --output /path/to/temporary-site
```

Tests mock GitHub responses and do not require a live network. They cover URL validation, repository API errors, limits, README-first ordering, safe XHTML, EPUB ZIP integrity/readability, static asset generation, and Actions configuration. The browser EPUB test uses Python’s standard-library ZIP/XML readers.

## GitHub Pages deployment

The repository’s Pages site is **not deployed yet**. GitHub Pages is currently not enabled for this repository, and pushing or changing repository settings requires owner approval.

To deploy after reviewing and approving the proposed changes:

1. In GitHub, open **KISHORADEAN/GitBookify → Settings → Pages**.
2. Under **Build and deployment**, set **Source** to **GitHub Actions**. Do not select a branch/folder publisher; the workflow deploys the artifact.
3. Push the approved commit to `main` (or merge it there). The Pages workflow tests the project, builds `site-build/`, and uploads only that directory.
4. Confirm the Pages workflow completes successfully. Then verify the URL shown by GitHub.

Expected project Pages URL: <https://kishoradean.github.io/GitBookify/>. This is the expected URL only; it must not be treated as live until deployment is completed and verified.

The Pages build job uses read-only `contents: read` permission for checkout/tests. Only the deploy job receives `pages: write` and `id-token: write`; deployment is limited to `main`. Action dependencies are pinned to verified full commit SHAs.

## Project structure

```text
.github/workflows/
  ci.yml                       Python + browser-converter checks
  pages.yml                    Build and deploy static Pages artifact
app/
  main.py                       FastAPI local routes
  converter.py                  Python GitHub fetch, Markdown, EPUB
  static/
    css/site.css                Responsive shared design
    js/site.js                  Browser form, status, download
    js/converter.js             Browser GitHub fetch and EPUB assembly
  templates/                    Shared Jinja UI rendered by FastAPI/build
scripts/
  build_pages.py                Render templates and stage site-build/
tests/
  test_converter.py             Python converter tests
  test_routes.py                Offline FastAPI integration tests
  test_ui.py                    Homepage/form contract tests
  test_pages_build.py           Static artifact tests
  test_workflows.py             Actions policy/config tests
app/static/js/converter.test.js Browser conversion tests (Node built-in runner)
```

## Dependencies

FastAPI, Uvicorn, Jinja2, and `python-multipart` support the local server/build. Python EPUB and HTTP handling use the standard library. Browser conversion uses native Web APIs and the Node built-in test runner; it adds no runtime JavaScript package dependencies.
