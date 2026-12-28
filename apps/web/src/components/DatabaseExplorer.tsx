import { useEffect, useRef, useState } from 'react';
import type { DatabaseConfig, DatabaseTest, DbResult, DbTable, DbTableData } from '@devpod/shared';
import { ApiError } from '../api.js';
import { isReadingSql, splitStatements } from '../files/sqlKind.js';
import { databaseApi } from '../hooks/useDatabase.js';
import { CellEditor, type EditTarget } from './DatabaseCellEditor.js';
import { ConfirmDialog } from './ConfirmDialog.js';
import { Modal } from './Modal.js';

const errorOf = (error: unknown): string =>
  error instanceof ApiError ? error.message : 'No se pudo completar. Inténtalo de nuevo.';

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const KIND: Record<DbTable['kind'], string> = {
  table: 'tabla',
  view: 'vista',
  materialized: 'vista materializada',
  partitioned: 'tabla particionada',
  foreign: 'tabla externa',
};

/** Rows of a result, as text. A `null` is shown as NULL, not as an empty cell. */
export function ResultGrid({
  columns,
  rows,
  editable,
  onCell,
}: Pick<DbResult, 'columns' | 'rows'> & {
  /** Which columns can be edited by touching their cells (F34). */
  editable?: (column: number) => boolean;
  onCell?: (row: number, column: number) => void;
}) {
  if (columns.length === 0) return <p className="p-3 text-sm text-zinc-500">Sin columnas.</p>;
  return (
    <div className="overflow-auto rounded-lg ring-1 ring-zinc-800">
      <table className="min-w-full text-left font-mono text-xs">
        <thead className="sticky top-0 bg-zinc-900">
          <tr>
            {columns.map((column, i) => (
              <th
                key={i}
                className="border-b border-zinc-800 px-2 py-1.5 font-medium text-zinc-300"
              >
                {column.name}
                {column.type && (
                  <span className="block font-normal text-zinc-600">{column.type}</span>
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="text-zinc-300">
          {rows.length === 0 && (
            <tr>
              <td colSpan={columns.length} className="px-2 py-3 text-zinc-500">
                Sin filas.
              </td>
            </tr>
          )}
          {rows.map((row, i) => (
            <tr key={i} className="border-b border-zinc-900">
              {row.map((cell, j) => (
                <td
                  key={j}
                  title={cell ?? 'NULL'}
                  className="max-w-[22rem] truncate px-2 py-1 align-top whitespace-pre"
                >
                  {editable?.(j) && onCell ? (
                    <button
                      type="button"
                      onClick={() => onCell(i, j)}
                      aria-label={`Editar ${columns[j]?.name ?? ''} de la fila ${i + 1}`}
                      className="-mx-1 block w-full cursor-pointer rounded px-1 text-left hover:bg-sky-500/10 hover:ring-1 hover:ring-sky-500/40"
                    >
                      {cell === null ? <span className="text-zinc-600 italic">NULL</span> : cell}
                    </button>
                  ) : cell === null ? (
                    <span className="text-zinc-600 italic">NULL</span>
                  ) : (
                    cell
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type Loaded<T> =
  { status: 'loading' } | { status: 'ready'; data: T } | { status: 'error'; message: string };

/** An answer from the server, keyed: a new key shows "loading" until its own answer arrives. */
function useRemote<T>(key: string, fetcher: () => Promise<T>): Loaded<T> {
  const [state, setState] = useState<{ key: string; value: Loaded<T> } | null>(null);
  const latest = useRef(fetcher);
  useEffect(() => {
    latest.current = fetcher;
  });
  useEffect(() => {
    let current = true;
    latest.current().then(
      (data) => current && setState({ key, value: { status: 'ready', data } }),
      (error: unknown) =>
        current && setState({ key, value: { status: 'error', message: errorOf(error) } }),
    );
    return () => {
      current = false;
    };
  }, [key]);
  return state?.key === key ? state.value : { status: 'loading' };
}

/** Browse the tables of the project's PostgreSQL and run read queries (F32). */
export function DatabaseExplorer(props: {
  projectId: string;
  config: DatabaseConfig;
  onClose: () => void;
}) {
  const { projectId } = props;
  const [tab, setTab] = useState<'tables' | 'query'>('tables');
  const [open, setOpen] = useState<{ schema: string; name: string } | null>(null);
  const [check, setCheck] = useState<Loaded<DatabaseTest> | null>(null);

  const test = () => {
    setCheck({ status: 'loading' });
    databaseApi.test(projectId).then(
      (data) => setCheck({ status: 'ready', data }),
      (error: unknown) => setCheck({ status: 'error', message: errorOf(error) }),
    );
  };

  return (
    <Modal title={`${props.config.database} · PostgreSQL`} onClose={props.onClose} large>
      <div className="flex h-full min-h-0 flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              ['tables', 'Tablas'],
              ['query', 'Consulta'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={tab === id}
              onClick={() => setTab(id)}
              className="rounded-lg px-3 py-1.5 text-sm text-zinc-400 ring-1 ring-zinc-800 aria-pressed:bg-zinc-800 aria-pressed:text-zinc-100"
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            onClick={test}
            className="ml-auto rounded-lg px-3 py-1.5 text-sm text-zinc-400 ring-1 ring-zinc-800 hover:text-zinc-100"
          >
            Probar conexión
          </button>
        </div>
        {check?.status === 'loading' && <p className="text-xs text-zinc-500">Probando…</p>}
        {check?.status === 'error' && (
          <p role="alert" className="text-sm text-red-300">
            {check.message}
          </p>
        )}
        {check?.status === 'ready' && <TestNotice test={check.data} />}
        {!props.config.readOnly && (
          <p role="status" className="rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-200">
            <strong>Modo escritura activado.</strong> Cualquier persona con acceso al proyecto puede
            ejecutar consultas y scripts que cambian datos, y editar celdas de las tablas. Cada
            cambio pide confirmación; las consultas también se pueden probar sin guardar.
          </p>
        )}
        <div className="min-h-0 flex-1 overflow-auto">
          {tab === 'tables' ? (
            open ? (
              <TableView
                projectId={projectId}
                table={open}
                canEdit={!props.config.readOnly}
                onBack={() => setOpen(null)}
              />
            ) : (
              <TableList projectId={projectId} onOpen={setOpen} />
            )
          ) : (
            <QueryConsole projectId={projectId} canWrite={!props.config.readOnly} />
          )}
        </div>
      </div>
    </Modal>
  );
}

function TestNotice({ test }: { test: DatabaseTest }) {
  const risky = test.superuser || test.canWrite;
  return (
    <div
      role="status"
      className={`rounded-lg px-3 py-2 text-xs ${risky ? 'bg-amber-500/10 text-amber-200' : 'bg-emerald-500/10 text-emerald-200'}`}
    >
      <p>
        Conectado como <span className="font-mono">{test.user}</span> a{' '}
        <span className="font-mono">{test.database}</span>. {test.version}
      </p>
      {test.superuser && (
        <p className="mt-1">
          Este usuario es <strong>superusuario</strong>. El panel solo lee, pero usa un usuario de
          solo lectura.
        </p>
      )}
      {!test.superuser && test.canWrite && (
        <p className="mt-1">
          Este usuario puede <strong>escribir</strong> en alguna tabla. El panel no lo hará, pero
          conviene darle solo permisos de lectura.
        </p>
      )}
    </div>
  );
}

function TableList(props: {
  projectId: string;
  onOpen: (table: { schema: string; name: string }) => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const state = useRemote(`tables:${props.projectId}:${attempt}`, () =>
    databaseApi.tables(props.projectId),
  );
  const load = () => setAttempt((n) => n + 1);

  if (state.status === 'loading')
    return <p className="p-2 text-sm text-zinc-500">Cargando tablas…</p>;
  if (state.status === 'error') {
    return (
      <div className="space-y-2 p-2">
        <p role="alert" className="text-sm text-red-300">
          {state.message}
        </p>
        <button type="button" onClick={load} className="text-sm text-zinc-300 underline">
          Reintentar
        </button>
      </div>
    );
  }
  const { tables, truncated } = state.data;
  if (tables.length === 0) return <p className="p-2 text-sm text-zinc-500">No hay tablas.</p>;
  return (
    <ul className="divide-y divide-zinc-900 rounded-lg ring-1 ring-zinc-800">
      {tables.map((table) => (
        <li key={`${table.schema}.${table.name}`}>
          <button
            type="button"
            onClick={() => props.onOpen({ schema: table.schema, name: table.name })}
            className="flex w-full items-center gap-2 px-3 py-2.5 text-left hover:bg-zinc-900"
          >
            <span className="min-w-0 flex-1 truncate font-mono text-sm text-zinc-200">
              {table.schema !== 'public' && <span className="text-zinc-500">{table.schema}.</span>}
              {table.name}
            </span>
            <span className="shrink-0 text-xs text-zinc-500">
              {KIND[table.kind]}
              {table.estimatedRows >= 0 &&
                ` · ~${table.estimatedRows.toLocaleString('es')} filas`}{' '}
              · {formatSize(table.bytes)}
            </span>
          </button>
        </li>
      ))}
      {truncated && (
        <li className="px-3 py-2 text-xs text-zinc-500">
          Hay más tablas: se muestran las primeras.
        </li>
      )}
    </ul>
  );
}

function TableView(props: {
  projectId: string;
  table: { schema: string; name: string };
  /** Write mode is on: a cell can be edited (F34). */
  canEdit: boolean;
  onBack: () => void;
}) {
  const { projectId, table } = props;
  const [page, setPage] = useState(0);
  // A new number reads the page again after a change was saved.
  const [version, setVersion] = useState(0);
  const [editing, setEditing] = useState<EditTarget | null>(null);
  const state = useRemote(
    `table:${projectId}:${table.schema}.${table.name}:${page}:${version}`,
    () => databaseApi.table(projectId, table.schema, table.name, page),
  );

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={props.onBack}
          className="rounded-lg px-2.5 py-1 text-sm text-zinc-300 ring-1 ring-zinc-700 hover:text-zinc-100"
        >
          ← Tablas
        </button>
        <span className="font-mono text-sm text-zinc-200">
          {table.schema}.{table.name}
        </span>
      </div>
      {state.status === 'loading' && <p className="text-sm text-zinc-500">Cargando…</p>}
      {state.status === 'error' && (
        <p role="alert" className="text-sm text-red-300">
          {state.message}
        </p>
      )}
      {state.status === 'ready' && (
        <TableData
          data={state.data}
          page={page}
          canEdit={props.canEdit}
          onPage={setPage}
          onEdit={(target) => setEditing({ ...target, schema: table.schema, table: table.name })}
        />
      )}
      {editing && (
        <CellEditor
          projectId={projectId}
          target={editing}
          onSaved={() => {
            setEditing(null);
            setVersion((n) => n + 1);
          }}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}

function TableData(props: {
  data: DbTableData;
  page: number;
  canEdit: boolean;
  onPage: (page: number) => void;
  onEdit: (target: Omit<EditTarget, 'schema' | 'table'>) => void;
}) {
  const { data, page } = props;
  const names = data.columns.map((column) => column.name);
  const keyIndexes = data.primaryKey.map((column) => names.indexOf(column));
  // A row is found by its primary key: without one, nothing is edited.
  const editable = props.canEdit && data.primaryKey.length > 0 && keyIndexes.every((i) => i >= 0);
  return (
    <>
      {props.canEdit && !editable && (
        <p role="status" className="text-xs text-zinc-500">
          Esta tabla no tiene clave primaria (o es una vista): no se puede editar desde aquí.
        </p>
      )}
      {editable && (
        <p className="text-xs text-zinc-500">
          Toca una celda para editarla (la clave primaria no se edita). Pide confirmación antes de
          guardar.
        </p>
      )}
      <ResultGrid
        columns={data.columns}
        rows={data.rows}
        {...(editable
          ? {
              editable: (column: number) => !data.primaryKey.includes(names[column] ?? ''),
              onCell: (row: number, column: number) => {
                const key: Record<string, string> = {};
                for (const [n, index] of keyIndexes.entries()) {
                  key[data.primaryKey[n] ?? ''] = data.rows[row]?.[index] ?? '';
                }
                const info = data.columns[column];
                props.onEdit({
                  column: info?.name ?? '',
                  type: info?.type,
                  nullable: info?.nullable,
                  current: data.rows[row]?.[column] ?? null,
                  key,
                });
              },
            }
          : {})}
      />
      <div className="flex items-center gap-2 text-xs text-zinc-500">
        <button
          type="button"
          disabled={page === 0}
          onClick={() => props.onPage(page - 1)}
          className="rounded-lg px-2.5 py-1 ring-1 ring-zinc-700 enabled:hover:text-zinc-100 disabled:opacity-40"
        >
          Anterior
        </button>
        <span>
          Página {page + 1} · {data.rows.length} filas
        </span>
        <button
          type="button"
          disabled={!data.hasMore}
          onClick={() => props.onPage(page + 1)}
          className="rounded-lg px-2.5 py-1 ring-1 ring-zinc-700 enabled:hover:text-zinc-100 disabled:opacity-40"
        >
          Siguiente
        </button>
        {data.truncated && !data.hasMore && <span>Hay celdas recortadas.</span>}
      </div>
    </>
  );
}

function QueryConsole({ projectId, canWrite }: { projectId: string; canWrite: boolean }) {
  const [sql, setSql] = useState('SELECT now();');
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<Loaded<DbResult> | null>(null);
  const [confirming, setConfirming] = useState(false);

  const send = (commit?: boolean) => {
    setRunning(true);
    setConfirming(false);
    databaseApi
      .query(projectId, sql, commit)
      .then(
        (data) => setResult({ status: 'ready', data }),
        (error: unknown) => setResult({ status: 'error', message: errorOf(error) }),
      )
      .finally(() => setRunning(false));
  };
  // One reading statement is a plain query; a script, or anything that changes data, is not.
  const parts = splitStatements(sql);
  const reads = parts.length <= 1 && (parts.length === 0 || isReadingSql(parts[0] ?? ''));
  // What changes data is asked about before it is saved.
  const run = () => {
    if (running || sql.trim() === '') return;
    if (canWrite && !reads) setConfirming(true);
    else send();
  };
  const trial = () => {
    if (!running && sql.trim() !== '') send(false);
  };

  return (
    <div className="space-y-2">
      <textarea
        value={sql}
        onChange={(event) => setSql(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            run();
          }
        }}
        rows={6}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        aria-label="Consulta SQL"
        className="w-full rounded-lg bg-zinc-950 p-3 font-mono text-sm text-zinc-100 ring-1 ring-zinc-700 outline-none focus:ring-sky-500"
      />
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={run}
          disabled={running || sql.trim() === ''}
          className={`rounded-xl px-4 py-2 text-sm font-medium text-white disabled:opacity-50 ${
            canWrite && !reads ? 'bg-red-600 hover:bg-red-500' : 'bg-sky-600 hover:bg-sky-500'
          }`}
        >
          {running ? 'Ejecutando…' : canWrite && !reads ? 'Ejecutar y guardar' : 'Ejecutar'}
        </button>
        {canWrite && !reads && (
          <button
            type="button"
            onClick={trial}
            disabled={running}
            className="rounded-xl px-3 py-2 text-sm text-zinc-200 ring-1 ring-zinc-600 hover:text-white disabled:opacity-50"
          >
            Probar sin guardar
          </button>
        )}
        <span className="text-xs text-zinc-500">
          Ctrl+Enter ·{' '}
          {canWrite
            ? 'puedes pegar un script con varias sentencias'
            : 'solo lectura (SELECT, WITH, SHOW, EXPLAIN)'}{' '}
          · máx. 500 filas y 10 s
        </span>
      </div>
      {result?.status === 'error' && (
        <p role="alert" className="text-sm break-words text-red-300">
          {result.message}
        </p>
      )}
      {result?.status === 'ready' && (
        <>
          {result.data.committed !== undefined && (
            <p
              role="status"
              className={`rounded-lg px-3 py-2 text-sm ${
                result.data.committed
                  ? 'bg-emerald-500/10 text-emerald-200'
                  : 'bg-amber-500/10 text-amber-200'
              }`}
            >
              {result.data.command ?? 'Sentencia'}
              {typeof result.data.rowCount === 'number' &&
                ` · ${result.data.rowCount} ${result.data.rowCount === 1 ? 'fila afectada' : 'filas afectadas'}`}
              {' · '}
              {result.data.committed ? 'guardado' : 'no se guardó (se deshizo): así se vería'}
            </p>
          )}
          {result.data.statements && (
            <ol className="list-inside list-decimal space-y-0.5 rounded-lg bg-zinc-900 px-3 py-2 font-mono text-xs text-zinc-300">
              {result.data.statements.map((statement, i) => (
                <li key={i}>
                  {statement.command ?? 'Sentencia'}
                  {typeof statement.rowCount === 'number' && ` · ${statement.rowCount} filas`}
                </li>
              ))}
            </ol>
          )}
          {result.data.columns.length > 0 && (
            <ResultGrid columns={result.data.columns} rows={result.data.rows} />
          )}
          <p className="text-xs text-zinc-500">
            {result.data.rows.length} filas · {result.data.durationMs} ms
            {result.data.truncated && ' · hay más filas o celdas recortadas'}
          </p>
        </>
      )}
      {confirming && (
        <ConfirmDialog
          title={parts.length > 1 ? '¿Ejecutar el script y guardar?' : '¿Ejecutar y guardar?'}
          confirmLabel="Ejecutar y guardar"
          busyLabel="Ejecutando…"
          busy={false}
          error={null}
          onConfirm={() => send(true)}
          onCancel={() => setConfirming(false)}
        >
          <p>
            {parts.length > 1
              ? `Este script tiene ${parts.length} sentencias y se ejecuta en una sola transacción: si una falla, no se guarda ninguna. `
              : 'Esta consulta cambia datos. '}
            Se guarda de inmediato y no se puede deshacer desde aquí.
          </p>
          <pre className="mt-2 max-h-40 overflow-auto rounded-lg bg-zinc-950 p-2 font-mono text-xs break-words whitespace-pre-wrap text-zinc-300">
            {sql.length > 600 ? `${sql.slice(0, 600)}…` : sql}
          </pre>
        </ConfirmDialog>
      )}
    </div>
  );
}
