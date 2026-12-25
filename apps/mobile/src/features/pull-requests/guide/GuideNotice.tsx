import { Button } from "../../../components/ui/Button";
import { T, useGT, useMessages, Var } from "gt-react-native";
import { View } from "react-native";
import Animated from "react-native-reanimated";
import { AppText as Text } from "../../../components/ui/AppText";
import { RaisedSurface } from "../../../components/ui/RaisedSurface";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { useDisclosureLayout } from "../../../components/ui/ListMotion";
import { FADE_IN, FADE_OUT } from "../../../components/ui/Motion";
import { guideNoticeState } from "./reviewGuideState";
import type { useReviewGuide } from "./useReviewGuide";

export function GuideNotice({ state }: { readonly state: ReturnType<typeof useReviewGuide> }) {
  const layout = useDisclosureLayout();
  const gt = useGT();
  const messages = useMessages();
  const notice = guideNoticeState(state, messages);
  if (notice.kind === "ready") return null;
  const compact = state.data?.guide != null;
  const failed = notice.kind === "failed" || notice.kind === "unavailable";
  const busy = notice.kind === "loading" || notice.kind === "writing";
  return (
    <Animated.View
      layout={layout}
      entering={compact ? FADE_IN : undefined}
      exiting={FADE_OUT}
      className={compact ? "mb-5" : undefined}
      accessibilityLiveRegion="polite"
      accessibilityState={{ busy }}
    >
      <RaisedSurface className={compact ? "p-4" : "p-5"}>
        <View className="flex-row items-center gap-3">
          <SymbolView
            name={failed ? "exclamationmark.circle" : busy ? "clock" : "list.number"}
            size={19}
            tintColorClassName={failed ? "accent-danger-foreground" : "accent-icon-muted"}
          />
          <Text className="text-base font-t3-medium">
            {compact ? notice.title : gt`Review guide`}
          </Text>
        </View>
        <View style={compact ? undefined : { minHeight: 100 }} className="pt-3 pb-4">
          <Text className="text-sm text-foreground-muted">{notice.description}</Text>
        </View>
        <View className="min-h-12 flex-row flex-wrap items-center justify-between gap-3">
          {state.canWrite || busy || notice.kind === "unavailable" ? (
            <Button
              label={notice.action}
              tone={compact ? "secondary" : "contrast"}
              disabled={busy}
              onPress={() => (notice.kind === "unavailable" ? state.refresh() : void state.write())}
              loading={busy}
            />
          ) : (
            <Text className="text-xs text-foreground-muted">
              {notice.kind === "failed"
                ? gt`Reconnect or ask someone with write access to retry.`
                : gt`Writing a guide requires a connection and write access.`}
            </Text>
          )}
          {notice.kind === "writing" && state.data?.run?._tag === "Running" ? (
            <Text className="shrink text-xs text-foreground-muted">
              <T>
                Started{" "}
                <Var>
                  {new Date(state.data.run.startedAt).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </Var>
              </T>
            </Text>
          ) : null}
        </View>
      </RaisedSurface>
    </Animated.View>
  );
}
