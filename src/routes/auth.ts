import { Hono } from 'hono';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { q, q1, sql, tx } from '../db/client.js';
import { env } from '../config/env.js';
import { body, badRequest, HttpError, unauthorized, clientIp } from '../lib/http.js';
import { rateLimit } from '../lib/security.js';
import { randomToken, sha256 } from '../lib/crypto.js';
import { audit } from '../lib/audit.js';
import { actionEmail, sendMail } from '../lib/mailer.js';
import { createSession, destroySession, loadUser, csrfFor, requireAuth, requireSameOrigin } from '../middleware/auth.js';

export const auth = new Hono();
const BCRYPT_COST = 12;

const password = z.string().min(10, 'Password must be at least 10 characters').max(128)
  .refine((p) => /[a-z]/.test(p) && /[A-Z]/.test(p) && /\d/.test(p), 'Password needs upper, lower case letters and a number');
const email = z.string().trim().toLowerCase().max(254).pipe(z.email('Invalid e-mail'));

async function issueVerification(userId: string, to: string) {
  const token = randomToken(32);
  await q(sql`INSERT INTO email_verifications (user_id, email, token_hash, expires_at) VALUES (${userId}, ${to}, ${sha256(token)}, now() + interval '24 hours')`);
  const url = `${env.APP_URL}/auth?view=verify&token=${encodeURIComponent(token)}`;
  const m = actionEmail('Verify your e-mail', 'Confirm your e-mail address to finish setting up DEPAI V3.0.', 'Verify e-mail', url);
  return sendMail(to, 'Verify your DEPAI account', m.html, m.text);
}

auth.use('*', requireSameOrigin);

auth.post('/register', async (c) => {
  await rateLimit(`register:${clientIp(c)}`, env.isProd ? 5 : 200, 3600);
  const b = await body(c, z.object({ email, password, name: z.string().trim().min(1).max(120) }));
  const exists = await q1(sql`SELECT 1 FROM users WHERE email = ${b.email}`);
  if (exists) throw new HttpError(409, 'An account with this e-mail already exists', 'conflict');
  const hash = await bcrypt.hash(b.password, BCRYPT_COST);
  const user = await tx(async (run) => {
    const [u] = await run<{ id: string }>(sql`INSERT INTO users (email, password_hash) VALUES (${b.email}, ${hash}) RETURNING id`);
    await run(sql`INSERT INTO user_profiles (user_id, display_name) VALUES (${u.id}, ${b.name})`);
    await run(sql`INSERT INTO user_settings (user_id) VALUES (${u.id})`);
    await run(sql`INSERT INTO user_subscriptions (user_id, plan_id) SELECT ${u.id}, id FROM subscription_plans WHERE code = 'free'`);
    return u;
  });
  const mail = await issueVerification(user.id, b.email);
  await audit(c, user.id, 'auth.register');
  if (env.REQUIRE_EMAIL_VERIFICATION) return c.json({ ok: true, verification_required: true, email_sent: mail.delivered }, 201);
  const s = await createSession(c, user.id);
  return c.json({ ok: true, csrf_token: s.csrfToken, email_sent: mail.delivered }, 201);
});

auth.post('/login', async (c) => {
  const b = await body(c, z.object({ email, password: z.string().min(1).max(128) }));
  await rateLimit(`login:ip:${clientIp(c)}`, 20, 900);
  await rateLimit(`login:email:${b.email}`, 10, 900);
  const u = await q1<{ id: string; password_hash: string | null; locked_until: string | null; status: string; email_verified_at: string | null }>(
    sql`SELECT id, password_hash, locked_until, status, email_verified_at FROM users WHERE email = ${b.email}`);
  // Constant-ish time: always run bcrypt.
  const ok = await bcrypt.compare(b.password, u?.password_hash || '$2b$12$C6UzMDM.H6dfI/f/IKcEeO6jE3bbeBgR6gG0oYyxvVvRZqH5kJ7ku');
  if (u?.locked_until && new Date(u.locked_until) > new Date()) throw new HttpError(423, 'Account temporarily locked after failed attempts. Try again later.', 'locked');
  if (!u || !ok || u.status !== 'active') {
    if (u) {
      await q(sql`UPDATE users SET failed_login_count = failed_login_count + 1,
        locked_until = CASE WHEN failed_login_count + 1 >= 8 THEN now() + interval '15 minutes' ELSE locked_until END WHERE id = ${u.id}`);
      await audit(c, u.id, 'auth.login_failed');
    }
    throw unauthorized('Invalid e-mail or password');
  }
  if (env.REQUIRE_EMAIL_VERIFICATION && !u.email_verified_at) throw new HttpError(403, 'Please verify your e-mail before signing in', 'unverified');
  const s = await createSession(c, u.id);
  await audit(c, u.id, 'auth.login');
  return c.json({ ok: true, csrf_token: s.csrfToken });
});

auth.post('/logout', async (c) => {
  const u = await loadUser(c);
  await destroySession(c);
  if (u) await audit(c, u.id, 'auth.logout');
  return c.json({ ok: true });
});

auth.get('/me', async (c) => {
  const u = await loadUser(c);
  if (!u) return c.json({ authenticated: false }, 200);
  const profile = await q1(sql`SELECT p.display_name, p.avatar_url, p.bio, p.company, p.location, p.website, p.timezone,
      gc.github_login, gc.avatar_url AS github_avatar
    FROM user_profiles p LEFT JOIN github_connections gc ON gc.user_id = p.user_id WHERE p.user_id = ${u.id}`);
  const settings = await q1(sql`SELECT * FROM user_settings WHERE user_id = ${u.id}`);
  return c.json({
    authenticated: true, csrf_token: csrfFor(u.token_hash),
    user: { id: u.id, email: u.email, role: u.role, email_verified: !!u.email_verified_at, ...profile },
    settings,
  });
});

auth.post('/verify-email', async (c) => {
  await rateLimit(`verify:${clientIp(c)}`, 20, 3600);
  const b = await body(c, z.object({ token: z.string().min(20).max(200) }));
  const row = await q1<{ id: string; user_id: string; email: string }>(sql`
    SELECT id, user_id, email FROM email_verifications WHERE token_hash = ${sha256(b.token)} AND used_at IS NULL AND expires_at > now()`);
  if (!row) throw badRequest('Verification link is invalid or has expired');
  await tx(async (run) => {
    await run(sql`UPDATE email_verifications SET used_at = now() WHERE id = ${row.id}`);
    await run(sql`UPDATE users SET email_verified_at = now() WHERE id = ${row.user_id} AND email = ${row.email}`);
  });
  await audit(c, row.user_id, 'auth.email_verified');
  return c.json({ ok: true });
});

auth.post('/resend-verification', requireAuth, async (c) => {
  const u = c.get('user');
  await rateLimit(`resend:${u.id}`, 3, 3600);
  if (u.email_verified_at) return c.json({ ok: true, already_verified: true });
  const r = await issueVerification(u.id, u.email);
  return c.json({ ok: true, email_sent: r.delivered });
});

auth.post('/forgot-password', async (c) => {
  await rateLimit(`forgot:${clientIp(c)}`, 5, 3600);
  const b = await body(c, z.object({ email }));
  const u = await q1<{ id: string }>(sql`SELECT id FROM users WHERE email = ${b.email} AND status = 'active'`);
  if (u) {
    const token = randomToken(32);
    await q(sql`INSERT INTO password_resets (user_id, token_hash, expires_at, ip_address) VALUES (${u.id}, ${sha256(token)}, now() + interval '1 hour', ${clientIp(c)}::inet)`);
    const url = `${env.APP_URL}/auth?view=reset&token=${encodeURIComponent(token)}`;
    const m = actionEmail('Reset your password', 'We received a request to reset your DEPAI password. This link expires in 1 hour.', 'Reset password', url);
    await sendMail(b.email, 'Reset your DEPAI password', m.html, m.text);
    await audit(c, u.id, 'auth.password_reset_requested');
  }
  // Same response whether or not the account exists (no user enumeration).
  return c.json({ ok: true });
});

auth.post('/reset-password', async (c) => {
  await rateLimit(`reset:${clientIp(c)}`, 10, 3600);
  const b = await body(c, z.object({ token: z.string().min(20).max(200), password }));
  const row = await q1<{ id: string; user_id: string }>(sql`SELECT id, user_id FROM password_resets WHERE token_hash = ${sha256(b.token)} AND used_at IS NULL AND expires_at > now()`);
  if (!row) throw badRequest('Reset link is invalid or has expired');
  const hash = await bcrypt.hash(b.password, BCRYPT_COST);
  await tx(async (run) => {
    await run(sql`UPDATE password_resets SET used_at = now() WHERE id = ${row.id}`);
    await run(sql`UPDATE users SET password_hash = ${hash}, failed_login_count = 0, locked_until = NULL WHERE id = ${row.user_id}`);
    await run(sql`UPDATE user_sessions SET revoked_at = now() WHERE user_id = ${row.user_id} AND revoked_at IS NULL`);
  });
  await audit(c, row.user_id, 'auth.password_reset');
  return c.json({ ok: true });
});

auth.post('/change-password', requireAuth, async (c) => {
  const u = c.get('user');
  await rateLimit(`chpw:${u.id}`, 5, 3600);
  const b = await body(c, z.object({ current_password: z.string().max(128).optional(), new_password: password }));
  const row = await q1<{ password_hash: string | null }>(sql`SELECT password_hash FROM users WHERE id = ${u.id}`);
  if (row?.password_hash && !(await bcrypt.compare(b.current_password || '', row.password_hash))) throw badRequest('Current password is incorrect');
  const hash = await bcrypt.hash(b.new_password, BCRYPT_COST);
  await q(sql`UPDATE users SET password_hash = ${hash} WHERE id = ${u.id}`);
  await q(sql`UPDATE user_sessions SET revoked_at = now() WHERE user_id = ${u.id} AND id <> ${u.session_id} AND revoked_at IS NULL`);
  await audit(c, u.id, 'auth.password_changed');
  return c.json({ ok: true });
});

auth.get('/sessions', requireAuth, async (c) => {
  const u = c.get('user');
  const rows = await q(sql`SELECT id, ip_address::text AS ip, user_agent, created_at, last_seen_at, expires_at, (id = ${u.session_id}) AS current
    FROM user_sessions WHERE user_id = ${u.id} AND revoked_at IS NULL AND expires_at > now() ORDER BY last_seen_at DESC LIMIT 50`);
  return c.json({ sessions: rows });
});

auth.delete('/sessions/:id', requireAuth, async (c) => {
  const u = c.get('user');
  await q(sql`UPDATE user_sessions SET revoked_at = now() WHERE id = ${c.req.param('id')} AND user_id = ${u.id}`);
  await audit(c, u.id, 'auth.session_revoked', { type: 'session', id: c.req.param('id') });
  return c.json({ ok: true });
});

auth.get('/providers', (c) => c.json({ github: !!(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET) }));
