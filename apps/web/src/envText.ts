import { ENV_KEY } from '@devpod/shared';

/**
 * The variables of an app as `.env` text, like Coolify's "Developer view" (F24): one
 * `NAME=value` per line. Lines that start with # are comments and blank lines are ignored; a
 * value can be in double quotes (with \" \\ and \n) or single quotes, and `export ` before the
 * name is accepted. A value that goes over several lines is not supported here.
 */

export interface EnvEntry {
  key: string;
  value: string;
}

export interface EnvTextError {
  /** 1-based line of the text. */
  line: number;
  message: string;
}

export interface ParsedEnvText {
  vars: EnvEntry[];
  errors: EnvTextError[];
  /** Names that appear more than once: the last one wins. */
  duplicates: string[];
}

const LINE = /^(?:export\s+)?([^\s=]+)\s*=\s*(.*)$/;

/** The value after the `=`: unquoted, or the text inside its quotes. null: a quote is not closed. */
function readValue(raw: string): string | null {
  const text = raw.trim();
  const quote = text[0];
  if (quote === '"') {
    let value = '';
    for (let i = 1; i < text.length; i += 1) {
      const char = text[i] as string;
      if (char === '\\' && i + 1 < text.length) {
        const next = text[i + 1] as string;
        value += next === 'n' ? '\n' : next === '"' || next === '\\' ? next : `\\${next}`;
        i += 1;
      } else if (char === '"') {
        return value;
      } else {
        value += char;
      }
    }
    return null;
  }
  if (quote === "'") {
    const end = text.indexOf("'", 1);
    return end === -1 ? null : text.slice(1, end);
  }
  // Unquoted: a comment starts at a space and a #.
  return text.replace(/\s+#.*$/, '').trimEnd();
}

export function parseEnvText(text: string): ParsedEnvText {
  const vars = new Map<string, string>();
  const errors: EnvTextError[] = [];
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  text.split(/\r?\n/).forEach((line, index) => {
    const number = index + 1;
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) return;
    const match = LINE.exec(trimmed);
    if (!match) {
      errors.push({ line: number, message: 'Debe ser NOMBRE=valor' });
      return;
    }
    const key = match[1] as string;
    if (!ENV_KEY.test(key)) {
      errors.push({
        line: number,
        message: `«${key}» no es un nombre válido: solo letras, números y guion bajo, y no empieza con un número`,
      });
      return;
    }
    const value = readValue(match[2] as string);
    if (value === null) {
      errors.push({
        line: number,
        message: 'Comillas sin cerrar (los valores de varias líneas no caben en esta vista)',
      });
      return;
    }
    if (seen.has(key)) duplicates.add(key);
    seen.add(key);
    vars.set(key, value);
  });
  return {
    vars: [...vars].map(([key, value]) => ({ key, value })),
    errors,
    duplicates: [...duplicates],
  };
}

/** A value that would not read back as it is (spaces, #, quotes, a backslash, a new line) is quoted. */
const NEEDS_QUOTES = /[\s#"'\\]/;

export function formatEnvText(vars: readonly EnvEntry[]): string {
  return vars
    .map(({ key, value }) =>
      NEEDS_QUOTES.test(value)
        ? `${key}="${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, '\\n')}"`
        : `${key}=${value}`,
    )
    .join('\n');
}
