import { useState, type ReactNode } from 'react';
import { Modal } from './Modal.js';

export const NEW_TOKEN_URL = 'https://github.com/settings/personal-access-tokens/new';

/** Opens the minimum the token needs, for whoever is about to create one (F17). */
export function TokenHelpButton({ children }: { children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="text-emerald-400 underline underline-offset-2"
      >
        {children ?? '¿Qué permisos necesita?'}
      </button>
      {open && <TokenHelp onClose={() => setOpen(false)} />}
    </>
  );
}

const Name = ({ children }: { children: ReactNode }) => (
  <span className="font-medium text-zinc-200">{children}</span>
);

function Row(props: { name: string; level: string; when: ReactNode; required?: boolean }) {
  return (
    <li className="py-2.5">
      <p className="flex flex-wrap items-baseline justify-between gap-x-3">
        <Name>{props.name}</Name>
        <span className={props.required ? 'text-emerald-300' : 'text-zinc-400'}>{props.level}</span>
      </p>
      <p className="mt-0.5 text-zinc-500">{props.when}</p>
    </li>
  );
}

/** The minimum of a GitHub token for DevPod. GitHub's screen is in English: its labels are kept. */
export function TokenHelp({ onClose }: { onClose: () => void }) {
  return (
    <Modal title="Permisos mínimos del token" onClose={onClose} wide>
      <div className="space-y-5 text-sm text-zinc-400">
        <p>
          Usa un token <i>fine-grained</i>: solo alcanza los repos y permisos que le des.{' '}
          <a
            href={NEW_TOKEN_URL}
            target="_blank"
            rel="noreferrer"
            className="text-emerald-400 underline underline-offset-2"
          >
            Crear token en GitHub
          </a>
        </p>

        <section aria-labelledby="token-help-general">
          <h3 id="token-help-general" className="font-medium text-zinc-100">
            Al crearlo
          </h3>
          <ul className="mt-1 divide-y divide-zinc-800">
            <li className="py-2.5">
              <Name>Resource owner</Name>: tu cuenta o la organización dueña de los repos. Cada
              token sirve para una sola: guarda uno por cada una. Si la organización aprueba los
              tokens, un administrador tiene que aprobarlo.
            </li>
            <li className="py-2.5">
              <Name>Expiration</Name>: la que prefieras. DevPod muestra cuándo vence y lo marca en
              ámbar las dos últimas semanas; al renovarlo, usa Renovar.
            </li>
            <li className="py-2.5">
              <Name>Repository access</Name>: <Name>Only select repositories</Name> con los repos de
              tus proyectos. Para crear repos desde DevPod elige <Name>All repositories</Name>: un
              token con repos elegidos no alcanza los repos nuevos.
            </li>
          </ul>
        </section>

        <section aria-labelledby="token-help-permissions">
          <h3 id="token-help-permissions" className="font-medium text-zinc-100">
            Repository permissions
          </h3>
          <ul className="mt-1 divide-y divide-zinc-800">
            <Row
              name="Contents"
              level="Read and write"
              required
              when="Obligatorio: clonar, Traer y Publicar."
            />
            <Row
              name="Metadata"
              level="Read-only"
              required
              when="Obligatorio; GitHub lo agrega solo."
            />
            <Row
              name="Administration"
              level="Read and write"
              when="Solo para crear repos desde DevPod. También permite borrar repos y cambiar su configuración: DevPod solo lo usa para crear."
            />
            <Row
              name="Workflows"
              level="Read and write"
              when="Solo si Claude va a cambiar archivos de .github/workflows: sin él, GitHub rechaza Publicar esos cambios."
            />
          </ul>
          <p className="mt-2">
            No hace falta ningún otro permiso, ni de cuenta ni de organización.
          </p>
        </section>

        <p>
          Un token <i>classic</i> también sirve, con el scope <Name>repo</Name> (y{' '}
          <Name>workflow</Name> para los archivos de .github/workflows), pero alcanza todos tus
          repos. En cualquier caso el token se guarda cifrado, solo lo usa el servidor y Claude
          nunca lo ve.
        </p>
      </div>
    </Modal>
  );
}
