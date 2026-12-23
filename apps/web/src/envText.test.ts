import { describe, expect, it } from 'vitest';
import { formatEnvText, parseEnvText } from './envText.js';

describe('parseEnvText (the developer view of the variables, F24)', () => {
  it('reads NAME=value lines, ignoring blank lines and comments', () => {
    const parsed = parseEnvText(
      ['# the database', 'DATABASE_URL=postgres://u:p@db:5432/app', '', '   ', 'PORT=3000'].join(
        '\n',
      ),
    );
    expect(parsed.errors).toEqual([]);
    expect(parsed.vars).toEqual([
      { key: 'DATABASE_URL', value: 'postgres://u:p@db:5432/app' },
      { key: 'PORT', value: '3000' },
    ]);
  });

  it('takes quoted values, `export`, empty values and Windows line ends', () => {
    const parsed = parseEnvText(
      'A="valor con espacios y # no comentario"\r\nexport B=\'a "b"\'\r\nC=\r\nD = spaced   \r\n',
    );
    expect(parsed.errors).toEqual([]);
    expect(Object.fromEntries(parsed.vars.map((v) => [v.key, v.value]))).toEqual({
      A: 'valor con espacios y # no comentario',
      B: 'a "b"',
      C: '',
      D: 'spaced',
    });
  });

  it('an unquoted value ends where a comment starts, and keeps a # inside a word', () => {
    const parsed = parseEnvText('A=hola # un comentario\nB=color#fff\nC="x" # nota');
    expect(parsed.vars).toEqual([
      { key: 'A', value: 'hola' },
      { key: 'B', value: 'color#fff' },
      { key: 'C', value: 'x' },
    ]);
  });

  it('reads the escapes of a double-quoted value', () => {
    expect(parseEnvText('A="uno\\ndos \\"tres\\" \\\\"').vars).toEqual([
      { key: 'A', value: 'uno\ndos "tres" \\' },
    ]);
  });

  it('says which line is wrong, and goes on with the others', () => {
    const parsed = parseEnvText(
      ['OK=1', 'sin igual', '1MALO=x', 'con-guion=x', 'A="sin cerrar', 'LISTO=2'].join('\n'),
    );
    expect(parsed.vars).toEqual([
      { key: 'OK', value: '1' },
      { key: 'LISTO', value: '2' },
    ]);
    expect(parsed.errors.map((e) => e.line)).toEqual([2, 3, 4, 5]);
    expect(parsed.errors[0]?.message).toContain('NOMBRE=valor');
    expect(parsed.errors[1]?.message).toContain('1MALO');
    expect(parsed.errors[2]?.message).toContain('con-guion');
    expect(parsed.errors[3]?.message).toContain('Comillas sin cerrar');
  });

  it('the last of a repeated name wins, and the repeat is reported', () => {
    const parsed = parseEnvText('A=1\nB=2\nA=3');
    expect(parsed.vars).toEqual([
      { key: 'A', value: '3' },
      { key: 'B', value: '2' },
    ]);
    expect(parsed.duplicates).toEqual(['A']);
  });

  it('an empty text has nothing', () => {
    expect(parseEnvText('')).toEqual({ vars: [], errors: [], duplicates: [] });
  });
});

describe('formatEnvText', () => {
  it('writes plain values as they are, and quotes the ones that would not read back', () => {
    expect(
      formatEnvText([
        { key: 'A', value: 'plain' },
        { key: 'B', value: '' },
        { key: 'C', value: 'with space' },
        { key: 'D', value: 'a "quote" and \\ slash' },
        { key: 'E', value: 'two\nlines' },
        { key: 'F', value: 'x#y' },
        { key: 'G', value: "it's" },
      ]),
    ).toBe(
      [
        'A=plain',
        'B=',
        'C="with space"',
        'D="a \\"quote\\" and \\\\ slash"',
        'E="two\\nlines"',
        'F="x#y"',
        'G="it\'s"',
      ].join('\n'),
    );
  });

  it('what is written reads back the same', () => {
    const vars = [
      { key: 'URL', value: 'postgres://u:p@host:5432/db?ssl=true' },
      { key: 'SECRET', value: 'a b "c" \\ d\ne #f' },
      { key: 'EMPTY', value: '' },
      { key: 'SPACED', value: '  padded  ' },
    ];
    const back = parseEnvText(formatEnvText(vars));
    expect(back.errors).toEqual([]);
    expect(back.vars).toEqual(vars);
  });
});
