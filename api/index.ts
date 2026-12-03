import type { IncomingMessage, ServerResponse } from 'node:http';

/**
 * Vercel Node.js Function: all /api/* requests are rewritten here (see vercel.json).
 * The app is loaded lazily so a start-up failure returns a readable JSON error
 * (message only — never environment values) instead of FUNCTION_INVOCATION_FAILED.
 */
export const config = { maxDuration: 300 };

type Listener = (req: IncomingMessage, res: ServerResponse) => unknown;
let listener: Promise<Listener> | undefined;

process.on('unhandledRejection', (e: any) => console.error('[api] unhandledRejection', e?.stack || e));

function load(): Promise<Listener> {
  if (!listener) {
    listener = (async () => {
      const [{ getRequestListener }, { app }] = await Promise.all([import('@hono/node-server'), import('../src/app.js')]);
      return getRequestListener(app.fetch, {
        errorHandler: (e: any) => { console.error('[api] request listener error', e?.stack || e); },
      }) as Listener;
    })();
    listener.catch(() => { listener = undefined; });
  }
  return listener;
}

function fail(res: ServerResponse, code: string, e: any) {
  console.error(`[api] ${code}`, e?.stack || e);
  if (res.headersSent) { try { res.end(); } catch {} return; }
  res.statusCode = 500;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify({ error: `Server error: ${String(e?.message || e).slice(0, 300)}`, code }));
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  let fn: Listener;
  try { fn = await load(); } catch (e) { return fail(res, 'startup_failed', e); }
  try { await fn(req, res); } catch (e) { fail(res, 'handler_failed', e); }
}
