/**
 * Centralised, validated access to environment variables.
 * Nothing in this module is ever serialised to the frontend.
 */
function str(name: string, fallback = ''): string {
  const v = process.env[name];
  return v === undefined || v === '' ? fallback : v;
}
function bool(name: string, fallback: boolean): boolean {
  const v = process.env[name];
  if (v === undefined || v === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());
}
function int(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

export const env = {
  get NODE_ENV() { return str('NODE_ENV', 'development'); },
  get isProd() { return str('NODE_ENV') === 'production' || str('VERCEL_ENV') === 'production'; },
  get DATABASE_URL() { return str('DATABASE_URL'); },
  get SESSION_SECRET() { return str('SESSION_SECRET'); },
  get ENCRYPTION_KEY() { return str('ENCRYPTION_KEY'); },
  get APP_URL() { return str('APP_URL', 'http://localhost:3000').replace(/\/$/, ''); },

  get OPENCODE_BASE_URL() { return str('OPENCODE_BASE_URL'); },
  get OPENCODE_API_KEY() { return str('OPENCODE_API_KEY'); },
  get OPENCODE_USERNAME() { return str('OPENCODE_USERNAME', 'opencode'); },

  get GITHUB_CLIENT_ID() { return str('GITHUB_CLIENT_ID'); },
  get GITHUB_CLIENT_SECRET() { return str('GITHUB_CLIENT_SECRET'); },
  get GITHUB_CALLBACK_URL() { return str('GITHUB_CALLBACK_URL', `${env.APP_URL}/api/auth/github/callback`); },

  get SANDBOX_PROVIDER() { return str('SANDBOX_PROVIDER', 'none').toLowerCase(); },
  get SANDBOX_API_KEY() { return str('SANDBOX_API_KEY'); },
  get SANDBOX_TEMPLATE() { return str('SANDBOX_TEMPLATE'); },
  get SANDBOX_TIMEOUT_MS() { return int('SANDBOX_TIMEOUT_MS', 15 * 60_000); },
  get LOCAL_SANDBOX_ROOT() { return str('LOCAL_SANDBOX_ROOT', '/tmp/depai-sandboxes'); },
  get ALLOW_LOCAL_SANDBOX() { return bool('ALLOW_LOCAL_SANDBOX', false); },

  get RESEND_API_KEY() { return str('RESEND_API_KEY'); },
  get MAIL_FROM() { return str('MAIL_FROM', 'DEPAI <no-reply@depai.local>'); },
  get REQUIRE_EMAIL_VERIFICATION() { return bool('REQUIRE_EMAIL_VERIFICATION', false); },
  get ALLOW_PRIVATE_ENDPOINTS() { return bool('ALLOW_PRIVATE_ENDPOINTS', !env.isProd); },
  get ALLOW_SHARED_PROVIDER_KEYS() { return bool('ALLOW_SHARED_PROVIDER_KEYS', true); },

  get ZIP_MAX_UPLOAD_MB() { return int('ZIP_MAX_UPLOAD_MB', 4); },
  get ZIP_MAX_ENTRIES() { return int('ZIP_MAX_ENTRIES', 5000); },
  get ZIP_MAX_EXTRACTED_MB() { return int('ZIP_MAX_EXTRACTED_MB', 100); },
  get ZIP_MAX_FILE_MB() { return int('ZIP_MAX_FILE_MB', 10); },
  get AGENT_MAX_STEPS() { return int('AGENT_MAX_STEPS', 40); },
  get AGENT_TIME_BUDGET_MS() { return int('AGENT_TIME_BUDGET_MS', 270_000); },
  get REQUEST_LOGGING() { return bool('REQUEST_LOGGING', true); },
};

/** Shared provider keys from env (server-wide). Optional. */
export function envProviderKey(slug: string): string {
  const map: Record<string, string> = {
    openrouter: 'OPENROUTER_API_KEY', openai: 'OPENAI_API_KEY', anthropic: 'ANTHROPIC_API_KEY',
    google: 'GOOGLE_AI_API_KEY', deepseek: 'DEEPSEEK_API_KEY', qwen: 'DASHSCOPE_API_KEY',
    mistral: 'MISTRAL_API_KEY', groq: 'GROQ_API_KEY', together: 'TOGETHER_API_KEY', opencode: 'OPENCODE_API_KEY',
  };
  const name = map[slug];
  return name ? str(name) : '';
}

export function assertCoreEnv(): string[] {
  const missing: string[] = [];
  if (!env.DATABASE_URL) missing.push('DATABASE_URL');
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) missing.push('SESSION_SECRET (>=32 chars)');
  if (!env.ENCRYPTION_KEY) missing.push('ENCRYPTION_KEY');
  return missing;
}
