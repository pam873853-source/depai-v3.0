# OpenCode Setup

DEPAI talks to the official `opencode serve` HTTP server.

```bash
npm i -g opencode-ai
export OPENCODE_SERVER_PASSWORD='a-strong-password'
opencode serve --hostname 0.0.0.0 --port 4096
```

Expose it over HTTPS (reverse proxy, Cloudflare Tunnel, Fly.io, a VPS…) — Vercel functions cannot reach `localhost` on your machine.

## Connect
**Dashboard → OpenCode → Connect OpenCode**: paste the server URL, optional username (default `opencode`) and the server password. DEPAI calls `GET /config/providers` with HTTP Basic auth. The connection is marked *connected* only if that request succeeds, and the model list is exactly what the server returns.

> Having an OpenCode password/key does **not** mean every model is available. Model access depends on the providers configured inside OpenCode (`opencode auth login`, provider API keys). DEPAI only shows those models.

## Server-wide default
Administrators can set `OPENCODE_BASE_URL` and `OPENCODE_API_KEY` (server password) as environment variables; users then see OpenCode as a shared provider (disable with `ALLOW_SHARED_PROVIDER_KEYS=false`).

## OpenCode engine
Choose **OpenCode engine** in the composer or as the default in **OpenCode / API Settings**. The task is sent to an OpenCode session; DEPAI streams its tool events into the activity panel and syncs the changed files back into the DEPAI project.
