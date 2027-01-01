import type { Locator, Page } from "playwright-core";

import { requireTargetLocator, type TargetInput } from "./target.ts";

export const STYLE_PRESETS = {
  typography: [
    "font-family",
    "font-size",
    "font-weight",
    "font-style",
    "line-height",
    "letter-spacing",
    "text-transform",
    "text-decoration",
    "text-align",
    "color",
  ],
  box: [
    "display",
    "position",
    "margin-top",
    "margin-right",
    "margin-bottom",
    "margin-left",
    "padding-top",
    "padding-right",
    "padding-bottom",
    "padding-left",
    "border-top-width",
    "border-right-width",
    "border-bottom-width",
    "border-left-width",
    "border-top-style",
    "border-right-style",
    "border-bottom-style",
    "border-left-style",
    "border-top-color",
    "border-right-color",
    "border-bottom-color",
    "border-left-color",
    "background-color",
    "background",
    "box-shadow",
    "opacity",
    "overflow",
    "overflow-x",
    "overflow-y",
  ],
  layout: [
    "width",
    "height",
    "min-width",
    "min-height",
    "max-width",
    "max-height",
    "flex",
    "flex-direction",
    "flex-wrap",
    "justify-content",
    "align-items",
    "align-content",
    "align-self",
    "gap",
    "row-gap",
    "column-gap",
    "grid-template-columns",
    "grid-template-rows",
    "grid-auto-flow",
    "grid-auto-columns",
    "grid-auto-rows",
  ],
  codeblock: [
    "font-family",
    "font-size",
    "line-height",
    "white-space",
    "tab-size",
    "overflow-x",
    "background-color",
    "border-radius",
    "color",
  ],
} as const;

export type StylePreset = keyof typeof STYLE_PRESETS;

export interface LayoutMetrics {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
  readonly scrollWidth: number;
  readonly scrollHeight: number;
  readonly clientWidth: number;
  readonly clientHeight: number;
}

export interface CapturedTarget {
  readonly target: string;
  readonly element?: string | undefined;
  readonly tag?: string | undefined;
  readonly id?: string | null | undefined;
  readonly className?: string | null | undefined;
  readonly text?: string | null | undefined;
  readonly styles?: Readonly<Record<string, string>> | undefined;
  readonly layout?: LayoutMetrics | undefined;
}

export interface StyleSnapshot {
  readonly createdAt: string;
  readonly url: string;
  readonly preset: StylePreset | "custom";
  readonly properties: ReadonlyArray<string>;
  readonly targets: ReadonlyArray<CapturedTarget>;
}

export interface LayoutSnapshot {
  readonly createdAt: string;
  readonly url: string;
  readonly targets: ReadonlyArray<CapturedTarget>;
}

export interface SnapshotDiffEntry {
  readonly target: string;
  readonly type: "missing" | "extra" | "style" | "layout";
  readonly message?: string | undefined;
  readonly property?: string | undefined;
  readonly expected?: string | number | undefined;
  readonly actual?: string | number | undefined;
}

export interface StyleSnapshotOptions {
  readonly targets: ReadonlyArray<TargetInput>;
  readonly properties?: ReadonlyArray<string> | undefined;
  readonly preset?: StylePreset | undefined;
  readonly includeLayout?: boolean | undefined;
  readonly includeText?: boolean | undefined;
  readonly timeoutMs?: number | undefined;
}

export interface LayoutSnapshotOptions {
  readonly targets: ReadonlyArray<TargetInput>;
  readonly includeText?: boolean | undefined;
  readonly timeoutMs?: number | undefined;
}

export interface StyleDiffOptions extends StyleSnapshotOptions {
  readonly maxDiffs?: number | undefined;
}

export interface LayoutDiffOptions extends LayoutSnapshotOptions {
  readonly maxDiffs?: number | undefined;
}

export interface StyleDiffResult {
  readonly equal: boolean;
  readonly diffs: ReadonlyArray<SnapshotDiffEntry>;
  readonly snapshot: StyleSnapshot;
  readonly summary: string;
}

export interface LayoutDiffResult {
  readonly equal: boolean;
  readonly diffs: ReadonlyArray<SnapshotDiffEntry>;
  readonly snapshot: LayoutSnapshot;
  readonly summary: string;
}

const LAYOUT_METRIC_KEYS: ReadonlyArray<keyof LayoutMetrics> = [
  "x",
  "y",
  "width",
  "height",
  "top",
  "right",
  "bottom",
  "left",
  "scrollWidth",
  "scrollHeight",
  "clientWidth",
  "clientHeight",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseLayoutMetrics(raw: unknown): LayoutMetrics {
  if (!isRecord(raw)) {
    throw new Error("Invalid snapshot payload: layout must be an object.");
  }
  const parsed: Record<string, number> = {};
  for (const key of LAYOUT_METRIC_KEYS) {
    const value = raw[key];
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new Error(`Invalid snapshot payload: layout.${key} must be a finite number.`);
    }
    parsed[key] = value;
  }
  return parsed as unknown as LayoutMetrics;
}

function parseSnapshotTargets(snapshot: unknown): CapturedTarget[] {
  if (!isRecord(snapshot)) {
    throw new Error("Invalid snapshot payload: expected an object.");
  }
  if (snapshot.targets === undefined) return [];
  if (!Array.isArray(snapshot.targets)) {
    throw new Error("Invalid snapshot payload: targets must be an array.");
  }

  return snapshot.targets.map((entry, index) => {
    if (!isRecord(entry) || typeof entry.target !== "string") {
      throw new Error(`Invalid snapshot payload: targets[${index}].target must be a string.`);
    }
    let styles: Record<string, string> | undefined;
    if (entry.styles !== undefined) {
      if (!isRecord(entry.styles)) {
        throw new Error(`Invalid snapshot payload: targets[${index}].styles must be a record.`);
      }
      styles = {};
      for (const [key, value] of Object.entries(entry.styles)) {
        if (typeof value !== "string") {
          throw new Error(
            `Invalid snapshot payload: targets[${index}].styles.${key} must be a string.`,
          );
        }
        styles[key] = value;
      }
    }
    const layout = entry.layout !== undefined ? parseLayoutMetrics(entry.layout) : undefined;
    return {
      target: entry.target,
      ...(typeof entry.element === "string" ? { element: entry.element } : {}),
      ...(typeof entry.tag === "string" ? { tag: entry.tag } : {}),
      ...(styles !== undefined ? { styles } : {}),
      ...(layout !== undefined ? { layout } : {}),
    };
  });
}

export function resolveStyleProperties(options?: {
  readonly preset?: StylePreset | undefined;
  readonly properties?: ReadonlyArray<string> | undefined;
}): string[] {
  const presetProps = options?.preset ? STYLE_PRESETS[options.preset] : [];
  const combined = [...new Set([...(options?.properties ?? []), ...presetProps])];
  if (combined.length > 0) return combined;
  return [...STYLE_PRESETS.typography];
}

async function collectForTarget(
  locator: Locator,
  target: string,
  element: string | undefined,
  props: ReadonlyArray<string>,
  includeLayout: boolean,
  includeText: boolean,
): Promise<CapturedTarget> {
  const payload = await locator.evaluate(
    (el, args) => {
      const htmlEl = el as HTMLElement;
      const computed = window.getComputedStyle(htmlEl);
      const styles: Record<string, string> = {};
      for (const prop of args.props) {
        styles[prop] = computed.getPropertyValue(prop);
      }
      const rect = htmlEl.getBoundingClientRect();
      const layout = {
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        left: rect.left,
        scrollWidth: htmlEl.scrollWidth,
        scrollHeight: htmlEl.scrollHeight,
        clientWidth: htmlEl.clientWidth,
        clientHeight: htmlEl.clientHeight,
      };
      return {
        tag: htmlEl.tagName,
        id: htmlEl.id || null,
        className: typeof htmlEl.className === "string" ? htmlEl.className : null,
        text: args.includeText ? (htmlEl.textContent ?? "").trim().slice(0, 200) : null,
        styles: args.props.length > 0 ? styles : undefined,
        layout: args.includeLayout ? layout : undefined,
      };
    },
    { props: [...props], includeLayout, includeText },
  );

  return {
    target,
    ...(element !== undefined ? { element } : {}),
    tag: payload.tag,
    id: payload.id,
    className: payload.className,
    text: payload.text,
    ...(payload.styles !== undefined ? { styles: payload.styles } : {}),
    ...(payload.layout !== undefined ? { layout: payload.layout } : {}),
  };
}

export function diffStyleSnapshots(expected: unknown, actual: unknown): SnapshotDiffEntry[] {
  const diffs: SnapshotDiffEntry[] = [];
  const expectedByTarget = new Map(
    parseSnapshotTargets(expected).map((target) => [target.target, target]),
  );
  const actualByTarget = new Map(
    parseSnapshotTargets(actual).map((target) => [target.target, target]),
  );

  for (const [target, expectedTarget] of expectedByTarget.entries()) {
    const actualTarget = actualByTarget.get(target);
    if (!actualTarget) {
      diffs.push({ target, type: "missing", message: "Target missing in current snapshot" });
      continue;
    }
    const expectedStyles = expectedTarget.styles ?? {};
    const actualStyles = actualTarget.styles ?? {};
    for (const key of Object.keys(expectedStyles)) {
      if (expectedStyles[key] !== actualStyles[key]) {
        diffs.push({
          target,
          type: "style",
          property: key,
          expected: expectedStyles[key],
          actual: actualStyles[key],
        });
      }
    }
  }

  for (const target of actualByTarget.keys()) {
    if (!expectedByTarget.has(target)) {
      diffs.push({ target, type: "extra", message: "Target missing in baseline snapshot" });
    }
  }

  return diffs;
}

export function diffLayoutSnapshots(expected: unknown, actual: unknown): SnapshotDiffEntry[] {
  const diffs: SnapshotDiffEntry[] = [];
  const expectedByTarget = new Map(
    parseSnapshotTargets(expected).map((target) => [target.target, target]),
  );
  const actualByTarget = new Map(
    parseSnapshotTargets(actual).map((target) => [target.target, target]),
  );

  for (const [target, expectedTarget] of expectedByTarget.entries()) {
    const actualTarget = actualByTarget.get(target);
    if (!actualTarget) {
      diffs.push({ target, type: "missing", message: "Target missing in current snapshot" });
      continue;
    }
    const expectedLayout: Partial<LayoutMetrics> = expectedTarget.layout ?? {};
    const actualLayout: Partial<LayoutMetrics> = actualTarget.layout ?? {};
    for (const key of Object.keys(expectedLayout) as Array<keyof LayoutMetrics>) {
      if (expectedLayout[key] !== actualLayout[key]) {
        diffs.push({
          target,
          type: "layout",
          property: key,
          expected: expectedLayout[key],
          actual: actualLayout[key],
        });
      }
    }
  }

  for (const target of actualByTarget.keys()) {
    if (!expectedByTarget.has(target)) {
      diffs.push({ target, type: "extra", message: "Target missing in baseline snapshot" });
    }
  }

  return diffs;
}

export async function snapshotStyle(
  page: Page,
  options: StyleSnapshotOptions,
): Promise<StyleSnapshot> {
  const properties = resolveStyleProperties(options);
  const preset = options.preset ?? (options.properties?.length ? "custom" : "typography");
  const resolvedTargets = await Promise.all(
    options.targets.map((input) =>
      requireTargetLocator(page, input, { timeoutMs: options.timeoutMs }),
    ),
  );
  const targets = await Promise.all(
    resolvedTargets.map(({ locator, target, element }) =>
      collectForTarget(
        locator,
        target,
        element,
        properties,
        options.includeLayout === true,
        options.includeText === true,
      ),
    ),
  );

  return {
    // oxlint-disable-next-line effecttsgo/global-date -- Decoupled pure playwright-core library avoids Effect runtime dependency.
    createdAt: new Date().toISOString(),
    url: page.url(),
    preset,
    properties,
    targets,
  };
}

export async function snapshotLayout(
  page: Page,
  options: LayoutSnapshotOptions,
): Promise<LayoutSnapshot> {
  const resolvedTargets = await Promise.all(
    options.targets.map((input) =>
      requireTargetLocator(page, input, { timeoutMs: options.timeoutMs }),
    ),
  );
  const targets = await Promise.all(
    resolvedTargets.map(({ locator, target, element }) =>
      collectForTarget(locator, target, element, [], true, options.includeText === true),
    ),
  );

  return {
    // oxlint-disable-next-line effecttsgo/global-date -- Decoupled pure playwright-core library avoids Effect runtime dependency.
    createdAt: new Date().toISOString(),
    url: page.url(),
    targets,
  };
}

function parseBaselineInput(baseline: unknown): unknown {
  if (typeof baseline === "string") {
    return JSON.parse(baseline) as unknown;
  }
  return baseline;
}

function formatDiffSummary(
  label: string,
  diffs: ReadonlyArray<SnapshotDiffEntry>,
  maxDiffs: number,
): string {
  if (diffs.length === 0) {
    return `${label} snapshot matches baseline.`;
  }
  const excerpt = diffs
    .slice(0, maxDiffs)
    .map((entry) => JSON.stringify(entry))
    .join("\n");
  return `${label} snapshot differs from baseline (${diffs.length} changes).\n${excerpt}`;
}

export async function diffStyle(
  page: Page,
  baseline: StyleSnapshot | string,
  options: StyleDiffOptions,
): Promise<StyleDiffResult> {
  const snapshot = await snapshotStyle(page, options);
  const diffs = diffStyleSnapshots(parseBaselineInput(baseline), snapshot);
  const maxDiffs = options.maxDiffs ?? 20;
  return {
    equal: diffs.length === 0,
    diffs,
    snapshot,
    summary: formatDiffSummary("Style", diffs, maxDiffs),
  };
}

export async function diffLayout(
  page: Page,
  baseline: LayoutSnapshot | string,
  options: LayoutDiffOptions,
): Promise<LayoutDiffResult> {
  const snapshot = await snapshotLayout(page, options);
  const diffs = diffLayoutSnapshots(parseBaselineInput(baseline), snapshot);
  const maxDiffs = options.maxDiffs ?? 20;
  return {
    equal: diffs.length === 0,
    diffs,
    snapshot,
    summary: formatDiffSummary("Layout", diffs, maxDiffs),
  };
}
