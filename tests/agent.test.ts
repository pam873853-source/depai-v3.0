/**
 * Agent loop end-to-end test.
 * Uses a LOCAL OpenAI-compatible fixture server (test-only, never shipped as a provider) so the real
 * DEPAI pipeline can be exercised without paid API keys: provider credential → live test → model
 * discovery → agent run with tool calls → real file writes → real sandbox command → events → usage rows.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Client, readSSE } from './helpers.js';
import { getPool } from '../src/db/client.js';

let server: http.Server; let base = '';
const call = (id: string, name: string, args: unknown) => ({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] });

before(async () => {
  server = http.createServer(async (req, res) => {
    if (req.url?.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ data: [
        { id: 'fixture-coder', name: 'Fixture Coder', context_length: 32000, supported_parameters: ['tools'] },
        { id: 'fixture-broken', name: 'Fixture Broken', context_length: 32000, supported_parameters: ['tools'] },
      ] }));
    }
    let raw = ''; for await (const c of req) raw += c;
    const body = JSON.parse(raw || '{}');
    if (body.model === 'fixture-broken') { res.writeHead(500, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: { message: 'upstream exploded' } })); }
    const toolMsgs = (body.messages || []).filter((m: any) => m.role === 'tool');
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (o: unknown) => res.write(`data: ${JSON.stringify(o)}\n\n`);
    if (!body.tools) { send({ choices: [{ index: 0, delta: { content: 'Hello from fixture' } }] }); }
    else {
      const step = toolMsgs.length;
      if (step === 0) send(call('c0', 'update_plan', { steps: [{ title: 'Write script', status: 'in_progress' }, { title: 'Run script', status: 'todo' }] }));
      else if (step === 1) send(call('c1', 'write_file', { path: 'hello.js', content: 'console.log("sum=" + (2 + 3));\n' }));
      else if (step === 2) send(call('c2', 'run_command', { command: 'node hello.js', timeout_sec: 30 }));
      else send(call('c3', 'finish', { summary: `Created hello.js; last tool output: ${String(toolMsgs.at(-1)?.content).slice(0, 200)}` }));
    }
    send({ choices: [{ index: 0, delta: {}, finish_reason: body.tools ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 20 } });
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as any).port}/v1`;
});
after(async () => { server.close(); await getPool().end().catch(() => {}); });

async function setup() {
  const c = new Client(); await c.register();
  const cred = await c.json('/providers/credentials', { json: { provider: 'custom', base_url: base, api_key: 'fixture-key-123456', label: 'fixture' } });
  assert.ok([200, 201].includes(cred.status), JSON.stringify(cred.body));
  const t = await c.json('/providers/custom/test', { method: 'POST' });
  assert.equal(t.body.ok, true, JSON.stringify(t.body));
  const m = await c.json('/models?connected=1');
  const coder = m.body.models.find((x: any) => x.model_id === 'fixture-coder');
  const broken = m.body.models.find((x: any) => x.model_id === 'fixture-broken');
  assert.ok(coder && broken, 'discovered models are listed');
  return { c, coder, broken };
}

test('provider test fails honestly for an unreachable endpoint', async () => {
  const c = new Client(); await c.register();
  await c.json('/providers/credentials', { json: { provider: 'custom', base_url: 'http://127.0.0.1:1/v1', api_key: 'x', label: 'dead' } });
  const t = await c.json('/providers/custom/test', { method: 'POST' });
  assert.equal(t.body.ok, false);
  const m = await c.json('/models?connected=1');
  assert.equal(m.body.models.length, 0, 'no models shown as active for a failed provider');
});

test('chat streams real tokens from the provider and records usage', async () => {
  const { c, coder } = await setup();
  const conv = (await c.json('/conversations', { json: { mode: 'general' } })).body.conversation;
  const res = await c.req(`/conversations/${conv.id}/messages`, { json: { content: 'Say hello', mode: 'general', model_id: coder.id } });
  const evs = await readSSE(res);
  const text = evs.filter((e) => e.event === 'delta' || e.event === 'token' || e.event === 'text').map((e) => e.data.delta ?? e.data.text ?? '').join('');
  assert.match(text, /Hello from fixture/, JSON.stringify(evs.map((e) => e.event)));
  const usage = await getPool().query('SELECT count(*)::int n FROM token_usage t JOIN users u ON u.id = t.user_id WHERE u.email = (SELECT email FROM users ORDER BY created_at DESC LIMIT 1)');
  assert.ok(usage.rows[0].n >= 1);
});

test('agent run: plan → write file → run in sandbox → finish, with persisted events', async () => {
  const { c, coder } = await setup();
  const conv = (await c.json('/conversations', { json: { mode: 'agent' } })).body.conversation;
  const res = await c.req(`/conversations/${conv.id}/messages`, { json: { content: 'Build a script that prints 2+3', mode: 'agent', model_id: coder.id } });
  const evs = await readSSE(res);
  const run = evs.find((e) => e.event === 'run')?.data;
  assert.ok(run?.id, JSON.stringify(evs.slice(0, 5)));
  const done = evs.find((e) => e.event === 'done')?.data;
  assert.equal(done?.status, 'completed', JSON.stringify(evs.filter((e) => /error|fail/.test(JSON.stringify(e))).slice(0, 3)));
  const file = await c.json(`/projects/${run.project_id}/file?path=hello.js`);
  assert.match(JSON.stringify(file.body), /sum=/);
  const r = await c.json(`/runs/${run.id}`);
  assert.match(r.body.run?.summary || r.body.summary || '', /sum=5/, 'summary includes the REAL output of node hello.js');
  const types = (await getPool().query('SELECT DISTINCT type::text FROM agent_events WHERE run_id = $1', [run.id])).rows.map((x: any) => x.type);
  for (const t of ['planning', 'creating_file', 'running_terminal', 'completed']) assert.ok(types.some((x: string) => x.includes(t.split('_')[0])), `event ${t} in ${types}`);
  const a = await c.json('/analytics?range=24h');
  assert.ok(Number(a.body.totals.requests) >= 4);
  assert.equal(Number(a.body.totals.tasks_succeeded), 1);
});

test('failing model → run fails with fallback options, no silent switch', async () => {
  const { c, broken, coder } = await setup();
  const conv = (await c.json('/conversations', { json: { mode: 'agent' } })).body.conversation;
  const evs = await readSSE(await c.req(`/conversations/${conv.id}/messages`, { json: { content: 'Build a script', mode: 'agent', model_id: broken.id } }));
  const done = evs.find((e) => e.event === 'done')?.data;
  assert.equal(done?.status, 'failed');
  const failed = evs.find((e) => (e.data?.type || e.event) === 'failed');
  assert.ok(failed, JSON.stringify(evs.map((e) => [e.event, e.data?.type])));
  const fb = failed!.data.data?.fallbacks || failed!.data.fallbacks || [];
  assert.ok(fb.some((f: any) => f.id === coder.id), 'connected alternative offered');
  const run = evs.find((e) => e.event === 'run')!.data;
  const row = await getPool().query('SELECT model_id FROM agent_runs WHERE id = $1', [run.id]);
  assert.equal(row.rows[0].model_id, broken.id, 'model not switched silently');
});
