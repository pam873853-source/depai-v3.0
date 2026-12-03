import { Hono } from 'hono';
import { z } from 'zod';
import { q, q1, sql } from '../db/client.js';
import { body, badRequest, notFound } from '../lib/http.js';
import { sseResponse } from '../lib/sse.js';
import { audit } from '../lib/audit.js';
import { executeRun, makeEmitter, TERMINAL } from '../agent/runner.js';
import { deletePath, snapshotVersion } from '../services/workspace.js';
import { getModel } from '../ai/registry.js';

export const runs = new Hono();

async function ownedRun(userId: string, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound('Run not found');
  const r = await q1<any>(sql`SELECT r.id, r.user_id, r.project_id, r.conversation_id, r.model_id, r.engine, r.mode, r.status, r.prompt, r.plan, r.step_count, r.max_steps, r.attempt,
      r.prompt_tokens, r.completion_tokens, r.files_changed, r.summary, r.error, r.started_at, r.finished_at, r.created_at, m.display_name AS model_name
    FROM agent_runs r LEFT JOIN ai_models m ON m.id = r.model_id WHERE r.id = ${id} AND r.user_id = ${userId}`);
  if (!r) throw notFound('Run not found');
  return r;
}

runs.get('/', async (c) => {
  const u = c.get('user');
  return c.json({ runs: await q(sql`SELECT r.id, r.project_id, p.name AS project_name, r.status, r.mode, r.engine, left(r.prompt, 300) AS prompt, r.step_count, r.files_changed, r.error,
      r.created_at, r.finished_at, m.display_name AS model FROM agent_runs r LEFT JOIN projects p ON p.id = r.project_id LEFT JOIN ai_models m ON m.id = r.model_id
    WHERE r.user_id = ${u.id} ORDER BY r.created_at DESC LIMIT 100`) });
});

runs.get('/:id', async (c) => {
  const u = c.get('user');
  const r = await ownedRun(u.id, c.req.param('id'));
  const tools = await q(sql`SELECT id, step, tool_name, arguments, status, duration_ms, created_at FROM agent_tool_calls WHERE run_id = ${r.id} ORDER BY created_at`);
  return c.json({ run: r, tool_calls: tools });
});

/** Event log (persisted, real backend events). ?after=<seq>. If ?stream=1 the response is SSE and follows until the run ends. */
runs.get('/:id/events', async (c) => {
  const u = c.get('user');
  const r = await ownedRun(u.id, c.req.param('id'));
  const after = Number(c.req.query('after') || 0);
  if (c.req.query('stream') !== '1') {
    return c.json({ status: r.status, events: await q(sql`SELECT seq, type, message, data, created_at AS at FROM agent_events WHERE run_id = ${r.id} AND seq > ${after} ORDER BY seq LIMIT 1000`) });
  }
  return sseResponse(async (w) => {
    let last = after; const until = Date.now() + 280_000;
    while (!w.closed() && Date.now() < until) {
      const ev = await q<any>(sql`SELECT seq, type, message, data, created_at AS at FROM agent_events WHERE run_id = ${r.id} AND seq > ${last} ORDER BY seq LIMIT 500`);
      for (const e of ev) { w.send('agent', e); last = e.seq; }
      const st = await q1<{ status: string }>(sql`SELECT status FROM agent_runs WHERE id = ${r.id}`);
      if (st && (TERMINAL.includes(st.status) || st.status === 'paused') && !ev.length) { w.send('done', { status: st.status }); return; }
      await new Promise((res) => setTimeout(res, 1000));
    }
  }, c.req.raw.signal);
});

/** Resume a paused/stale run (continues from the checkpoint). */
runs.post('/:id/resume', async (c) => {
  const u = c.get('user');
  const r = await ownedRun(u.id, c.req.param('id'));
  if (TERMINAL.includes(r.status)) throw badRequest(`Run is ${r.status}; use retry instead`);
  return sseResponse(async (w) => {
    await executeRun(r.id, u.id, w);
    const s = await q1<any>(sql`SELECT status FROM agent_runs WHERE id = ${r.id}`);
    w.send('done', { run_id: r.id, status: s?.status });
  }, c.req.raw.signal);
});

/** Retry a failed run — optionally with a different (user-chosen) fallback model. Never switches silently. */
runs.post('/:id/retry', async (c) => {
  const u = c.get('user');
  const r = await ownedRun(u.id, c.req.param('id'));
  const b = await body(c, z.object({ model_id: z.string().uuid().optional() }));
  if (!['failed', 'cancelled'].includes(r.status)) throw badRequest(`Only failed or cancelled runs can be retried (status: ${r.status})`);
  if (b.model_id) await getModel(u.id, b.model_id);
  await q(sql`UPDATE agent_runs SET status = 'queued', error = NULL, finished_at = NULL, attempt = attempt + 1, model_id = coalesce(${b.model_id ?? null}, model_id) WHERE id = ${r.id}`);
  const emit = await makeEmitter(r.id);
  if (b.model_id && b.model_id !== r.model_id) {
    const m = await getModel(u.id, b.model_id);
    await emit('model_switched', `Retrying with ${m.display_name} (chosen by you)`, { from: r.model_id, to: b.model_id });
  } else await emit('info', 'Retrying run');
  await audit(c, u.id, 'agent.run_retry', { type: 'agent_run', id: r.id }, { model_id: b.model_id ?? r.model_id });
  return sseResponse(async (w) => {
    await executeRun(r.id, u.id, w);
    const s = await q1<any>(sql`SELECT status FROM agent_runs WHERE id = ${r.id}`);
    w.send('done', { run_id: r.id, status: s?.status });
  }, c.req.raw.signal);
});

runs.post('/:id/cancel', async (c) => {
  const u = c.get('user');
  const r = await ownedRun(u.id, c.req.param('id'));
  if (TERMINAL.includes(r.status)) return c.json({ ok: true, status: r.status });
  await q(sql`UPDATE agent_runs SET status = 'cancelled', finished_at = now(), lease_until = NULL WHERE id = ${r.id}`);
  const emit = await makeEmitter(r.id);
  await emit('cancelled', 'Run cancelled by user');
  return c.json({ ok: true, status: 'cancelled' });
});

/** Approve or reject a deletion the agent requested. */
runs.post('/:id/approvals/:callId', async (c) => {
  const u = c.get('user');
  const r = await ownedRun(u.id, c.req.param('id'));
  const b = await body(c, z.object({ approve: z.boolean() }));
  const tc = await q1<any>(sql`SELECT id, arguments FROM agent_tool_calls WHERE id = ${c.req.param('callId')} AND run_id = ${r.id} AND status = 'needs_approval'`);
  if (!tc) throw notFound('No pending approval');
  const emit = await makeEmitter(r.id);
  if (!b.approve) {
    await q(sql`UPDATE agent_tool_calls SET status = 'rejected' WHERE id = ${tc.id}`);
    await emit('approval_rejected', `Deletion of ${tc.arguments?.path} rejected`, { path: tc.arguments?.path });
    return c.json({ ok: true, deleted: false });
  }
  const res = await deletePath(r.project_id, String(tc.arguments?.path || ''));
  await q(sql`UPDATE agent_tool_calls SET status = 'approved' WHERE id = ${tc.id}`);
  await snapshotVersion(r.project_id, u.id, 'user', `Approved deletion of ${tc.arguments?.path}`, [{ path: String(tc.arguments?.path), action: 'deleted' }], r.id);
  await emit('editing_files', `Deleted ${tc.arguments?.path} (approved by user)`, { path: tc.arguments?.path, approved: true });
  await audit(c, u.id, 'agent.delete_approved', { type: 'agent_run', id: r.id }, { path: tc.arguments?.path });
  return c.json({ ok: true, deleted: true, result: res });
});

runs.get('/:id/approvals', async (c) => {
  const u = c.get('user');
  const r = await ownedRun(u.id, c.req.param('id'));
  return c.json({ approvals: await q(sql`SELECT id, tool_name, arguments, created_at FROM agent_tool_calls WHERE run_id = ${r.id} AND status = 'needs_approval' ORDER BY created_at`) });
});
