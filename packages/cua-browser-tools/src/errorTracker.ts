import type { ConsoleMessage, Page, Request, Response } from "playwright-core";

export type NavigationWaitUntil = "commit" | "domcontentloaded" | "load" | "networkidle";
export type PageLoadState = "load" | "domcontentloaded" | "networkidle";

export interface FailedRequestEntry {
  readonly method: string;
  readonly url: string;
  readonly status?: number | undefined;
  readonly statusText?: string | undefined;
  readonly errorText?: string | undefined;
  readonly formatted: string;
}

export interface DrainedPageErrors {
  readonly hasErrors: boolean;
  readonly consoleErrors: ReadonlyArray<string>;
  readonly pageErrors: ReadonlyArray<string>;
  readonly failedRequests: ReadonlyArray<FailedRequestEntry>;
  readonly markdown: string;
}

export interface PageErrorTrackerOptions {
  /** Maximum entries rendered per category in `### New errors` markdown (default 10). */
  readonly maxPerCategory?: number | undefined;
}

export interface NavigateWithLoadStateOptions {
  readonly waitUntil?: NavigationWaitUntil | undefined;
  readonly timeoutMs?: number | undefined;
  /** Best-effort load wait cap when `waitUntil` is omitted (default 5000ms). */
  readonly fallbackLoadTimeoutMs?: number | undefined;
}

export interface WaitForConditionOptions {
  readonly timeSeconds?: number | undefined;
  readonly text?: string | undefined;
  readonly textGone?: string | undefined;
  readonly loadState?: PageLoadState | undefined;
  readonly maxWaitSeconds?: number | undefined;
}

export interface WaitForConditionResult {
  readonly outcomes: ReadonlyArray<{
    readonly code: string;
    readonly result: string;
  }>;
}

interface AttachedPageListeners {
  readonly page: Page;
  readonly onConsole: (message: ConsoleMessage) => void;
  readonly onPageError: (error: Error) => void;
  readonly onRequestFailed: (request: Request) => void;
  readonly onResponse: (response: Response) => void;
}

const DEFAULT_MAX_PER_CATEGORY = 10;
const DEFAULT_MAX_WAIT_SECONDS = 30;

export function compactDiagnosticLine(text: string, maxLength: number): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > maxLength ? `${line.slice(0, maxLength - 1)}…` : line;
}

function addErrorCategory(
  lines: string[],
  title: string,
  entries: ReadonlyArray<string>,
  limit: number,
): void {
  if (entries.length === 0) return;
  lines.push(`- ${title}:`);
  const visibleCount = Math.min(entries.length, limit);
  for (let i = 0; i < visibleCount; i++) {
    const entry = entries[i];
    if (entry !== undefined) lines.push(`  - ${entry}`);
  }
  if (entries.length > limit) {
    lines.push(`  - (+${entries.length - limit} more)`);
  }
}

export function formatNewErrorsMarkdown(
  errors: {
    readonly consoleErrors: ReadonlyArray<string>;
    readonly pageErrors: ReadonlyArray<string>;
    readonly failedRequests: ReadonlyArray<FailedRequestEntry | string>;
  },
  options?: PageErrorTrackerOptions,
): string {
  const limit = Math.max(1, options?.maxPerCategory ?? DEFAULT_MAX_PER_CATEGORY);
  const lines: string[] = [];
  addErrorCategory(lines, "Console errors", errors.consoleErrors, limit);
  addErrorCategory(lines, "Uncaught page errors", errors.pageErrors, limit);
  addErrorCategory(
    lines,
    "Failed requests",
    errors.failedRequests.map((entry) => (typeof entry === "string" ? entry : entry.formatted)),
    limit,
  );
  if (lines.length === 0) return "";
  return `### New errors\n${lines.join("\n")}`;
}

export class PageErrorTracker {
  private readonly maxPerCategory: number;
  private readonly attachments = new Map<Page, AttachedPageListeners>();
  private consoleErrors: string[] = [];
  private pageErrors: string[] = [];
  private failedRequests: FailedRequestEntry[] = [];
  private seenRequests = new Set<Request>();

  constructor(options?: PageErrorTrackerOptions) {
    this.maxPerCategory = Math.max(1, options?.maxPerCategory ?? DEFAULT_MAX_PER_CATEGORY);
  }

  attach(page: Page): () => void {
    if (this.attachments.has(page)) {
      return () => this.detachPage(page);
    }

    const onConsole = (message: ConsoleMessage) => {
      const type = message.type();
      if (type === "error" || type === "assert") {
        this.consoleErrors.push(compactDiagnosticLine(message.text(), 200));
      }
    };

    const onPageError = (error: Error) => {
      const text = error instanceof Error ? error.message : String(error);
      this.pageErrors.push(compactDiagnosticLine(text, 200));
    };

    const onRequestFailed = (request: Request) => {
      if (this.seenRequests.has(request)) return;
      const failure = request.failure();
      if (!failure) return;
      this.seenRequests.add(request);
      const method = request.method().toUpperCase();
      const url = request.url();
      const errorText = failure.errorText;
      this.failedRequests.push({
        method,
        url,
        errorText,
        formatted: `[${method}] ${compactDiagnosticLine(url, 150)} => [FAILED] ${compactDiagnosticLine(errorText, 200)}`,
      });
    };

    const onResponse = (response: Response) => {
      if (response.status() < 400) return;
      const request = response.request();
      if (this.seenRequests.has(request)) return;
      this.seenRequests.add(request);
      const method = request.method().toUpperCase();
      const url = request.url();
      const status = response.status();
      const statusText = compactDiagnosticLine(response.statusText(), 200);
      this.failedRequests.push({
        method,
        url,
        status,
        statusText,
        formatted: `[${method}] ${compactDiagnosticLine(url, 150)} => [${status}]${statusText ? ` ${statusText}` : ""}`,
      });
    };

    page.on("console", onConsole);
    page.on("pageerror", onPageError);
    page.on("requestfailed", onRequestFailed);
    page.on("response", onResponse);

    this.attachments.set(page, {
      page,
      onConsole,
      onPageError,
      onRequestFailed,
      onResponse,
    });

    return () => this.detachPage(page);
  }

  detachPage(page: Page): void {
    const attachment = this.attachments.get(page);
    if (!attachment) return;
    page.off("console", attachment.onConsole);
    page.off("pageerror", attachment.onPageError);
    page.off("requestfailed", attachment.onRequestFailed);
    page.off("response", attachment.onResponse);
    this.attachments.delete(page);
  }

  detachAll(): void {
    for (const page of this.attachments.keys()) {
      this.detachPage(page);
    }
  }

  clear(): void {
    this.consoleErrors = [];
    this.pageErrors = [];
    this.failedRequests = [];
    this.seenRequests = new Set<Request>();
  }

  drainNewErrors(): DrainedPageErrors {
    const consoleErrors = this.consoleErrors;
    const pageErrors = this.pageErrors;
    const failedRequests = this.failedRequests;
    this.consoleErrors = [];
    this.pageErrors = [];
    this.failedRequests = [];
    this.seenRequests = new Set<Request>();

    const markdown = formatNewErrorsMarkdown(
      { consoleErrors, pageErrors, failedRequests },
      { maxPerCategory: this.maxPerCategory },
    );

    return {
      hasErrors: consoleErrors.length > 0 || pageErrors.length > 0 || failedRequests.length > 0,
      consoleErrors,
      pageErrors,
      failedRequests,
      markdown,
    };
  }
}

export async function navigateWithLoadState(
  page: Page,
  rawUrl: string,
  options?: NavigateWithLoadStateOptions,
): Promise<{ readonly url: string }> {
  let url = rawUrl;
  if (!URL.canParse(url)) {
    if (url.startsWith("localhost")) {
      url = `http://${url}`;
    } else if (!url.includes("://")) {
      url = `https://${url}`;
    } else {
      throw new Error(`Invalid URL: ${rawUrl}`);
    }
  }

  await page.goto(url, {
    waitUntil: options?.waitUntil ?? "domcontentloaded",
    ...(options?.timeoutMs !== undefined ? { timeout: options.timeoutMs } : {}),
  });

  if (!options?.waitUntil) {
    // Cap best-effort load event wait so already-operational pages do not stall on slow subresources.
    await page
      .waitForLoadState("load", { timeout: options?.fallbackLoadTimeoutMs ?? 5000 })
      .catch(() => {});
  }

  return { url: page.url() };
}

export async function waitForCondition(
  page: Page,
  options: WaitForConditionOptions,
): Promise<WaitForConditionResult> {
  if (
    !options.text &&
    !options.textGone &&
    options.timeSeconds === undefined &&
    !options.loadState
  ) {
    throw new Error("Either timeSeconds, text, textGone, or loadState must be provided.");
  }

  const maxWaitSeconds = options.maxWaitSeconds ?? DEFAULT_MAX_WAIT_SECONDS;
  const boundedSeconds =
    options.timeSeconds !== undefined ? Math.min(maxWaitSeconds, options.timeSeconds) : undefined;
  const timeoutOptions =
    boundedSeconds !== undefined ? { timeout: boundedSeconds * 1000 } : undefined;

  const pending: Array<Promise<{ readonly code: string; readonly result: string }>> = [];

  if (options.loadState) {
    const loadState = options.loadState;
    pending.push(
      page.waitForLoadState(loadState, timeoutOptions).then(() => ({
        code: `await page.waitForLoadState('${loadState}');`,
        result: `Waited for ${loadState} load state`,
      })),
    );
  }

  if (options.text || options.textGone) {
    const waitForText = async (text: string, state: "visible" | "hidden") => {
      await page
        .getByText(text)
        .first()
        .waitFor({ state, ...timeoutOptions });
      return {
        code: `await page.getByText(${JSON.stringify(text)}).first().waitFor({ state: '${state}' });`,
        result: `Waited for ${text}`,
      };
    };
    const waits: Array<Promise<{ readonly code: string; readonly result: string }>> = [];
    if (options.text) waits.push(waitForText(options.text, "visible"));
    if (options.textGone) waits.push(waitForText(options.textGone, "hidden"));
    // Prevent unhandled rejection from the losing branch of Promise.race.
    for (const wait of waits) {
      wait.catch(() => {});
    }
    pending.push(Promise.race(waits));
  }

  if (pending.length > 0) {
    return { outcomes: await Promise.all(pending) };
  }

  const waitSeconds = boundedSeconds ?? 0;
  await page.waitForTimeout(waitSeconds * 1000);
  const detail =
    waitSeconds !== options.timeSeconds
      ? `Waited for ${waitSeconds} seconds (requested ${options.timeSeconds}, maximum is ${maxWaitSeconds})`
      : `Waited for ${waitSeconds} seconds`;

  return {
    outcomes: [
      {
        code: `await new Promise(f => setTimeout(f, ${waitSeconds} * 1000));`,
        result: detail,
      },
    ],
  };
}
