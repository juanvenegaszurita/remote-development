import { z } from 'zod';

/** Rows the panel shows from one query or table page (F32). */
export const DB_MAX_ROWS = 500;
/** Longest SQL text the console accepts. */
export const DB_SQL_MAX = 20_000;
/** A cell longer than this is cut. */
export const DB_CELL_LIMIT = 2_000;
/** Rows per page when a table is browsed. */
export const DB_PAGE_SIZE = 100;

/** `disable`: no TLS (the usual inside Coolify's network). `require`: TLS without checking the certificate. */
export const dbSslSchema = z.enum(['disable', 'require']);

const hostSchema = z
  .string()
  .trim()
  .min(1, 'Falta el host.')
  .max(253)
  .regex(
    /^[A-Za-z0-9._-]+$|^\[?[0-9A-Fa-f:.]+\]?$/,
    'El host solo lleva letras, números, punto, guion y guion bajo.',
  );

/** PUT /api/projects/:id/database */
export const databaseConfigInputSchema = z.object({
  host: hostSchema,
  port: z.number().int().min(1).max(65535).default(5432),
  database: z.string().trim().min(1, 'Falta el nombre de la base.').max(63),
  username: z.string().trim().min(1, 'Falta el usuario.').max(63),
  /** Empty or missing on an update: the saved password stays. */
  password: z.string().max(500).optional(),
  ssl: dbSslSchema.default('disable'),
});
export type DatabaseConfigInput = z.infer<typeof databaseConfigInputSchema>;

/** What the API says of the saved connection: never the password. */
export const databaseConfigSchema = z.object({
  host: z.string(),
  port: z.number().int(),
  database: z.string(),
  username: z.string(),
  ssl: dbSslSchema,
  hasPassword: z.boolean(),
  updatedAt: z.string(),
});
export type DatabaseConfig = z.infer<typeof databaseConfigSchema>;

/** GET /api/projects/:id/database */
export const databaseStatusSchema = z.object({
  configured: z.boolean(),
  config: databaseConfigSchema.nullable(),
});
export type DatabaseStatus = z.infer<typeof databaseStatusSchema>;

/** POST /api/projects/:id/database/test */
export const databaseTestSchema = z.object({
  version: z.string(),
  database: z.string(),
  user: z.string(),
  /** The user can change data or run programs on the server: the panel only reads, but it should not have such a role. */
  superuser: z.boolean(),
  /** The user has write rights on some table (the panel never writes, but this is worth knowing). */
  canWrite: z.boolean(),
});
export type DatabaseTest = z.infer<typeof databaseTestSchema>;

/** One table or view (GET /api/projects/:id/database/tables). */
export const dbTableSchema = z.object({
  schema: z.string(),
  name: z.string(),
  kind: z.enum(['table', 'view', 'materialized', 'partitioned', 'foreign']),
  /** From the statistics of Postgres: approximate, and -1 until it analyzes the table. */
  estimatedRows: z.number(),
  bytes: z.number(),
});
export type DbTable = z.infer<typeof dbTableSchema>;
export const dbTablesSchema = z.object({ tables: z.array(dbTableSchema), truncated: z.boolean() });
export type DbTables = z.infer<typeof dbTablesSchema>;

export const dbColumnSchema = z.object({
  name: z.string(),
  type: z.string().optional(),
  nullable: z.boolean().optional(),
});

/** Rows as text (or null), in the order of the columns. */
export const dbResultSchema = z.object({
  columns: z.array(dbColumnSchema),
  rows: z.array(z.array(z.string().nullable())),
  /** There were more rows than the panel shows, or a cell was cut. */
  truncated: z.boolean(),
  durationMs: z.number(),
});
export type DbResult = z.infer<typeof dbResultSchema>;

/** GET /api/projects/:id/database/table?schema=&name=&page= */
export const dbTableDataSchema = dbResultSchema.extend({
  schema: z.string(),
  name: z.string(),
  page: z.number().int(),
  pageSize: z.number().int(),
  /** The page is full, so a next one probably exists. */
  hasMore: z.boolean(),
});
export type DbTableData = z.infer<typeof dbTableDataSchema>;

/** POST /api/projects/:id/database/query */
export const dbQueryInputSchema = z.object({ sql: z.string().min(1).max(DB_SQL_MAX) });
