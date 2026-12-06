# GitBookify GitHub Pages MVP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Publish-ready static GitBookify frontend that converts a public GitHub repository into a readable EPUB entirely in the visitor's browser.

**Architecture:** GitHub Pages publishes generated `site-build/` rendered from `app/templates/` plus shared assets copied from `app/static/`. Client code talks only to fixed GitHub public API/raw hosts and builds an EPUB locally. Preserve FastAPI conversion for local use. GitHub Actions runs tests and builds on PR/push; its separate deploy job runs only on `main` after Pages is configured.

**Tech Stack:** Existing Python/FastAPI tests; browser JavaScript with Node built-in test runner; GitHub Pages and Actions; Python standard-library ZIP/XML verification.

**Spec:** `docs/superpowers/specs/2026-12-06-github-pages-static-mvp-design.md`

## Global Constraints

- Do not push, commit, publish, create external service resources, or modify repository settings.
- Do not discard or overwrite pre-existing worktree changes.
- Do not place API keys/tokens in frontend code or committed files.
- No code from converted repositories may execute.
- Keep existing UI design and Python converter behavior unless required for compatibility.
- Enforce 200 Markdown chapters, 5 MiB combined Markdown, bounded metadata/tree reads, and reject truncated trees.

## Review Focus

- Hostile or malformed repository URLs: reject before fetch; test accepted/rejected URL forms.
- GitHub 404, ordinary 403, primary/secondary rate limit, malformed responses, network failure: actionable feedback; mock each case.
- Oversized or truncated trees and Markdown totals: reject without delivering partial EPUB; test exact limits and over-limit.
- Malicious Markdown, paths, branch names, XML text: encode/escape safely; parse output XML and assert no executable markup.
- Project-site paths and deployment triggers/permissions: site assets resolve below repository subpath; validate workflow build/deploy gates.

---

### Task 1: Browser converter and unit tests

**Files:** Create `app/static/js/converter.js`, `app/static/js/converter.test.js`, `package.json`; modify existing `app/static/js/site.js` only for converter integration.

**Interfaces:** `convertRepository(url, {fetchImpl, onProgress}) -> Promise<{filename, epub: Uint8Array}>`; module exports URL parsing and pure EPUB assembly helpers for tests. `site.js` invokes converter and controls accessible feedback/download.

- [x] Write failing Node tests for repository URL parsing and fixed-host URL construction.
- [x] Run `node --test app/static/js/converter.test.js`; verify new cases fail before implementation.
- [x] Implement bounded GitHub metadata/tree/Markdown requests, validation, ordering and existing limits, with no token and no unbounded parallel fetch.
- [x] Add tests for malformed API/tree results, truncated trees, 404/403/rate-limit/network errors, 201 files, >5 MiB, symlinks and progress.
- [x] Implement safe Markdown-subset-to-XHTML rendering and EPUB 3 stored ZIP assembly. Test ZIP signatures, CRC, mimetype-first/uncompressed, required OPF/nav/chapter entries, parseable XML and readable README-first content.
- [x] Run `node --test` and `node --check` for `app/static/js/*.js`.

### Task 2: Static Pages frontend and build

**Files:** Create `scripts/build_pages.py`, `tests/test_pages_build.py`; modify `app/templates/partials/repository_form.html` and `app/static/js/site.js`; keep existing `app/static/css/site.css` and `app/static/js/` as canonical asset sources.

**Interfaces:** Build script renders existing Jinja templates in static mode and copies CSS/JS from `app/static/` into generated `site-build/`. Static page loads local CSS/JS with relative project-page-safe paths; repository form retains `repository_url`, status region, loading/error/success semantics.

- [x] Render existing editorial page as static HTML with repository-hosting/project-page-safe asset paths.
- [x] Add a build-script test that proves the generated `site-build/` includes HTML, CSS, converter, and UI JS with no root-absolute asset URLs.
- [x] Implement `scripts/build_pages.py` to render the existing templates with static paths and copy only runtime assets into ignored `site-build/`, without deleting arbitrary files.
- [x] Replace `/convert` fetch with `convertRepository`; keep browser validity, progress updates, download filename, and error recovery.
- [x] Add a UI test that verifies the page contains accessible form feedback, converter assets, and no FastAPI `/convert` dependency.
- [x] Serve `site-build/` locally and use a browser to verify responsive homepage, invalid URL, live conversion, and downloaded EPUB.

### Task 3: CI and Pages deployment

**Files:** Create `.github/workflows/ci.yml`, `.github/workflows/pages.yml`.

- [x] CI runs Node built-in tests and Python unittest suite on PR/push to `main`.
- [x] Pages workflow runs tests and builds in a read-only build job, uploads only `site-build/`, then gives the separate deploy job only `pages: write` and `id-token: write`; deploy condition is `github.ref == 'refs/heads/main'`.
- [x] Parse YAML locally and assert artifact directory, trigger, permissions, action pins, and deployment gate.

### Task 4: Documentation and verification

**Files:** Modify `README.md`; create `docs/superpowers/specs/2026-12-06-github-pages-static-mvp-design.md` and this plan.

- [x] Document local Python app vs Pages browser conversion, limits, unauthenticated API constraints, setup, manual Pages source setting, and actual site URL format `https://kishoradean.github.io/GitBookify/` as pending deployment.
- [x] Install existing Python dependencies in an ignored local `.venv` only if needed; do not change runtime dependency manifests without need.
- [x] Run Python and Node suites, syntax checks, YAML checks, `git diff --check`, local browser conversion, and EPUB structure/XML/readability checks.
- [x] Run EPUBCheck if Java is available; otherwise report the specific blocker and do not claim formal validation. (Java runtime unavailable; no EPUBCheck executable.)
- [x] Review full tracked/untracked diff for accidental changes, secrets, and output artifacts. Leave all changes uncommitted/unpushed.

## Execution note
The requester authorized implementation but explicitly withheld approval for external publishing, pushing, and settings changes. Stop at locally verified, deployment-ready files and report exact manual activation steps.
