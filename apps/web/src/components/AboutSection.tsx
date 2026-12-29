import { useEffect, useState } from 'react';
import { z } from 'zod';
import { fetchServedVersion, isOutdated } from '../hooks/useUpdateRequired.js';
import { notifyOutdated } from '../updateEvents.js';
import { DEV_VERSION, WEB_VERSION } from '../version.js';

const versionSchema = z.object({
  web: z.string(),
  server: z.string(),
  commit: z.string(),
  builtAt: z.string().nullable(),
});
type Served = z.infer<typeof versionSchema>;

async function readVersions(): Promise<Served | null> {
  try {
    const response = await fetch('/api/version', { cache: 'no-store', credentials: 'same-origin' });
    if (!response.ok) return null;
    const parsed = versionSchema.safeParse(await response.json());
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const show = (version: string): string => (version === DEV_VERSION ? 'desarrollo' : version);

/** Which version runs, the web and the server on their own, and a way to look for a newer one (F40). */
export function AboutSection() {
  const [served, setServed] = useState<Served | null | undefined>(undefined);
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    void readVersions().then((value) => current && setServed(value));
    return () => {
      current = false;
    };
  }, []);

  const check = () => {
    setChecking(true);
    setResult(null);
    void fetchServedVersion().then((web) => {
      setChecking(false);
      if (web === null) {
        setResult('No se pudo consultar. Revisa tu conexión.');
      } else if (isOutdated(WEB_VERSION, web)) {
        // The same notice every outdated screen gets: it cannot be dismissed.
        notifyOutdated();
      } else {
        setResult('Ya tienes la última versión.');
      }
    });
  };

  const row = (label: string, value: string) => (
    <div className="flex justify-between gap-4 py-2">
      <dt className="text-zinc-500">{label}</dt>
      <dd className="font-mono text-zinc-200">{value}</dd>
    </div>
  );

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-2xl space-y-6 px-4 py-6 lg:px-6 lg:py-8">
        <div>
          <h2 className="text-lg font-semibold">Versión</h2>
          <p className="mt-1 text-sm text-zinc-500">
            La app web y el servidor llevan cada uno su número. Si hay una versión nueva de la app
            web, esta pantalla se actualiza sola.
          </p>
        </div>
        <dl className="divide-y divide-zinc-800 rounded-xl px-4 text-sm ring-1 ring-zinc-800">
          {row('Esta pantalla', show(WEB_VERSION))}
          {served === undefined && <p className="py-3 text-zinc-500">Consultando al servidor…</p>}
          {served === null && (
            <p className="py-3 text-zinc-500">No se pudo leer la versión del servidor.</p>
          )}
          {served && (
            <>
              {row('App web que se sirve', show(served.web))}
              {row('Servidor', show(served.server))}
              {row('Commit', served.commit === 'unknown' ? 'desconocido' : served.commit)}
              {served.builtAt && row('Construida', new Date(served.builtAt).toLocaleString('es'))}
            </>
          )}
        </dl>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={check}
            disabled={checking}
            className="rounded-xl px-4 py-2.5 text-sm text-zinc-200 ring-1 ring-zinc-700 hover:bg-zinc-900 disabled:opacity-50"
          >
            {checking ? 'Buscando…' : 'Buscar actualización'}
          </button>
          {result && (
            <p role="status" className="text-sm text-zinc-400">
              {result}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
