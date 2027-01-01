import type { Page } from "playwright-core";

import { requireTargetLocator, type TargetInput } from "./target.ts";

export interface UnifiedDiffOptions {
  readonly context?: number | undefined;
  readonly baselineLabel?: string | undefined;
  readonly currentLabel?: string | undefined;
  readonly maxLines?: number | undefined;
}

export interface TextDiffOptions extends UnifiedDiffOptions {
  readonly label?: string | undefined;
  readonly normalize?: boolean | undefined;
}

export interface TextDiffResult {
  readonly equal: boolean;
  readonly patch: string;
  readonly expected: string;
  readonly actual: string;
  readonly truncated: boolean;
}

export interface DomSnapshotOptions {
  readonly target?: TargetInput | undefined;
  readonly stripScripts?: boolean | undefined;
  readonly stripStyles?: boolean | undefined;
  readonly normalize?: "light" | "none" | undefined;
  readonly timeoutMs?: number | undefined;
}

export interface DomDiffOptions extends DomSnapshotOptions {
  readonly maxDiffLines?: number | undefined;
  readonly context?: number | undefined;
}

export interface DomDiffResult {
  readonly equal: boolean;
  readonly patch: string;
  readonly current: string;
  readonly truncated: boolean;
}

export interface AriaSnapshotOptions {
  readonly target?: TargetInput | undefined;
  readonly mode?: "ai" | "default" | undefined;
  readonly depth?: number | undefined;
  readonly boxes?: boolean | undefined;
  readonly timeoutMs?: number | undefined;
}

export interface AriaDiffOptions extends AriaSnapshotOptions {
  readonly maxDiffLines?: number | undefined;
  readonly context?: number | undefined;
}

export interface AriaDiffResult {
  readonly equal: boolean;
  readonly patch: string;
  readonly current: string;
  readonly truncated: boolean;
}

interface DiffOp {
  readonly type: "equal" | "delete" | "insert";
  readonly line: string;
}

const MAX_MYERS_DISTANCE = 4096;

export function normalizeSnapshotText(text: string): string {
  return text.replace(/\r\n?/g, "\n").trim();
}

export function normalizeDomHtml(
  html: string,
  options?: {
    readonly stripScripts?: boolean | undefined;
    readonly stripStyles?: boolean | undefined;
    readonly normalize?: "light" | "none" | undefined;
  },
): string {
  let result = html;
  if (options?.stripScripts !== false) {
    result = result.replace(/<script[\s\S]*?<\/script>/gi, "");
  }
  if (options?.stripStyles === true) {
    result = result.replace(/<style[\s\S]*?<\/style>/gi, "");
  }
  if (options?.normalize !== "none") {
    result = result.replace(/\sstyle=""/g, "");
    result = normalizeSnapshotText(result)
      .split("\n")
      .map((line) => line.trimEnd())
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }
  return result;
}

function splitLines(text: string): string[] {
  return text.length === 0 ? [] : text.split("\n");
}

function computeLineOps(
  expectedLines: ReadonlyArray<string>,
  actualLines: ReadonlyArray<string>,
): DiffOp[] {
  const n = expectedLines.length;
  const m = actualLines.length;
  if (n === 0) {
    return actualLines.map((line) => ({ type: "insert", line }));
  }
  if (m === 0) {
    return expectedLines.map((line) => ({ type: "delete", line }));
  }

  // Trim identical prefix and suffix first to shrink the Myers search space.
  let prefix = 0;
  const minLen = Math.min(n, m);
  while (prefix < minLen && expectedLines[prefix] === actualLines[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    expectedLines[n - 1 - suffix] === actualLines[m - 1 - suffix]
  ) {
    suffix++;
  }

  const a = expectedLines.slice(prefix, n - suffix);
  const b = actualLines.slice(prefix, m - suffix);
  const aLen = a.length;
  const bLen = b.length;

  const ops: DiffOp[] = [];
  for (let i = 0; i < prefix; i++) {
    const line = expectedLines[i];
    if (line !== undefined) ops.push({ type: "equal", line });
  }

  if (aLen === 0) {
    for (const line of b) ops.push({ type: "insert", line });
  } else if (bLen === 0) {
    for (const line of a) ops.push({ type: "delete", line });
  } else {
    const middleOps = myersDiff(a, b);
    for (const op of middleOps) ops.push(op);
  }

  for (let i = n - suffix; i < n; i++) {
    const line = expectedLines[i];
    if (line !== undefined) ops.push({ type: "equal", line });
  }
  return ops;
}

function myersDiff(a: ReadonlyArray<string>, b: ReadonlyArray<string>): DiffOp[] {
  const n = a.length;
  const m = b.length;
  const max = Math.min(n + m, MAX_MYERS_DISTANCE);
  const offset = max;
  const v = new Int32Array(2 * max + 1);
  const trace: Int32Array[] = [];

  let found = false;
  for (let d = 0; d <= max; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && (v[offset + k - 1] ?? 0) < (v[offset + k + 1] ?? 0))) {
        x = v[offset + k + 1] ?? 0;
      } else {
        x = (v[offset + k - 1] ?? 0) + 1;
      }
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        trace.push(v.slice());
        found = true;
        break;
      }
    }
    if (found) break;
    trace.push(v.slice());
  }

  if (!found) {
    return [
      ...a.map((line): DiffOp => ({ type: "delete", line })),
      ...b.map((line): DiffOp => ({ type: "insert", line })),
    ];
  }

  const reversed: DiffOp[] = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d > 0; d--) {
    const vPrev = trace[d - 1];
    if (!vPrev) break;
    const k = x - y;
    const prevK =
      k === -d || (k !== d && (vPrev[offset + k - 1] ?? 0) < (vPrev[offset + k + 1] ?? 0))
        ? k + 1
        : k - 1;
    const prevX = vPrev[offset + prevK] ?? 0;
    const prevY = prevX - prevK;

    while (x > prevX && y > prevY) {
      const line = a[x - 1];
      if (line !== undefined) reversed.push({ type: "equal", line });
      x--;
      y--;
    }

    if (x === prevX) {
      const line = b[prevY];
      if (line !== undefined) reversed.push({ type: "insert", line });
    } else {
      const line = a[prevX];
      if (line !== undefined) reversed.push({ type: "delete", line });
    }
    x = prevX;
    y = prevY;
  }

  while (x > 0 && y > 0) {
    const line = a[x - 1];
    if (line !== undefined) reversed.push({ type: "equal", line });
    x--;
    y--;
  }

  return reversed.reverse();
}

export function createUnifiedPatch(
  label: string,
  expected: string,
  actual: string,
  options?: UnifiedDiffOptions,
): { readonly patch: string; readonly truncated: boolean } {
  const context = Math.max(0, options?.context ?? 3);
  const baselineLabel = options?.baselineLabel ?? "baseline";
  const currentLabel = options?.currentLabel ?? "current";
  const expectedLines = splitLines(expected);
  const actualLines = splitLines(actual);
  const ops = computeLineOps(expectedLines, actualLines);

  const changeIndices: number[] = [];
  for (let i = 0; i < ops.length; i++) {
    if (ops[i]?.type !== "equal") changeIndices.push(i);
  }

  const lines: string[] = [
    `Index: ${label}`,
    "===================================================================",
    `--- ${label}\t${baselineLabel}`,
    `+++ ${label}\t${currentLabel}`,
  ];

  if (changeIndices.length > 0) {
    const oldLineBeforeOp: number[] = [];
    const newLineBeforeOp: number[] = [];
    let oldLine = 1;
    let newLine = 1;
    for (const op of ops) {
      oldLineBeforeOp.push(oldLine);
      newLineBeforeOp.push(newLine);
      if (op.type !== "insert") oldLine++;
      if (op.type !== "delete") newLine++;
    }

    let groupIndex = 0;
    while (groupIndex < changeIndices.length) {
      const firstChange = changeIndices[groupIndex] ?? 0;
      let lastChange = firstChange;
      while (groupIndex + 1 < changeIndices.length) {
        const nextChange = changeIndices[groupIndex + 1] ?? lastChange;
        if (nextChange - lastChange <= context * 2 + 1) {
          lastChange = nextChange;
          groupIndex++;
        } else {
          break;
        }
      }
      groupIndex++;

      const hunkStart = Math.max(0, firstChange - context);
      const hunkEnd = Math.min(ops.length - 1, lastChange + context);

      let oldCount = 0;
      let newCount = 0;
      const hunkBody: string[] = [];
      for (let i = hunkStart; i <= hunkEnd; i++) {
        const op = ops[i];
        if (!op) continue;
        if (op.type === "equal") {
          oldCount++;
          newCount++;
          hunkBody.push(` ${op.line}`);
        } else if (op.type === "delete") {
          oldCount++;
          hunkBody.push(`-${op.line}`);
        } else {
          newCount++;
          hunkBody.push(`+${op.line}`);
        }
      }

      const rawOldStart = oldLineBeforeOp[hunkStart] ?? 1;
      const rawNewStart = newLineBeforeOp[hunkStart] ?? 1;
      const oldStart = oldCount === 0 ? Math.max(0, rawOldStart - 1) : rawOldStart;
      const newStart = newCount === 0 ? Math.max(0, rawNewStart - 1) : rawNewStart;
      lines.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
      for (const bodyLine of hunkBody) lines.push(bodyLine);
    }
  }

  const maxLines = options?.maxLines;
  if (maxLines !== undefined && maxLines > 0 && lines.length > maxLines) {
    return {
      patch: `${lines.slice(0, maxLines).join("\n")}\n...`,
      truncated: true,
    };
  }
  return {
    patch: lines.join("\n"),
    truncated: false,
  };
}

export function diffTextBaseline(
  expectedRaw: string,
  actualRaw: string,
  options?: TextDiffOptions,
): TextDiffResult {
  const shouldNormalize = options?.normalize !== false;
  const expected = shouldNormalize ? normalizeSnapshotText(expectedRaw) : expectedRaw;
  const actual = shouldNormalize ? normalizeSnapshotText(actualRaw) : actualRaw;

  if (expected === actual) {
    return {
      equal: true,
      patch: "",
      expected,
      actual,
      truncated: false,
    };
  }

  const { patch, truncated } = createUnifiedPatch(options?.label ?? "snapshot", expected, actual, {
    context: options?.context,
    baselineLabel: options?.baselineLabel,
    currentLabel: options?.currentLabel,
    maxLines: options?.maxLines ?? 120,
  });

  return {
    equal: false,
    patch,
    expected,
    actual,
    truncated,
  };
}

export async function captureDomSnapshot(
  page: Page,
  options?: DomSnapshotOptions,
): Promise<string> {
  let html: string;
  if (options?.target !== undefined) {
    const resolved = await requireTargetLocator(page, options.target, {
      timeoutMs: options.timeoutMs,
    });
    html = await resolved.locator.evaluate((el) => (el as HTMLElement).outerHTML);
  } else {
    html = await page.evaluate(() => document.documentElement.outerHTML);
  }

  return normalizeDomHtml(html, {
    stripScripts: options?.stripScripts !== false,
    stripStyles: options?.stripStyles === true,
    normalize: options?.normalize ?? "light",
  });
}

export async function diffDomSnapshot(
  page: Page,
  baseline: string,
  options?: DomDiffOptions,
): Promise<DomDiffResult> {
  const current = await captureDomSnapshot(page, options);
  const result = diffTextBaseline(baseline, current, {
    label: "dom-snapshot",
    context: options?.context,
    maxLines: options?.maxDiffLines ?? 120,
  });
  return {
    equal: result.equal,
    patch: result.patch,
    current,
    truncated: result.truncated,
  };
}

export async function captureAriaSnapshot(
  page: Page,
  options?: AriaSnapshotOptions,
): Promise<string> {
  const snapshotOptions = {
    ...(options?.mode !== undefined ? { mode: options.mode } : {}),
    ...(options?.depth !== undefined ? { depth: options.depth } : {}),
    ...(options?.boxes !== undefined ? { boxes: options.boxes } : {}),
    ...(options?.timeoutMs !== undefined ? { timeout: options.timeoutMs } : {}),
  };

  if (options?.target !== undefined) {
    const resolved = await requireTargetLocator(page, options.target, {
      timeoutMs: options.timeoutMs,
    });
    return await resolved.locator.ariaSnapshot(snapshotOptions);
  }

  return await page.ariaSnapshot(snapshotOptions);
}

export async function diffAriaSnapshot(
  page: Page,
  baseline: string,
  options?: AriaDiffOptions,
): Promise<AriaDiffResult> {
  const current = await captureAriaSnapshot(page, options);
  const result = diffTextBaseline(baseline, current, {
    label: "aria-snapshot",
    context: options?.context,
    maxLines: options?.maxDiffLines ?? 120,
  });
  return {
    equal: result.equal,
    patch: result.patch,
    current,
    truncated: result.truncated,
  };
}
