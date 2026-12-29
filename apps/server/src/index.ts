import { dirname, join } from 'node:path';
import { createHmac } from 'node:crypto';
import {
  MAIN_REPO_ID,
  PROVIDER_LABELS,
  type DeployPlanInput,
  type ProviderStatus,
} from '@devpod/shared';
import { mkdir } from 'node:fs/promises';
import { TurnQueue } from './agent/queue.js';
import { createRunner } from './agent/runner.js';
import { createCursorRunner } from './agent/cursorRunner.js';
import { createClaudeAuth } from './claude/auth.js';
import { checkCursorKey, createCursorAuth, createCursorInstalledCheck } from './cursor/auth.js';
import { createClaudeLogin, defaultLoginCommand, ptyHelperPath } from './claude/login.js';
import { createCursorLogin } from './cursor/login.js';
import { createGithubTokens } from './credentials/tokens.js';
import { createConnectorStore } from './connectors/store.js';
import { probeMcpServer } from './connectors/probe.js';
import { createDevTools } from './devtools/turn.js';
import { createSessionService, type SessionService } from './agent/sessions.js';
import { createClaudeAsker, createCommitMessageSuggester } from './agent/suggest.js';
import { buildApp } from './app.js';
import { createAuth } from './auth/index.js';
import { createCloudflareAccess } from './auth/cloudflare.js';
import { createPasswordAuth, createSessionStore } from './auth/password.js';
import { createEmailLogin, createResendMailer } from './auth/emailCode.js';
import { createUserStore } from './auth/users.js';
import { createProjectAccess } from './auth/access.js';
import { loadConfig } from './config.js';
import { createGitHubClient } from './credentials/github.js';
import { createCoolifyConnection } from './coolify/connection.js';
import { createCoolifyClient } from './deploy/coolify.js';
import { createCoolifyAdmin } from './deploy/coolifyAdmin.js';
import { createDeployProposer } from './deploy/proposal.js';
import { createProvisioner, ProvisionError } from './deploy/provision.js';
import { createDatabaseService } from './database/service.js';
import { createRollback } from './deploy/rollback.js';
import { createProjectContext } from './projects/context.js';
import { loadVersions } from './version.js';
import { createPublishDeployer } from './deploy/trigger.js';
import { createDeployService, DeployError } from './deploy/status.js';
import { resolveAskpass } from './git/askpass.js';
import { Vault } from './credentials/vault.js';
import { openDatabase } from './db/index.js';
import { bootstrapProject } from './projects/bootstrap.js';
import { createProjectChanges } from './projects/changes.js';
import { createAgentStore } from './agents/store.js';
import { createOrchestrationEngine } from './orchestrations/engine.js';
import { createProjectFiles } from './projects/files.js';
import { createProjectPaths } from './projects/paths.js';
import { createProjectService } from './projects/service.js';
import { removeClaudeHistory } from './projects/cleanup.js';
import { createRepoStore } from './projects/repos.js';
import { createRepoService } from './projects/repoService.js';
import { createWorkflowEngine } from './workflows/engine.js';
import { createGraphRebuilder } from './graphify/rebuild.js';
import { createPushService } from './push/service.js';
import { turnNotice } from './push/notices.js';
import { createUsageStore } from './status/usage.js';

const config = loadConfig();
await mkdir(config.projectsRoot, { recursive: true });

const db = openDatabase(config.databasePath);
const paths = createProjectPaths(config.projectsRoot);
const { password, cloudflare, email } = config.access;
const users = createUserStore(db, config.adminEmails);
const auth = createAuth({
  users,
  email:
    email === undefined
      ? undefined
      : {
          login: createEmailLogin({
            db,
            users,
            mailer: createResendMailer(email),
            key: createHmac('sha256', config.masterKey).update('devpod-login-code\0').digest(),
            onError: (error) => app.log.error({ err: error }, 'login code email failed'),
          }),
          sessions: createSessionStore({
            db,
            method: 'email',
            key: createHmac('sha256', config.masterKey).update('devpod-auth-email\0').digest(),
          }),
        },
  password:
    password === undefined
      ? undefined
      : createPasswordAuth({ db, password, masterKey: config.masterKey }),
  cloudflare: cloudflare === undefined ? undefined : createCloudflareAccess(cloudflare),
});
const access = createProjectAccess(db);
const queue = new TurnQueue();
const vault = new Vault(config.masterKey);
// The Coolify connection: the token saved from the app (it can create things) wins over the
// read-only COOLIFY_API_* variables (F20).
const coolifyConnection = createCoolifyConnection({
  db,
  vault,
  environment: config.coolify,
});
const repoStore = createRepoStore(db, vault);
/** A client that can create things: only with the connection saved from the app. */
const writeAdmin = () => {
  const credentials = coolifyConnection.current();
  return credentials?.source === 'saved'
    ? createCoolifyAdmin({ baseUrl: credentials.baseUrl, token: credentials.token })
    : null;
};
const deploy = createDeployService({
  db,
  coolify: () => {
    const credentials = coolifyConnection.current();
    return credentials === undefined || credentials === null
      ? undefined
      : createCoolifyClient({ baseUrl: credentials.baseUrl, token: credentials.token });
  },
  onStatus: (projectId, status) =>
    sessions.broadcast(projectId, { type: 'deploy_status', deploy: status }),
  onError: (error, projectId) => app.log.error({ projectId, err: error }, 'deploy watch failed'),
});
const database = createDatabaseService({
  db,
  vault,
  // Writes to a project's database are logged without their text, which can carry secrets.
  onWrite: (event) => app.log.info(event, 'database statement that changes data'),
});
const rollback = createRollback({
  db,
  store: repoStore,
  admin: writeAdmin,
  watch: (projectId, commit, repo) => deploy.watch(projectId, commit, repo),
});
const publishDeployer = createPublishDeployer({
  store: repoStore,
  admin: writeAdmin,
  watch: (projectId, commit, repo) => deploy.watch(projectId, commit, repo),
  pins: rollback,
  onError: (error, projectId) => app.log.error({ projectId, err: error }, 'coolify deploy failed'),
});
const changes = createProjectChanges({
  db,
  paths,
  queue,
  vault,
  author: config.gitAuthor,
  suggest: createCommitMessageSuggester(),
  onChanged: (projectId, diff) => sessions.broadcast(projectId, { type: 'diff_updated', diff }),
  // Coolify deploys the preview branch on GitHub's webhook: follow that deploy.
  onPublished: publishDeployer,
  rebuildGraph: createGraphRebuilder(),
  onError: (error, context) => app.log.error({ err: error, context }, 'changes job failed'),
  // Traer de GitHub: Claude merges in a conversation of its own (sessions is set below).
  startTurn: (projectId, title, prompt, afterTurn, provider) => {
    const session = sessions.create(projectId, title, provider);
    const sent = sessions.send(session.id, prompt, { afterTurn: () => afterTurn() });
    sent.done.catch((error: unknown) => app.log.error({ err: error }, 'merge turn failed'));
    return session.id;
  },
});
const push = createPushService({
  db,
  vault,
  subject: config.pushSubject,
  onError: (error) => app.log.warn({ err: error }, 'push notification failed'),
});
const projectName = db.prepare<[string], { name: string }>(
  'SELECT name FROM projects WHERE id = ?',
);
const agents = createAgentStore(db);
const connectors = createConnectorStore(db, vault);
/** Connector files of a turn or a probe: under /workspace/data, which Claude's Bash cannot read. */
const privateDir = join(dirname(config.databasePath), 'tmp');
const usage = createUsageStore(db);
// The token of the subscription: the one saved by a sign-in from the app wins over the
// CLAUDE_CODE_OAUTH_TOKEN variable (F19). Both runners read process.env at each turn.
const claudeAuth = createClaudeAuth({
  db,
  vault,
  env: process.env,
  environmentExpiresAt: config.claudeTokenExpiresAt,
});
claudeAuth.load();
// Cursor, the second provider (F22): its own key, saved from the app or from CURSOR_API_KEY.
const cursorCommand = process.env['CURSOR_AGENT_BIN'] || 'cursor-agent';
const cursorAuth = createCursorAuth({ db, vault, env: process.env });
cursorAuth.load();
const cursorInstalled = createCursorInstalledCheck(cursorCommand);
const cursorHome = process.env['HOME'] ?? '/home/dev';
// Signing in with the account, without a key (F23): `cursor-agent login` in a terminal.
const cursorLogin = createCursorLogin({
  command: ['python3', await ptyHelperPath(), cursorCommand, 'login'],
  logoutCommand: [cursorCommand, 'logout'],
  home: cursorHome,
  installed: cursorInstalled,
  onSignedIn: () => cursorAuth.markSignedIn(),
  onSignedOut: () => cursorAuth.markSignedOut(),
  onError: (error) => app.log.error({ err: error }, 'cursor sign-in failed'),
});
const cursorRunner = createCursorRunner({
  command: [cursorCommand],
  // Cursor has no sandbox of its own: it runs inside bubblewrap. Off only for development.
  ...(process.env['DEVPOD_CURSOR_SANDBOX'] === 'off'
    ? {}
    : { sandbox: { home: process.env['HOME'] ?? '/home/dev' } }),
  ...(process.env['CURSOR_MODEL'] ? { model: process.env['CURSOR_MODEL'] } : {}),
});
/** What each provider can do right now, for the status screen and the conversation picker. */
const providerStatuses = (): ProviderStatus[] => [
  {
    id: 'claude',
    label: PROVIDER_LABELS.claude,
    installed: true,
    configured: claudeAuth.info().source !== 'none',
  },
  {
    id: 'cursor',
    label: PROVIDER_LABELS.cursor,
    installed: cursorInstalled(),
    configured: cursorAuth.configured(),
  },
];
const claudeLogin = createClaudeLogin({
  command: await defaultLoginCommand(),
  onToken: (token) => claudeAuth.save(token),
  onError: (error) => app.log.error({ err: error }, 'claude sign-in failed'),
});
// What the AIs should know about each project (F39), written to the files they read.
const projectContext = createProjectContext({
  db,
  paths,
  ask: createClaudeAsker({ timeoutMs: 180_000 }),
  onError: (error, context) => app.log.warn({ err: error }, context),
});
const sessions: SessionService = createSessionService({
  db,
  paths,
  // Before every turn the files with the project's context are made sure to be there (F39).
  prepareProject: (projectId) => projectContext.ensure(projectId),
  // Every turn gets the global agents: Claude can delegate to them (F10-01).
  agents: () => agents.definitions(),
  // The chat turns get the enabled connectors of whoever sent the message (F12).
  connectors: (userId, dir) => connectors.forTurn(userId, users.get(userId)?.role === 'admin', dir),
  cursorRunner,
  runner: createRunner({
    privateDir,
    onRateLimit: (event) => {
      try {
        usage.record(event);
      } catch (error) {
        // Only a number on the screen: the turn goes on.
        app.log.warn({ err: error }, 'usage not saved');
      }
    },
    ...(config.devTools ? { devTools: createDevTools(config.devTools) } : {}),
  }),
  queue,
  // After each turn, every open chat of the project gets the new diff.
  afterTurn: async (projectId) => {
    sessions.broadcast(projectId, {
      type: 'diff_updated',
      diff: await changes.refreshInSlot(projectId),
    });
  },
  // Phone in the pocket: a notice when Claude finishes (the service worker skips it if the
  // app is open and visible).
  onTurnFinished: (projectId, _sessionId, outcome) => {
    const name = projectName.get(projectId)?.name ?? 'Proyecto';
    void push
      .notify(turnNotice(projectId, name, outcome.status), access.usersWithAccess(projectId))
      .catch((error: unknown) => app.log.warn({ err: error }, 'push notification failed'));
  },
  onError: (error, context) => app.log.error({ err: error, context }, 'session hook failed'),
});
const workflows = createWorkflowEngine({
  db,
  paths,
  sessions,
  author: config.gitAuthor,
  onUpdate: (projectId, workflow) =>
    sessions.broadcast(projectId, { type: 'workflow_updated', workflow }),
  onError: (error, context) => app.log.error({ err: error, context }, 'workflow hook failed'),
});
const github = createGitHubClient();
const githubTokens = createGithubTokens({ db, vault, github });
const workspaceDeps = {
  db,
  vault,
  paths,
  author: config.gitAuthor,
  onError: (error: unknown, context: string) =>
    app.log.error({ err: error, context }, 'workspace job failed'),
};
/** A repo's Coolify app changed (or the repo left): the open screens see its new status. */
function appChanged(projectId: string, repoId: string): void {
  deploy.forget(projectId, repoId);
  deploy.get(projectId, repoId).then(
    (status) => sessions.broadcast(projectId, { type: 'deploy_status', deploy: status }),
    (error: unknown) => {
      // A removed repo has no status any more.
      if (!(error instanceof DeployError)) {
        app.log.error({ projectId, err: error }, 'deploy status failed');
      }
    },
  );
}
const repos = createRepoService({
  ...workspaceDeps,
  github,
  tokens: githubTokens,
  queue,
  onAppChanged: (projectId, repoId) => appChanged(projectId, repoId),
});
const orchestrations = createOrchestrationEngine({
  db,
  sessions,
  agents,
  onError: (error, context) => app.log.error({ err: error, context }, 'orchestration failed'),
});
const deployProposer = createDeployProposer(createClaudeAsker({ timeoutMs: 180_000 }));
const provisioner = createProvisioner({
  admin: writeAdmin,
  github,
  store: repoStore,
  onChanged: (projectId, repoId) => appChanged(projectId, repoId),
});
const app = buildApp({
  trustProxyHops: config.trustProxyHops,
  logger: true,
  auth,
  access,
  webDist: config.webDist,
  versions: loadVersions({ webDist: config.webDist }),
  sessions,
  changes,
  files: createProjectFiles({
    db,
    paths,
    queue,
    // A saved file is a change like any other: every open chat of the project gets the new diff.
    onWritten: (projectId) => {
      void changes
        .refreshInSlot(projectId)
        .then((diff) => sessions.broadcast(projectId, { type: 'diff_updated', diff }))
        .catch((error: unknown) => app.log.warn({ err: error }, 'diff not refreshed after save'));
    },
  }),
  agents,
  orchestrations,
  connectors: {
    store: connectors,
    privateDir,
    probeEnv: {
      PATH: process.env['PATH'],
      HOME: process.env['HOME'],
      LANG: process.env['LANG'] ?? 'C.UTF-8',
      TZ: process.env['TZ'],
    },
    probe: (server, env, check) => probeMcpServer(server, { env, ...(check ? { check } : {}) }),
  },
  githubTokens,
  deploy,
  rollback,
  database,
  context: projectContext,
  workflows,
  push,
  status: {
    claudeTokenExpiresAt: () => claudeAuth.info().expiresAt,
    claudeTokenSource: () => claudeAuth.info().source,
    usage: () => usage.get(),
    providers: providerStatuses,
  },
  claude: { login: claudeLogin, auth: claudeAuth },
  cursor: {
    auth: cursorAuth,
    login: cursorLogin,
    installed: cursorInstalled,
    check: (key) => checkCursorKey(cursorCommand, key),
  },
  coolify: {
    connection: coolifyConnection,
    makeAdmin: (baseUrl, token) => createCoolifyAdmin({ baseUrl, token }),
    admin: writeAdmin,
    propose: async (projectId, repoId, help) => {
      const project = db
        .prepare<[string], { slug: string }>(
          "SELECT slug FROM projects WHERE id = ? AND status = 'ready'",
        )
        .get(projectId);
      const repo = repoStore.get(projectId, repoId);
      if (!project || !repo) throw new ProvisionError('repo_missing', 'repo not found');
      return deployProposer(await paths.resolveInProject(project.slug, repo.path), help);
    },
    provision: (projectId, plan) => provisioner(projectId, plan as DeployPlanInput),
  },
  repos,
  projects: createProjectService({
    db,
    vault,
    paths,
    github,
    tokens: githubTokens,
    workspace: repos.workspace,
    bootstrap: (input) => bootstrapProject(input),
    author: config.gitAuthor,
    queue,
    onArchived: (projectId) => sessions.broadcast(projectId, { type: 'project_archived' }),
    onPurge: async (info) => {
      for (const repoId of info.repoIds) deploy.forget(info.projectId, repoId);
      const home = process.env['HOME'];
      if (home) {
        await removeClaudeHistory({
          home,
          projectDir: paths.projectDir(info.slug),
          sessionIds: info.claudeSessionIds,
        });
      }
    },
    onCleanupError: (projectId, error) =>
      app.log.error({ projectId, err: error }, 'project cleanup failed'),
    onUpdated: (before, after) => {
      if (before.coolifyAppUuid !== after.coolifyAppUuid) appChanged(after.id, MAIN_REPO_ID);
    },
    onBootstrapError: (projectId, error) =>
      app.log.error({ projectId, err: error }, 'project bootstrap failed'),
  }),
});

// Projects still in the layout of before F18 (extra repos inside the first one), or with a move a
// restart cut short: converted in each project's queue slot, ahead of any turn.
for (const projectId of repos.workspace.layoutCandidates()) {
  void queue
    .enqueue(projectId, () => repos.workspace.resume(projectId))
    .promise.catch((error: unknown) =>
      app.log.error({ projectId, err: error }, 'project layout conversion failed'),
    );
}

await app.listen({ port: config.port, host: config.host });
app.log.info({ access: auth.modes }, 'access layers on');
const askpass = await resolveAskpass();
if (!askpass.trusted) {
  // Fine in development; in the image it means the root-owned script is missing.
  app.log.warn(
    { askpass: askpass.path },
    'GIT_ASKPASS is not the root-owned system script: tokens are less protected',
  );
}

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    deploy.close();
    void app.close().then(() => {
      db.close();
      process.exit(0);
    });
  });
}
