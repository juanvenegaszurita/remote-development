// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { CurrentUser, ProjectDto } from '@devpod/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cssWidth,
  DEFAULT_COLUMNS,
  loadColumns,
  minimize,
  minimizedNow,
  open,
  toggleMaximized,
} from './layouts/columns.js';
import { DesktopLayout } from './layouts/DesktopLayout.js';
import type { Route } from './route.js';

let mounts = 0;
vi.mock('./components/ChatPanel.js', async () => {
  const { useEffect } = await import('react');
  return {
    ChatPanel: ({ actions }: { actions: React.ReactNode }) => {
      useEffect(() => {
        mounts += 1;
      }, []);
      return <div data-testid="chat">{actions}</div>;
    },
  };
});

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

const layout = (route: Route = { name: 'project', projectId: 'p1', tab: 'chat' }) => (
  <DesktopLayout
    projects={{ status: 'ready', projects: [project] }}
    reloadProjects={() => undefined}
    onProjectCreated={() => undefined}
    onProjectUpdated={() => undefined}
    removeFailedProject={() => Promise.resolve()}
    archiveProject={() => Promise.resolve()}
    deleteProject={() => Promise.resolve()}
    route={route}
    navigate={() => undefined}
    onLogout={undefined}
    user={{ id: 'u1', role: 'member', email: 'ana@example.com', name: 'Ana' } as CurrentUser}
    status={null}
  />
);

const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const has = (name: string) => screen.queryByRole('button', { name }) !== null;

beforeEach(() => {
  mounts = 0;
  localStorage.clear();
  vi.stubGlobal('fetch', () => Promise.resolve(new Response('{}', { status: 500 })));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('columns', () => {
  it('never minimizes the chat and the panel together', () => {
    const noPanel = minimize(DEFAULT_COLUMNS, 'panel');
    expect(minimizedNow(noPanel)).toEqual({ projects: false, chat: false, panel: true });
    expect(minimizedNow(minimize(noPanel, 'chat'))).toEqual({
      projects: false,
      chat: true,
      panel: false,
    });
  });

  it('restores what was there before maximizing', () => {
    const before = minimize(DEFAULT_COLUMNS, 'projects');
    const max = toggleMaximized(before, 'panel');
    expect(minimizedNow(max)).toEqual({ projects: true, chat: true, panel: false });
    expect(toggleMaximized(max, 'panel')).toEqual(before);
    // Opening a column ends it, and leaves the rest as it is on screen.
    expect(minimizedNow(open(max, 'projects'))).toEqual({
      projects: false,
      chat: true,
      panel: false,
    });
  });

  it('opens the chat column for a form', () => {
    expect(minimizedNow(toggleMaximized(DEFAULT_COLUMNS, 'panel'), true).chat).toBe(false);
  });

  it('keeps the default widths until they change', () => {
    expect(cssWidth('panel', null)).toBe('minmax(26rem, 40%)');
    expect(cssWidth('panel', 700)).toContain('700px');
  });

  it('ignores broken saved data', () => {
    localStorage.setItem('devpod.columns', '{no');
    expect(loadColumns()).toEqual(DEFAULT_COLUMNS);
    localStorage.setItem(
      'devpod.columns',
      '{"width":{"panel":"x","projects":-4},"minimized":{"chat":true,"panel":true},"maximized":"z"}',
    );
    expect(loadColumns()).toEqual({
      width: { projects: null, panel: null },
      minimized: { projects: false, chat: true, panel: false },
      maximized: null,
    });
  });
});

describe('DesktopLayout columns', () => {
  it('minimizes the chat without unmounting it, and remembers it', () => {
    const { unmount } = render(layout());
    press('Minimizar el chat');
    expect(screen.getByTestId('chat').parentElement?.className).toBe('hidden');
    expect(mounts).toBe(1);
    unmount();

    render(layout());
    expect(has('Mostrar el chat')).toBe(true);
    press('Mostrar el chat');
    expect(screen.getByTestId('chat').parentElement?.className).not.toBe('hidden');
    expect(has('Mostrar el chat')).toBe(false);
  });

  it('maximizes the panel and restores the columns', () => {
    render(layout());
    press('Maximizar el panel');
    expect(has('Mostrar los proyectos') && has('Mostrar el chat')).toBe(true);
    press('Restaurar columnas');
    expect(has('Mostrar los proyectos') || has('Mostrar el chat')).toBe(false);
  });

  it('shows the form although the panel was maximized', () => {
    const { rerender } = render(layout());
    press('Maximizar el panel');
    rerender(layout({ name: 'new' }));
    expect(has('Mostrar el chat')).toBe(false);
    rerender(layout());
    expect(has('Mostrar el chat')).toBe(true);
  });

  it('goes back to the default width with a double click', () => {
    localStorage.setItem('devpod.columns', '{"width":{"panel":700}}');
    render(layout());
    const edge = screen.getByRole('separator', { name: 'Cambiar el ancho: el panel' });
    expect(edge.getAttribute('aria-valuenow')).toBe('700');
    fireEvent.doubleClick(edge);
    expect(loadColumns().width.panel).toBeNull();
  });
});
