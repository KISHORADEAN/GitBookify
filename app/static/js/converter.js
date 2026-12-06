const API_BASE = 'https://api.github.com';
const RAW_BASE = 'https://raw.githubusercontent.com';
const MAX_FILES = 200;
const MAX_TOTAL_BYTES = 5 * 1024 * 1024;
const MAX_METADATA_BYTES = 1024 * 1024;
const MAX_TREE_BYTES = 8 * 1024 * 1024;
const MARKDOWN_SUFFIXES = ['.md', '.markdown'];
const utf8 = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

export function parseRepoUrl(value) {
  let url;
  try {
    url = new URL(String(value || '').trim());
  } catch {
    throw new Error('Enter a valid GitHub repository URL.');
  }
  if (!['http:', 'https:'].includes(url.protocol)
      || !['github.com', 'www.github.com'].includes(url.hostname.toLowerCase())
      || url.port || url.username || url.password) {
    throw new Error('Only github.com repository URLs are supported.');
  }
  const parts = url.pathname.replace(/^\//, '').replace(/\/$/, '').split('/');
  if (parts.length !== 2) {
    throw new Error('Use a repository URL such as https://github.com/owner/repository.');
  }
  let [owner, repository] = parts;
  if (repository.endsWith('.git')) repository = repository.slice(0, -4);
  const validName = /^[A-Za-z0-9_.-]+$/;
  if (!validName.test(owner) || !validName.test(repository) || ['.', '..'].includes(owner) || ['.', '..'].includes(repository)) {
    throw new Error('The owner or repository name contains unsupported characters.');
  }
  return { owner, repository };
}

function encodeSegment(value) {
  return encodeURIComponent(value).replace(/[!'()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

export function repositoryApiUrl(owner, repository) {
  return `${API_BASE}/repos/${encodeSegment(owner)}/${encodeSegment(repository)}`;
}

export function rawMarkdownUrl(owner, repository, branch, path) {
  return `${RAW_BASE}/${encodeSegment(owner)}/${encodeSegment(repository)}/${encodeSegment(branch)}/${path.split('/').map(encodeSegment).join('/')}`;
}

async function readBounded(response, maxBytes, tooLargeMessage) {
  const length = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(length) && length > maxBytes) throw new Error(tooLargeMessage);
  if (response.body?.getReader) {
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) {
          await reader.cancel();
          throw new Error(tooLargeMessage);
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock?.();
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  }
  throw new Error('GitHub response cannot be safely size-checked in this browser. Try a modern browser.');
}

async function responseError(response) {
  let detail = '';
  try {
    detail = utf8Decoder.decode(await readBounded(response, 4096, 'GitHub returned an oversized error response.'));
  } catch {
    // Keep the status-specific message when the error body is unavailable.
  }
  if (response.status === 404) return new Error('Repository not found. Make sure it is public and the URL is correct.');
  if (response.status === 403 || response.status === 429) {
    let rateLimited = response.status === 429 || response.headers?.get?.('x-ratelimit-remaining') === '0';
    if (!rateLimited) rateLimited = /rate limit/i.test(detail);
    if (rateLimited) {
      const retryAfter = response.headers?.get?.('retry-after');
      return new Error(retryAfter && /^\d+$/.test(retryAfter)
        ? `GitHub rate limit reached. Retry after ${retryAfter} seconds.`
        : 'GitHub rate limit reached. Please try again in a few minutes.');
    }
    return new Error('GitHub denied access. Make sure the repository is public and the URL is correct.');
  }
  return new Error(`GitHub returned HTTP ${response.status}.`);
}

async function requestBytes(fetchImpl, url, maxBytes, tooLargeMessage, accept) {
  let response;
  try {
    response = await fetchImpl(url, { headers: { Accept: accept } });
  } catch {
    throw new Error('Could not reach GitHub. Check the connection and try again.');
  }
  if (!response.ok) throw await responseError(response);
  return readBounded(response, maxBytes, tooLargeMessage);
}

async function requestJson(fetchImpl, url, maxBytes, description, tooLargeMessage) {
  const bytes = await requestBytes(fetchImpl, url, maxBytes, tooLargeMessage, 'application/vnd.github+json');
  let value;
  try {
    value = JSON.parse(utf8Decoder.decode(bytes));
  } catch {
    throw new Error(`GitHub returned an invalid ${description} response.`);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`GitHub returned an invalid ${description} response.`);
  }
  return value;
}

function chapterOrder(path) {
  const lowered = path.toLowerCase();
  const filename = lowered.split('/').at(-1);
  const rootReadme = !lowered.includes('/') && ['readme.md', 'readme.markdown'].includes(filename) ? 0 : 1;
  const readmeFirst = filename.startsWith('readme') ? 0 : 1;
  return [rootReadme, readmeFirst, lowered.split('/').length - 1, lowered];
}

function compareOrder(left, right) {
  const a = chapterOrder(left);
  const b = chapterOrder(right);
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] < b[index]) return -1;
    if (a[index] > b[index]) return 1;
  }
  return 0;
}

function validRepoPath(path) {
  return path.length > 0
    && !path.startsWith('/')
    && !path.includes('\\')
    && !/[\u0000-\u001f\u007f]/.test(path)
    && !path.split('/').some((part) => !part || part === '.' || part === '..');
}

export async function convertRepository(value, { fetchImpl = globalThis.fetch, onProgress = () => {} } = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('This browser does not support repository downloads.');
  const { owner, repository } = parseRepoUrl(value);
  const baseUrl = repositoryApiUrl(owner, repository);
  onProgress({ stage: 'metadata' });
  const metadata = await requestJson(fetchImpl, baseUrl, MAX_METADATA_BYTES, 'repository metadata', 'GitHub returned unexpectedly large repository metadata.');
  if (typeof metadata.default_branch !== 'string' || !metadata.default_branch) {
    throw new Error('GitHub did not provide a default branch for this repository.');
  }
  const treeUrl = `${baseUrl}/git/trees/${encodeSegment(metadata.default_branch)}?recursive=1`;
  onProgress({ stage: 'tree' });
  const tree = await requestJson(fetchImpl, treeUrl, MAX_TREE_BYTES, 'repository file list', 'GitHub returned an unexpectedly large repository file list.');
  if (tree.truncated) throw new Error('GitHub returned an incomplete repository file list. Try a smaller repository.');
  if (!Array.isArray(tree.tree)) throw new Error('GitHub returned an invalid repository file list.');

  const paths = [];
  for (const item of tree.tree) {
    if (!item || typeof item !== 'object' || typeof item.path !== 'string' || typeof item.type !== 'string') {
      throw new Error('GitHub returned an invalid repository file list.');
    }
    if (!validRepoPath(item.path)) throw new Error('GitHub returned an invalid repository file path.');
    if (item.type === 'blob' && item.mode !== '120000' && MARKDOWN_SUFFIXES.some((suffix) => item.path.toLowerCase().endsWith(suffix))) {
      paths.push(item.path);
    }
  }
  if (!paths.length) throw new Error('This repository has no Markdown files to turn into a book.');
  paths.sort(compareOrder);
  if (paths.length > MAX_FILES) {
    throw new Error(`This repository has more than ${MAX_FILES} Markdown files. GitBookify supports up to ${MAX_FILES} chapters; use a smaller repository.`);
  }

  const chapters = [];
  let totalBytes = 0;
  for (const [index, path] of paths.entries()) {
    onProgress({ stage: 'markdown', completed: index + 1, total: paths.length });
    const url = rawMarkdownUrl(owner, repository, metadata.default_branch, path);
    const remaining = MAX_TOTAL_BYTES - totalBytes;
    const bytes = await requestBytes(fetchImpl, url, remaining, 'This repository\'s Markdown is larger than the 5 MiB limit.', 'text/plain');
    totalBytes += bytes.byteLength;
    chapters.push({ path, markdown: utf8Decoder.decode(bytes) });
  }
  onProgress({ stage: 'assemble' });
  const title = typeof metadata.name === 'string' && metadata.name ? metadata.name : repository;
  return { filename: `${repository}.epub`, epub: buildEpub(title, chapters) };
}

function xmlEscape(value) {
  let safe = '';
  for (const character of String(value)) {
    const point = character.codePointAt(0);
    if (point === 0x9 || point === 0xa || point === 0xd
        || (point >= 0x20 && point <= 0xd7ff)
        || (point >= 0xe000 && point <= 0xfffd)
        || (point >= 0x10000 && point <= 0x10ffff)) {
      safe += character;
    }
  }
  return safe.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

const safeLink = /^(https?:\/\/|mailto:|#)/i;

function inline(markdown) {
  let text = xmlEscape(markdown);
  text = text.replace(/`([^`]+)`/g, '<code>$1</code>');
  text = text.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, '$1');
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_match, label, target) => (
    safeLink.test(target) ? `<a href="${target}">${label}</a>` : label
  ));
  text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/(?<!\*)\*([^*]+)\*(?!\*)/g, '<em>$1</em>');
  return text;
}

const blockStart = /^(#{1,6}\s|```|\s*[-*+]\s|\s*\d+[.)]\s)/;

export function markdownToXhtml(markdown) {
  const lines = String(markdown).split(/\r?\n/);
  const blocks = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (line.trim().startsWith('```')) {
      const language = line.trim().slice(3).trim();
      index += 1;
      const code = [];
      while (index < lines.length && !lines[index].trim().startsWith('```')) code.push(lines[index++]);
      if (index < lines.length) index += 1;
      const attribute = language ? ` class="language-${xmlEscape(language)}"` : '';
      blocks.push(`<pre><code${attribute}>${xmlEscape(code.join('\n'))}</code></pre>`);
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      blocks.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      index += 1;
      continue;
    }
    if (/^\s*[-*+]\s+/.test(line)) {
      const items = [];
      while (index < lines.length && /^\s*[-*+]\s+/.test(lines[index])) items.push(lines[index++].replace(/^\s*[-*+]\s+/, ''));
      blocks.push(`<ul>${items.map((item) => `<li>${inline(item)}</li>`).join('')}</ul>`);
      continue;
    }
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items = [];
      while (index < lines.length && /^\s*\d+[.)]\s+/.test(lines[index])) items.push(lines[index++].replace(/^\s*\d+[.)]\s+/, ''));
      blocks.push(`<ol>${items.map((item) => `<li>${inline(item)}</li>`).join('')}</ol>`);
      continue;
    }
    if (!line.trim()) {
      index += 1;
      continue;
    }
    const paragraph = [];
    while (index < lines.length && lines[index].trim() && !blockStart.test(lines[index])) paragraph.push(lines[index++].trim());
    blocks.push(`<p>${inline(paragraph.join(' '))}</p>`);
  }
  return blocks.join('\n');
}

function chapterLabel(path) {
  const name = path.split('/').at(-1).replace(/\.(md|markdown)$/i, '');
  return name.replace(/[-_]/g, ' ').trim() || path;
}

const xhtml = (title, body) => `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en"><head><title>${xmlEscape(title)}</title></head><body>${body}</body></html>\n`;

function crcTable() {
  return Array.from({ length: 256 }, (_, value) => {
    let crc = value;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc & 1) ? (0xedb88320 ^ (crc >>> 1)) : (crc >>> 1);
    return crc >>> 0;
  });
}
const CRC_TABLE = crcTable();

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function zipStored(files) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  const stamp = new Date();
  const dosTime = (stamp.getHours() << 11) | (stamp.getMinutes() << 5) | Math.floor(stamp.getSeconds() / 2);
  const dosDate = ((Math.max(1980, stamp.getFullYear()) - 1980) << 9) | ((stamp.getMonth() + 1) << 5) | stamp.getDate();
  const put16 = (view, position, value) => view.setUint16(position, value, true);
  const put32 = (view, position, value) => view.setUint32(position, value, true);

  for (const file of files) {
    const name = utf8.encode(file.name);
    const data = file.data instanceof Uint8Array ? file.data : utf8.encode(file.data);
    const checksum = crc32(data);
    const local = new Uint8Array(30 + name.length + data.length);
    const localView = new DataView(local.buffer);
    put32(localView, 0, 0x04034b50);
    put16(localView, 4, 20);
    put16(localView, 6, 0x0800);
    put16(localView, 8, 0);
    put16(localView, 10, dosTime);
    put16(localView, 12, dosDate);
    put32(localView, 14, checksum);
    put32(localView, 18, data.length);
    put32(localView, 22, data.length);
    put16(localView, 26, name.length);
    put16(localView, 28, 0);
    local.set(name, 30);
    local.set(data, 30 + name.length);
    localParts.push(local);

    const central = new Uint8Array(46 + name.length);
    const centralView = new DataView(central.buffer);
    put32(centralView, 0, 0x02014b50);
    put16(centralView, 4, 20);
    put16(centralView, 6, 20);
    put16(centralView, 8, 0x0800);
    put16(centralView, 10, 0);
    put16(centralView, 12, dosTime);
    put16(centralView, 14, dosDate);
    put32(centralView, 16, checksum);
    put32(centralView, 20, data.length);
    put32(centralView, 24, data.length);
    put16(centralView, 28, name.length);
    put16(centralView, 30, 0);
    put16(centralView, 32, 0);
    put16(centralView, 34, 0);
    put16(centralView, 36, 0);
    put32(centralView, 38, 0);
    put32(centralView, 42, offset);
    central.set(name, 46);
    centralParts.push(central);
    offset += local.length;
  }

  const centralSize = centralParts.reduce((size, part) => size + part.length, 0);
  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  put32(endView, 0, 0x06054b50);
  put16(endView, 4, 0);
  put16(endView, 6, 0);
  put16(endView, 8, files.length);
  put16(endView, 10, files.length);
  put32(endView, 12, centralSize);
  put32(endView, 16, offset);
  put16(endView, 20, 0);
  return concatBytes([...localParts, ...centralParts, end]);
}

function concatBytes(parts) {
  const total = parts.reduce((size, part) => size + part.length, 0);
  const result = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

export function readStoredZip(bytes) {
  const entries = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;
  while (offset + 4 <= bytes.length && view.getUint32(offset, true) === 0x04034b50) {
    const flags = view.getUint16(offset + 6, true);
    const compressionMethod = view.getUint16(offset + 8, true);
    const checksum = view.getUint32(offset + 14, true);
    const compressedSize = view.getUint32(offset + 18, true);
    const nameLength = view.getUint16(offset + 26, true);
    const extraLength = view.getUint16(offset + 28, true);
    const name = utf8Decoder.decode(bytes.subarray(offset + 30, offset + 30 + nameLength));
    const start = offset + 30 + nameLength + extraLength;
    entries.push({ name, flags, compressionMethod, crc32: checksum, data: bytes.subarray(start, start + compressedSize) });
    offset = start + compressedSize;
  }
  return entries;
}

export function buildEpub(title, chapters) {
  if (!chapters.length) throw new Error('There are no chapters to put in the book.');
  const identifier = `urn:uuid:${crypto.randomUUID()}`;
  const modified = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const manifest = ['<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>'];
  const spine = [];
  const navigation = [];
  const files = [{ name: 'mimetype', data: 'application/epub+zip' }];
  files.push({
    name: 'META-INF/container.xml',
    data: '<?xml version="1.0" encoding="UTF-8"?>\n<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>\n',
  });
  for (const [index, chapter] of chapters.entries()) {
    const number = index + 1;
    const filename = `chapter${number}.xhtml`;
    manifest.push(`<item id="chapter${number}" href="${filename}" media-type="application/xhtml+xml"/>`);
    spine.push(`<itemref idref="chapter${number}"/>`);
    navigation.push(`<li><a href="${filename}">${xmlEscape(chapterLabel(chapter.path))}</a></li>`);
    files.push({ name: `OEBPS/${filename}`, data: xhtml(chapterLabel(chapter.path), markdownToXhtml(chapter.markdown)) });
  }
  const packageXml = `<?xml version="1.0" encoding="UTF-8"?>\n<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="bookid">${identifier}</dc:identifier><dc:title>${xmlEscape(title)}</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">${modified}</meta></metadata><manifest>${manifest.join('')}</manifest><spine>${spine.join('')}</spine></package>\n`;
  files.splice(2, 0, { name: 'OEBPS/content.opf', data: packageXml });
  files.splice(3, 0, { name: 'OEBPS/nav.xhtml', data: xhtml('Contents', `<nav epub:type="toc"><h1>Contents</h1><ol>${navigation.join('')}</ol></nav>`) });
  return zipStored(files);
}
