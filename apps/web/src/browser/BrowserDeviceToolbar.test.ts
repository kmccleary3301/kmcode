import type { PreviewViewportSetting } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  commitViewportAndAspectRatio,
  lockedViewportAspectRatio,
} from "./browserDeviceToolbarState";

describe("commitViewportAndAspectRatio", () => {
  it("commits the aspect ratio only after the viewport succeeds", async () => {
    let resolveChange: (() => void) | undefined;
    const onChange = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveChange = resolve;
        }),
    );
    const onAspectRatioChange = vi.fn();
    const setting: PreviewViewportSetting = { _tag: "freeform", width: 900, height: 600 };

    const commit = commitViewportAndAspectRatio(setting, 1.5, onChange, onAspectRatioChange);
    expect(onAspectRatioChange).not.toHaveBeenCalled();

    resolveChange?.();
    await commit;
    expect(onAspectRatioChange).toHaveBeenCalledWith(1.5);
  });

  it("keeps the previous aspect ratio when the viewport commit fails", async () => {
    const onAspectRatioChange = vi.fn();
    await expect(
      commitViewportAndAspectRatio(
        { _tag: "fill" },
        null,
        async () => Promise.reject(new Error("resize failed")),
        onAspectRatioChange,
      ),
    ).rejects.toThrow("resize failed");
    expect(onAspectRatioChange).not.toHaveBeenCalled();
  });
});

describe("lockedViewportAspectRatio", () => {
  it("preserves the original locked ratio across rounded viewport sizes", () => {
    const ratio = 16 / 9;
    expect(lockedViewportAspectRatio(ratio, { _tag: "freeform", width: 1000, height: 563 })).toBe(
      ratio,
    );
    expect(lockedViewportAspectRatio(ratio, { _tag: "freeform", width: 800, height: 600 })).toBe(
      800 / 600,
    );
    expect(lockedViewportAspectRatio(ratio, { _tag: "fill" })).toBeNull();
    expect(
      lockedViewportAspectRatio(null, { _tag: "freeform", width: 800, height: 600 }),
    ).toBeNull();
  });
});
