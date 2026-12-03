import { Hono } from 'hono';
import { z } from 'zod';
import { q, q1, sql } from '../db/client.js';
import { body, notFound } from '../lib/http.js';
import { availableProviderIds, listModelsFor, refreshModels } from '../ai/registry.js';
import { routeModel, type Mode } from '../ai/router.js';

export const models = new Hono();

models.get('/', async (c) => {
  const u = c.get('user');
  const search = (c.req.query('search') || '').toLowerCase();
  const onlyConnected = c.req.query('connected') !== 'false';
  let rows = await listModelsFor(u.id);
  if (onlyConnected) rows = rows.filter((r) => r.connected);
  if (search) rows = rows.filter((r) => `${r.model_id} ${r.display_name} ${r.provider_name}`.toLowerCase().includes(search));
  const settings = await q1<{ default_model_id: string | null }>(sql`SELECT default_model_id FROM user_settings WHERE user_id = ${u.id}`);
  return c.json({
    models: rows.slice(0, 1500),
    favorites: rows.filter((r) => r.is_favorite).map((r) => r.id),
    recent: rows.filter((r) => r.last_used_at).sort((a, b) => +new Date(b.last_used_at!) - +new Date(a.last_used_at!)).slice(0, 8).map((r) => r.id),
    default_model_id: settings?.default_model_id ?? null,
    total: rows.length,
  });
});

/** Refresh model lists from every provider the user can access. */
models.post('/refresh', async (c) => {
  const u = c.get('user');
  const ids = await availableProviderIds(u.id);
  const provs = await q<{ id: string; slug: string; name: string }>(sql`SELECT id, slug, name FROM api_providers WHERE is_enabled`);
  const results: any[] = [];
  for (const p of provs.filter((p) => ids.has(p.id))) {
    try { results.push({ ...(await refreshModels(u.id, p.slug)), provider: p.slug, ok: true }); }
    catch (e: any) { results.push({ provider: p.slug, ok: false, error: e.message }); }
  }
  return c.json({ results });
});

models.post('/custom', async (c) => {
  const u = c.get('user');
  const b = await body(c, z.object({ provider: z.string().min(2).max(48), model_id: z.string().trim().min(1).max(255), display_name: z.string().trim().max(255).optional(),
    context_window: z.number().int().positive().optional(), supports_tools: z.boolean().optional(), supports_vision: z.boolean().optional() }));
  const prov = await q1<{ id: string }>(sql`SELECT id FROM api_providers WHERE slug = ${b.provider}`);
  if (!prov) throw notFound('Unknown provider');
  const row = await q1<{ id: string }>(sql`INSERT INTO ai_models (provider_id, owner_user_id, model_id, display_name, context_window, supports_tools, supports_vision, metadata)
    VALUES (${prov.id}, ${u.id}, ${b.model_id}, ${b.display_name || b.model_id}, ${b.context_window ?? null}, ${b.supports_tools ?? null}, ${b.supports_vision ?? null}, '{"custom":true}'::jsonb)
    ON CONFLICT (provider_id, model_id, owner_user_id) WHERE owner_user_id IS NOT NULL DO UPDATE SET display_name = EXCLUDED.display_name, context_window = EXCLUDED.context_window,
      supports_tools = EXCLUDED.supports_tools, supports_vision = EXCLUDED.supports_vision, is_available = true
    RETURNING id`);
  return c.json({ ok: true, id: row!.id }, 201);
});

models.delete('/custom/:id', async (c) => {
  const u = c.get('user');
  const r = await q(sql`DELETE FROM ai_models WHERE id = ${c.req.param('id')} AND owner_user_id = ${u.id} RETURNING id`);
  if (!r.length) throw notFound('Custom model not found');
  return c.json({ ok: true });
});

models.post('/:id/favorite', async (c) => {
  const u = c.get('user');
  const b = await body(c, z.object({ favorite: z.boolean() }));
  const m = await q1(sql`SELECT 1 FROM ai_models WHERE id = ${c.req.param('id')} AND (owner_user_id IS NULL OR owner_user_id = ${u.id})`);
  if (!m) throw notFound('Model not found');
  await q(sql`INSERT INTO user_model_preferences (user_id, model_id, is_favorite) VALUES (${u.id}, ${c.req.param('id')}, ${b.favorite})
    ON CONFLICT (user_id, model_id) DO UPDATE SET is_favorite = EXCLUDED.is_favorite`);
  return c.json({ ok: true });
});

models.post('/route', async (c) => {
  const u = c.get('user');
  const b = await body(c, z.object({ prompt: z.string().max(20000), mode: z.enum(['auto', 'coding', 'debug', 'planning', 'agent', 'general', 'fast', 'deep']), need_tools: z.boolean().default(false) }));
  const d = await routeModel(u.id, b.prompt, b.mode as Mode, { needTools: b.need_tools, approxTokens: Math.ceil(b.prompt.length / 3.5) + 4000 });
  return c.json({ model: { id: d.model.id, display_name: d.model.display_name, provider: d.model.provider_name }, reason: d.reason, alternatives: d.alternatives });
});
