import type { DiscoveredModel, ProviderAdapter, ResolvedProvider, StreamEvent, ToolCall } from '../types.js';
import { ProviderError } from '../types.js';
import { parseSSE } from '../sse-parse.js';

function headers(p: ResolvedProvider): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json' };
  if (p.apiKey) h.Authorization = `Bearer ${p.apiKey}`;
  if (p.slug === 'openrouter') { h['HTTP-Referer'] = process.env.APP_URL || 'http://localhost:3000'; h['X-Title'] = 'DEPAI V3.0'; }
  return h;
}

export async function failFrom(r: Response, name: string): Promise<never> {
  const t = await r.text().catch(() => '');
  let msg = t.slice(0, 500);
  try { const j = JSON.parse(t); msg = j.error?.message || j.message || msg; } catch {}
  throw new ProviderError(`${name}: ${msg || r.statusText} (HTTP ${r.status})`, r.status, r.status === 429 || r.status >= 500);
}

type Quirks = { useCompletionTokens?: boolean; maxTokens?: number; noTemperature?: boolean; noStreamOptions?: boolean; noReasoning?: boolean };
/** Learned per endpoint+model (process memory). */
const QUIRKS = new Map<string, Quirks>();

/** OpenAI reasoning / GPT-5 families require max_completion_tokens and reject temperature. */
export function isReasoningModel(model: string): boolean {
  const m = model.toLowerCase().replace(/^.*\//, '');
  return /^(o\d|gpt-5|gpt-oss-?reason)/.test(m);
}
export function prefersCompletionTokens(p: { slug: string }, model: string): boolean {
  if (p.slug === 'openrouter') return false;                 // OpenRouter normalises max_tokens
  return isReasoningModel(model) || (p.slug === 'openai' && /^(gpt-4\.1|gpt-4o|chatgpt)/i.test(model));
}

export function errorMessage(raw: string): string {
  let msg = raw.slice(0, 500);
  try { const j = JSON.parse(raw); msg = j.error?.message || j.message || j.detail || msg; } catch {}
  return String(msg);
}

/** Mutate the payload to satisfy a 400 error that names a parameter. Returns the learned quirk or null. */
export function adaptPayload(payload: any, msg: string): Quirks | null {
  const m = msg.toLowerCase();
  if ('max_tokens' in payload && /max_tokens/.test(m) && /max_completion_tokens|not supported|unsupported/.test(m)) {
    payload.max_completion_tokens = payload.max_tokens; delete payload.max_tokens; return { useCompletionTokens: true };
  }
  if ('max_completion_tokens' in payload && /max_completion_tokens/.test(m) && /max_tokens|not supported|unsupported|unrecognized|unknown/.test(m)) {
    payload.max_tokens = payload.max_completion_tokens; delete payload.max_completion_tokens; return { useCompletionTokens: false };
  }
  const limit = m.match(/(?:at most|maximum(?: value)?(?: is| of)?|supports at most|<=|less than or equal to)\s*(\d{3,7})/);
  const key = 'max_tokens' in payload ? 'max_tokens' : 'max_completion_tokens' in payload ? 'max_completion_tokens' : '';
  if (key && limit && /(max_tokens|max_completion_tokens|max output|output tokens|too large)/.test(m)) {
    const n = Number(limit[1]); if (n > 0 && n < payload[key]) { payload[key] = n; return { maxTokens: n }; }
  }
  if ('temperature' in payload && /temperature/.test(m)) { delete payload.temperature; return { noTemperature: true }; }
  if ('stream_options' in payload && /stream_options|include_usage/.test(m)) { delete payload.stream_options; return { noStreamOptions: true }; }
  if (('reasoning_effort' in payload || 'reasoning' in payload) && /reasoning/.test(m)) { delete payload.reasoning_effort; delete payload.reasoning; return { noReasoning: true }; }
  return null;
}

const num = (v: any) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : null);

export const openaiAdapter: ProviderAdapter = {
  async listModels(p) {
    if (p.slug === 'google') return listGemini(p);
    const r = await fetch(`${p.baseUrl}/models`, { headers: headers(p) });
    if (!r.ok) await failFrom(r, p.name);
    const j: any = await r.json();
    const arr: any[] = Array.isArray(j) ? j : j.data || [];
    return arr.map((m): DiscoveredModel => {
      const id = String(m.id);
      const params: string[] = m.supported_parameters || [];
      const modalities: string[] = m.architecture?.input_modalities || [];
      return {
        model_id: id,
        display_name: m.name || m.display_name || id,
        context_window: num(m.context_length) ?? num(m.context_window) ?? num(m.max_context_length) ?? num(m.top_provider?.context_length),
        max_output_tokens: num(m.top_provider?.max_completion_tokens) ?? num(m.max_completion_tokens),
        supports_tools: params.length ? params.includes('tools') : m.capabilities?.function_calling ?? null,
        supports_vision: modalities.length ? modalities.includes('image') : m.capabilities?.vision ?? null,
        supports_reasoning: params.length ? params.includes('reasoning') : null,
        input_cost_per_mtok: m.pricing?.prompt ? Number(m.pricing.prompt) * 1e6 : null,
        output_cost_per_mtok: m.pricing?.completion ? Number(m.pricing.completion) * 1e6 : null,
        metadata: { owned_by: m.owned_by ?? null, type: m.type ?? null },
      };
    }).filter((m) => !/embed|whisper|tts|dall-e|moderation|rerank|transcri|image-|audio/i.test(m.model_id));
  },

  async test(p) {
    const models = await this.listModels(p);
    return { ok: true, detail: `${models.length} chat models available` };
  },

  async *stream(p, req): AsyncGenerator<StreamEvent> {
    const payload: any = {
      model: req.model, stream: true,
      messages: req.messages.map((m) => {
        if (m.role === 'assistant') return { role: 'assistant', content: m.content || (m.tool_calls?.length ? null : ''), ...(m.tool_calls?.length ? { tool_calls: m.tool_calls.map((t) => ({ id: t.id, type: 'function', function: { name: t.name, arguments: t.arguments || '{}' } })) } : {}) };
        if (m.role === 'tool') return { role: 'tool', tool_call_id: m.tool_call_id, content: m.content };
        return { role: m.role, content: m.content };
      }),
    };
    const qkey = `${p.baseUrl}|${req.model}`;
    const quirks = QUIRKS.get(qkey) || {};
    if (req.maxTokens) {
      const lim = quirks.maxTokens ? Math.min(req.maxTokens, quirks.maxTokens) : req.maxTokens;
      if (quirks.useCompletionTokens ?? prefersCompletionTokens(p, req.model)) payload.max_completion_tokens = lim; else payload.max_tokens = lim;
    }
    if (req.temperature !== undefined && !quirks.noTemperature) payload.temperature = req.temperature;
    if (req.tools?.length) payload.tools = req.tools.map((t) => ({ type: 'function', function: t }));
    if (p.metadata.stream_usage && !quirks.noStreamOptions) payload.stream_options = { include_usage: true };
    if (req.reasoning && !quirks.noReasoning) {
      if (p.slug === 'openrouter') payload.reasoning = { effort: req.reasoning };
      else if (isReasoningModel(req.model)) { payload.reasoning_effort = req.reasoning; delete payload.temperature; }
    }
    if (isReasoningModel(req.model) && p.slug !== 'openrouter') delete payload.temperature;

    // Providers differ in which parameters each model accepts. When the request is rejected
    // with a 400 that names a parameter, adapt the payload and retry (max 4 times), and
    // remember the fix for this endpoint+model so later requests succeed on the first try.
    let r: Response | undefined;
    for (let attempt = 0; ; attempt++) {
      r = await fetch(`${p.baseUrl}/chat/completions`, { method: 'POST', headers: headers(p), body: JSON.stringify(payload), signal: req.signal });
      if (r.ok && r.body) break;
      if (r.status !== 400 && r.status !== 422) await failFrom(r, p.name);
      const raw = await r.text().catch(() => '');
      const msg = errorMessage(raw);
      const fix = attempt < 4 ? adaptPayload(payload, msg) : null;
      if (!fix) throw new ProviderError(`${p.name}: ${msg || r.statusText} (HTTP ${r.status})`, r.status, false);
      QUIRKS.set(qkey, { ...(QUIRKS.get(qkey) || {}), ...fix });
    }
    const calls = new Map<number, ToolCall>();
    let finish = 'stop';
    for await (const ev of parseSSE(r!.body!, req.signal)) {
      if (ev.data === '[DONE]') break;
      let j: any; try { j = JSON.parse(ev.data); } catch { continue; }
      if (j.error) throw new ProviderError(`${p.name}: ${j.error.message || 'stream error'}`);
      const ch = j.choices?.[0];
      const d = ch?.delta;
      if (d?.content) yield { type: 'text', delta: d.content };
      for (const tc of d?.tool_calls || []) {
        const i = tc.index ?? 0;
        const cur = calls.get(i) || { id: tc.id || `call_${i}_${Date.now()}`, name: '', arguments: '' };
        if (tc.id) cur.id = tc.id;
        if (tc.function?.name) cur.name += tc.function.name;
        if (tc.function?.arguments) cur.arguments += tc.function.arguments;
        calls.set(i, cur);
      }
      if (ch?.finish_reason) finish = ch.finish_reason;
      if (j.usage) yield { type: 'usage', prompt: j.usage.prompt_tokens || 0, completion: j.usage.completion_tokens || 0 };
    }
    for (const c of calls.values()) if (c.name) yield { type: 'tool_call', call: c };
    yield { type: 'done', finish_reason: calls.size ? 'tool_calls' : finish };
  },
};

/** Gemini: list via native API (has token limits), chat via OpenAI-compatible endpoint. */
async function listGemini(p: ResolvedProvider): Promise<DiscoveredModel[]> {
  const native = p.baseUrl.replace(/\/openai\/?$/, '');
  const out: DiscoveredModel[] = [];
  let pageToken = '';
  for (let i = 0; i < 5; i++) {
    const r = await fetch(`${native}/models?pageSize=200${pageToken ? `&pageToken=${pageToken}` : ''}`, { headers: { 'x-goog-api-key': p.apiKey } });
    if (!r.ok) await failFrom(r, p.name);
    const j: any = await r.json();
    for (const m of j.models || []) {
      if (!(m.supportedGenerationMethods || []).includes('generateContent')) continue;
      if (/embedding|aqa|imagen|veo|tts/i.test(m.name)) continue;
      out.push({ model_id: String(m.name).replace(/^models\//, ''), display_name: m.displayName || m.name, context_window: num(m.inputTokenLimit), max_output_tokens: num(m.outputTokenLimit),
        supports_tools: /gemini/i.test(m.name) ? true : null, supports_vision: /gemini/i.test(m.name) ? true : null, supports_reasoning: m.thinking ?? null, metadata: { version: m.version } });
    }
    if (!j.nextPageToken) break; pageToken = j.nextPageToken;
  }
  return out;
}
