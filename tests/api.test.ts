import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { Client, rawZip, multipart } from './helpers.js';
import { extractZip } from '../src/services/zip.js';
import { getPool } from '../src/db/client.js';
const pool = { query: (s: string) => getPool().query(s), end: () => getPool().end() };

after(async () => { await pool.end().catch(() => {}); });

test('health endpoint reports a live database', async () => {
  const r = await new Client().json('/health');
  assert.equal(r.status, 200);
  assert.equal(r.body.db, true);
});

test('register → session → me → logout; protected routes require auth', async () => {
  const c = new Client();
  assert.equal((await c.json('/projects')).status, 401);
  const { email, password } = await c.register();
  assert.ok(c.cookie.includes('depai_session='), 'HttpOnly session cookie set');
  const me = await c.json('/auth/me');
  assert.equal(me.body.authenticated, true);
  assert.equal(me.body.user.email, email);
  assert.ok(!JSON.stringify(me.body).match(/password_hash|api_key_encrypted/));
  // weak password + duplicate email rejected
  assert.equal((await new Client().json('/auth/register', { json: { email: 'w@example.com', password: 'short' } })).status, 400);
  assert.notEqual((await new Client().json('/auth/register', { json: { email, password } })).status, 201);
  // wrong password rejected, right one accepted
  const c2 = new Client();
  assert.equal((await c2.json('/auth/login', { json: { email, password: 'WrongPassword1' } })).status, 401);
  const ok = await c2.json('/auth/login', { json: { email, password } });
  assert.equal(ok.status, 200); c2.csrf = ok.body.csrf_token;
  assert.equal((await c2.json('/auth/logout', { method: 'POST' })).status, 200);
  const after = await c2.json('/auth/me');
  assert.equal(after.body.authenticated, false);
});

test('CSRF token and same-origin are enforced on mutations', async () => {
  const c = new Client(); await c.register();
  assert.equal((await c.json('/projects', { json: { name: 'x' }, noCsrf: true })).status, 403);
  assert.equal((await c.json('/projects', { json: { name: 'x' }, headers: { 'x-csrf-token': 'forged' }, noCsrf: true })).status, 403);
  assert.equal((await c.json('/projects', { json: { name: 'x' }, origin: 'https://evil.example' })).status, 403);
  assert.equal((await c.json('/projects', { json: { name: 'x' } })).status, 201);
});

test('projects: file CRUD, traversal rejection, isolation between users, export excludes secrets', async () => {
  const a = new Client(); await a.register();
  const b = new Client(); await b.register();
  const p = (await a.json('/projects', { json: { name: 'My App', description: 'test' } })).body.project;
  assert.equal((await a.json(`/projects/${p.id}/file`, { method: 'PUT', json: { path: 'src/index.js', content: 'console.log("hi")' } })).status, 200);
  assert.equal((await a.json(`/projects/${p.id}/file`, { method: 'PUT', json: { path: '.env', content: 'SECRET=abc' } })).status, 200);
  assert.equal((await a.json(`/projects/${p.id}/file`, { method: 'PUT', json: { path: '../../etc/passwd', content: 'x' } })).status, 400);
  const f = await a.json(`/projects/${p.id}/file?path=src/index.js`);
  assert.equal(f.body.file?.content ?? f.body.content, 'console.log("hi")');
  assert.equal((await b.json(`/projects/${p.id}`)).status, 404, 'other users cannot see the project');
  const prev = await a.json(`/projects/${p.id}/export/preview`);
  assert.ok(prev.body.excluded.some((e: any) => e.path === '.env'));
  const res = await a.req(`/projects/${p.id}/export`);
  assert.equal(res.status, 200);
  const zip = Buffer.from(await res.arrayBuffer());
  const ex = await extractZip(zip, { maxEntries: 100, maxTotal: 1e7, maxFile: 1e7 });
  assert.deepEqual(ex.files.map((x) => x.path), ['src/index.js']);
  const versions = await a.json(`/projects/${p.id}/versions`);
  assert.ok((versions.body.versions || versions.body).length >= 2);
});

test('ZIP import: analysis, malicious archive rejected and logged', async () => {
  const c = new Client(); await c.register();
  const good = rawZip([
    { name: 'shop/package.json', data: JSON.stringify({ name: 'shop', scripts: { start: 'node index.js', test: 'node --test' }, dependencies: { express: '^4' } }) },
    { name: 'shop/index.js', data: 'require("express")' }, { name: 'shop/link', data: '/etc/passwd', symlink: true },
  ]);
  const r = await c.json('/projects/import-zip', { body: multipart({ name: 'Shop' }, { field: 'file', name: 'shop.zip', data: good }) });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.extracted, 2);
  assert.ok(r.body.skipped.some((s: any) => /symlink/.test(s.reason)));
  assert.ok(r.body.analysis.frameworks.map((x: string) => x.toLowerCase()).some((x: string) => x.includes('express')));
  assert.equal(r.body.analysis.scripts.start, 'node index.js');

  const evil = rawZip([{ name: '../../../tmp/pwned', data: 'x' }]);
  const bad = await c.json('/projects/import-zip', { body: multipart({}, { field: 'file', name: 'evil.zip', data: evil }) });
  assert.equal(bad.status, 422);
  const notZip = await c.json('/projects/import-zip', { body: multipart({}, { field: 'file', name: 'fake.zip', data: Buffer.from('hello') }) });
  assert.equal(notZip.status, 415);
  const hist = await c.json('/account/zip-history');
  const uploads = hist.body.uploads || [];
  assert.ok(uploads.some((u: any) => u.status === 'rejected'));
  assert.ok(uploads.some((u: any) => u.status === 'extracted'));
});

test('analytics are computed from real rows (zero for a fresh account)', async () => {
  const c = new Client(); await c.register();
  const a = await c.json('/analytics?range=24h');
  assert.equal(a.status, 200);
  assert.equal(Number(a.body.totals.requests), 0);
  assert.equal(Number(a.body.totals.tokens), 0);
  const p = (await c.json('/projects', { json: { name: 'A' } })).body.project;
  await c.req(`/projects/${p.id}/export`);
  const b = await c.json('/analytics?range=24h');
  assert.equal(Number(b.body.totals.total_projects), 1);
  assert.equal(Number(b.body.totals.zip_downloads), 1);
});

test('API keys are encrypted and never returned to the client', async () => {
  const c = new Client(); await c.register();
  const r = await c.json('/providers/credentials', { json: { provider: 'openai', api_key: 'sk-test-abcdefghijklmnop1234', label: 'k' } });
  assert.ok([200, 201].includes(r.status), JSON.stringify(r.body));
  const list = await c.json('/providers');
  const s = JSON.stringify(list.body);
  assert.ok(!s.includes('sk-test-abcdefghijklmnop1234'));
  assert.ok(s.includes('1234'), 'last4 is shown');
  const row = await pool.query(`SELECT api_key_encrypted FROM api_credentials WHERE key_last4 = '1234' ORDER BY created_at DESC LIMIT 1`);
  assert.ok(!String(row.rows[0].api_key_encrypted).includes('sk-test'));
  const st = await c.json('/status');
  assert.ok(!JSON.stringify(st.body).match(/DATABASE_URL|SESSION_SECRET|ENCRYPTION_KEY|postgres:\/\//));
});
