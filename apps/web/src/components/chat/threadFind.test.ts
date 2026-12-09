import { ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { buildThreadFindInput, formatThreadFindCount, stepThreadFindIndex } from "./threadFind";

describe("thread find navigation", () => {
  it("clamps, wraps, and formats positions", () => {
    expect(stepThreadFindIndex(2, 3, 1)).toBe(0);
    expect(stepThreadFindIndex(0, 3, -1)).toBe(2);
    expect(formatThreadFindCount(4, 2)).toBe("2/2");
    expect(formatThreadFindCount(0, 0)).toBe("0/0");
  });
});

describe("buildThreadFindInput", () => {
  const threadId = ThreadId.make("thread-find-input");
  const providerInstanceId = ProviderInstanceId.make("claudeAgent");
  const skills = [{ name: "file-pr", displayName: "File PR" }];

  it("omits skills when the server resolves them from its catalog", () => {
    const input = buildThreadFindInput({
      threadId,
      query: "File PR",
      start: undefined,
      offset: 0,
      skills,
      serverSkills: true,
      providerInstanceId,
    });
    expect(input).toEqual({
      threadId,
      query: "File PR",
      providerInstanceId,
    });
    expect("skills" in input).toBe(false);
  });

  it("retains legacy skills upload for older servers", () => {
    const input = buildThreadFindInput({
      threadId,
      query: "File PR",
      start: { entryId: "entry-1", occurrence: 2 },
      offset: 1,
      skills,
      serverSkills: false,
      providerInstanceId,
    });
    expect(input).toEqual({
      threadId,
      query: "File PR",
      start: { entryId: "entry-1", occurrence: 2 },
      offset: 1,
      skills,
    });
    expect("providerInstanceId" in input).toBe(false);
  });
});
