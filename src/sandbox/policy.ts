/** Command execution restrictions applied before any command reaches a sandbox. */
const DENY: [RegExp, string][] = [
  [/\bsudo\b|\bsu\s+-?\w*\s*$|\bdoas\b/, 'privilege escalation is not allowed'],
  [/\brm\s+(-[a-z]*r[a-z]*f?|-[a-z]*f[a-z]*r)[a-z]*\s+(\/|~|\$HOME|\*)(\s|$)/i, 'recursive delete of root/home is not allowed'],
  [/:\(\)\s*\{\s*:\|:&\s*\};:/, 'fork bomb detected'],
  [/\b(mkfs|fdisk|dd\s+if=.*of=\/dev|shutdown|reboot|halt|poweroff|init\s+0)\b/, 'system-level command is not allowed'],
  [/\/(etc\/shadow|etc\/sudoers|proc\/kcore)/, 'access to protected system files is not allowed'],
  [/(curl|wget)[^|]*\|\s*(ba|z)?sh/, 'piping remote scripts into a shell is not allowed'],
  [/\b(nc|ncat|netcat)\b.*\s-e\s/, 'reverse shells are not allowed'],
  [/\bprintenv\b|\benv\s*$|\/proc\/self\/environ/, 'dumping environment variables is not allowed'],
  [/\bcrontab\b|\bsystemctl\b|\bservice\s+\w+\s+(start|stop|restart)/, 'service management is not allowed'],
];
export const MAX_COMMAND_LENGTH = 4000;

export function checkCommand(cmd: string): { ok: true } | { ok: false; reason: string } {
  const c = cmd.trim();
  if (!c) return { ok: false, reason: 'empty command' };
  if (c.length > MAX_COMMAND_LENGTH) return { ok: false, reason: 'command too long' };
  for (const [re, reason] of DENY) if (re.test(c)) return { ok: false, reason };
  return { ok: true };
}

export function classifyCommand(cmd: string): 'install' | 'build' | 'test' | 'lint' | 'run' {
  if (/\b(npm|pnpm|yarn|bun)\s+(i|install|ci|add)\b|\bpip3?\s+install\b|\bpoetry\s+install\b|\bgo\s+mod\s+(download|tidy)\b|\bcomposer\s+install\b/.test(cmd)) return 'install';
  if (/\b(test|jest|vitest|mocha|pytest|go\s+test|cargo\s+test|node\s+--test)\b/.test(cmd)) return 'test';
  if (/\b(lint|eslint|tsc|prettier\s+--check|ruff|flake8|mypy)\b/.test(cmd)) return 'lint';
  if (/\b(build|compile|vite\s+build|next\s+build|cargo\s+build|go\s+build)\b/.test(cmd)) return 'build';
  return 'run';
}
