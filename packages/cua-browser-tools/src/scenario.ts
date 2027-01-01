// oxlint-disable effecttsgo/node-builtin-import -- Decoupled pure playwright-core library with zero Effect runtime dependency.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type { Locator, Page } from "playwright-core";

import { captureAriaSnapshot } from "./diff.ts";
import {
  navigateWithLoadState,
  type DrainedPageErrors,
  type PageErrorTracker,
  type PageLoadState,
} from "./errorTracker.ts";
import { requireTargetLocator } from "./target.ts";

export interface ParsedScenario {
  readonly setup: Record<string, string>;
  readonly steps: ReadonlyArray<string>;
}

export interface ScenarioStepResult {
  readonly index: number;
  readonly step: string;
  readonly action: string;
  readonly detail: string | number;
}

export interface ScenarioArtifact {
  readonly type: "screenshot" | "aria" | "trace" | "snapshot" | "summary";
  readonly title?: string | undefined;
  readonly path: string;
}

export interface ScenarioSnapshotRecord {
  readonly label: string;
  readonly ariaSnapshot: string;
  readonly path?: string | undefined;
}

export interface RunScenarioOptions {
  /** Mode: "spec" (normal) or "debug" (records a Playwright trace zip). */
  readonly mode?: "spec" | "debug" | undefined;
  readonly baseUrl?: string | undefined;
  /** Optional directory where Artifact Ladder outputs (screenshot, ARIA, trace, summary) are written. */
  readonly artifactDir?: string | undefined;
  /** Explicit trace path when `mode === "debug"`. Overrides `${artifactDir}/scenario-trace.zip`. */
  readonly tracePath?: string | undefined;
  readonly stepTimeoutMs?: number | undefined;
  /** Optional PageErrorTracker to drain new console/page/network errors after the run. */
  readonly errorTracker?: PageErrorTracker | undefined;
  /** Label shown in summary JSON (default "inline-scenario.md"). */
  readonly name?: string | undefined;
}

export interface ScenarioResult {
  readonly name: string;
  readonly status: "passed" | "failed";
  readonly steps: ReadonlyArray<ScenarioStepResult>;
  readonly failedStep: { readonly index: number; readonly step: string } | null;
  readonly error: string | null;
  readonly failureAriaExcerpt?: string | undefined;
  readonly failureAriaSnapshot?: string | undefined;
  readonly failureScreenshotPng?: Buffer | undefined;
  readonly snapshots: ReadonlyArray<ScenarioSnapshotRecord>;
  readonly tracePath?: string | undefined;
  readonly artifacts: ReadonlyArray<ScenarioArtifact>;
  readonly pageErrors?: DrainedPageErrors | undefined;
  readonly summaryMessage: string;
}

function parseKeyValue(line: string): { readonly key: string; readonly value: string } | null {
  const match = line.match(/^\s*-\s*([^:]+):\s*(.*)$/);
  const key = match?.[1];
  const value = match?.[2];
  if (key === undefined || value === undefined) return null;
  return { key: key.trim(), value: value.trim() };
}

function stripQuotes(value: string): string {
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

export function parseScenarioArgs(text: string): Record<string, string> {
  const args: Record<string, string> = {};
  const regex = /(\w+)=(("[^"]*")|('[^']*')|\S+)/g;
  let match: RegExpExecArray | null = regex.exec(text);
  while (match !== null) {
    const key = match[1];
    const value = match[2];
    if (key !== undefined && value !== undefined) {
      args[key] = stripQuotes(value);
    }
    match = regex.exec(text);
  }
  return args;
}

export function parseScenario(markdown: string): ParsedScenario {
  const lines = markdown.split(/\r?\n/);
  let section = "";
  const setup: Record<string, string> = {};
  const steps: string[] = [];

  for (const line of lines) {
    if (line.trim().startsWith("## ")) {
      section = line.trim().slice(3).trim().toLowerCase();
      continue;
    }
    if (section === "setup") {
      const kv = parseKeyValue(line);
      if (kv) setup[kv.key] = kv.value;
      continue;
    }
    if (section === "steps") {
      const stepMatch = line.match(/^\s*(?:\d+\.|-)\s+(.*)$/);
      const stepText = stepMatch?.[1];
      if (stepText !== undefined) {
        steps.push(stepText.trim());
      }
    }
  }

  return { setup, steps };
}

async function resolveStepLocator(
  page: Page,
  args: Readonly<Record<string, string>>,
  timeoutMs: number | undefined,
): Promise<Locator> {
  if (args.target) {
    return (
      await requireTargetLocator(
        page,
        { target: args.target, element: args.element },
        { timeoutMs },
      )
    ).locator;
  }
  if (args.role) {
    const name = args.name ?? args.accessibleName;
    return page.getByRole(
      args.role as Parameters<Page["getByRole"]>[0],
      name !== undefined ? { name } : undefined,
    );
  }
  if (args.text) {
    return page.getByText(args.text);
  }
  throw new Error("Unable to resolve locator (requires role/name, text, or target).");
}

function sanitizeFileSlug(label: string): string {
  const cleaned = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || "snapshot";
}

function isLoadState(value: string): value is PageLoadState {
  return value === "load" || value === "domcontentloaded" || value === "networkidle";
}

async function captureFailureAria(page: Page, step: string): Promise<string> {
  const args = parseScenarioArgs(step.split(/\s+/).slice(1).join(" "));
  if (args.target) {
    try {
      const { locator } = await requireTargetLocator(page, {
        target: args.target,
        element: args.element,
      });
      const container = locator.locator("xpath=..");
      const root = (await container.count()) > 0 ? container : locator;
      return await root.ariaSnapshot({ depth: 3 });
    } catch {
      // Fall back to full-page ARIA excerpt when target/parent no longer exists.
    }
  }
  return await captureAriaSnapshot(page, { depth: 3 });
}

async function writeArtifactFile(
  artifactDir: string,
  filename: string,
  content: string | Buffer,
): Promise<string> {
  await NodeFSP.mkdir(artifactDir, { recursive: true });
  const filePath = NodePath.join(artifactDir, filename);
  await NodeFSP.writeFile(filePath, content);
  return filePath;
}

export async function runScenario(
  page: Page,
  scenarioSource: string,
  options?: RunScenarioOptions,
): Promise<ScenarioResult> {
  const parsed = parseScenario(scenarioSource);
  const setup: Record<string, string> = { ...parsed.setup };
  if (options?.baseUrl !== undefined) {
    setup.baseUrl = options.baseUrl;
  }

  const name = options?.name ?? "inline-scenario.md";
  const stepsCompleted: ScenarioStepResult[] = [];
  const snapshots: ScenarioSnapshotRecord[] = [];
  const artifacts: ScenarioArtifact[] = [];
  let status: "passed" | "failed" = "passed";
  let failedStep: { readonly index: number; readonly step: string } | null = null;
  let errorMessage: string | null = null;
  let failureAriaExcerpt: string | undefined;
  let failureAriaSnapshot: string | undefined;
  let failureScreenshotPng: Buffer | undefined;

  const resolvedTracePath =
    options?.mode === "debug"
      ? (options.tracePath ??
        (options.artifactDir
          ? NodePath.join(options.artifactDir, "scenario-trace.zip")
          : undefined))
      : undefined;

  if (options?.mode === "debug" && !resolvedTracePath) {
    throw new Error(
      'mode "debug" requires either tracePath or artifactDir so the Playwright trace zip can be saved.',
    );
  }

  let traceStarted = false;
  let savedTracePath: string | undefined;

  try {
    if (resolvedTracePath) {
      await NodeFSP.mkdir(NodePath.dirname(resolvedTracePath), { recursive: true });
      try {
        await page.context().tracing.start({ screenshots: true, snapshots: true });
      } catch (error) {
        throw new Error(
          `mode "debug" records its own trace and could not start one (${error instanceof Error ? error.message : String(error)}). Stop the active trace first or run without mode "debug".`,
          { cause: error },
        );
      }
      traceStarted = true;
    }

    for (let i = 0; i < parsed.steps.length; i++) {
      const step = parsed.steps[i];
      if (step === undefined) continue;
      try {
        const result = await executeStep(page, step, setup, snapshots, artifacts, options);
        stepsCompleted.push({
          index: i + 1,
          step,
          action: result.action,
          detail: result.detail,
        });
      } catch (error) {
        status = "failed";
        failedStep = { index: i + 1, step };
        errorMessage = error instanceof Error ? error.message : String(error);

        const failureAria = await captureFailureAria(page, step).catch(() => "");
        failureAriaSnapshot = failureAria;
        failureAriaExcerpt = failureAria.slice(0, 4000) || "(ARIA snapshot unavailable)";
        failureScreenshotPng = await page.screenshot({ type: "png", fullPage: true });

        if (options?.artifactDir) {
          const screenshotPath = await writeArtifactFile(
            options.artifactDir,
            "scenario-failure.png",
            failureScreenshotPng,
          );
          artifacts.push({
            type: "screenshot",
            title: "Scenario failure screenshot",
            path: screenshotPath,
          });
          const ariaPath = await writeArtifactFile(
            options.artifactDir,
            "scenario-failure.yaml",
            failureAria,
          );
          artifacts.push({
            type: "aria",
            title: "Scenario failure ARIA excerpt",
            path: ariaPath,
          });
        }
        break;
      }
    }
  } finally {
    if (traceStarted && resolvedTracePath) {
      await page.context().tracing.stop({ path: resolvedTracePath });
      savedTracePath = resolvedTracePath;
      artifacts.push({
        type: "trace",
        title: "Playwright trace",
        path: resolvedTracePath,
      });
    }
  }

  const pageErrors = options?.errorTracker?.drainNewErrors();

  if (options?.artifactDir) {
    const summaryPayload = {
      name,
      status,
      steps: stepsCompleted,
      failedStep,
      error: errorMessage,
      artifacts,
    };
    const summaryPath = await writeArtifactFile(
      options.artifactDir,
      "scenario-summary.json",
      JSON.stringify(summaryPayload, null, 2),
    );
    artifacts.push({
      type: "summary",
      title: "Scenario summary",
      path: summaryPath,
    });
  }

  const summaryMessage =
    status === "passed"
      ? `Scenario passed (${stepsCompleted.length} steps).`
      : failedStep
        ? `Scenario failed at step ${failedStep.index}: ${failedStep.step}\nError: ${errorMessage}\nARIA excerpt:\n${failureAriaExcerpt ?? "(ARIA snapshot unavailable)"}`
        : "Scenario failed.";

  return {
    name,
    status,
    steps: stepsCompleted,
    failedStep,
    error: errorMessage,
    ...(failureAriaExcerpt !== undefined ? { failureAriaExcerpt } : {}),
    ...(failureAriaSnapshot !== undefined ? { failureAriaSnapshot } : {}),
    ...(failureScreenshotPng !== undefined ? { failureScreenshotPng } : {}),
    snapshots,
    ...(savedTracePath !== undefined ? { tracePath: savedTracePath } : {}),
    artifacts,
    ...(pageErrors !== undefined ? { pageErrors } : {}),
    summaryMessage,
  };
}

async function executeStep(
  page: Page,
  step: string,
  setup: Readonly<Record<string, string>>,
  snapshots: ScenarioSnapshotRecord[],
  artifacts: ScenarioArtifact[],
  options: RunScenarioOptions | undefined,
): Promise<{ readonly action: string; readonly detail: string | number }> {
  const tokens = step.split(/\s+/);
  const commandRaw = tokens[0] ?? "";
  const command = commandRaw.toLowerCase();
  const restText = tokens.slice(1).join(" ");
  const timeoutOption =
    options?.stepTimeoutMs !== undefined ? { timeout: options.stepTimeoutMs } : undefined;

  if (command === "goto") {
    const target = stripQuotes(restText);
    const url =
      setup.baseUrl && target.startsWith("/")
        ? `${setup.baseUrl.replace(/\/$/, "")}${target}`
        : target;
    await navigateWithLoadState(page, url, { timeoutMs: options?.stepTimeoutMs });
    return { action: "goto", detail: url };
  }

  if (command === "wait") {
    const waitArgs = parseScenarioArgs(restText);
    if (waitArgs.loadState) {
      if (!isLoadState(waitArgs.loadState)) {
        throw new Error(`Invalid loadState: ${waitArgs.loadState}`);
      }
      await page.waitForLoadState(waitArgs.loadState, timeoutOption);
      return { action: "wait", detail: waitArgs.loadState };
    }
    const ms = waitArgs.ms ? Number(waitArgs.ms) : Number(stripQuotes(restText));
    if (!Number.isFinite(ms) || ms < 0) {
      throw new Error(`Invalid wait duration: ${restText}`);
    }
    await page.waitForTimeout(ms);
    return { action: "wait", detail: ms };
  }

  if (command === "click") {
    const args = parseScenarioArgs(restText);
    const locator = await resolveStepLocator(page, args, options?.stepTimeoutMs);
    await locator.click(timeoutOption);
    return { action: "click", detail: args.role ?? args.text ?? args.target ?? "element" };
  }

  if (command === "fill") {
    const args = parseScenarioArgs(restText);
    const locator = await resolveStepLocator(page, args, options?.stepTimeoutMs);
    if (args.value === undefined) {
      throw new Error("fill requires value=...");
    }
    await locator.fill(args.value, timeoutOption);
    return { action: "fill", detail: args.role ?? args.text ?? args.target ?? "element" };
  }

  if (command === "select") {
    const args = parseScenarioArgs(restText);
    const locator = await resolveStepLocator(page, args, options?.stepTimeoutMs);
    if (args.value === undefined) {
      throw new Error("select requires value=...");
    }
    await locator.selectOption(args.value, timeoutOption);
    return { action: "select", detail: args.value };
  }

  if (command === "expect") {
    const args = parseScenarioArgs(restText);
    const locator = await resolveStepLocator(page, args, options?.stepTimeoutMs);
    const count = await locator.count();
    if (count === 0) {
      throw new Error("Expected element not found");
    }
    const visible = await locator.first().isVisible();
    if (!visible) {
      throw new Error("Expected element not visible");
    }
    return { action: "expect", detail: args.role ?? args.text ?? args.target ?? "element" };
  }

  if (command === "snapshot") {
    const labelMatch = restText.match(/"([^"]+)"|'([^']+)'/);
    const label = labelMatch?.[1] ?? labelMatch?.[2] ?? "snapshot";
    const ariaSnapshot = await captureAriaSnapshot(page, { timeoutMs: options?.stepTimeoutMs });
    let savedPath: string | undefined;
    if (options?.artifactDir) {
      savedPath = await writeArtifactFile(
        options.artifactDir,
        `${sanitizeFileSlug(label)}.yaml`,
        ariaSnapshot,
      );
      artifacts.push({
        type: "snapshot",
        title: `ARIA snapshot: ${label}`,
        path: savedPath,
      });
    }
    snapshots.push({
      label,
      ariaSnapshot,
      ...(savedPath !== undefined ? { path: savedPath } : {}),
    });
    return { action: "snapshot", detail: label };
  }

  throw new Error(`Unknown command: ${command}`);
}
