import Animated, { LayoutAnimationConfig } from "react-native-reanimated";
import { FADE_IN, FADE_OUT, fadeStyle } from "./Motion";
import type { ReactNode } from "react";
import { View } from "react-native";

import { cn } from "../../lib/cn";
import { AppActivityIndicator } from "./AppActivityIndicator";
import { AppText } from "./AppText";
import { SymbolView, type AppSymbolName } from "./AppSymbol";
import { PressScale } from "./PressScale";

export interface ButtonProps {
  readonly label: string;
  readonly accessibilityLabel?: string;
  readonly icon?: AppSymbolName;
  /** A mark that is not a system symbol, such as a provider's logo; shown in place of `icon`. */
  readonly leading?: ReactNode;
  readonly onPress: () => void;
  readonly disabled?: boolean;
  readonly accessibilityHint?: string;
  readonly loading?: boolean;
  readonly tone?: "primary" | "secondary" | "danger" | "text" | "quiet" | "contrast";
  readonly fullWidth?: boolean;
  readonly size?: "default" | "compact";
}

const TONE_CLASS_NAMES = {
  contrast: ["bg-foreground", "text-screen"],
  primary: ["bg-primary", "text-primary-foreground"],
  secondary: ["bg-secondary", "text-secondary-foreground"],
  danger: ["bg-danger", "text-danger-foreground"],
  text: ["bg-transparent", "text-primary-text"],
  /** A lesser choice beside a filled one, in plain text so two accents never compete. */
  quiet: ["bg-transparent", "text-foreground-secondary"],
} as const;

export function Button(props: ButtonProps) {
  const [containerClassName, toneLabelClassName] = TONE_CLASS_NAMES[props.tone ?? "secondary"];
  const labelClassName = props.disabled ? "text-foreground-muted" : toneLabelClassName;
  const disabled = Boolean(props.disabled || props.loading);
  return (
    <PressScale
      accessibilityRole="button"
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      accessibilityHint={props.accessibilityHint}
      accessibilityState={{ disabled, busy: Boolean(props.loading) }}
      disabled={disabled}
      onPress={props.onPress}
      hitSlop={props.size === "compact" ? 4 : 2}
      className={cn(
        "self-start rounded-full",
        props.fullWidth && "w-full",
        props.disabled && props.tone !== "text" && props.tone !== "quiet"
          ? "bg-subtle-strong"
          : containerClassName,
      )}
      contentClassName={cn(
        "flex-row items-center justify-center gap-2 rounded-full px-5",
        props.size === "compact" ? "min-h-10" : "min-h-11 android:min-h-12",
        props.fullWidth && "w-full",
      )}
    >
      {props.leading ??
        (props.icon ? (
          <SymbolView
            name={props.icon}
            size={18}
            tintColorClassName={labelClassName.replace("text-", "accent-")}
          />
        ) : null)}
      <ViewLabel label={props.label} loading={Boolean(props.loading)} className={labelClassName} />
    </PressScale>
  );
}

function ViewLabel({
  label,
  loading,
  className,
}: {
  readonly label: string;
  readonly loading: boolean;
  readonly className: string;
}) {
  return (
    <LayoutAnimationConfig skipEntering>
      <View className="relative min-w-0 shrink items-center justify-center">
        <Animated.View className="min-w-0 shrink" style={fadeStyle(!loading)}>
          <AppText
            className={cn("min-w-0 shrink text-center font-t3-medium", className)}
            numberOfLines={1}
            aria-hidden={loading}
          >
            {label}
          </AppText>
        </Animated.View>
        {loading ? (
          <Animated.View
            entering={FADE_IN}
            exiting={FADE_OUT}
            pointerEvents="none"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            className="absolute inset-0 items-center justify-center"
          >
            <AppActivityIndicator
              size={18}
              colorClassName={className.replace("text-", "accent-")}
            />
          </Animated.View>
        ) : null}
      </View>
    </LayoutAnimationConfig>
  );
}
