/** Minimal SSE writer on top of a web ReadableStream (works on Node & Vercel). */
export type SSEWriter = { send: (event: string, data: unknown) => void; close: () => void; closed: () => boolean; signal: AbortSignal };

export function sseResponse(run: (w: SSEWriter) => Promise<void>, reqSignal?: AbortSignal): Response {
  const enc = new TextEncoder();
  let ctrl!: ReadableStreamDefaultController<Uint8Array>;
  let isClosed = false;
  const abort = new AbortController();
  reqSignal?.addEventListener('abort', () => { isClosed = true; abort.abort(); });
  const w: SSEWriter = {
    send(event, data) {
      if (isClosed) return;
      try { ctrl.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)); } catch { isClosed = true; }
    },
    close() { if (!isClosed) { isClosed = true; try { ctrl.close(); } catch {} } },
    closed: () => isClosed,
    signal: abort.signal,
  };
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      ctrl = c;
      const ping = setInterval(() => { if (isClosed) return clearInterval(ping); try { c.enqueue(enc.encode(': ping\n\n')); } catch { clearInterval(ping); } }, 15000);
      run(w).catch((e) => w.send('error', { message: e?.message || 'Stream failed' })).finally(() => { clearInterval(ping); w.close(); });
    },
    cancel() { isClosed = true; abort.abort(); },
  });
  return new Response(stream, {
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' },
  });
}
