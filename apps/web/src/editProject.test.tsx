// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ProjectDto } from '@devpod/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EditProjectButton, EditProjectForm } from './components/EditProjectForm.js';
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
      coolifyAppUuid: 'app1',
      previewBranch: 'preview',
      workflowMode: 'chat',
    });
    expect(projectChanges(project, values)).toEqual({ ok: 'unchanged' });
    expect(projectChanges(project, { ...values, name: ' Tienda ' })).toEqual({ ok: 'unchanged' });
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
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe('/api/projects/p1');
    expect(init?.method).toBe('PATCH');
    expect(JSON.parse(String(init?.body))).toEqual({
      previewBranch: 'staging',
      coolifyAppUuid: 'app2',
    });
  });

  it('shows a rejected token next to its field', async () => {
    vi.stubGlobal(
      'fetch',
      respond(422, {
        error: 'no_push_permission',
        message: 'El token no puede subir cambios a este repo.',
        field: 'token',
      }),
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
    expect(fetch).not.toHaveBeenCalled();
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
