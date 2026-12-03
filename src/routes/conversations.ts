import { Hono } from 'hono';
import { z } from 'zod';
import { q, q1, sql } from '../db/client.js';
import { env } from '../config/env.js';
import { body, badRequest, HttpError, notFound } from '../lib/http.js';
import { rateLimit } from '../lib/security.js';
import { sha256 } from '../lib/crypto.js';
import { sseResponse, type SSEWriter } from '../lib/sse.js';
import { adapterFor, getModel, resolveProvider } from '../ai/registry.js';
import { classifyTask, fallbackCandidates, routeModel, type Mode } from '../ai/router.js';
import type { ChatMessage } from '../ai/types.js';
import { ProviderError } from '../ai/types.js';
import { chatSystemPrompt } from '../agent/prompts.js';
import { createRun, executeRun, recordUsage } from '../agent/runner.js';
import { findRepoUrls, getConnection } from '../services/github.js';
import { analyzeProject, getOwnedProject, isProbablyText } from '../services/workspace.js';
import { createProject, importZipInto } from './projects.js';

export const conversations = new Hono();
const MODES = ['auto', 'coding', 'debug', 'planning', 'agent', 'general', 'fast', 'deep'] as const;

async function ownedConversation(userId: string, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound('Conversation not found');
  const c = await q1<any>(sql`SELECT * FROM conversations WHERE id = ${id} AND user_id = ${userId}`);
  if (!c) throw notFound('Conversation not found');
  return c;
}

conversations.get('/', async (c) => {
  const u = c.get('user');
  const s = (c.req.query('search') || '').trim();
  const rows = await q(sql`SELECT c.id, c.title, c.mode, c.project_id, c.is_pinned, c.last_message_at, c.created_at, p.name AS project_name, m.display_name AS model_name,
      (SELECT count(*)::int FROM messages x WHERE x.conversation_id = c.id) AS message_count
    FROM conversations c LEFT JOIN projects p ON p.id = c.project_id LEFT JOIN ai_models m ON m.id = c.model_id
    WHERE c.user_id = ${u.id} ${s ? sql`AND c.title ILIKE ${'%' + s.replace(/[%_]/g, '\\$&') + '%'}` : sql``}
    ${c.req.query('project_id') ? sql`AND c.project_id = ${c.req.query('project_id')}` : sql``}
    ORDER BY c.is_pinned DESC, c.last_message_at DESC LIMIT 200`);
  return c.json({ conversations: rows });
});

conversations.post('/', async (c) => {
  const u = c.get('user');
  const b = await body(c, z.object({ title: z.string().trim().max(200).optional(), project_id: z.string().uuid().nullable().optional(), mode: z.enum(MODES).optional(), model_id: z.string().uuid().nullable().optional() }));
  if (b.project_id) await getOwnedProject(u.id, b.project_id);
  const s = await q1<any>(sql`SELECT default_mode, default_model_id FROM user_settings WHERE user_id = ${u.id}`);
  const row = await q1(sql`INSERT INTO conversations (user_id, project_id, title, mode, model_id) VALUES (${u.id}, ${b.project_id ?? null}, ${b.title || 'New conversation'},
    ${b.mode || s?.default_mode || 'auto'}, ${b.model_id ?? s?.default_model_id ?? null}) RETURNING *`);
  return c.json({ conversation: row }, 201);
});

conversations.get('/:id', async (c) => {
  const u = c.get('user');
  const conv = await ownedConversation(u.id, c.req.param('id'));
  const messages = await q(sql`SELECT m.id, m.role, m.content, m.status, m.model_id, a.display_name AS model_name, m.agent_run_id, m.prompt_tokens, m.completion_tokens, m.metadata, m.created_at,
      coalesce((SELECT json_agg(json_build_object('id', x.id, 'kind', x.kind, 'file_name', x.file_name, 'size_bytes', x.size_bytes, 'zip_upload_id', x.zip_upload_id)) FROM message_attachments x WHERE x.message_id = m.id), '[]') AS attachments
    FROM messages m LEFT JOIN ai_models a ON a.id = m.model_id WHERE m.conversation_id = ${conv.id} AND m.role IN ('user','assistant') ORDER BY m.created_at, m.id`);
  const project = conv.project_id ? await q1(sql`SELECT id, name, github_full_name FROM projects WHERE id = ${conv.project_id}`) : null;
  return c.json({ conversation: conv, messages, project });
});

conversations.patch('/:id', async (c) => {
  const u = c.get('user');
  await ownedConversation(u.id, c.req.param('id'));
  const b = await body(c, z.object({ title: z.string().trim().min(1).max(200).optional(), is_pinned: z.boolean().optional(), project_id: z.string().uuid().nullable().optional(),
    mode: z.enum(MODES).optional(), model_id: z.string().uuid().nullable().optional() }));
  if (b.project_id) await getOwnedProject(u.id, b.project_id);
  await q(sql`UPDATE conversations SET title = coalesce(${b.title ?? null}, title), is_pinned = coalesce(${b.is_pinned ?? null}, is_pinned),
    project_id = ${b.project_id === undefined ? sql`project_id` : sql`${b.project_id}`}, mode = coalesce(${b.mode ?? null}::agent_mode, mode),
    model_id = ${b.model_id === undefined ? sql`model_id` : sql`${b.model_id}`} WHERE id = ${c.req.param('id')}`);
  return c.json({ ok: true });
});

conversations.delete('/:id', async (c) => {
  const u = c.get('user');
  await ownedConversation(u.id, c.req.param('id'));
  await q(sql`DELETE FROM conversations WHERE id = ${c.req.param('id')}`);
  return c.json({ ok: true });
});

/* ------------------------------ ATTACHMENTS ------------------------------- */
/**
 * Upload an attachment for the next message. ZIPs are safely extracted into a project
 * (the conversation's project, or a new one) — never executed. Text documents are excerpted for the model.
 */
conversations.post('/:id/attachments', async (c) => {
  const u = c.get('user');
  const conv = await ownedConversation(u.id, c.req.param('id'));
  await rateLimit(`attach:${u.id}`, 40, 3600);
  const len = Number(c.req.header('content-length') || 0);
  if (len > env.ZIP_MAX_UPLOAD_MB * 1024 * 1024 + 65536) throw new HttpError(413, `Upload exceeds ${env.ZIP_MAX_UPLOAD_MB} MB limit`);
  const form = await c.req.parseBody();
  const file = form.file as File;
  if (!file || typeof file === 'string') throw badRequest('Missing file');
  const name = ((file as any).name || 'file').slice(0, 255);
  const buf = Buffer.from(await file.arrayBuffer());
  const kindHint = String(form.kind || '');
  if (/\.zip$/i.test(name) || kindHint === 'zip') {
    const r = await importZipInto(u.id, conv.project_id, name, buf, { newProjectName: name.replace(/\.zip$/i, '') });
    if (!conv.project_id) await q(sql`UPDATE conversations SET project_id = ${r.project_id} WHERE id = ${conv.id}`);
    const a = await q1<{ id: string }>(sql`INSERT INTO message_attachments (user_id, kind, file_name, mime_type, size_bytes, sha256, zip_upload_id, text_excerpt)
      VALUES (${u.id}, 'zip', ${name}, 'application/zip', ${buf.length}, ${sha256(buf)}, ${r.upload_id}, ${zipSummary(name, r)}) RETURNING id`);
    return c.json({ attachment: { id: a!.id, kind: 'zip', file_name: name, size_bytes: buf.length }, zip: r }, 201);
  }
  const ext = name.split('.').pop()?.toLowerCase() || '';
  if (['exe', 'dll', 'so', 'dylib', 'bat', 'cmd', 'msi', 'scr', 'com', 'jar', 'apk'].includes(ext)) throw new HttpError(415, 'Executable files are not accepted');
  const isImage = /^image\//.test(file.type || '') || ['png', 'jpg', 'jpeg', 'gif', 'webp'].includes(ext);
  const text = !isImage && isProbablyText(buf) ? buf.toString('utf8').slice(0, 100_000) : null;
  if (!text && !isImage) throw new HttpError(415, 'Only text-based documents/source files, images and ZIP archives are supported');
  const a = await q1<{ id: string }>(sql`INSERT INTO message_attachments (user_id, kind, file_name, mime_type, size_bytes, sha256, text_excerpt)
    VALUES (${u.id}, ${isImage ? 'image' : /\.(md|txt|pdf|docx?|csv)$/i.test(name) ? 'document' : 'file'}, ${name}, ${file.type || null}, ${buf.length}, ${sha256(buf)},
    ${text ?? `[image ${name}, ${buf.length} bytes — image content is not sent to text-only models]`}) RETURNING id`);
  return c.json({ attachment: { id: a!.id, kind: isImage ? 'image' : 'file', file_name: name, size_bytes: buf.length } }, 201);
});

function zipSummary(name: string, r: any) {
  const a = r.analysis;
  return `[ZIP "${name}" extracted into the project workspace: ${r.extracted} files, ${r.skipped.length} skipped. Primary language: ${a.primary_language || 'n/a'}. Frameworks: ${a.frameworks.join(', ') || 'none'}. Scripts: ${Object.keys(a.scripts).join(', ') || 'none'}.]\nFile tree:\n${a.tree}`;
}

/* ------------------------------- MESSAGING -------------------------------- */
const sendSchema = z.object({
  content: z.string().trim().min(1).max(100_000),
  mode: z.enum(MODES).optional(),
  model_id: z.string().uuid().nullable().optional(),   // null/absent => auto routing
  engine: z.enum(['depai', 'opencode']).optional(),
  attachment_ids: z.array(z.string().uuid()).max(10).default([]),
  edit_message_id: z.string().uuid().optional(),        // edit an earlier prompt and re-run from there
  regenerate: z.boolean().optional(),                   // regenerate the last answer
  force_agent: z.boolean().optional(),
});

const AGENTIC = /\b(buat(?:kan)?|bikin|create|build|generate|scaffold|implement|tambah(?:kan)?|add|fix|perbaiki|refactor|update|ubah|edit|write|tulis|setup|install|deploy|migrate)\b/i;

conversations.post('/:id/messages', async (c) => {
  const u = c.get('user');
  const conv = await ownedConversation(u.id, c.req.param('id'));
  await rateLimit(`chat:${u.id}`, 120, 3600);
  const b = await body(c, sendSchema);
  const mode = (b.mode || conv.mode || 'auto') as Mode;
  const settings = await q1<any>(sql`SELECT default_engine FROM user_settings WHERE user_id = ${u.id}`);
  const engine = b.engine || settings?.default_engine || 'depai';

  // Edit / regenerate: remove the messages that follow the edited/last prompt.
  if (b.edit_message_id) {
    const m = await q1<any>(sql`SELECT id, created_at FROM messages WHERE id = ${b.edit_message_id} AND conversation_id = ${conv.id} AND role = 'user'`);
    if (!m) throw notFound('Message to edit not found');
    await q(sql`DELETE FROM messages WHERE conversation_id = ${conv.id} AND (created_at > ${m.created_at} OR id = ${m.id})`);
  } else if (b.regenerate) {
    const last = await q1<any>(sql`SELECT id, created_at, content FROM messages WHERE conversation_id = ${conv.id} AND role = 'user' ORDER BY created_at DESC LIMIT 1`);
    if (!last) throw badRequest('Nothing to regenerate');
    await q(sql`DELETE FROM messages WHERE conversation_id = ${conv.id} AND (created_at > ${last.created_at} OR id = ${last.id})`);
  }

  // Attachments → context
  const atts = b.attachment_ids.length ? await q<any>(sql`SELECT id, kind, file_name, text_excerpt FROM message_attachments WHERE user_id = ${u.id} AND id = ANY(ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(b.attachment_ids)}::jsonb))::uuid[])`) : [];
  const attText = atts.map((a) => `\n\n--- Attached ${a.kind}: ${a.file_name} ---\n${(a.text_excerpt || '').slice(0, 60_000)}`).join('');

  const userMsg = await q1<{ id: string }>(sql`INSERT INTO messages (conversation_id, user_id, role, content, metadata) VALUES (${conv.id}, ${u.id}, 'user', ${b.content},
    ${JSON.stringify({ mode, requested_model: b.model_id ?? null })}::jsonb) RETURNING id`);
  if (atts.length) await q(sql`UPDATE message_attachments SET message_id = ${userMsg!.id} WHERE id = ANY(ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(atts.map((a) => a.id))}::jsonb))::uuid[]) AND user_id = ${u.id}`);
  if (conv.title === 'New conversation') await q(sql`UPDATE conversations SET title = ${b.content.replace(/\s+/g, ' ').slice(0, 80)} WHERE id = ${conv.id}`);
  await q(sql`UPDATE conversations SET last_message_at = now(), mode = ${mode}::agent_mode WHERE id = ${conv.id}`);

  const task = classifyTask(b.content, mode);
  const agentic = b.force_agent || mode === 'agent' || ((mode === 'coding' || mode === 'debug' || mode === 'auto' || mode === 'deep') && (task === 'coding' || task === 'debug') && AGENTIC.test(b.content)) || atts.some((a) => a.kind === 'zip');

  return sseResponse(async (w) => {
    w.send('message', { id: userMsg!.id, role: 'user' });
    // GitHub repository link detection → prompt to connect / import (never silent).
    const repos = findRepoUrls(b.content);
    if (repos.length) {
      const conn = await getConnection(u.id);
      w.send('github_repo_detected', { urls: repos, connected: !!conn, has_repo_scope: !!conn && conn.scopes.includes('repo'), login: conn?.login ?? null });
    }

    // Resolve model: explicit choice or smart routing (with visible reason).
    let modelId = b.model_id ?? null;
    if (!modelId) {
      try {
        const d = await routeModel(u.id, b.content, mode, { needTools: agentic && engine === 'depai', approxTokens: Math.ceil((b.content.length + attText.length) / 3.5) + 4000 });
        modelId = d.model.id;
        w.send('route', { model_id: d.model.id, model: d.model.display_name, provider: d.model.provider_name, reason: d.reason, alternatives: d.alternatives });
      } catch (e: any) {
        if (!(agentic && engine === 'opencode')) { w.send('error', { message: e.message, code: e.code || 'routing_failed' }); return; }
      }
    }

    if (agentic) {
      let projectId = conv.project_id as string | null;
      if (!projectId) {
        const p = await createProject(u.id, b.content.replace(/\s+/g, ' ').slice(0, 60), b.content.slice(0, 500));
        projectId = p.id;
        await q(sql`UPDATE conversations SET project_id = ${p.id} WHERE id = ${conv.id}`);
        w.send('project_created', { id: p.id, name: p.name });
      }
      const runId = await createRun(u.id, { projectId: projectId!, conversationId: conv.id, modelId, mode: mode === 'auto' ? 'agent' : mode, engine, prompt: b.content + attText });
      await q(sql`UPDATE messages SET agent_run_id = ${runId} WHERE id = ${userMsg!.id}`);
      w.send('run', { id: runId, project_id: projectId, engine });
      await executeRun(runId, u.id, w);
      const r = await q1<any>(sql`SELECT status, summary, error FROM agent_runs WHERE id = ${runId}`);
      w.send('done', { run_id: runId, status: r?.status });
      return;
    }
    await streamChat(u.id, conv, modelId!, mode, b.content + attText, w);
  }, c.req.raw.signal);
});

async function streamChat(userId: string, conv: any, modelId: string, mode: Mode, prompt: string, w: SSEWriter) {
  let model; let provider;
  try { model = await getModel(userId, modelId); provider = await resolveProvider(userId, model.provider_id); }
  catch (e: any) { w.send('error', { message: `Model unavailable: ${e.message}`, fallbacks: await fallbackCandidates(userId, modelId, false).catch(() => []) }); return; }
  let projectSummary: string | null = null;
  if (conv.project_id) {
    const a = await analyzeProject(conv.project_id).catch(() => null);
    if (a) projectSummary = `${a.file_count} files; language ${a.primary_language || 'n/a'}; frameworks ${a.frameworks.join(', ') || 'none'}\n${a.tree.slice(0, 6000)}`;
  }
  const history = await q<{ role: string; content: string }>(sql`SELECT role, content FROM (SELECT role, content, created_at FROM messages WHERE conversation_id = ${conv.id}
    AND role IN ('user','assistant') AND status <> 'error' ORDER BY created_at DESC LIMIT 21) x ORDER BY created_at`);
  history.pop(); // current prompt (re-added with attachments)
  const messages: ChatMessage[] = [{ role: 'system', content: chatSystemPrompt(mode, projectSummary) },
    ...history.map((h) => ({ role: h.role as 'user' | 'assistant', content: h.content.slice(0, 12_000) })), { role: 'user', content: prompt }];
  const msg = await q1<{ id: string }>(sql`INSERT INTO messages (conversation_id, user_id, role, content, model_id, status) VALUES (${conv.id}, ${userId}, 'assistant', '', ${model.id}, 'streaming') RETURNING id`);
  w.send('message', { id: msg!.id, role: 'assistant', model: model.display_name, provider: model.provider_name, model_id: model.id });
  w.send('status', { type: 'thinking', message: `${model.display_name} is responding` });
  const t0 = Date.now(); let text = ''; let usage = { prompt: 0, completion: 0 }; let status = 'complete'; let err: string | null = null;
  let lastFlush = Date.now();
  try {
    for await (const ev of adapterFor(provider.kind).stream(provider, { model: model.model_id, messages, signal: w.signal, maxTokens: mode === 'fast' ? 2048 : 8192,
      reasoning: mode === 'deep' ? 'high' : undefined })) {
      if (ev.type === 'text') {
        text += ev.delta; w.send('delta', { text: ev.delta });
        if (Date.now() - lastFlush > 3000) { lastFlush = Date.now(); await q(sql`UPDATE messages SET content = ${text} WHERE id = ${msg!.id}`); }
      } else if (ev.type === 'usage') usage = { prompt: ev.prompt, completion: ev.completion };
    }
  } catch (e: any) {
    if (w.signal.aborted) status = 'stopped';
    else { status = 'error'; err = e instanceof ProviderError ? e.message : `Model call failed: ${e.message}`; }
  }
  if (w.signal.aborted && status === 'complete') status = 'stopped';
  await q(sql`UPDATE messages SET content = ${text || (err ? '' : '')}, status = ${status}, prompt_tokens = ${usage.prompt}, completion_tokens = ${usage.completion},
    metadata = ${JSON.stringify({ error: err, latency_ms: Date.now() - t0, provider: provider.slug })}::jsonb WHERE id = ${msg!.id}`);
  await recordUsage(userId, model, provider.slug, { conversation_id: conv.id }, usage, Date.now() - t0, status !== 'error');
  await q(sql`UPDATE conversations SET last_message_at = now(), model_id = ${model.id} WHERE id = ${conv.id}`);
  if (err) w.send('error', { message: err, message_id: msg!.id, fallbacks: await fallbackCandidates(userId, model.id, false).catch(() => []) });
  w.send('done', { message_id: msg!.id, status, usage });
}
