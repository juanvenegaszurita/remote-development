import type { CurrentUser, ProjectDto } from '@devpod/shared';
import { TokenBanner } from './components/TokenBanner.js';
import { UpdateRequired } from './components/UpdateRequired.js';
import { useAppStatus } from './hooks/useAppStatus.js';
import { useAuth } from './hooks/useAuth.js';
import { useKeyboardViewport } from './hooks/useKeyboardViewport.js';
import { useUpdateRequired } from './hooks/useUpdateRequired.js';
import { DESKTOP_QUERY, useMediaQuery } from './hooks/useMediaQuery.js';
import { useProjects } from './hooks/useProjects.js';
import { useRoute } from './hooks/useRoute.js';
import { DesktopLayout } from './layouts/DesktopLayout.js';
import { MobileLayout } from './layouts/MobileLayout.js';
import { LoginPage } from './pages/LoginPage.js';

export function App() {
  // A newer version is being served: the old one cannot be used any more (F37).
  const outdated = useUpdateRequired();
  return (
    <>
      {/* `inert`: nothing under the notice can be reached, with the mouse or the keyboard. */}
      <div className="contents" inert={outdated || undefined}>
        <Content />
      </div>
      {outdated && <UpdateRequired />}
    </>
  );
}

function Content() {
  const auth = useAuth();
  const { state } = auth;
  if (state.status === 'loading') {
    return <div className="h-dvh" aria-busy="true" />;
  }
  if (state.status === 'error') {
    return (
      <main className="flex h-dvh flex-col items-center justify-center gap-4 p-6 text-center">
        <p className="text-zinc-300">{state.message}</p>
        <button
          type="button"
          onClick={() => void auth.retry()}
          className="rounded-xl bg-zinc-800 px-4 py-2"
        >
          Reintentar
        </button>
      </main>
    );
  }
  if (state.status === 'out') {
    return <LoginPage modes={state.modes} onLogin={auth.login} onCodeLogin={auth.loginWithCode} />;
  }
  // Cloudflare-only sessions end at Cloudflare, not here.
  const onLogout =
    state.modes.includes('password') || state.modes.includes('email')
      ? () => void auth.logout()
      : undefined;
  return <Shell onLogout={onLogout} user={state.user} />;
}

/** One layout mounted at a time, so a chat never opens two WebSockets. */
function Shell({ onLogout, user }: { onLogout: (() => void) | undefined; user: CurrentUser }) {
  const isDesktop = useMediaQuery(DESKTOP_QUERY);
  const { state, reload, upsert, remove, purge } = useProjects();
  const [route, navigate] = useRoute();
  const status = useAppStatus();
  // While the phone keyboard is open the app is as tall as what can be seen, and the page does
  // not scroll under it (F35).
  const keyboard = useKeyboardViewport();
  const props = {
    projects: state,
    reloadProjects: reload,
    onProjectCreated: (project: ProjectDto) => {
      upsert(project);
      navigate({ name: 'project', projectId: project.id, tab: 'chat' });
    },
    onProjectUpdated: (project: ProjectDto) => {
      upsert(project);
      navigate({ name: 'project', projectId: project.id, tab: 'chat' });
    },
    removeFailedProject: async (id: string) => {
      await remove(id);
      navigate({ name: 'new' });
    },
    archiveProject: async (id: string) => {
      await remove(id);
      navigate({ name: 'projects' });
    },
    deleteProject: async (id: string, confirm: string) => {
      await purge(id, confirm);
      navigate({ name: 'projects' });
    },
    route,
    navigate,
    onLogout,
    user,
    status,
  };
  return (
    <div
      className="flex h-dvh flex-col overflow-hidden"
      style={
        keyboard
          ? {
              height: keyboard.height,
              ...(keyboard.top > 0 ? { transform: `translateY(${keyboard.top}px)` } : {}),
            }
          : undefined
      }
    >
      <TokenBanner
        status={status}
        onRenew={
          user.role === 'admin'
            ? () => navigate({ name: 'settings', section: 'claude' })
            : undefined
        }
      />
      <div className="min-h-0 flex-1">
        {isDesktop ? <DesktopLayout {...props} /> : <MobileLayout {...props} />}
      </div>
    </div>
  );
}
