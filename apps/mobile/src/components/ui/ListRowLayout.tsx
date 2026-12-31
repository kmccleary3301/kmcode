import type { ReactNode } from "react";
import { Platform, useWindowDimensions, View } from "react-native";

import { cn } from "../../lib/cn";
import { AppText } from "./AppText";
import { SymbolView, type AppSymbolName } from "./AppSymbol";
import { useMobilePresentation } from "../../features/settings/appearance/AppearancePreferencesProvider";

export interface ListRowContentProps {
  readonly icon?: AppSymbolName;
  /** Drawn in the icon column for marks a single symbol can't express. */
  readonly leading?: ReactNode;
  readonly label: string;
  readonly description?: string;
  /** Why the row's last action failed, in the failure color. */
  readonly problem?: string | undefined;
  readonly detail?: string;
  /** Rich secondary content under the description, such as scores with emphasized values. */
  readonly meta?: ReactNode;
  readonly disabled?: boolean;
  /** Keeps what is under the label to one line, for a row that shows all of it when tapped. */
  readonly oneLine?: boolean;
}

/** The hairline above a grouped row. It starts where the row's content starts. */
export function RowSeparator() {
  return (
    <View
      pointerEvents="none"
      className="absolute left-4 right-0 top-0 z-10 h-hairline bg-border-subtle"
    />
  );
}

export function ListRowLayout({
  icon,
  leading,
  label,
  description,
  problem,
  detail,
  meta,
  disabled,
  oneLine,
  accessory,
  tone = "default",
}: ListRowContentProps & { readonly accessory?: ReactNode; readonly tone?: "default" | "danger" }) {
  const { fontScale, width } = useWindowDimensions();
  const { rowPadding } = useMobilePresentation();
  const stackDetail = fontScale >= (width < 400 ? 1.3 : 1.5);
  return (
    <View
      className={cn(
        "min-h-14 flex-row items-center gap-3 px-4 py-3",
        (description || problem) && "min-h-18",
        disabled && "opacity-45",
      )}
      style={{ paddingVertical: rowPadding }}
    >
      {icon ? (
        <View className="size-6 items-center justify-center">
          <SymbolView
            name={icon}
            size={Platform.OS === "android" ? 24 : 22}
            tintColorClassName={tone === "danger" ? "accent-danger-foreground" : "accent-icon"}
            type="monochrome"
            weight="regular"
          />
        </View>
      ) : leading ? (
        <View className="min-w-6 items-center justify-center">{leading}</View>
      ) : null}
      <View className="min-w-0 flex-1 gap-1">
        <AppText
          textRole="body"
          className={tone === "danger" ? "text-danger-foreground" : "text-foreground"}
          numberOfLines={2}
        >
          {label}
        </AppText>
        {description ? (
          <AppText
            textRole="footnote"
            className="text-foreground-muted"
            numberOfLines={oneLine ? 1 : undefined}
          >
            {description}
          </AppText>
        ) : null}
        {problem ? (
          <AppText
            textRole="footnote"
            className="text-danger-foreground"
            numberOfLines={oneLine ? 1 : undefined}
          >
            {problem}
          </AppText>
        ) : null}
        {meta}
        {detail && stackDetail ? (
          <AppText textRole="footnote" className="text-foreground-muted">
            {detail}
          </AppText>
        ) : null}
      </View>
      {detail && !stackDetail ? (
        <AppText
          textRole="footnote"
          className="max-w-[46%] shrink text-right text-foreground-muted"
          numberOfLines={oneLine ? 1 : 2}
          ellipsizeMode={oneLine ? "middle" : "tail"}
        >
          {detail}
        </AppText>
      ) : null}
      {accessory}
    </View>
  );
}
