import { useMemo, useState, type ReactNode } from 'react';
import { ScrollView, StyleSheet, View, type NativeScrollEvent, type NativeSyntheticEvent, type StyleProp, type ViewStyle } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';

import { useSwipeTabsGesture } from '@/components/project/SwipeTabs';
import { colors } from '@/theme';

const FADE = 24;

/** A fade on one edge, saying there is more that way. */
function Fade({ side, color }: { side: 'left' | 'right'; color: string }) {
  const id = `hscroll-fade-${side}`;
  return (
    <View pointerEvents="none" style={[styles.fade, side === 'left' ? styles.left : styles.right]}>
      <Svg width={FADE} height="100%">
        <Defs>
          <LinearGradient id={id} x1="0" y1="0" x2="1" y2="0">
            <Stop offset="0" stopColor={color} stopOpacity={side === 'left' ? 1 : 0} />
            <Stop offset="1" stopColor={color} stopOpacity={side === 'left' ? 0 : 1} />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${id})`} />
      </Svg>
    </View>
  );
}

/**
 * Content wider than the screen (a table, code) that scrolls sideways, with a
 * fade on the edge that has more. It only scrolls when it does not fit; then,
 * on the project page, a sideways drag on it scrolls it and never changes
 * tab: its own gesture blocks the tabs' swipe until the finger lifts. What
 * fits leaves the swipe alone.
 */
export function HScroll({ children, style, contentContainerStyle, fadeColor = colors.background }: {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  contentContainerStyle?: StyleProp<ViewStyle>;
  fadeColor?: string;
}) {
  const swipe = useSwipeTabsGesture();
  const [frame, setFrame] = useState(0);
  const [content, setContent] = useState(0);
  const [x, setX] = useState(0);
  const wide = frame > 0 && content > frame + 1;
  const native = useMemo(() => {
    const gesture = Gesture.Native().enabled(wide);
    return swipe ? gesture.blocksExternalGesture(swipe) : gesture;
  }, [swipe, wide]);
  const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => setX(event.nativeEvent.contentOffset.x);

  const scroller = (
    <ScrollView
      horizontal
      scrollEnabled={wide}
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={contentContainerStyle}
      onLayout={(event) => setFrame(event.nativeEvent.layout.width)}
      onContentSizeChange={(width) => setContent(width)}
      onScroll={onScroll}
      scrollEventThrottle={32}
      // Android: the touch stays here once it scrolls, not with a list around it.
      nestedScrollEnabled
    >
      {children}
    </ScrollView>
  );
  return (
    <View style={style}>
      {/* Only the project page has the gesture root a detector needs, and the swipe to block. */}
      {swipe ? <GestureDetector gesture={native}>{scroller}</GestureDetector> : scroller}
      {wide && x > 2 ? <Fade side="left" color={fadeColor} /> : null}
      {wide && x < content - frame - 2 ? <Fade side="right" color={fadeColor} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fade: { position: 'absolute', top: 0, bottom: 0, width: FADE },
  left: { left: 0 },
  right: { right: 0 },
});
