/**
 * Stage 3 Output Hygiene: priority-ordered byte budget shedding, dynamic untrusted
 * Markdown backtick fencing, lone-surrogate sanitization, and action receipts.
 */

import type { CuaActionOutcome, CuaSurface } from "../contract.ts";
import type { OutcomeSettleResult } from "./OutcomeSettler.ts";

export type OutputSectionName =
  | "accessibilityTree"
  | "actionTimeline"
  | "consoleEntries"
  | "networkEntries"
  | "visibleText";

export const OUTPUT_SHEDDING_PRIORITY: ReadonlyArray<OutputSectionName> = [
  "actionTimeline",
  "networkEntries",
  "consoleEntries",
  "visibleText",
  "accessibilityTree",
];

const RENDER_SECTION_ORDER: ReadonlyArray<OutputSectionName> = [
  "accessibilityTree",
  "visibleText",
  "consoleEntries",
  "networkEntries",
  "actionTimeline",
];

const SECTION_HEADINGS: Readonly<Record<OutputSectionName, string>> = {
  accessibilityTree: "### Accessibility Tree",
  visibleText: "### Visible Text",
  consoleEntries: "### Console",
  networkEntries: "### Network",
  actionTimeline: "### Action Timeline",
};

export interface OutputSectionsInput {
  readonly actionTimeline?: string | undefined;
  readonly networkEntries?: string | undefined;
  readonly consoleEntries?: string | undefined;
  readonly visibleText?: string | undefined;
  readonly accessibilityTree?: string | undefined;
}

export interface ShedOutputOptions {
  readonly artifactSpillPath?: string | undefined;
}

export interface ShedOutputResult {
  readonly text: string;
  readonly sections: Partial<Record<OutputSectionName, string>>;
  readonly totalBytes: number;
  readonly maxBytes: number;
  readonly originalBytes: number;
  readonly omittedSections: ReadonlyArray<OutputSectionName>;
  readonly truncatedSections: ReadonlyArray<OutputSectionName>;
  readonly artifactSpillPath?: string | undefined;
}

export interface ActionReceiptMeta {
  readonly action?: string | undefined;
  readonly surface?: CuaSurface | undefined;
  readonly targetId?: string | undefined;
  readonly controlGeneration?: number | undefined;
  readonly observationRevision?: number | undefined;
  readonly rootId?: string | undefined;
  readonly committedSteps?: number | undefined;
  readonly totalSteps?: number | undefined;
  readonly failedStepIndex?: number | undefined;
  readonly ambiguousStepIndex?: number | undefined;
  readonly settle?: OutcomeSettleResult | undefined;
  readonly newErrors?: ReadonlyArray<string> | undefined;
}

const utf8Encoder = new TextEncoder();

export function utf8ByteLength(text: string): number {
  return utf8Encoder.encode(text).byteLength;
}

export function sanitizeSurrogates(text: string): string {
  if (text.length === 0) return text;
  if (typeof text.toWellFormed === "function") {
    return text.toWellFormed();
  }
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += text.slice(i, i + 2);
        i += 1;
      } else {
        out += "\uFFFD";
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      out += "\uFFFD";
    } else {
      out += text[i] ?? "";
    }
  }
  return out;
}

export function fenceUntrusted(text: string, infoString = ""): string {
  const safe = sanitizeSurrogates(text);
  const safeInfo = sanitizeSurrogates(infoString).replace(/[`\r\n]/gu, "");
  let longestRun = 0;
  for (const match of safe.matchAll(/`+/gu)) {
    const runLen = match[0].length;
    if (runLen > longestRun) {
      longestRun = runLen;
    }
  }
  const fence = "`".repeat(Math.max(3, longestRun + 1));
  if (safe.length === 0) {
    return `${fence}${safeInfo}\n${fence}`;
  }
  return `${fence}${safeInfo}\n${safe}\n${fence}`;
}

function truncateUtf8OnLineBoundary(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  if (utf8ByteLength(text) <= maxBytes) return text;

  const lines = text.split("\n");
  const kept: string[] = [];
  let usedBytes = 0;

  for (const line of lines) {
    const prefix = kept.length > 0 ? "\n" : "";
    const lineBytes = utf8ByteLength(prefix + line);
    if (usedBytes + lineBytes <= maxBytes) {
      kept.push(line);
      usedBytes += lineBytes;
      continue;
    }
    if (kept.length === 0) {
      let sliced = "";
      let sliceBytes = 0;
      for (const ch of line) {
        const chBytes = utf8ByteLength(ch);
        if (sliceBytes + chBytes > maxBytes) break;
        sliced += ch;
        sliceBytes += chBytes;
      }
      return sliced;
    }
    break;
  }

  return kept.join("\n");
}

function renderSections(
  active: Partial<Record<OutputSectionName, string>>,
  omitted: ReadonlyArray<OutputSectionName>,
  truncated: ReadonlyArray<OutputSectionName>,
  artifactSpillPath: string | undefined,
): string {
  const blocks: string[] = [];
  for (const name of RENDER_SECTION_ORDER) {
    const content = active[name];
    if (content !== undefined && content.length > 0) {
      blocks.push(`${SECTION_HEADINGS[name]}\n${content}`);
    }
  }

  if (omitted.length > 0 || truncated.length > 0) {
    const notes: string[] = [];
    if (omitted.length > 0) notes.push(`omitted: ${omitted.join(", ")}`);
    if (truncated.length > 0) notes.push(`truncated: ${truncated.join(", ")}`);
    if (artifactSpillPath !== undefined) {
      notes.push(`full output: ${sanitizeSurrogates(artifactSpillPath)}`);
    }
    blocks.push(`[${notes.join("; ")}]`);
  }

  return blocks.join("\n\n");
}

export function shedOutputToBudget(
  sections: OutputSectionsInput,
  maxBytes = 20_000,
  options?: ShedOutputOptions,
): ShedOutputResult {
  const budget = Math.max(0, Math.floor(maxBytes));
  const active: Partial<Record<OutputSectionName, string>> = {};

  for (const name of RENDER_SECTION_ORDER) {
    const raw = sections[name];
    if (raw !== undefined && raw.length > 0) {
      active[name] = sanitizeSurrogates(raw);
    }
  }

  const artifactSpillPath =
    options?.artifactSpillPath !== undefined
      ? sanitizeSurrogates(options.artifactSpillPath)
      : undefined;

  const initialText = renderSections(active, [], [], artifactSpillPath);
  const originalBytes = utf8ByteLength(initialText);

  if (originalBytes <= budget) {
    return {
      text: initialText,
      sections: { ...active },
      totalBytes: originalBytes,
      maxBytes: budget,
      originalBytes,
      omittedSections: [],
      truncatedSections: [],
      ...(artifactSpillPath !== undefined ? { artifactSpillPath } : {}),
    };
  }

  const omittedSections: OutputSectionName[] = [];
  const truncatedSections: OutputSectionName[] = [];

  for (const candidate of OUTPUT_SHEDDING_PRIORITY) {
    if (candidate === "accessibilityTree") {
      break;
    }
    if (active[candidate] === undefined) {
      continue;
    }
    delete active[candidate];
    omittedSections.push(candidate);

    const rendered = renderSections(active, omittedSections, truncatedSections, artifactSpillPath);
    const bytes = utf8ByteLength(rendered);
    if (bytes <= budget) {
      return {
        text: rendered,
        sections: { ...active },
        totalBytes: bytes,
        maxBytes: budget,
        originalBytes,
        omittedSections,
        truncatedSections,
        ...(artifactSpillPath !== undefined ? { artifactSpillPath } : {}),
      };
    }
  }

  if (active.accessibilityTree !== undefined) {
    truncatedSections.push("accessibilityTree");
    const overheadText = renderSections(
      { ...active, accessibilityTree: " " },
      omittedSections,
      truncatedSections,
      artifactSpillPath,
    );
    const overheadBytes = Math.max(0, utf8ByteLength(overheadText) - 1);
    const availableForTree = Math.max(0, budget - overheadBytes);

    if (availableForTree > 0) {
      active.accessibilityTree = truncateUtf8OnLineBoundary(
        active.accessibilityTree,
        availableForTree,
      );
    } else {
      delete active.accessibilityTree;
      truncatedSections.pop();
      omittedSections.push("accessibilityTree");
    }
  }

  let finalText = renderSections(active, omittedSections, truncatedSections, artifactSpillPath);
  if (utf8ByteLength(finalText) > budget) {
    finalText = truncateUtf8OnLineBoundary(finalText, budget);
  }

  return {
    text: finalText,
    sections: { ...active },
    totalBytes: utf8ByteLength(finalText),
    maxBytes: budget,
    originalBytes,
    omittedSections,
    truncatedSections,
    ...(artifactSpillPath !== undefined ? { artifactSpillPath } : {}),
  };
}

export function formatActionReceipt(outcome: CuaActionOutcome, meta?: ActionReceiptMeta): string {
  const headerParts: string[] = [`status=${outcome.status}`];

  if (outcome.status === "refused") {
    headerParts.push(`code=${outcome.refusalCode}`, "retryable=false");
  } else if (outcome.status === "partial") {
    headerParts.push("retryable=false");
  } else if (outcome.status === "unknown") {
    headerParts.push(`reason=${outcome.reason}`, "prohibitAutoRetry=true");
  }

  if (meta?.action !== undefined) headerParts.push(`action=${sanitizeSurrogates(meta.action)}`);
  if (meta?.surface !== undefined) headerParts.push(`surface=${meta.surface}`);
  if (meta?.targetId !== undefined) headerParts.push(`target=${sanitizeSurrogates(meta.targetId)}`);
  if (meta?.controlGeneration !== undefined) headerParts.push(`gen=${meta.controlGeneration}`);
  if (meta?.observationRevision !== undefined) headerParts.push(`rev=${meta.observationRevision}`);
  if (meta?.rootId !== undefined) headerParts.push(`root=${sanitizeSurrogates(meta.rootId)}`);
  if (meta?.committedSteps !== undefined) {
    const stepsPart =
      meta.totalSteps !== undefined
        ? `${meta.committedSteps}/${meta.totalSteps}`
        : String(meta.committedSteps);
    headerParts.push(`committed=${stepsPart}`);
  }
  if (meta?.failedStepIndex !== undefined) headerParts.push(`failedStep=${meta.failedStepIndex}`);
  if (meta?.ambiguousStepIndex !== undefined) {
    headerParts.push(`ambiguousStep=${meta.ambiguousStepIndex}`);
  }
  if (outcome.nativeStatus !== undefined) {
    headerParts.push(`nativeStatus=${sanitizeSurrogates(outcome.nativeStatus)}`);
  }
  if (outcome.nativeCode !== undefined) {
    headerParts.push(`nativeCode=${sanitizeSurrogates(outcome.nativeCode)}`);
  }
  if (meta?.settle !== undefined) {
    headerParts.push(
      `settledBy=${meta.settle.settledBy}`,
      `totalMs=${Math.round(meta.settle.totalMs)}`,
    );
  }

  const lines: string[] = [`RECEIPT ${headerParts.join(" ")}`];

  if (outcome.message !== undefined && outcome.message.length > 0) {
    lines.push(sanitizeSurrogates(outcome.message));
  }

  if (meta?.newErrors !== undefined && meta.newErrors.length > 0) {
    lines.push("### New errors");
    for (const err of meta.newErrors) {
      lines.push(`- ${sanitizeSurrogates(err)}`);
    }
  }

  return lines.join("\n");
}
