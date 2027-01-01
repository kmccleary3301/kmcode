import { describe, expect, it } from "@effect/vitest";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import { SecretRef } from "./baseSchemas.ts";
import {
  PreviewAutomationEvaluateInput,
  PreviewAutomationFillInput,
  PreviewAutomationInspectInput,
  PreviewAutomationTypeInput,
} from "./previewAutomation.ts";

describe("PreviewAutomationEvaluateInput", () => {
  const decode = Schema.decodeUnknownExit(PreviewAutomationEvaluateInput);

  it("trims edge whitespace from the expression", () => {
    expect(decode({ expression: "1+1 " })).toEqual(Exit.succeed({ expression: "1+1" }));
    expect(decode({ expression: "\n1+1\n" })).toEqual(Exit.succeed({ expression: "1+1" }));
  });

  it("rejects a blank expression", () => {
    expect(Exit.isFailure(decode({ expression: " \n " }))).toBe(true);
  });
});

describe("PreviewAutomationTypeInput and PreviewAutomationFillInput", () => {
  const decodeType = Schema.decodeUnknownExit(PreviewAutomationTypeInput);
  const decodeFill = Schema.decodeUnknownExit(PreviewAutomationFillInput);
  const ref = SecretRef.make("secret-ref:0123456789abcdef0123456789abcdef");

  it("accepts either plaintext text or secretRef", () => {
    expect(Exit.isSuccess(decodeType({ locator: "#pw", text: "hello" }))).toBe(true);
    expect(Exit.isSuccess(decodeType({ locator: "#pw", secretRef: ref }))).toBe(true);
    expect(Exit.isSuccess(decodeFill({ locator: "#pw", secretRef: ref, clear: true }))).toBe(true);
  });

  it("rejects both text and secretRef, or neither", () => {
    expect(Exit.isFailure(decodeType({ locator: "#pw" }))).toBe(true);
    expect(Exit.isFailure(decodeType({ locator: "#pw", text: "hello", secretRef: ref }))).toBe(
      true,
    );
    expect(Exit.isFailure(decodeFill({ locator: "#pw" }))).toBe(true);
    expect(Exit.isFailure(decodeFill({ locator: "#pw", text: "hello", secretRef: ref }))).toBe(
      true,
    );
  });
});

describe("PreviewAutomationInspectInput", () => {
  const decode = Schema.decodeUnknownExit(PreviewAutomationInspectInput);

  it("accepts valid inputs for every inspect kind", () => {
    expect(Exit.isSuccess(decode({ kind: "css_rules", locator: "#hero" }))).toBe(true);
    expect(Exit.isSuccess(decode({ kind: "style", targets: ["#a", "#b"], preset: "box" }))).toBe(
      true,
    );
    expect(Exit.isSuccess(decode({ kind: "layout", selector: ".card" }))).toBe(true);
    expect(Exit.isSuccess(decode({ kind: "markdown", maxChars: 2000, offset: 0 }))).toBe(true);
    expect(Exit.isSuccess(decode({ kind: "perf", durationMs: 250 }))).toBe(true);
  });

  it("rejects missing required targets or conflicting locator/selector", () => {
    expect(Exit.isFailure(decode({ kind: "css_rules" }))).toBe(true);
    expect(Exit.isFailure(decode({ kind: "style" }))).toBe(true);
    expect(Exit.isFailure(decode({ kind: "layout" }))).toBe(true);
    expect(Exit.isFailure(decode({ kind: "css_rules", locator: "#hero", selector: "#hero" }))).toBe(
      true,
    );
  });
});
