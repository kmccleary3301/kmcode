import { useGT } from "gt-react-native";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import Animated, { LayoutAnimationConfig } from "react-native-reanimated";
import { Toast } from "../../components/ui/Toast";
import { useBarInset } from "../../components/ui/useBarInset";
import { FADE_IN, FADE_OUT } from "../../components/ui/Motion";
import type { GitActionProgress } from "../../state/use-vcs-action-state";

export function GitActionProgressOverlay(props: {
  readonly progress: GitActionProgress;
  readonly onDismiss: () => void;
  readonly onOpenPullRequest?: (url: string) => Promise<boolean>;
}) {
  const gt = useGT();
  const { progress, onDismiss } = props;
  const openPullRequest = props.onOpenPullRequest;
  const top = useBarInset() + 8;
  const handlePress = () => {
    if (progress.prUrl) {
      void (openPullRequest
        ? openPullRequest(progress.prUrl)
        : tryOpenExternalUrl(progress.prUrl, "pull-request"));
      return;
    }
  };

  return (
    <LayoutAnimationConfig skipEntering>
      {progress.phase === "idle" ? null : (
        <Animated.View
          entering={FADE_IN}
          exiting={FADE_OUT}
          className="absolute inset-x-3 z-[100]"
          style={{ top }}
          pointerEvents="box-none"
          onAccessibilityEscape={onDismiss}
        >
          <Toast
            singleLine
            message={progress.label ?? gt`Source control`}
            description={progress.description ?? undefined}
            tone={
              progress.phase === "error"
                ? "danger"
                : progress.phase === "success"
                  ? "success"
                  : "default"
            }
            busy={progress.phase === "running"}
            action={
              progress.prUrl
                ? {
                    label: gt({ context: "verb, opens the pull request" })`View`,
                    onPress: handlePress,
                  }
                : undefined
            }
          />
        </Animated.View>
      )}
    </LayoutAnimationConfig>
  );
}
