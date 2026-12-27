import { RegistryContext } from "@effect/atom-react";
import {
  AVAILABLE_CONNECTION_STATE,
  EnvironmentRegistry,
  EnvironmentSupervisor,
  PrimaryConnectionTarget,
  type ConnectionCatalogEntry,
  type NetworkStatus,
  type SupervisorConnectionState,
} from "@t3tools/client-runtime/connection";
import { createApertureEnvironmentAtoms } from "@t3tools/client-runtime/state/aperture";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import {
  WS_METHODS,
  type ApertureObjectCard,
  type ApertureResolveObjectsInput,
  type ApertureResolveObjectsResult,
  type EnvironmentId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "../../index.css";
import {
  answerRpc,
  ENVIRONMENT_ID,
  fakeDriver,
  installFakeEnvironment,
} from "../../../test/fakeEnvironment";
import { act, fakeTimers, render } from "../../../test/render";
import { apertureEnvironment } from "../../state/aperture";
import { serverEnvironment } from "../../state/server";
import ChatMarkdown from "../ChatMarkdown";
import { SharedTooltipProvider } from "../ui/shared-tooltip";
import { ApertureObjectChip } from "./ApertureObjectChip";

const WEB = "https://aperture.example.com";

const card = (path: string, changes: Partial<ApertureObjectCard> = {}): ApertureObjectCard => ({
  path,
  status: "ok",
  kind: "run",
  entity: "research",
  project: "llm",
  id: path.slice(path.lastIndexOf("/") + 1),
  title: `Title of ${path}`,
  state: "finished",
  tone: "ok",
  detail: "kyle · 2h 4m",
  updatedAt: "2026-12-26T10:00:00Z",
  live: false,
  ...changes,
});

const unused = () => Effect.die("Not part of this test.");

const lease = fakeDriver.connect({
  target: new PrimaryConnectionTarget({
    environmentId: ENVIRONMENT_ID,
    label: "Test",
    httpBaseUrl: window.location.origin,
    wsBaseUrl: window.location.origin.replace(/^http/, "ws"),
  }),
  profile: Option.none(),
  enabled: true,
});

/** One connected environment whose session is the fake one. */
const layerRegistry = Layer.effect(
  EnvironmentRegistry.EnvironmentRegistry,
  Effect.gen(function* () {
    const { prepared, session } = yield* lease;
    const connected: SupervisorConnectionState = {
      ...AVAILABLE_CONNECTION_STATE,
      phase: "connected",
    };
    const supervisor = Layer.succeed(EnvironmentSupervisor.EnvironmentSupervisor, {
      target: prepared.target,
      state: yield* SubscriptionRef.make(connected),
      session: yield* SubscriptionRef.make(Option.some(session)),
      prepared: yield* SubscriptionRef.make(Option.some(prepared)),
      connect: Effect.void,
      disconnect: Effect.void,
      retryNow: Effect.void,
    });
    return EnvironmentRegistry.EnvironmentRegistry.of({
      entries: yield* SubscriptionRef.make<ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>>(
        new Map(),
      ),
      networkStatus: yield* SubscriptionRef.make<NetworkStatus>("online"),
      start: Effect.void,
      relayGeneration: Effect.succeed(0),
      register: unused,
      assertKnownAddress: unused,
      reconcilePlatform: unused,
      remove: unused,
      removeRoute: unused,
      reorderRoutes: unused,
      followServerLabel: unused,
      removeRelayEnvironments: unused,
      retryNow: unused,
      setEnabled: unused,
      setPinned: unused,
      setCompatibility: unused,
      state: () => Effect.succeed(connected),
      stateChanges: () => Stream.make(connected),
      run: (_id, effect) => Effect.provide(effect, supervisor),
      runStream: (_id, stream) => Stream.provide(stream, supervisor),
      followStream: (_id, stream) => Stream.provide(stream, supervisor),
    });
  }),
);

function setup() {
  const stack = new DisposableStack();
  stack.use(
    installFakeEnvironment([], { settings: { aperture: { enabled: true, webUrl: `${WEB}/` } } }),
  );
  return {
    objects: createApertureEnvironmentAtoms(Atom.runtime(layerRegistry)),
    registry: stack.adopt(AtomRegistry.make(), (made) => made.dispose()),
    [Symbol.dispose]: () => stack.dispose(),
  };
}

/** Answers `aperture.resolveObjects` from `reply`, and records the paths of each request. */
function answerObjects(reply: (path: string) => ApertureResolveObjectsResult["objects"][number]) {
  const requests: Array<ReadonlyArray<string>> = [];
  const answer = answerRpc(
    WS_METHODS.apertureResolveObjects,
    ({ paths }: ApertureResolveObjectsInput) =>
      Effect.sync(() => {
        requests.push(paths);
        return { objects: paths.map(reply) };
      }),
  );
  return { requests, [Symbol.dispose]: () => answer[Symbol.dispose]() };
}

it("asks once for every chip on screen, and draws each answer", async () => {
  using env = setup();
  const paths = Array.from({ length: 30 }, (_, index) => `/research/llm/runs/r${index}`);
  using server = answerObjects((path) =>
    path.endsWith("/r1")
      ? { path, status: "unavailable" }
      : card(path, path.endsWith("/r2") ? { kind: "dataset", state: null, tone: "neutral" } : {}),
  );
  const onClick = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
  const chip = (path: string, key: string) => (
    // One to a line, so a shorter title brings no other chip into view.
    <p key={key}>
      <ApertureObjectChip
        environmentId={ENVIRONMENT_ID}
        path={path}
        href={WEB + path}
        label={null}
        objects={env.objects}
        link={
          <a href={WEB + path} target="_blank" rel="noreferrer" onClick={onClick}>
            {WEB + path}
          </a>
        }
      />
    </p>
  );
  await using screen = await render(
    <RegistryContext value={env.registry}>
      {[...paths.map((path) => chip(path, path)), chip("/research/llm/runs/r0", "again")]}
      <div style={{ height: 5000 }} />
      {chip("/research/llm/runs/below", "below")}
    </RegistryContext>,
  );
  await expect
    .element(screen.getByRole("link", { name: "Title of /research/llm/runs/r29, finished" }))
    .toBeVisible();
  expect(server.requests).toEqual([paths]);

  // No card: the link as written.
  await expect
    .element(screen.getByRole("link", { name: `${WEB}/research/llm/runs/r1`, exact: true }))
    .toBeVisible();
  // A kind this version does not know still draws.
  const unknown = screen.getByRole("link", { name: "Title of /research/llm/runs/r2", exact: true });
  expect(unknown.element().querySelector("svg.lucide-box")).not.toBeNull();
  expect(unknown.element().querySelector("[data-tone=neutral]")).not.toBeNull();

  // The chip opens the way the link does.
  // Streamed text renders the message again and again; the chips stay observed as they are.
  using observe = vi.spyOn(IntersectionObserver.prototype, "observe");
  await screen.rerender(
    <RegistryContext value={env.registry}>
      {[...paths.map((path) => chip(path, path)), chip("/research/llm/runs/r0", "again")]}
      <div style={{ height: 5000 }} />
      {chip("/research/llm/runs/below", "below")}
      <p>more</p>
    </RegistryContext>,
  );
  await expect.element(screen.getByText("more")).toBeInTheDocument();
  expect(observe).not.toHaveBeenCalled();

  await expect.element(unknown).toHaveAttribute("href", `${WEB}/research/llm/runs/r2`);
  await unknown.click();
  expect(onClick).toHaveBeenCalledOnce();
});

it("refreshes live cards together, only while they are on screen", async () => {
  using env = setup();
  let state = "running";
  // The refresh clock starts with the first render.
  using _timers = fakeTimers();
  using server = answerObjects((path) =>
    path.endsWith("/done") ? card(path) : card(path, { state, live: state === "running" }),
  );
  const paths = ["a", "b", "done"].map((id) => `/research/llm/runs/${id}`);
  await using screen = await render(
    <RegistryContext value={env.registry}>
      {paths.map((path) => (
        <ApertureObjectChip
          key={path}
          environmentId={ENVIRONMENT_ID}
          path={path}
          href={WEB + path}
          label={path}
          objects={env.objects}
          link={<a href={WEB + path}>{path}</a>}
        />
      ))}
      <div style={{ height: 5000 }} />
      <p>End</p>
    </RegistryContext>,
  );
  const link = (state: string) => screen.getByRole("link", { name: `${paths[0]}, ${state}` });
  await vi.waitFor(async () => {
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(link("running").query()).not.toBeNull();
  });
  expect(server.requests).toEqual([paths]);
  await act(() => vi.advanceTimersByTimeAsync(15_100));
  expect(server.requests).toEqual([paths, paths.slice(0, 2)]);

  // Off screen nothing is asked; the card stays.
  screen.getByText("End").element().scrollIntoView();
  await vi.waitFor(async () => {
    const before = server.requests.length;
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(server.requests).toHaveLength(before);
  });
  await expect.element(link("running")).toBeInTheDocument();

  // Back on screen it refreshes until the run ends.
  state = "finished";
  link("running").element().scrollIntoView();
  await vi.waitFor(async () => {
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(link("finished").query()).not.toBeNull();
  });
  const settled = server.requests.length;
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(server.requests).toHaveLength(settled);
});

it("stops asking for a live object that stays unavailable", async () => {
  using env = setup();
  const path = "/research/llm/runs/deleted";
  using _timers = fakeTimers();
  let gone = false;
  using server = answerObjects((asked) =>
    gone ? { path: asked, status: "unavailable" } : card(asked, { state: "running", live: true }),
  );
  await using screen = await render(
    <RegistryContext value={env.registry}>
      <ApertureObjectChip
        environmentId={ENVIRONMENT_ID}
        path={path}
        href={WEB + path}
        label="Run"
        objects={env.objects}
        link={<a href={WEB + path}>Run</a>}
      />
    </RegistryContext>,
  );
  await vi.waitFor(async () => {
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(screen.getByRole("link", { name: "Run, running" }).query()).not.toBeNull();
  });
  gone = true;
  for (let tick = 0; tick < 8; tick++) await act(() => vi.advanceTimersByTimeAsync(15_100));
  await expect.element(screen.getByRole("link", { name: "Run", exact: true })).toBeVisible();
  expect(server.requests).toHaveLength(4);
});

it("draws an address in a message without moving the text around it", async () => {
  using env = setup();
  const path = "/research/llm/runs/7hjxw8ew";
  const config = await executeAtomQuery(
    env.registry,
    Atom.runtime(Layer.empty).atom(Effect.flatMap(lease, ({ session }) => session.initialConfig)),
  );
  if (config._tag === "Failure") throw new Error("The fake environment has no config.");
  const known = AtomRegistry.make({
    initialValues: [
      Atom.initialValue(serverEnvironment.configValueAtom(ENVIRONMENT_ID), config.value),
    ],
  });
  using _known = { [Symbol.dispose]: () => known.dispose() };
  await using screen = await render(
    <RegistryContext value={known}>
      <SharedTooltipProvider>
        <div style={{ width: 320 }}>
          <ChatMarkdown
            cwd={undefined}
            environmentId={ENVIRONMENT_ID}
            text={`The [baseline with a long name that has to wrap onto another line](${WEB}${path}) run is done.\n\nSee ${WEB}${path} and [docs](${WEB}/docs).`}
          />
        </div>
      </SharedTooltipProvider>
    </RegistryContext>,
  );
  // The first paint is replaced once the message is compiled.
  await vi.waitFor(() => {
    expect(screen.container.querySelector("[data-markdown-pending]")).toBeNull();
    expect(
      screen.container.querySelector("[data-stream-mdx], [data-markdown-document]"),
    ).not.toBeNull();
  });
  const written = screen.getByRole("link", { name: /^baseline/ });
  await expect.element(written).toBeVisible();
  const place = () => {
    const after = document.createRange();
    const text = written.element().closest("p")?.lastChild;
    if (!text) throw new Error("The paragraph has no text after the link.");
    after.selectNodeContents(text);
    const { left, top, height } = after.getBoundingClientRect();
    return { left: Math.round(left), top: Math.round(top), height: Math.round(height) };
  };
  await document.fonts.ready;
  const before = place();
  const object = card(path, { title: "Baseline" });
  await act(() =>
    known.set(apertureEnvironment.objectCard({ environmentId: ENVIRONMENT_ID, path }), {
      card: object,
      retries: 0,
    }),
  );
  await expect.element(written).toHaveAccessibleName(/another line, finished$/);
  expect(place()).toEqual(before);

  // A bare address reads as the object's title; other Aperture pages stay links.
  await expect
    .element(screen.getByRole("link", { name: "Baseline, finished", exact: true }))
    .toHaveAttribute("target", "_blank");
  await expect.element(screen.getByRole("link", { name: "docs", exact: true })).toBeVisible();
  // The middle of a wrapped link can fall between its lines, so point at its start.
  await written.hover({ position: { x: 40, y: 8 } });
  await expect.element(page.getByText("finished · kyle · 2h 4m")).toBeVisible();
});
