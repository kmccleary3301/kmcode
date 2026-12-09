import { lazy, Suspense, useEffect } from "react";

import { trackRequiredChunkLoad } from "../lib/chunkReloadGuard";
import { finishCustomSnooze, useCustomSnoozeRequest } from "./customSnoozeDialogStore";

const LazyCustomSnoozeDialog = lazy(() =>
  trackRequiredChunkLoad(() =>
    import("./CustomSnoozeDialog").then((module) => ({ default: module.CustomSnoozeDialog })),
  ),
);

export function CustomSnoozeDialogHost() {
  const request = useCustomSnoozeRequest((state) => state.request);
  useEffect(() => () => finishCustomSnooze(null), []);
  if (!request) return null;
  return (
    <Suspense fallback={null}>
      <LazyCustomSnoozeDialog />
    </Suspense>
  );
}
