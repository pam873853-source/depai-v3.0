export type ExecResult = { exitCode: number; stdout: string; stderr: string; durationMs: number; timedOut: boolean };
export interface SandboxHandle {
  provider: string;
  sandboxId: string;
  root: string;                               // absolute project root inside the sandbox
  exec(cmd: string, opts?: { cwd?: string; timeoutMs?: number; onOutput?: (chunk: string, stream: 'stdout' | 'stderr') => void }): Promise<ExecResult>;
  writeFile(relPath: string, data: Buffer): Promise<void>;
  readFile(relPath: string): Promise<Buffer>;
  remove(relPath: string): Promise<void>;
}
export const OUTPUT_CAP = 200_000;
export const cap = (s: string) => (s.length > OUTPUT_CAP ? s.slice(0, OUTPUT_CAP / 2) + `\n… [${s.length - OUTPUT_CAP} chars truncated] …\n` + s.slice(-OUTPUT_CAP / 2) : s);
