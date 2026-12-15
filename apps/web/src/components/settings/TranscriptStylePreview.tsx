import {
  EnvironmentId,
  MessageId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import type { TranscriptStyle } from "@t3tools/contracts/settings";
import type { LegendListRef } from "@legendapp/list/react";
import * as DateTime from "effect/DateTime";
import { useRef } from "react";
import { useGT, T } from "gt-react";

import { useTheme } from "../../hooks/useTheme";
import { deriveTimelineEntriesFromVisibleTurnItems } from "../../session-logic";
import { MessagesTimeline } from "../chat/MessagesTimeline";
import { readTimelinePosition, rememberTimelinePosition } from "../chat/timelineScrollAnchoring";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

const PREVIEW_THREAD_ID = ThreadId.make("transcript-style-preview");
const PREVIEW_RUN_ID = RunId.make("transcript-style-preview-run");
const PREVIEW_ENVIRONMENT_ID = EnvironmentId.make("transcript-style-preview");
const PREVIEW_THREAD_KEY = "transcript-style-preview";

const PREVIEW_STATUS: OrchestrationV2TurnItem["status"] = "completed";

function previewItemBase(id: string, second: number) {
  const at = DateTime.makeUnsafe(Date.UTC(2026, 9, 1, 9, 0, second));
  return {
    id: TurnItemId.make(id),
    threadId: PREVIEW_THREAD_ID,
    runId: PREVIEW_RUN_ID,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: second,
    status: PREVIEW_STATUS,
    title: null,
    startedAt: at,
    completedAt: at,
    updatedAt: at,
  };
}

const PREVIEW_ITEMS: ReadonlyArray<OrchestrationV2TurnItem> = [
  {
    ...previewItemBase("preview-user", 0),
    type: "user_message",
    messageId: MessageId.make("preview-user"),
    // oxlint-disable-next-line t3code/no-untranslated-copy -- sample chat content for the style preview, like real transcript data
    text: "Make the web search loader feel alive.",
    attachments: [],
    inputIntent: "turn_start",
    createdBy: "user",
    creationSource: "web",
  },
  {
    ...previewItemBase("preview-reasoning", 4),
    type: "reasoning",
    // oxlint-disable-next-line t3code/no-untranslated-copy -- sample chat content for the style preview, like real transcript data
    text: "The globe is drawn in **spinning-globe.tsx**; its motion lives in `motion.css`.",
    streaming: false,
  },
  {
    ...previewItemBase("preview-read-globe", 5),
    type: "dynamic_tool",
    toolName: "read",
    input: { path: "apps/web/src/components/ui/spinning-globe.tsx" },
    output: 'export function SpinningGlobe() {\n  return <svg viewBox="0 0 24 24" />;\n}',
  },
  {
    ...previewItemBase("preview-search", 7),
    type: "dynamic_tool",
    toolName: "web_search",
    input: { query: "SVG globe loading animation" },
    output: "MDN Web Docs · SVG animation · developer.mozilla.org",
  },
  {
    ...previewItemBase("preview-command", 9),
    type: "command_execution",
    input: "vp test run spinning-globe",
    output: "✓ spinning-globe.test.tsx (3 tests)\n\nTest Files  1 passed (1)",
    exitCode: 0,
  },
  {
    ...previewItemBase("preview-edit", 12),
    type: "file_change",
    fileName: "apps/web/src/motion.css",
    additions: 2,
    deletions: 1,
    diffStr: [
      "--- a/apps/web/src/motion.css",
      "+++ b/apps/web/src/motion.css",
      "@@ -142,3 +142,4 @@",
      " .spinning-globe-meridian {",
      "-  animation: spinning-globe-meridian 2.4s linear infinite;",
      "+  animation: spinning-globe-meridian 3s linear infinite;",
      "+  stroke-opacity: 0.8;",
      " }",
    ].join("\n"),
  },
  {
    ...previewItemBase("preview-assistant", 16),
    type: "assistant_message",
    messageId: MessageId.make("preview-assistant"),
    text: [
      "The globe now turns about its axis.",
      "",
      "- Meridians sweep with an even `sin` curve",
      "- Back lines fade, so it reads as a sphere",
    ].join("\n"),
    streaming: false,
  },
];

const PREVIEW_TURN_ITEMS: ReadonlyArray<OrchestrationV2ProjectedTurnItem> = PREVIEW_ITEMS.map(
  (item, position) => ({
    position,
    visibility: "local",
    sourceThreadId: PREVIEW_THREAD_ID,
    sourceItemId: item.id,
    item,
  }),
);

const PREVIEW_TIMELINE_ENTRIES = deriveTimelineEntriesFromVisibleTurnItems({
  visibleTurnItems: PREVIEW_TURN_ITEMS,
  optimisticMessages: [],
});

if (readTimelinePosition(PREVIEW_THREAD_KEY) === undefined) {
  rememberTimelinePosition(
    PREVIEW_THREAD_KEY,
    {
      rowId: "",
      offsetWithinRow: 0,
      scrollOffset: 0,
      atEnd: true,
      disclosures: {
        runs: new Set([PREVIEW_RUN_ID]),
        workGroups: new Set(),
        attempts: new Set(),
        workGroupState: {
          scrollPositions: new Map(),
          expandedEntries: new Set(),
          collapsedEntries: new Set(),
        },
      },
    },
    false,
  );
}

const noop = () => {};

/** Selects a transcript style and previews it through the real timeline rows. */
export function TranscriptStylePicker(props: {
  readonly value: TranscriptStyle;
  readonly onChange: (value: TranscriptStyle) => void;
}) {
  const gt = useGT();
  const { resolvedTheme } = useTheme();
  const listRef = useRef<LegendListRef | null>(null);
  return (
    <div className="grid gap-3">
      <ToggleGroup
        aria-label={gt`Transcript style`}
        variant="segmented"
        value={[props.value]}
        onValueChange={(next) => {
          const value = next[0];
          if (
            value === "default" ||
            value === "km" ||
            value === "terminal" ||
            value === "minimal" ||
            value === "minimal-plus"
          ) {
            props.onChange(value);
          }
        }}
      >
        <Toggle value="default">
          <T>Default</T>
        </Toggle>
        <Toggle value="minimal">
          <T>Minimal</T>
        </Toggle>
        <Toggle value="minimal-plus">
          <T>Minimal+</T>
        </Toggle>
        <Toggle value="km">
          <T>KM</T>
        </Toggle>
        <Toggle value="terminal">
          <T>Terminal</T>
        </Toggle>
      </ToggleGroup>
      <div
        className="h-120 overflow-hidden rounded-md border border-border bg-background"
        data-t3-part="transcript-style-preview"
      >
        <MessagesTimeline
          transcriptStyle={props.value}
          isWorking={false}
          listRef={listRef}
          timelineEntries={PREVIEW_TIMELINE_ENTRIES}
          latestRun={null}
          turnDiffSummaries={[]}
          routeThreadKey={PREVIEW_THREAD_KEY}
          onOpenThread={noop}
          supportsConversationRollback={false}
          onRevertToTurnCount={noop}
          isRevertingCheckpoint={false}
          onImageExpand={noop}
          activeThreadEnvironmentId={PREVIEW_ENVIRONMENT_ID}
          markdownCwd={undefined}
          resolvedTheme={resolvedTheme}
          timestampFormat="locale"
          workspaceRoot={undefined}
          runs={[]}
          anchorMessageId={null}
          onAnchorReady={noop}
          onAnchorSizeChanged={noop}
          contentInsetEndAdjustment={0}
          onIsAtEndChange={noop}
          liveFollowEnabled={false}
          emptyPlaceholderInset={0}
        />
      </div>
    </div>
  );
}
