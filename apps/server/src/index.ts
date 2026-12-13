import { mkdir } from 'node:fs/promises';
import { TurnQueue } from './agent/queue.js';
import { createRunner } from './agent/runner.js';
import { createSessionService } from './agent/sessions.js';
import { buildApp } from './app.js';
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
const app = buildApp({
  logger: true,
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

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    void app.close().then(() => {
      db.close();
      process.exit(0);
    });
  });
}
