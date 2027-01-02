import { describe, expect, it } from "vite-plus/test";

import { ThreadId, TurnItemId, type OrchestrationV2TurnItem } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { mFallback, type M } from "gt-i18n";

import {
  commandDetailRepeatsCommand,
  deriveToolVerbObject,
  explorationSubline,
  extractCommandOutputText,
  formatDiffStats,
  formatTurnFoldSummary,
  liveThoughtLine,
  resolveViewedImageAsset,
  resolveWorkEntryToolPresentation,
  summarizeToolGroup,
  toolGroupSummaryKind,
  toolItemForDisplay,
  toolVerb,
  turnItemDiffStats,
  type WorkLogPresentationEntry,
  workEntryCoalesceCategory,
  workEntryDeviceOperation,
  workEntryDisplayIndicatesToolFailure,
  workEntryIndicatesToolFailure,
  workEntryIndicatesToolSuccess,
  openedMediaNames,
  workEntriesOpenedMedia,
  workEntriesViewedImages,
  workEntryShownMedia,
  workLogEntryIsLocalCodeSearch,
} from "./presentation.js";

describe("liveThoughtLine", () => {
  it.each([
    [
      "Use **bold**, ***both***, 这是**重点**内容 and **Read**/**Write**.",
      "Use bold, both, 这是重点内容 and Read/Write.",
    ],
    ["Use foo**bar**baz now.", "Use foobarbaz now."],
    [
      "Use **API**s, (**a note**) and **npm test**(ci) now.",
      "Use APIs, (a note) and npm test(ci) now.",
    ],
    ["Check **/usr/bin/** now.", "Check /usr/bin/ now."],
    ["Check **/usr/bin** now.", "Check /usr/bin now."],
    [
      "Check **/path with spaces/** now, then **/my dir/**.",
      "Check /path with spaces/ now, then /my dir/.",
    ],
    ["**Exploring apps/web/**\n\nI need to look at the rows.", "Exploring apps/web/"],
    ["Use **multiple\nlines** now.", "Use multiple lines now."],
    ["**Inspecting the repo\n\nCheck packages/**", "Inspecting the repo Check packages/**"],
    [
      "Compare **/*.ts, packages/**/src/**/*.ts, and dist/**.",
      "Compare **/*.ts, packages/**/src/**/*.ts, and dist/**.",
    ],
    [
      "Compare **/*.ts, **/foo/**, and dist/**, then verify **bold**/path and (a+b)**2 = 4.",
      "Compare **/*.ts, **/foo/**, and dist/**, then verify bold/path and (a+b)**2 = 4.",
    ],
    ["Ignore **\\node_modules and build\\** here.", "Ignore **\\node_modules and build\\** here."],
    [
      "Compute 2**3 = 8, (a+b)**(n-1), arr[i]**2, and 2 ** 3.",
      "Compute 2**3 = 8, (a+b)**(n-1), arr[i]**2, and 2 ** 3.",
    ],
    [
      "Square (a+b)**2 and (c)**(d), then f(**opts).",
      "Square (a+b)**2 and (c)**(d), then f(**opts).",
    ],
    ["Redacted ****1234 here.", "Redacted ****1234 here."],
    ["Search `**/foo/**` and `2**3` next.", "Search **/foo/** and 2**3 next."],
    ["Check **the `**/*.ts` glob** in dist/** now.", "Check the **/*.ts glob in dist/** now."],
  ])("strips bold markers and keeps literal double asterisks in %j", (thought, expected) => {
    expect(liveThoughtLine(thought)).toBe(expected);
  });

  it.each([
    ["See [Foo](https://en.wikipedia.org/wiki/Foo_(bar)) now.", "See Foo now."],
    ["See [Foo](https://example.com/a\\)b) now.", "See Foo now."],
    ["See ![diagram](img_(1).png) and [docs](https://x.dev).", "See diagram and docs."],
  ])("keeps only the label of a markdown link in %j", (thought, expected) => {
    expect(liveThoughtLine(thought)).toBe(expected);
  });
});

function commandItem(
  fields: Partial<Extract<OrchestrationV2TurnItem, { type: "command_execution" }>> = {},
): Extract<OrchestrationV2TurnItem, { type: "command_execution" }> {
  return {
    id: TurnItemId.make("command"),
    threadId: ThreadId.make("thread"),
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "completed",
    title: null,
    startedAt: null,
    completedAt: null,
    updatedAt: DateTime.makeUnsafe("2026-09-08T00:00:00.000Z"),
    type: "command_execution",
    input: 'rg "command not found"',
    ...fields,
  };
}

describe("workEntryIndicatesToolFailure", () => {
  const base = {
    id: "w1",
    createdAt: "2026-01-01T00:00:00.000Z",
    label: "Read",
  };

  it.each([
    [{ exitCode: 2 }, true],
    [{ output: "sh: missing-command: command not found" }, true],
  ] as const)(
    "preserves command failure state after removing displayed output: %j",
    (fields, failed) => {
      const structuredPayload = commandItem(fields);
      const entry: WorkLogPresentationEntry = {
        ...base,
        tone: "tool",
        itemType: "command_execution",
        toolLifecycleStatus: "completed",
        structuredPayload,
      };
      expect(workEntryDisplayIndicatesToolFailure(entry)).toBe(failed);
      expect(JSON.stringify(toolItemForDisplay(structuredPayload))).not.toContain('"output":');
    },
  );

  it.each(["logs/app.log:12: Error: ENOENT: no such file or directory"])(
    "trusts a zero exit code over failure text in the output and command: %s",
    (output) => {
      const entry: WorkLogPresentationEntry = {
        ...base,
        tone: "tool",
        itemType: "command_execution",
        toolLifecycleStatus: "completed",
        command: 'rg -n "ENOENT|exit code" logs fixtures',
        structuredPayload: commandItem({ output, exitCode: 0, outputIndicatesFailure: true }),
      };
      expect(workEntryIndicatesToolFailure(entry)).toBe(false);
      expect(workEntryDisplayIndicatesToolFailure(entry)).toBe(false);
    },
  );
});

describe("resolveWorkEntryToolPresentation", () => {
  it("shows returned MCP errors as failures even in the live activity row", () => {
    const entry: WorkLogPresentationEntry = {
      id: "clone",
      createdAt: "2026-09-19T00:00:00.000Z",
      tone: "tool",
      label: "T3-code.t3_project_clone",
      toolLifecycleStatus: "inProgress",
      itemType: "dynamic_tool",
      toolData: { output: { isError: true } },
    };
    expect(resolveWorkEntryToolPresentation(entry)?.displayName).toBe(
      "Failed to clone a repository",
    );
    expect(workEntryDisplayIndicatesToolFailure(entry)).toBe(true);
    const childFailure = {
      ...entry,
      label: "T3-code.task_status",
      toolLifecycleStatus: "completed" as const,
      toolData: { output: { taskId: "child", status: "failed", summary: "command not found" } },
    };
    expect(workEntryDisplayIndicatesToolFailure(childFailure)).toBe(false);
  });
  it.each(["mcp__t3-code__preview_click", "T3-code.preview_click"])(
    "recognizes browser tool names across providers: %s",
    (label) => {
      expect(resolveWorkEntryToolPresentation({ label })).toEqual({
        displayName: "Clicking in the preview browser",
        icon: "browser",
      });
    },
  );
});

describe("workEntriesViewedImages", () => {
  const read = (
    id: string,
    path: string,
    toolLifecycleStatus: NonNullable<WorkLogPresentationEntry["toolLifecycleStatus"]>,
  ): WorkLogPresentationEntry => ({
    id,
    createdAt: "2026-01-01T00:00:00.000Z",
    label: "Read",
    tone: "tool",
    itemType: "dynamic_tool",
    viewedImagePath: path,
    toolLifecycleStatus,
  });

  it("loads immutable attachments for successive views of one path and keeps old paths readable", () => {
    const path = "/tmp/shot #1.png";
    const entry = (id: string): WorkLogPresentationEntry => ({
      ...read(id, path, "completed"),
      structuredPayload: dynamicToolItem({ viewedImagePath: path, viewedImageAttachmentId: id }),
    });
    const threadId = ThreadId.make("thread");
    const images = workEntriesViewedImages([
      entry("first"),
      entry("first"),
      entry("replacement"),
      read("old", path, "completed"),
    ]);
    expect(
      images.map((image) => resolveViewedImageAsset(image.path, { threadId })?.resource),
    ).toEqual([
      { _tag: "attachment", attachmentId: "first", fileName: "shot #1.png" },
      { _tag: "attachment", attachmentId: "replacement", fileName: "shot #1.png" },
      { _tag: "media-file", threadId, path },
    ]);
  });

  it("leaves a home folder path for the host to expand", () => {
    const threadId = ThreadId.make("thread");
    expect(resolveViewedImageAsset("~/shots/100%.png", { threadId })).toEqual({
      resource: { _tag: "media-file", threadId, path: "~/shots/100%.png" },
      alt: "100%.png",
      srcFragment: "",
    });
  });

  it("names a few images and counts the rest", () => {
    const names = (...files: string[]) =>
      openedMediaNames(files.map((path) => ({ kind: "image", path, pending: false })));
    expect(names("/a/1.png", "/a/2.png", "~/b/3.png", "/a/4.png")).toBe(
      "1.png, 2.png, 3.png, 4.png",
    );
    expect(names("/a/1.png", "/a/2.png", "/a/3.png", "/a/4.png", "/a/5.png")).toBeNull();
    // The same name twice says nothing about which is which.
    expect(names("/before/home.png", "/after/home.png")).toBeNull();
    expect(names("/a/native-omp-01a2a9db-a3fb-73cb-settings-light.png", "/a/2.png")).toBe(
      "native-omp-01…-light.png, 2.png",
    );
    expect(
      names(
        "/a/settings-panel-wide-light-1.png",
        "/a/settings-panel-wide-light-2.png",
        "/a/settings-panel-wide-light-3.png",
      ),
    ).toBeNull();
    expect(names(`/a/${"🎞️".repeat(40)}.png`)).toMatch(/^[^\uFFFD]+….+\.png$/u);
  });

  it("lets the picture stand for a step only where it says everything", () => {
    expect(workEntryShownMedia(read("done", "/repo/a.png", "completed"))).toBe("image");
    expect(workEntryShownMedia(read("running", "/repo/a.png", "inProgress"))).toBe("image");
    expect(workEntryShownMedia(read("failed", "/repo/a.png", "failed"))).toBeNull();
    expect(workEntryShownMedia(read("source", "/repo/a.svg", "completed"))).toBeNull();
  });

  it("counts a clip once however many parts of it were watched, and leaves out a refused one", () => {
    const watch = (
      id: string,
      path: string,
      toolLifecycleStatus: "completed" | "failed",
    ): WorkLogPresentationEntry => ({
      id,
      createdAt: "2026-01-01T00:00:00.000Z",
      label: "video_view",
      tone: "tool",
      itemType: "dynamic_tool",
      toolLifecycleStatus,
      structuredPayload: { type: "dynamic_tool", toolName: "video_view", input: { path } } as never,
    });
    const refused = watch("refused", "/outside/b.mov", "failed");
    expect(workEntryShownMedia(refused)).toBeNull();
    expect(
      workEntriesOpenedMedia([
        watch("whole", "/repo/a.mov", "completed"),
        refused,
        watch("part", "/repo/a.mov", "completed"),
      ]),
    ).toEqual([{ kind: "video", path: "/repo/a.mov", pending: false }]);
  });

  it("marks an image pending until a Read of it finishes", () => {
    expect(
      workEntriesViewedImages([
        read("done", "/repo/a.png", "completed"),
        read("running", "/repo/b.png", "inProgress"),
        read("missing", "/repo/c.png", "failed"),
        read("again", "/repo/a.png", "inProgress"),
      ]),
    ).toEqual([
      { path: "/repo/a.png", pending: false },
      { path: "/repo/b.png", pending: true },
    ]);
    expect(
      workEntriesViewedImages([
        read("running", "/repo/b.png", "inProgress"),
        read("done", "/repo/b.png", "completed"),
      ]),
    ).toEqual([{ path: "/repo/b.png", pending: false }]);
  });
});

describe("summarizeToolGroup read counts", () => {
  const read = (
    id: string,
    filePath: string,
    offset?: number,
    toolName = "Read",
    input: unknown = offset === undefined
      ? { file_path: filePath }
      : { file_path: filePath, offset },
  ): WorkLogPresentationEntry => ({
    id,
    createdAt: "2026-11-27T00:00:00.000Z",
    label: "Read",
    tone: "tool",
    itemType: "dynamic_tool",
    toolTitle: "Read",
    toolLifecycleStatus: "completed",
    structuredPayload: {
      id: TurnItemId.make(id),
      threadId: ThreadId.make("thread"),
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      status: "completed",
      title: null,
      startedAt: null,
      completedAt: null,
      updatedAt: DateTime.makeUnsafe("2026-11-27T00:00:00.000Z"),
      type: "dynamic_tool",
      toolName,
      input,
    },
  });

  it("counts a file read in several chunks once, as edits do", () => {
    expect(
      summarizeToolGroup([
        read("a1", "/repo/src/a.ts"),
        read("a2", "/repo/src/a.ts", 200),
        read("b", "/repo/src/b.ts"),
      ]).summary,
    ).toBe("Read 2 files");
  });

  it("says what the model saw, watched or heard instead of what it read", () => {
    const shot = read("i1", "/tmp/shot.png");
    const clip = read("v1", "/tmp/clip.mp4");
    const talk = read("s1", "/tmp/talk.mp3");
    expect([shot, clip, talk].map((entry) => summarizeToolGroup([entry]).summary)).toEqual([
      "Viewed shot.png",
      "Watched clip.mp4",
      "Listened to talk.mp3",
    ]);
    expect([shot, clip, talk].map((entry) => toolGroupSummaryKind([entry]))).toEqual([
      "image",
      "video",
      "audio",
    ]);
    const mixed = [shot, read("i2", "/tmp/shot2.png"), read("a1", "/repo/src/a.ts")];
    expect(summarizeToolGroup(mixed).summary).toBe("Viewed 2 images and read 1 file");
    expect(toolGroupSummaryKind(mixed)).toBe("read");
    expect(
      deriveToolVerbObject({ toolName: "video_view", args: { path: "a/clip.mp4" }, running: true }),
    ).toMatchObject({
      verb: "Watching",
      object: "a/clip.mp4",
      media: "video",
    });
  });

  it("counts a watched video as watching, not as the integration that played it", () => {
    const watched: WorkLogPresentationEntry = {
      ...read("v1", "", undefined, "codex_apps.video_understanding.video_view", {
        source_ref: "sediment://file_1",
        modalities: ["frames"],
      }),
      toolSource: { key: "video", name: "Video Understanding", kind: "integration" },
    };
    expect(summarizeToolGroup([watched]).summary).toBe("Watched a video");
  });
});

describe("summarizeToolGroup searches", () => {
  const search = (id: string, pattern: string) =>
    ({
      id,
      createdAt: "2026-11-27T00:00:00.000Z",
      label: "Grep",
      tone: "tool",
      itemType: "dynamic_tool",
      toolLifecycleStatus: "completed",
      structuredPayload: dynamicToolItem({ toolName: "grep", input: { pattern } }),
    }) satisfies WorkLogPresentationEntry;

  it("says what the only search looked for, when that is short", () => {
    const summary = (...patterns: string[]) =>
      summarizeToolGroup(patterns.map((pattern, index) => search(`${index}`, pattern))).summary;
    expect(summary("useRowHeight")).toBe("Searched for useRowHeight");
    expect(summary("useRowHeight", "rowHeight")).toBe("Searched code 2 times");
    expect(summary("a".repeat(41))).toBe("Searched code");
    expect(summary("")).toBe("Searched code");
  });
});

describe("summarizeToolGroup follow-on clauses", () => {
  const entry = (id: string, itemType: "command_execution" | "file_search", title: string) =>
    ({
      id,
      createdAt: "2026-11-27T00:00:00.000Z",
      label: title,
      tone: "tool",
      itemType,
      toolTitle: title,
      toolLifecycleStatus: "completed",
    }) satisfies WorkLogPresentationEntry;
  const german: Record<string, string> = {
    "Ran 1 command": "1 Befehl ausgeführt",
    "Searched code": "Code durchsucht",
  };
  const resolve: M = (message, options) => {
    const english = mFallback(message, options);
    return (german[String(english)] ?? english) as typeof english;
  };
  const entries = [
    entry("cmd", "command_execution", "ls"),
    entry("find", "file_search", "Searched files"),
  ];

  it("keeps German nouns capitalized after the first clause", () => {
    expect(summarizeToolGroup(entries, resolve, "de-DE").summary).toBe(
      "1 Befehl ausgeführt and Code durchsucht",
    );
    expect(summarizeToolGroup(entries, resolve).summary).toBe(
      "1 Befehl ausgeführt and code durchsucht",
    );
  });
});

function fileChangeItem(
  fields: Partial<Extract<OrchestrationV2TurnItem, { type: "file_change" }>> = {},
): Extract<OrchestrationV2TurnItem, { type: "file_change" }> {
  return {
    id: TurnItemId.make("file-change"),
    threadId: ThreadId.make("thread"),
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "completed",
    title: null,
    startedAt: null,
    completedAt: null,
    updatedAt: DateTime.makeUnsafe("2026-12-01T00:00:00.000Z"),
    type: "file_change",
    fileName: "src/example.ts",
    newStr: "updated",
    ...fields,
  };
}

function dynamicToolItem(
  fields: Partial<Extract<OrchestrationV2TurnItem, { type: "dynamic_tool" }>> = {},
): Extract<OrchestrationV2TurnItem, { type: "dynamic_tool" }> {
  return {
    id: TurnItemId.make("dynamic-tool"),
    threadId: ThreadId.make("thread"),
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "completed",
    title: null,
    startedAt: null,
    completedAt: null,
    updatedAt: DateTime.makeUnsafe("2026-12-01T00:00:00.000Z"),
    type: "dynamic_tool",
    toolName: "read",
    input: { path: "src/example.ts" },
    output: "contents",
    ...fields,
  };
}

describe("restored work-log presentation helpers", () => {
  const entry = (
    id: string,
    fields: Partial<WorkLogPresentationEntry>,
  ): WorkLogPresentationEntry => ({
    id,
    createdAt: "2026-12-01T00:00:00.000Z",
    label: "Tool call",
    tone: "tool",
    ...fields,
  });

  it("formats diff stats and excludes failed or device writes", () => {
    expect(formatDiffStats({ added: 4, removed: 2 })).toBe("+4 −2");
    expect(formatDiffStats({ added: 0, removed: 0 })).toBe("");
    expect(turnItemDiffStats(fileChangeItem({ additions: 4, deletions: 2 }))).toEqual({
      added: 4,
      removed: 2,
    });
    expect(turnItemDiffStats(fileChangeItem({ status: "failed", additions: 4 }))).toBeNull();
    expect(
      turnItemDiffStats(
        fileChangeItem({ fileName: "xd://mcp__t3-code__delegate_task", additions: 4 }),
      ),
    ).toBeNull();
    expect(turnItemDiffStats(undefined)).toBeNull();
  });

  it("derives a verb and object from tool arguments and settled search evidence", () => {
    expect(toolVerb("read", true)).toBe("Reading");
    expect(toolVerb("custom_tool", false)).toBe("Ran custom_tool");
    expect(
      deriveToolVerbObject({
        toolName: "grep",
        args: { pattern: "staleSnapshotOverride", path: "src/chat", i: "Searching overrides" },
        running: false,
        result: { details: { matchCount: 0, fileCount: 0 }, outputOmitted: true },
      }),
    ).toMatchObject({
      verb: "Searched",
      object: "staleSnapshotOverride in src/chat",
      intent: "Searching overrides",
      noMatch: true,
    });
    expect(
      deriveToolVerbObject({
        toolName: "grep",
        args: { pattern: "needle" },
        running: false,
        result: { outputOmitted: true },
      }).noMatch,
    ).toBe(false);
    expect(
      deriveToolVerbObject({
        toolName: "read",
        args: { path: "a/b.ts" },
        running: true,
      }),
    ).toMatchObject({ verb: "Reading", object: "a/b.ts", objectIsPath: true });
    expect(
      deriveToolVerbObject({
        toolName: "mcp__t3-code__t3_thread_read",
        args: {},
        running: false,
        displayName: "Read a thread",
      }).verb,
    ).toBe("Read a thread");
    expect(
      deriveToolVerbObject({
        toolName: "read",
        args: { path: "xd://mcp__t3-code__delegate_task" },
        running: false,
      }),
    ).toMatchObject({ verb: "Checked usage for", objectIsPath: false });
  });

  it.each([
    [
      "bash",
      { command: "cd /Users/kyle/app && pnpm test" },
      { verb: "Ran", object: "pnpm test", folder: "/Users/kyle/app" },
    ],
    [
      "eval",
      { language: "py", title: "Compare heights", code: "import json" },
      { verb: "Ran", object: "Python · Compare heights" },
    ],
    [
      "todo",
      { op: "init", list: [{ phase: "Fix", items: ["Cache it", "Test it"] }] },
      { verb: "Planned", object: "2 steps" },
    ],
    ["todo", { op: "done", task: "Cache it" }, { verb: "Checked off", object: "Cache it" }],
    [
      "edit",
      { input: "*** Update File: src/a.ts\n+x\n*** Update File: src/b.ts\n+y" },
      { verb: "Edited", object: "src/a.ts +1", objectIsPath: true },
    ],
    [
      "task",
      { tasks: [{ name: "MapRows" }, { name: "AuditTests" }] },
      { verb: "Delegated to", object: "MapRows +1" },
    ],
  ])("says what a finished %s step did", (toolName, args, expected) => {
    expect(deriveToolVerbObject({ toolName, args, running: false })).toMatchObject(expected);
  });

  it("summarizes exploration targets by basename and caps the subline", () => {
    expect(
      explorationSubline([
        entry("search", {
          itemType: "web_search",
          toolTitle: "Grep",
          toolData: { pattern: "needle" },
        }),
        entry("a", { requestKind: "file-read", changedFiles: ["/repo/src/a.ts"] }),
        entry("b", { requestKind: "file-read", changedFiles: ["C:\\repo\\src\\b.ts"] }),
        entry("a-again", { requestKind: "file-read", changedFiles: ["/repo/src/a.ts"] }),
        entry("c", { requestKind: "file-read", changedFiles: ["/repo/src/c.ts"] }),
      ]),
    ).toBe("└ needle, a.ts, b.ts, +1");
    expect(explorationSubline([])).toBe("");
  });

  it("coalesces exploration and edits while keeping commands and selected tools individual", () => {
    expect(workEntryCoalesceCategory(entry("read", { requestKind: "file-read" }))).toBe("explore");
    expect(
      workEntryCoalesceCategory(
        entry("edit", { itemType: "file_change", changedFiles: ["src/a.ts"] }),
      ),
    ).toBe("edit");
    expect(
      workEntryCoalesceCategory(
        entry("command", { itemType: "command_execution", command: "pnpm test" }),
      ),
    ).toBe("individual");
    expect(
      workEntryCoalesceCategory({
        ...entry("eval", {}),
        itemType: "dynamic_tool",
        structuredPayload: dynamicToolItem({ toolName: "eval" }),
      }),
    ).toBe("individual");
    const tool = (toolName: string) => ({
      ...entry(toolName, {}),
      itemType: "dynamic_tool" as const,
      structuredPayload: dynamicToolItem({ toolName }),
    });
    expect(workEntryCoalesceCategory(tool("todo"))).toBe("individual");
    expect(workEntryCoalesceCategory(tool("glob"))).toBe("explore");
    expect(workEntryCoalesceCategory(entry("preview", { itemType: "dynamic_tool" }))).toBe("other");
  });

  it("formats a folded turn summary with optional duration, counts, and diff stats", () => {
    expect(
      formatTurnFoldSummary({
        duration: "39s",
        stepCount: 2,
        filesEdited: 3,
        diffStats: { added: 120, removed: 8 },
      }),
    ).toBe("Worked for 39s · 2 steps · edited 3 files +120 −8");
    expect(
      formatTurnFoldSummary({
        duration: null,
        stepCount: 0,
        filesEdited: 0,
        diffStats: { added: 0, removed: 0 },
      }),
    ).toBe("Worked");
  });

  it("identifies device calls and usage lookups from turn items", () => {
    const deviceName = "mcp__t3-code__delegate_task";
    expect(
      workEntryDeviceOperation(
        fileChangeItem({
          fileName: `xd://${deviceName}`,
          newStr: JSON.stringify({ task: "Run checks" }),
        }),
      ),
    ).toEqual({
      kind: "call",
      toolName: deviceName,
      input: { task: "Run checks" },
    });
    expect(
      workEntryDeviceOperation(
        dynamicToolItem({ input: { path: `xd://${deviceName}` }, toolName: "read" }),
      ),
    ).toEqual({ kind: "lookup", toolName: deviceName });
    expect(
      workEntryDeviceOperation(
        dynamicToolItem({
          input: { path: `xd://${deviceName}`, content: '{"task":"Run checks"}' },
          toolName: "write",
        }),
      ),
    ).toEqual({
      kind: "call",
      toolName: deviceName,
      input: { task: "Run checks" },
    });
    expect(workEntryDeviceOperation(fileChangeItem())).toBeNull();
    expect(
      workEntryDeviceOperation(
        commandItem({ input: `sleep 240; ${deviceName} -j '{"task":"Run checks"}'` }),
      ),
    ).toEqual({ kind: "call", toolName: deviceName, input: { task: "Run checks" } });
    expect(workEntryDeviceOperation(commandItem({ input: `rg ${deviceName}` }))).toBeNull();
  });

  it("extracts text from provider command output shapes", () => {
    expect(
      extractCommandOutputText({
        result: {
          content: [
            { type: "text", text: "first" },
            { type: "text", text: "second" },
          ],
        },
      }),
    ).toBe("first\nsecond");
    expect(extractCommandOutputText({ rawOutput: { content: "projected summary" } })).toBe(
      "projected summary",
    );
    expect(extractCommandOutputText({ rawOutput: { stdout: "out", stderr: "err" } })).toBe(
      "out\nerr",
    );
    expect(extractCommandOutputText({})).toBeNull();
  });

  it("recognizes command echoes, including prefixed and truncated details", () => {
    expect(
      commandDetailRepeatsCommand({
        detail: "Bash: printf hello",
        command: "printf hello",
        rawCommand: null,
        toolName: "Bash",
        data: { toolName: "Bash", command: "printf hello" },
      }),
    ).toBe(true);
    expect(
      commandDetailRepeatsCommand({
        detail: "warning: printf hello",
        command: "printf hello",
        rawCommand: null,
        toolName: "Bash",
        data: { toolName: "Bash", command: "printf hello" },
      }),
    ).toBe(false);
    const command = `git add -A && git commit -m "${"x".repeat(200)}"`;
    expect(
      commandDetailRepeatsCommand({
        detail: `Bash: ${command}`.slice(0, 177) + "...",
        command,
        rawCommand: null,
        toolName: "Bash",
        data: { toolName: "Bash", command },
      }),
    ).toBe(true);
    expect(
      commandDetailRepeatsCommand({
        detail: "pnpm test",
        command: "pnpm test",
        rawCommand: null,
        toolName: undefined,
        data: { toolCallId: "tool-1", command: "pnpm test" },
      }),
    ).toBe(true);
    expect(
      commandDetailRepeatsCommand({
        detail: "pnpm test",
        command: "pnpm test",
        rawCommand: null,
        toolName: undefined,
        data: { command: "pnpm test" },
      }),
    ).toBe(false);
  });

  it("only marks completed successful tool rows as success candidates", () => {
    expect(workEntryIndicatesToolSuccess(entry("done", { toolLifecycleStatus: "completed" }))).toBe(
      true,
    );
    expect(
      workEntryIndicatesToolSuccess(entry("running", { toolLifecycleStatus: "inProgress" })),
    ).toBe(false);
    expect(
      workEntryIndicatesToolSuccess(entry("stopped", { toolLifecycleStatus: "stopped" })),
    ).toBe(false);
    expect(workEntryIndicatesToolSuccess(entry("thinking", { tone: "thinking" }))).toBe(false);
    expect(workEntryIndicatesToolSuccess(entry("failed", { toolLifecycleStatus: "failed" }))).toBe(
      false,
    );
  });

  it("classifies native code search names without broadening existing action groups", () => {
    for (const toolTitle of ["Grep", "Glob", "Find Files", "Find-Files"]) {
      expect(
        workLogEntryIsLocalCodeSearch(entry(toolTitle, { itemType: "dynamic_tool", toolTitle })),
      ).toBe(true);
    }
    expect(
      workLogEntryIsLocalCodeSearch(
        entry("read-file", { itemType: "dynamic_tool", toolTitle: "Read File" }),
      ),
    ).toBe(false);
    expect(workLogEntryIsLocalCodeSearch(entry("file-search", { itemType: "file_search" }))).toBe(
      true,
    );
  });
});
