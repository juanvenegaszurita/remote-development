import { lazy, Suspense, useEffect, useState, type FormEvent } from 'react';
import type { DatabaseConfig, DatabaseStatus } from '@devpod/shared';
import { ApiError } from '../api.js';
import { parsePostgresUrl } from '../files/postgresUrl.js';
import { databaseApi } from '../hooks/useDatabase.js';
import { ConfirmDialog } from './ConfirmDialog.js';
import { Modal } from './Modal.js';

// The explorer loads when it is opened.
const DatabaseExplorer = lazy(() =>
  import('./DatabaseExplorer.js').then((module) => ({ default: module.DatabaseExplorer })),
);

type State =
  | { status: 'loading' }
  | { status: 'ready'; data: DatabaseStatus }
  | { status: 'error'; message: string };

const messageOf = (error: unknown, fallback: string): string =>
  error instanceof ApiError ? error.message : fallback;

/**
 * The project's PostgreSQL (F32), in the Preview tab: who it is, a way to browse it, and (for
 * admins) to connect or disconnect it. It reads only.
 */
export function DatabaseCard({ projectId, isAdmin }: { projectId: string; isAdmin: boolean }) {
  const [state, setState] = useState<State>({ status: 'loading' });
  const [form, setForm] = useState(false);
  const [exploring, setExploring] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [enabling, setEnabling] = useState(false);
  const [modeError, setModeError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    databaseApi.status(projectId).then(
      (data) => current && setState({ status: 'ready', data }),
      (error: unknown) =>
        current &&
        setState({
          status: 'error',
          message: messageOf(error, 'No se pudo leer la base de datos.'),
        }),
    );
    return () => {
      current = false;
    };
  }, [projectId]);

  const config = state.status === 'ready' ? state.data.config : null;

  return (
    <section aria-label="Base de datos" className="flex flex-col gap-2">
      <h3 className="text-xs font-medium tracking-wide text-zinc-500 uppercase">Base de datos</h3>
      {state.status === 'loading' && <p className="text-sm text-zinc-500">Cargando…</p>}
      {state.status === 'error' && <p className="text-sm text-red-300">{state.message}</p>}
      {state.status === 'ready' && config === null && (
        <div className="rounded-xl p-4 ring-1 ring-zinc-800">
          <p className="text-sm text-zinc-400">
            Este proyecto no tiene una base de datos PostgreSQL conectada.
          </p>
          {isAdmin ? (
            <button
              type="button"
              onClick={() => setForm(true)}
              className="mt-3 rounded-xl bg-zinc-100 px-4 py-2.5 text-sm font-medium text-zinc-900 hover:bg-white"
            >
              Conectar base de datos
            </button>
          ) : (
            <p className="mt-2 text-xs text-zinc-500">Un administrador puede conectarla.</p>
          )}
        </div>
      )}
      {config !== null && (
        <div className="rounded-xl p-4 ring-1 ring-zinc-800">
          <p className="font-mono text-sm break-all text-zinc-200">
            {config.database}
            <span className="text-zinc-500">
              {' '}
              en {config.host}:{config.port} · {config.username}
            </span>
          </p>
          <p className={`mt-1 text-xs ${config.readOnly ? 'text-zinc-500' : 'text-red-300'}`}>
            PostgreSQL · {config.readOnly ? 'solo lectura' : 'escritura activada'}
          </p>
          {isAdmin && (
            <label className="mt-3 flex items-center gap-2 text-sm text-zinc-300">
              <input
                type="checkbox"
                role="switch"
                checked={config.readOnly}
                onChange={() => {
                  setModeError(null);
                  if (config.readOnly) {
                    // Turning writes on is asked for; turning them off is not.
                    setEnabling(true);
                    return;
                  }
                  databaseApi.setReadOnly(projectId, true).then(
                    (data) => setState({ status: 'ready', data }),
                    (error: unknown) =>
                      setModeError(messageOf(error, 'No se pudo cambiar el modo.')),
                  );
                }}
                className="size-4"
              />
              Modo solo lectura
            </label>
          )}
          {modeError && (
            <p role="alert" className="mt-2 text-sm text-red-300">
              {modeError}
            </p>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setExploring(true)}
              className="rounded-xl bg-zinc-100 px-4 py-2 text-sm font-medium text-zinc-900 hover:bg-white"
            >
              Explorar
            </button>
            {isAdmin && (
              <>
                <button
                  type="button"
                  onClick={() => setForm(true)}
                  className="rounded-xl px-3 py-2 text-sm text-zinc-300 ring-1 ring-zinc-700 hover:text-zinc-100"
                >
                  Editar conexión
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRemoveError(null);
                    setRemoving(true);
                  }}
                  className="rounded-xl px-3 py-2 text-sm text-red-300 ring-1 ring-red-500/30 hover:bg-red-500/10"
                >
                  Desconectar
                </button>
              </>
            )}
          </div>
        </div>
      )}
      {form && (
        <ConnectForm
          projectId={projectId}
          current={config}
          onSaved={(data) => {
            setState({ status: 'ready', data });
            setForm(false);
          }}
          onClose={() => setForm(false)}
        />
      )}
      {exploring && config !== null && (
        <Suspense fallback={null}>
          <DatabaseExplorer
            projectId={projectId}
            config={config}
            onClose={() => setExploring(false)}
          />
        </Suspense>
      )}
      {enabling && (
        <ConfirmDialog
          title="¿Desactivar el modo solo lectura?"
          confirmLabel="Activar escritura"
          busyLabel="Activando…"
          busy={false}
          error={modeError}
          onConfirm={() => {
            databaseApi.setReadOnly(projectId, false).then(
              (data) => {
                setState({ status: 'ready', data });
                setEnabling(false);
              },
              (error: unknown) => setModeError(messageOf(error, 'No se pudo cambiar el modo.')),
            );
          }}
          onCancel={() => setEnabling(false)}
        >
          <strong>Cualquier persona con acceso a este proyecto</strong> podrá ejecutar desde la
          consola consultas y scripts que <strong>cambian datos</strong> (INSERT, UPDATE, DELETE,
          CREATE, DROP…) y editar celdas de las tablas. Cada cambio pide confirmación y las
          consultas se pueden probar sin guardar, pero lo que se guarda no se puede deshacer desde
          aquí. Usa un usuario de la base de datos con los permisos mínimos.
        </ConfirmDialog>
      )}
      {removing && (
        <ConfirmDialog
          title="¿Desconectar la base de datos?"
          confirmLabel="Desconectar"
          busyLabel="Desconectando…"
          busy={false}
          error={removeError}
          onConfirm={() => {
            databaseApi.remove(projectId).then(
              (data) => {
                setState({ status: 'ready', data });
                setRemoving(false);
              },
              (error: unknown) => setRemoveError(messageOf(error, 'No se pudo desconectar.')),
            );
          }}
          onCancel={() => setRemoving(false)}
        >
          Se borran los datos de conexión guardados (incluida la contraseña). La base de datos no se
          toca.
        </ConfirmDialog>
      )}
    </section>
  );
}

const field =
  'mt-1 w-full rounded-lg bg-zinc-950 px-3 py-2.5 text-sm text-zinc-100 ring-1 ring-zinc-700 outline-none focus:ring-sky-500';

/** Connection data. A URL pasted from Coolify fills the fields and is not kept. */
function ConnectForm(props: {
  projectId: string;
  current: DatabaseConfig | null;
  onSaved: (data: DatabaseStatus) => void;
  onClose: () => void;
}) {
  const { current } = props;
  const [host, setHost] = useState(current?.host ?? '');
  const [port, setPort] = useState(String(current?.port ?? 5432));
  const [database, setDatabase] = useState(current?.database ?? '');
  const [username, setUsername] = useState(current?.username ?? '');
  const [password, setPassword] = useState('');
  const [ssl, setSsl] = useState<'disable' | 'require'>(current?.ssl ?? 'disable');
  const [readOnly, setReadOnly] = useState(current?.readOnly ?? true);
  const [pasted, setPasted] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; field?: string } | null>(null);

  const paste = (text: string) => {
    const parsed = parsePostgresUrl(text);
    if (!parsed) {
      setPasted(text);
      return;
    }
    setHost(parsed.host);
    setPort(String(parsed.port));
    setDatabase(parsed.database);
    setUsername(parsed.username);
    setPassword(parsed.password);
    // The URL has the password in it: it is not kept in the field.
    setPasted('');
  };

  const send = async (event: FormEvent) => {
    event.preventDefault();
    event.stopPropagation();
    setBusy(true);
    setError(null);
    try {
      const data = await databaseApi.save(props.projectId, {
        host,
        port: Number(port),
        database,
        username,
        ssl,
        readOnly,
        ...(password === '' ? {} : { password }),
      });
      props.onSaved(data);
    } catch (failure) {
      setError(
        failure instanceof ApiError
          ? { message: failure.message, ...(failure.field ? { field: failure.field } : {}) }
          : { message: 'No se pudo guardar.' },
      );
      setBusy(false);
    }
  };

  const mark = (name: string) => (error?.field === name ? 'ring-red-500' : '');
  return (
    <Modal title="Base de datos PostgreSQL" onClose={props.onClose} busy={busy}>
      <form onSubmit={(event) => void send(event)} className="space-y-3">
        <label className="block text-sm text-zinc-300">
          Pegar la URL de conexión de Coolify
          <input
            value={pasted}
            onChange={(event) => paste(event.target.value)}
            placeholder="postgres://usuario:clave@host:5432/base"
            autoComplete="off"
            spellCheck={false}
            className={`${field} font-mono`}
          />
        </label>
        <p className="text-xs text-zinc-500">
          Usa la URL interna (Coolify → tu base de datos → «Postgres URL (internal)»). Llena los
          campos de abajo; la URL no se guarda.
        </p>
        <div className="grid grid-cols-3 gap-2">
          <label className="col-span-2 block text-sm text-zinc-300">
            Host
            <input
              value={host}
              onChange={(event) => setHost(event.target.value)}
              spellCheck={false}
              className={`${field} font-mono ${mark('host')}`}
            />
          </label>
          <label className="block text-sm text-zinc-300">
            Puerto
            <input
              value={port}
              inputMode="numeric"
              onChange={(event) => setPort(event.target.value)}
              className={`${field} font-mono ${mark('port')}`}
            />
          </label>
        </div>
        <label className="block text-sm text-zinc-300">
          Base de datos
          <input
            value={database}
            onChange={(event) => setDatabase(event.target.value)}
            spellCheck={false}
            className={`${field} font-mono ${mark('database')}`}
          />
        </label>
        <label className="block text-sm text-zinc-300">
          Usuario
          <input
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            spellCheck={false}
            autoComplete="off"
            className={`${field} font-mono ${mark('username')}`}
          />
        </label>
        <label className="block text-sm text-zinc-300">
          Contraseña
          <input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder={current?.hasPassword ? '(sin cambios)' : ''}
            autoComplete="new-password"
            className={`${field} font-mono`}
          />
        </label>
        <label className="block text-sm text-zinc-300">
          Conexión segura (TLS)
          <select
            value={ssl}
            onChange={(event) => setSsl(event.target.value === 'require' ? 'require' : 'disable')}
            className={field}
          >
            <option value="disable">Desactivada (lo normal dentro de la red de Coolify)</option>
            <option value="require">Requerida (sin verificar el certificado)</option>
          </select>
        </label>
        <label className="flex items-start gap-2 text-sm text-zinc-300">
          <input
            type="checkbox"
            checked={readOnly}
            onChange={(event) => setReadOnly(event.target.checked)}
            className="mt-1 size-4"
          />
          <span>
            Solo lectura (recomendado)
            <span className="block text-xs text-zinc-500">
              Sin marcar, cualquier persona con acceso al proyecto puede cambiar datos.
            </span>
          </span>
        </label>
        <p className="rounded-lg bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          Lo más seguro es un usuario de <strong>solo lectura</strong> en la base de datos: un
          usuario con permisos de escritura o un superusuario sigue siendo un riesgo. El pod de
          DevPod tiene que estar en la misma red de Docker que la base de datos.
        </p>
        {error && (
          <p role="alert" className="text-sm text-red-300">
            {error.message}
          </p>
        )}
        <div className="flex justify-end">
          <button
            type="submit"
            disabled={busy}
            className="rounded-xl bg-sky-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-sky-500 disabled:opacity-50"
          >
            {busy ? 'Guardando…' : 'Guardar'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
