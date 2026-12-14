import { describe, expect, it } from "vite-plus/test";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import { AssetCreateUrlResult, AttachmentCreateUploadUrlResult } from "./assets.ts";
import {
  OrchestrationV2GetSubagentTranscriptInput,
  OrchestrationV2SubscribeThreadInput,
  ORCHESTRATION_V2_WS_METHODS,
} from "./orchestrationV2.ts";
import { WS_METHODS, WsRpcGroup } from "./rpc.ts";

const decodeTranscriptPayload = Schema.decodeSync(
  WsRpcGroup.requests.get(ORCHESTRATION_V2_WS_METHODS.getSubagentTranscript)?.payloadSchema ??
    OrchestrationV2GetSubagentTranscriptInput,
);
const decodeLiveThreadInput = Schema.decodeSync(
  WsRpcGroup.requests.get(ORCHESTRATION_V2_WS_METHODS.subscribeThreadLive)?.payloadSchema ??
    OrchestrationV2SubscribeThreadInput,
);


describe("WebSocket RPC contracts", () => {
  it("registers paged subagent transcripts and live thread subscriptions", () => {
    const transcript = WsRpcGroup.requests.get(ORCHESTRATION_V2_WS_METHODS.getSubagentTranscript);
    if (transcript === undefined) throw new Error("getSubagentTranscript is not registered");
    expect(
      decodeTranscriptPayload({
        threadId: "thread-1",
        turnItemId: "turn-item-1",
        cursor: "128",
      }),
    ).toEqual({ threadId: "thread-1", turnItemId: "turn-item-1", cursor: "128" });

    const live = WsRpcGroup.requests.get(ORCHESTRATION_V2_WS_METHODS.subscribeThreadLive);
    if (live === undefined) throw new Error("subscribeThreadLive is not registered");
    expect(decodeLiveThreadInput({ threadId: "thread-1" })).toEqual({
      threadId: "thread-1",
    });
  });

  it("only accepts asset and upload URLs on their own server routes", () => {
    const decodeAsset = Schema.decodeUnknownExit(AssetCreateUrlResult);
    const decodeUpload = Schema.decodeUnknownExit(AttachmentCreateUploadUrlResult);
    const expiresAt = 10_000;

    expect(
      Exit.isSuccess(
        decodeAsset({ relativeUrl: "/api/assets/token.sig/my%20file.png", expiresAt }),
      ),
    ).toBe(true);
    expect(
      Exit.isSuccess(
        decodeUpload({
          relativeUrl: "/api/attachments/upload/token.sig",
          expiresAt,
          attachmentId: "attachment",
        }),
      ),
    ).toBe(true);

    for (const relativeUrl of [
      "data:text/plain,hello",
      "file:///tmp/document",
      "https://other.example/document",
      "//other.example/document",
      "/api/assets/token/../../../other",
    ]) {
      expect(Exit.isFailure(decodeAsset({ relativeUrl, expiresAt }))).toBe(true);
      expect(
        Exit.isFailure(decodeUpload({ relativeUrl, expiresAt, attachmentId: "attachment" })),
      ).toBe(true);
    }
  });

  it("rejects server-internal commands sent to dispatchCommand", () => {
    const dispatchCommand = WsRpcGroup.requests.get(ORCHESTRATION_V2_WS_METHODS.dispatchCommand);
    if (dispatchCommand === undefined) throw new Error("dispatchCommand is not registered");
    const decode = Schema.decodeUnknownExit(dispatchCommand.payloadSchema);

    expect(
      Exit.isFailure(
        decode({
          type: "checkpoint.rollback.fail",
          commandId: "forged-rollback-failure",
          threadId: "thread-1",
          requestId: "rollback-1",
          message: "Forged failure.",
        }),
      ),
    ).toBe(true);
    expect(
      Exit.isSuccess(
        decode({
          type: "checkpoint.rollback",
          commandId: "rollback-1",
          threadId: "thread-1",
          scopeId: "scope-1",
          checkpointId: "checkpoint-1",
        }),
      ),
    ).toBe(true);
  });

  it("lets the server pick a new worktree's folder", () => {
    const createWorktree = WsRpcGroup.requests.get(WS_METHODS.vcsCreateWorktree);
    if (createWorktree === undefined) throw new Error("vcs.createWorktree is not registered");
    const decode = Schema.decodeUnknownExit(createWorktree.payloadSchema);
    const request = { cwd: "/repo", refName: "main", newRefName: "feature/x" };

    expect(Exit.isSuccess(decode({ ...request, path: null }))).toBe(true);
    expect(Exit.isFailure(decode({ ...request, path: "/repo/.git/hooks" }))).toBe(true);
  });
});
