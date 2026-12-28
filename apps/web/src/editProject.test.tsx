// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ProjectDto } from '@devpod/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EditProjectButton, EditProjectForm } from './components/EditProjectForm.js';
import { ProjectRepos } from './components/ProjectRepos.js';
import { editValuesOf, projectChanges } from './editProject.js';
import { parseRoute, routeHash } from './route.js';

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
  coolifyAppUuid: 'app1',
  workflowMode: 'chat',
  status: 'ready',
  statusDetail: null,
  createdAt: '',
  repos: [],
};

describe('edit route', () => {
  it('lives at #/p/<id>/edit', () => {
    expect(parseRoute('#/p/p1/edit')).toEqual({ name: 'edit', projectId: 'p1' });
    expect(parseRoute('#/p/p1/edit/x')).toEqual({ name: 'project', projectId: 'p1', tab: 'chat' });
    expect(routeHash({ name: 'edit', projectId: 'a b' })).toBe('#/p/a%20b/edit');
  });
});

describe('projectChanges', () => {
  const values = editValuesOf(project);

  it('starts from the project, with the token empty', () => {
    expect(values).toEqual({
      name: 'Tienda',
      token: '',
      tokenId: '',
      coolifyAppUuid: 'app1',
      previewBranch: 'preview',
      workflowMode: 'chat',
      repoRole: 'other',
    });
    expect(projectChanges(project, values)).toEqual({ ok: 'unchanged' });
    expect(projectChanges(project, { ...values, name: ' Tienda ' })).toEqual({ ok: 'unchanged' });
  });

  it('sends the role of the principal repo when it changes', () => {
    expect(projectChanges(project, { ...values, repoRole: 'frontend' })).toEqual({
      ok: true,
      input: { repoRole: 'frontend' },
    });
  });

  it('sends only what changed; an emptied Coolify field unlinks the app', () => {
    expect(
      projectChanges(project, { ...values, previewBranch: 'staging', coolifyAppUuid: '' }),
    ).toEqual({ ok: true, input: { previewBranch: 'staging', coolifyAppUuid: null } });
    expect(
      projectChanges(project, { ...values, token: 'github_pat_11NUEVO000000000000000' }),
    ).toMatchObject({ ok: true, input: { token: 'github_pat_11NUEVO000000000000000' } });
  });

  it('checks the values with the server schema', () => {
    expect(projectChanges(project, { ...values, previewBranch: 'a b' })).toEqual({
      ok: false,
      errors: { previewBranch: 'Nombre de rama inválido' },
    });
    expect(projectChanges(project, { ...values, name: '' })).toMatchObject({
      ok: false,
      errors: { name: 'Ponle un nombre al proyecto' },
    });
  });
});

describe('EditProjectForm', () => {
  const respond = (status: number, body: unknown) =>
    vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(() =>
      Promise.resolve(new Response(JSON.stringify(body), { status })),
    );

  it('saves the changed fields with PATCH and never shows the token', async () => {
    const saved = { ...project, previewBranch: 'staging', coolifyAppUuid: 'app2' };
    const fetch = respond(200, saved);
    vi.stubGlobal('fetch', fetch);
    const onSaved = vi.fn();
    render(<EditProjectForm project={project} onSaved={onSaved} onCancel={() => undefined} />);
    expect((screen.getByLabelText(/Token de GitHub nuevo/) as HTMLInputElement).value).toBe('');
    expect(screen.getByText('acme/tienda')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Rama de preview'), { target: { value: 'staging' } });
    fireEvent.change(screen.getByLabelText(/App de Coolify/), { target: { value: 'app2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(saved));
    const [url, init] = fetch.mock.calls.find(([, options]) => options?.method !== 'GET') ?? [];
    expect(url).toBe('/api/projects/p1');
    expect(init?.method).toBe('PATCH');
    expect(JSON.parse(String(init?.body))).toEqual({
      previewBranch: 'staging',
      coolifyAppUuid: 'app2',
    });
  });

  it('shows a rejected token next to its field', async () => {
    // Only saving the project is refused: the context of the project (F39) loads as usual.
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) =>
        Promise.resolve(
          url.endsWith('/context')
            ? Response.json({ text: '', updatedAt: null })
            : Response.json(
                {
                  error: 'no_push_permission',
                  message: 'El token no puede subir cambios a este repo.',
                  field: 'token',
                },
                { status: init?.method === 'PATCH' ? 422 : 200 },
              ),
        ),
      ),
    );
    const onSaved = vi.fn();
    render(<EditProjectForm project={project} onSaved={onSaved} onCancel={() => undefined} />);
    fireEvent.change(screen.getByLabelText(/Token de GitHub nuevo/), {
      target: { value: 'github_pat_11SINPUSH0000000000000' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect(await screen.findByText('El token no puede subir cambios a este repo.')).toBeTruthy();
    expect(screen.getByLabelText(/Token de GitHub nuevo/).getAttribute('aria-invalid')).toBe(
      'true',
    );
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('says when there is nothing to save, without asking the server', () => {
    const fetch = respond(200, project);
    vi.stubGlobal('fetch', fetch);
    render(
      <EditProjectForm project={project} onSaved={() => undefined} onCancel={() => undefined} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect(screen.getByRole('alert').textContent).toBe('No hay cambios que guardar.');
    expect(fetch.mock.calls.filter(([, options]) => options?.method !== 'GET')).toEqual([]);
  });

  it('the edit button shows only for ready projects', () => {
    const { rerender } = render(<EditProjectButton project={project} onClick={() => undefined} />);
    expect(screen.getByRole('button', { name: 'Editar proyecto' })).toBeTruthy();
    rerender(
      <EditProjectButton project={{ ...project, status: 'creating' }} onClick={() => undefined} />,
    );
    expect(screen.queryByRole('button', { name: 'Editar proyecto' })).toBeNull();
  });
});

describe('ProjectRepos', () => {
  const workspace: ProjectDto = {
    ...project,
    repos: [
      {
        id: 'main',
        principal: true,
        path: 'api',
        repoUrl: project.repoUrl,
        role: 'backend',
        previewBranch: 'preview',
        coolifyAppUuid: 'app1',
        status: 'ready',
        statusDetail: null,
      },
      {
        id: 'r2',
        principal: false,
        path: 'web',
        repoUrl: 'https://github.com/acme/web',
        role: 'frontend',
        previewBranch: 'preview',
        coolifyAppUuid: null,
        status: 'ready',
        statusDetail: null,
      },
      {
        id: 'r3',
        principal: false,
        path: 'docs',
        repoUrl: 'https://github.com/acme/docs',
        role: 'other',
        previewBranch: 'preview',
        coolifyAppUuid: null,
        status: 'error',
        statusDetail: 'clone failed: not found',
      },
    ],
  };

  it('lists every repo with its folder, role and state', () => {
    render(<ProjectRepos project={workspace} onChanged={() => undefined} />);
    expect(screen.getByText('acme/web')).toBeTruthy();
    expect(screen.getByText(/Carpeta web\//)).toBeTruthy();
    expect(screen.getByText(/Carpeta api\/ · primer repo · Backend/)).toBeTruthy();
    expect(screen.getByText('clone failed: not found')).toBeTruthy();
    expect(screen.getByText('Listo')).toBeTruthy();
  });

  it('adds a repo with POST and reloads the projects', async () => {
    const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(() =>
      Promise.resolve(
        new Response(JSON.stringify({ ...workspace.repos[1], id: 'r4', status: 'creating' }), {
          status: 202,
        }),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const onChanged = vi.fn();
    render(<ProjectRepos project={workspace} onChanged={onChanged} />);
    fireEvent.click(screen.getByText('+ Agregar repo'));
    fireEvent.change(screen.getByLabelText('Repo de GitHub'), {
      target: { value: 'https://github.com/acme/api' },
    });
    fireEvent.click(screen.getByText('Agregar y clonar'));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls.find(([, options]) => options?.method !== 'GET') ?? [];
    expect(url).toBe('/api/projects/p1/repos');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({
      repoUrl: 'https://github.com/acme/api',
      role: 'other',
      previewBranch: 'preview',
    });
  });

  it('shows the server error next to its field', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              error: 'folder_taken',
              message: 'Ya hay una carpeta con ese nombre',
              field: 'folder',
            }),
            { status: 409 },
          ),
        ),
      ),
    );
    render(<ProjectRepos project={workspace} onChanged={() => undefined} />);
    fireEvent.click(screen.getByText('+ Agregar repo'));
    fireEvent.change(screen.getByLabelText('Repo de GitHub'), {
      target: { value: 'https://github.com/acme/api' },
    });
    fireEvent.click(screen.getByText('Agregar y clonar'));
    expect(await screen.findByText('Ya hay una carpeta con ese nombre')).toBeTruthy();
  });

  it('removes an extra repo after confirming, never the principal', async () => {
    const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(() =>
      Promise.resolve(new Response(null, { status: 204 })),
    );
    vi.stubGlobal('fetch', fetchMock);
    const onChanged = vi.fn();
    render(<ProjectRepos project={workspace} onChanged={onChanged} />);
    // Two extras can be removed; the principal has no button.
    expect(screen.getAllByText('Quitar')).toHaveLength(2);
    const [removeWeb] = screen.getAllByText('Quitar');
    if (removeWeb) fireEvent.click(removeWeb);
    expect(screen.getByText('¿Quitar acme/web?')).toBeTruthy();
    const dialog = screen.getByRole('alertdialog');
    fireEvent.click(within(dialog).getByText('Quitar'));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('/api/projects/p1/repos/r2');
    expect(init?.method).toBe('DELETE');
  });
});
