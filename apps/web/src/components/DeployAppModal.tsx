import {
  BUILD_PACKS,
  coolifyOptionsSchema,
  DATABASE_TYPES,
  DEFAULT_DOCKER_COMPOSE,
  DEFAULT_DOCKERFILE,
  deployPlanSchema,
  deployProposalSchema,
  provisionResultSchema,
  type CoolifyOptions,
  type DatabaseType,
  type DeployPlanInput,
  type DeployProposal,
  type ProjectDto,
  type ProjectRepoDto,
  type ProvisionResult,
} from '@devpod/shared';
import { useEffect, useId, useState, type FormEvent } from 'react';
import { api, ApiError } from '../api.js';
import { formatEnvText, parseEnvText } from '../envText.js';
import { Field, inputClass } from './Field.js';
import { Icon } from './Icon.js';
import { Modal } from './Modal.js';

const message = (error: unknown) =>
  error instanceof ApiError
    ? error.message
    : 'No se pudo contactar al servidor. Revisa tu conexión.';

const BUILD_PACK_TEXT: Record<(typeof BUILD_PACKS)[number], string> = {
  nixpacks: 'Nixpacks (detecta el lenguaje)',
  dockerfile: 'Dockerfile del repo',
  static: 'Sitio estático',
  dockercompose: 'Docker Compose del repo',
};

/** The variable each kind of database fills by default. */
const DEFAULT_ENV: Record<DatabaseType, string> = {
  postgresql: 'DATABASE_URL',
  mysql: 'DATABASE_URL',
  mariadb: 'DATABASE_URL',
  mongodb: 'MONGODB_URL',
  redis: 'REDIS_URL',
  keydb: 'REDIS_URL',
  dragonfly: 'REDIS_URL',
  clickhouse: 'CLICKHOUSE_URL',
};

interface EnvRow {
  key: string;
  value: string;
  buildTime: boolean;
  /** What Claude says it is for. */
  hint: string;
  /** The value is shown instead of hidden (the eye button of its row). */
  shown: boolean;
}
interface DbRow {
  type: DatabaseType;
  name: string;
  envKey: string;
  reason: string;
}

const NEW_PROJECT = '__new__';

/**
 * What is wrong with a plan, by field (`databases.0.envKey`), with the server's own rules and
 * messages: the form shows it next to the field before anything is sent.
 */
function planErrors(plan: DeployPlanInput): Record<string, string> {
  const checked = deployPlanSchema.safeParse(plan);
  if (checked.success) return {};
  const found: Record<string, string> = {};
  for (const issue of checked.error.issues) found[issue.path.join('.')] ??= issue.message;
  return found;
}

/** Fields the form shows an error under; any other error goes in the summary. */
const SHOWN_ERRORS = new Set([
  'name',
  'branch',
  'port',
  'baseDirectory',
  'dockerfileLocation',
  'dockerComposeLocation',
  'domain',
  'environment',
  'project.name',
]);

/**
 * Creates the Coolify app of one repo (F20). Claude can propose the settings after reading the
 * repo; everything stays editable, and nothing is created until the admin presses Crear.
 */
export function DeployAppModal(props: {
  project: ProjectDto;
  repo: ProjectRepoDto;
  onClose: () => void;
  /** The repo got its app: the list reloads. */
  onCreated: () => void;
}) {
  const { project, repo } = props;
  const uid = useId();
  const [options, setOptions] = useState<CoolifyOptions | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [name, setName] = useState(repo.path === '' ? project.slug : repo.path);
  const [buildPack, setBuildPack] = useState<(typeof BUILD_PACKS)[number]>('nixpacks');
  const [port, setPort] = useState('3000');
  const [baseDirectory, setBaseDirectory] = useState('/');
  const [dockerfileLocation, setDockerfileLocation] = useState(DEFAULT_DOCKERFILE);
  const [composeLocation, setComposeLocation] = useState(DEFAULT_DOCKER_COMPOSE);
  const [branch, setBranch] = useState(repo.previewBranch);
  const [environment, setEnvironment] = useState('production');
  const [serverUuid, setServerUuid] = useState('');
  const [coolifyProject, setCoolifyProject] = useState(NEW_PROJECT);
  const [newProjectName, setNewProjectName] = useState(project.name);
  const [sourceKind, setSourceKind] = useState<'github_app' | 'deploy_key'>('deploy_key');
  const [githubAppUuid, setGithubAppUuid] = useState('');
  const [domain, setDomain] = useState('');
  const [env, setEnv] = useState<EnvRow[]>([]);
  /** The variables as `.env` text (Coolify's Developer view), while it is open (F24). */
  const [devMode, setDevMode] = useState(false);
  const [envText, setEnvText] = useState('');
  const [databases, setDatabases] = useState<DbRow[]>([]);
  const [deployNow, setDeployNow] = useState(true);

  const [proposing, setProposing] = useState(false);
  /** What the person tells Claude to guide the proposal (F24). */
  const [help, setHelp] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  /** The person pressed Crear: from then on the fields are checked as they change. */
  const [attempted, setAttempted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ProvisionResult | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    api('/api/coolify/options', coolifyOptionsSchema, { signal: controller.signal }).then(
      (loaded) => {
        setOptions(loaded);
        setServerUuid((loaded.servers.find((s) => s.reachable) ?? loaded.servers[0])?.uuid ?? '');
        const app = loaded.githubApps[0];
        if (app) {
          setSourceKind('github_app');
          setGithubAppUuid(app.uuid);
        }
      },
      (err: unknown) => {
        if (!controller.signal.aborted) setLoadError(message(err));
      },
    );
    return () => controller.abort();
  }, []);

  async function propose() {
    setProposing(true);
    setError(null);
    try {
      const proposal: DeployProposal = await api(
        `/api/projects/${encodeURIComponent(project.id)}/coolify/proposal`,
        deployProposalSchema,
        {
          method: 'POST',
          body: { repoId: repo.id, ...(help.trim() === '' ? {} : { help: help.trim() }) },
        },
      );
      setName(proposal.name);
      setBuildPack(proposal.buildPack);
      setPort(proposal.port);
      setBaseDirectory(proposal.baseDirectory);
      setDockerfileLocation(proposal.dockerfileLocation ?? DEFAULT_DOCKERFILE);
      setComposeLocation(proposal.dockerComposeLocation ?? DEFAULT_DOCKER_COMPOSE);
      // The proposal fills the rows: the text view, if it was open, goes back to them.
      setDevMode(false);
      const dbRows = proposal.databases.map((db) => ({
        type: db.type,
        name: `${proposal.name}-${db.type}`.slice(0, 80),
        envKey: DEFAULT_ENV[db.type],
        reason: db.reason,
      }));
      setDatabases(dbRows);
      // A variable a database fills is not asked for again.
      const filled = new Set(dbRows.map((db) => db.envKey));
      setEnv(
        proposal.env
          .filter((v) => !filled.has(v.key))
          .map((v) => ({
            key: v.key,
            value: '',
            buildTime: false,
            hint: v.description,
            shown: false,
          })),
      );
      setNotes(proposal.notes);
    } catch (err) {
      setError(message(err));
    } finally {
      setProposing(false);
    }
  }

  const textEnv = parseEnvText(devMode ? envText : '');

  /** The plan as the form holds it: what is checked, and what is sent. */
  function buildPlan(): DeployPlanInput {
    return {
      repoId: repo.id,
      serverUuid,
      project:
        coolifyProject === NEW_PROJECT ? { name: newProjectName.trim() } : { uuid: coolifyProject },
      environment: environment.trim(),
      source:
        sourceKind === 'github_app'
          ? { kind: 'github_app', githubAppUuid }
          : { kind: 'deploy_key' },
      branch: branch.trim(),
      name: name.trim(),
      buildPack,
      port: port.trim(),
      baseDirectory: baseDirectory.trim() || '/',
      // Only the file of the build pack that uses it.
      ...(buildPack === 'dockerfile' && dockerfileLocation.trim() !== ''
        ? { dockerfileLocation: dockerfileLocation.trim() }
        : {}),
      ...(buildPack === 'dockercompose' && composeLocation.trim() !== ''
        ? { dockerComposeLocation: composeLocation.trim() }
        : {}),
      ...(domain.trim() === '' ? {} : { domain: domain.trim() }),
      // A row with nothing in it is left out; one with a value but no name is an error.
      env: devMode
        ? textEnv.vars.map((v) => ({
            key: v.key,
            value: v.value,
            buildTime: env.find((row) => row.key === v.key)?.buildTime ?? false,
          }))
        : env
            .filter((row) => row.key.trim() !== '' || row.value !== '')
            .map((row) => ({ key: row.key.trim(), value: row.value, buildTime: row.buildTime })),
      databases: databases.map((db) => ({
        type: db.type,
        name: db.name.trim(),
        ...(db.envKey.trim() === '' ? {} : { envKey: db.envKey.trim() }),
      })),
      deploy: deployNow,
    };
  }

  // Rows of `env` that go in the plan, to tell which row an error of `env.N.key` is about.
  const sentEnvRows = env.flatMap((row, i) =>
    row.key.trim() !== '' || row.value !== '' ? [i] : [],
  );
  const errors: Record<string, string> = attempted
    ? {
        ...planErrors(buildPlan()),
        // A line that is not NAME=value: nothing is sent until it is fixed.
        ...(devMode && textEnv.errors.length > 0
          ? { envText: 'Corrige las líneas con error en las variables.' }
          : {}),
      }
    : {};
  const envError = (row: number) => errors[`env.${sentEnvRows.indexOf(row)}.key`];
  const invalid = (path: string) => (errors[path] ? true : undefined);
  const loose = Object.entries(errors).filter(
    ([path]) =>
      !SHOWN_ERRORS.has(path) &&
      path !== 'envText' &&
      !(path.startsWith('env.') && !devMode) &&
      !path.startsWith('databases.'),
  );

  /** Opens the text view with the rows, or goes back to the rows with what the text says. */
  function toggleDevMode() {
    if (!devMode) {
      setEnvText(formatEnvText(env.filter((row) => row.key.trim() !== '')));
      setDevMode(true);
      return;
    }
    if (textEnv.errors.length > 0) return;
    // The rows keep what the text cannot say (build time, the hint, the eye).
    setEnv(
      textEnv.vars.map((v) => {
        const before = env.find((row) => row.key === v.key);
        return {
          key: v.key,
          value: v.value,
          buildTime: before?.buildTime ?? false,
          hint: before?.hint ?? '',
          shown: before?.shown ?? false,
        };
      }),
    );
    setDevMode(false);
  }

  async function create(event: FormEvent) {
    event.preventDefault();
    event.stopPropagation();
    setAttempted(true);
    setError(null);
    const plan = buildPlan();
    if (Object.keys(planErrors(plan)).length > 0 || (devMode && textEnv.errors.length > 0)) {
      // Nothing is sent: the fields in error say what to fix, and the first one gets the focus.
      requestAnimationFrame(() =>
        document.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(),
      );
      return;
    }
    setBusy(true);
    try {
      const created = await api(
        `/api/projects/${encodeURIComponent(project.id)}/coolify/provision`,
        provisionResultSchema,
        { method: 'POST', body: plan },
      );
      setResult(created);
      if (created.appUuid) props.onCreated();
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  const chosen = options?.projects.find((p) => p.uuid === coolifyProject);
  const ready = options !== null && serverUuid !== '' && name.trim() !== '' && port.trim() !== '';

  return (
    <Modal
      title={`Crear app en Coolify · ${repo.path === '' ? project.name : repo.path}`}
      onClose={props.onClose}
      busy={busy}
      wide
    >
      {result ? (
        <Result result={result} onClose={props.onClose} />
      ) : loadError ? (
        <p role="alert" className="text-sm text-red-400">
          {loadError}
        </p>
      ) : options === null ? (
        <p className="text-sm text-zinc-500" aria-busy="true">
          Cargando lo que ofrece Coolify…
        </p>
      ) : (
        <form onSubmit={(event) => void create(event)} className="space-y-4">
          <div className="rounded-xl bg-zinc-900 p-3 ring-1 ring-zinc-800">
            <p className="text-sm text-zinc-400">
              Claude lee el repo y propone el tipo de build, el puerto, las variables y las bases de
              datos. Revisa todo antes de crear: nada se crea hasta que lo pidas.
            </p>
            <label className="mt-3 block text-sm text-zinc-300">
              Texto de ayuda para Claude <span className="text-xs text-zinc-500">Opcional</span>
              <textarea
                aria-label="Texto de ayuda para Claude"
                value={help}
                onChange={(e) => setHelp(e.target.value)}
                rows={3}
                maxLength={2000}
                placeholder="Ej.: Es una app Next.js con Postgres. Usa Dockerfile.prod y escucha en el puerto 8080. No hay que desplegar la carpeta docs."
                className={`${inputClass} mt-1`}
              />
            </label>
            <p className="mt-1 text-xs text-zinc-500">
              Cuéntale lo que ya sabes (el lenguaje, qué archivo Docker usar, qué base de datos, el
              puerto): lo sigue antes que sus suposiciones. Puedes ajustar el texto y proponer de
              nuevo. {help.length}/2000
            </p>
            <button
              type="button"
              onClick={() => void propose()}
              disabled={proposing || busy}
              className="mt-2 rounded-xl bg-emerald-500/20 px-4 py-2 text-sm font-medium text-emerald-200 ring-1 ring-emerald-500/40 hover:bg-emerald-500/30 disabled:opacity-50"
            >
              {proposing ? 'Claude está leyendo el repo…' : 'Proponer con Claude'}
            </button>
            {notes && <p className="mt-2 text-sm text-amber-200">{notes}</p>}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field id={`${uid}-name`} label="Nombre de la app" error={errors['name']}>
              <input
                id={`${uid}-name`}
                value={name}
                onChange={(e) => setName(e.target.value)}
                aria-invalid={invalid('name')}
                className={inputClass}
              />
            </Field>
            <Field id={`${uid}-branch`} label="Rama que despliega" error={errors['branch']}>
              <input
                id={`${uid}-branch`}
                value={branch}
                onChange={(e) => setBranch(e.target.value)}
                aria-invalid={invalid('branch')}
                className={`${inputClass} font-mono`}
              />
            </Field>
            <Field id={`${uid}-build`} label="Tipo de build">
              <select
                id={`${uid}-build`}
                value={buildPack}
                onChange={(e) => setBuildPack(e.target.value as (typeof BUILD_PACKS)[number])}
                className={inputClass}
              >
                {BUILD_PACKS.map((pack) => (
                  <option key={pack} value={pack}>
                    {BUILD_PACK_TEXT[pack]}
                  </option>
                ))}
              </select>
            </Field>
            {buildPack === 'dockerfile' && (
              <Field
                id={`${uid}-dockerfile`}
                label="Archivo Dockerfile"
                hint={`Ruta dentro de la carpeta del repo. Si es ${DEFAULT_DOCKERFILE}, Coolify lo encuentra solo.`}
                error={errors['dockerfileLocation']}
              >
                <input
                  id={`${uid}-dockerfile`}
                  value={dockerfileLocation}
                  onChange={(e) => setDockerfileLocation(e.target.value)}
                  aria-invalid={invalid('dockerfileLocation')}
                  placeholder="/Dockerfile.prod"
                  autoCapitalize="none"
                  autoComplete="off"
                  spellCheck={false}
                  className={`${inputClass} font-mono`}
                />
              </Field>
            )}
            {buildPack === 'dockercompose' && (
              <Field
                id={`${uid}-compose`}
                label="Archivo de Docker Compose"
                hint={`Ruta dentro de la carpeta del repo. Si es ${DEFAULT_DOCKER_COMPOSE}, Coolify lo encuentra solo.`}
                error={errors['dockerComposeLocation']}
              >
                <input
                  id={`${uid}-compose`}
                  value={composeLocation}
                  onChange={(e) => setComposeLocation(e.target.value)}
                  aria-invalid={invalid('dockerComposeLocation')}
                  placeholder="/docker-compose.prod.yml"
                  autoCapitalize="none"
                  autoComplete="off"
                  spellCheck={false}
                  className={`${inputClass} font-mono`}
                />
              </Field>
            )}
            <Field id={`${uid}-port`} label="Puerto de la app" error={errors['port']}>
              <input
                id={`${uid}-port`}
                value={port}
                onChange={(e) => setPort(e.target.value)}
                aria-invalid={invalid('port')}
                inputMode="numeric"
                className={`${inputClass} font-mono`}
              />
            </Field>
            <Field
              id={`${uid}-dir`}
              label="Carpeta del repo"
              hint="/ si la app está en la raíz."
              error={errors['baseDirectory']}
            >
              <input
                id={`${uid}-dir`}
                value={baseDirectory}
                onChange={(e) => setBaseDirectory(e.target.value)}
                aria-invalid={invalid('baseDirectory')}
                className={`${inputClass} font-mono`}
              />
            </Field>
            <Field
              id={`${uid}-domain`}
              label="Dominio"
              optional
              hint="Vacío: Coolify elige uno."
              error={errors['domain']}
            >
              <input
                id={`${uid}-domain`}
                value={domain}
                onChange={(e) => setDomain(e.target.value)}
                aria-invalid={invalid('domain')}
                placeholder="https://app.tudominio.cl"
                inputMode="url"
                className={inputClass}
              />
            </Field>
          </div>

          <fieldset className="space-y-3 rounded-xl p-3 ring-1 ring-zinc-800">
            <legend className="px-1 text-sm text-zinc-400">Dónde va en Coolify</legend>
            <Field id={`${uid}-server`} label="Servidor">
              <select
                id={`${uid}-server`}
                value={serverUuid}
                onChange={(e) => setServerUuid(e.target.value)}
                className={inputClass}
              >
                {options.servers.length === 0 && (
                  <option value="">Coolify no tiene servidores</option>
                )}
                {options.servers.map((server) => (
                  <option key={server.uuid} value={server.uuid}>
                    {server.name}
                    {server.reachable ? '' : ' (sin conexión)'}
                  </option>
                ))}
              </select>
            </Field>
            <Field id={`${uid}-project`} label="Proyecto de Coolify">
              <select
                id={`${uid}-project`}
                value={coolifyProject}
                onChange={(e) => {
                  setCoolifyProject(e.target.value);
                  const first = options.projects.find((p) => p.uuid === e.target.value)
                    ?.environments[0];
                  if (first) setEnvironment(first);
                }}
                className={inputClass}
              >
                <option value={NEW_PROJECT}>Crear uno nuevo</option>
                {options.projects.map((p) => (
                  <option key={p.uuid} value={p.uuid}>
                    {p.name}
                  </option>
                ))}
              </select>
            </Field>
            {coolifyProject === NEW_PROJECT && (
              <Field
                id={`${uid}-newproject`}
                label="Nombre del proyecto nuevo"
                error={errors['project.name']}
              >
                <input
                  id={`${uid}-newproject`}
                  value={newProjectName}
                  onChange={(e) => setNewProjectName(e.target.value)}
                  aria-invalid={invalid('project.name')}
                  className={inputClass}
                />
              </Field>
            )}
            <Field
              id={`${uid}-env`}
              label="Entorno"
              error={errors['environment']}
              hint={
                chosen && chosen.environments.length > 0
                  ? `En este proyecto: ${chosen.environments.join(', ')}`
                  : 'Se crea si no existe.'
              }
            >
              <input
                id={`${uid}-env`}
                value={environment}
                onChange={(e) => setEnvironment(e.target.value)}
                aria-invalid={invalid('environment')}
                className={inputClass}
              />
            </Field>
          </fieldset>

          <fieldset className="space-y-3 rounded-xl p-3 ring-1 ring-zinc-800">
            <legend className="px-1 text-sm text-zinc-400">Cómo lee Coolify el repo privado</legend>
            <label className="flex items-start gap-2 text-sm text-zinc-300">
              <input
                type="radio"
                name={`${uid}-source`}
                checked={sourceKind === 'github_app'}
                onChange={() => setSourceKind('github_app')}
                disabled={options.githubApps.length === 0}
                className="mt-1"
              />
              <span>
                GitHub App que ya tiene Coolify
                {options.githubApps.length === 0 && (
                  <span className="block text-xs text-zinc-500">Coolify no tiene ninguna.</span>
                )}
              </span>
            </label>
            {sourceKind === 'github_app' && options.githubApps.length > 0 && (
              <select
                aria-label="GitHub App"
                value={githubAppUuid}
                onChange={(e) => setGithubAppUuid(e.target.value)}
                className={inputClass}
              >
                {options.githubApps.map((a) => (
                  <option key={a.uuid} value={a.uuid}>
                    {a.name}
                    {a.organization ? ` · ${a.organization}` : ''}
                  </option>
                ))}
              </select>
            )}
            <label className="flex items-start gap-2 text-sm text-zinc-300">
              <input
                type="radio"
                name={`${uid}-source`}
                checked={sourceKind === 'deploy_key'}
                onChange={() => setSourceKind('deploy_key')}
                className="mt-1"
              />
              <span>
                Clave de despliegue que crea DevPod
                <span className="block text-xs text-zinc-500">
                  Solo lectura, agregada al repo en GitHub (el token del repo necesita
                  Administration). DevPod avisa a Coolify después de cada Publicar.
                </span>
              </span>
            </label>
          </fieldset>

          <fieldset className="space-y-2 rounded-xl p-3 ring-1 ring-zinc-800">
            <legend className="px-1 text-sm text-zinc-400">Bases de datos</legend>
            {databases.length === 0 && <p className="text-sm text-zinc-500">Ninguna.</p>}
            {databases.map((db, index) => (
              <div key={index} className="space-y-1.5 rounded-lg bg-zinc-900 p-2">
                <div className="flex flex-wrap items-end gap-2">
                  <label className="flex flex-col gap-0.5 text-xs text-zinc-500">
                    Tipo
                    <select
                      aria-label="Tipo de base de datos"
                      value={db.type}
                      onChange={(e) =>
                        setDatabases(
                          databases.map((row, i) =>
                            i === index
                              ? {
                                  ...row,
                                  type: e.target.value as DatabaseType,
                                  envKey: DEFAULT_ENV[e.target.value as DatabaseType],
                                }
                              : row,
                          ),
                        )
                      }
                      className={`${inputClass} w-auto`}
                    >
                      {DATABASE_TYPES.map((type) => (
                        <option key={type} value={type}>
                          {type}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex min-w-0 flex-1 flex-col gap-0.5 text-xs text-zinc-500">
                    Nombre
                    <input
                      aria-label="Nombre de la base de datos"
                      value={db.name}
                      placeholder="mi-app-postgresql"
                      onChange={(e) =>
                        setDatabases(
                          databases.map((row, i) =>
                            i === index ? { ...row, name: e.target.value } : row,
                          ),
                        )
                      }
                      aria-invalid={invalid(`databases.${index}.name`)}
                      className={inputClass}
                    />
                  </label>
                  <label className="flex flex-col gap-0.5 text-xs text-zinc-500">
                    Variable que recibe su URL
                    <input
                      aria-label="Variable que recibe su URL"
                      value={db.envKey}
                      placeholder="DATABASE_URL"
                      autoCapitalize="characters"
                      autoComplete="off"
                      spellCheck={false}
                      onChange={(e) =>
                        setDatabases(
                          databases.map((row, i) =>
                            i === index ? { ...row, envKey: e.target.value } : row,
                          ),
                        )
                      }
                      aria-invalid={invalid(`databases.${index}.envKey`)}
                      className={`${inputClass} w-48 font-mono`}
                    />
                  </label>
                  <button
                    type="button"
                    aria-label="Quitar base de datos"
                    onClick={() => setDatabases(databases.filter((_, i) => i !== index))}
                    className="rounded-lg px-2 py-2 text-red-300 hover:bg-zinc-800"
                  >
                    Quitar
                  </button>
                </div>
                {errors[`databases.${index}.name`] && (
                  <p role="alert" className="text-xs text-red-400">
                    {errors[`databases.${index}.name`]}
                  </p>
                )}
                {errors[`databases.${index}.envKey`] && (
                  <p role="alert" className="text-xs text-red-400">
                    {errors[`databases.${index}.envKey`]}
                  </p>
                )}
                <p className="text-xs text-zinc-500">
                  La variable es el <em>nombre</em> con el que la app lee la URL de la base de datos
                  (por ejemplo DATABASE_URL), no la URL. Vacía: la URL no se agrega a las variables.
                </p>
                {db.reason && <p className="text-xs text-zinc-500">{db.reason}</p>}
              </div>
            ))}
            <button
              type="button"
              onClick={() =>
                setDatabases([
                  ...databases,
                  {
                    type: 'postgresql',
                    name: `${name}-postgresql`.slice(0, 80),
                    envKey: 'DATABASE_URL',
                    reason: '',
                  },
                ])
              }
              className="rounded-lg px-2 py-1 text-sm text-emerald-300 hover:bg-zinc-800"
            >
              + Agregar base de datos
            </button>
          </fieldset>

          <fieldset className="space-y-2 rounded-xl p-3 ring-1 ring-zinc-800">
            <legend className="px-1 text-sm text-zinc-400">Variables de entorno</legend>
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs text-zinc-500">
                {devMode
                  ? 'Una variable por línea: NOMBRE=valor.'
                  : 'Cada variable en su fila, con su ojo para ver el valor.'}
              </p>
              <button
                type="button"
                onClick={toggleDevMode}
                aria-pressed={devMode}
                disabled={devMode && textEnv.errors.length > 0}
                title={
                  devMode && textEnv.errors.length > 0
                    ? 'Corrige las líneas con error para volver a la vista normal'
                    : 'Como la Developer view de Coolify: todas las variables en un texto .env'
                }
                className="shrink-0 rounded-lg px-2 py-1 text-sm text-emerald-300 ring-1 ring-zinc-800 hover:bg-zinc-800 disabled:opacity-50"
              >
                {devMode ? 'Vista normal' : 'Modo desarrollador'}
              </button>
            </div>
            {devMode ? (
              <div className="space-y-2">
                <textarea
                  aria-label="Variables en formato .env"
                  value={envText}
                  onChange={(e) => setEnvText(e.target.value)}
                  rows={10}
                  spellCheck={false}
                  autoCapitalize="none"
                  autoComplete="off"
                  aria-invalid={
                    invalid('envText') ?? (textEnv.errors.length > 0 ? true : undefined)
                  }
                  placeholder={
                    'DATABASE_URL=postgres://usuario:clave@host:5432/app\n# un comentario\nAPI_KEY="valor con espacios"'
                  }
                  className={`${inputClass} font-mono`}
                />
                {textEnv.errors.map((problem) => (
                  <p key={problem.line} role="alert" className="text-xs text-red-400">
                    Línea {problem.line}: {problem.message}
                  </p>
                ))}
                {textEnv.duplicates.length > 0 && (
                  <p className="text-xs text-amber-300">
                    Repetidas (vale la última): {textEnv.duplicates.join(', ')}.
                  </p>
                )}
                <p className="text-xs text-zinc-500">
                  Los valores se ven en texto plano. Las líneas con # son comentarios y los valores
                  con espacios van entre comillas. «Al construir» se cambia en la vista normal.
                </p>
              </div>
            ) : (
              <>
                {env.length === 0 && <p className="text-sm text-zinc-500">Ninguna.</p>}
                {env.map((row, index) => (
                  <div key={index} className="space-y-1 rounded-lg bg-zinc-900 p-2">
                    <div className="flex flex-wrap gap-2">
                      <input
                        aria-label="Nombre de la variable"
                        placeholder="NOMBRE_VARIABLE"
                        autoCapitalize="characters"
                        autoComplete="off"
                        spellCheck={false}
                        aria-invalid={envError(index) ? true : undefined}
                        value={row.key}
                        onChange={(e) =>
                          setEnv(
                            env.map((r, i) => (i === index ? { ...r, key: e.target.value } : r)),
                          )
                        }
                        className={`${inputClass} w-48 font-mono`}
                      />
                      <div className="relative min-w-0 flex-1">
                        <input
                          aria-label={`Valor de ${row.key || 'la variable'}`}
                          type={row.shown ? 'text' : 'password'}
                          value={row.value}
                          onChange={(e) =>
                            setEnv(
                              env.map((r, i) =>
                                i === index ? { ...r, value: e.target.value } : r,
                              ),
                            )
                          }
                          autoComplete="off"
                          autoCapitalize="none"
                          spellCheck={false}
                          className={`${inputClass} pr-11 font-mono`}
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setEnv(env.map((r, i) => (i === index ? { ...r, shown: !r.shown } : r)))
                          }
                          aria-pressed={row.shown}
                          aria-label={`${row.shown ? 'Ocultar' : 'Mostrar'} el valor de ${row.key || 'la variable'}`}
                          title={row.shown ? 'Ocultar el valor' : 'Mostrar el valor'}
                          className="absolute inset-y-0 right-0 grid w-11 place-items-center rounded-r-xl text-zinc-400 hover:text-zinc-100"
                        >
                          <Icon name={row.shown ? 'eye-off' : 'eye'} className="size-5" />
                        </button>
                      </div>
                      <label className="flex items-center gap-1 text-xs text-zinc-400">
                        <input
                          type="checkbox"
                          checked={row.buildTime}
                          onChange={(e) =>
                            setEnv(
                              env.map((r, i) =>
                                i === index ? { ...r, buildTime: e.target.checked } : r,
                              ),
                            )
                          }
                        />
                        Al construir
                      </label>
                      <button
                        type="button"
                        aria-label={`Quitar ${row.key || 'variable'}`}
                        onClick={() => setEnv(env.filter((_, i) => i !== index))}
                        className="rounded-lg px-2 text-red-300 hover:bg-zinc-800"
                      >
                        Quitar
                      </button>
                    </div>
                    {envError(index) && (
                      <p role="alert" className="text-xs text-red-400">
                        {envError(index)}
                      </p>
                    )}
                    {row.hint && <p className="text-xs text-zinc-500">{row.hint}</p>}
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() =>
                    setEnv([
                      ...env,
                      { key: '', value: '', buildTime: false, hint: '', shown: false },
                    ])
                  }
                  className="rounded-lg px-2 py-1 text-sm text-emerald-300 hover:bg-zinc-800"
                >
                  + Agregar variable
                </button>
              </>
            )}
          </fieldset>

          <label className="flex items-center gap-2 text-sm text-zinc-300">
            <input
              type="checkbox"
              checked={deployNow}
              onChange={(e) => setDeployNow(e.target.checked)}
            />
            Lanzar el primer deploy al terminar
          </label>

          {attempted && Object.keys(errors).length > 0 && (
            <div role="alert" className="space-y-1 text-sm text-red-400">
              <p>
                {Object.keys(errors).length === 1
                  ? 'Hay un dato por corregir (marcado en rojo).'
                  : `Hay ${Object.keys(errors).length} datos por corregir (marcados en rojo).`}
              </p>
              {loose.map(([path, text]) => (
                <p key={path}>{text}</p>
              ))}
            </div>
          )}
          {error && (
            <p role="alert" className="text-sm break-words text-red-400">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={props.onClose}
              disabled={busy}
              className="rounded-xl px-4 py-2.5 text-zinc-300 hover:bg-zinc-800 disabled:opacity-50"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={!ready || busy}
              className="rounded-xl bg-emerald-500/20 px-4 py-2.5 font-medium text-emerald-200 ring-1 ring-emerald-500/40 hover:bg-emerald-500/30 disabled:opacity-50"
            >
              {busy ? 'Creando en Coolify…' : 'Crear en Coolify'}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}

const MARK = { done: '✓', failed: '✗', skipped: '–' } as const;
const COLOR = {
  done: 'text-emerald-300',
  failed: 'text-red-300',
  skipped: 'text-zinc-400',
} as const;

function Result({ result, onClose }: { result: ProvisionResult; onClose: () => void }) {
  return (
    <div className="space-y-4">
      <p role="status" className={result.ok ? 'text-emerald-300' : 'text-amber-200'}>
        {result.ok
          ? 'Listo: la app quedó creada en Coolify.'
          : result.appUuid
            ? 'La app se creó, pero algo falló. Revísalo abajo; lo ya creado se queda como está.'
            : 'No se creó la app. Lo que sí se creó antes del error se queda en Coolify.'}
      </p>
      <ol aria-label="Pasos" className="space-y-2">
        {result.steps.map((step, index) => (
          <li key={index} className="rounded-lg bg-zinc-900 p-2 text-sm">
            <span className={`font-medium ${COLOR[step.status]}`}>
              {MARK[step.status]} {step.step}
            </span>
            <span className="block break-words text-zinc-400">{step.detail}</span>
          </li>
        ))}
      </ol>
      {result.url && (
        <p className="text-sm text-zinc-300">
          Dirección:{' '}
          <a
            href={result.url}
            target="_blank"
            rel="noopener noreferrer"
            className="font-mono text-emerald-300 underline"
          >
            {result.url}
          </a>
        </p>
      )}
      <div className="flex justify-end">
        <button type="button" onClick={onClose} className="rounded-xl bg-zinc-800 px-4 py-2.5">
          Cerrar
        </button>
      </div>
    </div>
  );
}
