// The editor in an app theme's colours: a palette of the shared app-themes.js
// (editorPalette), which the app sends (setLook in page.js). The page does not
// carry that module, nor its themes: only what they send.

import { EditorView } from '@codemirror/view';
import { Prec } from '@codemirror/state';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags } from '@lezer/highlight';

/** A rule's tag, "name" or "modifier(name)" (lezerTags of app-themes.js). */
function tagNamed(name) {
  const call = /^(\w+)\((.+)\)$/.exec(name);
  return call ? tags[call[1]](tagNamed(call[2])) : tags[name];
}

/** The extensions of a palette: the editor's own pieces, then the code's colours. */
export function themeLook(p) {
  return [
    Prec.highest(EditorView.theme({
      // The sizes of page.js's own look.
      '&': { height: '100%', backgroundColor: p.background, color: p.foreground },
      '.cm-scroller': { fontFamily: 'ui-monospace, Menlo, monospace', lineHeight: '1.5', overscrollBehavior: 'contain' },
      '.cm-content': { padding: '12px 0 40vh', caretColor: p.cursor },
      '.cm-line': { padding: '0 16px 0 8px' },
      '.cm-gutters': { backgroundColor: p.gutterBackground, color: p.lineNumber, border: 'none', borderRight: `1px solid ${p.border}` },
      '.cm-lineNumbers .cm-gutterElement': { padding: '0 6px 0 10px', minWidth: '24px' },
      '&.cm-focused': { outline: 'none' },
      '.cm-cursor': { borderLeftColor: p.cursor },
      '.cm-selectionBackground, ::selection': { backgroundColor: p.selectionInactive },
      '&.cm-focused .cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, &.cm-focused ::selection': { backgroundColor: p.selection },
      '.cm-selectionMatch': { backgroundColor: p.selectionMatch },
      '&.cm-focused .cm-matchingBracket': { backgroundColor: p.matchingBracket },
      '.cm-marked-line': { backgroundColor: p.markedLine },
      // Over find.js's own two.
      '.cm-find-match': { backgroundColor: p.searchMatch },
      '.cm-find-match-active': { backgroundColor: p.searchMatchSelected, color: 'inherit' },
      '.cm-panels, .cm-tooltip': { backgroundColor: p.widget.background, color: p.widget.foreground },
    }, { dark: p.dark })),
    syntaxHighlighting(HighlightStyle.define(p.rules.map(({ tags: names, style }) => ({ tag: names.map(tagNamed), ...style })))),
  ];
}
