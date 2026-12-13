import type { ProjectDto } from '@devpod/shared';
import { EmptyState } from './EmptyState.js';
import { Icon } from './Icon.js';

/** Frame of the chat: the stream and the composer get wired in F1-12. */
export function ChatPanel({ project }: { project: ProjectDto }) {
  const ready = project.status === 'ready';
  return (
    <section aria-label="Chat" className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        {ready ? (
          <EmptyState icon="chat" title="Aún no hay mensajes">
            Pídele a Claude algo sobre <span className="text-zinc-300">{project.name}</span>.
          </EmptyState>
        ) : (
          <EmptyState
            icon="chat"
            title={
              project.status === 'creating' ? 'Preparando el proyecto' : 'El proyecto no está listo'
            }
          >
            {project.statusDetail ?? 'El chat se habilita cuando termina de clonarse.'}
          </EmptyState>
        )}
      </div>
      <form
        className="border-t border-zinc-800 p-3"
        onSubmit={(event) => event.preventDefault()}
        aria-label="Escribir mensaje"
      >
        <div className="flex items-end gap-2 rounded-2xl bg-zinc-900 p-2 ring-1 ring-zinc-800 focus-within:ring-zinc-600">
          <textarea
            rows={1}
            disabled
            placeholder="Escribe un mensaje…"
            className="max-h-40 min-h-10 flex-1 resize-none bg-transparent px-2 py-2 text-base text-zinc-100 placeholder:text-zinc-500 focus:outline-none disabled:cursor-not-allowed lg:text-sm"
          />
          <button
            type="submit"
            disabled
            aria-label="Enviar"
            className="grid size-10 shrink-0 place-items-center rounded-xl bg-emerald-500 text-emerald-950 disabled:opacity-40"
          >
            <Icon name="send" className="size-5" />
          </button>
        </div>
      </form>
    </section>
  );
}
