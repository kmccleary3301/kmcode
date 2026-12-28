import { useCallback } from "react";
import { View, type ViewInstance } from "react-native";

import { registerPresentationSource } from "../../lib/presentationSources";
import type { PresentationSourceProps } from "./NativePresentation";

export function PresentationSource({ identifier, ...props }: PresentationSourceProps) {
  const register = useCallback(
    (view: ViewInstance | null) =>
      view ? registerPresentationSource(identifier, view) : undefined,
    [identifier],
  );
  return <View {...props} ref={register} collapsable={false} />;
}
