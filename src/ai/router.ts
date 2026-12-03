import { HttpError } from '../lib/http.js';
import { listModelsFor, type ModelRow } from './registry.js';

export type Mode = 'auto' | 'coding' | 'debug' | 'planning' | 'agent' | 'general' | 'fast' | 'deep';
export type TaskKind = 'coding' | 'debug' | 'planning' | 'general';

/** Lightweight, transparent task classifier (no hidden model calls). */
export function classifyTask(prompt: string, mode: Mode): TaskKind {
  if (mode === 'coding' || mode === 'agent') return 'coding';
  if (mode === 'debug') return 'debug';
  if (mode === 'planning') return 'planning';
  if (mode === 'general') return 'general';
  const t = prompt.toLowerCase();
  if (/(error|exception|stack ?trace|bug|fix|tidak jalan|gagal|crash|traceback|undefined is not)/.test(t)) return 'debug';
  if (/(buat(kan)?|create|build|implement|code|kode|function|api|website|app|aplikasi|refactor|component|script|deploy)/.test(t)) return 'coding';
  if (/(plan|rencana|roadmap|arsitektur|architecture|design doc|langkah)/.test(t)) return 'planning';
  return 'general';
}

const SPEED_HINT = /(flash|mini|haiku|small|fast|lite|nano|turbo|instant|8b|7b)/i;
const STRONG_HINT = /(opus|sonnet|gpt-5|gpt-4\.1|gpt-4o|o3|o4|pro|large|r1|reasoner|qwen3|coder|deepseek-v3|405b|70b|gemini-2\.5|gemini-3)/i;

export type RouteDecision = { model: ModelRow; reason: string; alternatives: { id: string; label: string }[] };

/**
 * Smart router: ranks the user's *connected, available* models by task fit, capabilities, context length,
 * cost (if known), speed hints and user preferences. Returns the reason so the UI can show it.
 */
export async function routeModel(userId: string, prompt: string, mode: Mode, opts: { needTools: boolean; approxTokens: number }): Promise<RouteDecision> {
  const all = (await listModelsFor(userId)).filter((m) => m.connected);
  if (!all.length) throw new HttpError(412, 'No connected AI model is available. Add a provider key in API Connections and refresh models.', 'no_models');
  const task = classifyTask(prompt, mode);
  const scored = all.map((m) => {
    let s = 0; const why: string[] = [];
    if (opts.needTools) { if (m.supports_tools === true) { s += 40; why.push('tool calling'); } else if (m.supports_tools === false) s -= 200; }
    const ctx = m.context_window || 0;
    if (ctx && ctx < opts.approxTokens * 1.3) s -= 150;
    else if (ctx >= 100_000) { s += 10; why.push(`${Math.round(ctx / 1000)}k context`); }
    const name = `${m.model_id} ${m.display_name}`;
    if (mode === 'fast') { if (SPEED_HINT.test(name)) { s += 35; why.push('fast tier'); } }
    else if (task === 'coding' || task === 'debug' || mode === 'deep' || task === 'planning') {
      if (STRONG_HINT.test(name)) { s += 30; why.push('strong reasoning/coding tier'); }
      if (/coder|code/i.test(name) && task !== 'planning') { s += 10; why.push('code-specialised'); }
      if (mode === 'deep' && m.supports_reasoning) { s += 25; why.push('reasoning support'); }
    } else if (SPEED_HINT.test(name)) { s += 10; why.push('efficient for general chat'); }
    const cost = Number(m.output_cost_per_mtok ?? NaN);
    if (Number.isFinite(cost)) { s -= Math.min(cost, 60) * (mode === 'fast' || task === 'general' ? 0.6 : 0.15); if (cost === 0) why.push('no listed cost'); }
    if (m.is_favorite) { s += 25; why.push('favourite'); }
    if (m.use_count) s += Math.min(Number(m.use_count), 20) * 0.5;
    return { m, s, why };
  }).sort((a, b) => b.s - a.s);
  const best = scored[0];
  if (opts.needTools && best.m.supports_tools === false) throw new HttpError(412, 'None of your connected models support tool calling, which the coding agent requires.', 'no_tool_models');
  return {
    model: best.m,
    reason: `Auto-selected for ${task} task: ${best.why.join(', ') || 'best available match'}`,
    alternatives: scored.slice(1, 4).map((x) => ({ id: x.m.id, label: `${x.m.display_name} · ${x.m.provider_name}` })),
  };
}

export async function fallbackCandidates(userId: string, excludeId: string, needTools: boolean) {
  const all = (await listModelsFor(userId)).filter((m) => m.connected && m.id !== excludeId && (!needTools || m.supports_tools !== false));
  return all.slice(0, 4).map((m) => ({ id: m.id, label: `${m.display_name} · ${m.provider_name}` }));
}
