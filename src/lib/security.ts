import type { Context, MiddlewareHandler } from 'hono';
import { q1, sql } from '../db/client.js';
import { env } from '../config/env.js';
import { HttpError, clientIp } from './http.js';

/**
 * Fixed-window rate limiter backed by Postgres, so it works across serverless instances.
 */
export async function rateLimit(key: string, limit: number, windowSec: number): Promise<void> {
  const row = await q1<{ hits: number }>(sql`
    INSERT INTO rate_limit_buckets (bucket_key, window_start, hits)
    VALUES (${key}, to_timestamp(floor(extract(epoch from now()) / ${windowSec}) * ${windowSec}), 1)
    ON CONFLICT (bucket_key, window_start) DO UPDATE SET hits = rate_limit_buckets.hits + 1
    RETURNING hits`);
  if (Math.random() < 0.01) {
    q1(sql`DELETE FROM rate_limit_buckets WHERE window_start < now() - interval '1 day'`).catch(() => {});
  }
  if (row && row.hits > limit) throw new HttpError(429, 'Too many requests. Please slow down and try again shortly.', 'rate_limited');
}

export function limitByIp(name: string, limit: number, windowSec: number): MiddlewareHandler {
  return async (c, next) => {
    await rateLimit(`${name}:ip:${clientIp(c) ?? 'unknown'}`, limit, windowSec);
    await next();
  };
}

/** Origin check for every state-changing request (defence in depth with SameSite + CSRF token). */
export function sameOrigin(c: Context): boolean {
  const origin = c.req.header('origin') || c.req.header('referer');
  if (!origin) return !env.isProd; // non-browser clients in dev (tests, curl)
  try {
    const o = new URL(origin);
    const allowed = new Set([new URL(env.APP_URL).host]);
    const host = c.req.header('x-forwarded-host') || c.req.header('host');
    if (host) allowed.add(host);
    return allowed.has(o.host);
  } catch { return false; }
}

export const securityHeaders: MiddlewareHandler = async (c, next) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  c.header('X-Frame-Options', 'DENY');
  c.header('Cross-Origin-Opener-Policy', 'same-origin');
  if (env.isProd) c.header('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
  if (!c.res.headers.get('Cache-Control')) c.header('Cache-Control', 'no-store');
};

/** Blocks user-supplied endpoints that target loopback / private / link-local networks (SSRF guard). */
export function isPrivateHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || h === '0.0.0.0' || h === '::' || h === '::1') return true;
  const m = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  if (h.includes(':')) return h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80') || h.startsWith('::ffff:');
  return false;
}
export function assertPublicEndpoint(url: string, allowPrivate: boolean) {
  let u: URL; try { u = new URL(url); } catch { throw Object.assign(new Error('Invalid URL'), { status: 400 }); }
  if (!/^https?:$/.test(u.protocol)) throw Object.assign(new Error('Only http(s) endpoints are allowed'), { status: 400 });
  if (!allowPrivate && isPrivateHost(u.hostname)) throw Object.assign(new Error('Endpoints on private, loopback or link-local networks are not allowed'), { status: 400 });
}
