import type { Context, MiddlewareHandler } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { q, q1, sql } from '../db/client.js';
import { env } from '../config/env.js';
import { hmac, randomToken, safeEqual, sha256 } from '../lib/crypto.js';
import { clientIp, forbidden, unauthorized } from '../lib/http.js';
import { sameOrigin } from '../lib/security.js';

export const SESSION_COOKIE = env.isProd ? '__Host-depai_session' : 'depai_session';
const SESSION_DAYS = 30;

export type AuthUser = { id: string; email: string; role: string; email_verified_at: string | null; session_id: string; token_hash: string };
declare module 'hono' { interface ContextVariableMap { user: AuthUser } }

export async function createSession(c: Context, userId: string) {
  const token = randomToken(32);
  const tokenHash = sha256(token);
  await q(sql`INSERT INTO user_sessions (user_id, token_hash, ip_address, user_agent, expires_at)
    VALUES (${userId}, ${tokenHash}, ${clientIp(c)}::inet, ${c.req.header('user-agent')?.slice(0, 500) ?? null}, now() + ${`${SESSION_DAYS} days`}::interval)`);
  await q(sql`UPDATE users SET last_login_at = now(), failed_login_count = 0, locked_until = NULL WHERE id = ${userId}`);
  setCookie(c, SESSION_COOKIE, token, { httpOnly: true, secure: env.isProd, sameSite: 'Lax', path: '/', maxAge: SESSION_DAYS * 86400 });
  return { csrfToken: csrfFor(tokenHash) };
}

export async function destroySession(c: Context) {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) await q(sql`UPDATE user_sessions SET revoked_at = now() WHERE token_hash = ${sha256(token)} AND revoked_at IS NULL`);
  deleteCookie(c, SESSION_COOKIE, { path: '/', secure: env.isProd });
}

/** CSRF token is bound to the session (HMAC of the session token hash). */
export const csrfFor = (tokenHash: string) => hmac(`csrf:${tokenHash}`);

export async function loadUser(c: Context): Promise<AuthUser | null> {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token || token.length > 200) return null;
  const tokenHash = sha256(token);
  const row = await q1<AuthUser>(sql`
    SELECT u.id, u.email, u.role, u.email_verified_at, s.id AS session_id, s.token_hash
    FROM user_sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ${tokenHash} AND s.revoked_at IS NULL AND s.expires_at > now() AND u.status = 'active'`);
  if (!row) return null;
  // Touch at most once per 5 minutes to limit writes.
  q(sql`UPDATE user_sessions SET last_seen_at = now() WHERE id = ${row.session_id} AND last_seen_at < now() - interval '5 minutes'`).catch(() => {});
  return row;
}

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Requires a valid session; enforces CSRF + Origin on mutating requests. */
export const requireAuth: MiddlewareHandler = async (c, next) => {
  const user = await loadUser(c);
  if (!user) throw unauthorized();
  if (MUTATING.has(c.req.method)) {
    if (!sameOrigin(c)) throw forbidden('Cross-origin request blocked');
    const sent = c.req.header('x-csrf-token') || '';
    if (!sent || !safeEqual(sent, csrfFor(user.token_hash))) throw forbidden('Invalid CSRF token');
  }
  if (env.REQUIRE_EMAIL_VERIFICATION && !user.email_verified_at && !c.req.path.startsWith('/api/auth/')) {
    throw forbidden('Please verify your e-mail address first');
  }
  c.set('user', user);
  await next();
};

/** Origin check for public mutating endpoints (login/register/etc.). */
export const requireSameOrigin: MiddlewareHandler = async (c, next) => {
  if (MUTATING.has(c.req.method) && !sameOrigin(c)) throw forbidden('Cross-origin request blocked');
  await next();
};
