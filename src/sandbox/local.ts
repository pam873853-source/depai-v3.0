/**
 * Local sandbox — for self-hosted / development use ONLY. Runs commands as the server's OS user inside a
 * per-project directory with a scrubbed environment (no secrets), timeouts and output caps.
 * It is NOT a security boundary against hostile code; production should use SANDBOX_PROVIDER=e2b.
 * Disabled in production unless ALLOW_LOCAL_SANDBOX=true.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { env } from '../config/env.js';
import { cap, type ExecResult, type SandboxHandle } from './types.js';

function inside(root: string, rel: string) {
  const abs = path.resolve(root, rel);
  if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error('Path escapes sandbox root');
  return abs;
}

export async function localSandbox(workspaceKey: string): Promise<SandboxHandle> {
  if (env.isProd && !env.ALLOW_LOCAL_SANDBOX) throw new Error('Local sandbox is disabled in production. Configure SANDBOX_PROVIDER=e2b.');
  if (!/^[0-9a-f-]{36}$/i.test(workspaceKey)) throw new Error('invalid workspace key');
  const root = path.join(path.resolve(env.LOCAL_SANDBOX_ROOT), workspaceKey);
  await fs.mkdir(root, { recursive: true });
  return {
    provider: 'local', sandboxId: workspaceKey, root,
    exec(cmd, opts = {}) {
      const started = Date.now();
      const cwd = inside(root, opts.cwd || '.');
      return new Promise<ExecResult>((resolve) => {
        const child = spawn('bash', ['-lc', cmd], {
          cwd, detached: true,
          env: { PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin', HOME: root, NODE_ENV: 'development', CI: '1', TERM: 'dumb', LANG: 'C.UTF-8',
            npm_config_cache: path.join(root, '.npm-cache'), npm_config_update_notifier: 'false' },
        });
        let out = '', err = '', timedOut = false;
        const t = setTimeout(() => { timedOut = true; try { process.kill(-child.pid!, 'SIGKILL'); } catch {} }, opts.timeoutMs || 120_000);
        child.stdout.on('data', (d) => { const s = d.toString(); out += s; if (out.length > 1_000_000) out = cap(out); opts.onOutput?.(s, 'stdout'); });
        child.stderr.on('data', (d) => { const s = d.toString(); err += s; if (err.length > 1_000_000) err = cap(err); opts.onOutput?.(s, 'stderr'); });
        child.on('close', (code) => { clearTimeout(t); resolve({ exitCode: timedOut ? 124 : code ?? 1, stdout: cap(out), stderr: cap(err) + (timedOut ? '\n[timed out]' : ''), durationMs: Date.now() - started, timedOut }); });
        child.on('error', (e) => { clearTimeout(t); resolve({ exitCode: 127, stdout: '', stderr: e.message, durationMs: Date.now() - started, timedOut: false }); });
      });
    },
    async writeFile(rel, data) { const abs = inside(root, rel); await fs.mkdir(path.dirname(abs), { recursive: true }); await fs.writeFile(abs, data); },
    async readFile(rel) { return fs.readFile(inside(root, rel)); },
    async remove(rel) { await fs.rm(inside(root, rel), { recursive: true, force: true }); },
  };
}
