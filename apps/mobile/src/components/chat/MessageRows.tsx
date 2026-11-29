import Ionicons from '@expo/vector-icons/Ionicons';
import { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { ChatItem } from '@/sessions/transcript';
import { colors, spacing } from '@/theme';
import { ChatMarkdown, mono } from './ChatMarkdown';
import { LongPressContext } from './HScroll';
import { ImageTiles } from './ImageTiles';

// A long press shows the message's menu, after the time the design uses everywhere.
const LONG_PRESS_MS = 480;
const BUBBLE_PADDING = 14;

type Copyable = { onLongPress: (text: string) => void };

/** What the user wrote: a bubble on the right, its images above the text. */
export function UserBubble({ item, maxWidth, onLongPress }: { item: Extract<ChatItem, { kind: 'user' }>; maxWidth: number } & Copyable) {
  const inner = maxWidth - BUBBLE_PADDING * 2;
  return (
    <Pressable
      onLongPress={() => onLongPress(item.text)}
      delayLongPress={LONG_PRESS_MS}
      style={[styles.bubble, { maxWidth }]}
      accessibilityHint="Long press to copy"
    >
      {item.images ? <ImageTiles images={item.images} width={Math.min(inner, 300)} /> : null}
      {item.text ? <Text style={styles.userText}>{item.text}</Text> : null}
    </Pressable>
  );
}

/** What Claude wrote: no bubble, the whole width, as markdown. */
export function AssistantMessage({ item, width, onLongPress }: { item: Extract<ChatItem, { kind: 'assistant' }>; width: number } & Copyable) {
  const copy = useCallback(() => onLongPress(item.text), [onLongPress, item.text]);
  return (
    <Pressable onLongPress={() => onLongPress(item.text)} delayLongPress={LONG_PRESS_MS} style={styles.assistant} accessibilityHint="Long press to copy">
      {item.images ? <ImageTiles images={item.images} width={Math.min(width, 300)} /> : null}
      {item.text ? (
        <LongPressContext.Provider value={copy}>
          <ChatMarkdown text={item.text} width={width} />
        </LongPressContext.Provider>
      ) : null}
    </Pressable>
  );
}

/** A slash command as a centered chip, its output under it. */
export function CommandChip({ item, onLongPress }: { item: Extract<ChatItem, { kind: 'command' }> } & Copyable) {
  return (
    <Pressable
      onLongPress={() => onLongPress(item.output ? `${item.text}\n${item.output}` : item.text)}
      delayLongPress={LONG_PRESS_MS}
      style={styles.command}
      accessibilityHint="Long press to copy"
    >
      <View style={styles.chip}><Text style={styles.chipText}>{item.text}</Text></View>
      {item.output ? <Text style={styles.output}>{item.output}</Text> : null}
    </Pressable>
  );
}

// The first lines of a compaction summary shown while it is folded.
const SUMMARY_LINES = 3;
// The sentence Claude Code starts every summary with: the card's title says it.
const SUMMARY_PREAMBLE = /^This session is being continued from a previous conversation[^\n]*\n+/;

/** A compaction summary without the sentence that only says it is one. */
export function summaryBody(text: string): string {
  return text.replace(SUMMARY_PREAMBLE, '').replace(/^Summary:\s*\n/, '').trim() || text;
}

/**
 * The summary a compaction left for the conversation to go on from: not a
 * message of the user but a small card across the chat, folded to its
 * first lines. More shows all of it (as markdown, at a smaller size), Less
 * folds it again; a long press copies it.
 */
export function CompactSummary({ item, width, onLongPress }: { item: Extract<ChatItem, { kind: 'compact' }>; width: number } & Copyable) {
  const [open, setOpen] = useState(false);
  const copy = useCallback(() => onLongPress(item.text), [onLongPress, item.text]);
  const body = summaryBody(item.text);
  return (
    <Pressable onLongPress={() => onLongPress(item.text)} delayLongPress={LONG_PRESS_MS} style={styles.summary} accessibilityHint="Long press to copy">
      <View style={styles.summaryHeader}>
        <Ionicons name="layers-outline" size={14} color={colors.textFaint} />
        <Text style={styles.summaryTitle} accessibilityRole="header">Conversation compacted</Text>
      </View>
      {open
        ? (
          <LongPressContext.Provider value={copy}>
            <ChatMarkdown text={body} width={width - SUMMARY_PADDING * 2} small />
          </LongPressContext.Provider>
        )
        : <Text style={styles.summaryText} numberOfLines={SUMMARY_LINES}>{body}</Text>}
      <Pressable
        onPress={() => setOpen(!open)}
        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
        style={styles.more}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={open ? 'Show less of the summary' : 'Show all of the summary'}
      >
        <Text style={styles.moreText}>{open ? 'Less' : 'More'}</Text>
        <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={13} color={colors.accent} />
      </Pressable>
    </Pressable>
  );
}

/** "Today, 09:12" between messages. */
export function TimeSeparator({ label }: { label: string }) {
  return <Text style={styles.time} accessibilityRole="header">{label}</Text>;
}

const SUMMARY_PADDING = 12;

const styles = StyleSheet.create({
  summary: {
    alignSelf: 'stretch', gap: 6, padding: SUMMARY_PADDING, borderRadius: 10,
    backgroundColor: 'rgba(255,255,255,0.03)', borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(255,255,255,0.12)',
  },
  summaryHeader: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  summaryTitle: { color: colors.textFaint, fontSize: 12, fontWeight: '600', textTransform: 'uppercase', letterSpacing: 0.4 },
  summaryText: { color: colors.textDim, fontSize: 13, lineHeight: 18 },
  more: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 3, minHeight: 24 },
  moreText: { color: colors.accent, fontSize: 13, fontWeight: '600' },
  bubble: {
    alignSelf: 'flex-end',
    backgroundColor: 'rgba(128,136,255,0.20)',
    borderTopLeftRadius: 18, borderTopRightRadius: 18, borderBottomRightRadius: 5, borderBottomLeftRadius: 18,
    paddingHorizontal: BUBBLE_PADDING, paddingVertical: 10, gap: spacing.sm,
  },
  userText: { color: colors.text, fontSize: 15, lineHeight: 21 },
  assistant: { alignSelf: 'stretch', gap: spacing.sm },
  command: { alignItems: 'center', gap: spacing.xs },
  chip: { borderRadius: 9, paddingHorizontal: 10, paddingVertical: 4, backgroundColor: 'rgba(255,255,255,0.06)', borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(255,255,255,0.14)' },
  chipText: { color: colors.textDim, fontFamily: mono, fontSize: 13 },
  output: { alignSelf: 'stretch', color: colors.textDim, fontFamily: mono, fontSize: 12, lineHeight: 18 },
  time: { color: colors.textFaint, fontSize: 11.5, textAlign: 'center', paddingVertical: spacing.xs },
});
