import { Hono } from 'hono';
import { ZodError } from 'zod';
import { env, assertCoreEnv } from './config/env.js';
import { q, sql } from './db/client.js';
import { HttpError, clientIp } from './lib/http.js';
import { securityHeaders } from './lib/security.js';
import { requireAuth } from './middleware/auth.js';
import { auth } from './routes/auth.js';
import { oauth } from './routes/oauth.js';
import { providers } from './routes/providers.js';
import { models } from './routes/models.js';
import { projects } from './routes/projects.js';
import { conversations } from './routes/conversations.js';
import { runs } from './routes/runs.js';
import { github } from './routes/github.js';
import { analytics } from './routes/analytics.js';
import { account } from './routes/account.js';
import { system, status } from './routes/system.js';

export const app = new Hono().basePath('/api');

app.use('*', securityHeaders);
app.use('*', async (c, next) => {
  const t0 = Date.now();
  await next();
  c.header('Cache-Control', c.res.headers.get('Cache-Control') || 'no-store');
  if (!env.REQUEST_LOGGING || c.req.path === '/api/health') return;
  const user = c.get('user') as any;
  q(sql`INSERT INTO api_request_logs (user_id, method, path, status_code, duration_ms, ip_address)
    VALUES (${user?.id ?? null}, ${c.req.method}, ${c.req.path.slice(0, 500)}, ${c.res.status}, ${Date.now() - t0}, ${clientIp(c)}::inet)`).catch(() => {});
});

app.route('/', system);
app.route('/auth/github', oauth);
app.route('/auth', auth);

const secured = new Hono();
secured.use('*', requireAuth);
secured.route('/status', status);
secured.route('/providers', providers);
secured.route('/models', models);
secured.route('/projects', projects);
secured.route('/conversations', conversations);
secured.route('/runs', runs);
secured.route('/github', github);
secured.route('/analytics', analytics);
secured.route('/account', account);
app.route('/', secured);

app.notFound((c) => c.json({ error: 'Not found', code: 'not_found' }, 404));
app.onError((err: any, c) => {
  if (err instanceof HttpError) return c.json({ error: err.message, code: err.code, details: err.details }, err.status as any);
  if (err instanceof ZodError) return c.json({ error: err.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), code: 'validation_error' }, 400);
  // drizzle-orm wraps driver errors (DrizzleQueryError) — the PostgreSQL error is in `cause`.
  const pgErr: any = err?.cause && typeof err.cause === 'object' ? err.cause : err;
  const pgCode: string | undefined = typeof pgErr?.code === 'string' ? pgErr.code : undefined;
  const missingEnv = assertCoreEnv();
  if (missingEnv.length) {
    console.error('[api] missing environment variables:', missingEnv.join(', '));
    return c.json({ error: `Server is not configured. Missing environment variables: ${missingEnv.join(', ')}`, code: 'server_misconfigured' }, 503);
  }
  if (pgCode === '22P02') return c.json({ error: 'Invalid identifier', code: 'bad_request' }, 400);
  if (pgCode === '23505') return c.json({ error: 'Already exists', code: 'conflict' }, 409);
  if (pgCode === '42P01' || pgCode === '42703' || pgCode === '42704' || pgCode === '42883') {
    console.error('[api] database schema incomplete', c.req.path, pgErr?.message);
    return c.json({ error: 'Database schema is incomplete. Run db/schema.sql (or `npm run db:migrate`) against DATABASE_URL, then retry.', code: 'schema_missing' }, 503);
  }
  if (pgCode === '28P01' || pgCode === '3D000' || pgCode === '57P01' || pgCode === '53300'
      || ['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'ECONNRESET'].includes(pgCode || '')
      || /timeout exceeded when trying to connect|Connection terminated/i.test(String(pgErr?.message))) {
    console.error('[api] database unavailable', pgCode, pgErr?.message);
    return c.json({ error: 'Database is unavailable. Check DATABASE_URL (use the Neon pooled connection string with sslmode=require).', code: 'db_unavailable' }, 503);
  }
  console.error('[api] unhandled', c.req.method, c.req.path, err);
  q(sql`INSERT INTO audit_logs (action, metadata) VALUES ('system.error', ${JSON.stringify({ path: c.req.path, message: String(pgErr?.message || err?.message).slice(0, 500) })}::jsonb)`).catch(() => {});
  return c.json({ error: env.isProd ? 'Internal server error' : String(pgErr?.message || err?.message || err), code: 'internal' }, 500);
});
