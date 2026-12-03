import { q, q1, sql } from '../db/client.js';
import { env } from '../config/env.js';
import { HttpError } from '../lib/http.js';
import { allFileContents, writeFile, deletePath, refreshProjectStats } from '../services/workspace.js';
import { checkCommand, classifyCommand } from './policy.js';
import { localSandbox } from './local.js';
import { e2bSandbox } from './e2b.js';
import type { ExecResult, SandboxHandle } from './types.js';

export function sandboxStatus() {
  const p = env.SANDBOX_PROVIDER;
  if (p === 'e2b') return { provider: 'e2b', configured: !!env.SANDBOX_API_KEY };
  if (p === 'local') return { provider: 'local', configured: !env.isProd || env.ALLOW_LOCAL_SANDBOX };
  return { provider: 'none', configured: false };
}

const SYNC_EXCLUDE = ['node_modules', '.git', '.npm-cache', '.depai', 'dist', 'build', '.next', 'coverage', '__pycache__', '.venv', 'venv', '.cache'];
const FIND_EXCLUDES = SYNC_EXCLUDE.map((d) => `-not -path './${d}/*' -not -path '*/${d}/*'`).join(' ');

async function openHandle(provider: string, projectId: string, sandboxId: string | null): Promise<SandboxHandle> {
  if (provider === 'e2b') return e2bSandbox(sandboxId);
  if (provider === 'local') return localSandbox(projectId);
  throw new HttpError(412, 'No sandbox is configured. Set SANDBOX_PROVIDER=e2b and SANDBOX_API_KEY to enable terminal & code execution.', 'sandbox_not_configured');
}

export type Workspace = { handle: SandboxHandle; sessionId: string };

/** Get (or create) the isolated sandbox for a project and push project files into it. */
export async function openWorkspace(userId: string, projectId: string): Promise<Workspace> {
  const provider = env.SANDBOX_PROVIDER;
  let row = await q1<any>(sql`SELECT * FROM workspace_sessions WHERE project_id = ${projectId}`);
  if (row && row.provider !== provider) { await q(sql`DELETE FROM workspace_sessions WHERE id = ${row.id}`); row = undefined; }
  const handle = await openHandle(provider, projectId, row?.sandbox_id ?? null);
  let manifest: Record<string, string> = row?.synced_manifest || {};
  if (!row || row.sandbox_id !== handle.sandboxId) manifest = {};   // fresh sandbox: full sync
  row = await q1<any>(sql`INSERT INTO workspace_sessions (project_id, user_id, provider, sandbox_id, root_path, status, synced_manifest, last_used_at, expires_at)
    VALUES (${projectId}, ${userId}, ${provider}, ${handle.sandboxId}, ${handle.root}, 'active', ${JSON.stringify(manifest)}::jsonb, now(), now() + ${`${env.SANDBOX_TIMEOUT_MS} milliseconds`}::interval)
    ON CONFLICT (project_id) DO UPDATE SET sandbox_id = EXCLUDED.sandbox_id, root_path = EXCLUDED.root_path, status = 'active', last_used_at = now(), expires_at = EXCLUDED.expires_at,
      synced_manifest = ${JSON.stringify(manifest)}::jsonb
    RETURNING *`);
  await pushFiles(handle, row.id, projectId, manifest);
  return { handle, sessionId: row.id };
}

async function pushFiles(h: SandboxHandle, sessionId: string, projectId: string, prev: Record<string, string>) {
  const files = await allFileContents(projectId);
  const next: Record<string, string> = {};
  for (const f of files) {
    next[f.path] = f.sha256;
    if (prev[f.path] === f.sha256) continue;
    await h.writeFile(f.path, Buffer.from(f.content ?? '', f.encoding === 'base64' ? 'base64' : 'utf8'));
    await q(sql`INSERT INTO workspace_files (workspace_session_id, path, sha256, size_bytes, last_action) VALUES (${sessionId}, ${f.path}, ${f.sha256}, ${f.size_bytes}, 'upload')
      ON CONFLICT (workspace_session_id, path) DO UPDATE SET sha256 = EXCLUDED.sha256, size_bytes = EXCLUDED.size_bytes, last_action = 'upload', synced_at = now()`);
  }
  for (const p of Object.keys(prev)) if (!(p in next)) { await h.remove(p).catch(() => {}); }
  await q(sql`UPDATE workspace_sessions SET synced_manifest = ${JSON.stringify(next)}::jsonb WHERE id = ${sessionId}`);
}

/** Pull files created/changed/deleted by a command back into the project (excluding deps/build output). */
async function pullChanges(h: SandboxHandle, sessionId: string, projectId: string): Promise<{ changed: string[]; deleted: string[] }> {
  const r = await h.exec(`find . -type f ${FIND_EXCLUDES} -size -2048k -newer .depai/marker -print; echo '::ALL::'; find . -type f ${FIND_EXCLUDES} -print`, { timeoutMs: 60_000 });
  const [newerPart, allPart = ''] = r.stdout.split('::ALL::');
  const clean = (s: string) => s.split('\n').map((x) => x.trim().replace(/^\.\//, '')).filter(Boolean);
  const changedPaths = clean(newerPart).slice(0, 500);
  const all = new Set(clean(allPart));
  const row = await q1<any>(sql`SELECT synced_manifest FROM workspace_sessions WHERE id = ${sessionId}`);
  const man: Record<string, string> = row?.synced_manifest || {};
  const changed: string[] = []; const deleted: string[] = [];
  for (const p of changedPaths) {
    try {
      const data = await h.readFile(p);
      const w = await writeFile(projectId, p, data, 'sandbox', { skipStats: true });
      man[w.path] = w.sha;
      if (w.action !== 'unchanged') changed.push(w.path);
    } catch { /* unreadable or unsafe path — skipped */ }
  }
  if (allPart) for (const p of Object.keys(man)) if (!all.has(p)) { try { await deletePath(projectId, p); } catch {} delete man[p]; deleted.push(p); }
  await q(sql`UPDATE workspace_sessions SET synced_manifest = ${JSON.stringify(man)}::jsonb, last_used_at = now() WHERE id = ${sessionId}`);
  if (changed.length || deleted.length) await refreshProjectStats(projectId);
  return { changed, deleted };
}

export type RunResult = ExecResult & { changed: string[]; deleted: string[]; logId: string };

export async function runCommand(userId: string, projectId: string, command: string, o: {
  cwd?: string; timeoutMs?: number; initiatedBy: 'user' | 'agent'; runId?: string | null; onOutput?: (chunk: string, stream: 'stdout' | 'stderr') => void; ws?: Workspace;
}): Promise<RunResult> {
  const pol = checkCommand(command);
  if (!pol.ok) throw new HttpError(400, `Command blocked by policy: ${pol.reason}`, 'command_blocked');
  const ws = o.ws || (await openWorkspace(userId, projectId));
  await ws.handle.exec('mkdir -p .depai && touch .depai/marker && sleep 0.01', { timeoutMs: 15_000 });
  const res = await ws.handle.exec(command, { cwd: o.cwd, timeoutMs: Math.min(o.timeoutMs || 180_000, 600_000), onOutput: o.onOutput });
  const sync = await pullChanges(ws.handle, ws.sessionId, projectId);
  const log = await q1<{ id: string }>(sql`INSERT INTO terminal_logs (project_id, user_id, agent_run_id, command, cwd, exit_code, stdout, stderr, duration_ms, initiated_by)
    VALUES (${projectId}, ${userId}, ${o.runId ?? null}, ${command}, ${o.cwd || '.'}, ${res.exitCode}, ${res.stdout}, ${res.stderr}, ${res.durationMs}, ${o.initiatedBy}) RETURNING id`);
  const kind = classifyCommand(command);
  if (kind !== 'run') {
    await q(sql`INSERT INTO build_logs (project_id, agent_run_id, kind, status, command, output, duration_ms)
      VALUES (${projectId}, ${o.runId ?? null}, ${kind}, ${res.exitCode === 0 ? 'success' : 'failed'}, ${command}, ${(res.stdout + '\n' + res.stderr).slice(-50_000)}, ${res.durationMs})`);
  }
  return { ...res, ...sync, logId: log!.id };
}
