import { Hono } from 'hono';
import { ZodError } from 'zod';
import { env } from './config/env.js';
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
  if (err?.code === '22P02') return c.json({ error: 'Invalid identifier', code: 'bad_request' }, 400);
  if (err?.code === '23505') return c.json({ error: 'Already exists', code: 'conflict' }, 409);
  console.error('[api] unhandled', c.req.method, c.req.path, err);
  q(sql`INSERT INTO audit_logs (action, metadata) VALUES ('system.error', ${JSON.stringify({ path: c.req.path, message: String(err?.message).slice(0, 500) })}::jsonb)`).catch(() => {});
  return c.json({ error: env.isProd ? 'Internal server error' : String(err?.message || err), code: 'internal' }, 500);
});
