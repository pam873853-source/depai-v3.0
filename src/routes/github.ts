import { Hono } from 'hono';
import { z } from 'zod';
import { q, q1, sql } from '../db/client.js';
import { env } from '../config/env.js';
import { audit } from '../lib/audit.js';
import { body, badRequest, HttpError } from '../lib/http.js';
import { rateLimit } from '../lib/security.js';
import { decrypt } from '../lib/crypto.js';
import { downloadZipball, getConnection, gh, parseRepoRef, requireConnection, upsertRepo } from '../services/github.js';
import { importZipInto } from './projects.js';

export const github = new Hono();

github.get('/status', async (c) => {
  const u = c.get('user');
  const conn = await getConnection(u.id);
  const configured = !!(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET);
  if (!conn) return c.json({ configured, connected: false });
  // Verify the token really works (it may have been revoked on GitHub).
  let valid = true; let error: string | null = null;
  try { await gh(conn.token, '/user'); } catch (e: any) { valid = false; error = e.message; }
  return c.json({ configured, connected: true, valid, error, login: conn.login, avatar_url: conn.avatar_url, scopes: conn.scopes, can_push: conn.scopes.includes('repo') || conn.scopes.includes('public_repo'),
    recent: await q(sql`SELECT id, full_name, html_url, default_branch, is_private, can_push, last_synced_at FROM github_repositories WHERE user_id = ${u.id} ORDER BY last_synced_at DESC NULLS LAST LIMIT 10`) });
});

github.post('/disconnect', async (c) => {
  const u = c.get('user');
  const row = await q1<any>(sql`SELECT access_token_encrypted FROM github_connections WHERE user_id = ${u.id}`);
  if (row && env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET) {
    // Revoke the grant on GitHub as well (best effort).
    try {
      await fetch(`https://api.github.com/applications/${env.GITHUB_CLIENT_ID}/grant`, { method: 'DELETE',
        headers: { Authorization: 'Basic ' + Buffer.from(`${env.GITHUB_CLIENT_ID}:${env.GITHUB_CLIENT_SECRET}`).toString('base64'), Accept: 'application/vnd.github+json', 'User-Agent': 'DEPAI-V3' },
        body: JSON.stringify({ access_token: decrypt(row.access_token_encrypted) }) });
    } catch { /* ignore */ }
  }
  await q(sql`DELETE FROM github_connections WHERE user_id = ${u.id}`);
  await q(sql`UPDATE projects SET github_push_authorized = false WHERE user_id = ${u.id}`);
  await audit(c, u.id, 'github.disconnected');
  return c.json({ ok: true });
});

github.get('/repos', async (c) => {
  const u = c.get('user');
  const conn = await requireConnection(u.id, false);
  const page = Math.max(1, Number(c.req.query('page') || 1));
  const list = await gh<any[]>(conn.token, `/user/repos?per_page=50&page=${page}&sort=updated&affiliation=owner,collaborator,organization_member`);
  const s = (c.req.query('search') || '').toLowerCase();
  return c.json({ repos: list.filter((r) => !s || r.full_name.toLowerCase().includes(s)).map((r) => ({ id: r.id, full_name: r.full_name, html_url: r.html_url, private: r.private,
    default_branch: r.default_branch, description: r.description, updated_at: r.updated_at, can_push: !!r.permissions?.push, language: r.language })), page, has_more: list.length === 50 });
});

/** Validate a repo URL / owner/repo and report access level. */
github.post('/check', async (c) => {
  const u = c.get('user');
  const b = await body(c, z.object({ repo: z.string().min(3).max(300) }));
  const ref = parseRepoRef(b.repo);
  if (!ref) throw badRequest('Not a valid GitHub repository URL');
  const conn = await getConnection(u.id);
  if (!conn) return c.json({ ok: false, needs_connection: true, ref });
  try {
    const r = await gh(conn.token, `/repos/${ref.owner}/${ref.repo}`);
    const branches = await gh<any[]>(conn.token, `/repos/${ref.owner}/${ref.repo}/branches?per_page=100`).catch(() => []);
    return c.json({ ok: true, ref, repo: { full_name: r.full_name, private: r.private, default_branch: r.default_branch, can_push: !!r.permissions?.push, html_url: r.html_url, size_kb: r.size },
      branches: branches.map((x) => x.name) });
  } catch (e: any) {
    return c.json({ ok: false, ref, error: e.status === 404 ? 'Repository not found or your account has no access to it' : e.message });
  }
});

github.post('/repos', async (c) => {
  const u = c.get('user');
  await rateLimit(`ghcreate:${u.id}`, 20, 3600);
  const b = await body(c, z.object({ name: z.string().trim().regex(/^[A-Za-z0-9._-]{1,100}$/), description: z.string().max(350).default(''), private: z.boolean().default(true),
    project_id: z.string().uuid().optional() }));
  const conn = await requireConnection(u.id, true);
  const r = await gh(conn.token, '/user/repos', { method: 'POST', body: JSON.stringify({ name: b.name, description: b.description, private: b.private, auto_init: false }) });
  const repoId = await upsertRepo(u.id, conn.id, r);
  if (b.project_id) {
    const p = await q1(sql`UPDATE projects SET github_repository_id = ${repoId}, github_full_name = ${r.full_name}, github_branch = ${r.default_branch || 'main'}, github_push_authorized = false, github_last_manifest = NULL
      WHERE id = ${b.project_id} AND user_id = ${u.id} RETURNING id`);
    if (!p) throw badRequest('Project not found');
  }
  await audit(c, u.id, 'github.repo_created', { type: 'github_repo', id: String(r.id) }, { full_name: r.full_name, private: r.private });
  return c.json({ ok: true, repo: { full_name: r.full_name, html_url: r.html_url, default_branch: r.default_branch || 'main' } }, 201);
});

/** Import a repository into a new DEPAI project (zipball → safe extraction → analysis). */
github.post('/import', async (c) => {
  const u = c.get('user');
  await rateLimit(`ghimport:${u.id}`, 20, 3600);
  const b = await body(c, z.object({ repo: z.string().min(3).max(300), branch: z.string().max(255).optional(), conversation_id: z.string().uuid().optional() }));
  const ref = parseRepoRef(b.repo);
  if (!ref) throw badRequest('Not a valid GitHub repository URL');
  const conn = await requireConnection(u.id, false);
  const r = await gh(conn.token, `/repos/${ref.owner}/${ref.repo}`);
  if (r.size > env.ZIP_MAX_EXTRACTED_MB * 1024) throw new HttpError(413, `Repository is ${Math.round(r.size / 1024)} MB; the import limit is ${env.ZIP_MAX_EXTRACTED_MB} MB`);
  const branch = b.branch || ref.branch || r.default_branch;
  const zip = await downloadZipball(conn.token, ref.owner, ref.repo, branch);
  const res = await importZipInto(u.id, null, `${r.name}.zip`, zip, { newProjectName: r.name });
  const repoId = await upsertRepo(u.id, conn.id, r);
  await q(sql`UPDATE projects SET github_repository_id = ${repoId}, github_full_name = ${r.full_name}, github_branch = ${branch}, description = ${r.description || `Imported from ${r.full_name}`} WHERE id = ${res.project_id}`);
  // Treat the imported tree as the remote baseline so only later edits show up as changes.
  await q(sql`UPDATE projects SET github_last_manifest = (SELECT coalesce(jsonb_object_agg(path, sha256), '{}'::jsonb) FROM project_files WHERE project_id = ${res.project_id} AND NOT is_directory) WHERE id = ${res.project_id}`);
  if (b.conversation_id) await q(sql`UPDATE conversations SET project_id = ${res.project_id} WHERE id = ${b.conversation_id} AND user_id = ${u.id}`);
  await audit(c, u.id, 'github.imported', { type: 'project', id: res.project_id }, { repo: r.full_name, branch });
  return c.json({ ok: true, ...res, repo: r.full_name, branch }, 201);
});

github.get('/pushes', async (c) => {
  const u = c.get('user');
  return c.json({ pushes: await q(sql`SELECT l.id, l.full_name, l.branch, l.status, l.trigger, l.error, l.created_at, g.commit_sha, g.html_url, g.message, p.name AS project_name
    FROM github_push_logs l LEFT JOIN github_commits g ON g.id = l.commit_id LEFT JOIN projects p ON p.id = l.project_id WHERE l.user_id = ${u.id} ORDER BY l.created_at DESC LIMIT 50`) });
});
