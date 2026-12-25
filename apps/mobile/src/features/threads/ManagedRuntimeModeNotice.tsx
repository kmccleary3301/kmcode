import { managedRuntimeModeDenial } from "@t3tools/client-runtime/contract-labels";
import {
  clampManagedRuntimeMode,
  type ManagedPolicySummary,
} from "@t3tools/contracts/managedPolicy";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { useGT, useMessages } from "gt-react-native";
import Animated from "react-native-reanimated";

import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { RaisedSurface } from "../../components/ui/RaisedSurface";
import { FADE_IN, PANEL_EXITING } from "../../components/ui/Motion";
import {
  updateComposerDraftSettings,
  useComposerDraftSettings,
} from "../../state/use-composer-drafts";
import { runtimeModeChoicesForSupportedModes } from "./thread-settings-options";

/**
 * Shown while a thread's mode is above its environment's managed ceiling, where the server
 * refuses every turn. Switching sets the draft's mode, which the next send applies first.
 */
export function ManagedRuntimeModeNotice(props: {
  readonly threadKey: string;
  readonly threadRuntimeMode: RuntimeMode;
  readonly supportedRuntimeModes: ReadonlyArray<RuntimeMode> | undefined;
  readonly policy: ManagedPolicySummary | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const draftSettings = useComposerDraftSettings(props.threadKey);
  const runtimeMode = draftSettings.runtimeMode ?? props.threadRuntimeMode;
  const denial = managedRuntimeModeDenial(props.policy, runtimeMode, messages);
  if (denial === undefined) return null;
  const choices = runtimeModeChoicesForSupportedModes(props.supportedRuntimeModes);
  const target = clampManagedRuntimeMode(
    props.policy,
    runtimeMode,
    choices.map((choice) => choice.mode),
  );
  const targetLabel = choices.find((choice) => choice.mode === target)?.label;
  return (
    <Animated.View entering={FADE_IN} exiting={PANEL_EXITING}>
      <RaisedSurface floating className="mx-4 mb-3 gap-2 p-4">
        <AppText textRole="footnote" className="text-foreground">
          {gt`${{ denial }} Switch this thread's mode to continue.`}
        </AppText>
        {target === undefined || targetLabel === undefined ? null : (
          <Button
            label={gt`Switch to ${{ mode: messages(targetLabel) }}`}
            onPress={() => updateComposerDraftSettings(props.threadKey, { runtimeMode: target })}
          />
        )}
      </RaisedSurface>
    </Animated.View>
  );
}
