import { q, q1, sql } from '../db/client.js';
import { decrypt } from '../lib/crypto.js';
import { HttpError } from '../lib/http.js';

const API = 'https://api.github.com';
export const GITHUB_LOGIN_SCOPES = ['read:user', 'user:email'];
export const GITHUB_REPO_SCOPES = ['repo', 'read:user', 'user:email'];

export async function gh<T = any>(token: string, path: string, init: RequestInit & { raw?: boolean } = {}): Promise<T> {
  const r = await fetch(path.startsWith('http') ? path : `${API}${path}`, {
    ...init,
    headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'DEPAI-V3', Authorization: `Bearer ${token}`,
      ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(init.headers || {}) },
  });
  if (init.raw) return r as any;
  const text = await r.text();
  const data = text ? JSON.parse(text) : null;
  if (!r.ok) {
    const msg = data?.message || `GitHub API error ${r.status}`;
    throw new HttpError(r.status === 401 ? 401 : r.status === 404 ? 404 : r.status === 403 ? 403 : 502, `GitHub: ${msg}`, 'github_error', { status: r.status });
  }
  return data as T;
}

export type GhConn = { id: string; token: string; login: string; scopes: string[]; avatar_url: string | null };
export async function getConnection(userId: string): Promise<GhConn | null> {
  const row = await q1<any>(sql`SELECT id, access_token_encrypted, github_login, scopes, avatar_url FROM github_connections WHERE user_id = ${userId}`);
  if (!row) return null;
  return { id: row.id, token: decrypt(row.access_token_encrypted), login: row.github_login, scopes: row.scopes || [], avatar_url: row.avatar_url };
}
export async function requireConnection(userId: string, needRepo = true): Promise<GhConn> {
  const c = await getConnection(userId);
  if (!c) throw new HttpError(412, 'GitHub is not connected. Connect GitHub first.', 'github_not_connected');
  if (needRepo && !c.scopes.includes('repo') && !c.scopes.includes('public_repo')) throw new HttpError(412, 'GitHub connection lacks repository permission. Reconnect GitHub to grant repo access.', 'github_scope_missing');
  q(sql`UPDATE github_connections SET last_used_at = now() WHERE id = ${c.id}`).catch(() => {});
  return c;
}

/** Parse https://github.com/owner/repo(.git)(/tree/branch) or owner/repo */
export function parseRepoRef(input: string): { owner: string; repo: string; branch?: string } | null {
  const s = input.trim();
  const m = s.match(/^(?:https?:\/\/)?(?:www\.)?github\.com\/([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?(?:\/tree\/([^\s?#]+))?\/?(?:[?#].*)?$/)
    || s.match(/^([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100})$/);
  if (!m) return null;
  return { owner: m[1], repo: m[2], branch: m[3] };
}
export function findRepoUrls(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/https?:\/\/(?:www\.)?github\.com\/[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}(?:\/tree\/[^\s)]+)?/g)) out.add(m[0].replace(/[.,)]+$/, ''));
  return [...out];
}

export async function upsertRepo(userId: string, connId: string, r: any) {
  const row = await q1<{ id: string }>(sql`INSERT INTO github_repositories (user_id, connection_id, github_repo_id, full_name, html_url, default_branch, is_private, can_push, last_synced_at)
    VALUES (${userId}, ${connId}, ${r.id}, ${r.full_name}, ${r.html_url}, ${r.default_branch || 'main'}, ${!!r.private}, ${!!r.permissions?.push}, now())
    ON CONFLICT (user_id, github_repo_id) DO UPDATE SET full_name = EXCLUDED.full_name, html_url = EXCLUDED.html_url,
      default_branch = EXCLUDED.default_branch, is_private = EXCLUDED.is_private, can_push = EXCLUDED.can_push, last_synced_at = now()
    RETURNING id`);
  return row!.id;
}

/** Download repository archive (zipball) as a Buffer. */
export async function downloadZipball(token: string, owner: string, repo: string, ref?: string): Promise<Buffer> {
  const r: Response = await gh(token, `/repos/${owner}/${repo}/zipball${ref ? `/${encodeURIComponent(ref)}` : ''}`, { raw: true, redirect: 'follow' });
  if (!r.ok) throw new HttpError(r.status === 404 ? 404 : 502, `GitHub: could not download repository archive (${r.status})`, 'github_error');
  return Buffer.from(await r.arrayBuffer());
}

export type PushFile = { path: string; content: string; encoding: 'utf8' | 'base64' };

/**
 * Commit a full project snapshot to a branch using the Git Data API.
 * Files missing from `files` but present in the previous pushed manifest are deleted.
 */
export async function pushSnapshot(token: string, owner: string, repo: string, opts: {
  branch: string; message: string; files: PushFile[]; deletePaths: string[]; createBranchFrom?: string;
}): Promise<{ sha: string; html_url: string; branch: string }> {
  const base = `/repos/${owner}/${repo}`;
  const repoInfo = await gh(token, base);
  if (!repoInfo.permissions?.push) throw new HttpError(403, `You do not have push permission on ${owner}/${repo}`, 'github_forbidden');

  let parentSha: string | null = null;
  let baseTree: string | undefined;
  try {
    const ref = await gh(token, `${base}/git/ref/heads/${encodeURIComponent(opts.branch)}`);
    parentSha = ref.object.sha;
  } catch (e: any) {
    if (e.status !== 404 && e.details?.status !== 404 && e.details?.status !== 409) throw e;
  }
  if (!parentSha) {
    const from = opts.createBranchFrom || repoInfo.default_branch;
    try {
      const ref = await gh(token, `${base}/git/ref/heads/${encodeURIComponent(from)}`);
      parentSha = ref.object.sha;
    } catch {
      // Empty repository: Git Data API needs at least one commit — bootstrap with the contents API.
      const seed = opts.files.find((f) => f.path === 'README.md') || opts.files[0];
      if (!seed) throw new HttpError(400, 'Nothing to push', 'bad_request');
      const content = seed.encoding === 'base64' ? seed.content : Buffer.from(seed.content, 'utf8').toString('base64');
      const put = await gh(token, `${base}/contents/${seed.path.split('/').map(encodeURIComponent).join('/')}`, {
        method: 'PUT', body: JSON.stringify({ message: 'Initial commit (DEPAI V3.0)', content, branch: opts.branch }) });
      parentSha = put.commit.sha;
    }
    if (from !== opts.branch) {
      try { await gh(token, `${base}/git/refs`, { method: 'POST', body: JSON.stringify({ ref: `refs/heads/${opts.branch}`, sha: parentSha }) }); } catch (e: any) { if (e.details?.status !== 422) throw e; }
    }
  }
  const parentCommit = await gh(token, `${base}/git/commits/${parentSha}`);
  baseTree = parentCommit.tree.sha;

  const tree: any[] = [];
  for (const f of opts.files) {
    const blob = await gh(token, `${base}/git/blobs`, { method: 'POST', body: JSON.stringify({ content: f.content, encoding: f.encoding === 'base64' ? 'base64' : 'utf-8' }) });
    tree.push({ path: f.path, mode: '100644', type: 'blob', sha: blob.sha });
  }
  for (const p of opts.deletePaths) tree.push({ path: p, mode: '100644', type: 'blob', sha: null });
  const newTree = await gh(token, `${base}/git/trees`, { method: 'POST', body: JSON.stringify({ base_tree: baseTree, tree }) });
  const commit = await gh(token, `${base}/git/commits`, { method: 'POST', body: JSON.stringify({ message: opts.message, tree: newTree.sha, parents: [parentSha] }) });
  await gh(token, `${base}/git/refs/heads/${encodeURIComponent(opts.branch)}`, { method: 'PATCH', body: JSON.stringify({ sha: commit.sha, force: false }) });
  return { sha: commit.sha, html_url: commit.html_url || `https://github.com/${owner}/${repo}/commit/${commit.sha}`, branch: opts.branch };
}
