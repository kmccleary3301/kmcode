import type { ThreadFeedEntry } from "@t3tools/client-runtime/work-log/thread-feed";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { openedMediaPreview } from "./openedMediaPreview";

const upload = (id: string, name: string, mimeType: string, ordinal: number) =>
  ({
    type: "message",
    message: {
      role: "user",
      attachments: [{ type: "file", id, name, mimeType, sizeBytes: 1 }],
      projectedItem: { item: { ordinal } },
    },
  }) as unknown as ThreadFeedEntry;

const resolve = (kind: "video" | "audio", path: string, ordinal = 10) =>
  openedMediaPreview(
    { kind, path, pending: false, ordinal },
    {
      environmentId: EnvironmentId.make("environment"),
      threadId: ThreadId.make("thread"),
      workspaceRoot: "/repo",
      feed: [
        upload("first", "clip.mp4", "video/mp4", 1),
        upload("second", "clip.mp4", "video/mp4", 5),
        upload("later", "clip.mp4", "video/mp4", 20),
      ],
    },
  );

describe("openedMediaPreview", () => {
  it("takes a bare name for the last upload before the tool ran, and never a path for one", () => {
    expect(resolve("video", "clip.mp4")?.source).toMatchObject({
      resource: { _tag: "attachment", attachmentId: "second" },
    });
    expect(resolve("video", "/host/userdata/attachments/first.mp4")?.source).toMatchObject({
      resource: { _tag: "attachment", attachmentId: "first" },
    });
    expect(resolve("video", "/other/clip.mp4")?.source).toMatchObject({
      resource: { _tag: "media-file", path: "/other/clip.mp4" },
    });
  });

  it("leaves a home folder path for the host to expand", () => {
    expect(resolve("video", "~/Movies/take 1.mp4")?.source).toMatchObject({
      resource: { _tag: "media-file", path: "~/Movies/take 1.mp4" },
      name: "take 1.mp4",
    });
  });

  it("plays the sound of a video from the video", () => {
    expect(resolve("audio", "/clips/talk.mp4")).toMatchObject({
      kind: "audio",
      source: { kind: "document", resource: { path: "/clips/talk.mp4" } },
    });
    expect(resolve("audio", "clip.mp4")).toMatchObject({
      kind: "audio",
      source: { resource: { attachmentId: "second" } },
    });
    expect(resolve("video", "/clips/talk.mp3")).toBeNull();
  });
});
