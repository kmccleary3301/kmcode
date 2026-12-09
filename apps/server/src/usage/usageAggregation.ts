// @effect-diagnostics globalDate:off
/**
 * Folds parsed transcript records into `(day, hourStart?, provider, model)`
 * buckets.
 *
 * `Intl.DateTimeFormat` is the only reliable way to resolve a wall-clock day in
 * an arbitrary IANA zone, and it takes a `Date`. That is why the raw `Date`
 * construction is allowed here; nothing in this module reads the clock.
 *
 * Pure, so the bucketing and de-duplication rules are testable without touching
 * the filesystem or the network.
 *
 * @module usageAggregation
 */
import type {
  UsageBucket,
  UsageCategoryCost,
  UsageDay,
  UsageResolution,
  UsageTokenTotals,
} from "@t3tools/contracts";

import { EMPTY_TOTALS, type UsageRecord } from "./usageTranscripts.ts";
import { priceUsageWithCacheSavings, type RateTable } from "./usagePricing.ts";

/**
 * Formats an instant as a `YYYY-MM-DD` day in `timeZone`.
 *
 * `en-CA` yields ISO-ordered parts, which is why it is used here rather than
 * assembling the day from `Date` getters (those are host-local only).
 */
export function makeUsageDayFormatter(
  timeZone: string,
): (timestampMs: number) => string | null {
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  } catch {
    // An unknown zone should degrade to UTC rather than fail the whole scan.
    format = new Intl.DateTimeFormat("en-CA", {
      timeZone: "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  }
  // Formatting once per quarter-hour slot keeps `Intl` (about 2µs a call) off
  // the per-record path. A slot whose two ends fall on one day lies wholly in
  // that day. Named zones put midnight on a quarter hour, so their slots never
  // split; a fixed offset such as `+00:01` can, and records in a split slot are
  // formatted exactly. `null` marks a split slot.
  const days = new Map<number, string | null>();
  return (timestampMs) => {
    if (!Number.isFinite(timestampMs) || Math.abs(timestampMs) > MAX_DATE_MS) {
      return null;
    }
    const slot = Math.floor(timestampMs / QUARTER_HOUR_MS);
    let day = days.get(slot);
    if (day === undefined) {
      const first = format.format(new Date(Math.max(-MAX_DATE_MS, slot * QUARTER_HOUR_MS)));
      const last = format.format(new Date(Math.min(MAX_DATE_MS, (slot + 1) * QUARTER_HOUR_MS - 1)));
      day = first === last ? first : null;
      days.set(slot, day);
    }
    return day ?? format.format(new Date(timestampMs));
  };
}

const MAX_DATE_MS = 8_640_000_000_000_000;
const QUARTER_HOUR_MS = 15 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

interface MutableBucket {
  totals: { -readonly [K in keyof UsageTokenTotals]: number };
  costUsd: number;
  cacheSavingsUsd: number;
  categoryCostUsd: UsageCategoryCost | null;
  fastCostUsd: number;
  ultrafastCostUsd: number;
  speedPremiumUsd: number;
  records: number;
  unpricedRecords: number;
  providerReportedRecords: number;
  sessions: Set<string>;
}

export interface AggregateOptions {
  readonly timeZone: string;
  readonly sinceDay: string;
  readonly untilDay: string;
  readonly rates: RateTable;
  readonly priceOverrides?: RateTable;
  /** From {@link resolveModelAliases}. Mapped records bucket and price as their target. */
  readonly modelAliases?: ReadonlyMap<string, string>;
  readonly resolution?: UsageResolution;
  readonly sinceTimeMs?: number;
  readonly untilTimeMs?: number;
}

/**
 * Resolves user model mappings to their final target, so `a -> b` and
 * `b -> c` both land on `c`. A model whose chain enters a loop is left
 * unmapped.
 */
export function resolveModelAliases(
  aliases: Readonly<Record<string, string>>,
): ReadonlyMap<string, string> {
  const resolved = new Map<string, string>();
  for (const model of Object.keys(aliases)) {
    const seen = new Set([model]);
    const initial = aliases[model];
    if (initial === undefined) continue;
    let target: string = initial;
    while (Object.hasOwn(aliases, target) && !seen.has(target)) {
      seen.add(target);
      const next = aliases[target];
      if (next === undefined) break;
      target = next;
    }
    // Stopping on a mapped model means the chain entered a loop.
    if (!Object.hasOwn(aliases, target)) resolved.set(model, target);
  }
  return resolved;
}

export interface PreAggregatedDayBucket {
  readonly day: UsageDay;
  readonly provider: UsageRecord["provider"];
  readonly model: string;
  readonly totals: UsageTokenTotals;
  readonly costUsd: number;
  readonly cacheSavingsUsd: number;
  readonly categoryCostUsd: UsageCategoryCost | null;
  readonly fastCostUsd: number;
  readonly ultrafastCostUsd: number;
  readonly speedPremiumUsd: number;
  readonly records: number;
  readonly unpricedRecords: number;
  readonly providerReportedRecords: number;
  readonly sessionIds: readonly string[];
}

export interface PreAggregatedFileRollup {
  readonly buckets: readonly PreAggregatedDayBucket[];
  /** Distinct days of all raw records in the file, for exact scannedFiles counts. */
  readonly rawDays: readonly string[];
}

export type PreAggregateOptions = Pick<
  AggregateOptions,
  "timeZone" | "rates" | "priceOverrides" | "modelAliases"
>;

function accumulateRecord(
  bucket: MutableBucket,
  record: UsageRecord,
  rates: RateTable,
  priceOverrides?: RateTable,
): void {
  const priced = priceUsageWithCacheSavings(rates, record, priceOverrides);

  const totals = bucket.totals;
  totals.uncachedInputTokens += record.totals.uncachedInputTokens;
  totals.cachedInputTokens += record.totals.cachedInputTokens;
  totals.cacheCreationTokens += record.totals.cacheCreationTokens;
  totals.outputTokens += record.totals.outputTokens;
  totals.reasoningTokens += record.totals.reasoningTokens;
  bucket.costUsd += priced.costUsd;
  if (priced.categoryCostUsd !== null) {
    const sum = bucket.categoryCostUsd;
    const add = priced.categoryCostUsd;
    bucket.categoryCostUsd =
      sum === null
        ? add
        : {
            input: sum.input + add.input,
            cacheRead: sum.cacheRead + add.cacheRead,
            cacheWrite: sum.cacheWrite + add.cacheWrite,
            output: sum.output + add.output,
          };
  }
  if (record.speed === "fast") bucket.fastCostUsd += priced.costUsd;
  if (record.speed === "ultrafast") bucket.ultrafastCostUsd += priced.costUsd;
  bucket.speedPremiumUsd += priced.speedPremiumUsd;
  bucket.cacheSavingsUsd += priced.cacheSavingsUsd;
  bucket.records += 1;
  if (priced.costSource === "unpriced") bucket.unpricedRecords += 1;
  if (priced.costSource === "providerReported") bucket.providerReportedRecords += 1;
}

/**
 * Pre-aggregates an isolated file's records into per-(day, provider, model)
 * buckets independent of the date window, so repeated scans across windows or
 * unchanged historical files skip per-record pricing.
 */
export function preAggregateFileRecords(
  records: readonly UsageRecord[],
  options: PreAggregateOptions,
  toDay: (timestampMs: number) => string | null = makeUsageDayFormatter(options.timeZone),
): PreAggregatedFileRollup {
  const buckets = new Map<
    string,
    {
      readonly day: UsageDay;
      readonly provider: UsageRecord["provider"];
      readonly model: string;
      readonly bucket: MutableBucket;
    }
  >();
  const rawDays = new Set<string>();
  for (const input of records) {
    const day = toDay(input.timestampMs);
    if (day === null) continue;
    rawDays.add(day);
    const aliasedModel = options.modelAliases?.get(input.model);
    let record = input;
    if (aliasedModel !== undefined) {
      const { rateModel: _rateModel, ...rest } = input;
      record = { ...rest, model: aliasedModel };
    }
    const key = `${day}\u0000${record.provider}\u0000${record.model}`;
    let entry = buckets.get(key);
    if (entry === undefined) {
      entry = {
        day: day as UsageDay,
        provider: record.provider,
        model: record.model,
        bucket: {
          totals: { ...EMPTY_TOTALS },
          costUsd: 0,
          cacheSavingsUsd: 0,
          categoryCostUsd: null,
          fastCostUsd: 0,
          ultrafastCostUsd: 0,
          speedPremiumUsd: 0,
          records: 0,
          unpricedRecords: 0,
          providerReportedRecords: 0,
          sessions: new Set<string>(),
        },
      };
      buckets.set(key, entry);
    }
    accumulateRecord(entry.bucket, record, options.rates, options.priceOverrides);
    if (record.sessionId.length > 0) entry.bucket.sessions.add(record.sessionId);
  }
  const result: PreAggregatedDayBucket[] = [];
  for (const { day, provider, model, bucket } of buckets.values()) {
    result.push({
      day,
      provider,
      model,
      totals: { ...bucket.totals },
      costUsd: bucket.costUsd,
      cacheSavingsUsd: bucket.cacheSavingsUsd,
      categoryCostUsd: bucket.categoryCostUsd,
      fastCostUsd: bucket.fastCostUsd,
      ultrafastCostUsd: bucket.ultrafastCostUsd,
      speedPremiumUsd: bucket.speedPremiumUsd,
      records: bucket.records,
      unpricedRecords: bucket.unpricedRecords,
      providerReportedRecords: bucket.providerReportedRecords,
      sessionIds: [...bucket.sessions],
    });
  }
  return { buckets: result, rawDays: [...rawDays] };
}

export interface AggregateResult {
  readonly buckets: readonly UsageBucket[];
  /** Records dropped because an earlier record carried the same dedupe key. */
  readonly duplicatesDropped: number;
  /** Records whose day fell outside the requested window. */
  readonly outOfWindow: number;
}

/**
 * Accumulates records across many files.
 *
 * De-duplication is global across the whole scan, not per file: Claude Code
 * copies a message's records forward when a session is resumed or forked, so
 * the same `dedupeKey` legitimately appears in several transcripts.
 */
export class UsageAggregator {
  readonly #buckets = new Map<string, MutableBucket>();
  readonly #seen = new Set<string>();
  readonly #toDay: (timestampMs: number) => string | null;
  readonly #hourlyWindow: { readonly sinceTimeMs: number; readonly untilTimeMs: number } | null;
  readonly #options: AggregateOptions;
  #lastBucket: {
    readonly day: string;
    readonly hourIndex: number;
    readonly provider: string;
    readonly model: string;
    readonly source: string;
    readonly bucket: MutableBucket;
  } | null = null;
  #duplicatesDropped = 0;
  #outOfWindow = 0;

  constructor(options: AggregateOptions) {
    this.#options = options;
    this.#toDay = makeUsageDayFormatter(options.timeZone);
    if (options.resolution === "hour") {
      if (options.sinceTimeMs === undefined || options.untilTimeMs === undefined) {
        throw new Error("Hourly usage aggregation requires exact time bounds");
      }
      this.#hourlyWindow = {
        sinceTimeMs: options.sinceTimeMs,
        untilTimeMs: options.untilTimeMs,
      };
    } else {
      this.#hourlyWindow = null;
    }
  }

  /**
   * Folds one record in. Returns whether it actually contributed, so callers
   * can derive per-window facts (distinct sessions, for one) from the records
   * that landed rather than everything the mtime prefilter happened to admit.
   */
  add(input: UsageRecord, sourcePath?: string): boolean {
    const record = this.#mapModel(input);
    if (record.dedupeKey !== null) {
      if (this.#seen.has(record.dedupeKey)) {
        this.#duplicatesDropped += 1;
        return false;
      }
      this.#seen.add(record.dedupeKey);
    }

    if (
      this.#hourlyWindow !== null &&
      (record.timestampMs < this.#hourlyWindow.sinceTimeMs ||
        record.timestampMs >= this.#hourlyWindow.untilTimeMs)
    ) {
      this.#outOfWindow += 1;
      return false;
    }

    const day = this.#toDay(record.timestampMs);
    if (
      day === null ||
      (this.#hourlyWindow === null &&
        (day < this.#options.sinceDay || day > this.#options.untilDay))
    ) {
      this.#outOfWindow += 1;
      return false;
    }

    const hourIndex =
      this.#hourlyWindow === null
        ? -1
        : Math.floor((record.timestampMs - this.#hourlyWindow.sinceTimeMs) / HOUR_MS);
    const bucket = this.#bucketFor(day, hourIndex, record.provider, record.model, sourcePath ?? "");

    accumulateRecord(bucket, record, this.#options.rates, this.#options.priceOverrides);
    if (record.sessionId.length > 0) bucket.sessions.add(record.sessionId);
    return true;
  }

  /**
   * Folds one pre-aggregated day bucket from an isolated file directly into the
   * daily totals without re-pricing individual records.
   */
  addPreAggregated(entry: PreAggregatedDayBucket, sourcePath?: string): boolean {
    if (
      this.#hourlyWindow !== null ||
      entry.day < this.#options.sinceDay ||
      entry.day > this.#options.untilDay
    ) {
      return false;
    }
    const bucket = this.#bucketFor(entry.day, -1, entry.provider, entry.model, sourcePath ?? "");
    const totals = bucket.totals;
    totals.uncachedInputTokens += entry.totals.uncachedInputTokens;
    totals.cachedInputTokens += entry.totals.cachedInputTokens;
    totals.cacheCreationTokens += entry.totals.cacheCreationTokens;
    totals.outputTokens += entry.totals.outputTokens;
    totals.reasoningTokens += entry.totals.reasoningTokens;
    bucket.costUsd += entry.costUsd;
    if (entry.categoryCostUsd !== null) {
      const sum = bucket.categoryCostUsd;
      const add = entry.categoryCostUsd;
      bucket.categoryCostUsd =
        sum === null
          ? add
          : {
              input: sum.input + add.input,
              cacheRead: sum.cacheRead + add.cacheRead,
              cacheWrite: sum.cacheWrite + add.cacheWrite,
              output: sum.output + add.output,
            };
    }
    bucket.fastCostUsd += entry.fastCostUsd;
    bucket.ultrafastCostUsd += entry.ultrafastCostUsd;
    bucket.speedPremiumUsd += entry.speedPremiumUsd;
    bucket.cacheSavingsUsd += entry.cacheSavingsUsd;
    bucket.records += entry.records;
    bucket.unpricedRecords += entry.unpricedRecords;
    bucket.providerReportedRecords += entry.providerReportedRecords;
    for (const sessionId of entry.sessionIds) bucket.sessions.add(sessionId);
    return true;
  }

  /** The target's own rate applies, so a provider-specific `rateModel` is dropped. */
  #mapModel(record: UsageRecord): UsageRecord {
    const model = this.#options.modelAliases?.get(record.model);
    if (model === undefined) return record;
    const { rateModel: _rateModel, ...rest } = record;
    return { ...rest, model };
  }

  /**
   * Records arrive file by file in time order, so most land in the bucket the
   * previous record used. Checking that first skips building and hashing a
   * key string per record.
   */
  #bucketFor(
    day: string,
    hourIndex: number,
    provider: string,
    model: string,
    source: string,
  ): MutableBucket {
    const last = this.#lastBucket;
    if (
      last !== null &&
      last.day === day &&
      last.hourIndex === hourIndex &&
      last.provider === provider &&
      last.model === model &&
      last.source === source
    ) {
      return last.bucket;
    }
    const window = this.#hourlyWindow;
    const hourStart =
      window === null ? "" : new Date(window.sinceTimeMs + hourIndex * HOUR_MS).toISOString();
    const key = `${day}\u0000${hourStart}\u0000${provider}\u0000${model}\u0000${source}`;
    let bucket = this.#buckets.get(key);
    if (bucket === undefined) {
      bucket = {
        totals: { ...EMPTY_TOTALS },
        costUsd: 0,
        cacheSavingsUsd: 0,
        categoryCostUsd: null,
        fastCostUsd: 0,
        ultrafastCostUsd: 0,
        speedPremiumUsd: 0,
        records: 0,
        unpricedRecords: 0,
        providerReportedRecords: 0,
        sessions: new Set<string>(),
      };
      this.#buckets.set(key, bucket);
    }
    this.#lastBucket = { day, hourIndex, provider, model, source, bucket };
    return bucket;
  }

  finish(): AggregateResult {
    const buckets: UsageBucket[] = [];
    for (const [key, bucket] of this.#buckets) {
      const [day = "", hourStart = "", provider = ""] = key.split("\u0000", 3);
      const modelStart = day.length + hourStart.length + provider.length + 3;
      const sourceSeparator = key.lastIndexOf("\u0000");
      const model = key.slice(modelStart, sourceSeparator);
      const sourcePath = key.slice(sourceSeparator + 1);
      const category = bucket.categoryCostUsd;
      const fastCostUsd = roundUsd(bucket.fastCostUsd);
      const ultrafastCostUsd = roundUsd(bucket.ultrafastCostUsd);
      const speedPremiumUsd = roundUsd(bucket.speedPremiumUsd);
      buckets.push({
        day: day as UsageDay,
        ...(hourStart === "" ? {} : { hourStart }),
        provider: provider as UsageBucket["provider"],
        model,
        ...(sourcePath === "" ? {} : { sourcePath }),
        totals: { ...bucket.totals },
        costUsd: bucket.costUsd,
        cacheSavingsUsd: bucket.cacheSavingsUsd,
        // Zero and unknown figures are omitted to keep payloads small.
        ...(category === null
          ? {}
          : {
              categoryCostUsd: {
                input: roundUsd(category.input),
                cacheRead: roundUsd(category.cacheRead),
                cacheWrite: roundUsd(category.cacheWrite),
                output: roundUsd(category.output),
              },
            }),
        ...(fastCostUsd === 0 ? {} : { fastCostUsd }),
        ...(ultrafastCostUsd === 0 ? {} : { ultrafastCostUsd }),
        ...(speedPremiumUsd === 0 ? {} : { speedPremiumUsd }),
        costSource: resolveCostSource(bucket),
        records: bucket.records,
        unpricedRecords: bucket.unpricedRecords,
        sessions: bucket.sessions.size,
      });
    }
    // Stable ordering keeps payloads diffable and snapshot tests meaningful.
    buckets.sort(
      (a, b) =>
        a.day.localeCompare(b.day) ||
        (a.hourStart ?? "").localeCompare(b.hourStart ?? "") ||
        a.provider.localeCompare(b.provider) ||
        a.model.localeCompare(b.model),
    );

    return {
      buckets,
      duplicatesDropped: this.#duplicatesDropped,
      outOfWindow: this.#outOfWindow,
    };
  }
}

/**
 * Rounds to micro-dollars. The split and speed figures need no more precision,
 * and shorter numbers keep them cheap on the wire.
 */
function roundUsd(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

/**
 * A bucket mixes records from one model, but their cost provenance can differ
 * when only some records carried a reported cost. The weakest provenance in the
 * bucket wins so the UI never overstates confidence.
 */
function resolveCostSource(bucket: MutableBucket): UsageBucket["costSource"] {
  if (bucket.unpricedRecords === bucket.records) return "unpriced";
  if (bucket.providerReportedRecords === bucket.records) return "providerReported";
  return "modelPriced";
}
