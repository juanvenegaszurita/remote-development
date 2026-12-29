// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AppearanceSection } from './components/AppearanceSection.js';
import {
  THEME_COLORS,
  THEME_KEY,
  applyTheme,
  readMode,
  resolveTheme,
  setThemeMode,
  watchTheme,
} from './theme.js';

let systemDark = false;
let listeners: Array<() => void> = [];

function fakeMatchMedia() {
  window.matchMedia = ((query: string) => ({
    matches: systemDark && query.includes('dark'),
    addEventListener: (_: string, fn: () => void) => listeners.push(fn),
    removeEventListener: (_: string, fn: () => void) => {
      listeners = listeners.filter((l) => l !== fn);
    },
  })) as unknown as typeof window.matchMedia;
}

beforeEach(() => {
  systemDark = false;
  listeners = [];
  localStorage.clear();
  document.head.innerHTML = '<meta name="theme-color" content="#000000">';
  document.documentElement.className = '';
  fakeMatchMedia();
});
afterEach(cleanup);

const bar = () => document.querySelector('meta[name="theme-color"]')?.getAttribute('content');

describe('theme', () => {
  it('reads the mode: system by default and when the value is not valid', () => {
    expect(readMode()).toBe('system');
    localStorage.setItem(THEME_KEY, 'purple');
    expect(readMode()).toBe('system');
    localStorage.setItem(THEME_KEY, 'dark');
    expect(readMode()).toBe('dark');
  });

  it('resolves the palette: system follows the device, the others do not', () => {
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
  });

  it('applies the class of <html> and the color of the browser bar', () => {
    applyTheme('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(bar()).toBe(THEME_COLORS.dark);
    applyTheme('light');
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(bar()).toBe(THEME_COLORS.light);
  });

  it('keeps the choice, and forgets it for system', () => {
    setThemeMode('dark');
    expect(localStorage.getItem(THEME_KEY)).toBe('dark');
    setThemeMode('system');
    expect(localStorage.getItem(THEME_KEY)).toBeNull();
  });

  it('follows the device only while the mode is system', () => {
    const stop = watchTheme();
    systemDark = true;
    act(() => listeners.forEach((l) => l()));
    expect(document.documentElement.classList.contains('dark')).toBe(true);

    setThemeMode('light');
    act(() => listeners.forEach((l) => l()));
    expect(document.documentElement.classList.contains('dark')).toBe(false);

    stop();
    expect(listeners).toHaveLength(0);
  });
});

describe('AppearanceSection', () => {
  it('shows the three modes, marks the chosen one and changes the page', () => {
    render(<AppearanceSection />);
    const group = screen.getByRole('radiogroup', { name: 'Tema' });
    expect(group).toBeTruthy();
    expect(screen.getAllByRole('radio')).toHaveLength(3);
    expect(screen.getByRole('radio', { name: /^Sistema/ }).getAttribute('aria-checked')).toBe(
      'true',
    );
    expect(screen.getByText(/según tu dispositivo/)).toBeTruthy();

    fireEvent.click(screen.getByRole('radio', { name: /^Noche/ }));
    expect(screen.getByRole('radio', { name: /^Noche/ }).getAttribute('aria-checked')).toBe('true');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(screen.getByText('noche')).toBeTruthy();

    fireEvent.click(screen.getByRole('radio', { name: /^Día/ }));
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(screen.getByText('día')).toBeTruthy();
  });
});

describe('theme-init.js', () => {
  const source = readFileSync(resolve(__dirname, '../public/theme-init.js'), 'utf8');

  it('puts the palette before the first paint, by the same rule as theme.ts', () => {
    for (const [stored, dark, expected] of [
      [null, true, true],
      [null, false, false],
      ['light', true, false],
      ['dark', false, true],
    ] as const) {
      localStorage.clear();
      if (stored) localStorage.setItem(THEME_KEY, stored);
      systemDark = dark;
      document.documentElement.className = '';
      new Function(source)();
      expect(document.documentElement.classList.contains('dark')).toBe(expected);
      expect(bar()).toBe(expected ? THEME_COLORS.dark : THEME_COLORS.light);
    }
  });

  it('does not break when the device has no media queries', () => {
    window.matchMedia = undefined as unknown as typeof window.matchMedia;
    expect(() => new Function(source)()).not.toThrow();
  });
});

describe('palette css', () => {
  const read = (name: string) => readFileSync(new URL(name, import.meta.url), 'utf8');
  const bridge = read('./theme-bridge.css');
  const steps = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950];

  it('defines the tokens of the day and of the night', () => {
    const theme = read('./theme.css');
    expect(theme).toContain(':root');
    expect(theme).toContain('html.dark');
    expect(theme).toContain('--color-bg: #f7fafa');
    expect(theme).toContain('--color-bg: #0f1415');
  });

  it('remaps every step of zinc, emerald and sky in both palettes', () => {
    const [day, night] = bridge.split('\nhtml.dark {');
    for (const color of ['zinc', 'emerald', 'sky']) {
      for (const step of steps) {
        const name = `--color-${color}-${step}:`;
        expect(day, name).toContain(name);
        expect(night, name).toContain(name);
      }
    }
  });
});

describe('contrast of the text on the surfaces', () => {
  const bridge = readFileSync(resolve(__dirname, './theme-bridge.css'), 'utf8');
  const [day, night] = bridge.split('\nhtml.dark {');

  const hex = (css: string, name: string): string => {
    const found = new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`).exec(css);
    if (!found?.[1]) throw new Error(`missing ${name}`);
    return found[1];
  };
  const lum = (color: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const c = parseInt(color.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a: string, b: string) => {
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
    return (hi + 0.05) / (lo + 0.05);
  };

  for (const [label, css] of [
    ['day', day ?? ''],
    ['night', night ?? ''],
  ] as const) {
    it(`reads well in the ${label}`, () => {
      const z = (n: number) => hex(css, `--color-zinc-${n}`);
      // body text and secondary text on the page and on cards
      for (const text of [100, 300, 400, 500]) {
        expect(ratio(z(text), z(950)), `zinc-${text} on page`).toBeGreaterThanOrEqual(4.5);
        expect(ratio(z(text), z(900)), `zinc-${text} on card`).toBeGreaterThanOrEqual(4.5);
      }
    });
  }
});
