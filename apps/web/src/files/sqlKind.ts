/** Words a query can start with when it only reads (the same list the server uses). */
const READING = new Set(['select', 'with', 'show', 'explain', 'table', 'values']);

/** The text without its leading comments, spaces and opening parentheses. */
function bodyOf(sql: string): string {
  let rest = sql;
  for (;;) {
    const next = rest
      .replace(/^\s+/, '')
      .replace(/^\(+/, '')
      .replace(/^--[^\n]*(\n|$)/, '')
      .replace(/^\/\*[\s\S]*?\*\//, '');
    if (next === rest) return rest;
    rest = next;
  }
}

/**
 * Whether a text only reads. The server decides in the end: this is only to ask for a
 * confirmation before something that changes data runs (F33).
 */
export function isReadingSql(sql: string): boolean {
  const word = /^[A-Za-z]+/.exec(bodyOf(sql.trim()))?.[0]?.toLowerCase() ?? '';
  return READING.has(word);
}
