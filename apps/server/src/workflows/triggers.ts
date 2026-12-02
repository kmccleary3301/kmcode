import * as Duration from "effect/Duration";
import * as Schema from "effect/Schema";
import { parseTimeOfDay } from "../scheduledTasks/Schedule.ts";
import { checkOptions, durationOf } from "./options.ts";

export const Tick = Schema.Struct({ scheduledAt: Schema.String });
export type Tick = typeof Tick.Type;

export const WebhookRequest = Schema.Struct({
  method: Schema.String,
  headers: Schema.Record(Schema.String, Schema.String),
  query: Schema.String,
  body: Schema.String,
});
export type WebhookRequest = typeof WebhookRequest.Type;

export interface ScheduleTrigger {
  readonly kind: "schedule";
  readonly id: string;
  readonly schedule:
    | { readonly type: "interval"; readonly everyMs: number }
    | {
        readonly type: "fixed_time";
        readonly timeOfDay: string;
        readonly weekdays?: ReadonlyArray<number>;
      };
}

export interface WebhookTrigger {
  readonly kind: "webhook";
  readonly name: string;
  readonly key: ((request: WebhookRequest) => string | undefined) | undefined;
}

export type Trigger<Fires> = (ScheduleTrigger | WebhookTrigger) & {
  readonly fires?: (value: Fires) => void;
};

export const every = (interval: Duration.Input): Trigger<Tick> => {
  const label = `every(${typeof interval === "bigint" ? `${interval}n` : JSON.stringify(interval)})`;
  const everyMs = Duration.toMillis(durationOf(label, interval));
  if (!Number.isFinite(everyMs) || everyMs < 60_000)
    throw new Error(`${label} needs a finite interval of at least one minute.`);
  return { kind: "schedule", id: `every:${everyMs}`, schedule: { type: "interval", everyMs } };
};

const dailyId = (hour: number, minute: number, weekdays: ReadonlyArray<number>) => {
  const pad = (part: number) => String(part).padStart(2, "0");
  const days = weekdays.length === 0 || weekdays.length === 7 ? "all" : weekdays.join(",");
  return `daily:${pad(hour)}:${pad(minute)}:${days}`;
};

export const daily = (
  timeOfDay: string,
  options?: { readonly weekdays?: ReadonlyArray<number> },
): Trigger<Tick> => {
  checkOptions(`daily(\"${timeOfDay}\")`, options, ["weekdays"]);
  const time = parseTimeOfDay(timeOfDay);
  if (time === null)
    throw new Error(`daily(\"${timeOfDay}\") needs a 24-hour time such as \"09:00\".`);
  const weekdays = [...new Set(options?.weekdays ?? [])].toSorted();
  if (weekdays.some((day) => !Number.isInteger(day) || day < 0 || day > 6))
    throw new Error("Daily workflow weekdays must be integers from 0 (Sunday) to 6 (Saturday).");
  return {
    kind: "schedule",
    id: dailyId(time.hour, time.minute, weekdays),
    schedule: {
      type: "fixed_time",
      timeOfDay,
      ...(options?.weekdays === undefined ? {} : { weekdays }),
    },
  };
};

export const webhook = (
  name: string,
  options?: { readonly key?: (request: WebhookRequest) => string | undefined },
): Trigger<WebhookRequest> => {
  checkOptions(`webhook(\"${name}\")`, options, ["key"]);
  if (name.trim() === "") throw new Error("A workflow webhook needs a name.");
  return { kind: "webhook", name, key: options?.key };
};

export const checkTriggers = (
  workflow: string,
  triggers: ReadonlyArray<ScheduleTrigger | WebhookTrigger>,
) => {
  const schedules = new Set<string>();
  const hooks = new Set<string>();
  for (const trigger of triggers) {
    const seen = trigger.kind === "schedule" ? schedules : hooks;
    const id = trigger.kind === "schedule" ? trigger.id : trigger.name;
    if (seen.has(id))
      throw new Error(`Workflow \"${workflow}\" declares trigger \"${id}\" more than once.`);
    seen.add(id);
  }
};
