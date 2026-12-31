// oxlint-disable-next-line effecttsgo/node-builtin-import -- Temporary session transcript and symlink fixtures use native Node filesystem APIs outside Effect programs.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Temporary session transcript and symlink fixtures use native Node filesystem APIs outside Effect programs.
import * as NodePath from "node:path";

import { ProviderInstanceId } from "@t3tools/contracts";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import * as Effect from "effect/Effect";
import { it } from "@effect/vitest";
import { afterEach, describe, expect } from "vite-plus/test";

import {
  OMP_TITLE_SLOT_BYTES,
  listNativeSessionFiles,
  readNativeHistory,
  resolveNativeSessionDirectory,
  serializeOmpTitleSlot,
  writeNativeSessionTitle,
  type NativeSessionLocation,
} from "./NativeSessionStore.ts";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => NodeFSP.rm(directory, { recursive: true, force: true })),
  );
});

async function temporaryDirectory(): Promise<string> {
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "native-sessions-"));
  temporaryDirectories.push(directory);
  return directory;
}

function location(
  runtime: NativeSessionLocation["runtime"],
  agentDir: string,
): NativeSessionLocation {
  return {
    runtime,
    cwd: "/workspace",
    environment: { PI_CODING_AGENT_DIR: agentDir },
    launchArguments: [],
  };
}

function jsonl(records: ReadonlyArray<unknown>): string {
  return `${records.map((record) => JSON.stringify(record)).join("\n")}\n`;
}

async function writeSession(
  agentDir: string,
  relativePath: string,
  contents: string,
): Promise<string> {
  const filePath = NodePath.join(agentDir, "sessions", relativePath);
  await NodeFSP.mkdir(NodePath.dirname(filePath), { recursive: true });
  await NodeFSP.writeFile(filePath, contents);
  return filePath;
}

describe("native session files", () => {
  it("resolves the explicit session directory before environment and agent defaults", () => {
    const base: NativeSessionLocation = {
      runtime: "omp",
      cwd: "/workspace",
      environment: { PI_CODING_AGENT_SESSION_DIR: "/env-sessions" },
      launchArguments: ["--session-dir=relative"],
    };
    expect(resolveNativeSessionDirectory(base)).toBe("/workspace/relative");
    expect(
      resolveNativeSessionDirectory({
        ...base,
        launchArguments: [],
        environment: { PI_CODING_AGENT_SESSION_DIR: "/env-sessions" },
      }),
    ).toBe("/env-sessions");
    expect(
      resolveNativeSessionDirectory({
        ...base,
        launchArguments: [],
        environment: { PI_CODING_AGENT_DIR: "/agent" },
      }),
    ).toBe("/agent/sessions");
  });

  it.effect.skipIf(!symlinksSupported)(
    "lists a transcript moved elsewhere behind its old link, skips broken links, and renames through the link",
    () =>
      Effect.promise(async () => {
        const agentDir = await temporaryDirectory();
        const externalDir = await temporaryDirectory();
        const sessionDir = NodePath.join(agentDir, "sessions", "--workspace--");
        const movedFile = NodePath.join(externalDir, "moved.jsonl");
        const updatedAt = "2026-08-01T12:00:00.000Z";
        await NodeFSP.writeFile(
          movedFile,
          serializeOmpTitleSlot("Previous title", updatedAt) +
            jsonl([
              { type: "session", id: "moved-session", cwd: "/workspace", timestamp: updatedAt },
              {
                type: "message",
                id: "u1",
                timestamp: updatedAt,
                message: { role: "user", content: "hello" },
              },
            ]),
        );
        await NodeFSP.mkdir(sessionDir, { recursive: true });
        const movedLink = NodePath.join(sessionDir, "moved-session.jsonl");
        await NodeFSP.symlink(movedFile, movedLink);
        await NodeFSP.symlink(
          NodePath.join(externalDir, "missing.jsonl"),
          NodePath.join(sessionDir, "broken.jsonl"),
        );

        const sessions = await listNativeSessionFiles(
          location("omp", agentDir),
          ProviderInstanceId.make("omp-primary"),
        );
        expect(sessions.map((session) => session.summary.sessionId)).toEqual(["moved-session"]);
        expect(sessions[0]?.summary.providerInstanceId).toBe(
          ProviderInstanceId.make("omp-primary"),
        );

        await writeNativeSessionTitle({
          filePath: movedLink,
          runtime: "omp",
          title: "Moved transcript",
          updatedAt,
          entryId: "rename-1",
        });
        const rewritten = await NodeFSP.readFile(movedFile, "utf8");
        expect(rewritten.slice(0, OMP_TITLE_SLOT_BYTES)).toBe(
          serializeOmpTitleSlot("Moved transcript", updatedAt),
        );
      }),
  );

  it("does not merge OMP commentary into an answer from the same native message", async () => {
    const createdAt = "2026-08-01T12:00:02.000Z";
    const filePath = await writeSession(
      await temporaryDirectory(),
      "answers.jsonl",
      jsonl([
        { type: "session", id: "answers", cwd: "/workspace" },
        {
          type: "message",
          id: "answer",
          parentId: null,
          timestamp: createdAt,
          message: {
            role: "assistant",
            stopReason: "stop",
            content: [
              {
                type: "text",
                text: "Checking",
                textSignature: JSON.stringify({ v: 1, id: "msg_a", phase: "commentary" }),
              },
              { type: "text", text: "Report" },
            ],
          },
        },
      ]),
    );
    expect(await readNativeHistory(filePath, "omp")).toEqual([
      { role: "assistant", text: "Checking", phase: "commentary", createdAt },
      { role: "assistant", text: "Report", phase: "final_answer", createdAt },
    ]);
  });

  it("imports OMP job results instead of the launch acknowledgement", async () => {
    const timestamp = "2026-08-01T12:00:00.000Z";
    const completedAt = "2026-08-01T12:00:01.000Z";
    const filePath = await writeSession(
      await temporaryDirectory(),
      "jobs.jsonl",
      jsonl([
        { type: "session", id: "jobs", cwd: "/workspace" },
        {
          type: "message",
          id: "start",
          parentId: null,
          timestamp,
          message: {
            role: "assistant",
            content: [{ type: "toolCall", id: "job", name: "task", arguments: {} }],
          },
        },
        {
          type: "message",
          id: "launch",
          parentId: "start",
          timestamp,
          message: {
            role: "toolResult",
            toolCallId: "job",
            content: "Started",
            details: { async: { state: "running" } },
          },
        },
        {
          type: "custom",
          customType: "job_result",
          id: "end",
          parentId: "launch",
          timestamp: completedAt,
          data: {
            toolCallId: "job",
            toolName: "task",
            result: {
              content: [{ type: "text", text: "Failed to save" }],
              details: { async: { state: "failed" } },
            },
          },
        },
      ]),
    );
    expect(await readNativeHistory(filePath, "omp")).toMatchObject([
      { role: "tool", result: { outputText: "Failed to save", isError: true, completedAt } },
    ]);
  });

  it("imports only the active conversation branch and attaches tool results", async () => {
    const agentDir = await temporaryDirectory();
    const filePath = await writeSession(
      agentDir,
      "branch.jsonl",
      jsonl([
        { type: "session", id: "branch", cwd: "/workspace" },
        {
          type: "message",
          id: "old",
          parentId: null,
          timestamp: "2026-08-01T12:00:00.000Z",
          message: { role: "user", content: "discarded" },
        },
        {
          type: "message",
          id: "user",
          parentId: null,
          timestamp: "2026-08-01T12:00:01.000Z",
          message: { role: "user", content: "keep this" },
        },
        {
          type: "message",
          id: "assistant",
          parentId: "user",
          timestamp: "2026-08-01T12:00:02.000Z",
          message: {
            role: "assistant",
            content: [
              { type: "thinking", thinking: "plan" },
              { type: "text", text: "answer" },
              { type: "toolCall", id: "call-1", name: "lookup", arguments: { query: "here" } },
            ],
          },
        },
        {
          type: "message",
          id: "result",
          parentId: "assistant",
          timestamp: "2026-08-01T12:00:03.000Z",
          message: { role: "toolResult", toolCallId: "call-1", content: "found" },
        },
      ]),
    );

    expect(await readNativeHistory(filePath, "pi")).toEqual([
      { role: "user", text: "keep this", createdAt: "2026-08-01T12:00:01.000Z" },
      { role: "reasoning", text: "plan", createdAt: "2026-08-01T12:00:02.000Z" },
      { role: "assistant", text: "answer", createdAt: "2026-08-01T12:00:02.000Z" },
      {
        role: "tool",
        toolCallId: "call-1",
        toolName: "lookup",
        args: { query: "here" },
        result: {
          outputText: "found",
          details: undefined,
          isError: false,
          completedAt: "2026-08-01T12:00:03.000Z",
        },
        createdAt: "2026-08-01T12:00:02.000Z",
      },
    ]);
  });
});
