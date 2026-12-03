import type { ChatMessage, ProviderAdapter, ResolvedProvider, StreamEvent } from '../types.js';
import { ProviderError } from '../types.js';
import { parseSSE } from '../sse-parse.js';
import { failFrom } from './openai.js';

const H = (p: ResolvedProvider) => ({ 'x-api-key': p.apiKey, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' });

function toAnthropic(messages: ChatMessage[]) {
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const out: any[] = [];
  for (const m of messages) {
    if (m.role === 'system') continue;
    if (m.role === 'tool') {
      const block = { type: 'tool_result', tool_use_id: m.tool_call_id, content: m.content };
      const last = out[out.length - 1];
      if (last?.role === 'user' && Array.isArray(last.content) && last.content.every((b: any) => b.type === 'tool_result')) last.content.push(block);
      else out.push({ role: 'user', content: [block] });
    } else if (m.role === 'assistant') {
      const content: any[] = [];
      if (m.content) content.push({ type: 'text', text: m.content });
      for (const t of m.tool_calls || []) { let input = {}; try { input = JSON.parse(t.arguments || '{}'); } catch {} content.push({ type: 'tool_use', id: t.id, name: t.name, input }); }
      out.push({ role: 'assistant', content: content.length ? content : [{ type: 'text', text: '' }] });
    } else out.push({ role: 'user', content: m.content });
  }
  return { system, messages: out };
}

export const anthropicAdapter: ProviderAdapter = {
  async listModels(p) {
    const r = await fetch(`${p.baseUrl}/models?limit=100`, { headers: H(p) });
    if (!r.ok) await failFrom(r, p.name);
    const j: any = await r.json();
    // All Claude 3+ models support tool use and image input (per Anthropic docs).
    return (j.data || []).map((m: any) => ({ model_id: m.id, display_name: m.display_name || m.id, context_window: m.max_input_tokens ?? null, max_output_tokens: m.max_tokens ?? null,
      supports_tools: true, supports_vision: true, supports_reasoning: /claude-(3-7|sonnet-4|opus-4|haiku-4|[4-9])/.test(m.id) ? true : null, metadata: { created_at: m.created_at } }));
  },
  async test(p) { const m = await this.listModels(p); return { ok: true, detail: `${m.length} Claude models available` }; },
  async *stream(p, req): AsyncGenerator<StreamEvent> {
    const { system, messages } = toAnthropic(req.messages);
    const payload: any = { model: req.model, max_tokens: req.maxTokens || 8192, stream: true, messages };
    if (system) payload.system = system;
    if (req.temperature !== undefined) payload.temperature = req.temperature;
    if (req.tools?.length) payload.tools = req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
    const r = await fetch(`${p.baseUrl}/messages`, { method: 'POST', headers: H(p), body: JSON.stringify(payload), signal: req.signal });
    if (!r.ok || !r.body) await failFrom(r, p.name);
    const blocks = new Map<number, { id: string; name: string; json: string }>();
    let prompt = 0, completion = 0, stop = 'end_turn';
    const calls: { id: string; name: string; arguments: string }[] = [];
    for await (const ev of parseSSE(r.body!, req.signal)) {
      let j: any; try { j = JSON.parse(ev.data); } catch { continue; }
      switch (j.type) {
        case 'message_start': prompt = j.message?.usage?.input_tokens || 0; break;
        case 'content_block_start': if (j.content_block?.type === 'tool_use') blocks.set(j.index, { id: j.content_block.id, name: j.content_block.name, json: '' }); break;
        case 'content_block_delta':
          if (j.delta?.type === 'text_delta') yield { type: 'text', delta: j.delta.text };
          else if (j.delta?.type === 'input_json_delta') { const b = blocks.get(j.index); if (b) b.json += j.delta.partial_json; }
          break;
        case 'content_block_stop': { const b = blocks.get(j.index); if (b) { calls.push({ id: b.id, name: b.name, arguments: b.json || '{}' }); blocks.delete(j.index); } break; }
        case 'message_delta': completion = j.usage?.output_tokens ?? completion; if (j.delta?.stop_reason) stop = j.delta.stop_reason; break;
        case 'error': throw new ProviderError(`${p.name}: ${j.error?.message || 'stream error'}`, undefined, j.error?.type === 'overloaded_error');
      }
    }
    for (const c of calls) yield { type: 'tool_call', call: c };
    yield { type: 'usage', prompt, completion };
    yield { type: 'done', finish_reason: calls.length ? 'tool_calls' : stop };
  },
};
