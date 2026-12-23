import { z } from 'zod';

/**
 * Create the Coolify app of a repo from the PWA (F20): the connection (address and a token
 * with write permission, kept encrypted by the server), what Coolify offers, a proposal Claude
 * writes after reading the repo, and the plan the admin confirms.
 */

export const coolifyConnectionSchema = z.object({
  configured: z.boolean(),
  /** `saved`: set from the app; `environment`: COOLIFY_API_* of the pod (read only). */
  source: z.enum(['saved', 'environment', 'none']),
  url: z.string().nullable(),
  /** Only a saved connection is used to create things. */
  canWrite: z.boolean(),
});
export type CoolifyConnection = z.infer<typeof coolifyConnectionSchema>;

export const coolifyConnectionInputSchema = z.object({
  url: z.url({ protocol: /^https?$/, error: 'Escribe la dirección de Coolify, con https://' }),
  token: z.string().trim().min(10, 'Pega el token de Coolify').max(512),
});
export type CoolifyConnectionInput = z.infer<typeof coolifyConnectionInputSchema>;

/** What the saved connection can reach, checked when it is saved. */
export const coolifyCheckSchema = z.object({
  connection: coolifyConnectionSchema,
  servers: z.number().int(),
});
export type CoolifyCheck = z.infer<typeof coolifyCheckSchema>;

export const BUILD_PACKS = ['nixpacks', 'static', 'dockerfile', 'dockercompose'] as const;
export const buildPackSchema = z.enum(BUILD_PACKS);
export type BuildPack = z.infer<typeof buildPackSchema>;

/** Databases Coolify can create; the first one of each family is the usual choice. */
export const DATABASE_TYPES = [
  'postgresql',
  'mysql',
  'mariadb',
  'mongodb',
  'redis',
  'keydb',
  'dragonfly',
  'clickhouse',
] as const;
export const databaseTypeSchema = z.enum(DATABASE_TYPES);
export type DatabaseType = z.infer<typeof databaseTypeSchema>;

export const coolifyOptionsSchema = z.object({
  servers: z.array(z.object({ uuid: z.string(), name: z.string(), reachable: z.boolean() })),
  projects: z.array(
    z.object({ uuid: z.string(), name: z.string(), environments: z.array(z.string()) }),
  ),
  /** GitHub Apps already set up in Coolify. */
  githubApps: z.array(
    z.object({ uuid: z.string(), name: z.string(), organization: z.string().nullable() }),
  ),
});
export type CoolifyOptions = z.infer<typeof coolifyOptionsSchema>;

export const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** What an invalid variable name is told, in the PWA and in the API. */
export const ENV_KEY_MESSAGE =
  'El nombre solo lleva letras, números y guion bajo (_), sin espacios ni guiones, y no empieza con un número. Por ejemplo: DATABASE_URL';
const envKey = () =>
  z
    .string()
    .min(1, 'Falta el nombre de la variable')
    .regex(ENV_KEY, ENV_KEY_MESSAGE)
    .max(128, 'Máximo 128 caracteres');

/** Where Coolify looks for the file when the repo does not use the usual name (F24). */
export const DEFAULT_DOCKERFILE = '/Dockerfile';
export const DEFAULT_DOCKER_COMPOSE = '/docker-compose.yaml';
export const FILE_LOCATION_MESSAGE =
  'La ruta empieza con / y solo lleva letras, números, punto, guion y barras (sin ..). Por ejemplo: /Dockerfile.prod';
const fileLocation = () =>
  z
    .string()
    .trim()
    .regex(/^\/(?!.*\.\.)[A-Za-z0-9._/-]{1,198}$/, FILE_LOCATION_MESSAGE);

const PORT_MESSAGE = 'El puerto son solo números, de 2 a 5 cifras. Por ejemplo: 3000';

export const envVarSchema = z.object({
  key: envKey(),
  value: z.string().max(10_000, 'El valor es demasiado largo'),
  /** Needed while building (for example NEXT_PUBLIC_ variables), not only when running. */
  buildTime: z.boolean().default(false),
});
export type EnvVar = z.infer<typeof envVarSchema>;

/** What Claude proposes after reading the repo: the form starts from it. */
export const deployProposalSchema = z.object({
  name: z.string().min(1).max(80),
  buildPack: buildPackSchema,
  /** Port the app listens on inside its container. */
  port: z.string().regex(/^\d{2,5}$/, PORT_MESSAGE),
  baseDirectory: z.string().max(200).default('/'),
  /** The Dockerfile to build, when it is not /Dockerfile (build pack `dockerfile`). */
  dockerfileLocation: fileLocation().optional(),
  /** The compose file to run, when it is not /docker-compose.yaml (build pack `dockercompose`). */
  dockerComposeLocation: fileLocation().optional(),
  env: z
    .array(
      z.object({
        key: envKey(),
        description: z.string().max(300).default(''),
        required: z.boolean().default(true),
      }),
    )
    .max(50)
    .default([]),
  databases: z
    .array(z.object({ type: databaseTypeSchema, reason: z.string().max(300).default('') }))
    .max(5)
    .default([]),
  notes: z.string().max(1000).default(''),
});
export type DeployProposal = z.infer<typeof deployProposalSchema>;

/**
 * POST /api/projects/:id/coolify/proposal: which repo, and what the person knows about it
 * (F24), so Claude does not have to guess it: the language, the Docker file to use, the database.
 */
export const proposalRequestSchema = z.object({
  repoId: z.string().min(1),
  help: z
    .string()
    .trim()
    .max(2000, 'El texto de ayuda es demasiado largo (máximo 2000 caracteres)')
    .optional(),
});
export type ProposalRequest = z.infer<typeof proposalRequestSchema>;

/** The admin's confirmed settings for one repo. */
export const deployPlanSchema = z.object({
  repoId: z.string().min(1),
  serverUuid: z.string().min(1).max(64),
  /** An existing Coolify project, or the name of one to create. */
  project: z.union([
    z.object({ uuid: z.string().min(1).max(64) }),
    z.object({ name: z.string().trim().min(1, 'Escribe el nombre del proyecto').max(80) }),
  ]),
  environment: z.string().trim().min(1, 'Escribe el entorno').max(80).default('production'),
  /** How Coolify reads the private repo: a GitHub App it already has, or a deploy key DevPod makes. */
  source: z.union([
    z.object({ kind: z.literal('github_app'), githubAppUuid: z.string().min(1).max(64) }),
    z.object({ kind: z.literal('deploy_key') }),
  ]),
  branch: z.string().trim().min(1, 'Escribe la rama').max(200),
  name: z.string().trim().min(1, 'Escribe el nombre de la app').max(80),
  buildPack: buildPackSchema,
  port: z.string().regex(/^\d{2,5}$/, PORT_MESSAGE),
  baseDirectory: z.string().max(200).default('/'),
  /** The Dockerfile, when the build pack is `dockerfile` and it is not /Dockerfile (F24). */
  dockerfileLocation: fileLocation().optional(),
  /** The compose file, when the build pack is `dockercompose` and it is not /docker-compose.yaml. */
  dockerComposeLocation: fileLocation().optional(),
  /** https://app.example.com; empty: Coolify chooses one. */
  domain: z
    .url({
      protocol: /^https?$/,
      error: 'Escribe el dominio completo, con https://. Por ejemplo: https://app.tudominio.cl',
    })
    .optional(),
  env: z.array(envVarSchema).max(50).default([]),
  databases: z
    .array(
      z.object({
        type: databaseTypeSchema,
        name: z.string().trim().min(1, 'Escribe el nombre de la base de datos').max(80),
        /** The variable that receives the connection URL (for example DATABASE_URL). */
        envKey: envKey().optional(),
      }),
    )
    .max(5)
    .default([]),
  /** Start the first deploy now. */
  deploy: z.boolean().default(true),
});
export type DeployPlan = z.infer<typeof deployPlanSchema>;
export type DeployPlanInput = z.input<typeof deployPlanSchema>;

export const provisionStepSchema = z.object({
  step: z.string(),
  status: z.enum(['done', 'skipped', 'failed']),
  detail: z.string(),
});
export type ProvisionStep = z.infer<typeof provisionStepSchema>;

/** What was created, step by step; DevPod only creates, so a failure leaves the rest as it is. */
export const provisionResultSchema = z.object({
  ok: z.boolean(),
  appUuid: z.string().nullable(),
  url: z.string().nullable(),
  deployStarted: z.boolean(),
  steps: z.array(provisionStepSchema),
});
export type ProvisionResult = z.infer<typeof provisionResultSchema>;

/** Who tells Coolify to deploy: GitHub's webhook, or DevPod right after it pushes. */
export const deployTriggerSchema = z.enum(['webhook', 'api']);
export type DeployTrigger = z.infer<typeof deployTriggerSchema>;
