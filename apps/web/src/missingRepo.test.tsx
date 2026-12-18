// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { GithubTokenDto, ProjectDto } from '@devpod/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MissingRepoPrompt, repoNameOf } from './components/MissingRepoPrompt.js';
import { NewProjectForm } from './components/NewProjectForm.js';
import { ProjectRepos } from './components/ProjectRepos.js';
import { forgetGithubRepos } from './hooks/useGithub.js';
import { validateNewProject, emptyNewProject } from './newProject.js';

const token: GithubTokenDto = {
  id: 't1',
  name: 'Personal',
  login: 'ana',
  expiresAt: null,
  createdAt: '',
  projects: [],
};
const project: ProjectDto = {
  id: 'p1',
  slug: 'tienda',
  name: 'Tienda',
  repoUrl: 'https://github.com/acme/api.git',
  previewBranch: 'preview',
  coolifyAppUuid: null,
  workflowMode: 'chat',
  status: 'ready',
  statusDetail: null,
  createdAt: '',
  repos: [],
};
const notFound = (field: string): [number, unknown] => [
  422,
  {
    error: 'repo_not_found',
    message: 'No se encontró el repo, o el token no tiene acceso a él.',
    field,
  },
];

let sent: { method: string; url: string; body: Record<string, unknown> }[];
/** One answer per POST, in order. */
let posts: [number, unknown][];

beforeEach(() => {
  forgetGithubRepos();
  sent = [];
  posts = [];
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    let result: [number, unknown];
    if (method !== 'GET') {
      sent.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : {} });
      result = posts.shift() ?? [202, project];
    } else {
      result = /\/repos$/.test(url)
        ? [200, { login: 'ana', repos: [], truncated: false }]
        : [200, [token]];
    }
    const [status, body] = result;
    return Promise.resolve(new Response(JSON.stringify(body), { status }));
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const type = (element: HTMLElement, value: string) =>
  fireEvent.change(element, { target: { value } });

describe('repoNameOf', () => {
  it('names the repo of a link, or shows the text as typed', () => {
    expect(repoNameOf('https://github.com/acme/nueva')).toBe('acme/nueva');
    expect(repoNameOf('https://github.com/acme/nueva.git/')).toBe('acme/nueva');
    expect(repoNameOf('  algo raro ')).toBe('algo raro');
  });
});

describe('validateNewProject with repos to create (F21)', () => {
  const values = {
    ...emptyNewProject,
    name: 'Tienda',
    token: 'github_pat_11ABCDEFGHIJKLMNOPQRSTUV',
    repoUrl: 'https://github.com/acme/nueva',
    repos: [
      {
        repoUrl: 'https://github.com/acme/web',
        folder: '',
        role: 'other' as const,
        token: '',
        tokenId: '',
      },
    ],
  };

  it('carries the choice only for the repo it was made for', () => {
    const checked = validateNewProject(values, {
      repoUrl: { private: false, description: ' Mi tienda ' },
    });
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    expect(checked.input.createIfMissing).toEqual({ private: false, description: ' Mi tienda ' });
    expect(checked.input.repos?.[0]).not.toHaveProperty('createIfMissing');

    const extra = validateNewProject(values, {
      'repos.0.repoUrl': { private: true, description: '' },
    });
    if (!extra.ok) throw new Error('should be valid');
    expect(extra.input).not.toHaveProperty('createIfMissing');
    expect(extra.input.repos?.[0]?.createIfMissing).toEqual({ private: true });
  });

  it('sends nothing about creating unless the person chose it', () => {
    const checked = validateNewProject(values);
    if (!checked.ok) throw new Error('should be valid');
    expect(JSON.stringify(checked.input)).not.toContain('createIfMissing');
  });
});

describe('MissingRepoPrompt', () => {
  it('asks, with private as the default, and never creates by itself', () => {
    const onCreate = vi.fn();
    render(
      <MissingRepoPrompt
        repoUrl="https://github.com/acme/nueva"
        busy={false}
        onCreate={onCreate}
        onDismiss={() => undefined}
      />,
    );
    expect(screen.getByText('acme/nueva')).toBeTruthy();
    expect((screen.getByLabelText('Privado') as HTMLInputElement).checked).toBe(true);
    expect(onCreate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText('Público'));
    type(screen.getByLabelText(/Descripción/), '  Mi tienda  ');
    fireEvent.click(screen.getByRole('button', { name: 'Crear el repo y continuar' }));
    expect(onCreate).toHaveBeenCalledWith({ private: false, description: 'Mi tienda' });
  });
});

describe('new project whose repo does not exist', () => {
  async function fill() {
    render(<NewProjectForm onCreated={vi.fn()} />);
    const picker = await screen.findByRole('combobox', { name: 'Repo de GitHub' });
    type(screen.getByLabelText('Nombre'), 'Nueva');
    type(picker, 'https://github.com/acme/nueva');
    fireEvent.click(screen.getByRole('button', { name: 'Crear proyecto' }));
  }

  it('asks before creating it, then sends the project with the choice', async () => {
    posts = [notFound('repoUrl')];
    const onCreated = vi.fn();
    render(<NewProjectForm onCreated={onCreated} />);
    type(screen.getByLabelText('Nombre'), 'Nueva');
    type(
      await screen.findByRole('combobox', { name: 'Repo de GitHub' }),
      'https://github.com/acme/nueva',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Crear proyecto' }));

    const prompt = await screen.findByRole('group', { name: /no existe en GitHub/ });
    // The first request asked for nothing to be created.
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).not.toHaveProperty('createIfMissing');
    expect(within(prompt).getByText('acme/nueva')).toBeTruthy();
    // The question replaces the error text.
    expect(screen.queryByText(/No se encontró el repo/)).toBeNull();

    fireEvent.click(within(prompt).getByLabelText('Público'));
    fireEvent.click(within(prompt).getByRole('button', { name: 'Crear el repo y continuar' }));
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    expect(sent).toHaveLength(2);
    expect(sent[1]?.body).toMatchObject({
      repoUrl: 'https://github.com/acme/nueva',
      createIfMissing: { private: false },
    });
    expect(screen.queryByRole('group', { name: /no existe en GitHub/ })).toBeNull();
  });

  it('can be dismissed, and goes away when the link is corrected', async () => {
    posts = [notFound('repoUrl')];
    await fill();
    const prompt = await screen.findByRole('group', { name: /no existe en GitHub/ });
    fireEvent.click(within(prompt).getByRole('button', { name: 'No, corregir el link' }));
    expect(screen.queryByRole('group', { name: /no existe en GitHub/ })).toBeNull();
    expect(sent).toHaveLength(1);

    posts = [notFound('repoUrl')];
    fireEvent.click(screen.getByRole('button', { name: 'Crear proyecto' }));
    await screen.findByRole('group', { name: /no existe en GitHub/ });
    type(screen.getByRole('combobox', { name: 'Repo de GitHub' }), 'https://github.com/acme/otra');
    expect(screen.queryByRole('group', { name: /no existe en GitHub/ })).toBeNull();
  });

  it('shows what GitHub says if creating it fails, next to the link', async () => {
    posts = [
      notFound('repoUrl'),
      [
        409,
        {
          error: 'repo_name_rejected',
          message: 'GitHub no aceptó ese nombre: puede que ya exista un repo con él.',
          field: 'repoUrl',
        },
      ],
    ];
    await fill();
    const prompt = await screen.findByRole('group', { name: /no existe en GitHub/ });
    fireEvent.click(within(prompt).getByRole('button', { name: 'Crear el repo y continuar' }));
    expect(await screen.findByText(/GitHub no aceptó ese nombre/)).toBeTruthy();
    expect(screen.queryByRole('group', { name: /no existe en GitHub/ })).toBeNull();
  });

  it('asks about the extra repo that is missing, and flags only that one', async () => {
    posts = [notFound('repos.0.repoUrl')];
    render(<NewProjectForm onCreated={vi.fn()} />);
    const pickers = await screen.findAllByRole('combobox', { name: 'Repo de GitHub' });
    type(screen.getByLabelText('Nombre'), 'Dos');
    type(pickers[0] as HTMLElement, 'https://github.com/acme/api');
    fireEvent.click(screen.getByRole('button', { name: '+ Agregar otro repo' }));
    const second = (await screen.findAllByRole('combobox', { name: 'Repo de GitHub' }))[1];
    type(second as HTMLElement, 'https://github.com/acme/web2');
    fireEvent.click(screen.getByRole('button', { name: 'Crear proyecto' }));

    const prompt = await screen.findByRole('group', { name: /no existe en GitHub/ });
    expect(within(prompt).getByText('acme/web2')).toBeTruthy();
    fireEvent.click(within(prompt).getByRole('button', { name: 'Crear el repo y continuar' }));
    await waitFor(() => expect(sent).toHaveLength(2));
    const body = sent[1]?.body as { createIfMissing?: unknown; repos: Record<string, unknown>[] };
    expect(body.createIfMissing).toBeUndefined();
    expect(body.repos[0]).toMatchObject({
      repoUrl: 'https://github.com/acme/web2',
      createIfMissing: { private: true },
    });
  });
});

describe('adding a repo that does not exist to a project', () => {
  it('asks, then adds it with the choice', async () => {
    const added = {
      id: 'r9',
      principal: false,
      path: 'docs',
      repoUrl: 'https://github.com/acme/docs.git',
      role: 'other',
      previewBranch: 'preview',
      coolifyAppUuid: null,
      status: 'creating',
      statusDetail: null,
    };
    posts = [notFound('repoUrl'), [202, added]];
    const onChanged = vi.fn();
    render(<ProjectRepos project={project} onChanged={onChanged} />);
    fireEvent.click(screen.getByText('+ Agregar repo'));
    const picker = await screen.findByRole('combobox', { name: 'Repo de GitHub' });
    type(picker, 'https://github.com/acme/docs');
    fireEvent.click(screen.getByText('Agregar y clonar'));

    const prompt = await screen.findByRole('group', { name: /no existe en GitHub/ });
    expect(sent[0]?.body).not.toHaveProperty('createIfMissing');
    type(within(prompt).getByLabelText(/Descripción/), 'Documentación');
    fireEvent.click(within(prompt).getByRole('button', { name: 'Crear el repo y continuar' }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(sent[1]?.body).toMatchObject({
      repoUrl: 'https://github.com/acme/docs',
      createIfMissing: { private: true, description: 'Documentación' },
    });
  });
});
