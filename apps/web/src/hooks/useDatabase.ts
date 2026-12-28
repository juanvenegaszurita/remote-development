import {
  databaseStatusSchema,
  databaseTestSchema,
  dbRowUpdateResultSchema,
  dbResultSchema,
  dbTableDataSchema,
  dbTablesSchema,
  type DatabaseConfigInput,
  type DatabaseStatus,
  type DatabaseTest,
  type DbResult,
  type DbRowUpdateInput,
  type DbTableData,
  type DbTables,
} from '@devpod/shared';
import { api } from '../api.js';

const base = (projectId: string) => `/api/projects/${encodeURIComponent(projectId)}/database`;

/** The PostgreSQL of a project, read only (F32). Nothing here ever gets the password back. */
export const databaseApi = {
  status: (projectId: string): Promise<DatabaseStatus> =>
    api(base(projectId), databaseStatusSchema),
  save: (projectId: string, input: DatabaseConfigInput): Promise<DatabaseStatus> =>
    api(base(projectId), databaseStatusSchema, { method: 'PUT', body: input }),
  /** The read-only mode on or off (admins). */
  setReadOnly: (projectId: string, readOnly: boolean): Promise<DatabaseStatus> =>
    api(base(projectId), databaseStatusSchema, { method: 'PATCH', body: { readOnly } }),
  remove: (projectId: string): Promise<DatabaseStatus> =>
    api(base(projectId), databaseStatusSchema, { method: 'DELETE' }),
  test: (projectId: string): Promise<DatabaseTest> =>
    api(`${base(projectId)}/test`, databaseTestSchema, { method: 'POST' }),
  tables: (projectId: string): Promise<DbTables> =>
    api(`${base(projectId)}/tables`, dbTablesSchema),
  table: (projectId: string, schema: string, name: string, page: number): Promise<DbTableData> =>
    api(
      `${base(projectId)}/table?schema=${encodeURIComponent(schema)}&name=${encodeURIComponent(name)}&page=${page}`,
      dbTableDataSchema,
    ),
  /** Changes one cell of one row (F34); it is saved only with `commit: true`. */
  updateRow: (projectId: string, input: DbRowUpdateInput) =>
    api(`${base(projectId)}/table/row`, dbRowUpdateResultSchema, { method: 'POST', body: input }),
  /** `commit` only matters for a statement that changes data: without it, it is run and undone. */
  query: (projectId: string, sql: string, commit?: boolean): Promise<DbResult> =>
    api(`${base(projectId)}/query`, dbResultSchema, {
      method: 'POST',
      body: { sql, ...(commit === undefined ? {} : { commit }) },
    }),
};
