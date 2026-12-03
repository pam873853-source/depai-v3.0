import { Hono } from 'hono';
import { z } from 'zod';
import { q, q1, sql } from '../db/client.js';
import { env, envProviderKey } from '../config/env.js';
import { encrypt, last4 } from '../lib/crypto.js';
import { audit } from '../lib/audit.js';
import { body, badRequest, notFound } from '../lib/http.js';
import { rateLimit, assertPublicEndpoint } from '../lib/security.js';

function guardUrl(u?: string) { if (!u) return; try { assertPublicEndpoint(u, env.ALLOW_PRIVATE_ENDPOINTS); } catch (e: any) { throw badRequest(e.message); } }
import { adapterFor, refreshModels, resolveProvider } from '../ai/registry.js';

export const providers = new Hono();

const urlish = z.string().trim().url().max(500).refine((u) => /^https?:\/\//.test(u), 'Must be http(s)');

providers.get('/', async (c) => {
  const u = c.get('user');
  const rows = await q<any>(sql`SELECT p.id, p.slug, p.name, p.kind, p.default_base_url, p.docs_url, p.metadata,
      (SELECT count(*)::int FROM ai_models m WHERE m.provider_id = p.id AND m.is_available AND (m.owner_user_id IS NULL OR m.owner_user_id = ${u.id})) AS model_count,
      coalesce((SELECT json_agg(json_build_object('id', c.id, 'label', c.label, 'key_last4', c.key_last4, 'has_key', c.api_key_encrypted IS NOT NULL, 'base_url', c.base_url,
        'status', c.status, 'last_tested_at', c.last_tested_at, 'last_error', c.last_error, 'extra_config', c.extra_config, 'updated_at', c.updated_at) ORDER BY c.created_at)
        FROM api_credentials c WHERE c.provider_id = p.id AND c.user_id = ${u.id}), '[]') AS credentials
    FROM api_providers p WHERE p.is_enabled ORDER BY (p.slug = 'opencode') DESC, p.name`);
  return c.json({ providers: rows.map((r) => ({ ...r,
    shared_available: env.ALLOW_SHARED_PROVIDER_KEYS && (r.slug === 'opencode' ? !!env.OPENCODE_BASE_URL : !!envProviderKey(r.slug) && !!r.default_base_url),
    metadata: { requires_base_url: !!r.metadata?.requires_base_url } })) });
});

const credSchema = z.object({
  provider: z.string().min(2).max(48),
  label: z.string().trim().min(1).max(120).default('default'),
  api_key: z.string().trim().max(500).optional(),
  base_url: urlish.optional().or(z.literal('')),
  username: z.string().trim().max(120).optional(),
});

providers.post('/credentials', async (c) => {
  const u = c.get('user');
  await rateLimit(`cred:${u.id}`, 30, 3600);
  const b = await body(c, credSchema);
  const prov = await q1<any>(sql`SELECT id, slug, kind, metadata, default_base_url FROM api_providers WHERE slug = ${b.provider} AND is_enabled`);
  if (!prov) throw notFound('Unknown provider');
  guardUrl(b.base_url);
  if (!b.base_url && !prov.default_base_url && !(prov.slug === 'opencode' && env.OPENCODE_BASE_URL)) throw badRequest('This provider needs a base URL / server URL');
  if (prov.kind !== 'opencode' && prov.slug !== 'custom' && !b.api_key) throw badRequest('API key is required');
  const extra = b.username ? { username: b.username } : {};
  const row = await q1<{ id: string }>(sql`INSERT INTO api_credentials (user_id, provider_id, label, api_key_encrypted, key_last4, base_url, extra_config)
    VALUES (${u.id}, ${prov.id}, ${b.label}, ${b.api_key ? encrypt(b.api_key) : null}, ${b.api_key ? last4(b.api_key) : null}, ${b.base_url || null}, ${JSON.stringify(extra)}::jsonb)
    ON CONFLICT (user_id, provider_id, label) DO UPDATE SET api_key_encrypted = coalesce(EXCLUDED.api_key_encrypted, api_credentials.api_key_encrypted),
      key_last4 = coalesce(EXCLUDED.key_last4, api_credentials.key_last4), base_url = EXCLUDED.base_url, extra_config = EXCLUDED.extra_config, status = 'untested', last_error = NULL
    RETURNING id`);
  await audit(c, u.id, 'credential.saved', { type: 'api_credential', id: row!.id }, { provider: prov.slug });
  return c.json({ ok: true, id: row!.id }, 201);
});

providers.patch('/credentials/:id', async (c) => {
  const u = c.get('user');
  const b = await body(c, z.object({ label: z.string().trim().min(1).max(120).optional(), api_key: z.string().trim().max(500).optional(), base_url: urlish.optional().or(z.literal('')), disabled: z.boolean().optional() }));
  guardUrl(b.base_url || undefined);
  const cur = await q1(sql`SELECT id FROM api_credentials WHERE id = ${c.req.param('id')} AND user_id = ${u.id}`);
  if (!cur) throw notFound('Credential not found');
  await q(sql`UPDATE api_credentials SET
      label = coalesce(${b.label ?? null}, label),
      api_key_encrypted = ${b.api_key ? sql`${encrypt(b.api_key)}` : sql`api_key_encrypted`},
      key_last4 = ${b.api_key ? sql`${last4(b.api_key)}` : sql`key_last4`},
      base_url = ${b.base_url === undefined ? sql`base_url` : sql`${b.base_url || null}`},
      status = ${b.disabled === true ? sql`'disabled'` : b.disabled === false || b.api_key || b.base_url !== undefined ? sql`'untested'` : sql`status`}
    WHERE id = ${c.req.param('id')} AND user_id = ${u.id}`);
  await audit(c, u.id, 'credential.updated', { type: 'api_credential', id: c.req.param('id') });
  return c.json({ ok: true });
});

providers.delete('/credentials/:id', async (c) => {
  const u = c.get('user');
  const r = await q(sql`DELETE FROM api_credentials WHERE id = ${c.req.param('id')} AND user_id = ${u.id} RETURNING id`);
  if (!r.length) throw notFound('Credential not found');
  await audit(c, u.id, 'credential.deleted', { type: 'api_credential', id: c.req.param('id') });
  return c.json({ ok: true });
});

/** Real connectivity test against the provider. Also refreshes the model list on success. */
providers.post('/:slug/test', async (c) => {
  const u = c.get('user');
  await rateLimit(`ptest:${u.id}`, 30, 600);
  const credId = c.req.query('credential_id') || undefined;
  let p;
  try { p = await resolveProvider(u.id, c.req.param('slug'), credId); }
  catch (e: any) { return c.json({ ok: false, error: e.message }, 200); }
  const t0 = Date.now();
  try {
    const r = await adapterFor(p.kind).test(p);
    if (p.credentialId) await q(sql`UPDATE api_credentials SET status = 'connected', last_tested_at = now(), last_error = NULL WHERE id = ${p.credentialId}`);
    let refreshed = null;
    try { refreshed = await refreshModels(u.id, p.slug); } catch (e: any) { refreshed = { error: e.message }; }
    return c.json({ ok: true, detail: r.detail, latency_ms: Date.now() - t0, source: p.source, models: refreshed });
  } catch (e: any) {
    if (p.credentialId) await q(sql`UPDATE api_credentials SET status = 'failed', last_tested_at = now(), last_error = ${String(e.message).slice(0, 1000)} WHERE id = ${p.credentialId}`);
    return c.json({ ok: false, error: e.message, latency_ms: Date.now() - t0, source: p.source });
  }
});

providers.post('/:slug/refresh-models', async (c) => {
  const u = c.get('user');
  await rateLimit(`prefresh:${u.id}`, 20, 600);
  const r = await refreshModels(u.id, c.req.param('slug'));
  return c.json({ ok: true, ...r });
});
