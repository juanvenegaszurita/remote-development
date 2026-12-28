/**
 * Reading and splitting SQL text, the same for the server and the PWA (F34). The server decides;
 * the PWA only uses this to ask for a confirmation before something that changes data runs.
 */

/** Words a query can start with: they read. Everything else (INSERT, DROP, COPY, CALL...) is refused. */
export const READING_WORDS: ReadonlySet<string> = new Set([
  'select',
  'with',
  'show',
  'explain',
  'table',
  'values',
]);

/** The text without its leading comments, spaces and opening parentheses. */
export function sqlBody(sql: string): string {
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
 * The statements of a script, in order, without their `;`. A `;` inside a string, a quoted name,
 * a dollar-quoted body or a comment does not split. Empty ones (and ones that are only comments)
 * are dropped. A text that ends inside a string or a comment is left as it is: Postgres says why.
 */
export function splitStatements(sql: string): string[] {
  const out: string[] = [];
  let current = '';
  const flush = () => {
    if (sqlBody(current.trim()) !== '') out.push(current.trim());
    current = '';
  };
  const n = sql.length;
  let i = 0;
  while (i < n) {
    const c = sql.charAt(i);
    const two = sql.slice(i, i + 2);
    if (two === '--') {
      const end = sql.indexOf('\n', i);
      const stop = end === -1 ? n : end;
      current += sql.slice(i, stop);
      i = stop;
    } else if (two === '/*') {
      // Block comments nest in Postgres.
      let depth = 1;
      let j = i + 2;
      while (j < n && depth > 0) {
        if (sql.startsWith('/*', j)) {
          depth += 1;
          j += 2;
        } else if (sql.startsWith('*/', j)) {
          depth -= 1;
          j += 2;
        } else j += 1;
      }
      current += sql.slice(i, j);
      i = j;
    } else if (c === "'" || c === '"') {
      // E'...' strings also escape with a backslash.
      const escapes =
        c === "'" && /[eE]/.test(sql.charAt(i - 1)) && !/[\w$]/.test(sql.charAt(i - 2));
      let j = i + 1;
      while (j < n) {
        if (escapes && sql.charAt(j) === '\\') j += 2;
        else if (sql.charAt(j) === c) {
          if (sql.charAt(j + 1) === c) j += 2;
          else break;
        } else j += 1;
      }
      current += sql.slice(i, j + 1);
      i = j + 1;
    } else if (c === '$') {
      // $tag$ ... $tag$ (and $$ ... $$). `$1` is a parameter, not a quote.
      const tag = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i, i + 80));
      if (tag) {
        const close = sql.indexOf(tag[0], i + tag[0].length);
        const stop = close === -1 ? n : close + tag[0].length;
        current += sql.slice(i, stop);
        i = stop;
      } else {
        current += c;
        i += 1;
      }
    } else if (c === ';') {
      flush();
      i += 1;
    } else {
      current += c;
      i += 1;
    }
  }
  flush();
  return out;
}

/** Whether a single statement only reads (it starts with SELECT, WITH, SHOW, EXPLAIN, TABLE or VALUES). */
export function isReadingStatement(statement: string): boolean {
  const word = /^[A-Za-z]+/.exec(sqlBody(statement.trim()))?.[0]?.toLowerCase() ?? '';
  return READING_WORDS.has(word);
}
