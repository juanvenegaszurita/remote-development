import hljs from 'highlight.js/lib/common';
import dart from 'highlight.js/lib/languages/dart';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import dos from 'highlight.js/lib/languages/dos';
import elixir from 'highlight.js/lib/languages/elixir';
import groovy from 'highlight.js/lib/languages/groovy';
import nginx from 'highlight.js/lib/languages/nginx';
import powershell from 'highlight.js/lib/languages/powershell';
import protobuf from 'highlight.js/lib/languages/protobuf';
import scala from 'highlight.js/lib/languages/scala';

for (const [name, language] of Object.entries({
  dart,
  dockerfile,
  dos,
  elixir,
  groovy,
  nginx,
  powershell,
  protobuf,
  scala,
})) {
  hljs.registerLanguage(name, language);
}
hljs.registerAliases(['gradle'], { languageName: 'groovy' });

/** Longer files are shown without colors: highlighting them would freeze a phone. */
export const HIGHLIGHT_LIMIT = 200_000;

const escapeHtml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * The code as one HTML string per line. The text of the file is always escaped (by
 * highlight.js or here): the only tags are highlight.js's own <span class="hljs-…">.
 */
export function highlightLines(text: string, language: string): string[] {
  const code = text.replace(/\r\n?/g, '\n').replace(/\n$/, '');
  if (code.length > HIGHLIGHT_LIMIT || !hljs.getLanguage(language)) {
    return escapeHtml(code).split('\n');
  }
  const { value } = hljs.highlight(code, { language, ignoreIllegals: true });
  // A span can cover several lines (a comment): close it at the line's end, open it again.
  const open: string[] = [];
  return value.split('\n').map((line) => {
    const start = open.join('');
    for (const [tag] of line.matchAll(/<span[^>]*>|<\/span>/g)) {
      if (tag === '</span>') open.pop();
      else open.push(tag);
    }
    return start + line + '</span>'.repeat(open.length);
  });
}
