import {
  databaseStatusSchema,
  databaseTestSchema,
  dbResultSchema,
  dbTableDataSchema,
  dbTablesSchema,
  type DatabaseConfigInput,
  type DatabaseStatus,
  type DatabaseTest,
  type DbResult,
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
  query: (projectId: string, sql: string): Promise<DbResult> =>
    api(`${base(projectId)}/query`, dbResultSchema, { method: 'POST', body: { sql } }),
};
