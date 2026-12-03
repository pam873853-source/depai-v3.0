import { Hono } from 'hono';
import { z } from 'zod';
import { q, q1, sql } from '../db/client.js';
import { body, notFound } from '../lib/http.js';
import { audit } from '../lib/audit.js';

export const account = new Hono();

account.patch('/profile', async (c) => {
  const u = c.get('user');
  const b = await body(c, z.object({ display_name: z.string().trim().max(120).optional(), bio: z.string().max(500).optional(), company: z.string().max(120).optional(), location: z.string().max(120).optional(), website: z.string().max(300).optional(),
    avatar_url: z.string().url().max(500).refine((x) => x.startsWith('https://'), 'https only').optional().or(z.literal('')), timezone: z.string().max(64).optional() }));
  await q(sql`INSERT INTO user_profiles (user_id) VALUES (${u.id}) ON CONFLICT (user_id) DO NOTHING`);
  await q(sql`UPDATE user_profiles SET display_name = coalesce(${b.display_name ?? null}, display_name), bio = coalesce(${b.bio ?? null}, bio),
    avatar_url = ${b.avatar_url === undefined ? sql`avatar_url` : sql`${b.avatar_url || null}`}, timezone = coalesce(${b.timezone ?? null}, timezone), company = coalesce(${b.company ?? null}, company), location = coalesce(${b.location ?? null}, location), website = coalesce(${b.website ?? null}, website)
    WHERE user_id = ${u.id}`);
  return c.json({ ok: true });
});

const settingsSchema = z.object({
  default_model_id: z.string().uuid().nullable().optional(),
  default_mode: z.enum(['auto', 'coding', 'debug', 'planning', 'agent', 'general', 'fast', 'deep']).optional(),
  default_engine: z.enum(['depai', 'opencode']).optional(),
  auto_commit: z.boolean().optional(), auto_push: z.boolean().optional(), push_confirmation: z.boolean().optional(),
  default_branch: z.string().trim().regex(/^[\w./-]{1,255}$/).optional(),
  commit_message_template: z.string().trim().min(1).max(300).optional(),
  reduced_motion: z.boolean().optional(), sidebar_collapsed: z.boolean().optional(), allow_agent_delete: z.boolean().optional(),
  preferences: z.record(z.string(), z.unknown()).optional(),
});

account.get('/settings', async (c) => {
  const u = c.get('user');
  await q(sql`INSERT INTO user_settings (user_id) VALUES (${u.id}) ON CONFLICT DO NOTHING`);
  return c.json({ settings: await q1(sql`SELECT * FROM user_settings WHERE user_id = ${u.id}`) });
});

account.patch('/settings', async (c) => {
  const u = c.get('user');
  const b = await body(c, settingsSchema);
  if (b.default_model_id) { const m = await q1(sql`SELECT 1 FROM ai_models WHERE id = ${b.default_model_id} AND (owner_user_id IS NULL OR owner_user_id = ${u.id})`); if (!m) throw notFound('Model not found'); }
  await q(sql`INSERT INTO user_settings (user_id) VALUES (${u.id}) ON CONFLICT DO NOTHING`);
  const sets = Object.entries(b).filter(([, v]) => v !== undefined).map(([k, v]) =>
    k === 'preferences' ? sql`preferences = preferences || ${JSON.stringify(v)}::jsonb` : k === 'default_mode' ? sql`default_mode = ${v}::agent_mode` : sql`${sql.raw(k)} = ${v as any}`);
  if (sets.length) await q(sql`UPDATE user_settings SET ${sql.join(sets, sql`, `)} WHERE user_id = ${u.id}`);
  if ('auto_push' in b || 'push_confirmation' in b) await audit(c, u.id, 'settings.github_push', {}, { auto_push: b.auto_push, push_confirmation: b.push_confirmation });
  return c.json({ ok: true, settings: await q1(sql`SELECT * FROM user_settings WHERE user_id = ${u.id}`) });
});

account.get('/notifications', async (c) => {
  const u = c.get('user');
  return c.json({ notifications: await q(sql`SELECT id, type, title, body, link, read_at, created_at FROM notifications WHERE user_id = ${u.id} ORDER BY created_at DESC LIMIT 50`),
    unread: (await q1<{ n: number }>(sql`SELECT count(*)::int AS n FROM notifications WHERE user_id = ${u.id} AND read_at IS NULL`))?.n ?? 0 });
});
account.post('/notifications/read', async (c) => {
  const u = c.get('user');
  await q(sql`UPDATE notifications SET read_at = now() WHERE user_id = ${u.id} AND read_at IS NULL`);
  return c.json({ ok: true });
});

account.get('/audit', async (c) => {
  const u = c.get('user');
  return c.json({ logs: await q(sql`SELECT action, target_type, target_id, host(ip_address) AS ip, left(user_agent, 120) AS user_agent, metadata, created_at FROM audit_logs WHERE user_id = ${u.id} ORDER BY created_at DESC LIMIT 100`) });
});

/* Tasks (manual tasks + agent plan items) */
account.get('/tasks', async (c) => {
  const u = c.get('user');
  return c.json({ tasks: await q(sql`SELECT t.*, p.name AS project_name FROM project_tasks t LEFT JOIN projects p ON p.id = t.project_id WHERE t.user_id = ${u.id}
    ${c.req.query('status') ? sql`AND t.status = ${c.req.query('status')}::task_status` : sql``} ORDER BY t.status = 'done', t.updated_at DESC LIMIT 300`) });
});
account.post('/tasks', async (c) => {
  const u = c.get('user');
  const b = await body(c, z.object({ title: z.string().trim().min(1).max(300), description: z.string().max(5000).default(''), project_id: z.string().uuid().nullable().optional() }));
  if (b.project_id) { const p = await q1(sql`SELECT 1 FROM projects WHERE id = ${b.project_id} AND user_id = ${u.id}`); if (!p) throw notFound('Project not found'); }
  return c.json({ task: await q1(sql`INSERT INTO project_tasks (user_id, project_id, title, description) VALUES (${u.id}, ${b.project_id ?? null}, ${b.title}, ${b.description}) RETURNING *`) }, 201);
});
account.patch('/tasks/:id', async (c) => {
  const u = c.get('user');
  const b = await body(c, z.object({ title: z.string().trim().min(1).max(300).optional(), description: z.string().max(5000).optional(), status: z.enum(['todo', 'in_progress', 'done', 'failed', 'cancelled']).optional() }));
  const r = await q(sql`UPDATE project_tasks SET title = coalesce(${b.title ?? null}, title), description = coalesce(${b.description ?? null}, description),
    status = coalesce(${b.status ?? null}::task_status, status), completed_at = CASE WHEN ${b.status ?? null} = 'done' THEN now() WHEN ${b.status ?? null}::text IS NOT NULL THEN NULL ELSE completed_at END
    WHERE id = ${c.req.param('id')} AND user_id = ${u.id} RETURNING id`);
  if (!r.length) throw notFound('Task not found');
  return c.json({ ok: true });
});
account.delete('/tasks/:id', async (c) => {
  const u = c.get('user');
  const r = await q(sql`DELETE FROM project_tasks WHERE id = ${c.req.param('id')} AND user_id = ${u.id} RETURNING id`);
  if (!r.length) throw notFound('Task not found');
  return c.json({ ok: true });
});

account.get('/zip-history', async (c) => {
  const u = c.get('user');
  return c.json({
    uploads: await q(sql`SELECT z.id, z.file_name, z.size_bytes, z.status, z.entry_count, z.extracted_count, z.extracted_bytes, jsonb_array_length(z.skipped) AS skipped_count, z.rejection_reason, z.project_id, p.name AS project_name, z.created_at
      FROM zip_uploads z LEFT JOIN projects p ON p.id = z.project_id WHERE z.user_id = ${u.id} ORDER BY z.created_at DESC LIMIT 50`),
    downloads: await q(sql`SELECT a.id, a.file_name, a.file_count, a.size_bytes, a.sha256, jsonb_array_length(a.excluded) AS excluded_count, a.project_id, p.name AS project_name, a.created_at
      FROM zip_archives a LEFT JOIN projects p ON p.id = a.project_id WHERE a.user_id = ${u.id} ORDER BY a.created_at DESC LIMIT 50`),
  });
});
account.get('/zip-uploads/:id', async (c) => {
  const u = c.get('user');
  const z = await q1(sql`SELECT * FROM zip_uploads WHERE id = ${c.req.param('id')} AND user_id = ${u.id}`);
  if (!z) throw notFound('Upload not found');
  return c.json({ upload: z });
});
