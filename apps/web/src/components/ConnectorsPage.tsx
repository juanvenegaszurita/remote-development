import { useCallback, useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import {
  ADMIN_CONNECTOR_TEMPLATES,
  connectorDtoSchema,
  connectorProbeSchema,
  type ConnectorDto,
  type ConnectorInputRaw,
  type ConnectorProbe,
  type ConnectorTemplate,
  type CurrentUser,
} from '@devpod/shared';
import { z } from 'zod';
import { api, ApiError } from '../api.js';
import { ConfirmDialog } from './ConfirmDialog.js';
import { inputClass } from './NewProjectForm.js';

export const templateLabels: Record<ConnectorTemplate, string> = {
  jira: 'Jira',
  gmail: 'Gmail',
  http: 'Servidor MCP por URL',
  command: 'Comando local',
};

const message = (error: unknown, fallback: string) =>
  error instanceof ApiError ? error.message : fallback;

const probeConnector = (id: string) =>
  api(`/api/connectors/${encodeURIComponent(id)}/probe`, connectorProbeSchema, { method: 'POST' });

/**
 * Each person's MCP connectors (F12), like Claude's: the chat turns they send can use the
 * enabled ones. Jira and Gmail for everyone; a server by URL or a local command for admins.
 */
export function ConnectorsPage({ user }: { user: CurrentUser }) {
  const [connectors, setConnectors] = useState<ConnectorDto[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  /** The probe of a connector just added, shown on its row. */
  const [firstProbe, setFirstProbe] = useState<{ id: string; probe: ConnectorProbe } | null>(null);
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    api('/api/connectors', z.array(connectorDtoSchema), { signal: controller.signal }).then(
      (list) => {
        setConnectors(list);
        setLoadError(null);
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setLoadError(message(error, 'No se pudo cargar la lista.'));
        }
      },
    );
    return () => controller.abort();
  }, [version]);

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-2xl space-y-6 px-4 py-6 lg:px-6 lg:py-8">
        <div>
          <h2 className="text-lg font-semibold">Conectores</h2>
          <p className="mt-1 text-sm text-zinc-500">
            Servicios que Claude puede usar por MCP cuando tú le escribes en un chat: los activos se
            suman a cada turno tuyo. Son solo tuyos; las credenciales se guardan cifradas y no se
            vuelven a mostrar.
          </p>
        </div>
        {loadError && (
          <p role="alert" className="text-sm text-red-400">
            {loadError}
          </p>
        )}
        {connectors === null && !loadError ? (
          <p className="text-sm text-zinc-500" aria-busy="true">
            Cargando…
          </p>
        ) : (
          <ul
            aria-label="Tus conectores"
            className="divide-y divide-zinc-800 rounded-2xl ring-1 ring-zinc-800"
          >
            {connectors?.length === 0 && (
              <li className="p-4 text-sm text-zinc-500">Todavía no agregas conectores.</li>
            )}
            {connectors?.map((connector) => (
              <ConnectorRow
                key={connector.id}
                connector={connector}
                firstProbe={firstProbe?.id === connector.id ? firstProbe.probe : null}
                onChanged={reload}
              />
            ))}
          </ul>
        )}
        <AddConnector
          isAdmin={user.role === 'admin'}
          taken={(connectors ?? []).map((c) => c.name)}
          onAdded={(added, probe) => {
            setFirstProbe(probe ? { id: added.id, probe } : null);
            reload();
          }}
        />
      </div>
    </div>
  );
}

function ProbeResult({ probe }: { probe: ConnectorProbe }) {
  return (
    <p
      role="status"
      className={`mt-1 text-xs ${probe.ok ? 'text-emerald-400' : 'text-amber-300'}`}
      title={probe.tools.join(', ')}
    >
      {probe.message}
      {probe.ok && probe.tools.length > 0 && (
        <span className="text-zinc-500">
          {' '}
          {probe.tools.slice(0, 4).join(', ')}
          {probe.tools.length > 4 ? '…' : ''}
        </span>
      )}
    </p>
  );
}

function ConnectorRow(props: {
  connector: ConnectorDto;
  firstProbe: ConnectorProbe | null;
  onChanged: () => void;
}) {
  const { connector } = props;
  const [busy, setBusy] = useState<'toggle' | 'probe' | 'remove' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [probe, setProbe] = useState<ConnectorProbe | null>(props.firstProbe);
  const [confirming, setConfirming] = useState(false);
  const path = `/api/connectors/${encodeURIComponent(connector.id)}`;

  async function toggle() {
    setBusy('toggle');
    setError(null);
    try {
      await api(path, connectorDtoSchema, {
        method: 'PATCH',
        body: { enabled: !connector.enabled },
      });
      props.onChanged();
    } catch (err) {
      setError(message(err, 'No se pudo cambiar.'));
    } finally {
      setBusy(null);
    }
  }

  async function test() {
    setBusy('probe');
    setError(null);
    setProbe(null);
    try {
      setProbe(await probeConnector(connector.id));
    } catch (err) {
      setError(message(err, 'No se pudo probar.'));
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    setBusy('remove');
    setError(null);
    try {
      await api(path, z.undefined(), { method: 'DELETE' });
      setConfirming(false);
      props.onChanged();
    } catch (err) {
      setError(message(err, 'No se pudo quitar.'));
      setBusy(null);
    }
  }

  return (
    <li className="flex flex-wrap items-center gap-3 p-4">
      <div className="min-w-0 grow basis-full sm:basis-0">
        <p className="flex items-center gap-2 truncate text-sm text-zinc-100">
          <span className="font-mono">{connector.name}</span>
          <span className="rounded-md bg-zinc-800 px-1.5 py-0.5 text-[11px] text-zinc-400">
            {templateLabels[connector.template]}
          </span>
          {!connector.enabled && <span className="text-xs text-zinc-500">Apagado</span>}
        </p>
        <p className="truncate text-xs text-zinc-500">{connector.summary}</p>
        {busy === 'probe' && (
          <p className="mt-1 text-xs text-zinc-400" aria-busy="true">
            Probando la conexión…
          </p>
        )}
        {probe && <ProbeResult probe={probe} />}
        {error && (
          <p role="alert" className="mt-1 text-xs text-red-400">
            {error}
          </p>
        )}
      </div>
      <div className="flex items-center gap-1">
        <label className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-2 text-sm text-zinc-300">
          <input
            type="checkbox"
            role="switch"
            checked={connector.enabled}
            disabled={busy !== null}
            onChange={() => void toggle()}
            aria-label={`Activar ${connector.name}`}
            className="size-4 accent-emerald-500"
          />
          Activo
        </label>
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void test()}
          className="rounded-lg px-3 py-2 text-sm text-zinc-300 hover:bg-zinc-900 disabled:opacity-50"
        >
          Probar
        </button>
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => setConfirming(true)}
          className="rounded-lg px-3 py-2 text-sm text-red-300 hover:bg-red-950/40 disabled:opacity-50"
        >
          Quitar
        </button>
      </div>
      {confirming && (
        <ConfirmDialog
          title={`¿Quitar el conector ${connector.name}?`}
          confirmLabel="Quitar"
          busyLabel="Quitando…"
          busy={busy === 'remove'}
          error={error}
          onConfirm={() => void remove()}
          onCancel={() => setConfirming(false)}
        >
          Se borran sus credenciales de DevPod. Claude deja de usarlo desde el próximo turno.
        </ConfirmDialog>
      )}
    </li>
  );
}

/** "Nombre: valor" or "NOMBRE=valor" lines into pairs; null if a line does not fit. */
export function parsePairs(
  text: string,
  separator: ':' | '=',
): { name: string; value: string }[] | null {
  const pairs: { name: string; value: string }[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    const at = line.indexOf(separator);
    if (at <= 0) return null;
    pairs.push({ name: line.slice(0, at).trim(), value: line.slice(at + 1).trim() });
  }
  return pairs;
}

const splitList = (text: string) =>
  text
    .split(/[\s,;]+/)
    .map((item) => item.trim())
    .filter(Boolean);

function Field(props: { label: string; hint?: ReactNode; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-sm text-zinc-300">
        {props.label}
      </label>
      {props.children(id)}
      {props.hint && <p className="text-xs text-zinc-500">{props.hint}</p>}
    </div>
  );
}

function AddConnector(props: {
  isAdmin: boolean;
  taken: string[];
  onAdded: (connector: ConnectorDto, probe: ConnectorProbe | null) => void;
}) {
  const templates = (['jira', 'gmail', 'http', 'command'] as const).filter(
    (template) => props.isAdmin || !ADMIN_CONNECTOR_TEMPLATES.includes(template),
  );
  const [template, setTemplate] = useState<ConnectorTemplate>('jira');
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; field?: string } | null>(null);

  const value = (key: string) => values[key] ?? '';
  const set = (key: string) => (event: { target: { value: string } }) =>
    setValues((current) => ({ ...current, [key]: event.target.value }));
  const defaultName =
    template === 'jira' || template === 'gmail'
      ? props.taken.includes(template)
        ? `${template}-2`
        : template
      : '';
  const name = values['name'] ?? defaultName;
  const invalid = (field: string) => error?.field === field;

  function body(): ConnectorInputRaw | string {
    switch (template) {
      case 'jira':
        return { template, name, email: value('email'), apiToken: value('apiToken') };
      case 'gmail':
        return {
          template,
          name,
          email: value('email'),
          appPassword: value('appPassword'),
          allowedRecipients: splitList(value('recipients')),
        };
      case 'http': {
        const headers = parsePairs(value('headers'), ':');
        if (headers === null) return 'Escribe un encabezado por línea: Nombre: valor';
        return { template, name, url: value('url').trim(), headers };
      }
      case 'command': {
        const env = parsePairs(value('env'), '=');
        if (env === null) return 'Escribe una variable por línea: NOMBRE=valor';
        const args = value('args')
          .split('\n')
          .map((arg) => arg.trim())
          .filter(Boolean);
        return { template, name, command: value('command'), args, env };
      }
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const input = body();
    if (typeof input === 'string') {
      setError({ message: input });
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const added = await api('/api/connectors', connectorDtoSchema, {
        method: 'POST',
        body: input,
      });
      setValues({});
      // A first probe right away: whether the credentials work is the next question.
      let probe: ConnectorProbe | null = null;
      try {
        probe = await probeConnector(added.id);
      } catch {
        probe = null;
      }
      props.onAdded(added, probe);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? { message: err.message, ...(err.field ? { field: err.field } : {}) }
          : { message: 'No se pudo agregar.' },
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4 rounded-2xl p-4 ring-1 ring-zinc-800">
      <h3 className="font-medium">Agregar conector</h3>
      <div role="radiogroup" aria-label="Tipo de conector" className="flex flex-wrap gap-2">
        {templates.map((option) => (
          <button
            key={option}
            type="button"
            role="radio"
            aria-checked={template === option}
            onClick={() => {
              setTemplate(option);
              setValues({});
              setError(null);
            }}
            className="rounded-xl px-3 py-2 text-sm ring-1 ring-zinc-800 hover:bg-zinc-900 aria-checked:bg-emerald-500/15 aria-checked:text-emerald-200 aria-checked:ring-emerald-700"
          >
            {templateLabels[option]}
          </button>
        ))}
      </div>

      {template === 'jira' && (
        <p className="text-xs text-zinc-500">
          Usa el servidor MCP oficial de Atlassian (Jira y Confluence Cloud) con tu token de API.
          Créalo en{' '}
          <a
            href="https://id.atlassian.com/manage-profile/security/api-tokens?autofillToken&expiryDays=max&appId=mcp-v2&selectedScopes=all"
            target="_blank"
            rel="noreferrer"
            className="text-emerald-400 underline"
          >
            id.atlassian.com → Seguridad → Tokens de API
          </a>
          : el enlace ya trae elegidos los permisos de Rovo MCP v2, que el token necesita. Un
          administrador de tu organización de Atlassian debe permitir la autenticación con token en
          Rovo MCP.
        </p>
      )}
      {template === 'gmail' && (
        <p className="text-xs text-zinc-500">
          Entra a tu correo por IMAP con una contraseña de aplicación de Google, sin crear una
          aplicación. Créala en{' '}
          <a
            href="https://myaccount.google.com/apppasswords"
            target="_blank"
            rel="noreferrer"
            className="text-emerald-400 underline"
          >
            myaccount.google.com/apppasswords
          </a>{' '}
          (necesita la verificación en 2 pasos). Claude lee, busca, etiqueta y escribe borradores;
          nunca borra.
        </p>
      )}
      {template === 'http' && (
        <p className="text-xs text-zinc-500">
          Un servidor MCP remoto (HTTP «streamable»). Si pide una clave, ponla en un encabezado, por
          ejemplo <code className="font-mono">Authorization: Bearer …</code>.
        </p>
      )}
      {template === 'command' && (
        <p className="text-xs text-zinc-500">
          Un servidor MCP por stdio que corre en el pod, por ejemplo{' '}
          <code className="font-mono">uvx paquete@1.2.3</code> o{' '}
          <code className="font-mono">npx -y paquete@1.2.3</code>. Fija la versión: corre con los
          permisos del pod.
        </p>
      )}

      <Field label="Nombre" hint={<>Claude ve sus herramientas como mcp__{name || 'nombre'}__…</>}>
        {(id) => (
          <input
            id={id}
            required
            autoComplete="off"
            value={name}
            onChange={set('name')}
            placeholder="mi-servicio"
            aria-invalid={invalid('name')}
            className={inputClass}
          />
        )}
      </Field>

      {(template === 'jira' || template === 'gmail') && (
        <Field label={template === 'jira' ? 'Correo de Atlassian' : 'Correo de Gmail'}>
          {(id) => (
            <input
              id={id}
              type="email"
              required
              autoComplete="off"
              value={value('email')}
              onChange={set('email')}
              aria-invalid={invalid('email')}
              className={inputClass}
            />
          )}
        </Field>
      )}
      {template === 'jira' && (
        <Field label="Token de API">
          {(id) => (
            <input
              id={id}
              type="password"
              required
              autoComplete="off"
              value={value('apiToken')}
              onChange={set('apiToken')}
              aria-invalid={invalid('apiToken')}
              className={inputClass}
            />
          )}
        </Field>
      )}
      {template === 'gmail' && (
        <>
          <Field label="Contraseña de aplicación" hint="16 letras; los espacios dan igual.">
            {(id) => (
              <input
                id={id}
                type="password"
                required
                autoComplete="off"
                value={value('appPassword')}
                onChange={set('appPassword')}
                aria-invalid={invalid('appPassword')}
                className={inputClass}
              />
            )}
          </Field>
          <Field
            label="Puede enviar a (opcional)"
            hint="Correos o patrones como *@miempresa.cl, separados por comas. Vacío: no envía nada, solo deja borradores."
          >
            {(id) => (
              <input
                id={id}
                autoComplete="off"
                value={value('recipients')}
                onChange={set('recipients')}
                placeholder="*@miempresa.cl, jefa@gmail.com"
                aria-invalid={error?.field?.startsWith('allowedRecipients') ?? false}
                className={inputClass}
              />
            )}
          </Field>
        </>
      )}
      {template === 'http' && (
        <>
          <Field label="URL">
            {(id) => (
              <input
                id={id}
                type="url"
                required
                autoComplete="off"
                value={value('url')}
                onChange={set('url')}
                placeholder="https://mcp.ejemplo.com/mcp"
                aria-invalid={invalid('url')}
                className={inputClass}
              />
            )}
          </Field>
          <Field label="Encabezados (opcional)" hint="Uno por línea: Nombre: valor">
            {(id) => (
              <textarea
                id={id}
                rows={2}
                autoComplete="off"
                spellCheck={false}
                value={value('headers')}
                onChange={set('headers')}
                placeholder="Authorization: Bearer …"
                className={`${inputClass} font-mono`}
              />
            )}
          </Field>
        </>
      )}
      {template === 'command' && (
        <>
          <Field label="Comando">
            {(id) => (
              <input
                id={id}
                required
                autoComplete="off"
                spellCheck={false}
                value={value('command')}
                onChange={set('command')}
                placeholder="uvx"
                aria-invalid={invalid('command')}
                className={`${inputClass} font-mono`}
              />
            )}
          </Field>
          <Field label="Argumentos (opcional)" hint="Uno por línea.">
            {(id) => (
              <textarea
                id={id}
                rows={2}
                spellCheck={false}
                value={value('args')}
                onChange={set('args')}
                placeholder="paquete-mcp==1.2.3"
                className={`${inputClass} font-mono`}
              />
            )}
          </Field>
          <Field
            label="Variables (opcional)"
            hint="Una por línea: NOMBRE=valor. Se guardan cifradas."
          >
            {(id) => (
              <textarea
                id={id}
                rows={2}
                autoComplete="off"
                spellCheck={false}
                value={value('env')}
                onChange={set('env')}
                placeholder="API_KEY=…"
                className={`${inputClass} font-mono`}
              />
            )}
          </Field>
        </>
      )}

      {error && (
        <p role="alert" className="text-sm text-red-400">
          {error.message}
        </p>
      )}
      <button
        type="submit"
        disabled={busy}
        className="w-full rounded-xl bg-emerald-500 px-4 py-3 font-medium text-emerald-950 disabled:opacity-50 sm:w-auto lg:py-2.5 lg:text-sm"
      >
        {busy ? 'Agregando y probando…' : 'Agregar y probar'}
      </button>
    </form>
  );
}
