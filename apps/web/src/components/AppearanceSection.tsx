import { THEME_MODES, useTheme, type ResolvedTheme, type ThemeMode } from '../theme.js';
import { Icon, type IconName } from './Icon.js';

const OPTIONS: Record<ThemeMode, { label: string; hint: string; icon: IconName }> = {
  system: {
    label: 'Sistema',
    hint: 'Sigue el modo claro u oscuro de tu dispositivo y cambia solo con él',
    icon: 'settings',
  },
  light: { label: 'Día', hint: 'Fondo claro, para la luz del día', icon: 'sun' },
  dark: { label: 'Noche', hint: 'Fondo oscuro, para poca luz', icon: 'moon' },
};

/** A small sample of each palette, with the colors of theme.css (--color-bg, surface, text, primary). */
const SAMPLE: Record<
  ResolvedTheme,
  { bg: string; surface: string; text: string; primary: string }
> = {
  light: { bg: '#f7fafa', surface: '#ffffff', text: '#181c1d', primary: '#005862' },
  dark: { bg: '#0f1415', surface: '#171d1e', text: '#dee3e4', primary: '#85d3df' },
};

function Sample({ palette }: { palette: ResolvedTheme }) {
  const colors = SAMPLE[palette];
  return (
    <span
      aria-hidden="true"
      className="mt-3 block rounded-lg p-2 ring-1 ring-black/10"
      style={{ backgroundColor: colors.bg }}
    >
      <span
        className="block rounded-md p-1.5"
        style={{ backgroundColor: colors.surface, color: colors.text }}
      >
        <span className="block h-1.5 w-2/3 rounded" style={{ backgroundColor: colors.text }} />
        <span
          className="mt-1.5 block h-1.5 w-1/3 rounded"
          style={{ backgroundColor: colors.primary }}
        />
      </span>
    </span>
  );
}

/** Day, night or the one of the device (F41). The choice is kept in this browser. */
export function AppearanceSection() {
  const { mode, theme, setMode } = useTheme();
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-2xl space-y-6 px-4 py-6 lg:px-6 lg:py-8">
        <div>
          <h2 className="text-lg font-semibold">Apariencia</h2>
          <p className="mt-1 text-sm text-zinc-500">
            La elección vale para este navegador. Ahora se ve de{' '}
            <strong>{theme === 'dark' ? 'noche' : 'día'}</strong>
            {mode === 'system' && ' (según tu dispositivo)'}.
          </p>
        </div>
        <div role="radiogroup" aria-label="Tema" className="grid gap-3 sm:grid-cols-3">
          {THEME_MODES.map((option) => {
            const info = OPTIONS[option];
            const selected = mode === option;
            return (
              <button
                key={option}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => setMode(option)}
                className={`rounded-xl p-3 text-left ring-1 transition-colors ${
                  selected
                    ? 'bg-emerald-500/10 ring-2 ring-emerald-500'
                    : 'ring-zinc-700 hover:bg-zinc-900'
                }`}
              >
                <span className="flex items-center gap-2 font-medium text-zinc-100">
                  <Icon name={info.icon} className="size-4 text-zinc-400" />
                  {info.label}
                  {selected && <Icon name="check" className="ml-auto size-4 text-emerald-300" />}
                </span>
                <span className="mt-1 block text-xs text-zinc-500">{info.hint}</span>
                {option !== 'system' ? (
                  <Sample palette={option} />
                ) : (
                  <span className="mt-3 flex gap-2" aria-hidden="true">
                    <span className="flex-1">
                      <Sample palette="light" />
                    </span>
                    <span className="flex-1">
                      <Sample palette="dark" />
                    </span>
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
