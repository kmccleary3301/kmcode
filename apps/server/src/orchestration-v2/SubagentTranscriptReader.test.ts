// oxlint-disable effecttsgo/node-builtin-import -- writes transcript fixture files synchronously around each case.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { it as effectIt } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { afterAll, assert, describe } from "vite-plus/test";

import { readSubagentTranscriptFile } from "./SubagentTranscriptReader.ts";

const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "subagent-transcript-test-"));

afterAll(() => NodeFS.rmSync(tempDir, { recursive: true, force: true }));

describe("SubagentTranscriptReader", () => {
  effectIt.live("pages complete JSONL entries and leaves a partial trailing line unread", () =>
    Effect.gen(function* () {
      const transcriptFile = NodePath.join(tempDir, "paged.jsonl");
      const firstLine =
        JSON.stringify({
          type: "message",
          id: "message-1",
          timestamp: "2026-01-01T00:00:00.000Z",
          message: { role: "assistant", content: "First child update." },
        }) + "\n";
      const secondLine = JSON.stringify({
        type: "message",
        id: "message-2",
        timestamp: "2026-01-01T00:00:01.000Z",
        message: { role: "user", content: "Second child update." },
      });
      const partialLength = Math.floor(secondLine.length / 2);
      NodeFS.writeFileSync(transcriptFile, `${firstLine}${secondLine.slice(0, partialLength)}`);

      const firstPage = yield* readSubagentTranscriptFile(transcriptFile, "0");
      assert.deepEqual(firstPage.entries, [
        {
          id: "message-1:0",
          kind: "assistant",
          text: "First child update.",
          timestamp: "2026-01-01T00:00:00.000Z",
        },
      ]);
      assert.equal(firstPage.nextCursor, String(Buffer.byteLength(firstLine)));
      assert.equal(firstPage.reset, false);

      NodeFS.appendFileSync(transcriptFile, `${secondLine.slice(partialLength)}\n`);
      const secondPage = yield* readSubagentTranscriptFile(transcriptFile, firstPage.nextCursor);
      assert.deepEqual(secondPage.entries, [
        {
          id: "message-2:0",
          kind: "user",
          text: "Second child update.",
          timestamp: "2026-01-01T00:00:01.000Z",
        },
      ]);
    }),
  );

  effectIt.live("reports a missing transcript file as a typed error", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        readSubagentTranscriptFile(NodePath.join(tempDir, "missing.jsonl"), "0"),
      );
      assert.equal(error.reason, "file-not-found");
    }),
  );
});
