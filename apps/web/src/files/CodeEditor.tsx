import { useEffect, useRef, useState } from 'react';
import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from '@codemirror/autocomplete';
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  insertTab,
  redo,
  toggleComment,
  undo,
} from '@codemirror/commands';
import {
  bracketMatching,
  defaultHighlightStyle,
  foldGutter,
  foldKeymap,
  HighlightStyle,
  indentOnInput,
  syntaxHighlighting,
} from '@codemirror/language';
import {
  highlightSelectionMatches,
  openSearchPanel,
  search,
  searchKeymap,
} from '@codemirror/search';
import { Compartment, EditorState, type Extension } from '@codemirror/state';
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  rectangularSelection,
} from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { languageExtension } from './cmLanguages.js';
import { languageOf } from './kinds.js';
import { SymbolBar, type SymbolKey } from './SymbolBar.js';

/** Colors of VS Code's "Dark+" theme. */
const darkPlus = HighlightStyle.define([
  { tag: [tags.keyword, tags.controlKeyword, tags.moduleKeyword], color: '#569cd6' },
  { tag: [tags.operatorKeyword, tags.definitionKeyword], color: '#569cd6' },
  { tag: [tags.string, tags.special(tags.string)], color: '#ce9178' },
  { tag: [tags.regexp, tags.escape], color: '#d16969' },
  { tag: [tags.number, tags.bool, tags.null], color: '#b5cea8' },
  {
    tag: [tags.comment, tags.lineComment, tags.blockComment],
    color: '#6a9955',
    fontStyle: 'italic',
  },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: '#dcdcaa' },
  { tag: [tags.typeName, tags.className, tags.namespace], color: '#4ec9b0' },
  { tag: [tags.variableName, tags.propertyName], color: '#9cdcfe' },
  { tag: [tags.definition(tags.variableName)], color: '#4fc1ff' },
  { tag: [tags.tagName], color: '#569cd6' },
  { tag: [tags.attributeName], color: '#9cdcfe' },
  { tag: [tags.operator, tags.punctuation], color: '#d4d4d4' },
  { tag: [tags.meta, tags.processingInstruction], color: '#c586c0' },
  { tag: [tags.heading], color: '#569cd6', fontWeight: 'bold' },
  { tag: [tags.link, tags.url], color: '#3794ff', textDecoration: 'underline' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strong, fontWeight: 'bold' },
  { tag: tags.invalid, color: '#f44747' },
]);

const theme = EditorView.theme(
  {
    '&': { color: '#d4d4d4', backgroundColor: '#1e1e1e', height: '100%', fontSize: '13px' },
    '&.cm-focused': { outline: 'none' },
    '.cm-scroller': {
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      lineHeight: '1.55',
    },
    '.cm-content': { caretColor: '#aeafad' },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: '#aeafad' },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection':
      { backgroundColor: '#264f78' },
    '.cm-activeLine': { backgroundColor: '#ffffff0a' },
    '.cm-gutters': { backgroundColor: '#1e1e1e', color: '#858585', border: 'none' },
    '.cm-activeLineGutter': { backgroundColor: 'transparent', color: '#c6c6c6' },
    '.cm-foldPlaceholder': { backgroundColor: '#3a3d41', border: 'none', color: '#ddd' },
    '.cm-matchingBracket': { backgroundColor: '#0064001a', outline: '1px solid #888' },
    '.cm-selectionMatch': { backgroundColor: '#3a3d41' },
    '.cm-searchMatch': { backgroundColor: '#515c6a' },
    '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: '#613214' },
    '.cm-panels': { backgroundColor: '#252526', color: '#ccc' },
    '.cm-panels.cm-panels-top': { borderBottom: '1px solid #3c3c3c' },
    '.cm-panel.cm-search input, .cm-panel.cm-search button': { fontSize: '12px' },
    '.cm-panel.cm-search input': {
      backgroundColor: '#3c3c3c',
      color: '#ccc',
      border: '1px solid #3c3c3c',
      borderRadius: '2px',
    },
    '.cm-panel.cm-search button': {
      backgroundColor: '#3a3d41',
      backgroundImage: 'none',
      color: '#ccc',
      border: 'none',
      borderRadius: '2px',
    },
    '.cm-tooltip': { backgroundColor: '#252526', border: '1px solid #454545', color: '#ccc' },
    '.cm-tooltip-autocomplete ul li[aria-selected]': { backgroundColor: '#04395e', color: '#fff' },
  },
  { dark: true },
);

/** The line break the file uses: CRLF only if every break in it is CRLF. */
export function lineBreakOf(text: string): '\n' | '\r\n' {
  const crlf = (text.match(/\r\n/g) ?? []).length;
  const lf = (text.match(/\n/g) ?? []).length;
  return crlf > 0 && crlf === lf ? '\r\n' : '\n';
}

/**
 * A code editor in the style of VS Code (F26): line numbers, colors, search and replace, comment
 * with Ctrl+/, undo and redo. The text it hands back has the file's own line breaks.
 */
export default function CodeEditor({
  path,
  initialText,
  onChange,
  onSave,
}: {
  path: string;
  /** Read once, when the editor opens: it is not a controlled field. */
  initialText: string;
  onChange: (text: string) => void;
  onSave: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const language = useRef(new Compartment());
  const handlers = useRef({ onChange, onSave });
  useEffect(() => {
    handlers.current = { onChange, onSave };
  });
  const [cursor, setCursor] = useState({ line: 1, column: 1 });
  const eol = lineBreakOf(initialText);

  useEffect(() => {
    if (!host.current) return;
    const extensions: Extension[] = [
      lineNumbers(),
      highlightActiveLineGutter(),
      foldGutter(),
      history(),
      drawSelection(),
      EditorState.allowMultipleSelections.of(true),
      EditorState.lineSeparator.of(eol),
      EditorState.tabSize.of(2),
      indentOnInput(),
      bracketMatching(),
      closeBrackets(),
      autocompletion(),
      rectangularSelection(),
      highlightActiveLine(),
      highlightSelectionMatches(),
      search({ top: true }),
      EditorView.lineWrapping,
      syntaxHighlighting(darkPlus),
      syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
      theme,
      language.current.of([]),
      keymap.of([
        { key: 'Mod-s', preventDefault: true, run: () => (handlers.current.onSave(), true) },
        { key: 'Mod-/', run: toggleComment },
        ...closeBracketsKeymap,
        ...defaultKeymap,
        ...searchKeymap,
        ...historyKeymap,
        ...foldKeymap,
        ...completionKeymap,
        indentWithTab,
      ]),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) handlers.current.onChange(update.state.sliceDoc());
        if (update.selectionSet || update.docChanged) {
          const head = update.state.selection.main.head;
          const line = update.state.doc.lineAt(head);
          setCursor({ line: line.number, column: head - line.from + 1 });
        }
      }),
    ];
    const editor = new EditorView({
      parent: host.current,
      state: EditorState.create({ doc: initialText, extensions }),
    });
    view.current = editor;
    return () => {
      editor.destroy();
      view.current = null;
    };
    // The editor is built once per file; the text it starts with is not a dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The colors arrive when their pack does; the file is editable meanwhile.
  useEffect(() => {
    let current = true;
    void languageExtension(path).then((extension) => {
      if (current && extension) {
        view.current?.dispatch({ effects: language.current.reconfigure(extension) });
      }
    });
    return () => {
      current = false;
    };
  }, [path]);

  const press = (key: SymbolKey) => {
    const editor = view.current;
    if (!editor) return;
    if (key.kind === 'text') {
      editor.dispatch({
        ...editor.state.replaceSelection(key.text),
        scrollIntoView: true,
        userEvent: 'input.type',
      });
    } else if (key.command === 'tab') insertTab(editor);
    else if (key.command === 'undo') undo(editor);
    else if (key.command === 'redo') redo(editor);
    else openSearchPanel(editor);
    editor.focus();
  };

  // The phone keyboard covers the bottom of the page: the keys go up to sit right above it.
  const root = useRef<HTMLDivElement>(null);
  const [lift, setLift] = useState(0);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const update = () => {
      const bottom = root.current?.getBoundingClientRect().bottom ?? 0;
      setLift(Math.max(0, Math.round(bottom - (viewport.offsetTop + viewport.height))));
    };
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
    };
  }, []);

  return (
    <div
      ref={root}
      style={{ paddingBottom: lift }}
      className="flex h-full min-h-0 flex-col bg-[#1e1e1e]"
    >
      <div ref={host} className="min-h-0 flex-1 overflow-hidden" />
      {/* For the touch screen, where the keyboard hides these symbols. */}
      <SymbolBar onKey={press} className="flex shrink-0 lg:hidden pointer-coarse:flex" />
      <div className="flex shrink-0 gap-4 bg-[#007acc] px-3 py-0.5 text-[11px] text-white">
        <span>
          Ln {cursor.line}, Col {cursor.column}
        </span>
        <span>UTF-8</span>
        <span>{eol === '\r\n' ? 'CRLF' : 'LF'}</span>
        <span className="ml-auto">{languageOf(path)}</span>
      </div>
    </div>
  );
}
