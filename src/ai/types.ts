export type ToolCall = { id: string; name: string; arguments: string };
export type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string; tool_calls?: ToolCall[] }
  | { role: 'tool'; content: string; tool_call_id: string; name?: string };

export type ToolDef = { name: string; description: string; parameters: Record<string, unknown> };

export type StreamEvent =
  | { type: 'text'; delta: string }
  | { type: 'tool_call'; call: ToolCall }
  | { type: 'usage'; prompt: number; completion: number }
  | { type: 'done'; finish_reason: string };

export type ResolvedProvider = {
  providerId: string; slug: string; name: string; kind: 'openai_compatible' | 'anthropic' | 'opencode';
  baseUrl: string; apiKey: string; source: 'user' | 'shared'; credentialId: string | null; metadata: Record<string, any>;
};

export type ChatRequest = {
  model: string; messages: ChatMessage[]; tools?: ToolDef[]; maxTokens?: number; temperature?: number;
  reasoning?: 'low' | 'medium' | 'high'; signal?: AbortSignal;
};

export type DiscoveredModel = {
  model_id: string; display_name: string; context_window?: number | null; max_output_tokens?: number | null;
  supports_tools?: boolean | null; supports_vision?: boolean | null; supports_reasoning?: boolean | null;
  input_cost_per_mtok?: number | null; output_cost_per_mtok?: number | null; metadata?: Record<string, unknown>;
};

export interface ProviderAdapter {
  listModels(p: ResolvedProvider): Promise<DiscoveredModel[]>;
  test(p: ResolvedProvider): Promise<{ ok: true; detail: string }>;
  stream(p: ResolvedProvider, req: ChatRequest): AsyncGenerator<StreamEvent>;
}

export class ProviderError extends Error {
  constructor(message: string, public status?: number, public retriable = false) { super(message); }
}
