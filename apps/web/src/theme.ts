import { useCallback, useSyncExternalStore } from 'react';

/**
 * Day, night or the one of the device (F41). The palettes are in `theme.css`: `html.dark` is the
 * night, anything else the day. `public/theme-init.js` does the same before the first paint, so a
 * page that opens at night does not flash white.
 */
export type ThemeMode = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

export const THEME_MODES: readonly ThemeMode[] = ['system', 'light', 'dark'];
export const THEME_KEY = 'devpod-theme';
/** The color of the browser bar, as the page background of each palette (--color-bg). */
export const THEME_COLORS: Readonly<Record<ResolvedTheme, string>> = {
  light: '#f7fafa',
  dark: '#0f1415',
};

const CHANGED = 'devpod:theme';
const SYSTEM_DARK = '(prefers-color-scheme: dark)';

export function readMode(): ThemeMode {
  try {
    const stored = localStorage.getItem(THEME_KEY);
    return THEME_MODES.includes(stored as ThemeMode) ? (stored as ThemeMode) : 'system';
  } catch {
    return 'system';
  }
}

const systemIsDark = (): boolean =>
  typeof window.matchMedia === 'function' && window.matchMedia(SYSTEM_DARK).matches;

export const resolveTheme = (mode: ThemeMode, systemDark: boolean): ResolvedTheme =>
  mode === 'dark' || (mode === 'system' && systemDark) ? 'dark' : 'light';

/** Puts the palette in the page: the class of <html> and the color of the browser bar. */
export function applyTheme(mode: ThemeMode): ResolvedTheme {
  const theme = resolveTheme(mode, systemIsDark());
  document.documentElement.classList.toggle('dark', theme === 'dark');
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLORS[theme]);
  return theme;
}

/** Chooses a mode: it is kept in this browser, applied now and told to whoever shows it. */
export function setThemeMode(mode: ThemeMode): void {
  try {
    if (mode === 'system') localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, mode);
  } catch {
    // Without storage it still applies for this visit.
  }
  applyTheme(mode);
  window.dispatchEvent(new Event(CHANGED));
}

/**
 * Keeps the page in step with the device while the mode is "system", and with the other tabs of
 * this browser. Call it once when the app starts; the result stops it.
 */
export function watchTheme(): () => void {
  const media = typeof window.matchMedia === 'function' ? window.matchMedia(SYSTEM_DARK) : null;
  const update = () => {
    applyTheme(readMode());
    window.dispatchEvent(new Event(CHANGED));
  };
  media?.addEventListener('change', update);
  window.addEventListener('storage', update);
  return () => {
    media?.removeEventListener('change', update);
    window.removeEventListener('storage', update);
  };
}

const subscribe = (onChange: () => void) => {
  window.addEventListener(CHANGED, onChange);
  return () => window.removeEventListener(CHANGED, onChange);
};

/** The mode that is chosen, the palette it gives now, and how to change it. */
export function useTheme(): {
  mode: ThemeMode;
  theme: ResolvedTheme;
  setMode: (mode: ThemeMode) => void;
} {
  const mode = useSyncExternalStore(subscribe, readMode, () => 'system' as const);
  const theme = useSyncExternalStore(
    subscribe,
    () => resolveTheme(readMode(), systemIsDark()),
    () => 'light' as const,
  );
  return { mode, theme, setMode: useCallback((next: ThemeMode) => setThemeMode(next), []) };
}
