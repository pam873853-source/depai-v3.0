# DEPAI V3.0 — Advanced Multi-Model AI Agent Platform

Platform AI Agent multi-model: chat → agent merencanakan, membuat/mengedit file, menjalankan perintah di sandbox terisolasi, menguji, membuat ZIP, dan (setelah konfirmasi) push ke GitHub.

- **Frontend**: HTML5, CSS3, JavaScript ES modules (tanpa build step), Monaco Editor, marked + DOMPurify, highlight.js, Chart.js, streaming SSE.
- **Backend**: Node.js + TypeScript, Hono (satu fungsi Vercel `api/index.ts`), adapter multi-model, OpenCode server API, GitHub OAuth + REST/Git Data API, ZIP engine aman, sandbox E2B.
- **Database**: Neon PostgreSQL via `pg` + Drizzle `sql`, satu file `db/schema.sql` (42 tabel).

## Struktur folder

```
depai-v3/
├── api/index.ts              # Vercel Function entry (semua /api/*)
├── public/                   # Frontend statis (outputDirectory Vercel)
│   ├── index.html            # Landing page
│   ├── auth.html             # Login / register / lupa & reset password / verifikasi email
│   ├── app.html              # Dashboard (SPA hash router)
│   ├── docs.html, docs/*.md  # Dokumentasi (12 bagian)
│   ├── css/ (base, landing, app)
│   └── js/ (core, app, auth, landing, docs, views/*)
├── src/
│   ├── app.ts, server.ts     # Hono app (/api) + server Node lokal
│   ├── config/env.ts         # Env tervalidasi (tidak pernah dikirim ke frontend)
│   ├── db/client.ts          # Pool pg + helper query
│   ├── lib/                  # crypto (AES-256-GCM, bcrypt), security (rate limit, origin, SSRF), sse, mailer, audit, headers
│   ├── middleware/auth.ts    # Sesi HttpOnly + CSRF
│   ├── ai/                   # registry, router (smart routing), adapters openai/anthropic/opencode
│   ├── agent/                # runner (loop + checkpoint/resume), tools, prompts, opencode-engine
│   ├── sandbox/              # e2b, local (dev), policy
│   ├── services/             # workspace, zip, github, push
│   └── routes/               # auth, oauth, providers, models, projects, conversations, runs, github, analytics, account, system
├── scripts/migrate.ts        # Menjalankan schema.sql
├── tests/                    # node:test (unit + integrasi)
├── db/schema.sql             # SATU file SQL lengkap (42 tabel)
├── vercel.json, .env.example, tsconfig.json, package.json
```

## Menjalankan lokal

```bash
npm ci
cp .env.example .env          # isi DATABASE_URL, SESSION_SECRET, ENCRYPTION_KEY, APP_URL=http://localhost:3000
npm run db:migrate            # atau: psql "$DATABASE_URL" -f db/schema.sql
SANDBOX_PROVIDER=local npm run dev   # sandbox lokal hanya untuk development
```

Buka http://localhost:3000. Health check: `GET /api/health`.

## Test

```bash
cp .env.test.example .env.test   # arahkan DATABASE_URL ke database test KOSONG lalu jalankan db/schema.sql di sana
npm test
npm run typecheck
```

Cakupan: enkripsi, path safety, kebijakan perintah sandbox, SSRF guard, ZIP (slip, symlink, bomb, batas ukuran/entri, round-trip, eksklusi secret), auth + sesi + CSRF + same-origin, isolasi antar user, impor/ekspor ZIP via API, analytics dari data nyata, kunci API tidak pernah dikembalikan, loop agent end-to-end (plan → tulis file → jalankan `node` di sandbox → finish) dengan server fixture OpenAI-compatible lokal khusus test, fallback model gagal tanpa ganti diam-diam, dan koneksi OpenCode nyata (di-skip bila server tidak tersedia).

## Deploy (GitHub → Vercel → Neon)

1. **Neon**: buat project → salin *pooled connection string* → SQL Editor → tempel isi `db/schema.sql` → Run.
2. **GitHub**: push repo ini.
3. **Vercel**: Add New Project → import repo → Framework *Other* (vercel.json sudah mengatur output `public`, fungsi `api/index.ts` maxDuration 300, rewrites, header keamanan/CSP).
4. **Environment variables** (lihat `.env.example`): minimal `DATABASE_URL`, `SESSION_SECRET` (`openssl rand -base64 48`), `ENCRYPTION_KEY` (`openssl rand -base64 32`), `APP_URL`. Untuk terminal/build/test: `SANDBOX_PROVIDER=e2b`, `SANDBOX_API_KEY`. Paket Hobby (60 s): set `AGENT_TIME_BUDGET_MS=50000`.
5. Deploy → cek `https://APP/api/health`.

## GitHub OAuth App

GitHub → Settings → Developer settings → OAuth Apps → New:
- Homepage URL: `https://APP`
- Callback URL: `https://APP/api/auth/github/callback`

Set `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GITHUB_CALLBACK_URL`. Scope yang diminta: `read:user user:email repo`. Push selalu memakai dialog konfirmasi (repo, branch, daftar file); Auto Push hanya untuk repo yang sudah diizinkan eksplisit.

## OpenCode

```bash
npm i -g opencode-ai
OPENCODE_SERVER_PASSWORD='password-kuat' opencode serve --hostname 0.0.0.0 --port 4096
```
Ekspos lewat HTTPS publik, lalu di Dashboard → OpenCode → Connect (URL + password), atau set `OPENCODE_BASE_URL` / `OPENCODE_API_KEY` untuk seluruh server. Daftar model diambil dari `GET /config/providers` milik server tersebut — password saja tidak berarti semua model tersedia.

## Keamanan

bcrypt (cost 12) untuk password; sesi token acak di cookie HttpOnly/Secure/SameSite=Lax (hash SHA-256 di DB); CSRF token + cek Origin untuk semua mutasi; rate limit di PostgreSQL; validasi input Zod; API key & token GitHub dienkripsi AES-256-GCM dan tidak pernah dikirim balik (hanya 4 karakter terakhir); SSRF guard untuk endpoint kustom (produksi); CSP ketat; ZIP tidak pernah dieksekusi otomatis; ekspor ZIP membuang `.env`, kunci privat, `node_modules`, `.git`.

## Fitur yang butuh kredensial

| Fitur | Butuh |
|---|---|
| Jawaban AI / agent nyata | API key provider (OpenRouter/OpenAI/Anthropic/Gemini/…) atau OpenCode server dengan provider aktif |
| Login GitHub, impor repo, push | GitHub OAuth App |
| Terminal, install, build, test di produksi | Akun E2B (`SANDBOX_API_KEY`) |
| Email verifikasi & reset password | Resend (`RESEND_API_KEY`, domain terverifikasi) |
| Database produksi / hosting | Neon + Vercel |

Dokumentasi lengkap tersedia di `/docs` setelah aplikasi berjalan.
