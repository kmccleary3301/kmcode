import type { ReactNode } from "react";
import { View } from "react-native";

export function PullRequestEntryRow({
  leading,
  children,
}: {
  readonly leading: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <View className="flex-row gap-2">
      <View className="relative items-center" style={{ width: 20 }}>
        {leading}
      </View>
      <View className="min-w-0 flex-1">{children}</View>
    </View>
  );
}
