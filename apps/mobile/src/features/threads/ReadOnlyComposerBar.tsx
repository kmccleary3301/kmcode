import type { ReactNode } from "react";
import { View } from "react-native";

/**
 * What stands where the composer would for a thread that takes no messages. `children` say what
 * the thread is and how it is doing, then any actions.
 */
export function ReadOnlyComposerBar(props: { readonly children: ReactNode }) {
  return (
    // Keep the pill radius fixed so large text does not grow the curve into the controls.
    <View className="min-h-12 flex-row items-center gap-3 rounded-[31px] android:rounded-[33px] bg-raised py-2 pe-2 ps-4 shadow-lg shadow-adaptive-black-a10-a20">
      {props.children}
    </View>
  );
}
