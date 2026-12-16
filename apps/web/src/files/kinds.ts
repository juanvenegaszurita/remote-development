/** Formats with a rendered view besides their text. */
export type Preview = 'markdown' | 'svg' | 'table';

export const fileName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

const extension = (path: string): string => {
  const name = fileName(path).toLowerCase();
  const dot = name.lastIndexOf('.');
  return dot < 0 ? '' : name.slice(dot + 1);
};

export function previewOf(path: string): Preview | null {
  switch (extension(path)) {
    case 'md':
    case 'markdown':
    case 'mdx':
      return 'markdown';
    case 'svg':
      return 'svg';
    case 'csv':
    case 'tsv':
      return 'table';
    default:
      return null;
  }
}

/** Extensions highlight.js does not know by that name. */
const EXTENSIONS: Readonly<Record<string, string>> = {
  jsonl: 'json',
  jsonc: 'json',
  json5: 'json',
  ipynb: 'json',
  webmanifest: 'json',
  map: 'json',
  vue: 'xml',
  svelte: 'xml',
  astro: 'xml',
  mdx: 'markdown',
  env: 'ini',
  conf: 'ini',
  cfg: 'ini',
  properties: 'ini',
  editorconfig: 'ini',
  npmrc: 'ini',
  bat: 'dos',
  cmd: 'dos',
  fish: 'bash',
  bashrc: 'bash',
  zshrc: 'bash',
  // highlight.js names other languages with these.
  txt: 'plaintext',
  log: 'plaintext',
  lock: 'plaintext',
};

/** The highlight.js language (or alias) of a file, from its name. */
export function languageOf(path: string): string {
  const name = fileName(path).toLowerCase();
  if (name === 'dockerfile' || name.startsWith('dockerfile.')) return 'dockerfile';
  if (name === 'makefile' || name === 'gnumakefile') return 'makefile';
  if (name === '.env' || name.startsWith('.env.')) return 'ini';
  if (name === 'gemfile' || name === 'rakefile') return 'ruby';
  const ext = extension(path);
  if (ext === '') return 'plaintext';
  return EXTENSIONS[ext] ?? ext;
}

/** The rows of a CSV or TSV (RFC 4180: quotes, "" inside them, line breaks inside them). */
export function parseTable(text: string, separator: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i] as string;
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (char === '"' && cell === '') quoted = true;
    else if (char === separator) {
      row.push(cell);
      cell = '';
    } else if (char === '\n') {
      row.push(cell.replace(/\r$/, ''));
      rows.push(row);
      row = [];
      cell = '';
    } else cell += char;
  }
  if (cell !== '' || row.length > 0) rows.push([...row, cell]);
  return rows;
}

/** "," or the ";" that Excel writes in Spanish, whichever the first line has more of. */
export function separatorOf(path: string, text: string): string {
  if (extension(path) === 'tsv') return '\t';
  const first = text.split('\n', 1)[0] ?? '';
  return first.split(';').length > first.split(',').length ? ';' : ',';
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const [value, unit] = bytes < 1024 * 1024 ? [bytes / 1024, 'KB'] : [bytes / 1024 / 1024, 'MB'];
  return `${value.toLocaleString('es', { maximumFractionDigits: 1 })} ${unit}`;
}

/**
 * Where a relative link of a Markdown file points in the project ("../a.md#x" from
 * "docs/b.md" is "a.md"), or null for anything else (another site, an anchor, outside).
 */
export function resolveLink(from: string, href: string): string | null {
  if (href === '' || href.startsWith('#') || href.startsWith('//')) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return null;
  let target: string;
  try {
    target = decodeURIComponent(href.replace(/[?#].*$/, ''));
  } catch {
    return null;
  }
  const segments = target.startsWith('/') ? [] : from.split('/').slice(0, -1);
  for (const segment of target.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment !== '..') segments.push(segment);
    else if (segments.pop() === undefined) return null;
  }
  return segments.length === 0 ? null : segments.join('/');
}
