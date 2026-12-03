# Deployment Guide (GitHub → Vercel → Neon)

1. Push this repository to GitHub.
2. Create the Neon database and run `db/schema.sql` (see Database Setup).
3. Vercel → **Add New Project** → import the repo. Framework preset **Other**. `vercel.json` already sets the output directory (`public`), the API function (`api/index.ts`, `maxDuration: 300`) and security headers.
4. Add environment variables (Project → Settings → Environment Variables): at least `DATABASE_URL`, `SESSION_SECRET`, `ENCRYPTION_KEY`, `APP_URL`, plus `SANDBOX_PROVIDER=e2b` + `SANDBOX_API_KEY` for terminal/build/test, GitHub OAuth vars and any shared provider keys.
5. Deploy. Check `https://YOUR_APP/api/health` → `{"ok":true,"db":true}`.
6. Set the GitHub OAuth callback to `https://YOUR_APP/api/auth/github/callback`.

## Why a sandbox?
Vercel functions are short-lived and have a read-only filesystem. DEPAI uses Vercel only as the control plane (UI + API + streaming). Project files live in PostgreSQL; terminal commands, installs, builds and tests run in an **E2B** micro-VM which DEPAI syncs with the project before and after each command. `SANDBOX_PROVIDER=local` runs commands on the host and is refused in production unless `ALLOW_LOCAL_SANDBOX=true` (only for a self-hosted, isolated container).

## Long runs
Agent runs checkpoint their state after every step. If the function time budget (`AGENT_TIME_BUDGET_MS`, default 270 s) is reached the run is **paused** and can be resumed from the UI. Vercel Hobby limits functions to 60 s — set `AGENT_TIME_BUDGET_MS=50000` there, or use Pro/Fluid compute.

## Self-hosting
`npm ci && npm start` runs the same app with Node ≥ 20.12 on port 3000 (`PORT`), serving `public/` and `/api`.
