import { z } from 'zod';

/** Rows the panel shows from one query or table page (F32). */
export const DB_MAX_ROWS = 500;
/** Longest SQL text the console accepts. */
export const DB_SQL_MAX = 50_000;
/** Statements one script may have (F34). */
export const DB_SCRIPT_STATEMENTS = 50;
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
  /** On (the default): the panel only reads. Off (F33): admins can run statements that change data. */
  readOnly: z.boolean().default(true),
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
  readOnly: z.boolean(),
  updatedAt: z.string(),
});
export type DatabaseConfig = z.infer<typeof databaseConfigSchema>;

/** PATCH /api/projects/:id/database: turn the read-only mode on or off (F33). */
export const databaseModeInputSchema = z.object({ readOnly: z.boolean() });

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
  /** Only for a statement that changes data (F33): what Postgres ran, and how many rows. */
  command: z.string().nullable().optional(),
  /** A script of several statements (F34): what each one did, in order. */
  statements: z
    .array(z.object({ command: z.string().nullable(), rowCount: z.number().nullable() }))
    .optional(),
  rowCount: z.number().nullable().optional(),
  /** `true`: saved. `false`: it ran and was undone (a trial). Missing: it only read. */
  committed: z.boolean().optional(),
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
  /** The columns of its primary key; none for a view or a table without one (F34). */
  primaryKey: z.array(z.string()),
});
export type DbTableData = z.infer<typeof dbTableDataSchema>;

/** POST /api/projects/:id/database/query */
export const dbQueryInputSchema = z.object({
  sql: z.string().min(1).max(DB_SQL_MAX),
  /**
   * For a statement that changes data (F33): `true` saves it; anything else runs it and undoes it,
   * to see what it would do. A reading query ignores it.
   */
  commit: z.boolean().optional(),
});

/** POST /api/projects/:id/database/table/row: change one cell of one row (F34). */
export const dbRowUpdateInputSchema = z.object({
  schema: z.string().min(1).max(200),
  name: z.string().min(1).max(200),
  /** Its primary key: every column of it, as the table showed it. */
  key: z.record(z.string(), z.string()),
  column: z.string().min(1).max(200),
  /** The new value as text; null is NULL. */
  value: z.string().max(100_000).nullable(),
  /** `true` saves it; anything else runs it and undoes it. */
  commit: z.boolean().optional(),
});
export type DbRowUpdateInput = z.infer<typeof dbRowUpdateInputSchema>;

export const dbRowUpdateResultSchema = z.object({
  rowCount: z.number().int(),
  committed: z.boolean(),
});
export type DbRowUpdateResult = z.infer<typeof dbRowUpdateResultSchema>;
