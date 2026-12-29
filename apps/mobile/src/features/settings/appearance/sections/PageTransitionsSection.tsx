import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT } from "gt-react-native";
import { useRef, useState } from "react";
import { View } from "react-native";
import { AppText } from "../../../../components/ui/AppText";
import { Button } from "../../../../components/ui/Button";
import { ListChoiceRow } from "../../../../components/ui/ListChoiceRow";
import { FadePane } from "../../../../components/ui/Motion";
import { useReduceMotionEnabled } from "../../../../lib/appState";
import { saveMobilePreferences } from "../../../../state/preferences";
import { useAtomCommand } from "../../../../state/use-atom-command";
import type { PageTransitions } from "../../../layout/workspace/page-transitions";
import { SettingsSection } from "../../components/SettingsSection";
import { useAppearancePreferences } from "../AppearancePreferencesProvider";

export function PageTransitionsSection() {
  const gt = useGT();
  const { isReady, motion, pageTransitions } = useAppearancePreferences();
  const reduced = useReduceMotionEnabled();
  const save = useAtomCommand(saveMobilePreferences);
  const revision = useRef(0);
  const [failed, setFailed] = useState(false);
  const select = async (value: PageTransitions) => {
    if (value === pageTransitions && !failed) return;
    const request = ++revision.current;
    setFailed(false);
    const result = await save({ pageTransitions: value });
    if (request === revision.current) setFailed(AsyncResult.isFailure(result));
  };
  const smooth = gt`Smooth slides pages and sheets into place. Shortcuts are always instant.`;
  return (
    <SettingsSection
      title={gt`Page transitions`}
      longestFooter={smooth}
      problem={failed ? gt`Couldn’t save page transitions. Try again.` : undefined}
      footer={
        reduced
          ? gt`Reduced motion is on.`
          : motion === "immediate"
            ? gt`Motion is set to Immediate.`
            : pageTransitions === "instant"
              ? gt`Pages and sheets switch at once.`
              : smooth
      }
    >
      <View accessibilityRole="radiogroup">
        <ListChoiceRow
          label={gt`Smooth`}
          selected={pageTransitions === "smooth"}
          disabled={!isReady}
          onPress={() => void select("smooth")}
        />
        <ListChoiceRow
          label={gt`Instant`}
          selected={pageTransitions === "instant"}
          disabled={!isReady}
          onPress={() => void select("instant")}
          separated
        />
      </View>
      <PagePreview />
    </SettingsSection>
  );
}

function PagePreview() {
  const gt = useGT();
  const [second, setSecond] = useState(false);
  return (
    <View className="items-center gap-2 px-4 pb-4 pt-2">
      <View
        aria-hidden
        pointerEvents="none"
        className="w-full flex-row overflow-hidden rounded-xl border border-border-subtle bg-screen"
        style={{ maxWidth: 240, height: 104 }}
      >
        <View className="w-2/5 justify-center gap-1 bg-header px-1.5">
          {[gt`Text`, gt`Code`].map((label, index) => (
            <View
              key={label}
              className={
                index === Number(second) ? "rounded-lg bg-primary/15 px-2 py-1.5" : "px-2 py-1.5"
              }
            >
              <AppText numberOfLines={1} className="text-xs font-t3-medium text-foreground">
                {label}
              </AppText>
            </View>
          ))}
        </View>
        <View className="flex-1 gap-3 p-4">
          <View className="h-2 w-1/2 rounded-full bg-foreground-secondary" />
          <View className="flex-1">
            {[
              [100, 82, 53],
              [65, 100, 80],
            ].map((widths, index) => (
              <FadePane
                key={widths.join()}
                active={index === Number(second)}
                initial={index === 0}
                preview
                className="gap-2 bg-screen"
              >
                {widths.map((width) => (
                  <View
                    key={width}
                    className="h-1.5 rounded-full bg-foreground-muted/40"
                    style={{ width: `${width}%` }}
                  />
                ))}
              </FadePane>
            ))}
          </View>
        </View>
      </View>
      <View>
        <Button size="compact" label={gt`Preview`} onPress={() => setSecond((value) => !value)} />
      </View>
    </View>
  );
}
