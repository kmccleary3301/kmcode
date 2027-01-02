import { describe, expect, it } from "vite-plus/test";

import { formatMediaToolLabel } from "./toolActivityCopy.ts";
import { toolMedia } from "./toolMedia.ts";

describe("toolMedia", () => {
  it.each([
    ["view_image", { path: "/tmp/shot.png" }, "image", "/tmp/shot.png"],
    ["read", { path: "/tmp/shot.png:raw" }, "image", "/tmp/shot.png"],
    ["Read", { file_path: "/tmp/photo.JPG" }, "image", "/tmp/photo.JPG"],
    ["read", { path: "/tmp/clip.mp4" }, "video", "/tmp/clip.mp4"],
    ["read", { path: "/tmp/clip.mov:0-0.15" }, "video", "/tmp/clip.mov"],
    ["read", { path: "/tmp/talk.mp3" }, "audio", "/tmp/talk.mp3"],
    ["video_view", { path: "clip.mov", fps: 2 }, "video", "clip.mov"],
    ["video_view", { path: "talk.wav" }, "audio", "talk.wav"],
    ["video_view", { path: "clip.mp4", mode: "audio" }, "audio", "clip.mp4"],
    [
      "codex_apps.video_understanding.video_view",
      { source_ref: "sediment://file_1", modalities: ["frames"] },
      "video",
      undefined,
    ],
  ] as const)("%s %j is %s", (toolName, input, kind, path) => {
    expect(toolMedia(toolName, input)).toEqual({ kind, path });
  });

  it.each([
    ["read", { path: "src/video.ts" }],
    ["read", { path: "src/icon.svg" }],
    ["read", { path: "src/a.ts:10-20" }],
    ["edit", { path: "/tmp/shot.png" }],
    ["bash", { command: "open clip.mp4" }],
    ["codex_apps.video_understanding.get_metadata", { path: "clip.mp4" }],
    [undefined, { path: "/tmp/shot.png" }],
  ] as const)("%s %j is an ordinary step", (toolName, input) => {
    expect(toolMedia(toolName, input)).toBeUndefined();
  });
});

describe("formatMediaToolLabel", () => {
  it("says what the model did with the file, by its name", () => {
    expect(formatMediaToolLabel({ kind: "image", path: "/a/b/shot.png" }, false)).toBe(
      "Viewed shot.png",
    );
    expect(formatMediaToolLabel({ kind: "video", path: "clip.mp4" }, true)).toBe(
      "Watching clip.mp4",
    );
    expect(formatMediaToolLabel({ kind: "audio", path: "talk.mp3" }, false)).toBe(
      "Listened to talk.mp3",
    );
    expect(formatMediaToolLabel({ kind: "video", path: undefined }, false)).toBe("Watched a video");
  });
});
