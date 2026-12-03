import { Hono } from 'hono';
import { q, q1, sql } from '../db/client.js';
import { env } from '../config/env.js';
import { sandboxStatus } from '../sandbox/index.js';

/** Public endpoints. Never return secrets or raw environment values — only booleans. */
export const system = new Hono();

system.get('/health', async (c) => {
  const t0 = Date.now();
  let db = false; let dbError: string | null = null;
  try { await q1(sql`SELECT 1 AS ok`); db = true; } catch (e: any) { dbError = env.isProd ? 'unavailable' : e.message; }
  return c.json({ ok: db, db, db_error: dbError, latency_ms: Date.now() - t0, version: '3.0.0', time: new Date().toISOString() }, db ? 200 : 503);
});

system.get('/public/plans', async (c) => {
  const plans = await q(sql`SELECT code, name, description, price_cents, currency, billing_interval, monthly_agent_runs, max_projects, max_upload_mb, features
    FROM subscription_plans WHERE is_active ORDER BY sort_order, price_cents`);
  return c.json({ plans });
});

system.get('/public/config', async (c) => {
  const st = sandboxStatus();
  const settings = await q<{ key: string; value: any }>(sql`SELECT key, value FROM system_settings WHERE is_public`);
  return c.json({
    github_oauth: !!(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET),
    email_delivery: !!env.RESEND_API_KEY,
    require_email_verification: env.REQUIRE_EMAIL_VERIFICATION,
    sandbox: { provider: st.provider, configured: st.configured },
    opencode_server: !!env.OPENCODE_BASE_URL,
    limits: { zip_upload_mb: env.ZIP_MAX_UPLOAD_MB, zip_extracted_mb: env.ZIP_MAX_EXTRACTED_MB, zip_max_entries: env.ZIP_MAX_ENTRIES },
    settings: Object.fromEntries(settings.map((s) => [s.key, s.value])),
  });
});

/** Authenticated integration status overview for the dashboard. */
export const status = new Hono();
status.get('/', async (c) => {
  const u = c.get('user');
  const st = sandboxStatus();
  const creds = await q<any>(sql`SELECT p.slug, c.status FROM api_credentials c JOIN api_providers p ON p.id = c.provider_id WHERE c.user_id = ${u.id}`);
  const gh = await q1<any>(sql`SELECT github_login, scopes FROM github_connections WHERE user_id = ${u.id}`);
  const models = await q1<{ n: number }>(sql`SELECT count(*)::int AS n FROM ai_models WHERE is_available AND (owner_user_id IS NULL OR owner_user_id = ${u.id})`);
  return c.json({ sandbox: st, credentials: creds, github: gh ? { login: gh.github_login, scopes: gh.scopes } : null, known_models: models?.n ?? 0,
    opencode: { shared_server: !!env.OPENCODE_BASE_URL && env.ALLOW_SHARED_PROVIDER_KEYS } });
});
