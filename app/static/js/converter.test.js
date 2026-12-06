import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const converter = await import('./converter.js').catch(() => ({}));

const response = (body, status = 200, headers = {}) => new Response(
  typeof body === 'string' ? body : JSON.stringify(body),
  { status, headers },
);

function fakeRepositoryFetch({ files = [], branch = 'main', fileContents = {}, failure } = {}) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (failure) return failure(url);
    if (url === 'https://api.github.com/repos/example/demo') {
      return response({ default_branch: branch, name: 'demo' });
    }
    if (url.startsWith('https://api.github.com/repos/example/demo/git/trees/')) {
      return response({ truncated: false, tree: files });
    }
    const encodedPath = url.replace(/^https:\/\/raw\.githubusercontent\.com\/example\/demo\//, '').split('/').slice(1).join('/');
    const path = decodeURIComponent(encodedPath);
    if (Object.hasOwn(fileContents, path)) return new Response(fileContents[path]);
    throw new Error(`Unexpected URL ${url}`);
  };
  return { fetchImpl, calls };
}

test('parseRepoUrl accepts a GitHub repository URL and returns normalized names', () => {
  assert.equal(typeof converter.parseRepoUrl, 'function');
  assert.deepEqual(converter.parseRepoUrl('https://github.com/owner/repo.git'), {
    owner: 'owner',
    repository: 'repo',
  });
});

test('parseRepoUrl rejects non-GitHub hosts and non-repository paths', () => {
  assert.equal(typeof converter.parseRepoUrl, 'function');
  for (const value of [
    'https://github.com/owner/repo/tree/main',
    'https://github.com.evil.test/owner/repo',
    'https://user@github.com/owner/repo',
    'https://github.com/../repo',
    'https://github.com/owner//repo',
    'javascript:alert(1)',
  ]) {
    assert.throws(() => converter.parseRepoUrl(value), Error, value);
  }
});

test('GitHub request URLs keep their hosts fixed and encode branch and path segments', () => {
  assert.equal(typeof converter.repositoryApiUrl, 'function');
  assert.equal(typeof converter.rawMarkdownUrl, 'function');
  assert.equal(
    converter.repositoryApiUrl('owner', 'repo'),
    'https://api.github.com/repos/owner/repo',
  );
  assert.equal(
    converter.rawMarkdownUrl('owner', 'repo', 'release/docs', 'docs/a b.md'),
    'https://raw.githubusercontent.com/owner/repo/release%2Fdocs/docs/a%20b.md',
  );
});

test('convertRepository fetches README first and reports bounded progress', async () => {
  assert.equal(typeof converter.convertRepository, 'function');
  const files = [
    { path: 'docs/guide.md', type: 'blob', mode: '100644' },
    { path: 'README.md', type: 'blob', mode: '100644' },
    { path: 'linked.md', type: 'blob', mode: '120000' },
    { path: 'src/app.js', type: 'blob', mode: '100644' },
  ];
  const { fetchImpl, calls } = fakeRepositoryFetch({
    files,
    fileContents: {
      'README.md': '# Demo\n\nFirst chapter.',
      'docs/guide.md': '# Guide\n\nSecond chapter.',
    },
  });
  const progress = [];
  const result = await converter.convertRepository('https://github.com/example/demo', {
    fetchImpl,
    onProgress: (value) => progress.push(value),
  });
  assert.equal(result.filename, 'demo.epub');
  assert.ok(result.epub instanceof Uint8Array);
  assert.deepEqual(calls.slice(2), [
    converter.rawMarkdownUrl('example', 'demo', 'main', 'README.md'),
    converter.rawMarkdownUrl('example', 'demo', 'main', 'docs/guide.md'),
  ]);
  assert.ok(progress.some((item) => item.stage === 'markdown' && item.completed === 1 && item.total === 2));
  assert.ok(progress.some((item) => item.stage === 'assemble'));
});

test('convertRepository rejects a truncated tree and never downloads partial files', async () => {
  assert.equal(typeof converter.convertRepository, 'function');
  let rawCalls = 0;
  const fetchImpl = async (url) => {
    if (url === 'https://api.github.com/repos/example/demo') return response({ default_branch: 'main', name: 'demo' });
    if (url.startsWith('https://api.github.com/')) return response({ truncated: true, tree: [{ path: 'README.md', type: 'blob' }] });
    rawCalls += 1;
    return new Response('# partial');
  };
  await assert.rejects(converter.convertRepository('https://github.com/example/demo', { fetchImpl }), /incomplete/i);
  assert.equal(rawCalls, 0);
});

test('convertRepository rejects more than 200 Markdown files before raw fetch', async () => {
  assert.equal(typeof converter.convertRepository, 'function');
  let rawCalls = 0;
  const tree = Array.from({ length: 201 }, (_, index) => ({ path: `docs/${index}.md`, type: 'blob' }));
  const fetchImpl = async (url) => {
    if (url === 'https://api.github.com/repos/example/demo') return response({ default_branch: 'main', name: 'demo' });
    if (url.startsWith('https://api.github.com/')) return response({ tree });
    rawCalls += 1;
    return new Response('# text');
  };
  await assert.rejects(converter.convertRepository('https://github.com/example/demo', { fetchImpl }), /200/);
  assert.equal(rawCalls, 0);
});

test('convertRepository rejects Markdown bytes beyond 5 MiB without returning a book', async () => {
  assert.equal(typeof converter.convertRepository, 'function');
  const { fetchImpl } = fakeRepositoryFetch({
    files: [{ path: 'README.md', type: 'blob' }],
    fileContents: { 'README.md': 'x'.repeat(5 * 1024 * 1024 + 1) },
  });
  await assert.rejects(converter.convertRepository('https://github.com/example/demo', { fetchImpl }), /5 MiB/);
});

test('convertRepository refuses non-streaming bodies without allocating them', async () => {
  let rawReads = 0;
  let bufferedReads = 0;
  const fetchImpl = async (url) => {
    if (url === 'https://api.github.com/repos/example/demo') {
      return response({ default_branch: 'main', name: 'demo' });
    }
    if (url.startsWith('https://api.github.com/')) return response({ tree: [{ path: 'README.md', type: 'blob' }] });
    rawReads += 1;
    return {
      ok: true,
      status: 200,
      headers: new Headers(),
      body: null,
      async arrayBuffer() {
        bufferedReads += 1;
        return new ArrayBuffer(8 * 1024 * 1024);
      },
    };
  };
  await assert.rejects(
    converter.convertRepository('https://github.com/example/demo', { fetchImpl }),
    /cannot be safely size-checked/i,
  );
  assert.equal(rawReads, 1);
  assert.equal(bufferedReads, 0);
});

test('convertRepository classifies missing repositories, access denials and rate limits', async () => {
  assert.equal(typeof converter.convertRepository, 'function');
  for (const [status, body, expected] of [
    [404, { message: 'Not Found' }, /not found/i],
    [403, { message: 'Resource not accessible by integration' }, /access|public/i],
    [403, { message: 'You have exceeded a secondary rate limit' }, /rate limit/i],
    [429, { message: 'Too many requests' }, /rate limit/i],
  ]) {
    const fetchImpl = async () => response(body, status);
    await assert.rejects(
      converter.convertRepository('https://github.com/example/demo', { fetchImpl }),
      expected,
    );
  }
});

test('convertRepository reports network and malformed API responses clearly', async () => {
  assert.equal(typeof converter.convertRepository, 'function');
  await assert.rejects(
    converter.convertRepository('https://github.com/example/demo', { fetchImpl: async () => { throw new TypeError('offline'); } }),
    /network|connect|GitHub/i,
  );
  await assert.rejects(
    converter.convertRepository('https://github.com/example/demo', { fetchImpl: async () => new Response('not-json') }),
    /invalid.*metadata/i,
  );
});

test('markdownToXhtml escapes raw HTML, dangerous URLs, and attribute quotes', () => {
  assert.equal(typeof converter.markdownToXhtml, 'function');
  const xhtml = converter.markdownToXhtml(
    '# Hi\n\n<script>alert(1)</script> [bad](javascript:alert(1)) [safe](https://example.test/a"b)\n\n```x" onmouseover="alert(1)\n<&\n```',
  );
  assert.doesNotMatch(xhtml, /<script>|href="javascript:/i);
  assert.match(xhtml, /&lt;script&gt;/);
  assert.match(xhtml, /href="https:\/\/example\.test\/a&quot;b"/);
  assert.match(xhtml, /class="language-x&quot; onmouseover=&quot;alert\(1\)"/);
  assert.match(xhtml, /&lt;&amp;/);
});

test('buildEpub creates a readable EPUB 3 with a stored mimetype first', () => {
  assert.equal(typeof converter.buildEpub, 'function');
  const epub = converter.buildEpub('Demo & Guide', [
    { path: 'README.md', markdown: '# First\n\nReadable first chapter.' },
    { path: 'docs/guide.md', markdown: '# Guide\n\nReadable second chapter.' },
  ]);
  assert.ok(epub instanceof Uint8Array);
  assert.equal(new DataView(epub.buffer, epub.byteOffset).getUint32(0, true), 0x04034b50);
  const entries = converter.readStoredZip(epub);
  assert.deepEqual(entries.map((entry) => entry.name), [
    'mimetype', 'META-INF/container.xml', 'OEBPS/content.opf', 'OEBPS/nav.xhtml',
    'OEBPS/chapter1.xhtml', 'OEBPS/chapter2.xhtml',
  ]);
  assert.equal(entries[0].compressionMethod, 0);
  assert.equal(new TextDecoder().decode(entries[0].data), 'application/epub+zip');
  const decode = (suffix) => new TextDecoder().decode(entries.find((entry) => entry.name.endsWith(suffix)).data);
  const packageXml = decode('content.opf');
  const navXml = decode('nav.xhtml');
  const first = decode('chapter1.xhtml');
  const second = decode('chapter2.xhtml');
  assert.match(packageXml, /version="3\.0"/);
  assert.match(packageXml, /<dc:title>Demo &amp; Guide<\/dc:title>/);
  assert.ok(navXml.indexOf('README') < navXml.indexOf('guide'));
  assert.match(first, /Readable first chapter/);
  assert.match(second, /Readable second chapter/);
  for (const entry of entries) assert.equal(converter.crc32(entry.data), entry.crc32);
  const validation = spawnSync('python3', ['-c', [
    'import base64,io,sys,zipfile,xml.etree.ElementTree as ET',
    'data=base64.b64decode(sys.stdin.read())',
    'book=zipfile.ZipFile(io.BytesIO(data))',
    'assert book.testzip() is None',
    'assert book.namelist()[0] == "mimetype" and book.read("mimetype") == b"application/epub+zip"',
    '[ET.fromstring(book.read(name)) for name in book.namelist() if name.endswith((".xml",".opf",".xhtml"))]',
  ].join(';')], { input: Buffer.from(epub).toString('base64'), encoding: 'utf8' });
  assert.equal(validation.status, 0, validation.stderr);
});

test('buildEpub removes XML-forbidden code points from generated chapters', () => {
  const forbidden = String.fromCodePoint(1, 0xfffe, 0xffff);
  const epub = converter.buildEpub('Safe', [{ path: 'README.md', markdown: `Before${forbidden}After` }]);
  const validation = spawnSync('python3', ['-c', [
    'import base64,io,sys,zipfile,xml.etree.ElementTree as ET',
    'book=zipfile.ZipFile(io.BytesIO(base64.b64decode(sys.stdin.read())))',
    '[ET.fromstring(book.read(name)) for name in book.namelist() if name.endswith((".xml",".opf",".xhtml"))]',
    'chapter=ET.fromstring(book.read("OEBPS/chapter1.xhtml"))',
    'assert "BeforeAfter" in "".join(chapter.itertext())',
  ].join(';')], { input: Buffer.from(epub).toString('base64'), encoding: 'utf8' });
  assert.equal(validation.status, 0, validation.stderr);
});
