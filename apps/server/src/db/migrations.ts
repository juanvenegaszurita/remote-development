export interface Migration {
  /** Strictly increasing, never reused. */
  id: number;
  name: string;
  sql: string;
}

const now = `(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`;

/**
 * Schema history. Append new migrations at the end; never edit one that has shipped.
 * SQL lives in code (not .sql files) so it travels with the compiled server.
 */
export const migrations: readonly Migration[] = [
  {
    id: 1,
    name: 'initial_schema',
    sql: `
      CREATE TABLE projects (
        id               TEXT PRIMARY KEY,
        slug             TEXT NOT NULL UNIQUE,
        name             TEXT NOT NULL,
        repo_url         TEXT NOT NULL,
        preview_branch   TEXT NOT NULL DEFAULT 'preview',
        coolify_app_uuid TEXT,
        workflow_mode    TEXT NOT NULL DEFAULT 'chat' CHECK (workflow_mode IN ('chat', 'spec')),
        status           TEXT NOT NULL DEFAULT 'creating'
                         CHECK (status IN ('creating', 'ready', 'error', 'archived')),
        created_at       TEXT NOT NULL DEFAULT ${now},
        updated_at       TEXT NOT NULL DEFAULT ${now},
        archived_at      TEXT
      );

      -- One GitHub token per project, encrypted by credentials/vault.ts (AES-256-GCM).
      CREATE TABLE credentials (
        id          TEXT PRIMARY KEY,
        project_id  TEXT NOT NULL UNIQUE REFERENCES projects(id) ON DELETE CASCADE,
        kind        TEXT NOT NULL DEFAULT 'github_token' CHECK (kind IN ('github_token')),
        ciphertext  BLOB NOT NULL,
        iv          BLOB NOT NULL,
        auth_tag    BLOB NOT NULL,
        key_version INTEGER NOT NULL DEFAULT 1,
        created_at  TEXT NOT NULL DEFAULT ${now},
        updated_at  TEXT NOT NULL DEFAULT ${now}
      );

      CREATE TABLE sessions (
        id                TEXT PRIMARY KEY,
        project_id        TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        claude_session_id TEXT,
        title             TEXT,
        status            TEXT NOT NULL DEFAULT 'idle' CHECK (status IN ('idle', 'running', 'error')),
        created_at        TEXT NOT NULL DEFAULT ${now},
        updated_at        TEXT NOT NULL DEFAULT ${now},
        last_turn_at      TEXT
      );
      CREATE INDEX sessions_project_idx ON sessions (project_id);

      CREATE TABLE messages (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        turn_id    TEXT,
        role       TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'tool', 'system')),
        content    TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT ${now}
      );
      CREATE INDEX messages_session_idx ON messages (session_id, id);

      CREATE TABLE workflow_runs (
        id           TEXT PRIMARY KEY,
        project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        session_id   TEXT REFERENCES sessions(id) ON DELETE SET NULL,
        feature_name TEXT NOT NULL,
        branch       TEXT,
        phase        TEXT NOT NULL,
        status       TEXT NOT NULL DEFAULT 'pending'
                     CHECK (status IN ('pending', 'running', 'awaiting_approval', 'approved', 'failed')),
        artifacts    TEXT NOT NULL DEFAULT '{}',
        created_at   TEXT NOT NULL DEFAULT ${now},
        updated_at   TEXT NOT NULL DEFAULT ${now}
      );
      CREATE INDEX workflow_runs_project_idx ON workflow_runs (project_id);

      CREATE TABLE publishes (
        id            TEXT PRIMARY KEY,
        project_id    TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        branch        TEXT NOT NULL,
        commit_sha    TEXT,
        message       TEXT NOT NULL,
        status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'pushed', 'failed')),
        error         TEXT,
        deploy_status TEXT CHECK (deploy_status IN ('building', 'running', 'failed')),
        created_at    TEXT NOT NULL DEFAULT ${now}
      );
      CREATE INDEX publishes_project_idx ON publishes (project_id, created_at);
    `,
  },
  {
    id: 2,
    name: 'project_status_detail',
    sql: `ALTER TABLE projects ADD COLUMN status_detail TEXT;`,
  },
  {
    id: 3,
    name: 'auth_sessions',
    // Login sessions of the PWA. Only a keyed hash of the cookie token is stored.
    sql: `
      CREATE TABLE auth_sessions (
        token_hash TEXT PRIMARY KEY,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        expires_at TEXT NOT NULL
      );
      CREATE INDEX auth_sessions_expires_idx ON auth_sessions (expires_at);
    `,
  },
  {
    id: 4,
    name: 'project_base_commit',
    // Last published commit (or the one bootstrap left): the diff and Discard start here.
    sql: `ALTER TABLE projects ADD COLUMN base_commit TEXT;`,
  },
  {
    id: 5,
    name: 'workflow_run_details',
    // Spec-Driven features: what was asked, where Spec Kit put it and how the last run went.
    // artifacts keeps {"passed": [phase ids], "phases": [the phases the run started with]}.
    sql: `
      ALTER TABLE workflow_runs ADD COLUMN description TEXT NOT NULL DEFAULT '';
      ALTER TABLE workflow_runs ADD COLUMN feature_dir TEXT;
      ALTER TABLE workflow_runs ADD COLUMN current_task TEXT;
      ALTER TABLE workflow_runs ADD COLUMN run_all INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE workflow_runs ADD COLUMN error TEXT;
    `,
  },
  {
    id: 6,
    name: 'push_notifications',
    // Web Push: the browsers that asked for notices, and the server's VAPID key pair
    // (the private key encrypted with MASTER_KEY, like the GitHub tokens).
    sql: `
      CREATE TABLE push_subscriptions (
        endpoint   TEXT PRIMARY KEY,
        p256dh     TEXT NOT NULL,
        auth       TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
      CREATE TABLE app_settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `,
  },
  {
    id: 7,
    name: 'workspace_repos',
    // Projects with several repos (F5). The principal repo stays in projects/credentials;
    // project_repos holds the others, cloned in <project folder>/<slug>/, each with its own
    // encrypted token (AAD "<project id>:<repo id>"). A removed repo keeps its row.
    sql: `
      ALTER TABLE projects ADD COLUMN repo_role TEXT NOT NULL DEFAULT 'other'
        CHECK (repo_role IN ('frontend', 'backend', 'other'));
      CREATE TABLE project_repos (
        id                TEXT PRIMARY KEY,
        project_id        TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        slug              TEXT NOT NULL,
        role              TEXT NOT NULL DEFAULT 'other' CHECK (role IN ('frontend', 'backend', 'other')),
        repo_url          TEXT NOT NULL,
        preview_branch    TEXT NOT NULL DEFAULT 'preview',
        coolify_app_uuid  TEXT,
        base_commit       TEXT,
        status            TEXT NOT NULL DEFAULT 'creating'
                            CHECK (status IN ('creating', 'ready', 'error', 'removed')),
        status_detail     TEXT,
        token_ciphertext  BLOB,
        token_iv          BLOB,
        token_auth_tag    BLOB,
        token_key_version INTEGER,
        created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        removed_at        TEXT
      );
      CREATE UNIQUE INDEX project_repos_slug_idx ON project_repos (project_id, slug)
        WHERE status != 'removed';
      CREATE INDEX project_repos_project_idx ON project_repos (project_id, created_at);
      -- NULL: the principal repo.
      ALTER TABLE publishes ADD COLUMN repo_id TEXT;
    `,
  },
  {
    id: 8,
    name: 'tool_images',
    // Images returned by tools (browser screenshots, F7-05); the message holds only their ids.
    sql: `
      CREATE TABLE tool_images (
        id         TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        media_type TEXT NOT NULL
                     CHECK (media_type IN ('image/png', 'image/jpeg', 'image/webp', 'image/gif')),
        data       BLOB NOT NULL,
        created_at TEXT NOT NULL DEFAULT ${now}
      );
      CREATE INDEX tool_images_session_idx ON tool_images (session_id);
    `,
  },
  {
    id: 9,
    name: 'agents',
    // Global agents (F10-01): every turn of every project gets them with --agents.
    sql: `
      CREATE TABLE agents (
        id          TEXT PRIMARY KEY,
        name        TEXT NOT NULL UNIQUE,
        description TEXT NOT NULL,
        prompt      TEXT NOT NULL,
        tools       TEXT,
        model       TEXT NOT NULL DEFAULT 'inherit'
                      CHECK (model IN ('inherit', 'sonnet', 'opus', 'haiku')),
        created_at  TEXT NOT NULL DEFAULT ${now},
        updated_at  TEXT NOT NULL DEFAULT ${now}
      );
    `,
  },
  {
    id: 10,
    name: 'orchestrations',
    // Orchestrations of global agents as Mermaid flowcharts, and their runs (F10-02).
    sql: `
      CREATE TABLE orchestrations (
        id          TEXT PRIMARY KEY,
        name        TEXT NOT NULL UNIQUE,
        description TEXT NOT NULL DEFAULT '',
        source      TEXT NOT NULL,
        created_at  TEXT NOT NULL DEFAULT ${now},
        updated_at  TEXT NOT NULL DEFAULT ${now}
      );

      CREATE TABLE orchestration_runs (
        id               TEXT PRIMARY KEY,
        orchestration_id TEXT REFERENCES orchestrations(id) ON DELETE SET NULL,
        project_id       TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        session_id       TEXT REFERENCES sessions(id) ON DELETE SET NULL,
        name             TEXT NOT NULL,
        source           TEXT NOT NULL,
        task             TEXT NOT NULL,
        status           TEXT NOT NULL
                           CHECK (status IN ('running', 'completed', 'failed', 'stopped')),
        steps            TEXT NOT NULL,
        error            TEXT,
        created_at       TEXT NOT NULL DEFAULT ${now},
        updated_at       TEXT NOT NULL DEFAULT ${now}
      );
      CREATE INDEX orchestration_runs_project_idx ON orchestration_runs (project_id, created_at);
    `,
  },
  {
    id: 11,
    name: 'users',
    // Several people (F11-01). Google accounts are invited by email; 'owner' is the user of
    // APP_PASSWORD (and of a Cloudflare-only pod). Every login session now has a user; the
    // ones made before are the password's.
    sql: `
      CREATE TABLE users (
        id            TEXT PRIMARY KEY,
        email         TEXT UNIQUE COLLATE NOCASE,
        name          TEXT NOT NULL DEFAULT '',
        role          TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
        google_sub    TEXT UNIQUE,
        created_at    TEXT NOT NULL DEFAULT ${now},
        last_login_at TEXT
      );
      INSERT INTO users (id, name, role) VALUES ('owner', 'Acceso con contraseña', 'admin');

      CREATE TABLE auth_sessions_new (
        token_hash TEXT PRIMARY KEY,
        user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        method     TEXT NOT NULL CHECK (method IN ('password', 'google')),
        created_at TEXT NOT NULL DEFAULT ${now},
        expires_at TEXT NOT NULL
      );
      INSERT INTO auth_sessions_new (token_hash, user_id, method, created_at, expires_at)
        SELECT token_hash, 'owner', 'password', created_at, expires_at FROM auth_sessions;
      DROP TABLE auth_sessions;
      ALTER TABLE auth_sessions_new RENAME TO auth_sessions;
      CREATE INDEX auth_sessions_expires_idx ON auth_sessions (expires_at);
      CREATE INDEX auth_sessions_user_idx ON auth_sessions (user_id);
    `,
  },
  {
    id: 12,
    name: 'project_access',
    // Projects per person (F11-02): an owner, and the people it was shared with. Projects
    // made before belong to the owner of the password; a removed owner leaves the project to
    // the admins. Push subscriptions belong to whoever turned notices on.
    sql: `
      ALTER TABLE projects ADD COLUMN owner_id TEXT REFERENCES users(id) ON DELETE SET NULL;
      UPDATE projects SET owner_id = 'owner';
      CREATE INDEX projects_owner_idx ON projects (owner_id);

      CREATE TABLE project_members (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL DEFAULT ${now},
        PRIMARY KEY (project_id, user_id)
      );
      CREATE INDEX project_members_user_idx ON project_members (user_id);

      ALTER TABLE push_subscriptions ADD COLUMN user_id TEXT REFERENCES users(id) ON DELETE CASCADE;
      UPDATE push_subscriptions SET user_id = 'owner';
    `,
  },
  {
    id: 13,
    name: 'email_login',
    // Login with a code sent by email instead of Google (F11-03). Google sessions end;
    // users.google_sub stays unused (a UNIQUE column cannot be dropped in SQLite).
    // login_codes keeps one pending code per email, only as a keyed hash.
    sql: `
      CREATE TABLE auth_sessions_new (
        token_hash TEXT PRIMARY KEY,
        user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        method     TEXT NOT NULL CHECK (method IN ('password', 'email')),
        created_at TEXT NOT NULL DEFAULT ${now},
        expires_at TEXT NOT NULL
      );
      INSERT INTO auth_sessions_new (token_hash, user_id, method, created_at, expires_at)
        SELECT token_hash, user_id, method, created_at, expires_at FROM auth_sessions
        WHERE method = 'password';
      DROP TABLE auth_sessions;
      ALTER TABLE auth_sessions_new RENAME TO auth_sessions;
      CREATE INDEX auth_sessions_expires_idx ON auth_sessions (expires_at);
      CREATE INDEX auth_sessions_user_idx ON auth_sessions (user_id);

      CREATE TABLE login_codes (
        email      TEXT PRIMARY KEY COLLATE NOCASE,
        code_hash  TEXT NOT NULL,
        attempts   INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT ${now},
        expires_at TEXT NOT NULL
      );
    `,
  },
  {
    id: 14,
    name: 'connectors',
    // Each person's MCP connectors (F12). The whole input (with its secrets) is encrypted
    // by credentials/vault.ts with AAD "connector:<id>"; summary is what the list shows.
    sql: `
      CREATE TABLE connectors (
        id          TEXT PRIMARY KEY,
        user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name        TEXT NOT NULL,
        template    TEXT NOT NULL CHECK (template IN ('jira', 'gmail', 'http', 'command')),
        summary     TEXT NOT NULL,
        enabled     INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
        ciphertext  BLOB NOT NULL,
        iv          BLOB NOT NULL,
        auth_tag    BLOB NOT NULL,
        key_version INTEGER NOT NULL DEFAULT 1,
        created_at  TEXT NOT NULL DEFAULT ${now},
        UNIQUE (user_id, name)
      );
    `,
  },
  {
    id: 15,
    name: 'github_tokens',
    // Each person's saved GitHub tokens (F16), encrypted with AAD "github_token:<id>". A repo
    // keeps its own copy; github_token_id says which saved token it came from, to renew it.
    sql: `
      CREATE TABLE github_tokens (
        id          TEXT PRIMARY KEY,
        user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name        TEXT NOT NULL COLLATE NOCASE,
        login       TEXT NOT NULL,
        expires_at  TEXT,
        ciphertext  BLOB NOT NULL,
        iv          BLOB NOT NULL,
        auth_tag    BLOB NOT NULL,
        key_version INTEGER NOT NULL DEFAULT 1,
        created_at  TEXT NOT NULL DEFAULT ${now},
        UNIQUE (user_id, name)
      );
      ALTER TABLE credentials
        ADD COLUMN github_token_id TEXT REFERENCES github_tokens(id) ON DELETE SET NULL;
      ALTER TABLE project_repos
        ADD COLUMN github_token_id TEXT REFERENCES github_tokens(id) ON DELETE SET NULL;
      CREATE INDEX credentials_github_token_idx ON credentials (github_token_id);
      CREATE INDEX project_repos_github_token_idx ON project_repos (github_token_id);
    `,
  },
  {
    id: 16,
    name: 'principal_folder',
    // Folder of the project's first repo inside the project folder (F18). NULL: the project
    // has one repo and that repo is the project folder itself.
    sql: `
      ALTER TABLE projects ADD COLUMN principal_folder TEXT;
    `,
  },
  {
    id: 17,
    name: 'deploy_trigger',
    // Who tells Coolify to deploy after a Publish (F20): 'webhook' (GitHub's, the usual) or
    // 'api' (DevPod, for apps whose repo Coolify reads with a deploy key: no GitHub webhook).
    sql: `
      ALTER TABLE projects ADD COLUMN deploy_trigger TEXT NOT NULL DEFAULT 'webhook'
        CHECK (deploy_trigger IN ('webhook', 'api'));
      ALTER TABLE project_repos ADD COLUMN deploy_trigger TEXT NOT NULL DEFAULT 'webhook'
        CHECK (deploy_trigger IN ('webhook', 'api'));
    `,
  },
  {
    id: 18,
    name: 'session_provider',
    // The AI provider a conversation runs on (F22). Existing conversations are Claude's.
    // `claude_session_id` keeps its name: it holds the provider's own session id.
    sql: `
      ALTER TABLE sessions ADD COLUMN provider TEXT NOT NULL DEFAULT 'claude'
        CHECK (provider IN ('claude', 'cursor'));
    `,
  },
  {
    id: 19,
    name: 'deploy_pins',
    // Repos whose Coolify app is pinned to an earlier published commit (F30 rollback). One row
    // per repo ('main' is the principal); a Publish or choosing the newest publish removes it.
    sql: `
      CREATE TABLE deploy_pins (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        repo_id    TEXT NOT NULL,
        commit_sha TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        PRIMARY KEY (project_id, repo_id)
      );
    `,
  },
  {
    id: 20,
    name: 'project_databases',
    // The PostgreSQL a project can browse from the PWA (F32). One per project. The password is
    // encrypted with the vault (AAD `database:<project id>`); the rest is not secret.
    sql: `
      CREATE TABLE project_databases (
        project_id        TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        host              TEXT NOT NULL,
        port              INTEGER NOT NULL DEFAULT 5432,
        database          TEXT NOT NULL,
        username          TEXT NOT NULL,
        ssl               TEXT NOT NULL DEFAULT 'disable' CHECK (ssl IN ('disable', 'require')),
        password_ciphertext BLOB,
        password_iv       BLOB,
        password_auth_tag BLOB,
        password_key_version INTEGER,
        updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
    `,
  },
  {
    id: 21,
    name: 'project_databases_read_only',
    // The panel reads only, unless an admin turns this off (F33).
    sql: `
      ALTER TABLE project_databases
        ADD COLUMN read_only INTEGER NOT NULL DEFAULT 1 CHECK (read_only IN (0, 1));
    `,
  },
  {
    id: 22,
    name: 'project_ai_context',
    // What the AIs should know about a project, in every conversation (F39). Kept here and
    // written to the files each AI reads; '' is none.
    sql: `
      ALTER TABLE projects ADD COLUMN ai_context TEXT NOT NULL DEFAULT '';
      ALTER TABLE projects ADD COLUMN ai_context_updated_at TEXT;
    `,
  },
];
