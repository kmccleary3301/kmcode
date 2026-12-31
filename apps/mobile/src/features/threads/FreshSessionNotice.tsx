import { useGT } from "gt-react-native";
import Animated from "react-native-reanimated";

import { Notice } from "../../components/ui/Notice";
import { FADE_IN, PANEL_EXITING } from "../../components/ui/Motion";
import { setFreshSessionPending, useComposerDraftSettings } from "../../state/use-composer-drafts";

/** Shown while `/clear` is armed; dismissing it keeps the current session. */
export function FreshSessionNotice(props: { readonly threadKey: string }) {
  const gt = useGT();
  if (useComposerDraftSettings(props.threadKey).freshContext !== true) return null;
  return (
    <Animated.View entering={FADE_IN} exiting={PANEL_EXITING} className="px-4 pb-3">
      <Notice
        message={gt`Your next message starts a fresh session. The agent won't see earlier messages in this thread.`}
        icon="arrow.clockwise"
        floating
        onDismiss={() => setFreshSessionPending(props.threadKey, false)}
        dismissLabel={gt`Keep the current session`}
      />
    </Animated.View>
  );
}
