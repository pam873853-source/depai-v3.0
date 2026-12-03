/**
 * OpenCode Server integration (`opencode serve`).
 * Uses the documented session HTTP API: /config/providers, /session, /session/:id/prompt_async, /event (SSE),
 * /session/:id/abort. Auth: HTTP Basic (username "opencode" by default, password = OPENCODE_SERVER_PASSWORD
 * which DEPAI reads from OPENCODE_API_KEY or the stored credential).
 */
import type { ChatMessage, DiscoveredModel, ProviderAdapter, ResolvedProvider, StreamEvent } from '../types.js';
import { ProviderError } from '../types.js';
import { parseSSE } from '../sse-parse.js';
import { env } from '../../config/env.js';

export function ocHeaders(p: ResolvedProvider): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (p.apiKey) {
    const user = (p.metadata.username as string) || env.OPENCODE_USERNAME;
    h.Authorization = `Basic ${Buffer.from(`${user}:${p.apiKey}`).toString('base64')}`;
  }
  return h;
}

export async function oc<T = any>(p: ResolvedProvider, path: string, init: RequestInit & { directory?: string } = {}): Promise<T> {
  const url = new URL(p.baseUrl.replace(/\/$/, '') + path);
  if (init.directory) url.searchParams.set('directory', init.directory);
  let r: Response;
  try { r = await fetch(url, { ...init, headers: { ...ocHeaders(p), ...(init.headers || {}) } }); }
  catch (e: any) { throw new ProviderError(`OpenCode server unreachable at ${p.baseUrl}: ${e.cause?.code || e.message}`, undefined, true); }
  if (r.status === 401) throw new ProviderError('OpenCode server rejected credentials (HTTP 401). Check the server password.', 401);
  const text = await r.text();
  if (!r.ok) throw new ProviderError(`OpenCode: HTTP ${r.status} ${text.slice(0, 300)}`, r.status, r.status >= 500);
  if (text.trimStart().startsWith('<')) throw new ProviderError(`OpenCode: ${path} returned HTML — is the URL pointing at an OpenCode server?`, r.status);
  return (text ? JSON.parse(text) : null) as T;
}

/** Opens the OpenCode event stream for a directory and yields parsed events. */
export async function* ocEvents(p: ResolvedProvider, directory: string | undefined, signal: AbortSignal) {
  const url = new URL(p.baseUrl.replace(/\/$/, '') + '/event');
  if (directory) url.searchParams.set('directory', directory);
  const r = await fetch(url, { headers: { ...ocHeaders(p), Accept: 'text/event-stream' }, signal });
  if (!r.ok || !r.body) throw new ProviderError(`OpenCode event stream failed: HTTP ${r.status}`, r.status);
  for await (const ev of parseSSE(r.body, signal)) {
    try { yield JSON.parse(ev.data) as { type: string; properties: any }; } catch { /* ignore */ }
  }
}

export const splitModel = (id: string) => { const i = id.indexOf('/'); return i > 0 ? { providerID: id.slice(0, i), modelID: id.slice(i + 1) } : { providerID: 'opencode', modelID: id }; };

function transcript(messages: ChatMessage[]): { system: string; text: string } {
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const rest = messages.filter((m) => m.role !== 'system');
  if (rest.length === 1) return { system, text: rest[0].content };
  const hist = rest.slice(0, -1).map((m) => `${m.role.toUpperCase()}: ${m.content}`).join('\n\n');
  return { system, text: `Conversation so far:\n${hist}\n\nUSER: ${rest[rest.length - 1].content}` };
}

export const opencodeAdapter: ProviderAdapter = {
  async listModels(p) {
    const j = await oc<any>(p, '/config/providers');
    const out: DiscoveredModel[] = [];
    for (const prov of j.providers || []) {
      for (const m of Object.values<any>(prov.models || {})) {
        if (m.status && m.status !== 'active') continue;
        out.push({
          model_id: `${prov.id}/${m.id}`, display_name: `${m.name || m.id} (${prov.name || prov.id})`,
          context_window: m.limit?.context || null, max_output_tokens: m.limit?.output || null,
          supports_tools: m.capabilities?.toolcall ?? m.tool_call ?? null, supports_vision: m.capabilities?.input?.image ?? m.attachment ?? null,
          supports_reasoning: m.capabilities?.reasoning ?? m.reasoning ?? null,
          input_cost_per_mtok: m.cost?.input ?? null, output_cost_per_mtok: m.cost?.output ?? null,
          metadata: { opencode_provider: prov.id, default: j.default?.[prov.id] === m.id },
        });
      }
    }
    return out;
  },
  async test(p) {
    const j = await oc<any>(p, '/config/providers');
    const n = (j.providers || []).reduce((s: number, x: any) => s + Object.keys(x.models || {}).length, 0);
    return { ok: true, detail: `OpenCode server reachable — ${(j.providers || []).length} configured providers, ${n} models` };
  },
  async *stream(p, req): AsyncGenerator<StreamEvent> {
    const { system, text } = transcript(req.messages);
    const session = await oc<any>(p, '/session', { method: 'POST', body: JSON.stringify({ title: 'DEPAI chat' }) });
    const ac = new AbortController();
    req.signal?.addEventListener('abort', () => { ac.abort(); oc(p, `/session/${session.id}/abort`, { method: 'POST' }).catch(() => {}); });
    const events = ocEvents(p, undefined, ac.signal);
    const first = await events.next(); // wait for server.connected so no deltas are missed
    await oc(p, `/session/${session.id}/prompt_async`, { method: 'POST', body: JSON.stringify({
      model: splitModel(req.model), system: system || undefined, parts: [{ type: 'text', text }],
      tools: { bash: false, edit: false, write: false, patch: false, webfetch: false, task: false },
    }) });
    let prompt = 0, completion = 0;
    const seen = new Map<string, number>();
    const handle = function* (ev: { type: string; properties: any }): Generator<StreamEvent, boolean> {
      const pr = ev.properties || {};
      if (ev.type === 'message.part.updated' && pr.part?.sessionID === session.id && pr.part.type === 'text') {
        const prev = seen.get(pr.part.id) || 0;
        const full: string = pr.part.text || '';
        const delta = pr.delta ?? full.slice(prev);
        seen.set(pr.part.id, full.length || prev + (delta?.length || 0));
        if (delta) yield { type: 'text', delta };
      } else if (ev.type === 'message.updated' && pr.info?.sessionID === session.id && pr.info.role === 'assistant') {
        prompt = pr.info.tokens?.input || prompt; completion = pr.info.tokens?.output || completion;
        if (pr.info.error) throw new ProviderError(`OpenCode: ${pr.info.error.data?.message || pr.info.error.name}`);
      } else if (ev.type === 'session.error' && (!pr.sessionID || pr.sessionID === session.id)) {
        throw new ProviderError(`OpenCode: ${pr.error?.data?.message || pr.error?.name || 'session error'}`);
      } else if (ev.type === 'session.idle' && pr.sessionID === session.id) return true;
      return false;
    };
    try {
      if (!first.done) for await (const ev of events) { if (yield* handle(ev)) break; }
    } finally { ac.abort(); }
    yield { type: 'usage', prompt, completion };
    yield { type: 'done', finish_reason: 'stop' };
  },
};
