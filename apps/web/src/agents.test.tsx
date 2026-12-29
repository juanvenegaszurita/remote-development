// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { AgentDto } from '@devpod/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentsPanel, parseTools } from './components/AgentsPanel.js';
import { parseRoute, routeHash } from './route.js';

const reviewer: AgentDto = {
  id: 'a1',
  name: 'reviewer',
  description: 'Revisa el código',
  prompt: 'Eres un revisor.',
  tools: ['Read', 'Grep'],
  model: 'sonnet',
  createdAt: '',
  updatedAt: '',
};

let list: AgentDto[];
let calls: { url: string; method: string; body: unknown }[];

beforeEach(() => {
  list = [reviewer];
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      calls.push({ url, method, body });
      if (url === '/api/agents' && method === 'GET') {
        return Promise.resolve(new Response(JSON.stringify(list)));
      }
      if (url === '/api/agents' && method === 'POST') {
        if (body['name'] === 'reviewer') {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                error: 'agent_exists',
                message: 'Ya hay un agente con ese nombre.',
              }),
              { status: 409 },
            ),
          );
        }
        const created = { ...reviewer, ...body, id: 'a2' } as AgentDto;
        list = [...list, created];
        return Promise.resolve(new Response(JSON.stringify(created), { status: 201 }));
      }
      if (url === '/api/agents/a1' && method === 'PATCH') {
        list = [{ ...reviewer, ...body } as AgentDto];
        return Promise.resolve(new Response(JSON.stringify(list[0])));
      }
      if (url === '/api/agents/a1' && method === 'DELETE') {
        list = [];
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      return Promise.resolve(new Response('{}', { status: 404 }));
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('AgentsPanel', () => {
  it('lists the agents with their model and tools', async () => {
    render(<AgentsPanel />);
    expect(await screen.findByText('reviewer')).toBeTruthy();
    expect(screen.getByText('Sonnet')).toBeTruthy();
    expect(screen.getByText('Herramientas: Read, Grep')).toBeTruthy();
  });

  it('creates an agent, checking the form first', async () => {
    render(<AgentsPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Nuevo agente' }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(await screen.findByText(/Usa minúsculas/)).toBeTruthy();
    expect(calls.filter((c) => c.method === 'POST')).toEqual([]);

    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'test-writer' } });
    fireEvent.change(screen.getByLabelText('Cuándo usarlo'), {
      target: { value: 'Escribe tests' },
    });
    fireEvent.change(screen.getByLabelText('Instrucciones'), {
      target: { value: 'Escribe tests con Vitest.' },
    });
    fireEvent.change(screen.getByLabelText(/Herramientas/), { target: { value: 'Read, Edit' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(await screen.findByText('test-writer')).toBeTruthy();
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({
      name: 'test-writer',
      description: 'Escribe tests',
      prompt: 'Escribe tests con Vitest.',
      tools: ['Read', 'Edit'],
      model: 'inherit',
    });
  });

  it('shows the server error next to the name', async () => {
    render(<AgentsPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Nuevo agente' }));
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'reviewer' } });
    fireEvent.change(screen.getByLabelText('Cuándo usarlo'), { target: { value: 'x' } });
    fireEvent.change(screen.getByLabelText('Instrucciones'), { target: { value: 'y' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(await screen.findByText('Ya hay un agente con ese nombre.')).toBeTruthy();
  });

  it('edits an agent without its name, and deletes it after confirming', async () => {
    render(<AgentsPanel />);
    fireEvent.click(await screen.findByText('reviewer'));
    expect((screen.getByLabelText('Nombre') as HTMLInputElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/Herramientas/), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    await screen.findByText('Todas las herramientas');
    const patch = calls.find((c) => c.method === 'PATCH');
    expect(patch?.body).toEqual({
      description: 'Revisa el código',
      prompt: 'Eres un revisor.',
      tools: null,
      model: 'sonnet',
    });

    fireEvent.click(screen.getByText('reviewer'));
    fireEvent.click(screen.getByRole('button', { name: 'Borrar' }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Borrar' }));
    await waitFor(() => expect(screen.getByText('Aún no hay agentes')).toBeTruthy());
  });
});

describe('helpers', () => {
  it('parses the tools field', () => {
    expect(parseTools('')).toBeNull();
    expect(parseTools(' Read,  Grep  Bash ')).toEqual(['Read', 'Grep', 'Bash']);
  });

  it('routes to the agents', () => {
    // The old addresses lead to the same sections of the settings (F40).
    expect(parseRoute('#/agents')).toEqual({ name: 'settings', section: 'agents' });
    expect(parseRoute('#/agents/orchestrations')).toEqual({
      name: 'settings',
      section: 'orchestrations',
    });
    expect(parseRoute('#/settings/orchestrations')).toEqual({
      name: 'settings',
      section: 'orchestrations',
    });
    expect(routeHash({ name: 'settings', section: 'orchestrations' })).toBe(
      '#/settings/orchestrations',
    );
  });
});
