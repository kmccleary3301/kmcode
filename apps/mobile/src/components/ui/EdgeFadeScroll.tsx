import { type Ref, useRef, useState } from "react";
import { ScrollView, type ScrollViewInstance, type ScrollViewProps } from "react-native";

const EDGE_FADE = { start: 16, end: 28 } as const;

/**
 * A long text in a small window. Android fades an edge at one strength wherever the list stands,
 * so each edge gets a fade only as deep as what is left beyond it. A text that fits has none.
 */
export function EdgeFadeScroll({
  onContentHeight,
  ...props
}: Omit<
  ScrollViewProps,
  "fadingEdgeLength" | "onContentSizeChange" | "onLayout" | "onScroll" | "scrollEventThrottle"
> & {
  readonly ref?: Ref<ScrollViewInstance>;
  readonly onContentHeight?: (height: number) => void;
}) {
  const seen = useRef({ y: 0, height: 0, content: 0 });
  const [fade, setFade] = useState({ start: 0, end: 0 });
  const measure = (change: { y?: number; height?: number; content?: number }) => {
    Object.assign(seen.current, change);
    const { y, height, content } = seen.current;
    if (!height || !content) return;
    const start = Math.round(Math.min(Math.max(y, 0), EDGE_FADE.start));
    const end = Math.round(Math.min(Math.max(content - height - y, 0), EDGE_FADE.end));
    setFade((old) => (old.start === start && old.end === end ? old : { start, end }));
  };
  return (
    <ScrollView
      nestedScrollEnabled
      {...props}
      fadingEdgeLength={fade}
      scrollEventThrottle={16}
      onLayout={(event) => measure({ height: event.nativeEvent.layout.height })}
      onContentSizeChange={(_, content) => {
        measure({ content });
        onContentHeight?.(content);
      }}
      onScroll={(event) => measure({ y: event.nativeEvent.contentOffset.y })}
    />
  );
}
