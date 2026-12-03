import type { Context } from 'hono';
import { q, sql } from '../db/client.js';
import { clientIp } from './http.js';

export async function audit(c: Context | null, userId: string | null, action: string, target?: { type?: string; id?: string }, metadata: Record<string, unknown> = {}) {
  try {
    await q(sql`INSERT INTO audit_logs (user_id, action, target_type, target_id, ip_address, user_agent, metadata)
      VALUES (${userId}, ${action}, ${target?.type ?? null}, ${target?.id ?? null}, ${c ? clientIp(c) : null}::inet, ${c?.req.header('user-agent')?.slice(0, 500) ?? null}, ${JSON.stringify(metadata)}::jsonb)`);
  } catch (e: any) { console.error('[audit] failed', e.message); }
}

export async function notify(userId: string, type: string, title: string, body = '', link: string | null = null) {
  try {
    await q(sql`INSERT INTO notifications (user_id, type, title, body, link) VALUES (${userId}, ${type}, ${title}, ${body}, ${link})`);
  } catch (e: any) { console.error('[notify] failed', e.message); }
}

type Counter = 'ai_requests' | 'total_tokens' | 'files_generated' | 'tasks_succeeded' | 'tasks_failed' | 'github_pushes' | 'zip_uploads';
const COUNTERS: Counter[] = ['ai_requests', 'total_tokens', 'files_generated', 'tasks_succeeded', 'tasks_failed', 'github_pushes', 'zip_uploads'];

/** Daily rollup counters used by Usage Analytics (real events only). */
export async function bump(userId: string, counter: Counter, by = 1) {
  if (!COUNTERS.includes(counter) || by <= 0) return;
  try {
    await q(sql`INSERT INTO usage_analytics (user_id, day, ${sql.raw(counter)}) VALUES (${userId}, current_date, ${by})
      ON CONFLICT (user_id, day) DO UPDATE SET ${sql.raw(counter)} = usage_analytics.${sql.raw(counter)} + ${by}`);
  } catch (e: any) { console.error('[usage] failed', e.message); }
}
