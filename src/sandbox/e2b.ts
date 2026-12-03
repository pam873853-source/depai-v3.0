/** E2B cloud sandbox (isolated Firecracker micro-VM) — recommended for production on Vercel. */
// Import the ESM build explicitly: e2b has no "exports" map, so a bare 'e2b' import resolves to the
// CommonJS build, which require()s ESM-only chalk and crashes the whole function on Vercel.
import { Sandbox } from 'e2b/dist/index.mjs';
import { env } from '../config/env.js';
import { cap, type ExecResult, type SandboxHandle } from './types.js';

const ROOT = '/home/user/project';

export async function e2bSandbox(existingId: string | null): Promise<SandboxHandle> {
  if (!env.SANDBOX_API_KEY) throw new Error('SANDBOX_API_KEY is not configured for E2B');
  const opts = { apiKey: env.SANDBOX_API_KEY, timeoutMs: env.SANDBOX_TIMEOUT_MS };
  let sbx: Sandbox | null = null;
  if (existingId) { try { sbx = await Sandbox.connect(existingId, opts); } catch { sbx = null; } }
  if (!sbx) sbx = env.SANDBOX_TEMPLATE ? await Sandbox.create(env.SANDBOX_TEMPLATE, opts) : await Sandbox.create(opts);
  try { await sbx.setTimeout(env.SANDBOX_TIMEOUT_MS); } catch {}
  await sbx.commands.run(`mkdir -p ${ROOT}`);
  const s = sbx;
  const abs = (rel: string) => {
    const p = `${ROOT}/${rel}`.replace(/\/+/g, '/');
    if (p.split('/').includes('..')) throw new Error('Path escapes sandbox root');
    return p;
  };
  return {
    provider: 'e2b', sandboxId: s.sandboxId, root: ROOT,
    async exec(cmd, o = {}) {
      const started = Date.now();
      try {
        const r = await s.commands.run(cmd, { cwd: abs(o.cwd || '.'), timeoutMs: o.timeoutMs || 120_000,
          onStdout: (d) => o.onOutput?.(d, 'stdout'), onStderr: (d) => o.onOutput?.(d, 'stderr') });
        return { exitCode: r.exitCode, stdout: cap(r.stdout), stderr: cap(r.stderr), durationMs: Date.now() - started, timedOut: false } as ExecResult;
      } catch (e: any) {
        const timedOut = /timeout|deadline/i.test(e?.message || '');
        return { exitCode: typeof e?.exitCode === 'number' ? e.exitCode : timedOut ? 124 : 1, stdout: cap(e?.stdout || ''), stderr: cap(e?.stderr || e?.message || ''), durationMs: Date.now() - started, timedOut };
      }
    },
    async writeFile(rel, data) { await s.files.write(abs(rel), new Blob([new Uint8Array(data)])); },
    async readFile(rel) { const b = await s.files.read(abs(rel), { format: 'bytes' }); return Buffer.from(b); },
    async remove(rel) { await s.files.remove(abs(rel)); },
  };
}
