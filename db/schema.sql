-- =============================================================================
--  DEPAI V3.0 — Complete Database Schema (Neon Serverless PostgreSQL)
--  Single file: db/schema.sql. Run top-to-bottom:  psql "$DATABASE_URL" -f db/schema.sql
--  (or paste the whole file into the Neon SQL Editor, or `npm run db:migrate`).
--  The script is idempotent: it can be executed again safely (IF NOT EXISTS).
--
--  TABLES (42)
--    Auth & users ....... users, user_profiles, user_settings, user_sessions, oauth_accounts,
--                         oauth_states, email_verifications, password_resets
--    AI providers ....... api_providers, api_credentials, ai_models, user_model_preferences,
--                         api_request_logs
--    Projects ........... projects, project_files, project_versions, project_tasks,
--                         workspace_sessions, workspace_files
--    Chat ............... conversations, messages, message_attachments
--    Agent .............. agent_runs, agent_events, agent_tool_calls, terminal_logs, build_logs
--    ZIP ................ zip_uploads, zip_archives
--    GitHub ............. github_connections, github_repositories, github_commits, github_push_logs
--    Usage & analytics .. token_usage, usage_analytics
--    Platform ........... notifications, audit_logs, rate_limit_buckets, system_settings
--    Billing ............ subscription_plans, user_subscriptions, billing_transactions
--
--  Security rules applied throughout:
--    * No plaintext passwords  -> users.password_hash (bcrypt)
--    * No plaintext tokens     -> *_token_hash (SHA-256) for one-time tokens / sessions
--    * No plaintext secrets    -> *_encrypted (AES-256-GCM, key from ENCRYPTION_KEY env)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 0. EXTENSIONS
-- -----------------------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS pgcrypto;   -- gen_random_uuid(), digest()
CREATE EXTENSION IF NOT EXISTS citext;     -- case-insensitive e-mail

-- -----------------------------------------------------------------------------
-- 1. ENUM TYPES (created only if missing)
-- -----------------------------------------------------------------------------
DO $$ BEGIN CREATE TYPE user_role AS ENUM ('user','admin'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE user_status AS ENUM ('active','suspended','deleted'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE message_role AS ENUM ('system','user','assistant','tool'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE agent_mode AS ENUM ('auto','coding','debug','planning','agent','general','fast','deep'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE run_status AS ENUM ('queued','running','paused','awaiting_approval','completed','failed','cancelled'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE task_status AS ENUM ('todo','in_progress','done','failed','cancelled'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE project_status AS ENUM ('draft','active','building','error','archived'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE connection_status AS ENUM ('untested','connected','failed','disabled'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE push_status AS ENUM ('pending','success','failed'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE file_encoding AS ENUM ('utf8','base64'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- -----------------------------------------------------------------------------
-- 2. SHARED TRIGGER FUNCTION: keep updated_at current
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- =============================================================================
-- 3. USERS & AUTHENTICATION
--    users, user_profiles, user_sessions, email_verifications, password_resets,
--    oauth_accounts
-- =============================================================================
CREATE TABLE IF NOT EXISTS users (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email               CITEXT NOT NULL UNIQUE,
  password_hash       TEXT,                                   -- NULL for OAuth-only accounts
  role                user_role NOT NULL DEFAULT 'user',
  status              user_status NOT NULL DEFAULT 'active',
  email_verified_at   TIMESTAMPTZ,
  failed_login_count  INTEGER NOT NULL DEFAULT 0 CHECK (failed_login_count >= 0),
  locked_until        TIMESTAMPTZ,
  last_login_at       TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT users_email_format CHECK (position('@' in email) > 1)
);

CREATE TABLE IF NOT EXISTS user_profiles (
  user_id       UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  display_name  VARCHAR(120) NOT NULL DEFAULT '',
  avatar_url    TEXT,
  bio           VARCHAR(500),
  company       VARCHAR(120),
  location      VARCHAR(120),
  website       TEXT,
  timezone      VARCHAR(64) NOT NULL DEFAULT 'UTC',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS user_sessions (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash     CHAR(64) NOT NULL UNIQUE,                    -- SHA-256 of the cookie token
  ip_address     INET,
  user_agent     TEXT,
  expires_at     TIMESTAMPTZ NOT NULL,
  last_seen_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at     TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT user_sessions_expiry CHECK (expires_at > created_at)
);
CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_sessions_expires ON user_sessions(expires_at) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS email_verifications (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email        CITEXT NOT NULL,
  token_hash   CHAR(64) NOT NULL UNIQUE,
  expires_at   TIMESTAMPTZ NOT NULL,
  used_at      TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_email_verifications_user ON email_verifications(user_id);

CREATE TABLE IF NOT EXISTS password_resets (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash   CHAR(64) NOT NULL UNIQUE,
  expires_at   TIMESTAMPTZ NOT NULL,
  used_at      TIMESTAMPTZ,
  ip_address   INET,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_password_resets_user ON password_resets(user_id);

CREATE TABLE IF NOT EXISTS oauth_accounts (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider           VARCHAR(32) NOT NULL CHECK (provider IN ('github')),
  provider_user_id   VARCHAR(64) NOT NULL,
  provider_login     VARCHAR(255),
  provider_email     CITEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_user_id),
  UNIQUE (user_id, provider)
);

-- One-time OAuth state values (CSRF protection for the OAuth redirect flow)
CREATE TABLE IF NOT EXISTS oauth_states (
  state_hash    CHAR(64) PRIMARY KEY,
  user_id       UUID REFERENCES users(id) ON DELETE CASCADE,  -- set when "connect" from a logged-in session
  purpose       VARCHAR(16) NOT NULL CHECK (purpose IN ('login','connect')),
  redirect_to   TEXT,
  expires_at    TIMESTAMPTZ NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- =============================================================================
-- 4. GITHUB INTEGRATION
--    github_connections, github_repositories
-- =============================================================================
CREATE TABLE IF NOT EXISTS github_connections (
  id                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id                  UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  github_user_id           BIGINT NOT NULL,
  github_login             VARCHAR(255) NOT NULL,
  avatar_url               TEXT,
  access_token_encrypted   TEXT NOT NULL,                   -- AES-256-GCM
  refresh_token_encrypted  TEXT,
  token_expires_at         TIMESTAMPTZ,
  scopes                   TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  connected_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at             TIMESTAMPTZ,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS github_repositories (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  connection_id    UUID NOT NULL REFERENCES github_connections(id) ON DELETE CASCADE,
  github_repo_id   BIGINT NOT NULL,
  full_name        VARCHAR(255) NOT NULL,
  html_url         TEXT NOT NULL,
  default_branch   VARCHAR(255) NOT NULL DEFAULT 'main',
  is_private       BOOLEAN NOT NULL DEFAULT false,
  can_push         BOOLEAN NOT NULL DEFAULT false,
  last_synced_at   TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, github_repo_id)
);
CREATE INDEX IF NOT EXISTS idx_github_repositories_user ON github_repositories(user_id, updated_at DESC);

-- =============================================================================
-- 5. AI PROVIDERS, CREDENTIALS & MODELS
--    api_providers, api_credentials, ai_models, user_model_preferences
-- =============================================================================
CREATE TABLE IF NOT EXISTS api_providers (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug              VARCHAR(48) NOT NULL UNIQUE,
  name              VARCHAR(120) NOT NULL,
  kind              VARCHAR(32) NOT NULL CHECK (kind IN ('openai_compatible','anthropic','opencode')),
  default_base_url  TEXT,
  docs_url          TEXT,
  is_builtin        BOOLEAN NOT NULL DEFAULT true,
  is_enabled        BOOLEAN NOT NULL DEFAULT true,
  metadata          JSONB NOT NULL DEFAULT jsonb_build_object(),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS api_credentials (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider_id        UUID NOT NULL REFERENCES api_providers(id) ON DELETE CASCADE,
  label              VARCHAR(120) NOT NULL DEFAULT 'default',
  api_key_encrypted  TEXT,                                   -- AES-256-GCM, never returned to frontend
  key_last4          VARCHAR(8),                             -- display hint only
  base_url           TEXT,                                   -- custom endpoint override
  extra_config       JSONB NOT NULL DEFAULT jsonb_build_object(),     -- non-secret options
  status             connection_status NOT NULL DEFAULT 'untested',
  last_tested_at     TIMESTAMPTZ,
  last_error         TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, provider_id, label)
);
CREATE INDEX IF NOT EXISTS idx_api_credentials_user ON api_credentials(user_id);

CREATE TABLE IF NOT EXISTS ai_models (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_id       UUID NOT NULL REFERENCES api_providers(id) ON DELETE CASCADE,
  owner_user_id     UUID REFERENCES users(id) ON DELETE CASCADE,      -- NULL = discovered from provider; set = custom model id
  model_id          VARCHAR(255) NOT NULL,
  display_name      VARCHAR(255) NOT NULL,
  context_window    INTEGER CHECK (context_window IS NULL OR context_window > 0),
  max_output_tokens INTEGER CHECK (max_output_tokens IS NULL OR max_output_tokens > 0),
  supports_tools    BOOLEAN,                                  -- NULL = unknown
  supports_vision   BOOLEAN,
  supports_reasoning BOOLEAN,
  input_cost_per_mtok  NUMERIC(12,6),
  output_cost_per_mtok NUMERIC(12,6),
  is_available      BOOLEAN NOT NULL DEFAULT true,
  last_seen_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  metadata          JSONB NOT NULL DEFAULT jsonb_build_object(),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_ai_models_global ON ai_models(provider_id, model_id) WHERE owner_user_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_ai_models_custom ON ai_models(provider_id, model_id, owner_user_id) WHERE owner_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ai_models_available ON ai_models(provider_id, is_available);

CREATE TABLE IF NOT EXISTS user_model_preferences (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  model_id       UUID NOT NULL REFERENCES ai_models(id) ON DELETE CASCADE,
  is_favorite    BOOLEAN NOT NULL DEFAULT false,
  last_used_at   TIMESTAMPTZ,
  use_count      BIGINT NOT NULL DEFAULT 0 CHECK (use_count >= 0),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, model_id)
);
CREATE INDEX IF NOT EXISTS idx_user_model_prefs_recent ON user_model_preferences(user_id, last_used_at DESC);

-- =============================================================================
-- 6. PROJECTS & FILES
--    projects, project_files, project_versions, project_tasks
--    (created before conversations because conversations reference projects)
-- =============================================================================
CREATE TABLE IF NOT EXISTS projects (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id                UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name                   VARCHAR(120) NOT NULL,
  slug                   VARCHAR(140) NOT NULL,
  description            TEXT NOT NULL DEFAULT '',
  language               VARCHAR(64),
  framework              VARCHAR(64),
  status                 project_status NOT NULL DEFAULT 'active',
  github_repository_id   UUID REFERENCES github_repositories(id) ON DELETE SET NULL,
  github_full_name       VARCHAR(255),
  github_branch          VARCHAR(255),
  github_push_authorized BOOLEAN NOT NULL DEFAULT false,      -- user approved pushes to this repo
  github_last_manifest   JSONB,                               -- map path -> sha of last pushed tree
  total_files            INTEGER NOT NULL DEFAULT 0 CHECK (total_files >= 0),
  total_bytes            BIGINT NOT NULL DEFAULT 0 CHECK (total_bytes >= 0),
  last_activity_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, slug)
);
CREATE INDEX IF NOT EXISTS idx_projects_user ON projects(user_id, last_activity_at DESC);

CREATE TABLE IF NOT EXISTS project_files (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id    UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  path          TEXT NOT NULL,
  is_directory  BOOLEAN NOT NULL DEFAULT false,
  content       TEXT,                                         -- utf8 text or base64 (see encoding)
  encoding      file_encoding NOT NULL DEFAULT 'utf8',
  size_bytes    BIGINT NOT NULL DEFAULT 0 CHECK (size_bytes >= 0),
  sha256        CHAR(64),
  mime_type     VARCHAR(127),
  created_by    VARCHAR(16) NOT NULL DEFAULT 'user' CHECK (created_by IN ('user','agent','zip','github','sandbox')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (project_id, path),
  CONSTRAINT project_files_path_safe CHECK (path !~ '(^/|\.\./|^\.\.$|\\)' AND length(path) BETWEEN 1 AND 1024)
);
CREATE INDEX IF NOT EXISTS idx_project_files_project ON project_files(project_id, path);

CREATE TABLE IF NOT EXISTS project_versions (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id      UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  version_number  INTEGER NOT NULL CHECK (version_number > 0),
  source          VARCHAR(16) NOT NULL CHECK (source IN ('agent','user','zip','github','restore')),
  summary         TEXT NOT NULL DEFAULT '',
  manifest        JSONB NOT NULL DEFAULT jsonb_build_object(),           -- map path -> sha256
  changes         JSONB NOT NULL DEFAULT jsonb_build_array(),           -- list of (path, action)
  agent_run_id    UUID,                                         -- FK added after agent_runs exists
  created_by      UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (project_id, version_number)
);

CREATE TABLE IF NOT EXISTS project_tasks (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id    UUID REFERENCES projects(id) ON DELETE CASCADE,
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  agent_run_id  UUID,                                           -- FK added after agent_runs exists
  title         VARCHAR(300) NOT NULL,
  description   TEXT NOT NULL DEFAULT '',
  status        task_status NOT NULL DEFAULT 'todo',
  position      INTEGER NOT NULL DEFAULT 0,
  completed_at  TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_project_tasks_user ON project_tasks(user_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_project_tasks_project ON project_tasks(project_id, position);

-- =============================================================================
-- 7. CONVERSATIONS & MESSAGES
--    conversations, messages, message_attachments
-- =============================================================================
CREATE TABLE IF NOT EXISTS conversations (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id      UUID REFERENCES projects(id) ON DELETE SET NULL,
  title           VARCHAR(200) NOT NULL DEFAULT 'New conversation',
  mode            agent_mode NOT NULL DEFAULT 'auto',
  model_id        UUID REFERENCES ai_models(id) ON DELETE SET NULL,
  is_pinned       BOOLEAN NOT NULL DEFAULT false,
  metadata        JSONB NOT NULL DEFAULT jsonb_build_object(),
  last_message_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_conversations_user ON conversations(user_id, last_message_at DESC);

CREATE TABLE IF NOT EXISTS messages (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id  UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id          UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role             message_role NOT NULL,
  content          TEXT NOT NULL DEFAULT '',
  model_id         UUID REFERENCES ai_models(id) ON DELETE SET NULL,
  agent_run_id     UUID,                                        -- FK added after agent_runs exists
  status           VARCHAR(16) NOT NULL DEFAULT 'complete' CHECK (status IN ('streaming','complete','error','stopped')),
  prompt_tokens    BIGINT NOT NULL DEFAULT 0 CHECK (prompt_tokens >= 0),
  completion_tokens BIGINT NOT NULL DEFAULT 0 CHECK (completion_tokens >= 0),
  metadata         JSONB NOT NULL DEFAULT jsonb_build_object(),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id, created_at);

CREATE TABLE IF NOT EXISTS message_attachments (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id    UUID REFERENCES messages(id) ON DELETE CASCADE,
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind          VARCHAR(16) NOT NULL CHECK (kind IN ('zip','file','document','image')),
  file_name     VARCHAR(255) NOT NULL,
  mime_type     VARCHAR(127),
  size_bytes    BIGINT NOT NULL CHECK (size_bytes >= 0),
  sha256        CHAR(64),
  text_excerpt  TEXT,                                           -- extracted text given to the model
  zip_upload_id UUID,                                           -- FK added after zip_uploads exists
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_message_attachments_message ON message_attachments(message_id);

-- =============================================================================
-- 8. AGENT EXECUTION
--    agent_runs, agent_events, agent_tool_calls
-- =============================================================================
CREATE TABLE IF NOT EXISTS agent_runs (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id       UUID REFERENCES projects(id) ON DELETE CASCADE,
  conversation_id  UUID REFERENCES conversations(id) ON DELETE SET NULL,
  model_id         UUID REFERENCES ai_models(id) ON DELETE SET NULL,
  engine           VARCHAR(16) NOT NULL DEFAULT 'depai' CHECK (engine IN ('depai','opencode')),
  mode             agent_mode NOT NULL DEFAULT 'agent',
  status           run_status NOT NULL DEFAULT 'queued',
  prompt           TEXT NOT NULL,
  plan             JSONB NOT NULL DEFAULT jsonb_build_array(),
  state            JSONB NOT NULL DEFAULT jsonb_build_object(),           -- resumable checkpoint (message history)
  step_count       INTEGER NOT NULL DEFAULT 0 CHECK (step_count >= 0),
  max_steps        INTEGER NOT NULL DEFAULT 40 CHECK (max_steps > 0),
  attempt          INTEGER NOT NULL DEFAULT 1 CHECK (attempt > 0),
  prompt_tokens    BIGINT NOT NULL DEFAULT 0,
  completion_tokens BIGINT NOT NULL DEFAULT 0,
  files_changed    INTEGER NOT NULL DEFAULT 0,
  summary          TEXT,
  error            TEXT,
  lease_until      TIMESTAMPTZ,                                  -- worker lease (prevents double execution)
  started_at       TIMESTAMPTZ,
  finished_at      TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_agent_runs_user ON agent_runs(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_runs_project ON agent_runs(project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_runs_status ON agent_runs(status, updated_at);

CREATE TABLE IF NOT EXISTS agent_events (
  id            BIGSERIAL PRIMARY KEY,
  run_id        UUID NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  seq           INTEGER NOT NULL,
  type          VARCHAR(48) NOT NULL,                           -- thinking, planning, reading_files, creating_files, ...
  message       TEXT NOT NULL DEFAULT '',
  data          JSONB NOT NULL DEFAULT jsonb_build_object(),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (run_id, seq)
);

CREATE TABLE IF NOT EXISTS agent_tool_calls (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id          UUID NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  step            INTEGER NOT NULL,
  call_id         VARCHAR(128) NOT NULL,
  tool_name       VARCHAR(64) NOT NULL,
  arguments       JSONB NOT NULL DEFAULT jsonb_build_object(),
  result          JSONB,
  status          VARCHAR(16) NOT NULL DEFAULT 'running' CHECK (status IN ('running','success','error','needs_approval','approved','rejected')),
  duration_ms     INTEGER,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_agent_tool_calls_run ON agent_tool_calls(run_id, step);

-- Deferred foreign keys (tables now exist)
DO $$ BEGIN
  ALTER TABLE project_versions ADD CONSTRAINT fk_project_versions_run FOREIGN KEY (agent_run_id) REFERENCES agent_runs(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE project_tasks ADD CONSTRAINT fk_project_tasks_run FOREIGN KEY (agent_run_id) REFERENCES agent_runs(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE messages ADD CONSTRAINT fk_messages_run FOREIGN KEY (agent_run_id) REFERENCES agent_runs(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- =============================================================================
-- 9. WORKSPACE / SANDBOX
--    workspace_sessions, workspace_files, terminal_logs, build_logs
-- =============================================================================
CREATE TABLE IF NOT EXISTS workspace_sessions (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id       UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id          UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider         VARCHAR(32) NOT NULL,                        -- e2b | local
  sandbox_id       VARCHAR(255),
  root_path        TEXT NOT NULL,
  status           VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('starting','active','stopped','error')),
  synced_manifest  JSONB NOT NULL DEFAULT jsonb_build_object(),         -- map path -> sha last synced to sandbox
  last_used_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at       TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (project_id)
);

CREATE TABLE IF NOT EXISTS workspace_files (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_session_id  UUID NOT NULL REFERENCES workspace_sessions(id) ON DELETE CASCADE,
  path                  TEXT NOT NULL,
  sha256                CHAR(64),
  size_bytes            BIGINT NOT NULL DEFAULT 0,
  last_action           VARCHAR(16) NOT NULL CHECK (last_action IN ('upload','download','delete')),
  synced_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_session_id, path)
);

CREATE TABLE IF NOT EXISTS terminal_logs (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id       UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id          UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  agent_run_id     UUID REFERENCES agent_runs(id) ON DELETE SET NULL,
  command          TEXT NOT NULL,
  cwd              TEXT NOT NULL DEFAULT '.',
  exit_code        INTEGER,
  stdout           TEXT NOT NULL DEFAULT '',
  stderr           TEXT NOT NULL DEFAULT '',
  duration_ms      INTEGER,
  initiated_by     VARCHAR(8) NOT NULL DEFAULT 'user' CHECK (initiated_by IN ('user','agent')),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_terminal_logs_project ON terminal_logs(project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS build_logs (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id       UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  agent_run_id     UUID REFERENCES agent_runs(id) ON DELETE SET NULL,
  kind             VARCHAR(16) NOT NULL CHECK (kind IN ('install','build','test','lint','run')),
  status           VARCHAR(16) NOT NULL CHECK (status IN ('success','failed')),
  command          TEXT NOT NULL,
  output           TEXT NOT NULL DEFAULT '',
  duration_ms      INTEGER,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_build_logs_project ON build_logs(project_id, created_at DESC);

-- =============================================================================
-- 10. ZIP ARCHIVES
--    zip_archives (downloads/exports), zip_uploads (imports)
-- =============================================================================
CREATE TABLE IF NOT EXISTS zip_archives (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id    UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  file_name     VARCHAR(255) NOT NULL,
  file_count    INTEGER NOT NULL CHECK (file_count >= 0),
  size_bytes    BIGINT NOT NULL CHECK (size_bytes >= 0),
  sha256        CHAR(64) NOT NULL,
  excluded      JSONB NOT NULL DEFAULT jsonb_build_array(),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_zip_archives_user ON zip_archives(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS zip_uploads (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id        UUID REFERENCES projects(id) ON DELETE SET NULL,
  file_name         VARCHAR(255) NOT NULL,
  size_bytes        BIGINT NOT NULL CHECK (size_bytes >= 0),
  sha256            CHAR(64) NOT NULL,
  status            VARCHAR(16) NOT NULL CHECK (status IN ('processing','extracted','rejected')),
  entry_count       INTEGER NOT NULL DEFAULT 0,
  extracted_count   INTEGER NOT NULL DEFAULT 0,
  extracted_bytes   BIGINT NOT NULL DEFAULT 0,
  skipped           JSONB NOT NULL DEFAULT jsonb_build_array(),         -- list of (path, reason)
  analysis          JSONB NOT NULL DEFAULT jsonb_build_object(),         -- languages, frameworks, tree summary
  rejection_reason  TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_zip_uploads_user ON zip_uploads(user_id, created_at DESC);

DO $$ BEGIN
  ALTER TABLE message_attachments ADD CONSTRAINT fk_message_attachments_zip FOREIGN KEY (zip_upload_id) REFERENCES zip_uploads(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- =============================================================================
-- 11. GITHUB COMMITS & PUSH LOGS
-- =============================================================================
CREATE TABLE IF NOT EXISTS github_commits (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id       UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  repository_id    UUID REFERENCES github_repositories(id) ON DELETE SET NULL,
  user_id          UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  agent_run_id     UUID REFERENCES agent_runs(id) ON DELETE SET NULL,
  full_name        VARCHAR(255) NOT NULL,
  branch           VARCHAR(255) NOT NULL,
  commit_sha       CHAR(40) NOT NULL,
  message          TEXT NOT NULL,
  files_changed    INTEGER NOT NULL DEFAULT 0,
  html_url         TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_github_commits_project ON github_commits(project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS github_push_logs (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id       UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id          UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  commit_id        UUID REFERENCES github_commits(id) ON DELETE SET NULL,
  full_name        VARCHAR(255) NOT NULL,
  branch           VARCHAR(255) NOT NULL,
  status           push_status NOT NULL DEFAULT 'pending',
  trigger          VARCHAR(8) NOT NULL DEFAULT 'manual' CHECK (trigger IN ('manual','auto')),
  error            TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_github_push_logs_user ON github_push_logs(user_id, created_at DESC);

-- =============================================================================
-- 12. USAGE & OBSERVABILITY
--    usage_analytics, token_usage, api_request_logs
-- =============================================================================
CREATE TABLE IF NOT EXISTS usage_analytics (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day                 DATE NOT NULL,
  ai_requests         BIGINT NOT NULL DEFAULT 0 CHECK (ai_requests >= 0),
  total_tokens        BIGINT NOT NULL DEFAULT 0 CHECK (total_tokens >= 0),
  files_generated     BIGINT NOT NULL DEFAULT 0 CHECK (files_generated >= 0),
  tasks_succeeded     BIGINT NOT NULL DEFAULT 0 CHECK (tasks_succeeded >= 0),
  tasks_failed        BIGINT NOT NULL DEFAULT 0 CHECK (tasks_failed >= 0),
  github_pushes       BIGINT NOT NULL DEFAULT 0 CHECK (github_pushes >= 0),
  zip_uploads         BIGINT NOT NULL DEFAULT 0 CHECK (zip_uploads >= 0),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, day)
);

CREATE TABLE IF NOT EXISTS token_usage (
  id                 BIGSERIAL PRIMARY KEY,
  user_id            UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  model_id           UUID REFERENCES ai_models(id) ON DELETE SET NULL,
  provider_slug      VARCHAR(48) NOT NULL,
  model_name         VARCHAR(255) NOT NULL,
  conversation_id    UUID REFERENCES conversations(id) ON DELETE SET NULL,
  agent_run_id       UUID REFERENCES agent_runs(id) ON DELETE SET NULL,
  prompt_tokens      BIGINT NOT NULL DEFAULT 0 CHECK (prompt_tokens >= 0),
  completion_tokens  BIGINT NOT NULL DEFAULT 0 CHECK (completion_tokens >= 0),
  total_tokens       BIGINT GENERATED ALWAYS AS (prompt_tokens + completion_tokens) STORED,
  latency_ms         INTEGER,
  success            BOOLEAN NOT NULL DEFAULT true,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_token_usage_user_time ON token_usage(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_token_usage_model ON token_usage(user_id, model_name);

CREATE TABLE IF NOT EXISTS api_request_logs (
  id             BIGSERIAL PRIMARY KEY,
  user_id        UUID REFERENCES users(id) ON DELETE SET NULL,
  method         VARCHAR(8) NOT NULL,
  path           TEXT NOT NULL,
  status_code    SMALLINT NOT NULL,
  duration_ms    INTEGER NOT NULL,
  ip_address     INET,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_api_request_logs_time ON api_request_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_api_request_logs_user ON api_request_logs(user_id, created_at DESC);

-- Fixed-window rate-limit counters (serverless-safe, shared across instances)
CREATE TABLE IF NOT EXISTS rate_limit_buckets (
  bucket_key    VARCHAR(255) NOT NULL,
  window_start  TIMESTAMPTZ NOT NULL,
  hits          INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket_key, window_start)
);
CREATE INDEX IF NOT EXISTS idx_rate_limit_window ON rate_limit_buckets(window_start);

-- =============================================================================
-- 13. NOTIFICATIONS & SETTINGS
--    notifications, user_settings
-- =============================================================================
CREATE TABLE IF NOT EXISTS notifications (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type         VARCHAR(32) NOT NULL,
  title        VARCHAR(200) NOT NULL,
  body         TEXT NOT NULL DEFAULT '',
  link         TEXT,
  read_at      TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_unread ON notifications(user_id) WHERE read_at IS NULL;

CREATE TABLE IF NOT EXISTS user_settings (
  user_id              UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  default_model_id     UUID REFERENCES ai_models(id) ON DELETE SET NULL,
  default_mode         agent_mode NOT NULL DEFAULT 'auto',
  default_engine       VARCHAR(16) NOT NULL DEFAULT 'depai' CHECK (default_engine IN ('depai','opencode')),
  auto_commit          BOOLEAN NOT NULL DEFAULT false,
  auto_push            BOOLEAN NOT NULL DEFAULT false,
  push_confirmation    BOOLEAN NOT NULL DEFAULT true,
  default_branch       VARCHAR(255) NOT NULL DEFAULT 'main',
  commit_message_template VARCHAR(300) NOT NULL DEFAULT 'depai: ' || chr(123) || 'summary' || chr(125),
  reduced_motion       BOOLEAN NOT NULL DEFAULT false,
  sidebar_collapsed    BOOLEAN NOT NULL DEFAULT false,
  allow_agent_delete   BOOLEAN NOT NULL DEFAULT false,      -- agent deletions require approval when false
  preferences          JSONB NOT NULL DEFAULT jsonb_build_object(),
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- =============================================================================
-- 14. SUBSCRIPTIONS & BILLING
--    subscription_plans, user_subscriptions, billing_transactions
-- =============================================================================
CREATE TABLE IF NOT EXISTS subscription_plans (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code                 VARCHAR(32) NOT NULL UNIQUE,
  name                 VARCHAR(80) NOT NULL,
  description          TEXT NOT NULL DEFAULT '',
  price_cents          INTEGER NOT NULL DEFAULT 0 CHECK (price_cents >= 0),
  currency             CHAR(3) NOT NULL DEFAULT 'USD',
  billing_interval     VARCHAR(8) NOT NULL DEFAULT 'month' CHECK (billing_interval IN ('month','year')),
  monthly_agent_runs   INTEGER CHECK (monthly_agent_runs IS NULL OR monthly_agent_runs >= 0),   -- NULL = unlimited
  max_projects         INTEGER CHECK (max_projects IS NULL OR max_projects >= 0),
  max_upload_mb        INTEGER NOT NULL DEFAULT 4 CHECK (max_upload_mb > 0),
  features             JSONB NOT NULL DEFAULT jsonb_build_array(),
  is_active            BOOLEAN NOT NULL DEFAULT true,
  sort_order           INTEGER NOT NULL DEFAULT 0,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS user_subscriptions (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id                UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan_id                UUID NOT NULL REFERENCES subscription_plans(id) ON DELETE RESTRICT,
  status                 VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('trialing','active','past_due','cancelled','expired')),
  current_period_start   TIMESTAMPTZ NOT NULL DEFAULT now(),
  current_period_end     TIMESTAMPTZ,
  cancel_at_period_end   BOOLEAN NOT NULL DEFAULT false,
  external_ref           VARCHAR(255),                      -- payment provider subscription id
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_user_subscriptions_active ON user_subscriptions(user_id) WHERE status IN ('trialing','active','past_due');

CREATE TABLE IF NOT EXISTS billing_transactions (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subscription_id   UUID REFERENCES user_subscriptions(id) ON DELETE SET NULL,
  amount_cents      INTEGER NOT NULL,
  currency          CHAR(3) NOT NULL DEFAULT 'USD',
  status            VARCHAR(16) NOT NULL CHECK (status IN ('pending','succeeded','failed','refunded')),
  provider          VARCHAR(32) NOT NULL,
  external_ref      VARCHAR(255),
  metadata          JSONB NOT NULL DEFAULT jsonb_build_object(),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (provider, external_ref)
);
CREATE INDEX IF NOT EXISTS idx_billing_transactions_user ON billing_transactions(user_id, created_at DESC);

-- =============================================================================
-- 15. AUDIT & SYSTEM
--    audit_logs, system_settings
-- =============================================================================
CREATE TABLE IF NOT EXISTS audit_logs (
  id            BIGSERIAL PRIMARY KEY,
  user_id       UUID REFERENCES users(id) ON DELETE SET NULL,
  action        VARCHAR(64) NOT NULL,                      -- e.g. auth.login, credential.create, github.push
  target_type   VARCHAR(48),
  target_id     VARCHAR(64),
  ip_address    INET,
  user_agent    TEXT,
  metadata      JSONB NOT NULL DEFAULT jsonb_build_object(),        -- never contains secrets
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_user ON audit_logs(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON audit_logs(action, created_at DESC);

CREATE TABLE IF NOT EXISTS system_settings (
  key          VARCHAR(100) PRIMARY KEY,
  value        JSONB NOT NULL,
  description  TEXT NOT NULL DEFAULT '',
  is_public    BOOLEAN NOT NULL DEFAULT false,
  updated_by   UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- =============================================================================
-- 16. updated_at TRIGGERS (attached to every table that has updated_at)
-- =============================================================================
-- One plain statement per table (PostgreSQL 14+; Neon runs 14-18), no dynamic SQL.
CREATE OR REPLACE TRIGGER trg_agent_runs_updated_at BEFORE UPDATE ON agent_runs FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_agent_tool_calls_updated_at BEFORE UPDATE ON agent_tool_calls FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_ai_models_updated_at BEFORE UPDATE ON ai_models FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_api_credentials_updated_at BEFORE UPDATE ON api_credentials FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_api_providers_updated_at BEFORE UPDATE ON api_providers FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_conversations_updated_at BEFORE UPDATE ON conversations FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_github_connections_updated_at BEFORE UPDATE ON github_connections FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_github_repositories_updated_at BEFORE UPDATE ON github_repositories FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_messages_updated_at BEFORE UPDATE ON messages FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_oauth_accounts_updated_at BEFORE UPDATE ON oauth_accounts FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_project_files_updated_at BEFORE UPDATE ON project_files FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_project_tasks_updated_at BEFORE UPDATE ON project_tasks FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_projects_updated_at BEFORE UPDATE ON projects FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_subscription_plans_updated_at BEFORE UPDATE ON subscription_plans FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_system_settings_updated_at BEFORE UPDATE ON system_settings FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_usage_analytics_updated_at BEFORE UPDATE ON usage_analytics FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_user_model_preferences_updated_at BEFORE UPDATE ON user_model_preferences FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_user_profiles_updated_at BEFORE UPDATE ON user_profiles FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_user_settings_updated_at BEFORE UPDATE ON user_settings FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_user_subscriptions_updated_at BEFORE UPDATE ON user_subscriptions FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_users_updated_at BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_workspace_sessions_updated_at BEFORE UPDATE ON workspace_sessions FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- =============================================================================
-- 17. SEED DATA (reference data only — no fake statistics)
-- =============================================================================
INSERT INTO api_providers (slug, name, kind, default_base_url, docs_url, metadata) VALUES
  ('opencode',   'OpenCode Server',   'opencode',          NULL,                                                     'https://opencode.ai/docs/server/', jsonb_build_object('env', 'OPENCODE_BASE_URL')),
  ('openrouter', 'OpenRouter',        'openai_compatible', 'https://openrouter.ai/api/v1',                           'https://openrouter.ai/docs',        jsonb_build_object('env', 'OPENROUTER_API_KEY', 'stream_usage', true)),
  ('openai',     'OpenAI',            'openai_compatible', 'https://api.openai.com/v1',                              'https://platform.openai.com/docs',  jsonb_build_object('env', 'OPENAI_API_KEY', 'stream_usage', true)),
  ('anthropic',  'Anthropic Claude',  'anthropic',         'https://api.anthropic.com/v1',                           'https://docs.anthropic.com',        jsonb_build_object('env', 'ANTHROPIC_API_KEY')),
  ('google',     'Google Gemini',     'openai_compatible', 'https://generativelanguage.googleapis.com/v1beta/openai', 'https://ai.google.dev/gemini-api/docs/openai', jsonb_build_object('env', 'GOOGLE_AI_API_KEY')),
  ('deepseek',   'DeepSeek',          'openai_compatible', 'https://api.deepseek.com/v1',                            'https://api-docs.deepseek.com',     jsonb_build_object('env', 'DEEPSEEK_API_KEY', 'stream_usage', true)),
  ('qwen',       'Qwen (Alibaba DashScope)', 'openai_compatible', 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', 'https://www.alibabacloud.com/help/en/model-studio', jsonb_build_object('env', 'DASHSCOPE_API_KEY', 'stream_usage', true)),
  ('mistral',    'Mistral AI',        'openai_compatible', 'https://api.mistral.ai/v1',                              'https://docs.mistral.ai',           jsonb_build_object('env', 'MISTRAL_API_KEY')),
  ('groq',       'Groq (Meta Llama)', 'openai_compatible', 'https://api.groq.com/openai/v1',                         'https://console.groq.com/docs',     jsonb_build_object('env', 'GROQ_API_KEY')),
  ('together',   'Together AI (Llama & open models)', 'openai_compatible', 'https://api.together.xyz/v1',            'https://docs.together.ai',          jsonb_build_object('env', 'TOGETHER_API_KEY')),
  ('custom',     'Custom OpenAI-compatible Endpoint', 'openai_compatible', NULL,                                     NULL,                                jsonb_build_object('requires_base_url', true))
ON CONFLICT (slug) DO NOTHING;

INSERT INTO subscription_plans (code, name, description, price_cents, monthly_agent_runs, max_projects, max_upload_mb, features, sort_order) VALUES
  ('free', 'Free',  'Bring your own API keys. Ideal to explore DEPAI.', 0,    100,  5,    4,  jsonb_build_array('100 agent runs / month', '5 active projects', 'Multi-model chat & coding agent', 'ZIP import/export', 'GitHub OAuth & push'), 1),
  ('pro',  'Pro',   'For professional builders.',                       2000, 2000, 100,  4,  jsonb_build_array('2,000 agent runs / month', '100 active projects', 'Everything in Free'), 2),
  ('team', 'Team',  'For heavy usage.',                                 6000, NULL, NULL, 4,  jsonb_build_array('Unlimited agent runs', 'Unlimited projects', 'Everything in Pro'), 3)
ON CONFLICT (code) DO NOTHING;

INSERT INTO system_settings (key, value, description, is_public) VALUES
  ('app.version',            to_jsonb('3.0.0'::text), 'Application version', true),
  ('zip.max_upload_mb',      '4',       'Max ZIP upload size (Vercel function body limit is 4.5 MB)', true),
  ('zip.max_entries',        '5000',    'Max entries accepted in an uploaded ZIP', false),
  ('zip.max_extracted_mb',   '100',     'Max total uncompressed bytes extracted from one ZIP', false),
  ('agent.max_steps',        '40',      'Default maximum tool steps per agent run', false)
ON CONFLICT (key) DO NOTHING;

-- End of schema.sql
