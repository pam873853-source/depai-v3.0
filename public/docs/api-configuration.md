# API Configuration

## Environment variables
| Variable | Required | Purpose |
|---|---|---|
| `DATABASE_URL` | yes | Neon PostgreSQL connection string (use the **pooled** URL on Vercel) |
| `SESSION_SECRET` | yes | ≥32 random chars; signs CSRF tokens |
| `ENCRYPTION_KEY` | yes | 32-byte key (base64 or hex) for AES-256-GCM encryption of API keys & tokens |
| `APP_URL` | yes | Public URL, e.g. `https://depai.vercel.app` (used for OAuth/e-mail links and Origin checks) |
| `OPENCODE_BASE_URL`, `OPENCODE_API_KEY`, `OPENCODE_USERNAME` | optional | Shared OpenCode server |
| `OPENROUTER_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GOOGLE_AI_API_KEY` (+ `DEEPSEEK_API_KEY`, `DASHSCOPE_API_KEY`, `MISTRAL_API_KEY`, `GROQ_API_KEY`, `TOGETHER_API_KEY`) | optional | Shared provider keys (users can always bring their own) |
| `ALLOW_SHARED_PROVIDER_KEYS` | optional | `true` (default) lets users use the shared keys above |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GITHUB_CALLBACK_URL` | optional | GitHub OAuth |
| `SANDBOX_PROVIDER` | optional | `e2b` (production), `local` (development only), `none` |
| `SANDBOX_API_KEY`, `SANDBOX_TEMPLATE` | with e2b | E2B API key and optional template |
| `RESEND_API_KEY`, `MAIL_FROM`, `REQUIRE_EMAIL_VERIFICATION` | optional | Transactional e-mail (verification, password reset) |
| `ZIP_MAX_UPLOAD_MB`, `ZIP_MAX_EXTRACTED_MB`, `ZIP_MAX_ENTRIES`, `ZIP_MAX_FILE_MB` | optional | ZIP limits |
| `AGENT_MAX_STEPS`, `AGENT_TIME_BUDGET_MS` | optional | Agent loop limits (time budget must stay below the function `maxDuration`) |

Generate secrets: `openssl rand -base64 48` (SESSION_SECRET) and `openssl rand -base64 32` (ENCRYPTION_KEY).

## Security model
Provider keys are decrypted only inside server functions at request time. No endpoint returns keys or environment variables; the browser only sees `key_last4` and status. All mutating API calls require a session cookie (HttpOnly, Secure, SameSite=Lax), a matching `X-CSRF-Token` and a same-origin `Origin` header. Login, registration, password reset, chat, uploads and pushes are rate-limited in PostgreSQL.
