import {
  DEFAULT_DOCKER_COMPOSE,
  DEFAULT_DOCKERFILE,
  deployPlanSchema,
  type DeployPlanInput,
  type ProvisionResult,
} from '@devpod/shared';
import { parseGitHubRepoUrl, type GitHubDeployKeyClient } from '../credentials/github.js';
import type { RepoStore } from '../projects/repos.js';
import { firstHttpUrl } from './coolify.js';
import type { CoolifyAdmin } from './coolifyAdmin.js';
import { generateDeployKey, type DeployKey } from './deployKey.js';

export type ProvisionErrorCode =
  'no_connection' | 'repo_missing' | 'repo_not_ready' | 'already_has_app' | 'in_progress';

export class ProvisionError extends Error {
  override name = 'ProvisionError';
  constructor(
    readonly code: ProvisionErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface ProvisionDeps {
  /** The client of the saved Coolify connection, or null when there is none. */
  admin: () => CoolifyAdmin | null;
  github: GitHubDeployKeyClient;
  store: RepoStore;
  generateKey?: (comment: string) => Promise<DeployKey>;
  /** After the repo got its app: the deploy status and the project list refresh. */
  onChanged?: (projectId: string, repoId: string) => void;
}

const message = (error: unknown): string =>
  error instanceof Error ? error.message : 'error desconocido';

/**
 * Creates in Coolify everything a repo needs to be deployed (F20): its project and environment,
 * the databases, the app (reading the repo through a GitHub App of Coolify or a deploy key made
 * here), its variables and the first deploy. It only creates: nothing existing is edited or
 * deleted, and if a step fails what came before stays, reported step by step.
 */
export function createProvisioner(deps: ProvisionDeps) {
  const running = new Set<string>();
  const generateKey = deps.generateKey ?? generateDeployKey;

  return async function provision(
    projectId: string,
    rawPlan: DeployPlanInput,
  ): Promise<ProvisionResult> {
    const plan = deployPlanSchema.parse(rawPlan);
    const admin = deps.admin();
    if (!admin) throw new ProvisionError('no_connection', 'no saved Coolify connection');
    const repo = deps.store.get(projectId, plan.repoId);
    if (!repo) throw new ProvisionError('repo_missing', 'repo not found');
    if (repo.status !== 'ready') throw new ProvisionError('repo_not_ready', 'repo not ready');
    if (repo.coolifyAppUuid !== null) {
      throw new ProvisionError('already_has_app', 'the repo already has a Coolify app');
    }
    const lock = `${projectId}:${repo.id}`;
    if (running.has(lock)) throw new ProvisionError('in_progress', 'already being created');
    running.add(lock);

    const steps: ProvisionResult['steps'] = [];
    const done = (step: string, detail: string) => steps.push({ step, status: 'done', detail });
    const failed = (step: string, error: unknown) =>
      steps.push({ step, status: 'failed', detail: message(error) });
    const result = (
      appUuid: string | null,
      url: string | null,
      deployStarted: boolean,
    ): ProvisionResult => ({
      ok: !steps.some((s) => s.status === 'failed'),
      appUuid,
      url,
      deployStarted,
      steps,
    });

    let githubKeyId: number | null = null;
    const githubRepo = parseGitHubRepoUrl(repo.repoUrl);
    const githubToken = (): string => deps.store.token(projectId, repo.id);

    try {
      // 1-2. Where it goes in Coolify.
      let projectUuid: string;
      try {
        if ('uuid' in plan.project) {
          projectUuid = plan.project.uuid;
          done('Proyecto de Coolify', 'Se usa el que elegiste.');
        } else {
          projectUuid = await admin.createProject(plan.project.name);
          done('Proyecto de Coolify', `Creado: ${plan.project.name}.`);
        }
        const existing = await admin.environments(projectUuid);
        if (existing.includes(plan.environment)) {
          done('Entorno', `Ya existe: ${plan.environment}.`);
        } else {
          await admin.createEnvironment(projectUuid, plan.environment);
          done('Entorno', `Creado: ${plan.environment}.`);
        }
      } catch (error) {
        failed('Proyecto y entorno', error);
        return result(null, null, false);
      }

      // 3. Databases first: the app gets their URLs as variables.
      const fromDatabases: { key: string; value: string }[] = [];
      for (const database of plan.databases) {
        const step = `Base de datos ${database.name}`;
        try {
          const uuid = await admin.createDatabase(database.type, {
            projectUuid,
            serverUuid: plan.serverUuid,
            environment: plan.environment,
            name: database.name,
          });
          await admin.startDatabase(uuid);
          if (database.envKey) {
            const url = await admin.databaseUrl(uuid);
            if (url) {
              fromDatabases.push({ key: database.envKey, value: url });
              done(step, `${database.type} creada e iniciada; su URL va en ${database.envKey}.`);
            } else {
              steps.push({
                step,
                status: 'failed',
                detail: `${database.type} creada e iniciada, pero Coolify no mostró su URL (el token necesita el permiso read:sensitive). Cópiala a ${database.envKey} en Coolify.`,
              });
            }
          } else {
            done(step, `${database.type} creada e iniciada.`);
          }
        } catch (error) {
          failed(step, error);
          return result(null, null, false);
        }
      }

      // 4-5. The app, and how Coolify reads the private repo.
      let appUuid: string;
      try {
        let sourceUuid: string;
        let kind: 'private-github-app' | 'private-deploy-key';
        let gitRepository: string;
        if (plan.source.kind === 'github_app') {
          sourceUuid = plan.source.githubAppUuid;
          kind = 'private-github-app';
          gitRepository = `${githubRepo.owner}/${githubRepo.name}`;
          done('Acceso al repo', 'Coolify lo lee con su GitHub App.');
        } else {
          const key = await generateKey(`devpod-${githubRepo.name}`);
          githubKeyId = (
            await deps.github.addDeployKey(githubToken(), githubRepo, {
              title: `DevPod · Coolify (${plan.name})`,
              publicKey: key.publicKey,
            })
          ).id;
          sourceUuid = await admin.createPrivateKey(`devpod-${githubRepo.name}`, key.privateKey);
          kind = 'private-deploy-key';
          gitRepository = `git@github.com:${githubRepo.owner}/${githubRepo.name}.git`;
          done(
            'Acceso al repo',
            'Clave de despliegue (solo lectura) agregada a GitHub y a Coolify.',
          );
        }
        appUuid = await admin.createApplication({
          kind,
          sourceUuid,
          projectUuid,
          serverUuid: plan.serverUuid,
          environment: plan.environment,
          gitRepository,
          branch: plan.branch,
          buildPack: plan.buildPack,
          port: plan.port,
          baseDirectory: plan.baseDirectory,
          // Only for the build pack that uses it, and only when it is not Coolify's default.
          ...(plan.buildPack === 'dockerfile' &&
          plan.dockerfileLocation &&
          plan.dockerfileLocation !== DEFAULT_DOCKERFILE
            ? { dockerfileLocation: plan.dockerfileLocation }
            : {}),
          ...(plan.buildPack === 'dockercompose' &&
          plan.dockerComposeLocation &&
          plan.dockerComposeLocation !== DEFAULT_DOCKER_COMPOSE
            ? { dockerComposeLocation: plan.dockerComposeLocation }
            : {}),
          name: plan.name,
          domain: plan.domain,
        });
        done('Aplicación', `Creada en Coolify (${plan.buildPack}, puerto ${plan.port}).`);
      } catch (error) {
        failed('Aplicación', error);
        if (githubKeyId !== null) {
          // The key was made for this app: it goes too, so GitHub is left as it was.
          try {
            await deps.github.removeDeployKey(githubToken(), githubRepo, githubKeyId);
            steps.push({
              step: 'Clave de despliegue',
              status: 'skipped',
              detail: 'Se quitó de GitHub porque la app no se creó.',
            });
          } catch (undo) {
            failed('Clave de despliegue', `No se pudo quitar de GitHub: ${message(undo)}`);
          }
        }
        return result(null, null, false);
      }

      // The repo knows its app from here on, whatever happens next.
      deps.store.setCoolifyApp(
        projectId,
        repo.id,
        appUuid,
        plan.source.kind === 'deploy_key' ? 'api' : 'webhook',
      );
      deps.onChanged?.(projectId, repo.id);

      // 6. Variables (names only in the report: the values are secrets).
      for (const env of [...fromDatabases.map((v) => ({ ...v, buildTime: false })), ...plan.env]) {
        try {
          await admin.setEnv(appUuid, env);
          done(`Variable ${env.key}`, 'Guardada.');
        } catch (error) {
          failed(`Variable ${env.key}`, error);
        }
      }

      // 7. First deploy.
      let deployStarted = false;
      if (plan.deploy) {
        try {
          await admin.deploy(appUuid);
          deployStarted = true;
          done('Primer deploy', 'Coolify empezó a construir la app.');
        } catch (error) {
          failed('Primer deploy', error);
        }
      } else {
        steps.push({
          step: 'Primer deploy',
          status: 'skipped',
          detail: 'Lo lanzas tú desde Coolify o con el primer Publicar.',
        });
      }

      const url = await admin.appFqdn(appUuid).then(
        (fqdn) => firstHttpUrl(fqdn),
        () => null,
      );
      return result(appUuid, url, deployStarted);
    } finally {
      running.delete(lock);
    }
  };
}

export type Provisioner = ReturnType<typeof createProvisioner>;
