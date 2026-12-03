import path from 'node:path/posix';
import { q, q1, sql } from '../db/client.js';
import { sha256 } from '../lib/crypto.js';
import { HttpError, notFound } from '../lib/http.js';

export const MAX_FILE_BYTES = 2 * 1024 * 1024;        // per editable file
export const MAX_PROJECT_BYTES = 200 * 1024 * 1024;   // per project

/** Normalise a relative project path and reject traversal / absolute paths. */
export function safePath(p: string): string {
  if (typeof p !== 'string') throw new HttpError(400, 'Invalid path');
  let s = p.replace(/\\/g, '/').replace(/^\.\/+/, '').trim();
  if (!s || s.includes('\0')) throw new HttpError(400, 'Invalid path');
  if (s.startsWith('/') || /^[a-zA-Z]:/.test(s)) throw new HttpError(400, `Absolute paths are not allowed: ${p}`);
  const norm = path.normalize(s).replace(/\/+$/, '');
  if (norm === '.' || norm === '..' || norm.startsWith('../') || norm.split('/').includes('..')) throw new HttpError(400, `Path traversal rejected: ${p}`);
  if (norm.length > 1024) throw new HttpError(400, 'Path too long');
  return norm;
}

export function isProbablyText(buf: Buffer): boolean {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return false;
  try { new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(0, n)); return true; } catch { return n < buf.length; }
}

const MIME: Record<string, string> = { js: 'text/javascript', mjs: 'text/javascript', ts: 'text/typescript', json: 'application/json', html: 'text/html', css: 'text/css', md: 'text/markdown', py: 'text/x-python', sql: 'application/sql', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml', webp: 'image/webp', ico: 'image/x-icon', txt: 'text/plain', yml: 'text/yaml', yaml: 'text/yaml' };
export const mimeOf = (p: string) => MIME[p.split('.').pop()?.toLowerCase() || ''] || 'application/octet-stream';

export async function getOwnedProject(userId: string, projectId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(projectId)) throw notFound('Project not found');
  const p = await q1<any>(sql`SELECT * FROM projects WHERE id = ${projectId} AND user_id = ${userId}`);
  if (!p) throw notFound('Project not found');
  return p;
}

async function ensureParents(projectId: string, filePath: string, by: string) {
  const parts = filePath.split('/');
  for (let i = 1; i < parts.length; i++) {
    const dir = parts.slice(0, i).join('/');
    await q(sql`INSERT INTO project_files (project_id, path, is_directory, created_by) VALUES (${projectId}, ${dir}, true, ${by})
      ON CONFLICT (project_id, path) DO NOTHING`);
  }
}

export async function refreshProjectStats(projectId: string) {
  await q(sql`UPDATE projects SET
    total_files = (SELECT count(*) FROM project_files WHERE project_id = ${projectId} AND NOT is_directory),
    total_bytes = (SELECT coalesce(sum(size_bytes),0) FROM project_files WHERE project_id = ${projectId}),
    last_activity_at = now() WHERE id = ${projectId}`);
}

export type WriteResult = { path: string; action: 'created' | 'updated' | 'unchanged'; size: number; sha: string };

export async function writeFile(projectId: string, rawPath: string, data: string | Buffer, by: 'user' | 'agent' | 'zip' | 'github' | 'sandbox' = 'user', opts: { skipStats?: boolean } = {}): Promise<WriteResult> {
  const p = safePath(rawPath);
  const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
  if (buf.length > MAX_FILE_BYTES * 5) throw new HttpError(413, `File too large: ${p}`);
  const text = typeof data === 'string' || isProbablyText(buf);
  const content = text ? buf.toString('utf8') : buf.toString('base64');
  const sha = sha256(buf);
  const dirClash = await q1(sql`SELECT 1 FROM project_files WHERE project_id = ${projectId} AND path = ${p} AND is_directory`);
  if (dirClash) throw new HttpError(409, `A folder already exists at ${p}`);
  const prev = await q1<{ sha256: string }>(sql`SELECT sha256 FROM project_files WHERE project_id = ${projectId} AND path = ${p}`);
  if (prev?.sha256 === sha) return { path: p, action: 'unchanged', size: buf.length, sha };
  await ensureParents(projectId, p, by);
  await q(sql`INSERT INTO project_files (project_id, path, is_directory, content, encoding, size_bytes, sha256, mime_type, created_by)
    VALUES (${projectId}, ${p}, false, ${content}, ${text ? 'utf8' : 'base64'}, ${buf.length}, ${sha}, ${mimeOf(p)}, ${by})
    ON CONFLICT (project_id, path) DO UPDATE SET content = EXCLUDED.content, encoding = EXCLUDED.encoding, size_bytes = EXCLUDED.size_bytes,
      sha256 = EXCLUDED.sha256, mime_type = EXCLUDED.mime_type`);
  if (!opts.skipStats) await refreshProjectStats(projectId);
  return { path: p, action: prev ? 'updated' : 'created', size: buf.length, sha };
}

export async function createFolder(projectId: string, rawPath: string, by = 'user') {
  const p = safePath(rawPath);
  const clash = await q1(sql`SELECT 1 FROM project_files WHERE project_id = ${projectId} AND path = ${p} AND NOT is_directory`);
  if (clash) throw new HttpError(409, `A file already exists at ${p}`);
  await ensureParents(projectId, `${p}/x`, by);
  return { path: p };
}

export async function readFile(projectId: string, rawPath: string) {
  const p = safePath(rawPath);
  const f = await q1<any>(sql`SELECT path, content, encoding, size_bytes, sha256, mime_type, is_directory, updated_at FROM project_files WHERE project_id = ${projectId} AND path = ${p}`);
  if (!f) throw notFound(`File not found: ${p}`);
  return f;
}

export async function deletePath(projectId: string, rawPath: string) {
  const p = safePath(rawPath);
  const like = p.replace(/[\\%_]/g, (m) => '\\' + m) + '/%';
  const rows = await q<{ path: string }>(sql`DELETE FROM project_files WHERE project_id = ${projectId} AND (path = ${p} OR path LIKE ${like}) RETURNING path`);
  if (!rows.length) throw notFound(`Path not found: ${p}`);
  await refreshProjectStats(projectId);
  return rows.map((r) => r.path);
}

export async function movePath(projectId: string, from: string, to: string) {
  const a = safePath(from), b = safePath(to);
  const exists = await q1(sql`SELECT 1 FROM project_files WHERE project_id = ${projectId} AND (path = ${b} OR path LIKE ${b + '/%'})`);
  if (exists) throw new HttpError(409, `Destination exists: ${b}`);
  const n = await q(sql`UPDATE project_files SET path = ${b} || substr(path, ${a.length + 1})
    WHERE project_id = ${projectId} AND (path = ${a} OR path LIKE ${a.replace(/[\\%_]/g, (m) => '\\' + m) + '/%'}) RETURNING path`);
  if (!n.length) throw notFound(`Path not found: ${a}`);
  await ensureParents(projectId, b, 'user');
  return { from: a, to: b };
}

export async function listFiles(projectId: string) {
  return q<{ path: string; is_directory: boolean; size_bytes: number; sha256: string | null; updated_at: string; encoding: string }>(
    sql`SELECT path, is_directory, size_bytes, sha256, updated_at, encoding FROM project_files WHERE project_id = ${projectId} ORDER BY path`);
}

export async function allFileContents(projectId: string) {
  return q<{ path: string; content: string; encoding: 'utf8' | 'base64'; sha256: string; size_bytes: number }>(
    sql`SELECT path, content, encoding, sha256, size_bytes FROM project_files WHERE project_id = ${projectId} AND NOT is_directory ORDER BY path`);
}

export async function manifest(projectId: string): Promise<Record<string, string>> {
  const rows = await q<{ path: string; sha256: string }>(sql`SELECT path, sha256 FROM project_files WHERE project_id = ${projectId} AND NOT is_directory`);
  return Object.fromEntries(rows.map((r) => [r.path, r.sha256]));
}

/** ASCII tree for agent context and UI summaries. */
export function renderTree(paths: { path: string; is_directory: boolean }[], limit = 400): string {
  const lines: string[] = [];
  for (const f of paths.slice(0, limit)) {
    const depth = f.path.split('/').length - 1;
    lines.push(`${'  '.repeat(depth)}${f.path.split('/').pop()}${f.is_directory ? '/' : ''}`);
  }
  if (paths.length > limit) lines.push(`… (${paths.length - limit} more)`);
  return lines.join('\n');
}

export async function snapshotVersion(projectId: string, userId: string | null, source: string, summary: string, changes: { path: string; action: string }[], runId: string | null = null) {
  const m = await manifest(projectId);
  const row = await q1<{ version_number: number }>(sql`INSERT INTO project_versions (project_id, version_number, source, summary, manifest, changes, agent_run_id, created_by)
    VALUES (${projectId}, (SELECT coalesce(max(version_number),0)+1 FROM project_versions WHERE project_id = ${projectId}), ${source}, ${summary.slice(0, 2000)},
      ${JSON.stringify(m)}::jsonb, ${JSON.stringify(changes.slice(0, 2000))}::jsonb, ${runId}, ${userId}) RETURNING version_number`);
  return row!.version_number;
}

/** Heuristic detection from real file contents (package.json, requirements, etc.). */
export async function analyzeProject(projectId: string) {
  const files = await listFiles(projectId);
  const ext: Record<string, number> = {};
  for (const f of files) if (!f.is_directory) { const e = f.path.includes('.') ? f.path.split('.').pop()!.toLowerCase() : '(none)'; ext[e] = (ext[e] || 0) + 1; }
  const LANG: Record<string, string> = { ts: 'TypeScript', tsx: 'TypeScript', js: 'JavaScript', jsx: 'JavaScript', mjs: 'JavaScript', py: 'Python', go: 'Go', rs: 'Rust', java: 'Java', kt: 'Kotlin', php: 'PHP', rb: 'Ruby', cs: 'C#', cpp: 'C++', c: 'C', swift: 'Swift', dart: 'Dart', html: 'HTML', css: 'CSS', vue: 'Vue', svelte: 'Svelte' };
  const langs: Record<string, number> = {};
  for (const [e, n] of Object.entries(ext)) if (LANG[e]) langs[LANG[e]] = (langs[LANG[e]] || 0) + n;
  const frameworks: string[] = []; const deps: Record<string, string> = {}; const scripts: Record<string, string> = {};
  const pkg = files.find((f) => f.path === 'package.json');
  if (pkg) {
    try {
      const j = JSON.parse((await readFile(projectId, 'package.json')).content);
      Object.assign(deps, j.dependencies || {}, j.devDependencies || {}); Object.assign(scripts, j.scripts || {});
      for (const [k, name] of [['next', 'Next.js'], ['react', 'React'], ['vue', 'Vue'], ['svelte', 'Svelte'], ['express', 'Express'], ['hono', 'Hono'], ['fastify', 'Fastify'], ['@nestjs/core', 'NestJS'], ['vite', 'Vite'], ['prisma', 'Prisma'], ['drizzle-orm', 'Drizzle'], ['tailwindcss', 'Tailwind CSS']] as const)
        if (deps[k]) frameworks.push(name);
    } catch { /* invalid package.json is reported by the agent */ }
  }
  if (files.some((f) => f.path === 'requirements.txt' || f.path === 'pyproject.toml')) frameworks.push('Python project');
  if (files.some((f) => f.path === 'go.mod')) frameworks.push('Go module');
  if (files.some((f) => f.path === 'composer.json')) frameworks.push('PHP Composer');
  const primary = Object.entries(langs).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
  return {
    file_count: files.filter((f) => !f.is_directory).length,
    folder_count: files.filter((f) => f.is_directory).length,
    total_bytes: files.reduce((s, f) => s + Number(f.size_bytes || 0), 0),
    languages: langs, primary_language: primary, frameworks, dependencies: deps, scripts,
    entry_points: files.filter((f) => /^(index|main|server|app)\.(js|ts|py|go|html)$|^src\/(index|main|app|server)\.(js|ts|tsx)$/.test(f.path)).map((f) => f.path),
    config_files: files.filter((f) => /(^|\/)(package\.json|tsconfig\.json|vite\.config\.\w+|next\.config\.\w+|\.env\.example|docker-compose\.ya?ml|Dockerfile|vercel\.json|requirements\.txt|pyproject\.toml|go\.mod)$/.test(f.path)).map((f) => f.path),
    tree: renderTree(files, 200),
  };
}
