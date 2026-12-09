import {
  isDroppableRoutineOtlpRecord,
  type TraceRecord,
  type TraceSink,
} from "@t3tools/shared/observability";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

export class BrowserTraceCollector extends Context.Service<
  BrowserTraceCollector,
  {
    readonly record: (records: ReadonlyArray<TraceRecord>) => Effect.Effect<void>;
  }
>()("t3/observability/BrowserTraceCollector") {}

/** @public Service construction is part of the canonical Effect module API. */
export const make = (
  sink: TraceSink,
  options: { readonly sampleRoutineSpans: boolean } = { sampleRoutineSpans: false },
): BrowserTraceCollector["Service"] =>
  BrowserTraceCollector.of({
    record: Effect.fn("BrowserTraceCollector.record")(function (records) {
      return Effect.sync(() => {
        for (const record of records) {
          if (
            options.sampleRoutineSpans &&
            record.type === "otlp-span" &&
            isDroppableRoutineOtlpRecord(record)
          ) {
            continue;
          }
          sink.push(record);
        }
      });
    }),
  });

export const layer = (
  sink: TraceSink,
  options: { readonly sampleRoutineSpans: boolean } = { sampleRoutineSpans: false },
) => Layer.succeed(BrowserTraceCollector, make(sink, options));
