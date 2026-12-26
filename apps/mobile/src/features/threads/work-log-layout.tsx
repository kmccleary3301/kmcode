import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import type { ComponentProps, ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { RowPressable } from "../../components/ui/RowPressable";
import { THREAD_WORK_ROW_MIN_HEIGHT, type deriveThreadWorkLogSizing } from "../../lib/layout";

export function WorkLogBlock({
  children,
  layout = "standalone",
  continues = false,
}: {
  children: ReactNode;
  layout?: "standalone" | "group-header";
  continues?: boolean | undefined;
}) {
  return (
    <View className={continues || layout === "group-header" ? "-mx-1 px-1" : "-mx-1 mb-1 px-1"}>
      {children}
    </View>
  );
}

const RAIL_ICON_CLEARANCE = 13;

/** Joins a row's icon to its neighbours'. It stops short of the icon, so the glyph stays clean. */
export function WorkLogRail(props: {
  readonly rowHeight: number;
  readonly above: boolean;
  readonly below: boolean;
}) {
  const center = props.rowHeight / 2;
  return (
    <>
      {props.above ? (
        <View
          pointerEvents="none"
          className="absolute top-0 bg-separator"
          style={[styles.rail, { height: center - RAIL_ICON_CLEARANCE }]}
        />
      ) : null}
      {props.below ? (
        <View
          pointerEvents="none"
          className="absolute bottom-0 bg-separator"
          style={[styles.rail, { top: center + RAIL_ICON_CLEARANCE }]}
        />
      ) : null}
    </>
  );
}

export function WorkLogIconSlot({ children }: { children: ReactNode }) {
  return <View className="relative h-6 w-6 shrink-0 items-center justify-center">{children}</View>;
}

export function WorkLogPressable({
  children,
  rowSizing,
  density = "balanced",
  trailing,
  ...props
}: Omit<ComponentProps<typeof Pressable>, "children" | "className" | "style" | "hitSlop"> & {
  children: ReactNode;
  rowSizing?: ReturnType<typeof deriveThreadWorkLogSizing>;
  density?: "compact" | "balanced" | "generous";
  trailing?: ReactNode;
}) {
  const pressable = (
    <RowPressable
      {...props}
      hitSlop={8}
      interactionClassName="bg-subtle"
      className="rounded-lg px-0.5 py-0"
    >
      <View
        className={cn(
          "flex-row items-center",
          density === "compact" ? "gap-1" : density === "generous" ? "gap-2" : "gap-1.5",
        )}
        style={{ minHeight: rowSizing?.estimatedRowHeight ?? THREAD_WORK_ROW_MIN_HEIGHT }}
      >
        {children}
      </View>
    </RowPressable>
  );
  return trailing ? (
    <View className="flex-row items-center gap-2">
      <View className="min-w-0 flex-1">{pressable}</View>
      {trailing}
    </View>
  ) : (
    pressable
  );
}

export function WorkLogLabel({
  children,
  tone = "default",
  wrap = false,
  fill = true,
}: {
  children: ReactNode;
  tone?: "default" | "danger" | "warning";
  wrap?: boolean;
  fill?: boolean;
}) {
  return (
    <Text
      selectable={false}
      numberOfLines={wrap ? 0 : 1}
      ellipsizeMode="tail"
      className={cn(
        "min-w-0 text-sm text-foreground-muted",
        fill && "flex-1",
        tone === "danger" && "font-t3-medium text-danger-foreground",
        tone === "warning" && "font-t3-medium text-warning-foreground",
      )}
    >
      {children}
    </Text>
  );
}

const styles = StyleSheet.create({
  // The icon slot is 24 wide inside 2 of row padding.
  rail: { left: 13.5, width: 1 },
});
