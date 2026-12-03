/**
 * OpenCode engine: delegates the coding task to an OpenCode server's own agent ("build"),
 * pointed at the project's sandbox directory. Requires the OpenCode server to share the filesystem
 * with the sandbox (e.g. OpenCode and DEPAI's local/self-hosted sandbox on the same host, or OpenCode
 * running inside the sandbox). Changes are synced back into the DEPAI project afterwards.
 */
import { q, sql } from '../db/client.js';
import { env } from '../config/env.js';
import { getModel, resolveProvider } from '../ai/registry.js';
import { oc, ocEvents, splitModel } from '../ai/adapters/opencode.js';
import { openWorkspace, runCommand } from '../sandbox/index.js';
import { snapshotVersion } from '../services/workspace.js';
import { bump, notify } from '../lib/audit.js';
import type { SSEWriter } from '../lib/sse.js';

type Emit = (type: string, message: string, data?: Record<string, unknown>) => Promise<void>;

const TOOL_EVENT: Record<string, string> = { read: 'reading_files', list: 'reading_files', glob: 'reading_files', grep: 'reading_files', write: 'creating_files', edit: 'editing_files', patch: 'editing_files', bash: 'running_terminal', todowrite: 'planning' };

export async function runOpenCodeEngine(run: any, emit: Emit, writer?: SSEWriter) {
  const fail = async (msg: string) => {
    await q(sql`UPDATE agent_runs SET status = 'failed', error = ${msg}, finished_at = now(), lease_until = NULL WHERE id = ${run.id}`);
    await bump(run.user_id, 'tasks_failed');
    await emit('failed', msg, { can_retry: true });
  };
  try {
    const p = await resolveProvider(run.user_id, 'opencode');
    const model = run.model_id ? await getModel(run.user_id, run.model_id) : null;
    if (model && model.provider_slug !== 'opencode') return fail('The OpenCode engine needs a model from the OpenCode provider.');
    const ws = await openWorkspace(run.user_id, run.project_id);
    if (ws.handle.provider !== 'local' && !process.env.OPENCODE_SANDBOX_SHARED) {
      return fail('OpenCode engine requires the OpenCode server to share the sandbox filesystem (SANDBOX_PROVIDER=local on the same host, or set OPENCODE_SANDBOX_SHARED=1 when OpenCode runs inside the sandbox).');
    }
    const dir = ws.handle.root;
    await emit('thinking', 'Starting OpenCode session', { directory_bound: true, model: model?.model_id || 'server default' });
    await ws.handle.exec('mkdir -p .depai && touch .depai/marker', { timeoutMs: 10_000 });
    const session = await oc<any>(p, '/session', { method: 'POST', directory: dir, body: JSON.stringify({ title: `DEPAI run ${run.id.slice(0, 8)}` }) });
    await q(sql`UPDATE agent_runs SET state = ${JSON.stringify({ opencode_session: session.id })}::jsonb WHERE id = ${run.id}`);
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), env.AGENT_TIME_BUDGET_MS);
    const events = ocEvents(p, dir, ac.signal);
    await events.next();
    await oc(p, `/session/${session.id}/prompt_async`, { method: 'POST', directory: dir, body: JSON.stringify({
      ...(model ? { model: splitModel(model.model_id) } : {}), parts: [{ type: 'text', text: run.prompt }] }) });
    const toolSeen = new Map<string, string>();
    let text = ''; let pt = 0, ct = 0; let errorMsg: string | null = null;
    try {
      for await (const ev of events) {
        const pr = ev.properties || {};
        if (ev.type === 'message.part.updated' && pr.part?.sessionID === session.id) {
          const part = pr.part;
          if (part.type === 'text' && pr.delta) { text += pr.delta; writer?.send('delta', { text: pr.delta }); }
          if (part.type === 'tool') {
            const st = part.state?.status;
            if (toolSeen.get(part.id) !== st) {
              toolSeen.set(part.id, st);
              const type = TOOL_EVENT[part.tool] || 'running_terminal';
              if (st === 'running' || st === 'completed' || st === 'error')
                await emit(st === 'error' ? 'tool_error' : type, `${part.tool}${part.state?.title ? ': ' + part.state.title : ''} (${st})`, { tool: part.tool, status: st });
            }
          }
        } else if (ev.type === 'message.updated' && pr.info?.sessionID === session.id && pr.info.role === 'assistant') {
          pt = pr.info.tokens?.input || pt; ct = pr.info.tokens?.output || ct;
          if (pr.info.error) errorMsg = pr.info.error.data?.message || pr.info.error.name;
        } else if (ev.type === 'session.error' && pr.sessionID === session.id) {
          errorMsg = pr.error?.data?.message || pr.error?.name || 'OpenCode session error';
        } else if (ev.type === 'session.idle' && pr.sessionID === session.id) break;
        const st = await q(sql`SELECT status FROM agent_runs WHERE id = ${run.id} AND status = 'cancelled'`);
        if (st.length) { await oc(p, `/session/${session.id}/abort`, { method: 'POST', directory: dir }).catch(() => {}); await emit('cancelled', 'Run cancelled'); return; }
      }
    } finally { clearTimeout(timer); ac.abort(); }
    // Sync changes made by OpenCode back into the project.
    const sync = await runCommand(run.user_id, run.project_id, 'true', { initiatedBy: 'agent', runId: run.id, ws });
    await q(sql`INSERT INTO token_usage (user_id, model_id, provider_slug, model_name, agent_run_id, prompt_tokens, completion_tokens, success)
      VALUES (${run.user_id}, ${model?.id ?? null}, 'opencode', ${model?.model_id || 'opencode-default'}, ${run.id}, ${pt}, ${ct}, ${!errorMsg})`);
    await bump(run.user_id, 'ai_requests'); await bump(run.user_id, 'total_tokens', pt + ct);
    if (errorMsg) return fail(`OpenCode: ${errorMsg}`);
    const changes = [...sync.changed.map((path) => ({ path, action: 'updated' })), ...sync.deleted.map((path) => ({ path, action: 'deleted' }))];
    const version = changes.length ? await snapshotVersion(run.project_id, run.user_id, 'agent', text.slice(0, 500), changes, run.id) : null;
    await q(sql`UPDATE agent_runs SET status = 'completed', summary = ${text.slice(0, 8000) || 'OpenCode run finished'}, finished_at = now(), lease_until = NULL,
      prompt_tokens = ${pt}, completion_tokens = ${ct}, files_changed = ${changes.length} WHERE id = ${run.id}`);
    if (run.conversation_id) await q(sql`INSERT INTO messages (conversation_id, user_id, role, content, model_id, agent_run_id, metadata)
      VALUES (${run.conversation_id}, ${run.user_id}, 'assistant', ${text || 'OpenCode run finished.'}, ${run.model_id}, ${run.id}, ${JSON.stringify({ engine: 'opencode', files_changed: changes.length })}::jsonb)`);
    await bump(run.user_id, 'tasks_succeeded');
    await notify(run.user_id, 'agent.completed', 'OpenCode task completed', text.slice(0, 200), `/app#/workspace/${run.project_id}`);
    await emit('completed', 'Task completed', { summary: text, files_changed: changes, version, project_id: run.project_id });
  } catch (e: any) {
    await fail(e?.message || String(e));
  }
}
