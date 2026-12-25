import type { ReactNode } from 'react';

/** What a key of the bar does: write text at the cursor, or run an editor command. */
export type SymbolKey =
  | { kind: 'text'; text: string; label?: string; name: string }
  | { kind: 'command'; command: 'tab' | 'undo' | 'redo' | 'search'; label: string; name: string };

const text = (value: string, name: string, label?: string): SymbolKey => ({
  kind: 'text',
  text: value,
  name,
  ...(label === undefined ? {} : { label }),
});

/** The symbols a phone keyboard hides behind "?123", most used first (F27). */
export const SYMBOL_KEYS: readonly SymbolKey[] = [
  { kind: 'command', command: 'tab', label: 'Tab', name: 'Tabulador' },
  text('(', 'Paréntesis que abre'),
  text(')', 'Paréntesis que cierra'),
  text('{', 'Llave que abre'),
  text('}', 'Llave que cierra'),
  text('[', 'Corchete que abre'),
  text(']', 'Corchete que cierra'),
  text('<', 'Menor que'),
  text('>', 'Mayor que'),
  text('"', 'Comillas dobles'),
  text("'", 'Comilla simple'),
  text('`', 'Comilla invertida'),
  text(';', 'Punto y coma'),
  text(':', 'Dos puntos'),
  text('=', 'Igual'),
  text('=>', 'Flecha'),
  text('/', 'Barra'),
  text('\\', 'Barra invertida'),
  text('_', 'Guion bajo'),
  text('$', 'Dólar'),
  text('#', 'Numeral'),
  text('&', 'Ampersand'),
  text('|', 'Barra vertical'),
  text('!', 'Exclamación'),
  text('*', 'Asterisco'),
  text('+', 'Más'),
  text('-', 'Guion'),
  text('?', 'Interrogación'),
  text('%', 'Porcentaje'),
  text('@', 'Arroba'),
  text('~', 'Tilde'),
  text('^', 'Acento circunflejo'),
];

const COMMANDS: readonly SymbolKey[] = [
  { kind: 'command', command: 'undo', label: '↶', name: 'Deshacer' },
  { kind: 'command', command: 'redo', label: '↷', name: 'Rehacer' },
  { kind: 'command', command: 'search', label: '⌕', name: 'Buscar' },
];

/**
 * A row of keys above the phone keyboard (F27). Pressing one does not take the focus from the
 * editor, so the keyboard stays open.
 */
export function SymbolBar({
  onKey,
  className = '',
  children,
}: {
  onKey: (key: SymbolKey) => void;
  className?: string;
  children?: ReactNode;
}) {
  const keys = [...COMMANDS, ...SYMBOL_KEYS];
  return (
    <div
      role="toolbar"
      aria-label="Símbolos"
      className={`gap-1 overflow-x-auto border-t border-zinc-700 bg-zinc-900 px-1.5 py-1 ${className}`}
    >
      {keys.map((key) => (
        <button
          key={key.name}
          type="button"
          aria-label={key.name}
          // Keeps the editor focused: the keyboard does not close and the cursor stays.
          onPointerDown={(event) => event.preventDefault()}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onKey(key)}
          className="grid h-10 min-w-10 shrink-0 place-items-center rounded-md bg-zinc-800 px-2 font-mono text-base text-zinc-100 active:bg-zinc-600"
        >
          {key.kind === 'command' ? key.label : (key.label ?? key.text)}
        </button>
      ))}
      {children}
    </div>
  );
}
