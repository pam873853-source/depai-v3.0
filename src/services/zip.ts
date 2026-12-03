import yauzl from 'yauzl';
import yazl from 'yazl';
import { env } from '../config/env.js';
import { HttpError } from '../lib/http.js';
import { sha256 } from '../lib/crypto.js';
import { safePath, isProbablyText } from './workspace.js';

export type ExtractedFile = { path: string; data: Buffer };
export type ExtractResult = { files: ExtractedFile[]; skipped: { path: string; reason: string }[]; entryCount: number; totalBytes: number; stripPrefix: string | null };

const BLOCKED_EXT = new Set(['exe', 'dll', 'so', 'dylib', 'bat', 'cmd', 'com', 'msi', 'scr', 'pif', 'vbs', 'vbe', 'jse', 'wsf', 'wsh', 'cpl', 'jar', 'apk', 'app', 'deb', 'rpm', 'dmg', 'iso', 'bin', 'sys', 'lnk']);
const IGNORED_DIRS = /(^|\/)(node_modules|\.git|__MACOSX|\.next|\.vercel|\.turbo|\.cache|dist-ssr|\.venv|venv|__pycache__)(\/|$)/;
const IGNORED_FILES = /(^|\/)(\.DS_Store|Thumbs\.db|desktop\.ini)$/;
const ZIP_MAGIC = [Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from([0x50, 0x4b, 0x05, 0x06])];
const MAX_RATIO = 200; // compression ratio above which an entry is treated as a zip bomb

export function looksLikeZip(buf: Buffer) { return ZIP_MAGIC.some((m) => buf.subarray(0, 4).equals(m)); }

/**
 * Safely extracts a ZIP held in memory. Protections:
 * ZIP-slip / traversal, absolute paths, symlinks, zip bombs (ratio + total + per-file limits,
 * actual-size validation by yauzl), entry count limit, executable/binary blocklist, encrypted entries.
 * Nothing is executed — files are only stored in the isolated project workspace.
 */
export async function extractZip(buf: Buffer, limits = {
  maxEntries: env.ZIP_MAX_ENTRIES, maxTotal: env.ZIP_MAX_EXTRACTED_MB * 1024 * 1024, maxFile: env.ZIP_MAX_FILE_MB * 1024 * 1024,
}): Promise<ExtractResult> {
  if (!looksLikeZip(buf)) throw new HttpError(415, 'File is not a valid ZIP archive', 'invalid_zip');
  const zip: yauzl.ZipFile = await new Promise((res, rej) =>
    yauzl.fromBuffer(buf, { lazyEntries: true, decodeStrings: true, validateEntrySizes: true, strictFileNames: false }, (e, z) => (e ? rej(new HttpError(415, `Corrupt ZIP: ${e.message}`, 'invalid_zip')) : res(z!))));
  if (zip.entryCount > limits.maxEntries) { zip.close(); throw new HttpError(413, `ZIP has ${zip.entryCount} entries (limit ${limits.maxEntries})`, 'zip_too_many_entries'); }

  const files: ExtractedFile[] = []; const skipped: ExtractResult['skipped'] = [];
  let total = 0;
  await new Promise<void>((resolve, reject) => {
    const fail = (e: Error) => { try { zip.close(); } catch {} reject(e); };
    zip.on('error', (e) => fail(/invalid relative path|absolute path|invalid characters/i.test(e.message)
      ? new HttpError(422, `Unsafe path in ZIP rejected (path traversal): ${e.message}`, 'zip_slip')
      : new HttpError(415, `Corrupt ZIP: ${e.message}`, 'invalid_zip')));
    zip.on('end', () => resolve());
    zip.on('entry', (entry: yauzl.Entry) => {
      const name = entry.fileName;
      const isDir = /\/$/.test(name);
      const mode = (entry.externalFileAttributes >>> 16) & 0o170000;
      const skip = (reason: string) => { skipped.push({ path: name.slice(0, 300), reason }); zip.readEntry(); };
      let rel: string;
      try { rel = safePath(name); } catch { return fail(new HttpError(422, `Unsafe path in ZIP rejected (path traversal): ${name.slice(0, 200)}`, 'zip_slip')); }
      if (isDir) return zip.readEntry();
      if (mode === 0o120000) return skip('symlink not allowed');
      if (mode !== 0 && mode !== 0o100000) return skip('special file not allowed');
      if ((entry.generalPurposeBitFlag & 0x1) !== 0) return skip('encrypted entry');
      if (IGNORED_DIRS.test(rel) || IGNORED_FILES.test(rel)) return skip('ignored (dependency/VCS/OS metadata)');
      const ext = rel.split('.').pop()?.toLowerCase() || '';
      if (BLOCKED_EXT.has(ext)) return skip('blocked executable/binary type');
      if (entry.uncompressedSize > limits.maxFile) return skip(`file larger than ${Math.round(limits.maxFile / 1048576)} MB`);
      if (entry.compressedSize > 0 && entry.uncompressedSize / entry.compressedSize > MAX_RATIO && entry.uncompressedSize > 1024 * 1024)
        return fail(new HttpError(422, `Suspicious compression ratio in ${rel} (possible ZIP bomb)`, 'zip_bomb'));
      if (total + entry.uncompressedSize > limits.maxTotal) return fail(new HttpError(413, `Extracted size exceeds ${Math.round(limits.maxTotal / 1048576)} MB limit`, 'zip_too_large'));
      zip.openReadStream(entry, (err, stream) => {
        if (err || !stream) return fail(new HttpError(415, `Cannot read ${rel}: ${err?.message}`, 'invalid_zip'));
        const chunks: Buffer[] = []; let n = 0;
        stream.on('data', (c: Buffer) => {
          n += c.length;
          if (n > limits.maxFile || total + n > limits.maxTotal) { stream.destroy(); fail(new HttpError(413, 'Entry exceeded size limit while extracting', 'zip_too_large')); }
          else chunks.push(c);
        });
        stream.on('error', (e) => fail(new HttpError(415, `Cannot read ${rel}: ${e.message}`, 'invalid_zip')));
        stream.on('end', () => { total += n; files.push({ path: rel, data: Buffer.concat(chunks) }); zip.readEntry(); });
      });
    });
    zip.readEntry();
  });

  // Strip a single shared top-level folder (e.g. "my-project/…" or GitHub's "owner-repo-sha/…").
  let stripPrefix: string | null = null;
  const tops = new Set(files.map((f) => f.path.split('/')[0]));
  if (files.length > 0 && tops.size === 1 && files.every((f) => f.path.includes('/'))) {
    stripPrefix = [...tops][0] + '/';
    for (const f of files) f.path = f.path.slice(stripPrefix.length);
  }
  return { files, skipped, entryCount: zip.entryCount, totalBytes: total, stripPrefix };
}

/** Files excluded from exported ZIPs: secrets, dependencies, VCS data and temp files. */
export function isExcludedFromExport(p: string): string | null {
  if (/(^|\/)\.env(\..*)?$/.test(p) && !/\.env\.(example|sample|template)$/.test(p)) return 'secret (.env)';
  if (/(^|\/)(id_rsa|id_ed25519|.*\.pem|.*\.key|\.npmrc|\.pypirc|credentials\.json)$/.test(p)) return 'possible secret';
  if (IGNORED_DIRS.test(p)) return 'dependency/VCS directory';
  if (/(^|\/)(\.DS_Store|Thumbs\.db)$|\.(log|tmp|swp)$/.test(p)) return 'temporary file';
  return null;
}

export async function buildZip(rootName: string, files: { path: string; content: string; encoding: 'utf8' | 'base64' }[]) {
  const z = new yazl.ZipFile();
  const excluded: { path: string; reason: string }[] = []; let count = 0;
  const mtime = new Date();
  for (const f of files) {
    const reason = isExcludedFromExport(f.path);
    if (reason) { excluded.push({ path: f.path, reason }); continue; }
    z.addBuffer(Buffer.from(f.content ?? '', f.encoding === 'base64' ? 'base64' : 'utf8'), `${rootName}/${f.path}`, { mtime, mode: 0o100644 });
    count++;
  }
  z.end();
  const chunks: Buffer[] = [];
  await new Promise<void>((res, rej) => { z.outputStream.on('data', (c: Buffer) => chunks.push(c)).on('end', () => res()).on('error', rej); });
  const buf = Buffer.concat(chunks);
  return { buffer: buf, count, excluded, sha: sha256(buf) };
}

export { isProbablyText };
