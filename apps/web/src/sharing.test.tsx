// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { AgentDto, ProjectDto, ProjectMemberDto } from '@devpod/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentsPanel } from './components/AgentsPanel.js';
import { ArchiveButton } from './components/ArchiveButton.js';
import { EditProjectButton } from './components/EditProjectForm.js';
import { ProjectList } from './components/ProjectList.js';
import { ProjectMembers } from './components/ProjectMembers.js';

const project: ProjectDto = {
  id: 'p1',
  slug: 'tienda',
  name: 'Tienda',
  repoUrl: 'https://github.com/x/tienda',
  previewBranch: 'preview',
  coolifyAppUuid: null,
  workflowMode: 'chat',
  status: 'ready',
  statusDetail: null,
  createdAt: '',
  repos: [],
  access: 'owner',
};

const agent: AgentDto = {
  id: 'a1',
  name: 'reviewer',
  description: 'Revisa',
  prompt: 'x',
  tools: null,
  model: 'inherit',
  createdAt: '',
  updatedAt: '',
};

let members: ProjectMemberDto[];
let calls: { url: string; method: string; body: unknown }[];

beforeEach(() => {
  members = [{ userId: 'u1', email: 'yo@example.com', name: 'Yo', role: 'owner' }];
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      calls.push({ url, method, body });
      const json = (value: unknown, status = 200) =>
        Promise.resolve(new Response(JSON.stringify(value), { status }));
      if (url === '/api/projects/p1/members' && method === 'GET') return json(members);
      if (url === '/api/projects/p1/members' && method === 'POST') {
        if (body['email'] === 'nadie@example.com') {
          return json(
            { error: 'user_not_found', message: 'Ese correo no tiene acceso a DevPod.' },
            404,
          );
        }
        const added: ProjectMemberDto = {
          userId: 'u2',
          email: String(body['email']),
          name: '',
          role: 'member',
        };
        members = [...members, added];
        return json(added, 201);
      }
      if (url === '/api/projects/p1/members/u2' && method === 'DELETE') {
        members = members.filter((m) => m.userId !== 'u2');
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      if (url === '/api/agents') return json([agent]);
      return json({}, 404);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ProjectMembers', () => {
  it('shares by email, says why it could not, and removes access', async () => {
    render(<ProjectMembers project={project} />);
    const list = await screen.findByRole('list', { name: 'Personas con acceso' });
    await within(list).findByText('dueño');
    const email = screen.getByLabelText('Correo de la persona');
    fireEvent.change(email, { target: { value: 'nadie@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Compartir' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/no tiene acceso a DevPod/);

    fireEvent.change(email, { target: { value: 'ana@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Compartir' }));
    await within(list).findByText('ana@example.com');
    // The owner cannot be removed from here.
    expect(within(list).getAllByRole('button')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Quitar el acceso de ana@example.com' }));
    await waitFor(() => expect(within(list).queryByText('ana@example.com')).toBeNull());
    expect(calls.some((c) => c.method === 'DELETE')).toBe(true);
  });
});

describe('a shared project', () => {
  const shared: ProjectDto = { ...project, access: 'shared' };

  it('is marked in the list', () => {
    render(
      <ProjectList
        state={{ status: 'ready', projects: [project, { ...shared, id: 'p2', name: 'Ajena' }] }}
        onRetry={() => undefined}
        onSelect={() => undefined}
      />,
    );
    expect(screen.getAllByText('Compartido')).toHaveLength(1);
  });

  it('has no edit or archive buttons; its owner does', () => {
    const { rerender } = render(
      <>
        <EditProjectButton project={shared} onClick={() => undefined} />
        <ArchiveButton project={shared} onArchive={() => Promise.resolve()} />
      </>,
    );
    expect(screen.queryByRole('button')).toBeNull();
    rerender(
      <>
        <EditProjectButton project={project} onClick={() => undefined} />
        <ArchiveButton project={project} onArchive={() => Promise.resolve()} />
      </>,
    );
    expect(screen.getAllByRole('button')).toHaveLength(2);
  });
});

describe('agents for members', () => {
  it('lists them without the controls to change them', async () => {
    render(<AgentsPanel readOnly />);
    expect(await screen.findByText('reviewer')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('Solo un administrador los cambia.')).toBeTruthy();
  });
});
