import type { Extension } from '@codemirror/state';
import { fileName } from './kinds.js';

type Loader = () => Promise<Extension>;

// Each language pack is its own chunk: only the one of the open file is downloaded.
const javascript = (options: { jsx?: boolean; typescript?: boolean }): Loader => {
  return () => import('@codemirror/lang-javascript').then((m) => m.javascript(options));
};
const html: Loader = () => import('@codemirror/lang-html').then((m) => m.html());
const css: Loader = () => import('@codemirror/lang-css').then((m) => m.css());
const xml: Loader = () => import('@codemirror/lang-xml').then((m) => m.xml());
const cpp: Loader = () => import('@codemirror/lang-cpp').then((m) => m.cpp());

const BY_EXTENSION: Readonly<Record<string, Loader>> = {
  js: javascript({ jsx: true }),
  mjs: javascript({ jsx: true }),
  cjs: javascript({ jsx: true }),
  jsx: javascript({ jsx: true }),
  ts: javascript({ typescript: true }),
  mts: javascript({ typescript: true }),
  cts: javascript({ typescript: true }),
  tsx: javascript({ typescript: true, jsx: true }),
  json: () => import('@codemirror/lang-json').then((m) => m.json()),
  html,
  htm: html,
  vue: html,
  svelte: html,
  css,
  scss: css,
  less: css,
  md: () => import('@codemirror/lang-markdown').then((m) => m.markdown()),
  markdown: () => import('@codemirror/lang-markdown').then((m) => m.markdown()),
  py: () => import('@codemirror/lang-python').then((m) => m.python()),
  yml: () => import('@codemirror/lang-yaml').then((m) => m.yaml()),
  yaml: () => import('@codemirror/lang-yaml').then((m) => m.yaml()),
  xml,
  svg: xml,
  xsl: xml,
  sql: () => import('@codemirror/lang-sql').then((m) => m.sql()),
  rs: () => import('@codemirror/lang-rust').then((m) => m.rust()),
  go: () => import('@codemirror/lang-go').then((m) => m.go()),
  java: () => import('@codemirror/lang-java').then((m) => m.java()),
  c: cpp,
  h: cpp,
  cc: cpp,
  cpp,
  cxx: cpp,
  hpp: cpp,
  php: () => import('@codemirror/lang-php').then((m) => m.php()),
};

/** The highlighting of a file by its extension; null when there is none or it did not load. */
export async function languageExtension(path: string): Promise<Extension | null> {
  const name = fileName(path).toLowerCase();
  const dot = name.lastIndexOf('.');
  const load = dot > 0 ? BY_EXTENSION[name.slice(dot + 1)] : undefined;
  if (!load) return null;
  try {
    return await load();
  } catch {
    // No connection to download the pack: the file is edited without colors.
    return null;
  }
}
