import { mkdir } from 'node:fs/promises';
import { TurnQueue } from './agent/queue.js';
import { createRunner } from './agent/runner.js';
import { createSessionService } from './agent/sessions.js';
import { buildApp } from './app.js';
import { createAuth } from './auth/index.js';
import { createCloudflareAccess } from './auth/cloudflare.js';
import { createPasswordAuth } from './auth/password.js';
import { loadConfig } from './config.js';
import { createGitHubClient } from './credentials/github.js';
import { Vault } from './credentials/vault.js';
import { openDatabase } from './db/index.js';
import { bootstrapProject } from './projects/bootstrap.js';
import { createProjectPaths } from './projects/paths.js';
import { createProjectService } from './projects/service.js';

const config = loadConfig();
await mkdir(config.projectsRoot, { recursive: true });

const db = openDatabase(config.databasePath);
const paths = createProjectPaths(config.projectsRoot);
const { password, cloudflare } = config.access;
const auth = createAuth({
  password:
    password === undefined
      ? undefined
      : createPasswordAuth({ db, password, masterKey: config.masterKey }),
  cloudflare: cloudflare === undefined ? undefined : createCloudflareAccess(cloudflare),
});
const app = buildApp({
  logger: true,
  auth,
  webDist: config.webDist,
  sessions: createSessionService({ db, paths, runner: createRunner(), queue: new TurnQueue() }),
  projects: createProjectService({
    db,
    vault: new Vault(config.masterKey),
    paths,
    github: createGitHubClient(),
    bootstrap: (input) => bootstrapProject(input),
    author: config.gitAuthor,
    onBootstrapError: (projectId, error) =>
      app.log.error({ projectId, err: error }, 'project bootstrap failed'),
  }),
});

await app.listen({ port: config.port, host: config.host });
app.log.info({ access: auth.modes }, 'access layers on');

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    void app.close().then(() => {
      db.close();
      process.exit(0);
    });
  });
}
