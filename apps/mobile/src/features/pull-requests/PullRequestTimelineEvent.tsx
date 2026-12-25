import IconGitCommit from "@tabler/icons-react-native/IconGitCommit";
import type { ReactNode } from "react";
import { View } from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { PullRequestEntryRow } from "./PullRequestEntryRow";

/** One entry on the activity rail of a pull request or an issue. */
export function TimelineEvent(props: {
  icon: AppSymbolName | "commit";
  tone?: "success" | "danger";
  /** Sits between bare rows, such as commits, without the gap a card needs. */
  compact?: boolean;
  children: ReactNode;
}) {
  const { themeVariables: colors } = useAppearancePreferences();
  return (
    <PullRequestEntryRow
      leading={
        <>
          <View className="absolute top-0 bottom-0 w-px bg-border-subtle" />
          {/* Level with the avatar in the card or row beside it. */}
          <View
            className="items-center justify-center rounded-full bg-screen"
            style={{ width: 20, height: 20, marginTop: 11 }}
          >
            {props.icon === "commit" ? (
              <View style={{ transform: [{ rotate: "90deg" }] }}>
                <IconGitCommit
                  size={16}
                  color={colors["--color-foreground-muted"] ?? "#838383"}
                  strokeWidth={1.8}
                />
              </View>
            ) : (
              <SymbolView
                name={props.icon}
                size={14}
                tintColorClassName={
                  props.tone === "success"
                    ? "accent-success"
                    : props.tone === "danger"
                      ? "accent-danger-foreground"
                      : "accent-icon-muted"
                }
              />
            )}
          </View>
        </>
      }
    >
      <View className={props.compact ? undefined : "gap-2 pb-4"}>{props.children}</View>
    </PullRequestEntryRow>
  );
}
