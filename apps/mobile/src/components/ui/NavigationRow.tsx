import type { ComponentProps, ReactNode } from "react";
import { View } from "react-native";
import { cn } from "../../lib/cn";
import { AppText } from "./AppText";
import { RowPressable } from "./RowPressable";
import { SymbolView } from "./AppSymbol";
import { useAndroidControlSizing } from "./useAndroidControlSizing";

export function NavigationRow({
  title,
  titleClassName,
  subtitle,
  subtitleNumberOfLines,
  subtitleEllipsizeMode,
  leading,
  trailing,
  className,
  ...props
}: Omit<ComponentProps<typeof RowPressable>, "children"> & {
  readonly title: string;
  readonly titleClassName?: string;
  readonly subtitle?: string | null;
  readonly subtitleNumberOfLines?: ComponentProps<typeof AppText>["numberOfLines"];
  readonly subtitleEllipsizeMode?: ComponentProps<typeof AppText>["ellipsizeMode"];
  readonly leading?: ReactNode;
  readonly trailing?: ReactNode;
}) {
  const { smallIconSize } = useAndroidControlSizing();
  return (
    <RowPressable
      accessibilityRole="button"
      accessibilityLabel={[title, subtitle].filter(Boolean).join(", ")}

      {...props}
      className={cn(
        "flex-row items-center gap-4 overflow-hidden bg-card px-4 py-3",
        subtitle ? "min-h-18" : "min-h-14",
        props.disabled && "opacity-45",
        className,
      )}
    >
      {leading ? <View className="size-6 items-center justify-center">{leading}</View> : null}
      <View className="min-w-0 flex-1 gap-1">
        <AppText className={cn("text-base text-foreground", titleClassName)} numberOfLines={2}>
          {title}
        </AppText>
        {subtitle ? (
          <AppText
            className="text-sm text-foreground-muted"
            ellipsizeMode={subtitleEllipsizeMode}
            numberOfLines={subtitleNumberOfLines ?? 2}
          >
            {subtitle}
          </AppText>
        ) : null}
      </View>
      {trailing !== undefined ? (
        trailing
      ) : !props.disabled ? (
        <SymbolView name="chevron.right" size={smallIconSize} tintColorClassName="accent-chevron" />
      ) : null}
    </RowPressable>
  );
}
