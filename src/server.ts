import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { app as api } from './app.js';
import { assertCoreEnv } from './config/env.js';
import { SECURITY_HEADERS } from './lib/headers.js';

/** Local / container server: serves the static frontend from ./public and the API under /api. */
const missingEnv = assertCoreEnv();
if (missingEnv.length) console.warn('[depai] missing required env:', missingEnv.join(', '));
const root = new Hono();
root.use('*', async (c, next) => { await next(); for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!c.res.headers.has(k)) c.res.headers.set(k, v); });
root.get('/health', (c) => c.redirect('/api/health', 302));
root.route('/', api);
const PAGES: Record<string, string> = { '/': 'index.html', '/auth': 'auth.html', '/app': 'app.html', '/docs': 'docs.html' };
root.use('*', async (c, next) => {
  const page = PAGES[c.req.path.replace(/\/$/, '') || '/'];
  if (page) return serveStatic({ root: './public', path: page })(c, next);
  await next();
});
root.use('*', serveStatic({ root: './public' }));
root.notFound((c) => c.text('Not found', 404));

const port = Number(process.env.PORT || 3000);
serve({ fetch: root.fetch, port, hostname: process.env.HOST || '0.0.0.0' }, (i) => console.log(`DEPAI V3.0 listening on http://localhost:${i.port}`));
