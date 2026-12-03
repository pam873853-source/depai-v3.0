import { q, q1, sql } from '../db/client.js';
import { HttpError } from '../lib/http.js';
import { env } from '../config/env.js';
import { adapterFor, getModel, resolveProvider, touchModel } from '../ai/registry.js';
import { fallbackCandidates } from '../ai/router.js';
import type { ChatMessage, ToolCall } from '../ai/types.js';
import { ProviderError } from '../ai/types.js';
import { audit, bump, notify } from '../lib/audit.js';
import type { SSEWriter } from '../lib/sse.js';
import { analyzeProject, snapshotVersion } from '../services/workspace.js';
import { TOOL_DEFS, runTool, type ToolCtx } from './tools.js';
import { openWorkspace, type Workspace } from '../sandbox/index.js';
import { sandboxStatus } from '../sandbox/index.js';
import { systemPrompt } from './prompts.js';
import { runOpenCodeEngine } from './opencode-engine.js';
import { autoPushAfterRun } from '../services/push.js';

export const TERMINAL: string[] = ['completed', 'failed', 'cancelled'];

export async function makeEmitter(runId: string, writer?: SSEWriter) {
  const r = await q1<{ n: number }>(sql`SELECT coalesce(max(seq), 0)::int AS n FROM agent_events WHERE run_id = ${runId}`);
  let seq = r?.n ?? 0;
  return async (type: string, message: string, data: Record<string, unknown> = {}) => {
    if (data.ephemeral) { writer?.send('agent', { seq: null, type, message, data, at: new Date().toISOString() }); return; }
    const s = ++seq;
    await q(sql`INSERT INTO agent_events (run_id, seq, type, message, data) VALUES (${runId}, ${s}, ${type}, ${message.slice(0, 4000)}, ${JSON.stringify(data)}::jsonb)`);
    writer?.send('agent', { seq: s, type, message, data, at: new Date().toISOString() });
  };
}

/** Trim old tool outputs so the conversation fits the model context (approx 3.5 chars/token). */
function compact(messages: ChatMessage[], contextTokens: number | null) {
  const budget = Math.max(24_000, Math.floor((contextTokens || 128_000) * 3.5 * 0.7));
  let total = messages.reduce((s, m) => s + (m.content?.length || 0) + ((m as any).tool_calls ? JSON.stringify((m as any).tool_calls).length : 0), 0);
  for (let i = 2; i < messages.length - 6 && total > budget; i++) {
    const m = messages[i];
    if ((m.role === 'tool' || m.role === 'assistant') && m.content && m.content.length > 400) {
      total -= m.content.length - 120;
      m.content = m.content.slice(0, 100) + '\n…[older output trimmed to save context]';
    }
    if (m.role === 'assistant' && m.tool_calls) for (const t of m.tool_calls) if (t.arguments.length > 600) { total -= t.arguments.length - 200; t.arguments = JSON.stringify({ note: 'arguments trimmed (already applied)', path: safeJson(t.arguments)?.path }); }
  }
}
const safeJson = (s: string) => { try { return JSON.parse(s); } catch { return null; } };

/**
 * Executes (or resumes) an agent run. Safe on serverless:
 *  - a DB lease prevents two workers from executing the same run,
 *  - state is checkpointed after every step, and the run pauses before the platform time limit,
 *  - the client (or a retry) resumes from the checkpoint.
 */
export async function executeRun(runId: string, userId: string, writer?: SSEWriter): Promise<void> {
  const run = await q1<any>(sql`UPDATE agent_runs SET status = 'running', lease_until = now() + interval '6 minutes', started_at = coalesce(started_at, now()), error = NULL
    WHERE id = ${runId} AND user_id = ${userId} AND (status IN ('queued','paused') OR (status = 'running' AND (lease_until IS NULL OR lease_until < now())))
    RETURNING *`);
  const emit = await makeEmitter(runId, writer);
  if (!run) {
    const cur = await q1<any>(sql`SELECT status FROM agent_runs WHERE id = ${runId} AND user_id = ${userId}`);
    writer?.send('agent', { type: 'info', message: cur ? `Run is ${cur.status}` : 'Run not found', data: { status: cur?.status } });
    return;
  }
  if (run.engine === 'opencode') return runOpenCodeEngine(run, emit, writer);

  const started = Date.now();
  const deadline = started + env.AGENT_TIME_BUDGET_MS;
  const settings = await q1<any>(sql`SELECT allow_agent_delete FROM user_settings WHERE user_id = ${userId}`);
  let model; let provider;
  try {
    model = await getModel(userId, run.model_id);
    provider = await resolveProvider(userId, model.provider_id);
  } catch (e: any) {
    await failRun(run, emit, `Model unavailable: ${e.message}`, await fallbackCandidates(userId, run.model_id, true).catch(() => []));
    return;
  }
  const adapter = adapterFor(provider.kind);

  let state = run.state || {};
  let messages: ChatMessage[] = state.messages || [];
  const changes = new Map<string, string>(Object.entries(state.changes || {}));
  if (!messages.length) {
    await emit('thinking', 'Analyzing request and project context', { model: model.display_name, provider: model.provider_name });
    const analysis = run.project_id ? await analyzeProject(run.project_id) : null;
    messages = [
      { role: 'system', content: systemPrompt(run.mode, analysis, sandboxStatus()) },
      ...(await priorConversation(run.conversation_id, run.id)),
      { role: 'user', content: run.prompt },
    ];
  } else {
    await emit('thinking', `Resuming from step ${run.step_count}`, { attempt: run.attempt });
  }

  let ws: Workspace | null = null;
  const ctx: ToolCtx = {
    userId, projectId: run.project_id, runId, allowDelete: !!settings?.allow_agent_delete, emit, changes,
    getWs: async () => (ws ||= await openWorkspace(userId, run.project_id)),
  };

  let step = run.step_count as number;
  let finalText = '';
  let finishSummary: string | null = null;
  let pt = Number(run.prompt_tokens), ct = Number(run.completion_tokens);
  const save = async (status?: string) => {
    await q(sql`UPDATE agent_runs SET state = ${JSON.stringify({ messages, changes: Object.fromEntries(changes) })}::jsonb, step_count = ${step},
      prompt_tokens = ${pt}, completion_tokens = ${ct}, files_changed = ${changes.size}, lease_until = now() + interval '6 minutes'
      ${status ? sql`, status = ${status}::run_status` : sql``} WHERE id = ${runId}`);
  };

  try {
    while (step < run.max_steps) {
      const cur = await q1<{ status: string }>(sql`SELECT status FROM agent_runs WHERE id = ${runId}`);
      if (cur?.status === 'cancelled') { await emit('cancelled', 'Run cancelled by user'); await save(); return; }
      if (Date.now() > deadline) {
        await save('paused');
        await q(sql`UPDATE agent_runs SET lease_until = NULL WHERE id = ${runId}`);
        await emit('paused', 'Time budget for this request reached — progress saved. Resuming will continue from here.', { step });
        return;
      }
      step++;
      compact(messages, model.context_window);
      const t0 = Date.now();
      let text = ''; const calls: ToolCall[] = []; let usage = { prompt: 0, completion: 0 };
      try {
        for await (const ev of adapter.stream(provider, {
          model: model.model_id, messages, tools: TOOL_DEFS,
          maxTokens: run.mode === 'fast' ? 4096 : 16_000, temperature: run.mode === 'deep' ? undefined : 0.2,
          reasoning: run.mode === 'deep' ? 'high' : undefined,
        })) {
          if (ev.type === 'text') { text += ev.delta; writer?.send('delta', { text: ev.delta }); }
          else if (ev.type === 'tool_call') calls.push(ev.call);
          else if (ev.type === 'usage') usage = { prompt: ev.prompt, completion: ev.completion };
        }
      } catch (e: any) {
        await recordUsage(userId, model, provider.slug, run, usage, Date.now() - t0, false);
        const fb = await fallbackCandidates(userId, model.id, true).catch(() => []);
        step--; await save();
        await failRun(run, emit, e instanceof ProviderError ? e.message : `Model call failed: ${e.message}`, fb);
        return;
      }
      pt += usage.prompt; ct += usage.completion;
      await recordUsage(userId, model, provider.slug, run, usage, Date.now() - t0, true);
      messages.push({ role: 'assistant', content: text, ...(calls.length ? { tool_calls: calls } : {}) });
      if (text.trim()) { finalText = text; await emit('assistant_message', text.slice(0, 4000), { step }); }

      if (!calls.length) { await save(); break; }
      for (const call of calls) {
        const tc = await q1<{ id: string }>(sql`INSERT INTO agent_tool_calls (run_id, step, call_id, tool_name, arguments) VALUES (${runId}, ${step}, ${call.id.slice(0, 128)}, ${call.name.slice(0, 64)},
          ${JSON.stringify(safeJson(call.arguments) ?? { raw: call.arguments.slice(0, 2000) })}::jsonb) RETURNING id`);
        const s0 = Date.now();
        const out = await runTool(call.name, call.arguments, ctx);
        await q(sql`UPDATE agent_tool_calls SET status = ${out.status}, result = ${JSON.stringify({ content: out.content.slice(0, 20_000) })}::jsonb, duration_ms = ${Date.now() - s0} WHERE id = ${tc!.id}`);
        if (out.status === 'error') await emit('tool_error', `${call.name}: ${out.content.slice(0, 300)}`, { tool: call.name });
        messages.push({ role: 'tool', tool_call_id: call.id, name: call.name, content: out.content });
        if (out.finish !== undefined) finishSummary = out.finish;
      }
      await save();
      if (finishSummary !== null) break;
    }

    const summary = finishSummary || finalText || 'Run finished.';
    if (step >= run.max_steps && finishSummary === null) await emit('info', `Reached the maximum of ${run.max_steps} steps.`);
    const changeList = [...changes.entries()].map(([path, action]) => ({ path, action }));
    let version: number | null = null;
    if (run.project_id && changeList.length) {
      version = await snapshotVersion(run.project_id, userId, 'agent', summary.slice(0, 500), changeList, runId);
      await bump(userId, 'files_generated', changeList.filter((c) => c.action === 'created').length);
    }
    if (run.project_id && changeList.length) {
      const a = await analyzeProject(run.project_id).catch(() => null);
      if (a) await q(sql`UPDATE projects SET language = coalesce(${a.primary_language}, language), framework = coalesce(${a.frameworks[0] ?? null}, framework) WHERE id = ${run.project_id}`);
    }
    await q(sql`UPDATE agent_runs SET status = 'completed', summary = ${summary.slice(0, 8000)}, finished_at = now(), lease_until = NULL, files_changed = ${changes.size} WHERE id = ${runId}`);
    await finalizeMessage(run, summary, { files_changed: changeList.length, version });
    await bump(userId, 'tasks_succeeded');
    await notify(userId, 'agent.completed', 'Agent task completed', summary.slice(0, 200), run.project_id ? `/app#/workspace/${run.project_id}` : null);
    await emit('completed', 'Task completed', { summary, files_changed: changeList, version, project_id: run.project_id });
    if (run.project_id && changeList.length) await autoPushAfterRun(userId, run.project_id, runId, summary, emit).catch(async (e) => emit('push_failed', `Auto push failed: ${e.message}`));
  } catch (e: any) {
    await save();
    await failRun(run, emit, e?.message || String(e), []);
  }
}

async function failRun(run: any, emit: Awaited<ReturnType<typeof makeEmitter>>, message: string, fallbacks: { id: string; label: string }[]) {
  await q(sql`UPDATE agent_runs SET status = 'failed', error = ${message.slice(0, 4000)}, finished_at = now(), lease_until = NULL WHERE id = ${run.id}`);
  await bump(run.user_id, 'tasks_failed');
  await emit('failed', message, { fallbacks, can_retry: true });
  await finalizeMessage(run, `The agent stopped: ${message}`, { error: true, fallbacks });
}

async function finalizeMessage(run: any, content: string, meta: Record<string, unknown>) {
  if (!run.conversation_id) return;
  const exists = await q1(sql`SELECT 1 FROM messages WHERE agent_run_id = ${run.id} AND role = 'assistant'`);
  if (exists) await q(sql`UPDATE messages SET content = ${content}, metadata = ${JSON.stringify({ ...meta, run_id: run.id })}::jsonb, status = ${meta.error ? 'error' : 'complete'} WHERE agent_run_id = ${run.id} AND role = 'assistant'`);
  else await q(sql`INSERT INTO messages (conversation_id, user_id, role, content, model_id, agent_run_id, status, metadata)
    VALUES (${run.conversation_id}, ${run.user_id}, 'assistant', ${content}, ${run.model_id}, ${run.id}, ${meta.error ? 'error' : 'complete'}, ${JSON.stringify({ ...meta, run_id: run.id })}::jsonb)`);
  await q(sql`UPDATE conversations SET last_message_at = now() WHERE id = ${run.conversation_id}`);
}

async function priorConversation(conversationId: string | null, runId: string): Promise<ChatMessage[]> {
  if (!conversationId) return [];
  const rows = await q<{ role: string; content: string }>(sql`SELECT role, content FROM (
      SELECT role, content, created_at FROM messages WHERE conversation_id = ${conversationId} AND role IN ('user','assistant') AND (agent_run_id IS NULL OR agent_run_id <> ${runId})
      ORDER BY created_at DESC LIMIT 13) x ORDER BY created_at`);
  // The newest user message is the run prompt itself (added separately).
  if (rows.length && rows[rows.length - 1].role === 'user') rows.pop();
  return rows.map((r) => ({ role: r.role as 'user' | 'assistant', content: r.content.slice(0, 6000) }));
}

export async function recordUsage(userId: string, model: { id: string; model_id: string }, providerSlug: string, run: { id?: string; conversation_id?: string | null } | null,
  usage: { prompt: number; completion: number }, latency: number, success: boolean) {
  await q(sql`INSERT INTO token_usage (user_id, model_id, provider_slug, model_name, conversation_id, agent_run_id, prompt_tokens, completion_tokens, latency_ms, success)
    VALUES (${userId}, ${model.id}, ${providerSlug}, ${model.model_id}, ${run?.conversation_id ?? null}, ${run?.id ?? null}, ${usage.prompt}, ${usage.completion}, ${latency}, ${success})`);
  await bump(userId, 'ai_requests');
  await bump(userId, 'total_tokens', usage.prompt + usage.completion);
  await touchModel(userId, model.id).catch(() => {});
}

export async function createRun(userId: string, o: { projectId: string; conversationId: string | null; modelId: string | null; mode: string; engine: 'depai' | 'opencode'; prompt: string }) {
  const plan = await q1<{ monthly_agent_runs: number | null; used: number }>(sql`SELECT p.monthly_agent_runs,
      (SELECT count(*)::int FROM agent_runs r WHERE r.user_id = ${userId} AND r.created_at >= date_trunc('month', now())) AS used
    FROM user_subscriptions s JOIN subscription_plans p ON p.id = s.plan_id WHERE s.user_id = ${userId} AND s.status IN ('trialing','active','past_due') LIMIT 1`);
  if (plan?.monthly_agent_runs != null && plan.used >= plan.monthly_agent_runs)
    throw new HttpError(402, `Monthly agent run limit reached (${plan.monthly_agent_runs}). It resets at the start of next month.`, 'plan_limit');
  const r = await q1<{ id: string }>(sql`INSERT INTO agent_runs (user_id, project_id, conversation_id, model_id, engine, mode, prompt, max_steps)
    VALUES (${userId}, ${o.projectId}, ${o.conversationId}, ${o.modelId}, ${o.engine}, ${o.mode}, ${o.prompt}, ${env.AGENT_MAX_STEPS}) RETURNING id`);
  await audit(null, userId, 'agent.run_created', { type: 'agent_run', id: r!.id }, { engine: o.engine, mode: o.mode });
  return r!.id;
}
