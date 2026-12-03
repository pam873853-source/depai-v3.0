import { Hono } from 'hono';
import { q, q1, sql } from '../db/client.js';

export const analytics = new Hono();
const RANGES: Record<string, { interval: string; bucket: string; points: number }> = {
  '24h': { interval: '24 hours', bucket: 'hour', points: 24 },
  '7d': { interval: '7 days', bucket: 'day', points: 7 },
  '30d': { interval: '30 days', bucket: 'day', points: 30 },
};

/** Every number comes from real recorded rows; empty accounts show zeros. */
analytics.get('/', async (c) => {
  const u = c.get('user');
  const range = RANGES[c.req.query('range') || '7d'] || RANGES['7d'];
  const iv = sql.raw(`interval '${range.interval}'`);
  const bucket = sql.raw(`'${range.bucket}'`);
  const step = sql.raw(`interval '1 ${range.bucket}'`);
  const totals = await q1<any>(sql`SELECT
      (SELECT count(*) FROM token_usage WHERE user_id = ${u.id} AND created_at > now() - ${iv})::bigint AS requests,
      (SELECT coalesce(sum(total_tokens),0) FROM token_usage WHERE user_id = ${u.id} AND created_at > now() - ${iv})::bigint AS tokens,
      (SELECT count(*) FROM token_usage WHERE user_id = ${u.id} AND created_at > now() - ${iv} AND NOT success)::bigint AS failed_requests,
      (SELECT count(*) FROM projects WHERE user_id = ${u.id} AND status <> 'archived' AND last_activity_at > now() - ${iv})::bigint AS active_projects,
      (SELECT count(*) FROM projects WHERE user_id = ${u.id})::bigint AS total_projects,
      (SELECT coalesce(sum(files_generated),0) FROM usage_analytics WHERE user_id = ${u.id} AND day > current_date - ${iv})::bigint AS generated_files,
      (SELECT count(*) FROM agent_runs WHERE user_id = ${u.id} AND status = 'completed' AND created_at > now() - ${iv})::bigint AS tasks_succeeded,
      (SELECT count(*) FROM agent_runs WHERE user_id = ${u.id} AND status = 'failed' AND created_at > now() - ${iv})::bigint AS tasks_failed,
      (SELECT count(*) FROM github_push_logs WHERE user_id = ${u.id} AND status = 'success' AND created_at > now() - ${iv})::bigint AS github_pushes,
      (SELECT count(*) FROM zip_uploads WHERE user_id = ${u.id} AND created_at > now() - ${iv})::bigint AS zip_uploads,
      (SELECT count(*) FROM zip_archives WHERE user_id = ${u.id} AND created_at > now() - ${iv})::bigint AS zip_downloads,
      (SELECT round(avg(latency_ms)) FROM token_usage WHERE user_id = ${u.id} AND created_at > now() - ${iv} AND success)::int AS avg_latency_ms`);
  const series = await q(sql`SELECT g.t AS bucket,
      coalesce((SELECT count(*) FROM token_usage x WHERE x.user_id = ${u.id} AND date_trunc(${bucket}, x.created_at) = g.t), 0)::int AS requests,
      coalesce((SELECT sum(total_tokens) FROM token_usage x WHERE x.user_id = ${u.id} AND date_trunc(${bucket}, x.created_at) = g.t), 0)::bigint AS tokens,
      coalesce((SELECT count(*) FROM agent_runs r WHERE r.user_id = ${u.id} AND date_trunc(${bucket}, r.created_at) = g.t), 0)::int AS runs
    FROM generate_series(date_trunc(${bucket}, now()) - ${step} * ${range.points - 1}, date_trunc(${bucket}, now()), ${step}) AS g(t) ORDER BY g.t`);
  const models = await q(sql`SELECT model_name, provider_slug, count(*)::int AS requests, coalesce(sum(total_tokens),0)::bigint AS tokens,
      round(100.0 * avg(CASE WHEN success THEN 1 ELSE 0 END), 1)::float AS success_rate
    FROM token_usage WHERE user_id = ${u.id} AND created_at > now() - ${iv} GROUP BY model_name, provider_slug ORDER BY requests DESC LIMIT 12`);
  const projects = await q(sql`SELECT p.id, p.name, count(r.id)::int AS runs, coalesce(sum(r.files_changed),0)::int AS files_changed, max(r.created_at) AS last_run
    FROM projects p JOIN agent_runs r ON r.project_id = p.id AND r.created_at > now() - ${iv} WHERE p.user_id = ${u.id} GROUP BY p.id, p.name ORDER BY runs DESC LIMIT 10`);
  return c.json({ range: c.req.query('range') || '7d', totals, series, models, projects });
});

analytics.get('/dashboard', async (c) => {
  const u = c.get('user');
  const s = await q1<any>(sql`SELECT
      (SELECT count(*) FROM projects WHERE user_id = ${u.id} AND status <> 'archived')::int AS projects,
      (SELECT count(*) FROM conversations WHERE user_id = ${u.id})::int AS conversations,
      (SELECT count(*) FROM agent_runs WHERE user_id = ${u.id} AND status IN ('running','queued','paused'))::int AS active_runs,
      (SELECT count(*) FROM token_usage WHERE user_id = ${u.id} AND created_at > now() - interval '24 hours')::int AS requests_24h,
      (SELECT coalesce(sum(total_tokens),0) FROM token_usage WHERE user_id = ${u.id} AND created_at > now() - interval '24 hours')::bigint AS tokens_24h`);
  const recentProjects = await q(sql`SELECT id, name, language, framework, total_files, last_activity_at, github_full_name FROM projects WHERE user_id = ${u.id} AND status <> 'archived' ORDER BY last_activity_at DESC LIMIT 6`);
  const recentRuns = await q(sql`SELECT r.id, r.status, left(r.prompt, 140) AS prompt, r.created_at, p.name AS project_name, r.project_id FROM agent_runs r LEFT JOIN projects p ON p.id = r.project_id
    WHERE r.user_id = ${u.id} ORDER BY r.created_at DESC LIMIT 6`);
  const recentChats = await q(sql`SELECT id, title, last_message_at FROM conversations WHERE user_id = ${u.id} ORDER BY last_message_at DESC LIMIT 6`);
  return c.json({ stats: s, recent_projects: recentProjects, recent_runs: recentRuns, recent_conversations: recentChats });
});
