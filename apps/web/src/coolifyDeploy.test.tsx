// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type {
  CoolifyOptions,
  CurrentUser,
  DeployProposal,
  ProjectDto,
  ProvisionResult,
} from '@devpod/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CoolifyPage } from './components/CoolifyPage.js';
import { DeployAppModal } from './components/DeployAppModal.js';
import { ProjectRepos } from './components/ProjectRepos.js';
import { parseRoute, routeHash } from './route.js';

const admin: CurrentUser = { id: 'u1', email: 'a@b.c', name: 'Ana', role: 'admin' };
const member: CurrentUser = { ...admin, id: 'u2', role: 'member' };

const project: ProjectDto = {
  id: 'p1',
  slug: 'tienda',
  name: 'Tienda',
  repoUrl: 'https://github.com/acme/tienda.git',
  previewBranch: 'preview',
  coolifyAppUuid: null,
  workflowMode: 'chat',
  status: 'ready',
  statusDetail: null,
  createdAt: '',
  repos: [
    {
      id: 'main',
      principal: true,
      path: 'api',
      repoUrl: 'https://github.com/acme/tienda.git',
      role: 'backend',
      previewBranch: 'preview',
      coolifyAppUuid: null,
      status: 'ready',
      statusDetail: null,
    },
    {
      id: 'r2',
      principal: false,
      path: 'web',
      repoUrl: 'https://github.com/acme/web.git',
      role: 'frontend',
      previewBranch: 'preview',
      coolifyAppUuid: 'already-1',
      status: 'ready',
      statusDetail: null,
    },
  ],
};
const [repo] = project.repos;
if (!repo) throw new Error('the project has no repo');

const options: CoolifyOptions = {
  servers: [
    { uuid: 's-down', name: 'viejo', reachable: false },
    { uuid: 's1', name: 'principal', reachable: true },
  ],
  projects: [{ uuid: 'cp1', name: 'Otra tienda', environments: ['production', 'staging'] }],
  githubApps: [{ uuid: 'g1', name: 'devpod-app', organization: 'acme' }],
};

const proposal: DeployProposal = {
  name: 'tienda-api',
  buildPack: 'dockerfile',
  port: '8080',
  baseDirectory: '/api',
  env: [
    { key: 'DATABASE_URL', description: 'Postgres', required: true },
    { key: 'STRIPE_KEY', description: 'Clave de Stripe', required: true },
  ],
  databases: [{ type: 'postgresql', reason: 'Guarda los pedidos' }],
  notes: 'Revisa el puerto.',
};

const json = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

function server(answers: Record<string, () => Promise<Response>>) {
  const calls: { key: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const key = `${init?.method ?? 'GET'} ${url}`;
      calls.push({ key, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
      const answer = answers[key];
      return answer ? answer() : Promise.resolve(new Response('not found', { status: 404 }));
    }),
  );
  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('route', () => {
  it('reads and writes #/coolify', () => {
    expect(parseRoute('#/coolify')).toEqual({ name: 'coolify' });
    expect(routeHash({ name: 'coolify' })).toBe('#/coolify');
  });
});

describe('CoolifyPage (F20)', () => {
  it('is only for admins and asks the server for nothing otherwise', () => {
    const calls = server({});
    render(<CoolifyPage user={member} />);
    expect(screen.getByText(/Solo un admin/)).toBeTruthy();
    expect(calls).toEqual([]);
  });

  it('checks and saves the connection, and never shows the token again', async () => {
    const calls = server({
      'GET /api/coolify/connection': () =>
        json({ configured: true, source: 'environment', url: 'https://env.test', canWrite: false }),
      'PUT /api/coolify/connection': () =>
        json({
          connection: {
            configured: true,
            source: 'saved',
            url: 'https://coolify.test',
            canWrite: true,
          },
          servers: 2,
        }),
    });
    render(<CoolifyPage user={admin} />);
    expect(await screen.findByText(/solo sirve para seguir los deploys/)).toBeTruthy();

    const save = screen.getByRole('button', { name: 'Comprobar y guardar' }) as HTMLButtonElement;
    const url = screen.getByLabelText('Dirección de Coolify') as HTMLInputElement;
    const token = screen.getByLabelText('Token de Coolify') as HTMLInputElement;
    expect(token.type).toBe('password');
    fireEvent.change(url, { target: { value: ' https://coolify.test ' } });
    fireEvent.change(token, { target: { value: ' secret-token-123 ' } });
    fireEvent.click(save);

    expect((await screen.findByRole('status')).textContent).toContain('Coolify ve 2 servidores');
    expect(calls.find((c) => c.key === 'PUT /api/coolify/connection')?.body).toEqual({
      url: 'https://coolify.test',
      token: 'secret-token-123',
    });
    expect(token.value).toBe('');
    expect(screen.getByText(/DevPod puede crear apps y bases de datos/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Quitar el token guardado' })).toBeTruthy();
  });

  it('shows what Coolify answered when it refuses the token', async () => {
    server({
      'GET /api/coolify/connection': () =>
        json({ configured: false, source: 'none', url: null, canWrite: false }),
      'PUT /api/coolify/connection': () =>
        json({ error: 'coolify_error', message: 'Coolify respondió 403: sin permiso' }, 502),
    });
    render(<CoolifyPage user={admin} />);
    await screen.findByText('Sin conexión');
    fireEvent.change(screen.getByLabelText('Dirección de Coolify'), {
      target: { value: 'https://coolify.test' },
    });
    fireEvent.change(screen.getByLabelText('Token de Coolify'), {
      target: { value: 'tok-1234567890' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Comprobar y guardar' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Coolify respondió 403: sin permiso',
    );
  });

  it('removes the saved token after asking', async () => {
    const calls = server({
      'GET /api/coolify/connection': () =>
        json({ configured: true, source: 'saved', url: 'https://coolify.test', canWrite: true }),
      'DELETE /api/coolify/connection': () =>
        json({ configured: false, source: 'none', url: null, canWrite: false }),
    });
    render(<CoolifyPage user={admin} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Quitar el token guardado' }));
    fireEvent.click(screen.getByRole('button', { name: 'Quitar' }));
    expect(await screen.findByText('Sin conexión')).toBeTruthy();
    expect(calls.map((c) => c.key)).toContain('DELETE /api/coolify/connection');
  });
});

describe('DeployAppModal (F20)', () => {
  const open = (extra: Record<string, () => Promise<Response>> = {}) => {
    const calls = server({
      'GET /api/coolify/options': () => json(options),
      ...extra,
    });
    const onCreated = vi.fn();
    const onClose = vi.fn();
    render(
      <DeployAppModal project={project} repo={repo} onClose={onClose} onCreated={onCreated} />,
    );
    return { calls, onCreated, onClose };
  };

  it('starts from what Coolify has: a reachable server and the GitHub App', async () => {
    open();
    const serverSelect = (await screen.findByLabelText('Servidor')) as HTMLSelectElement;
    expect(serverSelect.value).toBe('s1');
    expect(within(serverSelect).getByText('viejo (sin conexión)')).toBeTruthy();
    expect((screen.getByLabelText('GitHub App') as HTMLSelectElement).value).toBe('g1');
    expect((screen.getByLabelText('Rama que despliega') as HTMLInputElement).value).toBe('preview');
  });

  it("fills the form from Claude's proposal, leaving everything editable", async () => {
    open({ 'POST /api/projects/p1/coolify/proposal': () => json(proposal) });
    fireEvent.click(await screen.findByRole('button', { name: 'Proponer con Claude' }));
    await screen.findByText('Revisa el puerto.');
    expect((screen.getByLabelText('Nombre de la app') as HTMLInputElement).value).toBe(
      'tienda-api',
    );
    expect((screen.getByLabelText('Tipo de build') as HTMLSelectElement).value).toBe('dockerfile');
    expect((screen.getByLabelText('Puerto de la app') as HTMLInputElement).value).toBe('8080');
    expect((screen.getByLabelText('Carpeta del repo') as HTMLInputElement).value).toBe('/api');
    // The database fills DATABASE_URL, so it is not asked for again as a variable.
    expect(screen.getByDisplayValue('tienda-api-postgresql')).toBeTruthy();
    expect(screen.getByText('Guarda los pedidos')).toBeTruthy();
    expect(screen.getAllByLabelText('Nombre de la variable')).toHaveLength(1);
    expect(screen.getByText('Clave de Stripe')).toBeTruthy();
    // The value of a variable is hidden while typed.
    expect((screen.getByLabelText('Valor de STRIPE_KEY') as HTMLInputElement).type).toBe(
      'password',
    );
  });

  it('lets you see the value of a variable with the eye button, one variable at a time', async () => {
    const { calls } = open({ 'POST /api/projects/p1/coolify/proposal': () => json(proposal) });
    fireEvent.click(await screen.findByRole('button', { name: 'Proponer con Claude' }));
    await screen.findByText('Revisa el puerto.');
    fireEvent.click(screen.getByRole('button', { name: '+ Agregar variable' }));
    const names = screen.getAllByLabelText('Nombre de la variable');
    fireEvent.change(names[1] as HTMLElement, { target: { value: 'API_URL' } });
    fireEvent.change(screen.getByLabelText('Valor de STRIPE_KEY'), {
      target: { value: 'sk_live_x' },
    });
    fireEvent.change(screen.getByLabelText('Valor de API_URL'), {
      target: { value: 'https://api.test' },
    });

    const stripe = screen.getByLabelText('Valor de STRIPE_KEY') as HTMLInputElement;
    const api = screen.getByLabelText('Valor de API_URL') as HTMLInputElement;
    // Hidden by default.
    expect([stripe.type, api.type]).toEqual(['password', 'password']);
    const eye = screen.getByRole('button', { name: 'Mostrar el valor de STRIPE_KEY' });
    expect(eye.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(eye);
    expect(stripe.type).toBe('text');
    expect(stripe.value).toBe('sk_live_x');
    // Only that one; the others stay hidden.
    expect(api.type).toBe('password');
    const hide = screen.getByRole('button', { name: 'Ocultar el valor de STRIPE_KEY' });
    expect(hide.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Mostrar el valor de API_URL' })).toBeTruthy();

    fireEvent.click(hide);
    expect(stripe.type).toBe('password');
    // The button never sends the form.
    expect(calls.some((c) => c.key.endsWith('/provision'))).toBe(false);
  });

  it('sends the confirmed plan as an object and shows each step of the result', async () => {
    const result: ProvisionResult = {
      ok: false,
      appUuid: 'app-1',
      url: 'https://tienda.example.com/',
      deployStarted: true,
      steps: [
        { step: 'Aplicación', status: 'done', detail: 'Creada en Coolify.' },
        { step: 'Variable STRIPE_KEY', status: 'failed', detail: 'Coolify respondió 422' },
        { step: 'Primer deploy', status: 'skipped', detail: 'Lo lanzas tú.' },
      ],
    };
    const { calls, onCreated } = open({
      'POST /api/projects/p1/coolify/proposal': () => json(proposal),
      'POST /api/projects/p1/coolify/provision': () => json(result),
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Proponer con Claude' }));
    await screen.findByText('Revisa el puerto.');
    fireEvent.change(screen.getByLabelText('Valor de STRIPE_KEY'), {
      target: { value: 'sk_live_x' },
    });
    fireEvent.change(screen.getByLabelText('Nombre del proyecto nuevo'), {
      target: { value: 'Tienda' },
    });
    fireEvent.change(screen.getByLabelText(/^Dominio/), {
      target: { value: 'https://tienda.example.com' },
    });
    fireEvent.click(screen.getByLabelText(/Clave de despliegue que crea DevPod/));
    fireEvent.click(screen.getByRole('button', { name: 'Crear en Coolify' }));

    await screen.findByLabelText('Pasos');
    expect(calls.find((c) => c.key === 'POST /api/projects/p1/coolify/provision')?.body).toEqual({
      repoId: 'main',
      serverUuid: 's1',
      project: { name: 'Tienda' },
      environment: 'production',
      source: { kind: 'deploy_key' },
      branch: 'preview',
      name: 'tienda-api',
      buildPack: 'dockerfile',
      port: '8080',
      baseDirectory: '/api',
      domain: 'https://tienda.example.com',
      env: [{ key: 'STRIPE_KEY', value: 'sk_live_x', buildTime: false }],
      databases: [{ type: 'postgresql', name: 'tienda-api-postgresql', envKey: 'DATABASE_URL' }],
      deploy: true,
    });
    expect(screen.getByText(/La app se creó, pero algo falló/)).toBeTruthy();
    expect(screen.getByText('✗ Variable STRIPE_KEY')).toBeTruthy();
    expect(screen.getByText('– Primer deploy')).toBeTruthy();
    expect(
      (screen.getByRole('link', { name: 'https://tienda.example.com/' }) as HTMLAnchorElement).rel,
    ).toContain('noopener');
    // The repo has its app now: the list reloads.
    expect(onCreated).toHaveBeenCalled();
  });

  it('says which field is wrong, in Spanish, before sending anything', async () => {
    const { calls } = open({
      'POST /api/projects/p1/coolify/proposal': () => json(proposal),
      'POST /api/projects/p1/coolify/provision': () =>
        json({ ok: true, appUuid: 'a', url: null, deployStarted: false, steps: [] }),
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Proponer con Claude' }));
    await screen.findByText('Revisa el puerto.');

    // The name of the variable of the database is typed as something else than a name.
    const dbVar = screen.getByLabelText('Variable que recibe su URL') as HTMLInputElement;
    fireEvent.change(dbVar, { target: { value: 'DATABASE-URL' } });
    // A variable with a value and no name, and a port that is not a number.
    fireEvent.click(screen.getByRole('button', { name: '+ Agregar variable' }));
    fireEvent.change(screen.getAllByLabelText('Valor de la variable')[0] as HTMLElement, {
      target: { value: 'algo' },
    });
    fireEvent.change(screen.getByLabelText('Puerto de la app'), { target: { value: '80a' } });
    // Nothing is said until Crear is pressed.
    expect(screen.queryByRole('alert')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Crear en Coolify' }));
    await waitFor(() => expect(dbVar.getAttribute('aria-invalid')).toBe('true'));
    // Nothing was sent, and the message is the one of the field, not zod's English one.
    expect(calls.some((c) => c.key.endsWith('/provision'))).toBe(false);
    expect(screen.queryByText(/Invalid string/)).toBeNull();
    expect(screen.getAllByText(/letras, números y guion bajo/)).toHaveLength(1);
    expect(screen.getByText(/El puerto son solo números/)).toBeTruthy();
    expect(screen.getByText(/Falta el nombre de la variable/)).toBeTruthy();
    expect(screen.getByText('Hay 3 datos por corregir (marcados en rojo).')).toBeTruthy();
    // The first wrong field gets the focus.
    await waitFor(() => expect(document.activeElement?.getAttribute('aria-invalid')).toBe('true'));
    // The label says it is the name of a variable, not the URL.
    expect(screen.getByText(/no la URL/)).toBeTruthy();

    // Fixing a field clears its message on the spot, and a valid form is sent.
    fireEvent.change(dbVar, { target: { value: 'DATABASE_URL' } });
    expect(dbVar.getAttribute('aria-invalid')).toBeNull();
    fireEvent.change(screen.getByLabelText('Puerto de la app'), { target: { value: '8080' } });
    fireEvent.click(screen.getByRole('button', { name: 'Quitar variable' }));
    fireEvent.click(screen.getByRole('button', { name: 'Crear en Coolify' }));
    await screen.findByLabelText('Pasos');
    expect(calls.filter((c) => c.key.endsWith('/provision'))).toHaveLength(1);
    expect(calls.find((c) => c.key.endsWith('/provision'))?.body).toMatchObject({
      port: '8080',
      databases: [{ envKey: 'DATABASE_URL' }],
    });
  });

  it('a database variable left empty is not an error, and a name with a dash is', async () => {
    const { calls } = open({
      'POST /api/projects/p1/coolify/proposal': () => json(proposal),
      'POST /api/projects/p1/coolify/provision': () =>
        json({ ok: true, appUuid: 'a', url: null, deployStarted: false, steps: [] }),
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Proponer con Claude' }));
    await screen.findByText('Revisa el puerto.');
    fireEvent.change(screen.getByLabelText('Variable que recibe su URL'), {
      target: { value: '' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Crear en Coolify' }));
    await screen.findByLabelText('Pasos');
    expect(
      (calls.find((c) => c.key.endsWith('/provision'))?.body as { databases: object[] }).databases,
    ).toEqual([{ type: 'postgresql', name: 'tienda-api-postgresql' }]);
  });

  it('uses an existing Coolify project and the GitHub App when that is chosen', async () => {
    const { calls } = open({
      'POST /api/projects/p1/coolify/provision': () =>
        json({ ok: true, appUuid: 'a', url: null, deployStarted: false, steps: [] }),
    });
    fireEvent.change(await screen.findByLabelText('Proyecto de Coolify'), {
      target: { value: 'cp1' },
    });
    expect((screen.getByLabelText('Entorno') as HTMLInputElement).value).toBe('production');
    expect(screen.getByText('En este proyecto: production, staging')).toBeTruthy();
    fireEvent.click(screen.getByLabelText(/Lanzar el primer deploy/));
    fireEvent.click(screen.getByRole('button', { name: 'Crear en Coolify' }));
    await screen.findByLabelText('Pasos');
    expect(calls.find((c) => c.key.endsWith('/provision'))?.body).toMatchObject({
      project: { uuid: 'cp1' },
      source: { kind: 'github_app', githubAppUuid: 'g1' },
      deploy: false,
      env: [],
      databases: [],
    });
  });

  it('shows the error and keeps the form when nothing was created', async () => {
    open({
      'POST /api/projects/p1/coolify/provision': () =>
        json({ error: 'coolify_error', message: 'Coolify respondió 422: name: duplicado' }, 502),
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Crear en Coolify' }));
    expect((await screen.findByRole('alert')).textContent).toContain('name: duplicado');
    expect(screen.getByRole('button', { name: 'Crear en Coolify' })).toBeTruthy();
  });

  it('says how to connect Coolify when there is no connection', async () => {
    server({
      'GET /api/coolify/options': () =>
        json(
          { error: 'no_connection', message: 'Primero conecta Coolify con un token de escritura.' },
          409,
        ),
    });
    render(
      <DeployAppModal
        project={project}
        repo={repo}
        onClose={() => undefined}
        onCreated={() => undefined}
      />,
    );
    expect((await screen.findByRole('alert')).textContent).toContain('Primero conecta Coolify');
  });
});

describe('the repos list', () => {
  it('offers the Coolify app only to admins, for a ready repo that has none', async () => {
    server({});
    const { rerender } = render(
      <ProjectRepos project={project} onChanged={() => undefined} isAdmin />,
    );
    // Only the repo without an app has the button.
    expect(screen.getAllByRole('button', { name: 'Crear app en Coolify' })).toHaveLength(1);
    rerender(<ProjectRepos project={project} onChanged={() => undefined} />);
    expect(screen.queryByRole('button', { name: 'Crear app en Coolify' })).toBeNull();
    rerender(<ProjectRepos project={project} onChanged={() => undefined} isAdmin />);
    fireEvent.click(screen.getByRole('button', { name: 'Crear app en Coolify' }));
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy());
  });
});
