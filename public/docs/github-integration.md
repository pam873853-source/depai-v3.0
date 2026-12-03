# GitHub Integration

## Create an OAuth App (administrator)
1. GitHub → **Settings → Developer settings → OAuth Apps → New OAuth App**.
2. Homepage URL: your `APP_URL` (e.g. `https://depai.example.com`).
3. Authorization callback URL: `https://depai.example.com/api/auth/github/callback`.
4. Copy the Client ID and generate a Client Secret.
5. Set `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GITHUB_CALLBACK_URL` in Vercel and redeploy.

DEPAI requests the scopes `read:user user:email repo`. The access token is encrypted at rest; DEPAI never asks for your GitHub password.

## Connect, import, create
- **Dashboard → GitHub → Connect GitHub** (or "Continue with GitHub" on the login page).
- Paste a repo URL into chat → DEPAI detects it and offers **Import repository** (or Connect first).
- **Check a repository URL** verifies access and whether you can push.
- **New repository** creates a repo on your account.

## Pushing
**Push to GitHub** (project menu or after an agent run) shows the target repo, branch and the exact added/modified/deleted files, and requires an explicit **Confirm push**. Pushes use the Git Data API (blobs → tree → commit → ref update), so no git binary is needed.

Settings: **Auto Commit**, **Auto Push**, **Default Branch**, **Commit Message template**, **Create Branch** (in the push dialog), **Push Confirmation**. Auto Push only works for a repository you previously authorized during a confirmed push ("Allow DEPAI to push to this repository automatically"). DEPAI never pushes to a repository you did not select.
