# Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `/api/health` returns `db:false` | Wrong `DATABASE_URL`, schema not applied, or Neon project suspended. Use the pooled URL with `sslmode=require`. |
| "Server misconfigured" on start | `SESSION_SECRET` (≥32 chars) or `ENCRYPTION_KEY` missing. |
| 403 "Invalid CSRF token" / "Cross-origin request blocked" | `APP_URL` does not match the domain you are using, or the session expired — sign in again. |
| No models in the selector | No provider passed its live test. Open API Connections → Test, read the error, then AI Models → Refresh. |
| Provider test fails with 401 | Wrong/expired key, or the key has no access to the listed endpoint. |
| OpenCode "unreachable" | The server URL must be public HTTPS; Vercel cannot reach your localhost. Check the password. |
| OpenCode models fail with usage limits | The free models of OpenCode Zen are rate-limited; configure a provider inside OpenCode. |
| Terminal says no sandbox | Set `SANDBOX_PROVIDER=e2b` and `SANDBOX_API_KEY`. |
| Run shows **paused** | Time budget reached; press Resume. |
| ZIP rejected | See the reason in Upload history (too large, not a ZIP, path traversal, too many entries, ratio too high). |
| GitHub button missing on login | `GITHUB_CLIENT_ID/SECRET` not set. |
| Push fails "no push access" | The connected GitHub account cannot write to that repo, or the token lacks the `repo` scope → Reconnect. |
| Verification / reset e-mails not arriving | Set `RESEND_API_KEY` and a verified `MAIL_FROM` domain. Without it, links are only written to the server log in development. |
