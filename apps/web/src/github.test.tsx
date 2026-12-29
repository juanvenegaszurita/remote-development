// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { GithubRepoOption, GithubTokenDto, ProjectDto } from '@devpod/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { matchRepos, ownersOf } from './components/GithubFields.js';
import { expiryText, GithubPage } from './components/GithubPage.js';
import { NewProjectForm } from './components/NewProjectForm.js';
import { ProjectRepos } from './components/ProjectRepos.js';
import { forgetGithubRepos } from './hooks/useGithub.js';
import { parseRoute, routeHash } from './route.js';

const token = (id: string, name: string, projects: string[] = []): GithubTokenDto => ({
  id,
  name,
  login: 'ana',
  expiresAt: null,
  createdAt: '',
  projects,
});
const repo = (fullName: string, description: string | null = null): GithubRepoOption => ({
  fullName,
  url: `https://github.com/${fullName}`,
  private: true,
  description,
});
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

let tokens: GithubTokenDto[];
let repos: Record<string, GithubRepoOption[]>;
let sent: { method: string; url: string; body: unknown }[];
let answer: (url: string) => [number, unknown];

beforeEach(() => {
  forgetGithubRepos();
  tokens = [token('t1', 'Personal'), token('t2', 'Trabajo')];
  repos = {
    t1: [repo('ana/tienda', 'La tienda online'), repo('ana/blog')],
    t2: [repo('acme/web'), repo('acme/api')],
  };
  sent = [];
  answer = () => [202, project];
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    let result: [number, unknown];
    if (method !== 'GET') {
      sent.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      result = answer(url);
    } else {
      const id = /tokens\/(\w+)\/repos$/.exec(url)?.[1];
      result = id ? [200, { login: 'ana', repos: repos[id], truncated: false }] : [200, tokens];
    }
    const [status, body] = result;
    return Promise.resolve(
      new Response(body === undefined ? null : JSON.stringify(body), { status }),
    );
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** The rows of the repo list (a select's options are options too). */
const rows = () => within(screen.getByRole('listbox')).getAllByRole('option');
const type = (element: HTMLElement, value: string) =>
  fireEvent.change(element, { target: { value } });

describe('new project with saved tokens', () => {
  it('starts with the first token and picks the repo from its list', async () => {
    const onCreated = vi.fn();
    render(<NewProjectForm onCreated={onCreated} />);
    type(screen.getByLabelText('Nombre'), 'Tienda');
    const picker = await screen.findByRole('combobox', { name: 'Repo de GitHub' });
    await screen.findByText(/2 repos donde puedes escribir/);
    fireEvent.focus(picker);
    expect(rows()).toHaveLength(2);
    type(picker, 'online');
    expect(rows()).toHaveLength(1);
    fireEvent.click(rows()[0] as HTMLElement);
    expect((picker as HTMLInputElement).value).toBe('ana/tienda');
    expect(screen.queryByRole('listbox')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Crear proyecto' }));
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    expect(sent[0]?.body).toMatchObject({
      name: 'Tienda',
      tokenId: 't1',
      repoUrl: 'https://github.com/ana/tienda',
    });
    expect(sent[0]?.body).not.toHaveProperty('token');
  });

  it('works with the keyboard, and takes a pasted link', async () => {
    render(<NewProjectForm onCreated={() => undefined} />);
    const picker = (await screen.findByRole('combobox', {
      name: 'Repo de GitHub',
    })) as HTMLInputElement;
    await screen.findByText(/2 repos donde/);
    fireEvent.focus(picker);
    fireEvent.keyDown(picker, { key: 'ArrowDown' });
    fireEvent.keyDown(picker, { key: 'Enter' });
    expect(picker.value).toBe('ana/blog');
    type(picker, 'https://github.com/otra/cosa');
    type(screen.getByLabelText('Nombre'), 'X');
    fireEvent.click(screen.getByRole('button', { name: 'Crear proyecto' }));
    await waitFor(() =>
      expect(sent[0]?.body).toMatchObject({ repoUrl: 'https://github.com/otra/cosa' }),
    );
  });

  it('asks to choose a repo when the text is not one', async () => {
    render(<NewProjectForm onCreated={() => undefined} />);
    const picker = await screen.findByRole('combobox', { name: 'Repo de GitHub' });
    await screen.findByText(/2 repos donde/);
    type(picker, 'nada');
    expect(screen.getByText(/Ningún repo coincide/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Crear proyecto' }));
    expect(screen.getByText('Elige un repo de la lista o pega su link.')).toBeTruthy();
    expect(sent).toEqual([]);
  });

  it('changes of token change the repos; pasting one goes back to the link', async () => {
    render(<NewProjectForm onCreated={() => undefined} />);
    const select = await screen.findByRole('combobox', { name: 'Token de GitHub' });
    type(select, 't2');
    await screen.findByText(/2 repos donde/);
    fireEvent.focus(screen.getByRole('combobox', { name: 'Repo de GitHub' }));
    expect(rows()[0]?.textContent).toContain('acme/web');
    type(select, 'paste');
    expect(screen.queryByRole('combobox', { name: 'Repo de GitHub' })).toBeNull();
    expect(screen.getByLabelText('Repo de GitHub').getAttribute('type')).toBe('url');
    expect(screen.getByLabelText('Token de GitHub').getAttribute('type')).toBe('password');
  });

  it('an extra repo offers the repos of the first one’s token', async () => {
    render(<NewProjectForm onCreated={() => undefined} />);
    await screen.findByText(/2 repos donde/);
    fireEvent.click(screen.getByText('+ Agregar otro repo'));
    const pickers = await screen.findAllByRole('combobox', { name: 'Repo de GitHub' });
    expect(pickers).toHaveLength(2);
    const extra = pickers[1] as HTMLElement;
    await waitFor(() => expect(screen.getAllByText(/2 repos donde/)).toHaveLength(2));
    fireEvent.focus(extra);
    fireEvent.click(screen.getByRole('option', { name: /ana\/blog/ }));
    expect((extra as HTMLInputElement).value).toBe('ana/blog');
  });

  it('without saved tokens it is the form of always', async () => {
    tokens = [];
    render(<NewProjectForm onCreated={() => undefined} />);
    expect(await screen.findByRole('link', { name: 'Tokens de GitHub' })).toBeTruthy();
    expect(screen.getByLabelText('Token de GitHub').getAttribute('type')).toBe('password');
    expect(screen.getByLabelText('Repo de GitHub').getAttribute('type')).toBe('url');
  });
});

describe('add a repo to a project', () => {
  it('sends the saved token and the chosen repo', async () => {
    const onChanged = vi.fn();
    answer = () => [
      202,
      {
        id: 'r1',
        principal: false,
        path: 'blog',
        repoUrl: 'https://github.com/ana/blog.git',
        role: 'other',
        previewBranch: 'preview',
        coolifyAppUuid: null,
        status: 'creating',
        statusDetail: null,
      },
    ];
    render(<ProjectRepos project={project} onChanged={onChanged} />);
    fireEvent.click(screen.getByText('+ Agregar repo'));
    await screen.findByText(/2 repos donde/);
    fireEvent.focus(screen.getByRole('combobox', { name: 'Repo de GitHub' }));
    fireEvent.click(screen.getByRole('option', { name: /ana\/blog/ }));
    fireEvent.click(screen.getByText('Agregar y clonar'));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(sent[0]?.body).toEqual({
      tokenId: 't1',
      repoUrl: 'https://github.com/ana/blog',
      role: 'other',
      previewBranch: 'preview',
    });
  });
});

describe('GithubPage', () => {
  it('lives at #/github', () => {
    // The old address still opens it, as a section of the settings (F40).
    expect(parseRoute('#/github')).toEqual({ name: 'settings', section: 'github' });
    expect(parseRoute('#/settings/github')).toEqual({ name: 'settings', section: 'github' });
    expect(routeHash({ name: 'settings', section: 'github' })).toBe('#/settings/github');
  });

  it('adds a token and shows an error next to its field', async () => {
    tokens = [];
    render(<GithubPage />);
    await screen.findByText('Todavía no guardas tokens.');
    const box = screen.getByLabelText('Token de GitHub');
    type(box, 'github_pat_malo');
    answer = () => [422, { error: 'invalid_token', message: 'GitHub rechazó', field: 'token' }];
    fireEvent.click(screen.getByRole('button', { name: 'Guardar token' }));
    expect(await screen.findByText('GitHub rechazó')).toBeTruthy();
    expect(box.getAttribute('aria-invalid')).toBe('true');
    answer = () => [201, token('t3', 'Nuevo')];
    tokens = [token('t3', 'Nuevo')];
    fireEvent.click(screen.getByRole('button', { name: 'Guardar token' }));
    expect(await screen.findByText(/Nuevo/)).toBeTruthy();
    expect((box as HTMLInputElement).value).toBe('');
  });

  it('renews one and names the repos that could not change', async () => {
    tokens = [token('t1', 'Personal', ['Tienda'])];
    answer = () => [
      200,
      {
        token: tokens[0],
        failed: [{ project: 'Tienda', repoUrl: 'https://github.com/acme/web.git' }],
      },
    ];
    render(<GithubPage />);
    expect(await screen.findByText('Lo usa: Tienda')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Renovar' }));
    type(screen.getByLabelText('Token nuevo'), 'github_pat_nuevo');
    fireEvent.click(screen.getByRole('button', { name: 'Renovar token' }));
    expect(await screen.findByText(/No puede escribir en acme\/web \(Tienda\)/)).toBeTruthy();
    expect(sent[0]).toMatchObject({ method: 'PATCH', url: '/api/github/tokens/t1' });
  });

  it('says what happens to the projects before removing one', async () => {
    tokens = [token('t1', 'Personal', ['Tienda'])];
    answer = () => [204, undefined];
    render(<GithubPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Quitar' }));
    const dialog = screen.getByRole('alertdialog');
    expect(dialog.textContent).toContain('(Tienda) siguen funcionando');
    tokens = [];
    fireEvent.click(screen.getAllByRole('button', { name: 'Quitar' }).at(-1) as HTMLElement);
    expect(await screen.findByText('Todavía no guardas tokens.')).toBeTruthy();
    expect(sent[0]).toMatchObject({ method: 'DELETE' });
  });

  it('warns when a token is about to expire', () => {
    const now = Date.parse('2027-01-01T00:00:00Z');
    expect(expiryText(null, now).text).toBe('Sin fecha de vencimiento');
    expect(expiryText('2027-06-01T00:00:00Z', now).color).toBe('text-zinc-500');
    expect(expiryText('2027-01-05T00:00:00Z', now).color).toBe('text-amber-300');
    expect(expiryText('2026-12-20T00:00:00Z', now).text).toMatch(/^Venció/);
  });

  it('finds repos by all the words', () => {
    const list = [repo('acme/web-tienda', 'Front'), repo('acme/api-tienda')];
    expect(matchRepos(list, 'tienda front')).toEqual([list[0]]);
    expect(matchRepos(list, '')).toEqual(list);
  });
});

describe('create a repo with the saved token', () => {
  const open = async () => {
    render(<NewProjectForm onCreated={() => undefined} />);
    await screen.findByText(/2 repos donde/);
    fireEvent.click(screen.getByRole('button', { name: 'Crear repo nuevo' }));
    return screen.getByRole('dialog', { name: 'Crear repo en GitHub' });
  };

  it('creates it in the chosen account and picks it, without sending the project', async () => {
    const dialog = await open();
    expect(within(dialog).queryByLabelText('Cuenta')).toBeNull();
    expect(within(dialog).getByText('Se crea en la cuenta ana, con un README.')).toBeTruthy();
    answer = () => [
      201,
      {
        fullName: 'ana/nueva',
        url: 'https://github.com/ana/nueva',
        private: true,
        description: null,
      },
    ];
    type(within(dialog).getByLabelText('Nombre del repo'), 'nueva');
    type(within(dialog).getByLabelText(/Descripción/), 'Mi app');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Crear repo' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent).toEqual([
      {
        method: 'POST',
        url: '/api/github/tokens/t1/repos',
        body: { name: 'nueva', private: true, description: 'Mi app' },
      },
    ]);
    const picker = screen.getByRole('combobox', { name: 'Repo de GitHub' }) as HTMLInputElement;
    expect(picker.value).toBe('ana/nueva');
    expect(screen.getByText('Repo creado en GitHub y elegido.')).toBeTruthy();

    answer = () => [202, project];
    type(screen.getByLabelText('Nombre'), 'Nueva');
    fireEvent.click(screen.getByRole('button', { name: 'Crear proyecto' }));
    await waitFor(() =>
      expect(sent[1]?.body).toMatchObject({
        tokenId: 't1',
        repoUrl: 'https://github.com/ana/nueva',
      }),
    );
  });

  it('offers the organizations of the token and sends the one chosen', async () => {
    tokens = [token('t2', 'Trabajo')];
    const dialog = await open();
    const account = within(dialog).getByLabelText('Cuenta');
    expect(
      within(account)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['ana (tu cuenta)', 'acme']);
    fireEvent.change(account, { target: { value: 'acme' } });
    fireEvent.click(within(dialog).getByLabelText(/Privado/));
    type(within(dialog).getByLabelText('Nombre del repo'), 'web');
    answer = () => [
      201,
      {
        fullName: 'acme/web',
        url: 'https://github.com/acme/web',
        private: false,
        description: null,
      },
    ];
    fireEvent.click(within(dialog).getByRole('button', { name: 'Crear repo' }));
    await waitFor(() =>
      expect(sent[0]?.body).toEqual({ name: 'web', private: false, owner: 'acme' }),
    );
  });

  it('shows the error next to the name, or the permissions the token lacks', async () => {
    const dialog = await open();
    type(within(dialog).getByLabelText('Nombre del repo'), 'existe');
    answer = () => [409, { error: 'repo_name_rejected', message: 'Ya existe', field: 'name' }];
    fireEvent.click(within(dialog).getByRole('button', { name: 'Crear repo' }));
    expect(await within(dialog).findByText('Ya existe')).toBeTruthy();

    answer = () => [422, { error: 'no_create_permission', message: 'Sin permiso' }];
    fireEvent.click(within(dialog).getByRole('button', { name: 'Crear repo' }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain('Sin permiso');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ver permisos del token' }));
    expect(screen.getByRole('dialog', { name: 'Permisos mínimos del token' })).toBeTruthy();
  });

  it('lists the organizations seen in the repos', () => {
    expect(
      ownersOf([repo('acme/web'), repo('Ana/blog'), repo('beta/x'), repo('acme/api')], 'ana'),
    ).toEqual(['acme', 'beta']);
  });
});

describe('minimum permissions of the token', () => {
  it('opens from the token field and closes with Escape', async () => {
    render(<NewProjectForm onCreated={() => undefined} />);
    await screen.findByText(/2 repos donde/);
    fireEvent.click(screen.getByRole('button', { name: '¿Qué permisos necesita?' }));
    const dialog = screen.getByRole('dialog', { name: 'Permisos mínimos del token' });
    for (const text of ['Contents', 'Metadata', 'Administration', 'All repositories']) {
      expect(within(dialog).getAllByText(text).length).toBeGreaterThan(0);
    }
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens from the tokens page', async () => {
    render(<GithubPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Ver los permisos mínimos' }));
    expect(screen.getByRole('dialog', { name: 'Permisos mínimos del token' })).toBeTruthy();
  });
});
