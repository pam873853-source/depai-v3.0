import { Hono } from 'hono';
import { z } from 'zod';
import { q, q1, sql, tx } from '../db/client.js';
import { env } from '../config/env.js';
import { audit, bump } from '../lib/audit.js';
import { body, badRequest, HttpError, notFound } from '../lib/http.js';
import { rateLimit } from '../lib/security.js';
import { sha256 } from '../lib/crypto.js';
import { sseResponse } from '../lib/sse.js';
import {
  allFileContents, analyzeProject, createFolder, deletePath, getOwnedProject, listFiles, movePath, readFile,
  refreshProjectStats, renderTree, safePath, snapshotVersion, writeFile, MAX_PROJECT_BYTES,
} from '../services/workspace.js';
import { buildZip, extractZip, isExcludedFromExport } from '../services/zip.js';
import { pendingChanges, pushProject, suggestCommitMessage } from '../services/push.js';
import { gh, parseRepoRef, requireConnection, upsertRepo } from '../services/github.js';
import { runCommand, sandboxStatus } from '../sandbox/index.js';

export const projects = new Hono();

export function slugify(s: string) {
  return s.toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-').slice(0, 100) || 'project';
}

export async function createProject(userId: string, name: string, description = '') {
  const plan = await q1<{ max_projects: number | null }>(sql`SELECT p.max_projects FROM user_subscriptions s JOIN subscription_plans p ON p.id = s.plan_id
    WHERE s.user_id = ${userId} AND s.status IN ('trialing','active','past_due') LIMIT 1`);
  if (plan?.max_projects != null) {
    const n = await q1<{ n: number }>(sql`SELECT count(*)::int AS n FROM projects WHERE user_id = ${userId} AND status <> 'archived'`);
    if ((n?.n ?? 0) >= plan.max_projects) throw new HttpError(402, `Your plan allows ${plan.max_projects} active projects. Archive or delete one first.`, 'plan_limit');
  }
  const base = slugify(name);
  for (let i = 0; i < 50; i++) {
    const slug = i ? `${base}-${i + 1}` : base;
    const r = await q1<any>(sql`INSERT INTO projects (user_id, name, slug, description) VALUES (${userId}, ${name.slice(0, 120)}, ${slug}, ${description}) ON CONFLICT (user_id, slug) DO NOTHING RETURNING *`);
    if (r) { await audit(null, userId, 'project.created', { type: 'project', id: r.id }); return r; }
  }
  throw badRequest('Could not allocate a unique project slug');
}

/** Stores extracted ZIP files into a project, records zip_uploads + analysis. Never executes anything. */
export async function importZipInto(userId: string, projectId: string | null, fileName: string, buf: Buffer, opts: { newProjectName?: string; replace?: boolean } = {}) {
  await bump(userId, 'zip_uploads');
  const up = await q1<{ id: string }>(sql`INSERT INTO zip_uploads (user_id, project_id, file_name, size_bytes, sha256, status) VALUES (${userId}, ${projectId}, ${fileName.slice(0, 255)}, ${buf.length}, ${sha256(buf)}, 'processing') RETURNING id`);
  try {
    const ex = await extractZip(buf);
    if (!ex.files.length) throw new HttpError(422, 'ZIP contains no importable files', 'zip_empty');
    let pid = projectId;
    if (!pid) pid = (await createProject(userId, opts.newProjectName || fileName.replace(/\.zip$/i, '') || 'Imported project', `Imported from ${fileName}`)).id;
    if (opts.replace) await q(sql`DELETE FROM project_files WHERE project_id = ${pid}`);
    const changes: { path: string; action: string }[] = [];
    for (const f of ex.files) {
      const r = await writeFile(pid!, f.path, f.data, 'zip', { skipStats: true });
      if (r.action !== 'unchanged') changes.push({ path: r.path, action: r.action });
    }
    await refreshProjectStats(pid!);
    const proj = await q1<{ total_bytes: string }>(sql`SELECT total_bytes FROM projects WHERE id = ${pid}`);
    if (Number(proj?.total_bytes) > MAX_PROJECT_BYTES) throw new HttpError(413, 'Project exceeds storage limit after import');
    const analysis = await analyzeProject(pid!);
    await q(sql`UPDATE projects SET language = coalesce(${analysis.primary_language}, language), framework = coalesce(${analysis.frameworks[0] ?? null}, framework) WHERE id = ${pid}`);
    await q(sql`UPDATE zip_uploads SET status = 'extracted', project_id = ${pid}, entry_count = ${ex.entryCount}, extracted_count = ${ex.files.length},
      extracted_bytes = ${ex.totalBytes}, skipped = ${JSON.stringify(ex.skipped.slice(0, 500))}::jsonb, analysis = ${JSON.stringify({ ...analysis, strip_prefix: ex.stripPrefix })}::jsonb WHERE id = ${up!.id}`);
    await snapshotVersion(pid!, userId, 'zip', `Imported ${fileName}`, changes);
    await audit(null, userId, 'zip.imported', { type: 'project', id: pid! }, { file: fileName, files: ex.files.length, skipped: ex.skipped.length });
    return { upload_id: up!.id, project_id: pid!, extracted: ex.files.length, skipped: ex.skipped, analysis };
  } catch (e: any) {
    await q(sql`UPDATE zip_uploads SET status = 'rejected', rejection_reason = ${String(e.message).slice(0, 1000)} WHERE id = ${up!.id}`);
    throw e;
  }
}

async function readUpload(c: any, field = 'file', maxMb = env.ZIP_MAX_UPLOAD_MB) {
  const len = Number(c.req.header('content-length') || 0);
  if (len > maxMb * 1024 * 1024 + 64 * 1024) throw new HttpError(413, `Upload exceeds ${maxMb} MB limit`, 'too_large');
  const form = await c.req.parseBody({ all: true });
  const f = form[field];
  const file = Array.isArray(f) ? f[0] : f;
  if (!file || typeof file === 'string') throw badRequest(`Missing "${field}" file`);
  if (file.size > maxMb * 1024 * 1024) throw new HttpError(413, `Upload exceeds ${maxMb} MB limit`, 'too_large');
  return { file: file as File, form };
}

/* ---------------------------------- CRUD ---------------------------------- */
projects.get('/', async (c) => {
  const u = c.get('user');
  const rows = await q(sql`SELECT p.id, p.name, p.slug, p.description, p.language, p.framework, p.status, p.github_full_name, p.github_branch, p.total_files, p.total_bytes,
      p.last_activity_at, p.created_at, p.updated_at,
      (SELECT status FROM agent_runs r WHERE r.project_id = p.id ORDER BY created_at DESC LIMIT 1) AS last_run_status,
      (SELECT created_at FROM github_commits g WHERE g.project_id = p.id ORDER BY created_at DESC LIMIT 1) AS last_push_at
    FROM projects p WHERE p.user_id = ${u.id} ${c.req.query('archived') === 'true' ? sql`` : sql`AND p.status <> 'archived'`} ORDER BY p.last_activity_at DESC LIMIT 500`);
  return c.json({ projects: rows });
});

projects.post('/', async (c) => {
  const u = c.get('user');
  const b = await body(c, z.object({ name: z.string().trim().min(1).max(120), description: z.string().max(2000).default('') }));
  const p = await createProject(u.id, b.name, b.description);
  return c.json({ project: p }, 201);
});

projects.get('/:id', async (c) => {
  const u = c.get('user');
  const p = await getOwnedProject(u.id, c.req.param('id'));
  delete p.github_last_manifest;
  return c.json({ project: p, sandbox: sandboxStatus() });
});

projects.patch('/:id', async (c) => {
  const u = c.get('user');
  await getOwnedProject(u.id, c.req.param('id'));
  const b = await body(c, z.object({ name: z.string().trim().min(1).max(120).optional(), description: z.string().max(2000).optional(), status: z.enum(['draft', 'active', 'archived']).optional() }));
  await q(sql`UPDATE projects SET name = coalesce(${b.name ?? null}, name), description = coalesce(${b.description ?? null}, description),
    status = coalesce(${b.status ?? null}::project_status, status) WHERE id = ${c.req.param('id')}`);
  return c.json({ ok: true });
});

projects.delete('/:id', async (c) => {
  const u = c.get('user');
  const p = await getOwnedProject(u.id, c.req.param('id'));
  await q(sql`DELETE FROM projects WHERE id = ${p.id}`);
  await audit(c, u.id, 'project.deleted', { type: 'project', id: p.id }, { name: p.name });
  return c.json({ ok: true });
});

projects.post('/:id/duplicate', async (c) => {
  const u = c.get('user');
  const src = await getOwnedProject(u.id, c.req.param('id'));
  const copy = await createProject(u.id, `${src.name} (copy)`, src.description);
  await q(sql`INSERT INTO project_files (project_id, path, is_directory, content, encoding, size_bytes, sha256, mime_type, created_by)
    SELECT ${copy.id}, path, is_directory, content, encoding, size_bytes, sha256, mime_type, created_by FROM project_files WHERE project_id = ${src.id}`);
  await q(sql`UPDATE projects SET language = ${src.language}, framework = ${src.framework} WHERE id = ${copy.id}`);
  await refreshProjectStats(copy.id);
  await snapshotVersion(copy.id, u.id, 'user', `Duplicated from ${src.name}`, []);
  return c.json({ project: copy }, 201);
});

projects.get('/:id/analysis', async (c) => {
  const u = c.get('user');
  await getOwnedProject(u.id, c.req.param('id'));
  return c.json({ analysis: await analyzeProject(c.req.param('id')) });
});

/* --------------------------------- FILES ---------------------------------- */
projects.get('/:id/files', async (c) => {
  const u = c.get('user');
  await getOwnedProject(u.id, c.req.param('id'));
  const files = await listFiles(c.req.param('id'));
  return c.json({ files, tree: c.req.query('tree') === 'text' ? renderTree(files, 2000) : undefined });
});

projects.get('/:id/file', async (c) => {
  const u = c.get('user');
  await getOwnedProject(u.id, c.req.param('id'));
  const f = await readFile(c.req.param('id'), c.req.query('path') || '');
  return c.json({ file: f });
});

projects.get('/:id/raw', async (c) => {
  const u = c.get('user');
  await getOwnedProject(u.id, c.req.param('id'));
  const f: any = await readFile(c.req.param('id'), c.req.query('path') || '');
  const buf = Buffer.from(f.content ?? '', f.encoding === 'base64' ? 'base64' : 'utf8');
  return new Response(buf, { headers: { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="${f.path.split('/').pop()!.replace(/"/g, '')}"`, 'X-Content-Type-Options': 'nosniff' } });
});

projects.put('/:id/file', async (c) => {
  const u = c.get('user');
  await getOwnedProject(u.id, c.req.param('id'));
  const b = await body(c, z.object({ path: z.string().min(1).max(1024), content: z.string().max(5 * 1024 * 1024) }));
  const r = await writeFile(c.req.param('id'), b.path, b.content, 'user');
  if (r.action !== 'unchanged') await snapshotVersion(c.req.param('id'), u.id, 'user', `Edited ${r.path}`, [{ path: r.path, action: r.action }]);
  return c.json({ ok: true, result: r });
});

projects.post('/:id/folder', async (c) => {
  const u = c.get('user');
  await getOwnedProject(u.id, c.req.param('id'));
  const b = await body(c, z.object({ path: z.string().min(1).max(1024) }));
  await createFolder(c.req.param('id'), b.path, 'user');
  return c.json({ ok: true, path: safePath(b.path) });
});

projects.post('/:id/move', async (c) => {
  const u = c.get('user');
  await getOwnedProject(u.id, c.req.param('id'));
  const b = await body(c, z.object({ from: z.string().min(1), to: z.string().min(1) }));
  const r = await movePath(c.req.param('id'), b.from, b.to);
  await snapshotVersion(c.req.param('id'), u.id, 'user', `Moved ${b.from} → ${b.to}`, [{ path: b.to, action: 'moved' }]);
  return c.json({ ok: true, result: r });
});

projects.delete('/:id/file', async (c) => {
  const u = c.get('user');
  await getOwnedProject(u.id, c.req.param('id'));
  const p = c.req.query('path') || '';
  const r = await deletePath(c.req.param('id'), p);
  await snapshotVersion(c.req.param('id'), u.id, 'user', `Deleted ${p}`, [{ path: p, action: 'deleted' }]);
  return c.json({ ok: true, result: r });
});

/** Upload individual files (project files / source code / documents) into a folder of the project. */
projects.post('/:id/upload', async (c) => {
  const u = c.get('user');
  await getOwnedProject(u.id, c.req.param('id'));
  await rateLimit(`upload:${u.id}`, 60, 600);
  const len = Number(c.req.header('content-length') || 0);
  if (len > env.ZIP_MAX_UPLOAD_MB * 1024 * 1024) throw new HttpError(413, 'Upload too large');
  const form = await c.req.parseBody({ all: true });
  const dir = typeof form.dir === 'string' && form.dir.trim() ? safePath(form.dir) + '/' : '';
  const list = ([] as any[]).concat(form.files ?? form.file ?? []).filter((f) => typeof f !== 'string') as File[];
  if (!list.length) throw badRequest('No files uploaded');
  const out = [];
  for (const f of list.slice(0, 200)) {
    const name = (f as any).name || 'file';
    const rel = safePath(dir + name.replace(/^.*[\\/]/, ''));
    const ext = rel.split('.').pop()?.toLowerCase() || '';
    if (['exe', 'dll', 'so', 'dylib', 'bat', 'cmd', 'msi', 'scr', 'com', 'jar', 'apk'].includes(ext)) { out.push({ path: rel, skipped: 'blocked executable type' }); continue; }
    out.push(await writeFile(c.req.param('id'), rel, Buffer.from(await f.arrayBuffer()), 'user'));
  }
  await snapshotVersion(c.req.param('id'), u.id, 'user', `Uploaded ${out.length} file(s)`, out.filter((o: any) => o.action).map((o: any) => ({ path: o.path, action: o.action })));
  return c.json({ ok: true, files: out });
});

/* -------------------------------- VERSIONS -------------------------------- */
projects.get('/:id/versions', async (c) => {
  const u = c.get('user');
  await getOwnedProject(u.id, c.req.param('id'));
  return c.json({ versions: await q(sql`SELECT id, version_number, source, summary, changes, agent_run_id, created_at FROM project_versions WHERE project_id = ${c.req.param('id')} ORDER BY version_number DESC LIMIT 100`) });
});

/* ---------------------------------- RUNS ---------------------------------- */
projects.get('/:id/runs', async (c) => {
  const u = c.get('user');
  await getOwnedProject(u.id, c.req.param('id'));
  return c.json({ runs: await q(sql`SELECT r.id, r.status, r.mode, r.engine, r.prompt, r.step_count, r.files_changed, r.summary, r.error, r.created_at, r.finished_at, m.display_name AS model
    FROM agent_runs r LEFT JOIN ai_models m ON m.id = r.model_id WHERE r.project_id = ${c.req.param('id')} AND r.user_id = ${u.id} ORDER BY r.created_at DESC LIMIT 50`) });
});

/* -------------------------------- TERMINAL -------------------------------- */
projects.post('/:id/terminal', async (c) => {
  const u = c.get('user');
  await getOwnedProject(u.id, c.req.param('id'));
  await rateLimit(`term:${u.id}`, 120, 3600);
  const b = await body(c, z.object({ command: z.string().trim().min(1).max(4000), cwd: z.string().max(500).optional(), timeout_ms: z.number().int().min(1000).max(600000).optional() }));
  const st = sandboxStatus();
  if (!st.configured) throw new HttpError(412, 'No execution sandbox is configured. Set SANDBOX_PROVIDER=e2b and SANDBOX_API_KEY to enable the terminal.', 'sandbox_not_configured');
  const pid = c.req.param('id');
  return sseResponse(async (w) => {
    w.send('status', { message: `Running in ${st.provider} sandbox`, provider: st.provider });
    try {
      const r = await runCommand(u.id, pid, b.command, { cwd: b.cwd ? safePath(b.cwd) : undefined, timeoutMs: b.timeout_ms, initiatedBy: 'user', onOutput: (chunk, stream) => w.send('output', { stream, chunk }) });
      if (r.changed.length || r.deleted.length) await snapshotVersion(pid, u.id, 'user', `Terminal: ${b.command.slice(0, 120)}`, [...r.changed.map((p) => ({ path: p, action: 'updated' })), ...r.deleted.map((p) => ({ path: p, action: 'deleted' }))]);
      w.send('exit', { exit_code: r.exitCode, duration_ms: r.durationMs, changed: r.changed, deleted: r.deleted, log_id: r.logId, timed_out: (r as any).timedOut ?? false });
    } catch (e: any) { w.send('error', { message: e.message }); }
  }, c.req.raw.signal);
});

projects.get('/:id/terminal/history', async (c) => {
  const u = c.get('user');
  await getOwnedProject(u.id, c.req.param('id'));
  return c.json({ logs: await q(sql`SELECT id, command, cwd, exit_code, left(stdout, 20000) AS stdout, left(stderr, 20000) AS stderr, duration_ms, initiated_by, created_at
    FROM terminal_logs WHERE project_id = ${c.req.param('id')} ORDER BY created_at DESC LIMIT 50`) });
});

projects.get('/:id/builds', async (c) => {
  const u = c.get('user');
  await getOwnedProject(u.id, c.req.param('id'));
  return c.json({ builds: await q(sql`SELECT id, kind, status, command, right(output, 20000) AS output, duration_ms, agent_run_id, created_at FROM build_logs WHERE project_id = ${c.req.param('id')} ORDER BY created_at DESC LIMIT 50`) });
});

/* ---------------------------------- TASKS --------------------------------- */
projects.get('/:id/tasks', async (c) => {
  const u = c.get('user');
  await getOwnedProject(u.id, c.req.param('id'));
  return c.json({ tasks: await q(sql`SELECT * FROM project_tasks WHERE project_id = ${c.req.param('id')} AND user_id = ${u.id} ORDER BY position, created_at`) });
});

/* ----------------------------------- ZIP ---------------------------------- */
/** Import a ZIP into a NEW project. */
projects.post('/import-zip', async (c) => {
  const u = c.get('user');
  await rateLimit(`zip:${u.id}`, 20, 3600);
  const { file, form } = await readUpload(c);
  if (!/\.zip$/i.test((file as any).name || '') && !/zip/.test(file.type || '')) throw new HttpError(415, 'Only .zip files are accepted', 'invalid_zip');
  const r = await importZipInto(u.id, null, (file as any).name || 'upload.zip', Buffer.from(await file.arrayBuffer()), { newProjectName: typeof form.name === 'string' ? form.name : undefined });
  return c.json(r, 201);
});

/** Import a ZIP into an EXISTING project (merge or replace). */
projects.post('/:id/import-zip', async (c) => {
  const u = c.get('user');
  await getOwnedProject(u.id, c.req.param('id'));
  await rateLimit(`zip:${u.id}`, 20, 3600);
  const { file, form } = await readUpload(c);
  if (!/\.zip$/i.test((file as any).name || '') && !/zip/.test(file.type || '')) throw new HttpError(415, 'Only .zip files are accepted', 'invalid_zip');
  const r = await importZipInto(u.id, c.req.param('id'), (file as any).name || 'upload.zip', Buffer.from(await file.arrayBuffer()), { replace: form.replace === 'true' });
  return c.json(r, 201);
});

/** Preview what an export would contain. */
projects.get('/:id/export/preview', async (c) => {
  const u = c.get('user');
  await getOwnedProject(u.id, c.req.param('id'));
  const files = await listFiles(c.req.param('id'));
  const inc: any[] = []; const exc: any[] = [];
  for (const f of files.filter((f) => !f.is_directory)) { const r = isExcludedFromExport(f.path); (r ? exc : inc).push(r ? { path: f.path, reason: r } : { path: f.path, size: Number(f.size_bytes) }); }
  return c.json({ included: inc, excluded: exc, total_bytes: inc.reduce((s, f) => s + f.size, 0) });
});

projects.get('/:id/export', async (c) => {
  const u = c.get('user');
  const p = await getOwnedProject(u.id, c.req.param('id'));
  await rateLimit(`export:${u.id}`, 60, 3600);
  const files = await allFileContents(p.id);
  const z = await buildZip(p.slug, files.map((f) => ({ path: f.path, content: f.content ?? '', encoding: f.encoding })));
  const name = `${p.slug}.zip`;
  await q(sql`INSERT INTO zip_archives (project_id, user_id, file_name, file_count, size_bytes, sha256, excluded) VALUES (${p.id}, ${u.id}, ${name}, ${z.count}, ${z.buffer.length}, ${z.sha}, ${JSON.stringify(z.excluded)}::jsonb)`);
  await audit(c, u.id, 'zip.exported', { type: 'project', id: p.id }, { files: z.count, bytes: z.buffer.length });
  return new Response(new Uint8Array(z.buffer), { headers: { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${name}"`, 'Content-Length': String(z.buffer.length), 'X-Zip-Sha256': z.sha, 'X-Zip-File-Count': String(z.count) } });
});

/* --------------------------------- GITHUB --------------------------------- */
projects.post('/:id/github/link', async (c) => {
  const u = c.get('user');
  const p = await getOwnedProject(u.id, c.req.param('id'));
  const b = await body(c, z.object({ repo: z.string().min(3).max(300), branch: z.string().max(255).optional() }));
  const ref = parseRepoRef(b.repo);
  if (!ref) throw badRequest('Invalid repository. Use owner/repo or a github.com URL.');
  const conn = await requireConnection(u.id, true);
  const r = await gh(conn.token, `/repos/${ref.owner}/${ref.repo}`);
  if (!r.permissions?.push) throw new HttpError(403, `Your GitHub account has no push access to ${r.full_name}`, 'no_push_access');
  const repoId = await upsertRepo(u.id, conn.id, r);
  await q(sql`UPDATE projects SET github_repository_id = ${repoId}, github_full_name = ${r.full_name}, github_branch = ${b.branch || ref.branch || r.default_branch || 'main'},
    github_push_authorized = false, github_last_manifest = ${p.github_full_name === r.full_name ? sql`github_last_manifest` : sql`NULL`} WHERE id = ${p.id}`);
  await audit(c, u.id, 'github.project_linked', { type: 'project', id: p.id }, { repo: r.full_name });
  return c.json({ ok: true, full_name: r.full_name, branch: b.branch || ref.branch || r.default_branch });
});

projects.delete('/:id/github/link', async (c) => {
  const u = c.get('user');
  const p = await getOwnedProject(u.id, c.req.param('id'));
  await q(sql`UPDATE projects SET github_repository_id = NULL, github_full_name = NULL, github_branch = NULL, github_push_authorized = false, github_last_manifest = NULL WHERE id = ${p.id}`);
  return c.json({ ok: true });
});

projects.get('/:id/github/changes', async (c) => {
  const u = c.get('user');
  const ch = await pendingChanges(u.id, c.req.param('id'));
  const s = await q1<any>(sql`SELECT commit_message_template, push_confirmation, default_branch FROM user_settings WHERE user_id = ${u.id}`);
  const lastRun = await q1<{ summary: string | null }>(sql`SELECT summary FROM agent_runs WHERE project_id = ${ch.project.id} AND status = 'completed' ORDER BY finished_at DESC NULLS LAST LIMIT 1`);
  return c.json({
    repo: ch.project.github_full_name, branch: ch.project.github_branch || s?.default_branch || 'main', authorized: ch.project.github_push_authorized,
    added: ch.added, modified: ch.modified, deleted: ch.deleted,
    suggested_message: suggestCommitMessage(lastRun?.summary ?? null, ch, s?.commit_message_template),
    commits: await q(sql`SELECT commit_sha, message, branch, html_url, files_changed, created_at FROM github_commits WHERE project_id = ${ch.project.id} ORDER BY created_at DESC LIMIT 20`),
  });
});

projects.post('/:id/github/push', async (c) => {
  const u = c.get('user');
  const p = await getOwnedProject(u.id, c.req.param('id'));
  await rateLimit(`push:${u.id}`, 30, 3600);
  const b = await body(c, z.object({ message: z.string().trim().min(1).max(5000), branch: z.string().trim().max(255).regex(/^[\w./-]+$/).optional(),
    create_branch_from: z.string().trim().max(255).optional(), confirm: z.literal(true), remember_authorization: z.boolean().default(false) }));
  if (!p.github_full_name) throw badRequest('Link a GitHub repository first');
  const r = await pushProject(u.id, p.id, { message: b.message, branch: b.branch, createBranchFrom: b.create_branch_from, trigger: 'manual' });
  if (b.remember_authorization) await q(sql`UPDATE projects SET github_push_authorized = true WHERE id = ${p.id}`);
  return c.json({ ok: true, ...r });
});
