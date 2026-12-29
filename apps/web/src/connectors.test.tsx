// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ConnectorDto, CurrentUser } from '@devpod/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConnectorsPage, parsePairs } from './components/ConnectorsPage.js';
import { parseRoute, routeHash } from './route.js';

const admin: CurrentUser = { id: 'u1', email: 'jefa@example.com', name: 'Jefa', role: 'admin' };
const member: CurrentUser = { id: 'u2', email: 'ana@example.com', name: 'Ana', role: 'member' };

const jiraRow: ConnectorDto = {
  id: 'c1',
  name: 'jira',
  template: 'jira',
  summary: 'ana@example.com',
  enabled: true,
  createdAt: '2026-12-15T00:00:00Z',
};

let list: ConnectorDto[];
let calls: { url: string; method: string; body: Record<string, unknown> }[];

beforeEach(() => {
  list = [jiraRow];
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      calls.push({ url, method, body });
      const json = (value: unknown, status = 200) =>
        Promise.resolve(new Response(JSON.stringify(value), { status }));
      if (url === '/api/connectors' && method === 'GET') return json(list);
      if (url === '/api/connectors' && method === 'POST') {
        if (body['email'] === 'mal') {
          return json({ error: 'invalid_input', message: 'Correo inválido', field: 'email' }, 400);
        }
        const added: ConnectorDto = {
          id: 'c2',
          name: String(body['name']),
          template: body['template'] as ConnectorDto['template'],
          summary: String(body['email'] ?? body['url'] ?? body['command']),
          enabled: true,
          createdAt: '',
        };
        list = [...list, added];
        return json(added, 201);
      }
      if (url === '/api/connectors/c2/probe') {
        return json({
          ok: false,
          tools: [],
          message: 'El servicio rechazó las credenciales (401).',
        });
      }
      if (url === '/api/connectors/c1/probe') {
        return json({
          ok: true,
          tools: ['searchJiraIssuesUsingJql', 'getJiraIssue'],
          message: 'Conectado: ofrece 2 herramientas.',
        });
      }
      if (url === '/api/connectors/c1' && method === 'PATCH') {
        list = [{ ...jiraRow, enabled: Boolean(body['enabled']) }];
        return json(list[0]);
      }
      if (url === '/api/connectors/c1' && method === 'DELETE') {
        list = [];
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      return json({}, 404);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const lastPost = () =>
  calls.filter((c) => c.method === 'POST' && c.url === '/api/connectors').at(-1);

describe('ConnectorsPage', () => {
  it('lists the connectors, probes, turns one off and removes it', async () => {
    render(<ConnectorsPage user={member} />);
    const rows = await screen.findByRole('list', { name: 'Tus conectores' });
    const row = await within(rows).findByText('jira');
    expect(within(rows).getByText('ana@example.com')).toBeTruthy();
    expect(row).toBeTruthy();

    fireEvent.click(within(rows).getByRole('button', { name: 'Probar' }));
    expect(await within(rows).findByText(/Conectado: ofrece 2 herramientas\./)).toBeTruthy();

    fireEvent.click(within(rows).getByRole('switch', { name: 'Activar jira' }));
    await waitFor(() => expect(within(rows).getByText('Apagado')).toBeTruthy());
    expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ enabled: false });

    fireEvent.click(within(rows).getByRole('button', { name: 'Quitar' }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Quitar' }));
    expect(await screen.findByText('Todavía no agregas conectores.')).toBeTruthy();
  });

  it('a member only gets the Jira and Gmail templates', async () => {
    render(<ConnectorsPage user={member} />);
    const kinds = await screen.findByRole('radiogroup', { name: 'Tipo de conector' });
    expect(
      within(kinds)
        .getAllByRole('radio')
        .map((r) => r.textContent),
    ).toEqual(['Jira', 'Gmail']);
  });

  it('adds Gmail with a free name and recipients, and shows the first probe', async () => {
    render(<ConnectorsPage user={member} />);
    await screen.findByText('jira');
    fireEvent.click(screen.getByRole('radio', { name: 'Gmail' }));
    expect((screen.getByLabelText('Nombre') as HTMLInputElement).value).toBe('gmail');
    fireEvent.change(screen.getByLabelText('Correo de Gmail'), {
      target: { value: 'ana@gmail.com' },
    });
    fireEvent.change(screen.getByLabelText('Contraseña de aplicación'), {
      target: { value: 'abcd efgh ijkl mnop' },
    });
    fireEvent.change(screen.getByLabelText('Puede enviar a (opcional)'), {
      target: { value: '*@empresa.cl, jefa@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Agregar y probar' }));
    expect(await screen.findByText('El servicio rechazó las credenciales (401).')).toBeTruthy();
    expect(lastPost()?.body).toEqual({
      template: 'gmail',
      name: 'gmail',
      email: 'ana@gmail.com',
      appPassword: 'abcd efgh ijkl mnop',
      allowedRecipients: ['*@empresa.cl', 'jefa@example.com'],
    });
    expect(calls.some((c) => c.url === '/api/connectors/c2/probe')).toBe(true);
  });

  it('suggests another name when Jira is taken, and shows the server error on its field', async () => {
    render(<ConnectorsPage user={member} />);
    await screen.findByText('jira');
    expect((screen.getByLabelText('Nombre') as HTMLInputElement).value).toBe('jira-2');
    fireEvent.change(screen.getByLabelText('Correo de Atlassian'), { target: { value: 'mal' } });
    fireEvent.change(screen.getByLabelText('Token de API'), { target: { value: 'tok' } });
    fireEvent.submit(
      screen.getByRole('button', { name: 'Agregar y probar' }).closest('form') as HTMLFormElement,
    );
    expect((await screen.findByRole('alert')).textContent).toBe('Correo inválido');
    expect(screen.getByLabelText('Correo de Atlassian').getAttribute('aria-invalid')).toBe('true');
  });

  it('an admin adds a server by URL with headers and a command with variables', async () => {
    render(<ConnectorsPage user={admin} />);
    await screen.findByText('jira');
    fireEvent.click(screen.getByRole('radio', { name: 'Servidor MCP por URL' }));
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'linear' } });
    fireEvent.change(screen.getByLabelText('URL'), {
      target: { value: 'https://mcp.linear.app/mcp' },
    });
    fireEvent.change(screen.getByLabelText('Encabezados (opcional)'), {
      target: { value: 'Authorization: Bearer abc:def' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Agregar y probar' }));
    await waitFor(() =>
      expect(lastPost()?.body).toEqual({
        template: 'http',
        name: 'linear',
        url: 'https://mcp.linear.app/mcp',
        headers: [{ name: 'Authorization', value: 'Bearer abc:def' }],
      }),
    );

    fireEvent.click(screen.getByRole('radio', { name: 'Comando local' }));
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'notas' } });
    fireEvent.change(screen.getByLabelText('Comando'), { target: { value: 'uvx' } });
    fireEvent.change(screen.getByLabelText('Argumentos (opcional)'), {
      target: { value: 'notas-mcp==1.0\n--stdio' },
    });
    fireEvent.change(screen.getByLabelText('Variables (opcional)'), {
      target: { value: 'una línea sin igual' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Agregar y probar' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Escribe una variable por línea: NOMBRE=valor',
    );
    fireEvent.change(screen.getByLabelText('Variables (opcional)'), {
      target: { value: 'NOTAS_KEY=k=1' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Agregar y probar' }));
    await waitFor(() =>
      expect(lastPost()?.body).toEqual({
        template: 'command',
        name: 'notas',
        command: 'uvx',
        args: ['notas-mcp==1.0', '--stdio'],
        env: [{ name: 'NOTAS_KEY', value: 'k=1' }],
      }),
    );
  });
});

describe('connectors route and pairs', () => {
  it('has its own hash', () => {
    // The old address still opens it, as a section of the settings (F40).
    expect(parseRoute('#/connectors')).toEqual({ name: 'settings', section: 'connectors' });
    expect(parseRoute('#/settings/connectors')).toEqual({
      name: 'settings',
      section: 'connectors',
    });
    expect(routeHash({ name: 'settings', section: 'connectors' })).toBe('#/settings/connectors');
  });

  it('splits on the first separator and refuses lines without one', () => {
    expect(parsePairs('A: b:c\n\nX-Y:z', ':')).toEqual([
      { name: 'A', value: 'b:c' },
      { name: 'X-Y', value: 'z' },
    ]);
    expect(parsePairs('nada', '=')).toBeNull();
  });
});
