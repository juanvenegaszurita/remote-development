import { useEffect, useRef, useState } from 'react';
import type { DatabaseConfig, DatabaseTest, DbResult, DbTable } from '@devpod/shared';
import { ApiError } from '../api.js';
import { isReadingSql } from '../files/sqlKind.js';
import { databaseApi } from '../hooks/useDatabase.js';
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
export function ResultGrid({ columns, rows }: Pick<DbResult, 'columns' | 'rows'>) {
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
                  {cell === null ? <span className="text-zinc-600 italic">NULL</span> : cell}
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
  /** Only an admin runs statements that change data (F33). */
  isAdmin: boolean;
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
            <strong>Modo escritura activado.</strong>{' '}
            {props.isAdmin
              ? 'Las consultas que cambian datos se guardan de inmediato si las confirmas; también puedes probarlas sin guardar.'
              : 'Solo un administrador puede ejecutar consultas que cambian datos; tú solo lees.'}
          </p>
        )}
        <div className="min-h-0 flex-1 overflow-auto">
          {tab === 'tables' ? (
            open ? (
              <TableView projectId={projectId} table={open} onBack={() => setOpen(null)} />
            ) : (
              <TableList projectId={projectId} onOpen={setOpen} />
            )
          ) : (
            <QueryConsole
              projectId={projectId}
              canWrite={!props.config.readOnly && props.isAdmin}
            />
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
  onBack: () => void;
}) {
  const { projectId, table } = props;
  const [page, setPage] = useState(0);
  const state = useRemote(`table:${projectId}:${table.schema}.${table.name}:${page}`, () =>
    databaseApi.table(projectId, table.schema, table.name, page),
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
        <>
          <ResultGrid columns={state.data.columns} rows={state.data.rows} />
          <div className="flex items-center gap-2 text-xs text-zinc-500">
            <button
              type="button"
              disabled={page === 0}
              onClick={() => setPage((n) => n - 1)}
              className="rounded-lg px-2.5 py-1 ring-1 ring-zinc-700 enabled:hover:text-zinc-100 disabled:opacity-40"
            >
              Anterior
            </button>
            <span>
              Página {page + 1} · {state.data.rows.length} filas
            </span>
            <button
              type="button"
              disabled={!state.data.hasMore}
              onClick={() => setPage((n) => n + 1)}
              className="rounded-lg px-2.5 py-1 ring-1 ring-zinc-700 enabled:hover:text-zinc-100 disabled:opacity-40"
            >
              Siguiente
            </button>
            {state.data.truncated && !state.data.hasMore && <span>Hay celdas recortadas.</span>}
          </div>
        </>
      )}
    </div>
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
  const reads = isReadingSql(sql);
  // A statement that changes data is asked about before it is saved.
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
          {canWrite ? 'una sentencia por consulta' : 'solo lectura (SELECT, WITH, SHOW, EXPLAIN)'} ·
          máx. 500 filas y 10 s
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
          title="¿Ejecutar y guardar?"
          confirmLabel="Ejecutar y guardar"
          busyLabel="Ejecutando…"
          busy={false}
          error={null}
          onConfirm={() => send(true)}
          onCancel={() => setConfirming(false)}
        >
          <p>
            Esta consulta cambia datos y se guarda de inmediato. No se puede deshacer desde aquí.
          </p>
          <pre className="mt-2 max-h-40 overflow-auto rounded-lg bg-zinc-950 p-2 font-mono text-xs break-words whitespace-pre-wrap text-zinc-300">
            {sql.length > 600 ? `${sql.slice(0, 600)}…` : sql}
          </pre>
        </ConfirmDialog>
      )}
    </div>
  );
}
