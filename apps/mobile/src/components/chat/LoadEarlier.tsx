import Ionicons from '@expo/vector-icons/Ionicons';
import { useMemo, useState } from 'react';
import { ActivityIndicator, Animated, PanResponder, StyleSheet, Text, View, type AccessibilityActionEvent } from 'react-native';

import { earlierChoiceAt, earlierChoices, earlierLabel } from '@/shared/vendor/earlier-messages';
import { colors, spacing } from '@/theme';

const HEIGHT = 44;

/**
 * Loads the messages before the oldest one shown, `earlier` of them: a tap
 * loads 10. Held and slid up, a number over the finger goes up ten at a time,
 * and letting go loads that many; below the button, nothing. A screen reader
 * changes the number with its adjust gesture, and loads it with a double tap.
 */
export function LoadEarlier({ earlier, loading, onLoad }: { earlier: number; loading: boolean; onLoad: (count: number) => void }) {
  const choices = useMemo(() => earlierChoices(earlier), [earlier]);
  // The press under way and the number it is on (null: called off).
  const [press, setPress] = useState<{ count: number | null } | null>(null);
  // The number a screen reader chose.
  const [chosen, setChosen] = useState(0);
  const [dy] = useState(() => new Animated.Value(0));

  const responder = useMemo(() => {
    const end = () => { setPress(null); dy.setValue(0); };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      // Once pressed, the button keeps the touch: the list may not take it to scroll.
      onPanResponderTerminationRequest: () => false,
      onShouldBlockNativeResponder: () => true,
      onPanResponderGrant: () => { dy.setValue(0); setPress({ count: earlierChoiceAt(choices, 0) }); },
      onPanResponderMove: (_event, gesture) => {
        dy.setValue(Math.min(0, gesture.dy));
        const count = earlierChoiceAt(choices, -gesture.dy);
        setPress((now) => (now && now.count === count ? now : { count }));
      },
      onPanResponderRelease: (_event, gesture) => {
        end();
        const count = earlierChoiceAt(choices, -gesture.dy);
        if (count) onLoad(count);
      },
      onPanResponderTerminate: end,
    });
  }, [choices, dy, onLoad]);

  if (loading) {
    return (
      <View style={styles.button} accessible accessibilityLiveRegion="polite" accessibilityLabel="Loading earlier messages">
        <ActivityIndicator size="small" color={colors.accent} />
        <Text style={styles.text}>Loading…</Text>
      </View>
    );
  }
  if (!choices.length) return null;

  const at = Math.min(chosen, choices.length - 1);
  const count = press ? press.count : choices[at];
  const onAction = (event: AccessibilityActionEvent) => {
    const { actionName } = event.nativeEvent;
    if (actionName === 'activate') onLoad(choices[at]);
    else if (actionName === 'increment') setChosen(Math.min(at + 1, choices.length - 1));
    else if (actionName === 'decrement') setChosen(Math.max(at - 1, 0));
  };
  return (
    <View>
      {press ? (
        <Animated.View pointerEvents="none" style={[styles.bubble, press.count === null && styles.bubbleOff, { transform: [{ translateY: dy }] }]}>
          {press.count === null
            ? <Ionicons name="close" size={22} color={colors.textDim} />
            : <Text style={styles.number}>{press.count}</Text>}
        </Animated.View>
      ) : null}
      <View
        {...responder.panHandlers}
        style={[styles.button, press && styles.pressed]}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={earlierLabel(choices[at])}
        accessibilityHint="Double tap to load them. Swipe up or down to change how many."
        accessibilityActions={[{ name: 'activate', label: 'Load' }, { name: 'increment', label: 'More' }, { name: 'decrement', label: 'Fewer' }]}
        onAccessibilityAction={onAction}
      >
        <Ionicons name="arrow-up" size={16} color={colors.text} />
        <Text style={styles.text}>{count === null ? 'Release to cancel' : earlierLabel(count)}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  button: {
    height: HEIGHT, borderRadius: HEIGHT / 2, paddingHorizontal: spacing.lg, flexDirection: 'row', alignItems: 'center', gap: 6,
    backgroundColor: colors.raised, borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(255,255,255,0.14)',
  },
  pressed: { borderColor: colors.accent },
  text: { color: colors.text, fontSize: 14, fontWeight: '600', fontVariant: ['tabular-nums'] },
  // Over the finger, which starts on the button and takes it along.
  bubble: {
    position: 'absolute', bottom: HEIGHT + spacing.md, alignSelf: 'center', zIndex: 1, elevation: 8,
    minWidth: 64, height: 64, borderRadius: 32, paddingHorizontal: spacing.md, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.accent,
  },
  bubbleOff: { backgroundColor: colors.raised },
  number: { color: '#fff', fontSize: 24, fontWeight: '700', fontVariant: ['tabular-nums'] },
});
