import {
  MessageId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

// Edited excerpts from the transcript renderer session. Public progress updates stand in for
// thinking rows. Only these excerpts ship; opening Settings never reads the user's history.
interface PreviewEvent {
  readonly durationMs: number;
  readonly item: OrchestrationV2TurnItem;
}

function recording() {
  const events: PreviewEvent[] = [];
  const threadId = ThreadId.make("transcript-style-preview");
  let time = Date.UTC(2026, 11, 18, 14);
  let turn = 0;

  function base(durationMs: number, status: OrchestrationV2TurnItem["status"] = "completed") {
    const ordinal = events.length;
    const startedAt = DateTime.makeUnsafe(time);
    time += durationMs;
    const completedAt = DateTime.makeUnsafe(time);
    return {
      id: TurnItemId.make(`preview-${ordinal}`),
      threadId,
      runId: RunId.make(`preview-run-${turn}`),
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal,
      status,
      title: null,
      startedAt,
      completedAt,
      updatedAt: completedAt,
    };
  }
  function prompt(text: string) {
    turn++;
    events.push({
      durationMs: 0,
      item: {
        ...base(0),
        type: "user_message",
        messageId: MessageId.make(`request-${turn}`),
        text,
        attachments: [],
        inputIntent: "turn_start",
        createdBy: "user",
        creationSource: "web",
      },
    });
  }
  function message(type: "reasoning" | "assistant_message", text: string) {
    const durationMs = Math.ceil(text.length / 5) * 50;
    const common = { ...base(durationMs), text, streaming: false };
    events.push({
      durationMs,
      item:
        type === "reasoning"
          ? { ...common, type }
          : {
              ...common,
              type,
              messageId: MessageId.make(`answer-${events.length}`),
            },
    });
  }
  function tool(
    toolName: "grep" | "read",
    input: { path: string; pattern?: string },
    output: string,
  ) {
    const durationMs = 700;
    events.push({
      durationMs,
      item: { ...base(durationMs), type: "dynamic_tool", toolName, input, output },
    });
  }
  function command(input: string, output: string, exitCode = 0) {
    const durationMs = 1250;
    events.push({
      durationMs,
      item: {
        ...base(durationMs, exitCode === 0 ? "completed" : "failed"),
        type: "command_execution",
        input,
        output,
        exitCode,
      },
    });
  }
  function edit(fileName: string, before: string, after: string) {
    const durationMs = 850;
    const removed = before ? before.split("\n") : [];
    const added = after.split("\n");
    events.push({
      durationMs,
      item: {
        ...base(durationMs),
        type: "file_change",
        fileName,
        additions: added.length,
        deletions: removed.length,
        diffStr: [
          `--- a/${fileName}`,
          `+++ b/${fileName}`,
          `@@ -1,${removed.length} +1,${added.length} @@`,
          ...removed.map((line) => `-${line}`),
          ...added.map((line) => `+${line}`),
        ].join("\n"),
      },
    });
  }

  prompt(
    // oxlint-disable-next-line t3code/no-untranslated-copy -- Recorded user message, not interface copy.
    "Do you see the final blocks of text flickering when they finalize in these videos? What causes that? Fix the remaining rough edges including the tool call collapse.",
  );
  message(
    "reasoning",
    "I’ll check three possibilities in order: the last paragraph replaying its word fade, the Markdown renderer briefly clearing the reply, or the footer shifting the text when it appears. Terminal is a useful comparison because it skips the word fade.",
  );
  tool(
    "grep",
    { pattern: "assistant-meta|working-indicator", path: "apps/web/src" },
    "components/chat/TimelineAssistantRows.tsx\ncomponents/chat/MessagesTimeline.logic.ts\ntranscript-minimal.css\ntranscript-terminal.css",
  );
  command(
    "sample3 measure3",
    "Minimal    7.72 → 7.76 s\nReply offset       −42 px\nCopy and timestamp  30 px\nBottom padding      12 px\nTerminal           −30 px",
  );
  message(
    "assistant_message",
    "At 7.72–7.76s in Minimal, the whole reply moves up **42 px in one frame**. The copy and timestamp row takes 30 px, and the bottom padding grows by another 12 px. Terminal jumps 30 px even with word fades off. The Markdown stays mounted.",
  );
  message(
    "reasoning",
    "I also found the actual blink at 5.30s. The paragraph starting “You can keep reading” disappears and comes back. React replaces the paragraph node when Markdown finalizes it, and all 23 words restart their fade together. The text itself never changed. That’s separate from the 42 px jump.",
  );
  tool(
    "read",
    { path: "apps/web/src/markdown.css" },
    `.chat-markdown .chat-markdown-table-container th,
.chat-markdown .chat-markdown-table-container td {
  padding: 0.45rem 0.75rem;
  text-align: start;
  vertical-align: top;
}`,
  );
  message(
    "reasoning",
    "The table has two conflicting styles. The agent view adds a border around every cell, but an older rule for borderless tables removes padding at both outer edges. I’ll remove those resets and check the header and body cells in all four views.",
  );
  command(
    "foldstat measurefold",
    "Minimal: header and body\n  first column  12 px / 12 px\n  last column   12 px / 12 px\n\nTool panel before collapse\n  KM            216 px\n  Minimal+      251 px",
  );
  message(
    "assistant_message",
    "The isolated tool replay showed a 216 px panel disappearing in one frame in KM and a 251 px panel disappearing in Minimal+. Both now shrink over several frames while the reply below stays put. Reduced motion still closes immediately.",
  );
  command("vp test run MessagesTimeline.logic", "Tests  99 passed (99)");
  command("vp test run --project browser", "Tests  270 passed (270)");
  message(
    "assistant_message",
    `Fixed all three issues:

- **Table padding:** 12 px on both sides of every header and cell, including the first column.
- **Text flicker:** finalized Markdown no longer replays word fades. Completion jumps dropped from 30–46 px to zero in the matched replays.
- **Tool collapse:** panels shrink smoothly without moving the reply below them.`,
  );

  prompt(
    // oxlint-disable-next-line t3code/no-untranslated-copy -- Recorded user message, not interface copy.
    "When thinking blocks scroll, can they have fade gradients at the top and bottom the same way tables do on the left and right?",
  );
  tool(
    "grep",
    { pattern: "data-stick-fade", path: "apps/web/src" },
    "motion.css: [data-stick-fade]\ncomponents/ui/bottom-stick.tsx: viewport.dataset.stickFade = next;",
  );
  tool(
    "read",
    { path: "apps/web/src/components/chat/WorkLog.tsx" },
    `const scrollerRef = useRef<HTMLDivElement>(null);
const atLiveEdgeRef = useRef(true);
useLayoutEffect(() => {
  const scroller = scrollerRef.current;
  if (followLive && atLiveEdgeRef.current && scroller) {
    scroller.scrollTop = scroller.scrollHeight;
  }
});`,
  );
  message(
    "reasoning",
    "The screenshot matches the expanded thinking view. Live traces already have edge fades, but reopening a trace puts it in a different scroll container without them. I’ll make the fades track hidden content, so the first and last lines stay clear when you reach them.",
  );
  edit(
    "apps/web/src/components/chat/WorkLog.tsx",
    "{children}",
    `{kind === "text" ? (
  <div className="flex min-w-0 flex-col gap-3">{children}</div>
) : children}`,
  );
  edit(
    "apps/web/src/components/ui/bottom-stick.tsx",
    "const { distance, overflowing } = measure();\nconst top = overflowing && viewport.scrollTop > 1;\nconst bottom = overflowing && (roll.running || distance > 1);",
    "const updateFades = createScrollFade(viewport);",
  );
  command(
    "vp test run --project browser NestedScrollProof",
    `FAIL  settled thinking and resized or corrected Markdown
AssertionError: at 1228 of 1266, remaining 38
Expected: "6px"
Received: "24px"

Test Files  1 failed | 4 passed (5)
Tests       1 failed | 77 passed (78)`,
    1,
  );
  message(
    "reasoning",
    "The screenshots show the right edges fading at the top, middle, and bottom. I also caught Markdown changing height during the test: the probe was 38px from the bottom when it expected 6px. I’ve updated it to check the actual distance after reflow.",
  );
  command(
    "vp test run --project browser NestedScrollProof MessagesTimeline SubagentActivityDetails FileSearchResults TranscriptStylePreview",
    `Test Files  5 passed (5)
Tests       78 passed (78)
Duration    16.27s (import 46%, tests 41%, worker 8%, setup 7%)`,
  );
  message(
    "assistant_message",
    `Fixed vertical fades for thinking blocks, tool output, file results, and subagent previews.

| Position | Faded edges |
|---|---|
| Top | Bottom |
| Middle | Both |
| Bottom | Top |
| No overflow | Neither |

Gradients adjust progressively as you scroll, matching table behavior.`,
  );

  prompt(
    // oxlint-disable-next-line t3code/no-untranslated-copy -- Recorded user message, not interface copy.
    "Why are inline math excerpts rendering as raised superscript? Even the Fisher path clock $L$ looks raised. Is this a bug?",
  );
  message(
    "reasoning",
    "Yes. Even the standalone `$L$` is raised, so it’s not your TeX. I’ll check three likely causes in order: the inline wrapper’s baseline, a prose style overriding KaTeX, and a font mismatch. I’ll compare the formulas with adjacent text in Chromium.",
  );
  tool(
    "grep",
    { pattern: "katex|data-markdown-math", path: "apps/web/src" },
    "index.css:2807: .chat-markdown [data-markdown-math]\nmarkdown.css:2: .chat-markdown .chat-markdown-katex-output\ntranscript.css:1674: .chat-markdown .katex-display",
  );
  tool(
    "read",
    { path: "apps/web/src/markdown.css" },
    `.chat-markdown .chat-markdown-katex-output {
  display: inline-block;
  max-width: 100%;
  overflow-x: auto;
  overflow-y: hidden;
}`,
  );
  message(
    "assistant_message",
    "Found the cause: the renderer puts each formula in a scrollable `inline-block`. Browsers align that box’s bottom edge with the text baseline, which lifts the entire formula. I’ll keep wide formulas scrollable and change how inline math aligns.",
  );
  edit(
    "apps/web/src/markdown.css",
    "",
    `.chat-markdown [data-markdown-math="inline"] .chat-markdown-katex-output {
  display: inline-flex;
}`,
  );
  command(
    "vp test run --project browser MathBaselineProof",
    `baseline offsets (px) 0, 0, 22.3125, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
AssertionError: expected 22.3125 to be less than or equal to 1
Tests  2 failed | 14 passed`,
    1,
  );
  edit(
    "MathBaselineProof.browser.test.tsx",
    "formula.before(outside);",
    "formula.before(before);\nformula.after(after);",
  );
  command(
    "vp test run --project browser MathBaselineProof ChatMarkdownStream ChatMarkdown",
    `Test Files  3 passed (3)
Tests       16 passed | 183 skipped (199)
Duration    5.98s`,
  );
  message(
    "assistant_message",
    `It was a CSS bug, not a LaTeX issue. The scrollable wrapper aligned its bottom edge with the text baseline, raising the entire formula.

- Switched inline math to \`inline-flex\` in \`markdown.css\`.
- Kept wide equations scrollable and subscripts intact in $b_G(q)$.

| Chromium check | Result |
|---|---|
| Prose, tables and lists | Aligned |
| Streaming and completed | Aligned |
| Targeted browser tests | 16 passed |`,
  );
  return events;
}

export const previewSession: readonly PreviewEvent[] = recording();
