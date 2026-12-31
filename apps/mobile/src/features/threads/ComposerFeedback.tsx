import { Button } from "../../components/ui/Button";
import {
  codexFeedbackNotice,
  type CodexFeedbackSubmission,
} from "@t3tools/client-runtime/state/threads";
import { useGT, useMessages } from "gt-react-native";
import { View } from "react-native";
import Animated from "react-native-reanimated";

import { AppText as Text } from "../../components/ui/AppText";
import { RaisedSurface } from "../../components/ui/RaisedSurface";
import { SymbolView } from "../../components/ui/AppSymbol";
import { PressScale } from "../../components/ui/PressScale";
import { FADE_IN, PANEL_EXITING } from "../../components/ui/Motion";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";

export function ComposerFeedback({
  submission,
  onDismiss,
}: {
  readonly submission: CodexFeedbackSubmission;
  readonly onDismiss: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const notice = codexFeedbackNotice(submission, m);
  if (!notice) return null;
  return (
    <Animated.View entering={FADE_IN} exiting={PANEL_EXITING} className="px-4 pb-3">
      <RaisedSurface floating className="gap-2 p-4">
        <View className="flex-row items-center gap-3">
          <Text accessibilityLiveRegion="polite" className="min-w-0 flex-1 text-sm text-foreground">
            {notice.title}
          </Text>
          {submission.status !== "uploading" ? (
            <PressScale
              accessibilityLabel={gt`Dismiss feedback notice`}
              accessibilityRole="button"
              className="size-12 items-center justify-center"
              contentClassName="size-10 items-center justify-center rounded-full"
              onPress={onDismiss}
            >
              <SymbolView
                name="xmark"
                size={14}
                tintColorClassName="accent-icon-muted"
                type="monochrome"
              />
            </PressScale>
          ) : null}
        </View>
        {notice.description ? (
          <Text selectable className="text-xs text-foreground-muted">
            {notice.description}
          </Text>
        ) : null}
        {submission.status === "sent" ? (
          <Button
            label={gt`Copy ID`}
            tone="text"
            onPress={() =>
              copyTextWithHaptic(submission.feedbackId, { target: "Codex feedback thread ID" })
            }
          />
        ) : null}
      </RaisedSurface>
    </Animated.View>
  );
}
