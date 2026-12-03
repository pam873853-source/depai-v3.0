import { Hono } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { q, q1, sql, tx } from '../db/client.js';
import { env } from '../config/env.js';
import { encrypt, randomToken, sha256 } from '../lib/crypto.js';
import { audit } from '../lib/audit.js';
import { rateLimit } from '../lib/security.js';
import { clientIp, HttpError } from '../lib/http.js';
import { createSession, loadUser } from '../middleware/auth.js';
import { GITHUB_LOGIN_SCOPES, GITHUB_REPO_SCOPES } from '../services/github.js';

export const oauth = new Hono();
const STATE_COOKIE = 'depai_oauth_state';

/** GET /api/auth/github/start?purpose=login|connect&redirect=/app#/github */
oauth.get('/start', async (c) => {
  if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) throw new HttpError(412, 'GitHub OAuth is not configured on this server (GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET).', 'github_not_configured');
  await rateLimit(`oauth:${clientIp(c)}`, 30, 600);
  const purpose = c.req.query('purpose') === 'connect' ? 'connect' : 'login';
  const user = await loadUser(c);
  if (purpose === 'connect' && !user) return c.redirect('/auth?view=login&next=github');
  const redirect = (c.req.query('redirect') || (purpose === 'connect' ? '/app#/github' : '/app')).replace(/^(?!\/)/, '/').replace(/^\/\//, '/');
  const state = randomToken(24);
  await q(sql`INSERT INTO oauth_states (state_hash, user_id, purpose, redirect_to, expires_at) VALUES (${sha256(state)}, ${user?.id ?? null}, ${purpose}, ${redirect}, now() + interval '10 minutes')`);
  setCookie(c, STATE_COOKIE, state, { httpOnly: true, secure: env.isProd, sameSite: 'Lax', path: '/api/auth/github', maxAge: 600 });
  const scopes = purpose === 'connect' ? GITHUB_REPO_SCOPES : GITHUB_LOGIN_SCOPES;
  const url = new URL('https://github.com/login/oauth/authorize');
  url.searchParams.set('client_id', env.GITHUB_CLIENT_ID);
  url.searchParams.set('redirect_uri', env.GITHUB_CALLBACK_URL);
  url.searchParams.set('scope', scopes.join(' '));
  url.searchParams.set('state', state);
  url.searchParams.set('allow_signup', 'true');
  return c.redirect(url.toString());
});

oauth.get('/callback', async (c) => {
  const fail = (msg: string) => c.redirect(`/auth?view=login&error=${encodeURIComponent(msg)}`);
  const code = c.req.query('code'); const state = c.req.query('state');
  const cookieState = getCookie(c, STATE_COOKIE);
  deleteCookie(c, STATE_COOKIE, { path: '/api/auth/github' });
  if (c.req.query('error')) return fail(`GitHub: ${c.req.query('error_description') || c.req.query('error')}`);
  if (!code || !state || !cookieState || state !== cookieState) return fail('Invalid OAuth state. Please try again.');
  const st = await q1<any>(sql`DELETE FROM oauth_states WHERE state_hash = ${sha256(state)} AND expires_at > now() RETURNING *`);
  if (!st) return fail('OAuth state expired. Please try again.');

  const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: env.GITHUB_CLIENT_ID, client_secret: env.GITHUB_CLIENT_SECRET, code, redirect_uri: env.GITHUB_CALLBACK_URL }),
  });
  const tok: any = await tokenRes.json().catch(() => ({}));
  if (!tok.access_token) return fail(`GitHub token exchange failed: ${tok.error_description || tok.error || tokenRes.status}`);
  const scopes = String(tok.scope || '').split(/[ ,]+/).filter(Boolean);
  const H = { Authorization: `Bearer ${tok.access_token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'DEPAI-V3' };
  const gu: any = await (await fetch('https://api.github.com/user', { headers: H })).json();
  if (!gu?.id) return fail('Could not read GitHub profile');
  const emails: any[] = await (await fetch('https://api.github.com/user/emails', { headers: H })).json().catch(() => []);
  const primary = Array.isArray(emails) ? emails.find((e) => e.primary && e.verified)?.email : null;

  let userId: string;
  if (st.purpose === 'connect') {
    const current = await loadUser(c);
    if (!current || current.id !== st.user_id) return fail('Session changed during GitHub authorization. Please log in again.');
    const other = await q1<{ user_id: string }>(sql`SELECT user_id FROM oauth_accounts WHERE provider = 'github' AND provider_user_id = ${String(gu.id)}`);
    if (other && other.user_id !== current.id) return c.redirect(`/app#/github?error=${encodeURIComponent('This GitHub account is linked to another DEPAI user')}`);
    userId = current.id;
  } else {
    const linked = await q1<{ user_id: string }>(sql`SELECT user_id FROM oauth_accounts WHERE provider = 'github' AND provider_user_id = ${String(gu.id)}`);
    if (linked) userId = linked.user_id;
    else {
      if (!primary) return fail('Your GitHub account has no verified primary e-mail.');
      const byEmail = await q1<{ id: string }>(sql`SELECT id FROM users WHERE email = ${primary}`);
      if (byEmail) userId = byEmail.id; // verified e-mail on both sides -> safe to link
      else {
        userId = await tx(async (run) => {
          const [u] = await run<{ id: string }>(sql`INSERT INTO users (email, email_verified_at) VALUES (${primary}, now()) RETURNING id`);
          await run(sql`INSERT INTO user_profiles (user_id, display_name, avatar_url) VALUES (${u.id}, ${gu.name || gu.login}, ${gu.avatar_url})`);
          await run(sql`INSERT INTO user_settings (user_id) VALUES (${u.id})`);
          await run(sql`INSERT INTO user_subscriptions (user_id, plan_id) SELECT ${u.id}, id FROM subscription_plans WHERE code = 'free'`);
          return u.id;
        });
      }
    }
  }
  await q(sql`INSERT INTO oauth_accounts (user_id, provider, provider_user_id, provider_login, provider_email) VALUES (${userId}, 'github', ${String(gu.id)}, ${gu.login}, ${primary})
    ON CONFLICT (provider, provider_user_id) DO UPDATE SET provider_login = EXCLUDED.provider_login, provider_email = EXCLUDED.provider_email`);
  // Store/upgrade the GitHub connection. A login-only grant never downgrades an existing repo grant.
  const existing = await q1<any>(sql`SELECT scopes FROM github_connections WHERE user_id = ${userId}`);
  const hasRepo = (s: string[]) => s.includes('repo') || s.includes('public_repo');
  if (!existing || hasRepo(scopes) || !hasRepo(existing.scopes || [])) {
    await q(sql`INSERT INTO github_connections (user_id, github_user_id, github_login, avatar_url, access_token_encrypted, scopes)
      VALUES (${userId}, ${gu.id}, ${gu.login}, ${gu.avatar_url}, ${encrypt(tok.access_token)}, ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(scopes)}::jsonb)))
      ON CONFLICT (user_id) DO UPDATE SET github_user_id = EXCLUDED.github_user_id, github_login = EXCLUDED.github_login, avatar_url = EXCLUDED.avatar_url,
        access_token_encrypted = EXCLUDED.access_token_encrypted, scopes = EXCLUDED.scopes, connected_at = now()`);
  }
  await audit(c, userId, st.purpose === 'connect' ? 'github.connected' : 'auth.login_github', { type: 'github', id: String(gu.id) }, { login: gu.login, scopes });
  if (st.purpose === 'login' || !(await loadUser(c))) await createSession(c, userId);
  return c.redirect(st.redirect_to || '/app');
});
