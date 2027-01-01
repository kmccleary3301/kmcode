import type { Page } from "playwright-core";

import { assertChromiumPage } from "./target.ts";

export interface LongTaskAttribution {
  readonly name: string;
  readonly entryType: string;
  readonly startTime: number;
  readonly duration: number;
  readonly containerType: string;
  readonly containerSrc: string;
  readonly containerId: string;
  readonly containerName: string;
}

export interface LongTaskEntry {
  readonly startTime: number;
  readonly duration: number;
  readonly name: string;
  readonly attribution: ReadonlyArray<LongTaskAttribution>;
}

export interface CollectLongTasksOptions {
  /** Observation window in milliseconds (default 1000). */
  readonly durationMs?: number | undefined;
}

export interface LongTasksResult {
  readonly durationMs: number;
  readonly count: number;
  readonly totalBlockingTimeMs: number;
  readonly maxDurationMs: number;
  readonly entries: ReadonlyArray<LongTaskEntry>;
}

export async function collectLongTasks(
  page: Page,
  options?: CollectLongTasksOptions,
): Promise<LongTasksResult> {
  assertChromiumPage(page, "collectLongTasks");

  const durationMs = options?.durationMs ?? 1000;
  if (!Number.isFinite(durationMs) || durationMs < 0) {
    throw new Error(
      `durationMs must be a non-negative finite number (received ${String(durationMs)}).`,
    );
  }

  const observation = await page.evaluate(async (windowMs) => {
    if (typeof PerformanceObserver === "undefined") {
      return { supported: false as const, entries: [] as LongTaskEntry[] };
    }
    const collected: LongTaskEntry[] = [];
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const rawEntry = entry as PerformanceEntry & {
          attribution?: ReadonlyArray<{
            name?: string;
            entryType?: string;
            startTime?: number;
            duration?: number;
            containerType?: string;
            containerSrc?: string;
            containerId?: string;
            containerName?: string;
          }>;
        };
        const attribution = Array.from(rawEntry.attribution ?? [], (item) => ({
          name: item.name ?? "",
          entryType: item.entryType ?? "",
          startTime: item.startTime ?? 0,
          duration: item.duration ?? 0,
          containerType: item.containerType ?? "",
          containerSrc: item.containerSrc ?? "",
          containerId: item.containerId ?? "",
          containerName: item.containerName ?? "",
        }));
        collected.push({
          startTime: rawEntry.startTime,
          duration: rawEntry.duration,
          name: rawEntry.name,
          attribution,
        });
      }
    });
    try {
      observer.observe({ entryTypes: ["longtask"] });
    } catch {
      return { supported: false as const, entries: [] as LongTaskEntry[] };
    }
    // oxlint-disable-next-line effecttsgo/global-timers -- runs inside browser page.evaluate, outside Effect runtime.
    await new Promise<void>((resolve) => setTimeout(resolve, windowMs));
    observer.disconnect();
    return { supported: true as const, entries: collected };
  }, durationMs);

  if (!observation.supported) {
    throw new Error("The Long Task API is not supported in this browser context.");
  }

  let totalBlockingTime = 0;
  let maxDuration = 0;
  for (const entry of observation.entries) {
    if (entry.duration > maxDuration) maxDuration = entry.duration;
    if (entry.duration > 50) totalBlockingTime += entry.duration - 50;
  }

  return {
    durationMs,
    count: observation.entries.length,
    totalBlockingTimeMs: Number(totalBlockingTime.toFixed(2)),
    maxDurationMs: Number(maxDuration.toFixed(2)),
    entries: observation.entries,
  };
}
