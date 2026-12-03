import { q, q1, sql } from '../db/client.js';
import { env, envProviderKey } from '../config/env.js';
import { decrypt } from '../lib/crypto.js';
import { HttpError } from '../lib/http.js';
import type { ProviderAdapter, ResolvedProvider } from './types.js';
import { openaiAdapter } from './adapters/openai.js';
import { anthropicAdapter } from './adapters/anthropic.js';
import { opencodeAdapter } from './adapters/opencode.js';

/** Adapter registry — add a new provider kind by registering one adapter here. */
export const ADAPTERS: Record<string, ProviderAdapter> = {
  openai_compatible: openaiAdapter,
  anthropic: anthropicAdapter,
  opencode: opencodeAdapter,
};
export const adapterFor = (kind: string) => {
  const a = ADAPTERS[kind];
  if (!a) throw new HttpError(500, `No adapter for provider kind ${kind}`);
  return a;
};

type ProviderRow = { id: string; slug: string; name: string; kind: any; default_base_url: string | null; metadata: any };

/** Resolve credentials for a provider: user credential first, then shared env key (if allowed). */
export async function resolveProvider(userId: string, providerIdOrSlug: string, credentialId?: string): Promise<ResolvedProvider> {
  const isUuid = /^[0-9a-f-]{36}$/i.test(providerIdOrSlug);
  const prov = await q1<ProviderRow>(isUuid
    ? sql`SELECT id, slug, name, kind, default_base_url, metadata FROM api_providers WHERE id = ${providerIdOrSlug} AND is_enabled`
    : sql`SELECT id, slug, name, kind, default_base_url, metadata FROM api_providers WHERE slug = ${providerIdOrSlug} AND is_enabled`);
  if (!prov) throw new HttpError(404, 'Provider not found');
  const cred = await q1<any>(credentialId
    ? sql`SELECT id, api_key_encrypted, base_url, extra_config FROM api_credentials WHERE id = ${credentialId} AND user_id = ${userId} AND provider_id = ${prov.id}`
    : sql`SELECT id, api_key_encrypted, base_url, extra_config FROM api_credentials WHERE user_id = ${userId} AND provider_id = ${prov.id} AND status <> 'disabled' ORDER BY (status = 'connected') DESC, updated_at DESC LIMIT 1`);
  if (cred) {
    const baseUrl = (cred.base_url || prov.default_base_url || (prov.slug === 'opencode' ? env.OPENCODE_BASE_URL : '') || '').replace(/\/$/, '');
    if (!baseUrl) throw new HttpError(400, `${prov.name} needs a base URL`);
    return { providerId: prov.id, slug: prov.slug, name: prov.name, kind: prov.kind, baseUrl, apiKey: cred.api_key_encrypted ? decrypt(cred.api_key_encrypted) : '',
      source: 'user', credentialId: cred.id, metadata: { ...prov.metadata, ...(cred.extra_config || {}) } };
  }
  if (env.ALLOW_SHARED_PROVIDER_KEYS) {
    const key = envProviderKey(prov.slug);
    const baseUrl = prov.slug === 'opencode' ? env.OPENCODE_BASE_URL : prov.default_base_url || '';
    if (baseUrl && (key || prov.slug === 'opencode')) {
      return { providerId: prov.id, slug: prov.slug, name: prov.name, kind: prov.kind, baseUrl: baseUrl.replace(/\/$/, ''), apiKey: key, source: 'shared', credentialId: null, metadata: prov.metadata };
    }
  }
  throw new HttpError(412, `${prov.name} is not configured. Add an API key in API Connections.`, 'provider_not_configured');
}

/** Which providers can this user use right now? */
export async function availableProviderIds(userId: string): Promise<Set<string>> {
  const rows = await q<{ id: string; slug: string; has_cred: boolean }>(sql`
    SELECT p.id, p.slug, EXISTS (SELECT 1 FROM api_credentials c WHERE c.provider_id = p.id AND c.user_id = ${userId} AND c.status IN ('connected','untested')) AS has_cred
    FROM api_providers p WHERE p.is_enabled`);
  const set = new Set<string>();
  for (const r of rows) {
    if (r.has_cred) set.add(r.id);
    else if (env.ALLOW_SHARED_PROVIDER_KEYS && (r.slug === 'opencode' ? !!env.OPENCODE_BASE_URL : !!envProviderKey(r.slug))) set.add(r.id);
  }
  return set;
}

/** Fetch the live model list from a provider and upsert into ai_models. Missing models become unavailable. */
export async function refreshModels(userId: string, providerSlugOrId: string) {
  const p = await resolveProvider(userId, providerSlugOrId);
  const models = await adapterFor(p.kind).listModels(p);
  const ids: string[] = [];
  for (const m of models.slice(0, 3000)) {
    ids.push(m.model_id);
    await q(sql`INSERT INTO ai_models (provider_id, model_id, display_name, context_window, max_output_tokens, supports_tools, supports_vision, supports_reasoning,
        input_cost_per_mtok, output_cost_per_mtok, is_available, last_seen_at, metadata)
      VALUES (${p.providerId}, ${m.model_id}, ${m.display_name.slice(0, 255)}, ${m.context_window ?? null}, ${m.max_output_tokens ?? null}, ${m.supports_tools ?? null},
        ${m.supports_vision ?? null}, ${m.supports_reasoning ?? null}, ${m.input_cost_per_mtok ?? null}, ${m.output_cost_per_mtok ?? null}, true, now(), ${JSON.stringify(m.metadata || {})}::jsonb)
      ON CONFLICT (provider_id, model_id) WHERE owner_user_id IS NULL DO UPDATE SET display_name = EXCLUDED.display_name, context_window = EXCLUDED.context_window,
        max_output_tokens = EXCLUDED.max_output_tokens, supports_tools = EXCLUDED.supports_tools, supports_vision = EXCLUDED.supports_vision,
        supports_reasoning = EXCLUDED.supports_reasoning, input_cost_per_mtok = EXCLUDED.input_cost_per_mtok, output_cost_per_mtok = EXCLUDED.output_cost_per_mtok,
        is_available = true, last_seen_at = now(), metadata = EXCLUDED.metadata`);
  }
  await q(sql`UPDATE ai_models SET is_available = false WHERE provider_id = ${p.providerId} AND owner_user_id IS NULL AND NOT (model_id = ANY(ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))))`);
  return { provider: p.slug, count: models.length };
}

export type ModelRow = {
  id: string; model_id: string; display_name: string; context_window: number | null; supports_tools: boolean | null; supports_vision: boolean | null;
  supports_reasoning: boolean | null; input_cost_per_mtok: string | null; output_cost_per_mtok: string | null; is_available: boolean; owner_user_id: string | null;
  provider_id: string; provider_slug: string; provider_name: string; provider_kind: string; is_favorite: boolean | null; last_used_at: string | null; use_count: number | null;
};

export async function getModel(userId: string, modelUuid: string): Promise<ModelRow> {
  const m = await q1<ModelRow>(sql`SELECT m.*, p.slug AS provider_slug, p.name AS provider_name, p.kind AS provider_kind, f.is_favorite, f.last_used_at, f.use_count
    FROM ai_models m JOIN api_providers p ON p.id = m.provider_id LEFT JOIN user_model_preferences f ON f.model_id = m.id AND f.user_id = ${userId}
    WHERE m.id = ${modelUuid} AND (m.owner_user_id IS NULL OR m.owner_user_id = ${userId})`);
  if (!m) throw new HttpError(404, 'Model not found');
  return m;
}

export async function listModelsFor(userId: string): Promise<(ModelRow & { connected: boolean })[]> {
  const avail = await availableProviderIds(userId);
  const rows = await q<ModelRow>(sql`SELECT m.id, m.model_id, m.display_name, m.context_window, m.supports_tools, m.supports_vision, m.supports_reasoning,
      m.input_cost_per_mtok, m.output_cost_per_mtok, m.is_available, m.owner_user_id, m.provider_id, p.slug AS provider_slug, p.name AS provider_name, p.kind AS provider_kind,
      f.is_favorite, f.last_used_at, f.use_count
    FROM ai_models m JOIN api_providers p ON p.id = m.provider_id
    LEFT JOIN user_model_preferences f ON f.model_id = m.id AND f.user_id = ${userId}
    WHERE (m.owner_user_id IS NULL OR m.owner_user_id = ${userId}) AND m.is_available
    ORDER BY f.is_favorite DESC NULLS LAST, f.last_used_at DESC NULLS LAST, p.name, m.display_name`);
  return rows.map((r) => ({ ...r, connected: avail.has(r.provider_id) }));
}

export async function touchModel(userId: string, modelUuid: string) {
  await q(sql`INSERT INTO user_model_preferences (user_id, model_id, last_used_at, use_count) VALUES (${userId}, ${modelUuid}, now(), 1)
    ON CONFLICT (user_id, model_id) DO UPDATE SET last_used_at = now(), use_count = user_model_preferences.use_count + 1`);
}
