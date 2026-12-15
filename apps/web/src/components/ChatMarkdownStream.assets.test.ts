import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { resolveMarkdownMediaPreview } from "./chat/ExpandedImagePreview";

it("opens host media through server authorization before the client grant loads", async () => {
  const environmentId = EnvironmentId.make("media-environment");
  const threadId = ThreadId.make("media-thread");
  const createAssetUrl = vi.fn(async () =>
    AsyncResult.success({ relativeUrl: "/api/assets/image.png", expiresAt: 1 }),
  );
  const preview = await resolveMarkdownMediaPreview({
    source: "/tmp/image.png",
    resolvedFilePath: "/tmp/image.png",
    cwd: "/repo",
    threadRef: { environmentId, threadId },
    httpBaseUrl: "https://host.test",
    createAssetUrl,
  });

  expect(createAssetUrl).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: {
      resource: {
        _tag: "media-file",
        threadId,
        path: "/tmp/image.png",
      },
    },
  });
  expect(preview?.images[0]?.src).toBe("https://host.test/api/assets/image.png");
});
