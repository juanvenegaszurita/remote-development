import { z } from 'zod';

/**
 * Connectors (F12): MCP servers a person adds, like Claude's connectors. Each person has
 * their own; the turns they send in a chat get the enabled ones (`--mcp-config`). Jira and
 * Gmail are templates anyone can add; a server by URL or a local command is for admins.
 */
export const CONNECTOR_NAME = /^[a-z][a-z0-9-]{1,29}$/;
/** The test tools' MCP servers (F7) already use these names. */
export const RESERVED_CONNECTOR_NAMES = ['devpod', 'browser'] as const;
export const MAX_CONNECTORS = 20;

export const connectorNameSchema = z
  .string()
  .trim()
  .regex(CONNECTOR_NAME, 'Usa minúsculas, números y guiones (2 a 30), empezando por una letra')
  .refine(
    (name) => !(RESERVED_CONNECTOR_NAMES as readonly string[]).includes(name),
    'Ese nombre lo usan las herramientas de prueba de DevPod',
  );

export const CONNECTOR_TEMPLATES = ['jira', 'gmail', 'http', 'command'] as const;
export type ConnectorTemplate = (typeof CONNECTOR_TEMPLATES)[number];
/** Templates only an admin adds: they reach any URL or run a command in the pod. */
export const ADMIN_CONNECTOR_TEMPLATES: readonly ConnectorTemplate[] = ['http', 'command'];

/** No CR/LF: a header or variable value never splits into another one. */
const secretValue = z
  .string()
  .min(1, 'Falta el valor')
  .max(4096, 'Máximo 4096 caracteres')
  .refine((value) => !/[\r\n\0]/.test(value), 'Sin saltos de línea');

const emailSchema = z.string().trim().toLowerCase().pipe(z.email('Correo inválido'));

const headerSchema = z.object({
  name: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9-]{1,64}$/, 'Nombre de encabezado inválido'),
  value: secretValue,
});

/** Variables that would change Claude itself or how programs load: never set by a connector. */
export const FORBIDDEN_CONNECTOR_ENV = /^(ANTHROPIC_|CLAUDE_|LD_|NODE_OPTIONS$|PATH$|HOME$)/;

const envSchema = z.object({
  name: z
    .string()
    .trim()
    .regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/, 'Nombre de variable inválido')
    .refine((name) => !FORBIDDEN_CONNECTOR_ENV.test(name), 'Esa variable no se puede definir'),
  value: secretValue,
});

const recipientPattern = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9._%+*?-]*@?[A-Za-z0-9.*?-]+$/, 'Destinatario inválido');

export const jiraConnectorSchema = z.object({
  template: z.literal('jira'),
  name: connectorNameSchema.default('jira'),
  /** The Atlassian account's email: with the token it makes the Basic credential. */
  email: emailSchema,
  apiToken: secretValue,
});

export const gmailConnectorSchema = z.object({
  template: z.literal('gmail'),
  name: connectorNameSchema.default('gmail'),
  email: emailSchema,
  /** A Google app password (16 letters); spaces as Google shows it are removed. */
  appPassword: z
    .string()
    .transform((value) => value.replace(/\s+/g, ''))
    .pipe(z.string().regex(/^[A-Za-z]{16}$/, 'La contraseña de aplicación tiene 16 letras')),
  /**
   * Addresses or patterns (`*@empresa.cl`) Claude may send to. Empty: it reads, organizes
   * and writes drafts, but never sends.
   */
  allowedRecipients: z.array(recipientPattern).max(20).default([]),
});

export const httpConnectorSchema = z.object({
  template: z.literal('http'),
  name: connectorNameSchema,
  url: z
    .url('URL inválida')
    .refine((url) => /^https?:\/\//.test(url), 'La URL debe empezar con https://')
    .refine((url) => !/^https?:\/\/[^/]*@/.test(url), 'Pon las credenciales en un encabezado'),
  headers: z.array(headerSchema).max(10).default([]),
});

export const commandConnectorSchema = z.object({
  template: z.literal('command'),
  name: connectorNameSchema,
  command: z.string().trim().min(1, 'Falta el comando').max(500),
  args: z.array(z.string().max(1000)).max(30).default([]),
  env: z.array(envSchema).max(30).default([]),
});

export const connectorInputSchema = z.discriminatedUnion('template', [
  jiraConnectorSchema,
  gmailConnectorSchema,
  httpConnectorSchema,
  commandConnectorSchema,
]);
export type ConnectorInput = z.infer<typeof connectorInputSchema>;
export type ConnectorInputRaw = z.input<typeof connectorInputSchema>;

export const connectorUpdateSchema = z.object({ enabled: z.boolean() });
export type ConnectorUpdate = z.infer<typeof connectorUpdateSchema>;

/** Secrets never leave the server: only what is not secret is shown. */
export const connectorDtoSchema = z.object({
  id: z.string(),
  name: z.string(),
  template: z.enum(CONNECTOR_TEMPLATES),
  /** The account, URL or command: what identifies it in the list. */
  summary: z.string(),
  enabled: z.boolean(),
  createdAt: z.string(),
});
export type ConnectorDto = z.infer<typeof connectorDtoSchema>;

export const connectorProbeSchema = z.object({
  ok: z.boolean(),
  /** The tools it offers, when it answered. */
  tools: z.array(z.string()),
  message: z.string(),
});
export type ConnectorProbe = z.infer<typeof connectorProbeSchema>;
