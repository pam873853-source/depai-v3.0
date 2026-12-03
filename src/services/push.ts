import { q, q1, sql } from '../db/client.js';
import { HttpError } from '../lib/http.js';
import { audit, bump, notify } from '../lib/audit.js';
import { allFileContents, getOwnedProject } from './workspace.js';
import { isExcludedFromExport } from './zip.js';
import { pushSnapshot, requireConnection } from './github.js';

export async function pendingChanges(userId: string, projectId: string) {
  const p = await getOwnedProject(userId, projectId);
  const files = (await allFileContents(projectId)).filter((f) => !isExcludedFromExport(f.path));
  const last: Record<string, string> = p.github_last_manifest || {};
  const now: Record<string, string> = Object.fromEntries(files.map((f) => [f.path, f.sha256]));
  const added = files.filter((f) => !(f.path in last)).map((f) => f.path);
  const modified = files.filter((f) => f.path in last && last[f.path] !== f.sha256).map((f) => f.path);
  const deleted = Object.keys(last).filter((k) => !(k in now));
  return { project: p, files, added, modified, deleted, now };
}

export function suggestCommitMessage(summary: string | null, ch: { added: string[]; modified: string[]; deleted: string[] }, template = 'depai: {summary}') {
  const parts = [ch.added.length && `add ${ch.added.length}`, ch.modified.length && `update ${ch.modified.length}`, ch.deleted.length && `remove ${ch.deleted.length}`].filter(Boolean).join(', ');
  const s = (summary || '').split('\n').find((l) => l.trim())?.replace(/^[#*\-\s]+/, '').slice(0, 72) || `${parts} file(s)`;
  return template.replace('{summary}', s) + (parts ? `\n\nChanges: ${parts} file(s).` : '');
}

export async function pushProject(userId: string, projectId: string, o: { message: string; branch?: string; createBranchFrom?: string; trigger: 'manual' | 'auto'; runId?: string | null }) {
  const ch = await pendingChanges(userId, projectId);
  const p = ch.project;
  if (!p.github_full_name) throw new HttpError(400, 'This project is not linked to a GitHub repository', 'not_linked');
  const [owner, repo] = p.github_full_name.split('/');
  const branch = o.branch || p.github_branch || 'main';
  if (!ch.added.length && !ch.modified.length && !ch.deleted.length) throw new HttpError(409, 'No changes to push', 'no_changes');
  const conn = await requireConnection(userId, true);
  const log = await q1<{ id: string }>(sql`INSERT INTO github_push_logs (project_id, user_id, full_name, branch, status, trigger) VALUES (${projectId}, ${userId}, ${p.github_full_name}, ${branch}, 'pending', ${o.trigger}) RETURNING id`);
  try {
    const changedSet = new Set([...ch.added, ...ch.modified]);
    const res = await pushSnapshot(conn.token, owner, repo, {
      branch, message: o.message, createBranchFrom: o.createBranchFrom,
      files: ch.files.filter((f) => changedSet.has(f.path)).map((f) => ({ path: f.path, content: f.content ?? '', encoding: f.encoding })),
      deletePaths: ch.deleted,
    });
    const commit = await q1<{ id: string }>(sql`INSERT INTO github_commits (project_id, repository_id, user_id, agent_run_id, full_name, branch, commit_sha, message, files_changed, html_url)
      VALUES (${projectId}, ${p.github_repository_id}, ${userId}, ${o.runId ?? null}, ${p.github_full_name}, ${branch}, ${res.sha}, ${o.message}, ${changedSet.size + ch.deleted.length}, ${res.html_url}) RETURNING id`);
    await q(sql`UPDATE github_push_logs SET status = 'success', commit_id = ${commit!.id} WHERE id = ${log!.id}`);
    await q(sql`UPDATE projects SET github_last_manifest = ${JSON.stringify(ch.now)}::jsonb, github_branch = ${branch}, last_activity_at = now() WHERE id = ${projectId}`);
    await bump(userId, 'github_pushes');
    await audit(null, userId, 'github.push', { type: 'project', id: projectId }, { repo: p.github_full_name, branch, sha: res.sha, trigger: o.trigger });
    await notify(userId, 'github.push', `Pushed to ${p.github_full_name}`, `${branch} @ ${res.sha.slice(0, 7)}`, res.html_url);
    return { sha: res.sha, html_url: res.html_url, branch, repo_url: `https://github.com/${p.github_full_name}`, files_changed: changedSet.size + ch.deleted.length };
  } catch (e: any) {
    await q(sql`UPDATE github_push_logs SET status = 'failed', error = ${String(e.message).slice(0, 2000)} WHERE id = ${log!.id}`);
    throw e;
  }
}

/** Called after a successful agent run. Pushes only when the user enabled it AND authorised this repo. */
export async function autoPushAfterRun(userId: string, projectId: string, runId: string, summary: string, emit: (t: string, m: string, d?: any) => Promise<void>) {
  const s = await q1<any>(sql`SELECT auto_push, auto_commit, push_confirmation, commit_message_template FROM user_settings WHERE user_id = ${userId}`);
  const p = await q1<any>(sql`SELECT github_full_name, github_branch, github_push_authorized FROM projects WHERE id = ${projectId}`);
  if (!p?.github_full_name || (!s?.auto_push && !s?.auto_commit)) return;
  const ch = await pendingChanges(userId, projectId);
  if (!ch.added.length && !ch.modified.length && !ch.deleted.length) return;
  const message = suggestCommitMessage(summary, ch, s.commit_message_template);
  if (!s.auto_push || (s.push_confirmation && !p.github_push_authorized)) {
    await emit('commit_ready', `Changes ready to push to ${p.github_full_name} (${p.github_branch || 'main'})`, { message, added: ch.added, modified: ch.modified, deleted: ch.deleted, needs_confirmation: true });
    return;
  }
  await emit('pushing_github', `Pushing to ${p.github_full_name}…`, { branch: p.github_branch });
  const r = await pushProject(userId, projectId, { message, trigger: 'auto', runId });
  await emit('pushed', `Pushed ${r.files_changed} files to ${p.github_full_name}@${r.branch}`, r);
}
