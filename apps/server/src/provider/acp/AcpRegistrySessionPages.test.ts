import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { TestClock } from "effect/testing";
import { assert, describe, it } from "@effect/vitest";
import type { AcpRegistryListSessionsResult } from "@t3tools/contracts";

import { makeAcpRegistrySessionPages } from "./AcpRegistrySessionPages.ts";

const makeSession = (index: number) => ({
  sessionId: `session-${index}`,
  cwd: "/repo",
  additionalDirectories: [],
  title: `Session ${index}`,
  updatedAt: "2026-04-01T00:00:00.000Z",
  importedThreadId: null,
});

const makeResult = (
  count: number,
  nextCursor: string | null = null,
): AcpRegistryListSessionsResult => ({
  sessions: Array.from({ length: count }, (_, index) => makeSession(index)),
  nextCursor,
  canLoad: true,
  canResume: true,
  canDelete: true,
});

describe("AcpRegistrySessionPages", () => {
  it.effect(
    "paginates an oversized agent page across continuation cursors without refetching",
    () =>
      Effect.gen(function* () {
        const pages = yield* makeAcpRegistrySessionPages;
        let fetchCount = 0;
        const fetch = () =>
          Effect.sync(() => {
            fetchCount += 1;
            return makeResult(300, "agent-cursor-2");
          });

        const page1 = yield* pages.list({ cwd: "/repo" }, fetch);
        assert.strictEqual(fetchCount, 1);
        assert.strictEqual(page1.sessions.length, 256);
        assert.strictEqual(page1.sessions[0]?.sessionId, "session-0");
        assert.isNotNull(page1.nextCursor);
        assert.isTrue(page1.nextCursor?.startsWith("t3-sessions-"));

        const page2 = yield* pages.list(
          { cwd: "/repo", cursor: page1.nextCursor ?? undefined },
          fetch,
        );
        assert.strictEqual(fetchCount, 1);
        assert.strictEqual(page2.sessions.length, 44);
        assert.strictEqual(page2.sessions[0]?.sessionId, "session-256");
        assert.strictEqual(page2.nextCursor, "agent-cursor-2");
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("drops deleted sessions from cached continuations and expires old cursors", () =>
    Effect.gen(function* () {
      const pages = yield* makeAcpRegistrySessionPages;
      const page1 = yield* pages.list({ cwd: "/repo" }, () => Effect.succeed(makeResult(260)));
      const token = page1.nextCursor ?? "";
      yield* pages.forgetSession("session-257");

      const wrongCwd = yield* pages
        .list({ cwd: "/other", cursor: token }, () => Effect.succeed(makeResult(0)))
        .pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(wrongCwd));

      const page2 = yield* pages.list({ cwd: "/repo", cursor: token }, () =>
        Effect.succeed(makeResult(0)),
      );
      assert.deepStrictEqual(
        page2.sessions.map((session) => session.sessionId),
        ["session-256", "session-258", "session-259"],
      );

      yield* TestClock.adjust("11 minutes");
      const expired = yield* pages
        .list({ cwd: "/repo", cursor: token }, () => Effect.succeed(makeResult(0)))
        .pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(expired));
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
