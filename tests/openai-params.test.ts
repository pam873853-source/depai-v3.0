import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { openaiAdapter, adaptPayload, prefersCompletionTokens } from '../src/ai/adapters/openai.js';
import type { ResolvedProvider } from '../src/ai/types.js';

/** Fake strict endpoint: behaves like OpenAI reasoning models (rejects max_tokens and temperature). */
function strictServer() {
  const seen: any[] = [];
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
      const j = JSON.parse(b); seen.push(j);
      const bad = (message: string, param: string) => { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message, type: 'invalid_request_error', param, code: 'unsupported_parameter' } })); };
      if ('max_tokens' in j) return bad("Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.", 'max_tokens');
      if ('temperature' in j) return bad("Unsupported value: 'temperature' does not support 0.2 with this model. Only the default (1) value is supported.", 'temperature');
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'halo' } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  });
  return { srv, seen };
}

test('custom endpoint: retries with max_completion_tokens and without temperature, then remembers', async () => {
  const { srv, seen } = strictServer();
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as AddressInfo).port;
  const p: ResolvedProvider = { providerId: 'x', slug: 'custom', name: 'Custom OpenAI-compatible Endpoint', kind: 'openai_compatible', baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'k', source: 'user', credentialId: null, metadata: {} };
  const run = async () => { let text = ''; for await (const ev of openaiAdapter.stream(p, { model: 'my-strict-model', messages: [{ role: 'user', content: 'hi' }], maxTokens: 8192, temperature: 0.2 })) if (ev.type === 'text') text += ev.delta; return text; };
  try {
    assert.equal(await run(), 'halo');
    assert.equal(seen.length, 3);                          // max_tokens rejected → temperature rejected → ok
    assert.equal(seen[2].max_completion_tokens, 8192); assert.ok(!('max_tokens' in seen[2])); assert.ok(!('temperature' in seen[2]));
    seen.length = 0;
    assert.equal(await run(), 'halo');
    assert.equal(seen.length, 1, 'second request uses the learned parameters directly');
  } finally { srv.close(); }
});

test('parameter selection and adaptation rules', () => {
  assert.equal(prefersCompletionTokens({ slug: 'custom' }, 'gpt-5-mini'), true);
  assert.equal(prefersCompletionTokens({ slug: 'custom' }, 'openai/o3-mini'), true);
  assert.equal(prefersCompletionTokens({ slug: 'openrouter' }, 'openai/gpt-5'), false);
  assert.equal(prefersCompletionTokens({ slug: 'groq' }, 'llama-3.3-70b-versatile'), false);
  const a: any = { max_completion_tokens: 100 };
  assert.deepEqual(adaptPayload(a, "Unrecognized request argument supplied: max_completion_tokens"), { useCompletionTokens: false });
  assert.equal(a.max_tokens, 100);
  const b: any = { max_tokens: 16000 };
  assert.deepEqual(adaptPayload(b, 'max_tokens is too large: 16000. This model supports at most 4096 completion tokens'), { maxTokens: 4096 });
  assert.equal(b.max_tokens, 4096);
  assert.equal(adaptPayload({ max_tokens: 10 }, 'Invalid API key'), null);
});
