# GitBookify Static Pages MVP — Design

## Intent
Make GitBookify publicly usable as a GitHub Pages site without creating an external backend or relying on secrets. Visitors paste a public GitHub repository URL and receive a readable EPUB in their browser.

## Goals
- Keep the existing editorial UI and supported Markdown behavior.
- Move the public conversion flow into static browser code.
- Safely fetch public GitHub metadata, recursive tree, and Markdown files; never execute repository content.
- Preserve README-first ordering, reject truncated trees, more than 200 chapters, and more than 5 MiB Markdown.
- Provide accessible pending/success/error feedback and a downloaded EPUB 3.
- Add offline automated tests and repeatable GitHub Actions validation/deployment.
- Leave deployment activation, publishing, push, commits, and repository settings unchanged pending user approval.

## Non-goals
No external API/backend host, account or OAuth flow, API token in frontend, added formats, repository writes, or remote GitHub changes. The existing FastAPI converter remains for local/server use and as a behavior reference; the Pages interface will not call `/convert`.

## Approaches
1. **Pages frontend + hosted Python API.** Reuses `app/converter.py` and minimizes browser code. Requires a backend host, public endpoint, CORS, service operations and potentially cost/credentials. This conflicts with the constraint against creating external resources without approval.
2. **Fully static browser converter (selected).** GitHub public REST API and raw content are fetched from the browser; EPUB assembly runs locally. Live response headers for both endpoints returned `Access-Control-Allow-Origin: *`; GitHub documents REST CORS support. No backend, credentials, or paid resource. Tradeoffs: unauthenticated GitHub API limits (60 requests/hour), browser/device resource use, and direct raw-file requests.

## Architecture
GitHub Pages publishes the generated `site-build/` rendered from the existing Jinja templates with static mode and populated from shared CSS/JS under `app/static/`, via an Actions workflow. A standalone browser converter module validates repository URLs, bounds API/tree/text reads, orders files as Python does, renders the supported Markdown subset to safe XHTML, builds a ZIP/EPUB 3 without external runtime libraries, and triggers the download. The UI uses textContent for errors and updates its existing live status region. A local Python server continues to serve the established FastAPI route for local/backward-compatible use; README clearly distinguishes it from the Pages client-side workflow.

## Safety and limits
Only `github.com` repository URLs are accepted; no user-provided URL is fetched directly. Requests target fixed GitHub API/raw hosts. Repository tree paths are validated and URL-encoded. Responses are bounded; only Markdown blobs are read. Symlinks are skipped. Raw HTML is escaped; unsafe link schemes are dropped; repository scripts never run. The browser enforces 200 Markdown files and 5 MiB total Markdown and serializes/constrains fetching to avoid unbounded concurrency. No token is shipped.

## Deployment
Add CI on pull requests and pushes to `main`, and a Pages workflow that tests, builds, uploads the static site artifact, and deploys only on `main` or manual dispatch. The Pages build job has `contents: read`; the separate deploy job alone has `pages: write` and `id-token: write`. GitHub's API reports Pages not provisioned (404) and `has_pages=false`; a repository maintainer must select **Settings → Pages → Build and deployment → Source: GitHub Actions** before deployment. Do not activate or deploy until the user approves the push/settings change.

## Validation
Node built-in tests mock GitHub requests and cover URL validation, failures, limits, chapter ordering, XHTML safety and EPUB ZIP layout. Existing Python unit/route/UI tests remain. Validate workflows/YAML, run both test suites and syntax checks, serve the built static site locally, test conversion in a browser against a small public repository, inspect EPUB ZIP/XML/chapters, and run EPUBCheck if a Java runtime exists.
