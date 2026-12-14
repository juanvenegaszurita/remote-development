// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  withStepStatus,
  type AgentDto,
  type OrchestrationDto,
  type OrchestrationRun,
  type ProjectDto,
} from '@devpod/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrchestrationsPanel } from './components/OrchestrationsPanel.js';
import { OrchestrateButton, OrchestrationBanner } from './components/OrchestrationRun.js';
import { preferredSession, resetOpenSessions } from './projectEvents.js';

// happy-dom has no layout: the diagram shows its source instead of mermaid's SVG.
vi.mock('./components/MermaidDiagram.js', () => ({
  MermaidDiagram: ({ source, label }: { source: string; label: string }) => (
    <pre aria-label={label}>{source}</pre>
  ),
}));

const agent = (name: string): AgentDto => ({
  id: name,
  name,
  description: name,
  prompt: name,
  tools: null,
  model: 'inherit',
  createdAt: '',
  updatedAt: '',
});
const flow: OrchestrationDto = {
  id: 'o1',
  name: 'Planear y revisar',
  description: 'Dos pasos',
  source: 'flowchart TD\n  a[planner] --> b[reviewer]',
  createdAt: '',
  updatedAt: '',
};
const project: ProjectDto = {
  id: 'p1',
  slug: 'tienda',
  name: 'Tienda',
  repoUrl: 'https://github.com/acme/tienda',
  previewBranch: 'preview',
  coolifyAppUuid: null,
  workflowMode: 'chat',
  status: 'ready',
  statusDetail: null,
  createdAt: '',
  repos: [],
};
const run: OrchestrationRun = {
  id: 'r1',
  orchestrationId: 'o1',
  projectId: 'p1',
  sessionId: 's-run',
  name: 'Planear y revisar',
  source: flow.source,
  task: 'Login',
  status: 'running',
  steps: [
    { id: 'a', agent: 'planner', instruction: '', status: 'completed', output: 'plan' },
    { id: 'b', agent: 'reviewer', instruction: 'revisa', status: 'running', output: null },
  ],
  error: null,
  createdAt: '',
  updatedAt: '',
};

let calls: { url: string; method: string; body: unknown }[];
let orchestrations: OrchestrationDto[];

beforeEach(() => {
  resetOpenSessions();
  calls = [];
  orchestrations = [flow];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      calls.push({ url, method, body });
      const json = (data: unknown, status = 200) =>
        Promise.resolve(new Response(JSON.stringify(data), { status }));
      if (url === '/api/agents') return json([agent('planner'), agent('reviewer')]);
      if (url === '/api/orchestrations' && method === 'GET') return json(orchestrations);
      if (url === '/api/orchestrations' && method === 'POST') {
        const created = { ...flow, ...body, id: 'o2' };
        orchestrations = [...orchestrations, created as OrchestrationDto];
        return json(created, 201);
      }
      if (url === '/api/projects/p1/orchestrations/o1/run') return json(run, 201);
      if (url === '/api/orchestration-runs/r1/stop') return json({ ...run, status: 'stopped' });
      return json({}, 404);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('OrchestrationsPanel', () => {
  it('checks the diagram against the agents while typing, then saves it', async () => {
    render(<OrchestrationsPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Nueva orquestación' }));
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Revisión' } });
    const source = screen.getByLabelText('Diagrama (Mermaid)');
    fireEvent.change(source, { target: { value: 'flowchart TD\n a[ghost] --> b[reviewer]' } });
    // The preview settles 400 ms after the last key.
    await waitFor(() =>
      expect(screen.getByRole('list', { name: 'Problemas del diagrama' }).textContent).toContain(
        '«ghost», que no existe',
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(await screen.findByText('Corrige el diagrama antes de guardar.')).toBeTruthy();
    expect(calls.filter((c) => c.method === 'POST')).toEqual([]);

    fireEvent.change(source, { target: { value: 'flowchart TD\n a[planner] --> b[reviewer]' } });
    expect(
      await screen.findByText('Orden de los pasos: a → b', {}, { timeout: 2000 }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(await screen.findByText('Revisión')).toBeTruthy();
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({
      name: 'Revisión',
      description: '',
      source: 'flowchart TD\n a[planner] --> b[reviewer]',
    });
  });
});

describe('Orquestar', () => {
  it('starts the chosen orchestration with the task and opens its conversation', async () => {
    render(<OrchestrateButton project={project} />);
    fireEvent.click(screen.getByRole('button', { name: 'Orquestar agentes' }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('Planear y revisar')).toBeTruthy();
    expect(within(dialog).getByLabelText('Diagrama de Planear y revisar').textContent).toContain(
      'a[planner]',
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Iniciar' }));
    expect(within(dialog).getByRole('alert').textContent).toContain('Describe la tarea');
    fireEvent.change(within(dialog).getByLabelText('Tarea'), { target: { value: 'Login' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Iniciar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls.find((c) => c.url.endsWith('/run'))?.body).toEqual({ task: 'Login' });
    expect(preferredSession('p1')).toBe('s-run');
  });

  it('the banner shows each step and stops the run', async () => {
    const changed = vi.fn();
    render(<OrchestrationBanner run={run} onChanged={changed} />);
    expect(screen.getByText(/paso 2 de 2 · reviewer/)).toBeTruthy();
    expect(screen.getByText('Corriendo')).toBeTruthy();
    const diagram = screen.getByLabelText(/con el estado de cada paso/);
    expect(diagram.textContent).toContain('class a st_completed');
    expect(diagram.textContent).toContain('class b st_running');
    fireEvent.click(screen.getByRole('button', { name: 'Detener la orquestación' }));
    await waitFor(() => expect(changed).toHaveBeenCalled());
  });
});

describe('withStepStatus', () => {
  it('colors every step by its state', () => {
    const text = withStepStatus('flowchart TD\n a --> b', run.steps);
    expect(text.split('\n').slice(-4)).toEqual([
      expect.stringMatching(/^ {2}classDef st_running /),
      '  class b st_running',
      expect.stringMatching(/^ {2}classDef st_completed /),
      '  class a st_completed',
    ]);
  });
});
