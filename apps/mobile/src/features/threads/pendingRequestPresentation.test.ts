import { describe, expect, it } from "@effect/vitest";
import { msg } from "gt-react-native";

import { approvalQuestionTitle } from "./pendingRequestPresentation";
import { pendingUserInputStep } from "./pendingUserInputLayout";

describe("pending request presentation", () => {
  it.each([
    ["command", msg`Run this command?`],
    ["file-read", msg`Read this file?`],
    ["file-change", msg`Edit this file?`],
  ])("asks the right approval question for %s", (requestKind, expected) => {
    expect(approvalQuestionTitle(requestKind)).toEqual(expected);
  });

  it("leaves unknown approval kinds to the caller's existing title", () => {
    expect(approvalQuestionTitle("unknown-kind")).toBeNull();
  });

  it("only numbers a question when there is more than one step", () => {
    expect(pendingUserInputStep(0, 1)).toBeNull();
    expect(pendingUserInputStep(1, 3)).toEqual({ current: 2, total: 3 });
  });
});
