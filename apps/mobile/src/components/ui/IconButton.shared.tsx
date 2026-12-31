import type { IconButtonProps } from "./IconButton.types";
import { cn } from "../../lib/cn";

import { SymbolView } from "./AppSymbol";
import { PressScale } from "./PressScale";

const VARIANT_CLASS_NAMES = {
  standard: ["", "accent-foreground"],
  primary: ["rounded-full bg-primary", "accent-primary-foreground"],
  danger: ["rounded-full bg-danger", "accent-danger-foreground"],
  tonal: ["rounded-full bg-secondary", "accent-secondary-foreground"],
} as const;

export function IconButton(props: IconButtonProps) {
  const variant = props.variant ?? "standard";
  const [containerClassName, iconTintClassName] = VARIANT_CLASS_NAMES[variant];
  const icon =
    props.icon === "ellipsis" ? ({ ios: "ellipsis", android: "more_vert" } as const) : props.icon;
  return (
    <PressScale
      onPress={props.onPress}
      disabled={props.disabled}
      accessibilityLabel={props.accessibilityLabel}
      accessibilityRole="button"
      accessibilityState={{ disabled: Boolean(props.disabled), selected: props.selected }}
      className={cn(
        "size-12 items-center justify-center rounded-full",
        props.disabled && variant !== "standard" ? "bg-subtle-strong" : containerClassName,
      )}
      contentClassName="size-full items-center justify-center rounded-full"
    >
      <SymbolView
        name={icon}
        size={24 * (props.iconScale ?? 1)}
        tintColorClassName={
          props.disabled
            ? "accent-icon-subtle"
            : variant === "standard"
              ? (props.tintColorClassName ?? iconTintClassName)
              : iconTintClassName
        }
      />
    </PressScale>
  );
}
