/**
 * Real OpenCode server connection test. Requires a running `opencode serve`:
 *   OPENCODE_TEST_URL=http://127.0.0.1:4096 OPENCODE_TEST_PASSWORD=... npm test
 * Skipped (reported as skipped, never as passed) when the server is not reachable.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from './helpers.js';
import { getPool } from '../src/db/client.js';

const URL_ = process.env.OPENCODE_TEST_URL || 'http://127.0.0.1:4096';
const PW = process.env.OPENCODE_TEST_PASSWORD || 'testpw';
after(async () => { await getPool().end().catch(() => {}); });

async function reachable() {
  try { const r = await fetch(`${URL_}/config/providers`, { headers: { authorization: `Basic ${Buffer.from(`opencode:${PW}`).toString('base64')}` }, signal: AbortSignal.timeout(2000) }); return r.ok; } catch { return false; }
}

test('OpenCode: connect, list only the models the server reports, reject wrong password', async (t) => {
  if (!(await reachable())) { t.skip(`OpenCode server not reachable at ${URL_}`); return; }
  const c = new Client(); await c.register();
  const bad = await c.json('/providers/credentials', { json: { provider: 'opencode', base_url: URL_, api_key: 'wrong-password', label: 'bad' } });
  assert.ok([200, 201].includes(bad.status));
  const tb = await c.json('/providers/opencode/test', { method: 'POST' });
  assert.equal(tb.body.ok, false, 'wrong password must not be reported as connected');
  await c.json('/providers/credentials', { json: { provider: 'opencode', base_url: URL_, api_key: PW, label: 'bad' } });
  const ok = await c.json('/providers/opencode/test', { method: 'POST' });
  assert.equal(ok.body.ok, true, JSON.stringify(ok.body));
  const server: any = await (await fetch(`${URL_}/config/providers`, { headers: { authorization: `Basic ${Buffer.from(`opencode:${PW}`).toString('base64')}` } })).json();
  const serverCount = (server.providers || []).reduce((n: number, p: any) => n + Object.keys(p.models || {}).length, 0);
  const m = await c.json('/models?connected=1');
  const oc = m.body.models.filter((x: any) => x.provider_slug === 'opencode' || /opencode/i.test(x.provider_name));
  assert.ok(oc.length > 0);
  assert.ok(oc.length <= serverCount, `DEPAI lists ${oc.length} OpenCode models, server reports ${serverCount}`);
});
