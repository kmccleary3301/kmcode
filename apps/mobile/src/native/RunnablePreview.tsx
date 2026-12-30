import { type ComponentProps, use, useEffect, useRef, useState, type ReactNode } from "react";
import { useGT } from "gt-react-native";
import { Pressable, Text, View, type ViewInstance } from "react-native";
import Animated from "react-native-reanimated";
import { WebView } from "react-native-webview";
import {
  IsolatedBrowserPreview,
  type IsolatedPreviewConfig,
  type IsolatedPreviewPayload,
  type MobileMarkdownTheme,
} from "@stream-mdx/react-native";

import { AppActivityIndicator } from "../components/ui/AppActivityIndicator";
import { SymbolView } from "../components/ui/AppSymbol";
import { MotionSwap, swapStyle, useMobileMotion } from "../components/ui/Motion";
import { HoldListEndContext } from "../features/threads/holdListEndContext";
import { MOBILE_MOTION } from "../lib/designTokens";
import { MOBILE_TRANSITION } from "../lib/easing";

const PREVIEW_MAX_HEIGHT = 560;
// The ground between the code and the preview. It clears as the code goes, and is back before it.
const GROUND_WAIT = 60;
const GROUND_IN = 120;

/** A preview shown at its full height has nothing to scroll, so a drag over it scrolls the thread. */
function PreviewWebView(props: ComponentProps<typeof WebView>) {
  const [cut, setCut] = useState(false);
  return (
    <WebView
      {...props}
      nestedScrollEnabled={cut}
      onLayout={(event) => setCut(event.nativeEvent.layout.height > PREVIEW_MAX_HEIGHT - 1)}
    />
  );
}

const PREVIEW_CONFIG: IsolatedPreviewConfig = {
  enabled: true,
  WebViewComponent: PreviewWebView,
  allowNetwork: false,
  allowStorage: false,
  maxHeight: PREVIEW_MAX_HEIGHT,
  async compiler(input, context) {
    const { compileMobilePreview } = await import("@stream-mdx/react-native/compiler");
    return compileMobilePreview(input, context);
  },
};

// The code stays in place until the preview has drawn at its own height, so the text around the
// block moves once. "leaving" plays the same change back before the sandbox unmounts.
type Stage = "code" | "starting" | "preview" | "leaving";

export function RunnablePreview({
  payload,
  theme,
  children,
}: {
  readonly payload: IsolatedPreviewPayload;
  readonly theme: MobileMarkdownTheme;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const { reduced, enter } = useMobileMotion();
  const [stage, setStage] = useState<Stage>("code");
  const [codeHeight, setCodeHeight] = useState(0);
  const [previewHeight, setPreviewHeight] = useState(0);
  const blockRef = useRef<ViewInstance>(null);
  const holdListEnd = use(HoldListEndContext);
  const settled = enter + 50;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- unmounts the sandbox once the code has covered it
  useEffect(() => {
    if (stage !== "leaving") return;
    const timer = setTimeout(() => setStage("code"), settled);
    return () => clearTimeout(timer);
  }, [stage, settled]);

  const resize = (next: Stage) => {
    if (!reduced) holdListEnd(blockRef.current, settled);
    setStage(next);
  };

  // Only compile the source shown to the reader, never a supplied binary or compiled bundle.
  const { entry, files, mode, revision, title, height } = payload;
  const previewShown = stage === "preview";
  const on = previewShown || stage === "starting";
  return (
    <View ref={blockRef} collapsable={false}>
      <Animated.View
        collapsable={false}
        style={
          stage === "code"
            ? undefined
            : {
                height: (previewShown && previewHeight) || codeHeight,
                overflow: "hidden",
                transitionProperty: "height",
                transitionDuration: reduced ? 0 : enter,
                transitionTimingFunction: MOBILE_TRANSITION.move,
              }
        }
      >
        {stage === "code" ? null : (
          <View
            pointerEvents={previewShown ? "auto" : "none"}
            aria-hidden={!previewShown}
            onLayout={(event) => setPreviewHeight(event.nativeEvent.layout.height)}
            className="absolute inset-x-0 top-0"
          >
            <IsolatedBrowserPreview
              config={PREVIEW_CONFIG}
              payload={{
                entry,
                files,
                mode,
                revision,
                ...(title && { title }),
                ...(height && { height }),
              }}
              theme={theme}
              isFinalized
              hideHeader
              onReady={() => {
                if (stage === "starting") resize("preview");
              }}
            />
          </View>
        )}
        <Animated.View
          needsOffscreenAlphaCompositing
          pointerEvents={previewShown ? "none" : "auto"}
          aria-hidden={previewShown}
          // It fades over the preview. A web view that is itself clear may not draw its page.
          className="bg-screen"
          onLayout={
            stage === "code" ? (event) => setCodeHeight(event.nativeEvent.layout.height) : undefined
          }
          style={{
            opacity: previewShown ? 0 : 1,
            transitionProperty: "opacity",
            transitionDuration: previewShown ? MOBILE_MOTION.swap : GROUND_IN,
            transitionDelay: previewShown ? GROUND_WAIT : 0,
            transitionTimingFunction: MOBILE_TRANSITION.enter,
          }}
        >
          <Animated.View needsOffscreenAlphaCompositing style={swapStyle(!previewShown)}>
            {children}
          </Animated.View>
        </Animated.View>
      </Animated.View>
      <Pressable
        accessibilityRole="button"
        accessibilityHint={on ? undefined : gt`Runs in a sandbox without network access.`}
        accessibilityState={{ busy: stage === "starting" }}
        className="min-h-11 justify-center self-start active:opacity-60"
        onPress={() =>
          previewShown ? resize("leaving") : setStage(stage === "starting" ? "code" : "starting")
        }
      >
        <View className="flex-row items-center gap-1.5">
          <MotionSwap
            blend
            value={previewShown ? "preview" : stage === "starting" ? "starting" : "code"}
          >
            {(shown) =>
              shown === "starting" ? (
                <AppActivityIndicator size={14} colorClassName="accent-primary-text" />
              ) : (
                <SymbolView
                  name={
                    shown === "preview" ? "chevron.left.forwardslash.chevron.right" : "play.fill"
                  }
                  size={14}
                  tintColorClassName={
                    shown === "preview" ? "accent-foreground-muted" : "accent-primary-text"
                  }
                  type="monochrome"
                />
              )
            }
          </MotionSwap>
          <MotionSwap value={previewShown ? "preview" : "code"}>
            {(shown) => (
              <Text
                className={
                  shown === "preview"
                    ? "font-t3-medium text-sm text-foreground-muted"
                    : "font-t3-medium text-sm text-primary-text"
                }
              >
                {shown === "preview" ? gt`Show code` : gt`Run preview`}
              </Text>
            )}
          </MotionSwap>
        </View>
      </Pressable>
    </View>
  );
}
