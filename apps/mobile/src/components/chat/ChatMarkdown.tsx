import Ionicons from '@expo/vector-icons/Ionicons';
import * as Clipboard from 'expo-clipboard';
import { memo, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import Markdown, { MarkdownIt, renderRules, type ASTNode, type RenderRules } from 'react-native-markdown-display';

import { scaleTextStyles } from '@/editor/font';
import { headingAnchors } from '@/files/heading-anchors';
import { taskLists } from '@/files/task-lists';
import { localLinkPath, looksLikePath, pathsInText } from '@/sessions/file-refs';
import { parseMarkdownLink } from '@/shared/vendor/markdown-links';
import { colors, spacing } from '@/theme';
import { HScroll } from './HScroll';
import { useFileKnown, useOpenFile } from './OpenFile';

// The platform's monospace font. The terminal's bundled font is a woff2
// inside its WebView page, which Android cannot load as an app font.
export const mono = Platform.select({ ios: 'Menlo', default: 'monospace' });

/** A code block: a card with the language and Copy, the code unwrapped and scrolling sideways. */
export function CodeCard({ code, language }: { code: string; language?: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = () => { Clipboard.setStringAsync(code).then(() => setCopied(true), () => {}); };
  return (
    <View style={styles.code}>
      <View style={styles.codeHeader}>
        <Text style={styles.language} numberOfLines={1}>{language || 'code'}</Text>
        <Pressable onPress={copy} hitSlop={{ top: 4, bottom: 4 }} style={styles.copy} accessibilityRole="button" accessibilityLabel={copied ? 'Copied' : 'Copy code'}>
          <Ionicons name={copied ? 'checkmark' : 'copy-outline'} size={14} color={colors.textDim} />
          <Text style={styles.copyText}>{copied ? 'Copied' : 'Copy'}</Text>
        </Pressable>
      </View>
      <HScroll contentContainerStyle={styles.codeBody} fadeColor={CODE_BACKGROUND}>
        <Text style={styles.codeText} selectable>{code}</Text>
      </HScroll>
    </View>
  );
}

// A table's columns are as wide as their longest cell asks, between these
// (dp, padding included); a longer cell wraps.
const MIN_COLUMN = 64;
const MAX_COLUMN = 260;
const CHAR_WIDTH = 7.6;
const CELL_PADDING = spacing.md * 2;

function textOf(node: ASTNode): string {
  return (node.content || '') + (node.children || []).map(textOf).join('');
}

/**
 * How wide each column of a markdown table wants to be, from the longest
 * text in it, and the whole table: `width` at least, wider (to scroll
 * sideways) when its columns do not fit. The columns share what is left.
 */
export function tableColumns(table: ASTNode, width: number): { columns: number[]; total: number } {
  const columns: number[] = [];
  for (const part of table.children || []) {
    for (const row of part.children || []) {
      (row.children || []).forEach((cell, i) => {
        const longest = Math.max(0, ...textOf(cell).split('\n').map((line) => line.trim().length));
        const wanted = Math.min(MAX_COLUMN, Math.max(MIN_COLUMN, Math.ceil(longest * CHAR_WIDTH) + CELL_PADDING));
        columns[i] = Math.max(columns[i] || 0, wanted);
      });
    }
  }
  const sum = columns.reduce((all, column) => all + column, 0);
  return { columns, total: Math.max(width, sum) };
}

const layouts = new WeakMap<ASTNode, { width: number; columns: number[]; total: number }>();

/** tableColumns, once per table and width. */
function layoutOf(table: ASTNode, width: number) {
  const known = layouts.get(table);
  if (known && known.width === width) return known;
  const layout = { width, ...tableColumns(table, width) };
  layouts.set(table, layout);
  return layout;
}

const trimEnd = (text: string) => (text.endsWith('\n') ? text.slice(0, -1) : text);

type OpenFile = ((path: string, section?: string) => void) | null;

/** `code` that names a file, as a link that opens it (with `openFile`); other `code` as usual. */
export function pathCodeRule(openFile: OpenFile): NonNullable<RenderRules['code_inline']> {
  return function codeInline(node, _children, _parent, mdStyles, inheritedStyles = {}) {
    if (!openFile || !looksLikePath(node.content)) return <Text key={node.key} style={[inheritedStyles, mdStyles.code_inline]}>{node.content}</Text>;
    return (
      <Text key={node.key} style={[inheritedStyles, mdStyles.code_inline, styles.pathCode]} onPress={() => openFile(node.content)} accessibilityRole="link" accessibilityHint="Opens the file">
        {node.content}
      </Text>
    );
  };
}

/** The parser for the app's markdown: the library's own, with task lists and headings' anchors. */
export const markdownParser = MarkdownIt({ typographer: true }).use(taskLists).use(headingAnchors);

/** A task list item ("- [ ] …", "- [x] …") with a checkbox for its bullet; other items as usual. */
export const taskItemRule: NonNullable<RenderRules['list_item']> = (node, children, parent, mdStyles, inheritedStyles) => {
  const task = node.attributes?.task;
  if (!task) return renderRules.list_item!(node, children, parent, mdStyles, inheritedStyles);
  const done = task === 'done';
  return (
    <View key={node.key} style={mdStyles._VIEW_SAFE_list_item}>
      <View style={styles.taskBox} accessible accessibilityLabel={done ? 'Done' : 'To do'}>
        <Ionicons name={done ? 'checkbox' : 'square-outline'} size={16} color={done ? colors.accent : colors.textDim} />
      </View>
      <View style={mdStyles._VIEW_SAFE_bullet_list_content}>{children}</View>
    </View>
  );
};

/**
 * Markdown's onLinkPress: a link to a file on the computer opens it here, at
 * the section it names; a section of this text is scrolled to (`showSection`);
 * a web link goes to the browser.
 */
export function fileLinkPress(openFile: OpenFile, showSection?: (section: string) => void) {
  return (url: string) => {
    const link = parseMarkdownLink(url);
    if (link.kind === 'anchor') {
      showSection?.(link.anchor);
      return false;
    }
    const path = openFile ? localLinkPath(url) : null;
    if (!path) return true;
    openFile!(path, link.kind === 'file' && link.anchor ? link.anchor : undefined);
    return false;
  };
}

/**
 * A path in plain text: a link once the computer has found the file (a
 * name like `Node.js` stays text), opened with `openFile`.
 */
function FileName({ text, openFile, style }: { text: string; openFile: NonNullable<OpenFile>; style: any }) {
  const known = useFileKnown(text);
  if (!known) return <Text style={style}>{text}</Text>;
  return <Text style={[style, styles.pathText]} onPress={() => openFile(text)} accessibilityRole="link" accessibilityHint="Opens the file">{text}</Text>;
}

/** Plain text with the files it names (`ChatView.tsx`, `src/app.ts:12`) as links to open them. */
export function pathTextRule(openFile: OpenFile): NonNullable<RenderRules['text']> {
  return function text(node, _children, parent, mdStyles, inheritedStyles = {}) {
    const style = [inheritedStyles, mdStyles.text];
    // A link's own text is the link already.
    const parts = openFile && !parent.some((ancestor) => ancestor.type === 'link') ? pathsInText(node.content) : null;
    if (!parts || parts.every((part) => typeof part === 'string')) return <Text key={node.key} style={style}>{node.content}</Text>;
    return (
      <Text key={node.key} style={style}>
        {parts.map((part, i) => (typeof part === 'string' ? part : <FileName key={i} text={part.path} openFile={openFile!} style={style} />))}
      </Text>
    );
  };
}

/**
 * The markdown parts the chat draws itself: code blocks as cards, tables
 * that scroll sideways when they do not fit (each column as wide as its
 * text asks), `code` and plain text that name a file as links to open it,
 * and task lists with checkboxes.
 */
function chatRules(width: number, openFile: OpenFile): RenderRules {
  const cell = (node: ASTNode, children: ReactNode[], parent: ASTNode[], style: any) => {
    const table = parent.find((ancestor) => ancestor.type === 'table');
    const column = table ? layoutOf(table, width).columns[node.index] : undefined;
    return <View key={node.key} style={[style, column ? { flex: column } : null]}>{children}</View>;
  };
  return {
    code_inline: pathCodeRule(openFile),
    text: pathTextRule(openFile),
    list_item: taskItemRule,
    fence: (node) => <CodeCard key={node.key} code={trimEnd(node.content)} language={(node as ASTNode & { sourceInfo?: string }).sourceInfo?.trim().split(/\s+/)[0]} />,
    code_block: (node) => <CodeCard key={node.key} code={trimEnd(node.content)} />,
    table: (node, children, _parent, mdStyles) => (
      <HScroll key={node.key} style={styles.tableScroll}>
        <View style={[mdStyles._VIEW_SAFE_table, { width: layoutOf(node, width).total }]}>{children}</View>
      </HScroll>
    ),
    th: (node, children, parent, mdStyles) => cell(node, children, parent, mdStyles._VIEW_SAFE_th),
    td: (node, children, parent, mdStyles) => cell(node, children, parent, mdStyles._VIEW_SAFE_td),
  };
}

/**
 * An assistant message: Claude's markdown at phone sizes, `width` wide
 * (`small`: smaller text, for a summary). Paths to files open them.
 */
export const ChatMarkdown = memo(function ChatMarkdown({ text, width, small = false }: { text: string; width: number; small?: boolean }) {
  const openFile = useOpenFile();
  const rules = useMemo(() => chatRules(width, openFile), [width, openFile]);
  const onLinkPress = useMemo(() => fileLinkPress(openFile), [openFile]);
  return <Markdown style={small ? smallMarkdown : markdown} rules={rules} onLinkPress={onLinkPress} markdownit={markdownParser}>{text}</Markdown>;
});

// The code card's background: rgba(0,0,0,0.3) over the chat's, as one color for the fades.
const CODE_BACKGROUND = '#0c0c11';

const styles = StyleSheet.create({
  code: { marginVertical: spacing.sm, borderRadius: 10, backgroundColor: 'rgba(0,0,0,0.3)', borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, overflow: 'hidden' },
  codeHeader: { height: 36, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingStart: spacing.md, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  language: { flex: 1, color: colors.textFaint, fontFamily: mono, fontSize: 11.5 },
  copy: { height: 36, flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: spacing.md },
  copyText: { color: colors.textDim, fontSize: 12.5, fontWeight: '600' },
  codeBody: { paddingHorizontal: spacing.md, paddingVertical: 10 },
  codeText: { color: colors.text, fontFamily: mono, fontSize: 12, lineHeight: 18 },
  tableScroll: { marginVertical: spacing.sm },
  pathCode: { color: colors.accent, textDecorationLine: 'underline' },
  pathText: { color: colors.accent },
  // On the first line of the item (the body's line is 22 high).
  taskBox: { height: 22, justifyContent: 'center', marginLeft: 2, marginRight: 8 },
});

const markdown = StyleSheet.create({
  body: { color: colors.text, fontSize: 15, lineHeight: 22 },
  paragraph: { marginTop: 0, marginBottom: spacing.sm },
  heading1: { fontSize: 18, lineHeight: 24, fontWeight: '700', marginTop: spacing.sm, marginBottom: spacing.xs },
  heading2: { fontSize: 16, lineHeight: 22, fontWeight: '700', marginTop: spacing.sm, marginBottom: spacing.xs },
  heading3: { fontSize: 15, lineHeight: 22, fontWeight: '700', marginTop: spacing.xs, marginBottom: 2 },
  heading4: { fontSize: 15, lineHeight: 22, fontWeight: '600' },
  strong: { fontWeight: '700' },
  code_inline: { fontFamily: mono, fontSize: 13, color: '#c8b0e0', backgroundColor: 'rgba(255,255,255,0.07)', borderRadius: 4, borderWidth: 0 },
  bullet_list: { marginBottom: spacing.sm },
  ordered_list: { marginBottom: spacing.sm },
  bullet_list_icon: { marginLeft: 4, marginRight: 10, color: colors.textDim },
  ordered_list_icon: { marginLeft: 0, marginRight: 8, color: colors.textDim },
  list_item: { marginBottom: 2 },
  blockquote: { backgroundColor: 'transparent', borderLeftWidth: 3, borderLeftColor: 'rgba(255,255,255,0.14)', marginLeft: 0, paddingHorizontal: spacing.md, paddingVertical: 2, marginBottom: spacing.sm },
  link: { color: colors.accent },
  hr: { backgroundColor: colors.border, marginVertical: spacing.md },
  table: { borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(255,255,255,0.14)', borderRadius: 10, overflow: 'hidden' },
  thead: { backgroundColor: 'rgba(255,255,255,0.04)' },
  tr: { borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.border, flexDirection: 'row' },
  th: { flex: 1, paddingHorizontal: spacing.md, paddingVertical: 9 },
  td: { flex: 1, paddingHorizontal: spacing.md, paddingVertical: 9 },
});

const smallMarkdown = StyleSheet.create(scaleTextStyles(markdown, 13 / 15));
