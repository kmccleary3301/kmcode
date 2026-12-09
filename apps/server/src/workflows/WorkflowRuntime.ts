import * as NodeAsyncHooks from "node:async_hooks";
import * as NodeModule from "node:module";
import * as NodeURL from "node:url";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Exit from "effect/Exit";
import * as Crypto from "effect/Crypto";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import {
  type WorkflowDefinitionChangeResult,
  type WorkflowDefinitionFile,
  type WorkflowDefinitionFiles,
  type WorkflowDefinitionProblem,
} from "@t3tools/contracts";
import * as WorkflowStore from "./WorkflowStore.ts";
import * as Workflows from "./Workflows.ts";
import type { WorkflowDefinition } from "./workflow.ts";
import * as api from "./api.ts";

const DEFINITION_FILE = /^[A-Za-z0-9_][\w.-]*\.(ts|mts|js|mjs)$/;
const naming =
  "Name the file with letters, digits, dashes, underscores and dots, ending in .ts, for example release.ts.";
const loads = new NodeAsyncHooks.AsyncLocalStorage<Array<unknown>>();
const loading = Semaphore.makeUnsafe(1);
let loadSequence = 0;
const required = NodeModule.createRequire(import.meta.url);

// A load's `?n` reaches only the file itself, so a file it imports would keep its first version.
// Packages keep theirs: they do not change while the server runs.
let reloadingImports: NodeModule.ModuleHooks | undefined;
/** The local files each load imported or failed to find, by its `?n`, so a rescan sees a helper change. */
const importsOf = new Map<string, Set<string>>();
const reloadImports = () => {
  reloadingImports ??= NodeModule.registerHooks({
    resolve(specifier, context, next) {
      const load = context.parentURL?.startsWith("file:")
        ? /\?\d+$/.exec(context.parentURL)?.[0]
        : undefined;
      let resolved: ReturnType<typeof next>;
      try {
        resolved = next(specifier, context);
      } catch (error) {
        // A local file not created yet: kept with the rest, so creating it reaches the rescan.
        if (load !== undefined && /^\.{0,2}\//.test(specifier) && context.parentURL !== undefined) {
          importsOf.get(load)?.add(NodeURL.fileURLToPath(new URL(specifier, context.parentURL)));
        }
        throw error;
      }
      if (
        load === undefined ||
        !resolved.url.startsWith("file:") ||
        resolved.url.includes("?") ||
        resolved.url.includes("/node_modules/")
      ) {
        return resolved;
      }
      importsOf.get(load)?.add(NodeURL.fileURLToPath(resolved.url));
      return { ...resolved, url: resolved.url + load };
    },
  });
};

/** A file with no `import` or `export` loads as CommonJS, which Node keeps by path, not address. */
const forget = (file: string) => {
  delete required.cache[file];
};

export const isDefinitionFileName = (name: string) => DEFINITION_FILE.test(name);

export class WorkflowDefinitionsLoadError extends Schema.TaggedError<WorkflowDefinitionsLoadError>()(
  "WorkflowDefinitionsLoadError",
  {
    module: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Could not load workflow definitions from ${this.module}.`;
  }
}

export class WorkflowDefinitions extends Context.Service<
  WorkflowDefinitions,
  {
    readonly read: Effect.Effect<WorkflowDefinitionFiles>;
    readonly save: (name: string, source: string) => Effect.Effect<WorkflowDefinitionChangeResult>;
    readonly remove: (name: string) => Effect.Effect<WorkflowDefinitionChangeResult>;
    /** Definitions that are ready to replace the running engine's registry. */
    readonly current: Effect.Effect<ReadonlyArray<WorkflowDefinition>>;
    readonly changes: Stream.Stream<ReadonlyArray<WorkflowDefinition>>;
  }
>()("t3/workflows/WorkflowRuntime/WorkflowDefinitions") {}

const isDefinition = (value: unknown): value is WorkflowDefinition => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  return (
    "name" in value &&
    typeof value.name === "string" &&
    "version" in value &&
    typeof value.version === "number" &&
    "payload" in value &&
    (typeof value.payload === "object" || typeof value.payload === "function") &&
    value.payload !== null &&
    "body" in value &&
    typeof value.body === "function" &&
    "triggers" in value &&
    Array.isArray(value.triggers) &&
    "resumeAfter" in value &&
    Array.isArray(value.resumeAfter) &&
    "asks" in value &&
    typeof value.asks === "object" &&
    value.asks !== null &&
    "registry" in value &&
    typeof value.registry === "object" &&
    value.registry !== null &&
    "encodePayload" in value.registry &&
    typeof value.registry.encodePayload === "function" &&
    "runBody" in value.registry &&
    typeof value.registry.runBody === "function"
  );
};

const definitionAt = async (
  url: string,
  registered: Array<unknown>,
): Promise<ReadonlyArray<WorkflowDefinition>> => {
  const workflow: typeof api.workflow = (...args) => {
    const current = loads.getStore();
    if (current === undefined)
      throw new Error("T3.workflow must be called while its definition file loads.");
    const definition = api.workflow(...args);
    current.push(definition);
    return definition;
  };
  Object.assign(globalThis, {
    T3: { ...api, workflow },
    Effect,
    Schema,
    Duration,
    Option,
    Schedule,
  });
  // The target is selected from the server's local workflow folder at runtime.
  const loaded: unknown = await loads.run(registered, () => import(url));
  if (typeof loaded !== "object" || loaded === null)
    throw new Error("The definition module must export a workflow or an array of workflows.");
  const exported = "default" in loaded ? loaded.default : undefined;
  const listed = exported === undefined ? [] : Array.isArray(exported) ? exported : [exported];
  if (exported !== undefined && !Array.isArray(exported) && !isDefinition(exported)) {
    throw new Error("The default export is not a workflow or a list of workflows.");
  }
  const definitions = [...new Set([...registered, ...listed])];
  const valid = definitions.filter(isDefinition);
  if (valid.length !== definitions.length)
    throw new Error("The module exported something that is not a workflow definition.");
  return valid;
};

export const loadDefinitions = Effect.fn("WorkflowRuntime.loadDefinitions")(function* (
  module: string,
  revision = 0,
  imports = new Set<string>(),
) {
  const path = yield* Path.Path;
  const file = path.resolve(module);
  const loadTag = revision === 0 ? "" : `?${revision}`;
  const url = `${NodeURL.pathToFileURL(file).href}${loadTag}`;
  const registered: Array<unknown> = [];
  return yield* loading.withPermits(1)(
    Effect.tryPromise({
      try: () => {
        forget(file);
        reloadImports();
        if (loadTag !== "") importsOf.set(loadTag, imports);
        return definitionAt(url, registered).finally(() => {
          if (loadTag !== "") importsOf.delete(loadTag);
          forget(file);
        });
      },
      catch: (cause) => new WorkflowDefinitionsLoadError({ module, cause }),
    }),
  );
});

const problem = (message: string, file?: string): WorkflowDefinitionProblem => ({
  message,
  ...(file === undefined ? {} : { file }),
});

const loadProblem = (
  error: WorkflowDefinitionsLoadError,
  loadedFrom: string,
  file: string,
): WorkflowDefinitionProblem => {
  const cause = error.cause;
  const stack = cause instanceof Error ? (cause.stack ?? "") : "";
  const name = loadedFrom.split(/[\\/]/).at(-1) ?? loadedFrom;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Node names the place as `file:///…/name.ts:12` or `…/name.ts:12:5`, with a `?n` when reloaded.
  const match = new RegExp(`(?:^|[\\\\/])${escaped}(?:\\?\\d+)?:(\\d+)`).exec(stack);
  const line = match === null ? undefined : Number(match[1]);
  const message =
    cause instanceof Error && cause.message.length > 0 ? cause.message : error.message;
  return { message, file, ...(line === undefined ? {} : { line }) };
};

const emptyFiles = (directory: string, single: boolean): WorkflowDefinitionFiles => ({
  directory,
  single,
  files: [],
  problems: [],
  revision: 0,
  problem: null,
});

export const make = Effect.fn("WorkflowRuntime.make")(function* (where: string) {
  const crypto = yield* Crypto.Crypto;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const store = yield* WorkflowStore.WorkflowStore;
  const target = path.resolve(where);
  const single = DEFINITION_FILE.test(path.basename(target));
  const directory = single ? path.dirname(target) : target;
  yield* fs.makeDirectory(directory, { recursive: true });
  const state = yield* SubscriptionRef.make(emptyFiles(directory, single));
  const changed = yield* PubSub.unbounded<ReadonlyArray<WorkflowDefinition>>();
  const lock = yield* Semaphore.make(1);
  const good = new Map<string, ReadonlyArray<WorkflowDefinition>>();
  let latest: ReadonlyArray<WorkflowDefinition> = [];
  let revision = 0;

  const refresh = lock.withPermits(1)(
    Effect.gen(function* () {
      const names = single ? [path.basename(target)] : yield* fs.readDirectory(directory);
      const files: Array<WorkflowDefinitionFile> = [];
      const definitions: Array<WorkflowDefinition> = [];
      const problems: Array<WorkflowDefinitionProblem> = [];
      for (const name of names.toSorted()) {
        if (!DEFINITION_FILE.test(name)) continue;
        const filePath = path.resolve(directory, name);
        const source = yield* fs.readFileString(filePath).pipe(Effect.orElseSucceed(() => ""));
        const imports = new Set<string>();
        const loaded = yield* Effect.result(
          Effect.provideService(
            loadDefinitions(filePath, ++loadSequence, imports),
            Path.Path,
            path,
          ),
        );
        if (loaded._tag === "Failure") {
          const old = good.get(name) ?? [];
          definitions.push(...old);
          const issue = loadProblem(loaded.failure, filePath, name);
          problems.push(issue);
          files.push({
            name,
            source,
            workflows: old.map((definition) => `${definition.name}@${definition.version}`),
            problems: [issue],
          });
          continue;
        }
        // Alone and with no runs to keep, a file can only be wrong by defining a version twice.
        const fileSeen = new Set<string>();
        let duplicateTag: string | undefined;
        for (const definition of loaded.success) {
          const tag = `${definition.name}@${definition.version}`;
          if (fileSeen.has(tag)) {
            duplicateTag = tag;
            break;
          }
          fileSeen.add(tag);
        }
        if (duplicateTag !== undefined) {
          const old = good.get(name) ?? [];
          definitions.push(...old);
          const issue = problem(`${duplicateTag} is defined more than once.`, name);
          problems.push(issue);
          files.push({
            name,
            source,
            workflows: old.map((definition) => `${definition.name}@${definition.version}`),
            problems: [issue],
          });
          continue;
        }
        good.set(name, loaded.success);
        definitions.push(...loaded.success);
        files.push({
          name,
          source,
          workflows: loaded.success.map((definition) => `${definition.name}@${definition.version}`),
          problems: [],
        });
      }
      const seen = new Map<string, string>();
      for (const definition of definitions) {
        const tag = `${definition.name}@${definition.version}`;
        const prior = seen.get(tag);
        if (prior !== undefined) {
          const issue = problem(`${tag} is defined in both ${prior} and another file.`);
          problems.push(issue);
        } else {
          seen.set(tag, "a workflow definition file");
        }
      }
      latest = definitions;
      revision++;
      const next: WorkflowDefinitionFiles = {
        directory,
        single,
        files,
        problems,
        revision,
        problem: problems.length === 0 ? null : problems[0]!.message,
      };
      yield* SubscriptionRef.set(state, next);
      yield* PubSub.publish(changed, definitions);
      return definitions;
    }),
  );

  yield* refresh;
  const watch = Effect.suspend(() =>
    Stream.runForEach(
      fs.watch(directory, { recursive: !single }).pipe(Stream.debounce(Duration.millis(100))),
      () => refresh.pipe(Effect.ignoreCause({ log: true })),
    ),
  ).pipe(
    Effect.ignoreCause({ log: true }),
    Effect.repeat(Schedule.spaced(Duration.seconds(1))),
    Effect.forkScoped,
  );
  yield* watch;

  const read: WorkflowDefinitions["Service"]["read"] = SubscriptionRef.get(state);
  const save: WorkflowDefinitions["Service"]["save"] = (name, source) =>
    Effect.provideService(
      Effect.gen(function* () {
        if (!DEFINITION_FILE.test(name) || name.startsWith("."))
          return { changed: false, problems: [problem(naming, name)] };
        if (single && name !== path.basename(target))
          return {
            changed: false,
            problems: [
              problem(
                "This server was pointed at one definition file; another cannot be added beside it.",
                name,
              ),
            ],
          };
        const filePath = path.resolve(directory, name);
        const temporaryId = yield* crypto.randomUUIDv4.pipe(Effect.orDie);
        const temporary = path.join(directory, `.${name}.${temporaryId}.ts`);
        yield* fs.writeFileString(temporary, source);
        const checked = yield* Effect.result(
          Effect.provideService(loadDefinitions(temporary, ++loadSequence), Path.Path, path),
        );
        yield* fs.remove(temporary).pipe(Effect.ignore);
        if (checked._tag === "Failure")
          return { changed: false, problems: [loadProblem(checked.failure, temporary, name)] };
        const current = yield* SubscriptionRef.get(state);
        const candidates = current.files
          .flatMap((file) => (file.name === name ? [] : (good.get(file.name) ?? [])))
          .concat(checked.success);
        const names = new Set<string>();
        for (const definition of candidates) {
          const tag = `${definition.name}@${definition.version}`;
          if (names.has(tag))
            return {
              changed: false,
              problems: [problem(`${tag} is defined more than once.`, name)],
            };
          names.add(tag);
        }
        const unfinished = yield* store.unfinished;
        const nextTags = new Set(
          checked.success.map((definition) => `${definition.name}@${definition.version}`),
        );
        const previous = good.get(name) ?? [];
        for (const old of previous) {
          if (
            !nextTags.has(`${old.name}@${old.version}`) &&
            unfinished.some((run) => run.workflow === old.name && run.version === old.version)
          ) {
            return {
              changed: false,
              problems: [
                problem(`Keep ${old.name}@${old.version} defined until its active runs end.`, name),
              ],
            };
          }
        }
        yield* fs.writeFileString(filePath, source);
        yield* refresh;
        const updated = yield* SubscriptionRef.get(state);
        return {
          changed: true,
          problems: updated.files.find((file) => file.name === name)?.problems ?? [],
        };
      }).pipe(
        Effect.catch(() =>
          Effect.succeed({
            changed: false,
            problems: [problem("Unable to save workflow definition.", name)],
          }),
        ),
      ),
      Path.Path,
      path,
    );
  const remove: WorkflowDefinitions["Service"]["remove"] = (name) =>
    Effect.provideService(
      Effect.gen(function* () {
        if (single)
          return {
            changed: false,
            problems: [
              problem(
                "This server was pointed at one definition file; it cannot be removed here.",
                name,
              ),
            ],
          };
        if (!DEFINITION_FILE.test(name) || name.startsWith("."))
          return { changed: false, problems: [problem(naming, name)] };
        const current = yield* SubscriptionRef.get(state);
        const existing = current.files.find((file) => file.name === name);
        if (existing === undefined) return { changed: false, problems: [] };
        const active = yield* store.unfinished;
        const held = (good.get(name) ?? []).find((definition) =>
          active.some(
            (run) => run.workflow === definition.name && run.version === definition.version,
          ),
        );
        if (held !== undefined)
          return {
            changed: false,
            problems: [
              problem(`Keep ${held.name}@${held.version} defined until its active runs end.`, name),
            ],
          };
        yield* fs.remove(path.resolve(directory, name));
        good.delete(name);
        yield* refresh;
        return { changed: true, problems: [] };
      }).pipe(
        Effect.catch(() =>
          Effect.succeed({
            changed: false,
            problems: [problem("Unable to remove workflow definition.", name)],
          }),
        ),
      ),
      Path.Path,
      path,
    );

  return WorkflowDefinitions.of({
    read,
    save,
    remove,
    current: Effect.sync(() => latest),
    changes: Stream.fromPubSub(changed),
  });
});

export const layer = (where: string) => Layer.effect(WorkflowDefinitions, make(where));

/**
 * Turns the workflow runtime into a live service. Disabling it closes the
 * engine's scope; its durable runs remain in storage and resume on re-enable.
 */
export const gate = Effect.fn("WorkflowRuntime.gate")(function* <E, R>(
  runtime: Effect.Effect<
    Context.Context<Workflows.Workflows | WorkflowDefinitions>,
    E,
    R | Scope.Scope
  >,
  where: string,
) {
  const path = yield* Path.Path;
  const outer = yield* Scope.Scope;
  const services = yield* Effect.context<R>();
  const target = path.resolve(where);
  const single = DEFINITION_FILE.test(path.basename(target));
  const offProblem = { message: Workflows.OFF };
  const offDefinitions = WorkflowDefinitions.of({
    read: Effect.succeed({
      directory: single ? path.dirname(target) : target,
      single,
      files: [],
      problems: [offProblem],
      revision: 0,
      problem: null,
    }),
    save: () => Effect.succeed({ changed: false, problems: [offProblem] }),
    remove: () => Effect.succeed({ changed: false, problems: [offProblem] }),
    current: Effect.succeed([]),
    changes: Stream.empty,
  });
  const offContext = Context.make(Workflows.Workflows, Workflows.off).pipe(
    Context.add(WorkflowDefinitions, offDefinitions),
  );
  const lock = yield* Semaphore.make(1);
  let ready = Deferred.makeUnsafe<Context.Context<Workflows.Workflows | WorkflowDefinitions>>();
  Deferred.doneUnsafe(ready, Exit.succeed(offContext));
  let scope: Scope.Closeable | undefined;
  const turns = yield* SubscriptionRef.make(0);

  const turn = Effect.fn("WorkflowRuntime.turn")(
    function* (on: boolean) {
      if (on === (scope !== undefined)) return;
      const next =
        Deferred.makeUnsafe<Context.Context<Workflows.Workflows | WorkflowDefinitions>>();
      ready = next;
      if (scope !== undefined) yield* Scope.close(scope, Exit.void);
      scope = undefined;
      if (on) {
        const opened = yield* Scope.fork(outer);
        const started = yield* runtime.pipe(
          Effect.provideService(Scope.Scope, opened),
          Effect.provideContext(services),
          Effect.exit,
        );
        if (Exit.isSuccess(started)) {
          scope = opened;
          yield* Deferred.succeed(next, started.value);
        } else {
          yield* Scope.close(opened, Exit.void);
          yield* Effect.logWarning("Workflows did not start", Cause.pretty(started.cause));
        }
      }
      if (scope === undefined) yield* Deferred.succeed(next, offContext);
      yield* SubscriptionRef.update(turns, (count) => count + 1);
      yield* Effect.logInfo(scope === undefined ? "Workflows are off" : "Workflows are on");
    },
    Effect.uninterruptible,
    lock.withPermits(1),
  );

  const live = Effect.suspend(() => Deferred.await(ready));
  const current = Effect.map(live, Context.get(Workflows.Workflows));
  const definitions = Effect.map(live, Context.get(WorkflowDefinitions));
  const followed = <A>(pick: (service: Workflows.Workflows["Service"]) => Stream.Stream<A>) =>
    SubscriptionRef.changes(turns).pipe(
      Stream.switchMap(() => Stream.unwrap(Effect.map(current, pick))),
    );
  const service = Workflows.Workflows.of({
    start: Effect.fn("Workflows.start")(function* (...input) {
      return yield* (yield* current).start(...input);
    }),
    signal: Effect.fn("Workflows.signal")(function* (...input) {
      return yield* (yield* current).signal(...input);
    }),
    answer: Effect.fn("Workflows.answer")(function* (...input) {
      return yield* (yield* current).answer(...input);
    }),
    resume: Effect.fn("Workflows.resume")(function* (...input) {
      return yield* (yield* current).resume(...input);
    }),
    cancel: Effect.fn("Workflows.cancel")(function* (...input) {
      return yield* (yield* current).cancel(...input);
    }),
    withdraw: Effect.fn("Workflows.withdraw")(function* (...input) {
      return yield* (yield* current).withdraw(...input);
    }),
    get: Effect.fn("Workflows.get")(function* (...input) {
      return yield* (yield* current).get(...input);
    }),
    list: Effect.fn("Workflows.list")(function* (...input) {
      return yield* (yield* current).list(...input);
    }),
    about: Effect.fn("Workflows.about")(function* (...input) {
      return yield* (yield* current).about(...input);
    }),
    waitFor: Effect.fn("Workflows.waitFor")(function* (...input) {
      while (true) {
        const turned = yield* SubscriptionRef.get(turns);
        const active = yield* current;
        const next = SubscriptionRef.changes(turns).pipe(
          Stream.filter((count) => count !== turned),
          Stream.runHead,
        );
        const waited = yield* active
          .waitFor(...input)
          .pipe(Effect.asSome, Effect.raceFirst(Effect.as(next, Option.none())));
        if (Option.isSome(waited)) return waited.value;
      }
    }),
    questions: Effect.flatMap(current, (active) => active.questions),
    unfinished: Effect.flatMap(current, (active) => active.unfinished),
    hooks: Effect.flatMap(current, (active) => active.hooks),
    deliver: Effect.fn("Workflows.deliver")(function* (...input) {
      return yield* (yield* current).deliver(...input);
    }),
    stored: Effect.fn("Workflows.stored")(function* (...input) {
      return yield* (yield* current).stored(...input);
    }),
    storeSet: Effect.fn("Workflows.storeSet")(function* (...input) {
      return yield* (yield* current).storeSet(...input);
    }),
    storeDelete: Effect.fn("Workflows.storeDelete")(function* (...input) {
      return yield* (yield* current).storeDelete(...input);
    }),
    watch: followed((active) => active.watch),
    counts: followed((active) => active.counts),
    sweep: Effect.flatMap(current, (active) => active.sweep),
  });
  const definitionChanges = SubscriptionRef.changes(turns).pipe(
    Stream.switchMap(() => Stream.unwrap(Effect.map(definitions, (active) => active.changes))),
  );
  return {
    turn,
    context: Context.make(Workflows.Workflows, service).pipe(
      Context.add(
        WorkflowDefinitions,
        WorkflowDefinitions.of({
          read: Effect.flatMap(definitions, (active) => active.read),
          save: Effect.fn("WorkflowDefinitions.save")(function* (name, source) {
            return yield* (yield* definitions).save(name, source);
          }),
          remove: Effect.fn("WorkflowDefinitions.remove")(function* (name) {
            return yield* (yield* definitions).remove(name);
          }),
          current: Effect.flatMap(definitions, (active) => active.current),
          changes: definitionChanges,
        }),
      ),
    ),
  };
});
