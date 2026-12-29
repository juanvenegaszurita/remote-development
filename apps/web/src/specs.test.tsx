// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ProjectDto, PublishRecord, WorkflowRunDto } from '@devpod/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChangesPanel } from './components/ChangesPanel.js';
import { AccountSection } from './components/AccountSection.js';
import { PublishHistory } from './components/PublishHistory.js';
import { keyBytes } from './hooks/usePush.js';
import { SpecPanel } from './components/SpecPanel.js';
import { notifyDeploy, notifyWorkflow, onOpenSession, preferredSession } from './projectEvents.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const project: ProjectDto = {
  id: 'p1',
  slug: 'tienda',
  name: 'Tienda',
  repoUrl: 'https://github.com/acme/tienda.git',
  previewBranch: 'preview',
  coolifyAppUuid: null,
  workflowMode: 'spec',
  status: 'ready',
  statusDetail: null,
  createdAt: '',
  repos: [],
};

const phase = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  prompt: `/speckit-${id}`,
  artifact: `{feature}/${id}.md`,
  optional: false,
  once: false,
  tasks: null,
  ...extra,
});

const run = (extra: Partial<WorkflowRunDto> = {}): WorkflowRunDto => ({
  id: 'w1',
  projectId: 'p1',
  sessionId: 's1',
  featureName: 'Endpoint /health',
  description: 'Endpoint /health con la base',
  featureDir: 'specs/001-health',
  branch: '001-health',
  phases: [
    phase('specify', 'Especificación'),
    phase('clarify', 'Aclaraciones', { optional: true }),
    phase('implement', 'Implementación', {
      tasks: { prompt: '/speckit-implement {task}', file: '{feature}/tasks.md' },
    }),
  ],
  phase: 'specify',
  status: 'awaiting_approval',
  passed: [],
  currentTask: null,
  runAll: false,
  tasks: null,
  error: null,
  createdAt: '',
  updatedAt: 'u1',
  ...extra,
});

type Handler = (url: string, init?: RequestInit) => unknown;
function serve(handler: Handler) {
  const calls: { url: string; method: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ url, method: init?.method ?? 'GET', body });
      const out = handler(url, init);
      if (out instanceof Response) return Promise.resolve(out);
      return Promise.resolve(new Response(out === undefined ? '' : JSON.stringify(out)));
    }),
  );
  return calls;
}

describe('SpecPanel', () => {
  it('starts a feature from its description', async () => {
    const calls = serve((url, init) => {
      if (url === '/api/projects/p1/workflows' && init?.method === 'POST') {
        return run({ status: 'running' });
      }
      if (url === '/api/projects/p1/workflows') return [];
      return new Response(JSON.stringify({ error: 'x', message: 'no' }), { status: 404 });
    });
    render(<SpecPanel project={project} />);
    const button = await screen.findByRole('button', { name: 'Iniciar feature' });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Descripción de la feature'), {
      target: { value: 'Endpoint /health con la base' },
    });
    fireEvent.click(button);
    await screen.findByText(/Claude está trabajando/);
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({
      description: 'Endpoint /health con la base',
    });
  });

  it('shows the phase file as Markdown and approves it', async () => {
    const calls = serve((url, init) => {
      if (url.endsWith('/artifacts/specify')) {
        return {
          phase: 'specify',
          path: 'specs/001-health/spec.md',
          content: '# Spec\n\n<b>x</b>',
          truncated: false,
        };
      }
      if (url.endsWith('/approve') && init?.method === 'POST') {
        return run({ phase: 'clarify', status: 'pending', passed: ['specify'], updatedAt: 'u2' });
      }
      if (url.endsWith('/artifacts/clarify')) {
        return new Response(
          JSON.stringify({
            error: 'artifact_missing',
            message: 'El archivo de esta fase todavía no existe.',
          }),
          { status: 404 },
        );
      }
      return [run()];
    });
    const { container } = render(<SpecPanel project={project} />);
    await screen.findByText('specs/001-health/spec.md');
    expect(container.querySelector('b')).toBeNull();
    expect(screen.getByText(/Esperando tu aprobación/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Aprobar/ }));
    // The optional phase waits: Run or Skip.
    await screen.findByRole('button', { name: /Omitir/ });
    expect(screen.getByRole('button', { name: /Ejecutar/ })).toBeTruthy();
    expect(calls.some((c) => c.url === '/api/workflows/w1/approve' && c.method === 'POST')).toBe(
      true,
    );
  });

  it('sends your comments to revise the phase', async () => {
    const calls = serve((url, init) => {
      if (url.endsWith('/revise') && init?.method === 'POST') return run({ status: 'running' });
      if (url.includes('/artifacts/')) {
        return {
          phase: 'specify',
          path: 'specs/001-health/spec.md',
          content: '# Spec',
          truncated: false,
        };
      }
      return [run()];
    });
    render(<SpecPanel project={project} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Pedir cambios' }));
    fireEvent.change(screen.getByLabelText(/Qué hay que cambiar/), {
      target: { value: 'Que responda JSON' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar a Claude' }));
    await screen.findByText(/Claude está trabajando/);
    expect(calls.find((c) => c.url.endsWith('/revise'))?.body).toEqual({
      comments: 'Que responda JSON',
    });
  });

  it('lists the tasks, runs one or all, and follows workflow_updated', async () => {
    const tasks = [
      { id: 'T001', done: true, text: 'Modelo' },
      { id: 'T002', done: false, text: 'Endpoint' },
      { id: 'T003', done: false, text: 'Tests' },
    ];
    const calls = serve((url, init) => {
      if (url.endsWith('/run') && init?.method === 'POST') {
        return run({
          phase: 'implement',
          status: 'running',
          currentTask: 'T002',
          tasks,
          passed: ['specify', 'clarify'],
        });
      }
      return [
        run({ phase: 'implement', status: 'pending', tasks, passed: ['specify', 'clarify'] }),
      ];
    });
    render(<SpecPanel project={project} />);
    await screen.findByRole('list', { name: 'Tareas' });
    fireEvent.click(screen.getByRole('button', { name: 'Ejecutar T003' }));
    await screen.findByText('Claude está en esta tarea…');
    expect(calls.find((c) => c.url.endsWith('/run'))?.body).toEqual({ taskId: 'T003' });

    notifyWorkflow(
      'p1',
      run({
        phase: 'implement',
        status: 'awaiting_approval',
        passed: ['specify', 'clarify'],
        tasks: tasks.map((t) => ({ ...t, done: true })),
        updatedAt: 'u9',
      }),
    );
    await screen.findByText(/Esperando tu aprobación/);
    expect(screen.queryByRole('button', { name: /Ejecutar T0/ })).toBeNull();
  });

  it('"Ver en el chat" opens the feature’s conversation', async () => {
    serve((url) =>
      url.includes('/artifacts/')
        ? { phase: 'specify', path: 'x.md', content: 'x', truncated: false }
        : [run({ status: 'running' })],
    );
    const opened: string[] = [];
    const stop = onOpenSession('p1', (id) => opened.push(id));
    const onOpenChat = vi.fn();
    render(<SpecPanel project={project} onOpenChat={onOpenChat} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Ver en el chat' }));
    expect(opened).toEqual(['s1']);
    expect(preferredSession('p1')).toBe('s1');
    expect(onOpenChat).toHaveBeenCalled();
    stop();
  });

  it('offers to switch a chat project to Spec-Driven', async () => {
    const calls = serve(() => ({ ...project, workflowMode: 'spec' }));
    render(<SpecPanel project={{ ...project, workflowMode: 'chat' }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Usar Spec-Driven' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({
      url: '/api/projects/p1',
      method: 'PATCH',
      body: { workflowMode: 'spec' },
    });
  });
});

describe('changes after a phase', () => {
  it('the diff is read again when a phase or task ends (no chat socket needed)', async () => {
    let files: unknown[] = [];
    serve(() => ({
      base: 'a'.repeat(40),
      version: `v${files.length}`,
      additions: 0,
      deletions: 0,
      files,
    }));
    render(<ChangesPanel project={project} layout="unified" />);
    await screen.findByText(/Sin cambios/);
    files = [
      {
        path: 'specs/001-health/spec.md',
        oldPath: null,
        status: 'added',
        additions: 3,
        deletions: 0,
        binary: false,
        untracked: false,
      },
    ];
    notifyWorkflow('p1', run({ status: 'running' }));
    notifyWorkflow('p1', run({ status: 'awaiting_approval', updatedAt: 'u5' }));
    await screen.findByText('specs/001-health/spec.md');
  });
});

describe('PublishHistory', () => {
  it('lists publishes with their state and reloads after a publish', async () => {
    let publishes: PublishRecord[] = [
      {
        id: '2',
        branch: 'preview',
        commit: null,
        message: 'feat: tres\n\ncuerpo',
        status: 'failed',
        error: 'the remote branch has other commits',
        deployStatus: null,
        createdAt: '2026-12-13T10:00:00.000Z',
      },
      {
        id: '1',
        branch: 'preview',
        commit: 'abcdef1234567',
        message: 'feat: dos',
        status: 'pushed',
        error: null,
        deployStatus: 'running',
        createdAt: '2026-12-13T09:00:00.000Z',
      },
    ];
    serve(() => publishes);
    render(<PublishHistory projectId="p1" />);
    await screen.findByText('feat: tres');
    expect(screen.getByText('push falló')).toBeTruthy();
    expect(screen.getByText('en línea')).toBeTruthy();
    expect(screen.getByText('abcdef1')).toBeTruthy();
    const [, last] = publishes;
    if (!last) throw new Error('missing');
    publishes = [{ ...last, id: '3', message: 'feat: cuatro', deployStatus: 'building' }];
    notifyDeploy('p1', null);
    await screen.findByText('feat: cuatro');
  });
});

describe('notifications', () => {
  it('turns the VAPID key into the bytes PushManager wants', () => {
    const bytes = keyBytes('BAEC_-8');
    expect([...bytes]).toEqual([4, 1, 2, 255, 239]);
  });

  it('explains when this browser cannot receive notices', async () => {
    render(
      <AccountSection
        user={{ id: 'u1', email: 'ana@example.com', name: 'Ana', role: 'member' }}
        onLogout={undefined}
      />,
    );
    await screen.findByText(/pantalla de inicio/);
    expect(screen.queryByRole('button', { name: 'Activar notificaciones' })).toBeNull();
  });
});
