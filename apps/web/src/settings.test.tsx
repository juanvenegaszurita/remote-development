// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { CurrentUser, ProjectDto } from '@devpod/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AboutSection } from './components/AboutSection.js';
import { AccountSection } from './components/AccountSection.js';
import { SettingsPage } from './components/SettingsPage.js';
import { forgetProject, rememberProject } from './hooks/lastProject.js';
import { DesktopLayout } from './layouts/DesktopLayout.js';
import { MobileLayout } from './layouts/MobileLayout.js';
import {
  parseRoute,
  routeHash,
  SETTINGS_SECTIONS,
  type Route,
  type SettingsSection,
} from './route.js';
import { allowedSection, groupedSettings, SETTINGS, visibleSettings } from './settings/sections.js';
import { onOutdated } from './updateEvents.js';

// This build of the PWA says it is version 2.0.0.
vi.mock('./version.js', () => ({ DEV_VERSION: 'dev', WEB_VERSION: '2.0.0' }));

const admin: CurrentUser = { id: 'u1', role: 'admin', email: 'ana@example.com', name: 'Ana Pérez' };
const member: CurrentUser = { id: 'u2', role: 'member', email: 'luis@example.com', name: 'Luis' };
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
  access: 'owner',
} as ProjectDto;

let served: { web: string; server: string; commit: string; builtAt: string | null };
beforeEach(() => {
  forgetProject();
  served = {
    web: '2.0.0',
    server: '1.5.3',
    commit: 'abc1234',
    builtAt: '2026-02-03T04:05:06.000Z',
  };
  vi.stubGlobal('fetch', (url: string) =>
    Promise.resolve(
      url.startsWith('/api/version')
        ? Response.json(served)
        : // Whatever a page loads: empty lists and nothing configured.
          Response.json([]),
    ),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the order of the settings (F40)', () => {
  it('goes from the person, to the AI, the deploy, the access and the app itself', () => {
    const groups = groupedSettings('admin');
    expect(groups.map((entry) => entry.group.label)).toEqual([
      'Cuenta',
      'Inteligencia artificial',
      'Despliegue',
      'Acceso',
      'Acerca de',
    ]);
    expect(groups.map((entry) => entry.sections.map((section) => section.id))).toEqual([
      ['account', 'appearance', 'github', 'connectors'],
      ['claude', 'cursor', 'agents', 'orchestrations'],
      ['coolify'],
      ['users'],
      ['about'],
    ]);
  });

  it('a member does not see what is for the whole pod, and the groups left empty go', () => {
    const groups = groupedSettings('member');
    expect(groups.map((entry) => entry.group.label)).toEqual([
      'Cuenta',
      'Inteligencia artificial',
      'Acerca de',
    ]);
    const ids = visibleSettings('member').map((section) => section.id);
    expect(ids).toEqual([
      'account',
      'appearance',
      'github',
      'connectors',
      'agents',
      'orchestrations',
      'about',
    ]);
    for (const hidden of ['claude', 'cursor', 'coolify', 'users'] as const) {
      expect(ids).not.toContain(hidden);
      expect(allowedSection(hidden, 'member')).toBeUndefined();
      expect(allowedSection(hidden, 'admin')?.id).toBe(hidden);
    }
  });

  it('every section of the route has its place, its text and a group', () => {
    expect(SETTINGS.map((section) => section.id)).toEqual([...SETTINGS_SECTIONS]);
    for (const section of SETTINGS) {
      expect(section.label, section.id).not.toBe('');
      expect(section.hint, section.id).not.toBe('');
    }
  });
});

describe('the address of the settings (F40)', () => {
  it('each section has its own address, and the list has one', () => {
    expect(parseRoute('#/settings')).toEqual({ name: 'settings' });
    expect(routeHash({ name: 'settings' })).toBe('#/settings');
    for (const section of SETTINGS_SECTIONS) {
      expect(parseRoute(`#/settings/${section}`)).toEqual({ name: 'settings', section });
      expect(routeHash({ name: 'settings', section })).toBe(`#/settings/${section}`);
    }
  });

  it('what is not a section opens the list, and what is not even settings does not', () => {
    expect(parseRoute('#/settings/nada')).toEqual({ name: 'settings' });
    expect(parseRoute('#/settings/github/mas')).toEqual({ name: 'projects' });
  });

  it('the addresses of before keep working', () => {
    for (const old of ['users', 'connectors', 'github', 'claude', 'coolify', 'cursor'] as const) {
      expect(parseRoute(`#/${old}`)).toEqual({ name: 'settings', section: old });
    }
    expect(parseRoute('#/agents')).toEqual({ name: 'settings', section: 'agents' });
    expect(parseRoute('#/agents/orchestrations')).toEqual({
      name: 'settings',
      section: 'orchestrations',
    });
    expect(parseRoute('#/github/mas')).toEqual({ name: 'projects' });
  });
});

const page = (
  overrides: Partial<{
    section: SettingsSection;
    desktop: boolean;
    user: CurrentUser;
    navigate: (route: Route) => void;
    onLogout: () => void;
  }> = {},
) => (
  <SettingsPage
    section={overrides.section}
    desktop={overrides.desktop ?? false}
    user={overrides.user ?? admin}
    projects={{ status: 'ready', projects: [project] }}
    navigate={overrides.navigate ?? (() => undefined)}
    onLogout={overrides.onLogout}
  />
);

describe('the settings on a phone (F40)', () => {
  it('open on the list, by group, with what each one is for', () => {
    render(page());
    expect(screen.getByRole('heading', { name: 'Configuración', level: 1 })).toBeTruthy();
    const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(headings).toEqual([
      'Cuenta',
      'Inteligencia artificial',
      'Despliegue',
      'Acceso',
      'Acerca de',
    ]);
    expect(screen.getByText('Tus tokens para clonar, publicar y crear repos')).toBeTruthy();
    // What is for admins says so.
    const claude = screen.getByRole('button', { name: /^Claude/ });
    expect(within(claude).getByText('Admin')).toBeTruthy();
  });

  it('a section opens from the list, and the back button returns to the list', () => {
    const navigate = vi.fn();
    const { rerender } = render(page({ navigate }));
    fireEvent.click(screen.getByRole('button', { name: /GitHub/ }));
    expect(navigate).toHaveBeenCalledWith({ name: 'settings', section: 'github' });

    rerender(page({ navigate, section: 'about' }));
    expect(screen.getByRole('heading', { name: 'Versión', level: 1 })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Volver a la configuración' }));
    expect(navigate).toHaveBeenLastCalledWith({ name: 'settings' });
  });

  it('the list goes back to the projects', () => {
    const navigate = vi.fn();
    render(page({ navigate }));
    fireEvent.click(screen.getByRole('button', { name: 'Volver a proyectos' }));
    expect(navigate).toHaveBeenCalledWith({ name: 'projects' });
  });

  it('a member does not see what is for admins, and cannot open it by its address either', () => {
    const { rerender } = render(page({ user: member }));
    for (const name of [/^Claude/, /^Cursor/, /^Coolify/, /^Personas/]) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
    rerender(page({ user: member, section: 'coolify' }));
    // The list, not the section.
    expect(screen.getByRole('heading', { name: 'Configuración', level: 1 })).toBeTruthy();
  });

  it('offers the settings of the project that was open, if it can be managed', () => {
    const navigate = vi.fn();
    const { rerender } = render(page({ navigate }));
    expect(screen.queryByText(/Ajustes de «Tienda»/)).toBeNull();
    rememberProject('p1');
    rerender(page({ navigate, desktop: false }));
    fireEvent.click(screen.getByRole('button', { name: /Ajustes de «Tienda»/ }));
    expect(navigate).toHaveBeenCalledWith({ name: 'edit', projectId: 'p1' });
  });

  it('does not offer the settings of a project that was open and no longer is there', () => {
    rememberProject('otro');
    render(page());
    expect(screen.queryByText(/Ajustes de «/)).toBeNull();
  });
});

describe('the settings on a wide screen (F40)', () => {
  it('keep the list at the side, with a section always open: the account at first', () => {
    render(page({ desktop: true }));
    const nav = screen.getByRole('navigation', { name: 'Secciones de la configuración' });
    expect(
      within(nav)
        .getByRole('button', { name: /Mi cuenta/ })
        .getAttribute('aria-current'),
    ).toBe('page');
    expect(screen.getByRole('heading', { name: 'Mi cuenta', level: 2 })).toBeTruthy();
  });

  it('shows the section asked for, and marks it in the list', async () => {
    render(page({ desktop: true, section: 'about' }));
    const nav = screen.getByRole('navigation', { name: 'Secciones de la configuración' });
    expect(
      within(nav)
        .getByRole('button', { name: /Versión/ })
        .getAttribute('aria-current'),
    ).toBe('page');
    expect(await screen.findByText('App web que se sirve')).toBeTruthy();
  });

  it('moves between sections from the list', () => {
    const navigate = vi.fn();
    render(page({ desktop: true, navigate }));
    fireEvent.click(screen.getByRole('button', { name: /Conectores/ }));
    expect(navigate).toHaveBeenCalledWith({ name: 'settings', section: 'connectors' });
  });

  it('a section that is not for this person falls back to the account', () => {
    render(page({ desktop: true, user: member, section: 'users' }));
    expect(screen.getByRole('heading', { name: 'Mi cuenta', level: 2 })).toBeTruthy();
  });
});

describe('Mi cuenta (F40)', () => {
  it('says who is signed in and with what role', () => {
    render(<AccountSection user={admin} onLogout={undefined} />);
    expect(screen.getByText('Ana Pérez')).toBeTruthy();
    expect(screen.getByText('ana@example.com')).toBeTruthy();
    expect(screen.getByText('Administrador')).toBeTruthy();
  });

  it('signing out is here, and only where there is a session to end', () => {
    const onLogout = vi.fn();
    const { unmount } = render(<AccountSection user={member} onLogout={onLogout} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar sesión' }));
    expect(onLogout).toHaveBeenCalledOnce();
    unmount();
    render(<AccountSection user={member} onLogout={undefined} />);
    expect(screen.queryByRole('button', { name: 'Cerrar sesión' })).toBeNull();
  });

  it('has the notifications of this device, and explains when this browser cannot have them', async () => {
    render(<AccountSection user={member} onLogout={undefined} />);
    expect(
      screen.getByRole('heading', { name: 'Notificaciones de este dispositivo' }),
    ).toBeTruthy();
    await screen.findByText(/pantalla de inicio/);
    expect(screen.queryByRole('button', { name: 'Activar notificaciones' })).toBeNull();
  });
});

describe('Versión (F40)', () => {
  it('says the version of this screen, and the ones the server serves', async () => {
    render(<AboutSection />);
    expect(screen.getByText('Esta pantalla').nextSibling?.textContent).toBe('2.0.0');
    expect(await screen.findByText('1.5.3')).toBeTruthy();
    expect(screen.getByText('abc1234')).toBeTruthy();
    expect(screen.getByText('App web que se sirve').nextSibling?.textContent).toBe('2.0.0');
  });

  it('a server without version says "desarrollo", not a number', async () => {
    served = { web: 'dev', server: 'dev', commit: 'unknown', builtAt: null };
    render(<AboutSection />);
    await waitFor(() => expect(screen.getAllByText('desarrollo')).toHaveLength(2));
    expect(screen.getByText('desconocido')).toBeTruthy();
  });

  it('says when the server cannot be asked', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('{}', { status: 500 })));
    render(<AboutSection />);
    expect(await screen.findByText('No se pudo leer la versión del servidor.')).toBeTruthy();
  });

  it('looking for an update says there is none when the version is the same', async () => {
    render(<AboutSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Buscar actualización' }));
    expect(await screen.findByText('Ya tienes la última versión.')).toBeTruthy();
  });

  it('and brings the notice that cannot be closed when the server serves another one', async () => {
    served = { ...served, web: '2.1.0' };
    const heard = vi.fn();
    const off = onOutdated(heard);
    render(<AboutSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Buscar actualización' }));
    await waitFor(() => expect(heard).toHaveBeenCalledOnce());
    off();
  });

  it('says so when it could not look', async () => {
    render(<AboutSection />);
    await screen.findByText('1.5.3');
    vi.stubGlobal('fetch', () => Promise.reject(new Error('sin red')));
    fireEvent.click(screen.getByRole('button', { name: 'Buscar actualización' }));
    expect(await screen.findByText('No se pudo consultar. Revisa tu conexión.')).toBeTruthy();
  });
});

const layoutProps = (route: Route, user: CurrentUser = admin, navigate = vi.fn()) => ({
  projects: { status: 'ready' as const, projects: [project] },
  reloadProjects: () => undefined,
  onProjectCreated: () => undefined,
  onProjectUpdated: () => undefined,
  removeFailedProject: () => Promise.resolve(),
  archiveProject: () => Promise.resolve(),
  deleteProject: () => Promise.resolve(),
  route,
  navigate,
  onLogout: () => undefined,
  user,
  status: null,
});
const loose = [
  'Agentes',
  'Conectores',
  'Cursor',
  'Coolify',
  'Sesión de Claude',
  'Personas',
  'Notificaciones',
  'Cerrar sesión',
  'Tokens',
  'Tokens de GitHub',
];

describe('one way in, not eight (F40)', () => {
  it('on a phone, the header of the projects has the settings and the account, and nothing else', () => {
    const navigate = vi.fn();
    render(<MobileLayout {...layoutProps({ name: 'projects' }, admin, navigate)} />);
    for (const name of loose) expect(screen.queryByRole('button', { name }), name).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Configuración' }));
    expect(navigate).toHaveBeenLastCalledWith({ name: 'settings' });
    fireEvent.click(screen.getByRole('button', { name: 'Mi cuenta' }));
    expect(navigate).toHaveBeenLastCalledWith({ name: 'settings', section: 'account' });
  });

  it('on a phone, the settings are a screen of their own', () => {
    render(<MobileLayout {...layoutProps({ name: 'settings' })} />);
    expect(screen.getByRole('navigation', { name: 'Secciones de la configuración' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Proyectos' })).toBeNull();
  });

  it('on a wide screen, the projects column has one button and the header the account', () => {
    const navigate = vi.fn();
    render(<DesktopLayout {...layoutProps({ name: 'projects' }, admin, navigate)} />);
    for (const name of loose) expect(screen.queryByRole('button', { name }), name).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Configuración' }));
    expect(navigate).toHaveBeenLastCalledWith({ name: 'settings' });
    fireEvent.click(screen.getByRole('button', { name: 'Mi cuenta' }));
    expect(navigate).toHaveBeenLastCalledWith({ name: 'settings', section: 'account' });
  });

  it('on a wide screen, the settings take the place of the chat and say where you are', () => {
    render(<DesktopLayout {...layoutProps({ name: 'settings', section: 'github' })} />);
    expect(screen.getByText('Configuración', { selector: 'span' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Configuración/ }).getAttribute('aria-current')).toBe(
      'page',
    );
    const nav = screen.getByRole('navigation', { name: 'Secciones de la configuración' });
    expect(
      within(nav)
        .getByRole('button', { name: /GitHub/ })
        .getAttribute('aria-current'),
    ).toBe('page');
  });
});
