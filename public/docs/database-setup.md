# Database Setup (Neon PostgreSQL)

1. Create a project at [neon.tech](https://neon.tech) → copy the **pooled** connection string (`...-pooler...neon.tech/neondb?sslmode=require`).
2. Apply the schema — either:
   - Neon console → **SQL Editor** → paste the full `db/schema.sql` → Run, or
   - locally: `DATABASE_URL=... npm run db:migrate`, or `psql "$DATABASE_URL" -f db/schema.sql`.
3. `db/schema.sql` is idempotent (`IF NOT EXISTS`, `ON CONFLICT DO NOTHING`) and can be re-run safely.

It creates all tables (users, sessions, verification/reset tokens, profiles, settings, providers, encrypted credentials, models, preferences, projects, files, versions, conversations, messages, attachments, agent runs/events/tool calls, terminal/build logs, tasks, ZIP uploads/archives, GitHub connections/repos/commits/push logs, token usage, analytics, notifications, audit logs, rate limits, subscriptions, system settings…), indexes, foreign keys, constraints, `updated_at` triggers and seed rows for providers and plans. No demo users or fake statistics are seeded.

DEPAI uses `pg` with a small pool (`max: 5` on serverless) via Drizzle's `sql` builder.

## Troubleshooting

**Register/login returns 503 "Database schema is incomplete"** — the schema did not finish running
(for example the SQL editor stopped at one statement). Open the Neon SQL Editor, paste the **entire**
`db/schema.sql` again and run it. It is idempotent, so it safely completes a partially-applied schema.
Alternatively run `npm run db:migrate` or `psql "$DATABASE_URL" -f db/schema.sql`.

Check the result at `GET /api/health`: it must return `"schema": true` and `"missing_tables": []`.

**503 "Server is not configured"** — set `DATABASE_URL`, `SESSION_SECRET` (32+ chars) and
`ENCRYPTION_KEY` in your environment (Vercel → Project → Settings → Environment Variables), then redeploy.

**503 "Database is unavailable"** — `DATABASE_URL` is wrong or unreachable. Use the Neon *pooled*
connection string that includes `sslmode=require`.

The schema requires PostgreSQL 14 or newer (Neon default is fine). It avoids `{}` literals and
dynamic SQL so it runs in any SQL editor, statement by statement.
