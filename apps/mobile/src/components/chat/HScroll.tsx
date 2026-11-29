import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ScrollView, StyleSheet, View, type GestureResponderEvent, type NativeScrollEvent, type NativeSyntheticEvent, type StyleProp, type ViewStyle } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';

import { useSwipeTabsGesture } from '@/components/project/SwipeTabs';
import { colors } from '@/theme';

const FADE = 24;
// A long press, as the chat's messages count it (MessageRows), and how far the finger may move during one (dp).
const LONG_PRESS_MS = 480;
const PRESS_SLOP = 10;

/** What a long press on the message around does (copy it): HScroll holds the touch itself, so it does it too. */
export const LongPressContext = createContext<(() => void) | null>(null);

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
 * fade on the edge that has more. It only scrolls when it does not fit.
 *
 * On Android the view that holds a touch (React Native's responder) takes the
 * rest of it from the views inside. The pressable around a message (its long
 * press to copy) used to get the touch while the finger rested before moving,
 * and then the scroller inside never saw the drag. When the content is wide,
 * a view inside the scroller holds the touch instead: the scroller takes it
 * over as soon as the finger goes sideways, a drag up or down still scrolls
 * the chat, and this view does the long press of the message around
 * (LongPressContext). On the project page its own gesture also blocks the
 * tabs' swipe until the finger lifts. Content that fits leaves all of this
 * alone.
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
  const onLongPress = useContext(LongPressContext);
  const press = useRef<{ x: number; y: number; timer?: ReturnType<typeof setTimeout> } | null>(null);
  useEffect(() => () => clearTimeout(press.current?.timer), []);
  const wide = frame > 0 && content > frame + 1;
  const native = useMemo(() => {
    const gesture = Gesture.Native().enabled(wide);
    return swipe ? gesture.blocksExternalGesture(swipe) : gesture;
  }, [swipe, wide]);
  const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => setX(event.nativeEvent.contentOffset.x);
  const release = () => { clearTimeout(press.current?.timer); press.current = null; };
  const grant = (event: GestureResponderEvent) => {
    release();
    const at = { x: event.nativeEvent.pageX, y: event.nativeEvent.pageY };
    press.current = { ...at, timer: onLongPress ? setTimeout(() => { press.current = null; onLongPress(); }, LONG_PRESS_MS) : undefined };
  };
  const move = (event: GestureResponderEvent) => {
    const at = press.current;
    if (at && Math.hypot(event.nativeEvent.pageX - at.x, event.nativeEvent.pageY - at.y) > PRESS_SLOP) release();
  };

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
      {/* The touch is held in here, inside the scroller: the view holding it takes
          the rest of the touch on Android, so around it the scroller could not. */}
      <View
        onStartShouldSetResponder={() => wide}
        onResponderGrant={grant}
        onResponderMove={move}
        onResponderRelease={release}
        onResponderTerminationRequest={() => true}
        onResponderTerminate={release}
      >
        {children}
      </View>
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
