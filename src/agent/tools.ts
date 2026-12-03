import type { ToolDef } from '../ai/types.js';
import { q, q1, sql } from '../db/client.js';
import { createFolder, deletePath, listFiles, movePath, readFile, renderTree, safePath, writeFile } from '../services/workspace.js';
import { runCommand, type Workspace, openWorkspace } from '../sandbox/index.js';
import { classifyCommand } from '../sandbox/policy.js';

export const TOOL_DEFS: ToolDef[] = [
  { name: 'update_plan', description: 'Create or update the visible task plan. Call first with the full plan, then update statuses as you progress.',
    parameters: { type: 'object', properties: { steps: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, status: { type: 'string', enum: ['todo', 'in_progress', 'done', 'failed'] } }, required: ['title', 'status'] } } }, required: ['steps'] } },
  { name: 'list_files', description: 'List files and folders in the project (optionally under a sub-path).',
    parameters: { type: 'object', properties: { path: { type: 'string', description: 'Sub-folder, default project root' } } } },
  { name: 'read_file', description: 'Read a text file from the project. Optional 1-based line range.',
    parameters: { type: 'object', properties: { path: { type: 'string' }, start_line: { type: 'integer' }, end_line: { type: 'integer' } }, required: ['path'] } },
  { name: 'write_file', description: 'Create or overwrite a file with the complete content. Parent folders are created automatically.',
    parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] } },
  { name: 'edit_file', description: 'Replace an exact snippet in an existing file. old_string must match exactly once unless replace_all is true.',
    parameters: { type: 'object', properties: { path: { type: 'string' }, old_string: { type: 'string' }, new_string: { type: 'string' }, replace_all: { type: 'boolean' } }, required: ['path', 'old_string', 'new_string'] } },
  { name: 'create_folder', description: 'Create a folder (and parents).', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
  { name: 'move_path', description: 'Rename or move a file/folder.', parameters: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } }, required: ['from', 'to'] } },
  { name: 'delete_path', description: 'Delete a file or folder. May require user approval; if so it is queued and you should continue.',
    parameters: { type: 'object', properties: { path: { type: 'string' }, reason: { type: 'string' } }, required: ['path', 'reason'] } },
  { name: 'search_files', description: 'Search text across project files (case-insensitive substring). Returns matching lines.',
    parameters: { type: 'object', properties: { query: { type: 'string' }, path_prefix: { type: 'string' } }, required: ['query'] } },
  { name: 'run_command', description: 'Run a shell command in the isolated project sandbox (install deps, build, run tests, start scripts). Long-running servers must be started with a timeout or in background-safe ways (e.g. `timeout 15 npm start`). Files changed by the command are synced back.',
    parameters: { type: 'object', properties: { command: { type: 'string' }, cwd: { type: 'string' }, timeout_sec: { type: 'integer', minimum: 5, maximum: 600 } }, required: ['command'] } },
  { name: 'finish', description: 'Call when the task is complete. Provide a concise summary of what was built/changed and how to run it.',
    parameters: { type: 'object', properties: { summary: { type: 'string' } }, required: ['summary'] } },
];

export type ToolCtx = {
  userId: string; projectId: string; runId: string; allowDelete: boolean;
  emit: (type: string, message: string, data?: Record<string, unknown>) => Promise<void>;
  getWs: () => Promise<Workspace>;
  changes: Map<string, string>; // path -> action
};

export type ToolOutcome = { content: string; status: 'success' | 'error' | 'needs_approval'; finish?: string };

const clip = (s: string, n = 20_000) => (s.length > n ? s.slice(0, n) + `\n… [truncated ${s.length - n} chars]` : s);

export async function runTool(name: string, rawArgs: string, ctx: ToolCtx): Promise<ToolOutcome> {
  let a: any;
  try { a = rawArgs ? JSON.parse(rawArgs) : {}; } catch { return { status: 'error', content: `Invalid JSON arguments for ${name}` }; }
  try {
    switch (name) {
      case 'update_plan': {
        const steps = (Array.isArray(a.steps) ? a.steps : []).slice(0, 30).map((s: any) => ({ title: String(s.title || '').slice(0, 300), status: ['todo', 'in_progress', 'done', 'failed'].includes(s.status) ? s.status : 'todo' }));
        await q(sql`UPDATE agent_runs SET plan = ${JSON.stringify(steps)}::jsonb WHERE id = ${ctx.runId}`);
        await q(sql`DELETE FROM project_tasks WHERE agent_run_id = ${ctx.runId}`);
        let i = 0;
        for (const s of steps) await q(sql`INSERT INTO project_tasks (project_id, user_id, agent_run_id, title, status, position, completed_at)
          VALUES (${ctx.projectId}, ${ctx.userId}, ${ctx.runId}, ${s.title}, ${s.status}, ${i++}, ${s.status === 'done' ? new Date().toISOString() : null})`);
        await ctx.emit('planning', 'Plan updated', { steps });
        return { status: 'success', content: 'Plan saved.' };
      }
      case 'list_files': {
        const prefix = a.path ? safePath(a.path) + '/' : '';
        const files = (await listFiles(ctx.projectId)).filter((f) => !prefix || f.path.startsWith(prefix));
        await ctx.emit('reading_files', `Listing ${prefix || 'project root'}`, { count: files.length });
        return { status: 'success', content: files.length ? clip(renderTree(files, 600)) : '(empty project)' };
      }
      case 'read_file': {
        const f = await readFile(ctx.projectId, a.path);
        await ctx.emit('reading_files', `Reading ${f.path}`, { path: f.path });
        if (f.is_directory) return { status: 'error', content: `${f.path} is a folder` };
        if (f.encoding === 'base64') return { status: 'success', content: `[binary file, ${f.size_bytes} bytes]` };
        let text: string = f.content || '';
        if (a.start_line || a.end_line) { const lines = text.split('\n'); text = lines.slice(Math.max(0, (a.start_line || 1) - 1), a.end_line || lines.length).join('\n'); }
        return { status: 'success', content: clip(text, 60_000) };
      }
      case 'write_file': {
        if (typeof a.content !== 'string') return { status: 'error', content: 'content must be a string' };
        const r = await writeFile(ctx.projectId, a.path, a.content, 'agent');
        if (r.action !== 'unchanged') ctx.changes.set(r.path, ctx.changes.get(r.path) === 'created' ? 'created' : r.action);
        await ctx.emit(r.action === 'created' ? 'creating_files' : 'editing_files', `${r.action === 'created' ? 'Created' : r.action === 'updated' ? 'Updated' : 'Unchanged'} ${r.path}`, { path: r.path, action: r.action, size: r.size });
        return { status: 'success', content: `${r.action} ${r.path} (${r.size} bytes)` };
      }
      case 'edit_file': {
        const f = await readFile(ctx.projectId, a.path);
        if (f.encoding !== 'utf8') return { status: 'error', content: 'Cannot edit a binary file' };
        const src: string = f.content || '';
        const count = src.split(a.old_string).length - 1;
        if (!a.old_string || count === 0) return { status: 'error', content: 'old_string not found. Read the file again and use an exact snippet.' };
        if (count > 1 && !a.replace_all) return { status: 'error', content: `old_string matches ${count} times; provide more context or set replace_all.` };
        const next = a.replace_all ? src.split(a.old_string).join(a.new_string) : src.replace(a.old_string, () => a.new_string);
        const r = await writeFile(ctx.projectId, f.path, next, 'agent');
        if (r.action !== 'unchanged') ctx.changes.set(r.path, ctx.changes.get(r.path) || 'updated');
        await ctx.emit('editing_files', `Edited ${r.path}`, { path: r.path, replacements: a.replace_all ? count : 1 });
        return { status: 'success', content: `Edited ${r.path}` };
      }
      case 'create_folder': {
        const r = await createFolder(ctx.projectId, a.path, 'agent');
        await ctx.emit('creating_files', `Created folder ${r.path}/`, { path: r.path, folder: true });
        return { status: 'success', content: `Folder ${r.path} ready` };
      }
      case 'move_path': {
        const r = await movePath(ctx.projectId, a.from, a.to);
        ctx.changes.set(r.from, 'deleted'); ctx.changes.set(r.to, 'created');
        await ctx.emit('editing_files', `Moved ${r.from} → ${r.to}`, r);
        return { status: 'success', content: `Moved ${r.from} to ${r.to}` };
      }
      case 'delete_path': {
        const p = safePath(a.path);
        if (!ctx.allowDelete) {
          await ctx.emit('approval_required', `Deletion of ${p} needs your approval`, { path: p, reason: String(a.reason || '').slice(0, 500) });
          return { status: 'needs_approval', content: `Deletion of ${p} was queued for user approval. Do not rely on it being deleted; continue with the rest of the task.` };
        }
        const removed = await deletePath(ctx.projectId, p);
        for (const r of removed) ctx.changes.set(r, 'deleted');
        await ctx.emit('editing_files', `Deleted ${p}`, { path: p, removed: removed.length });
        return { status: 'success', content: `Deleted ${removed.length} entries under ${p}` };
      }
      case 'search_files': {
        const qstr = String(a.query || '').slice(0, 200);
        if (!qstr) return { status: 'error', content: 'query required' };
        const prefix = a.path_prefix ? safePath(a.path_prefix) : '';
        const rows = await q<{ path: string; content: string }>(sql`SELECT path, content FROM project_files WHERE project_id = ${ctx.projectId} AND NOT is_directory AND encoding = 'utf8'
          AND strpos(lower(content), lower(${qstr})) > 0 AND (${prefix} = '' OR path LIKE ${prefix + '%'}) ORDER BY path LIMIT 50`);
        const hits: string[] = [];
        for (const r of rows) r.content.split('\n').forEach((l, i) => { if (hits.length < 200 && l.toLowerCase().includes(qstr.toLowerCase())) hits.push(`${r.path}:${i + 1}: ${l.slice(0, 240)}`); });
        await ctx.emit('reading_files', `Searched for "${qstr}"`, { matches: hits.length });
        return { status: 'success', content: hits.length ? hits.join('\n') : 'No matches' };
      }
      case 'run_command': {
        const cmd = String(a.command || '');
        const kind = classifyCommand(cmd);
        const evt = kind === 'install' ? 'installing_dependencies' : kind === 'test' ? 'testing' : kind === 'build' || kind === 'lint' ? 'building' : 'running_terminal';
        await ctx.emit(evt, `$ ${cmd.slice(0, 300)}`, { command: cmd });
        const ws = await ctx.getWs();
        const res = await runCommand(ctx.userId, ctx.projectId, cmd, { cwd: a.cwd, timeoutMs: (a.timeout_sec || 180) * 1000, initiatedBy: 'agent', runId: ctx.runId, ws,
          onOutput: (chunk) => { void ctx.emit('terminal_output', chunk.slice(0, 4000), { ephemeral: true }); } });
        for (const p of res.changed) ctx.changes.set(p, ctx.changes.get(p) || 'updated');
        for (const p of res.deleted) ctx.changes.set(p, 'deleted');
        await ctx.emit(res.exitCode === 0 ? 'command_succeeded' : 'debugging', `exit ${res.exitCode} · ${res.durationMs} ms${res.changed.length ? ` · ${res.changed.length} files synced` : ''}`,
          { command: cmd, exit_code: res.exitCode, log_id: res.logId, changed: res.changed.slice(0, 50) });
        const out = `exit_code: ${res.exitCode}${res.timedOut ? ' (timed out)' : ''}\n--- stdout ---\n${clip(res.stdout, 12_000)}\n--- stderr ---\n${clip(res.stderr, 8_000)}${res.changed.length ? `\n--- files changed by command ---\n${res.changed.slice(0, 50).join('\n')}` : ''}`;
        return { status: res.exitCode === 0 ? 'success' : 'error', content: out };
      }
      case 'finish':
        return { status: 'success', content: 'Finished.', finish: String(a.summary || '').slice(0, 8000) };
      default:
        return { status: 'error', content: `Unknown tool ${name}` };
    }
  } catch (e: any) {
    return { status: 'error', content: `Error: ${e?.message || String(e)}` };
  }
}

export { openWorkspace };
