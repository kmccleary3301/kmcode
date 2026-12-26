import { RegistryContext } from "@effect/atom-react";
import { presentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  AuthStandardClientScopes,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type AuthSessionState,
  type OrchestrationV2ThreadShell,
  type ThreadToolOverrides,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { apertureEnvironment } from "../../state/aperture";
import { serverEnvironment } from "../../state/server";
import { environmentSession } from "../../state/session";
import { environmentThreadShells, type threadEnvironment } from "../../state/threads";
import { ApertureProjectControl } from "./ApertureProjectControl";

const environmentId = EnvironmentId.make("aperture-control");
const threadId = ThreadId.make("thread-aperture-control");
const threadRef = { environmentId, threadId };
const AT = DateTime.makeUnsafe("2026-12-26T10:00:00Z");

const shell = (toolOverrides: ThreadToolOverrides): OrchestrationV2ThreadShell => ({
  id: threadId,
  projectId: ProjectId.make("project"),
  title: "Thread",
  providerInstanceId: ProviderInstanceId.make("codex"),
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  createdBy: "user",
  creationSource: "web",
  activeProviderThreadId: null,
  lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
  forkedFrom: null,
  latestRunId: null,
  activeRunId: null,
  status: "idle",
  pendingRuntimeRequest: null,
  latestVisibleMessage: null,
  latestUserMessageAt: null,
  hasActionableProposedPlan: false,
  itemCount: 0,
  visibleItemCount: 0,
  createdAt: AT,
  updatedAt: AT,
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  lastVisitedAt: null,
  deletedAt: null,
  toolOverrides,
});

const session: AuthSessionState = {
  authenticated: true,
  auth: {
    policy: "loopback-browser",
    bootstrapMethods: ["one-time-token"],
    sessionMethods: ["browser-session-cookie"],
    sessionCookieName: "t3_session",
  },
  scopes: AuthStandardClientScopes,
};

/** `toolOverrides` null is a draft: no thread on the server yet. */
function setup(toolOverrides: ThreadToolOverrides | null, enabled = true) {
  const registry = AtomRegistry.make({
    initialValues: [
      Atom.initialValue(serverEnvironment.settingsValueAtom(environmentId), {
        ...DEFAULT_SERVER_SETTINGS,
        aperture: { ...DEFAULT_SERVER_SETTINGS.aperture, enabled },
      }),
      Atom.initialValue(
        environmentSession.sessionStateAtom(environmentId),
        AsyncResult.success(session),
      ),
      Atom.initialValue(
        environmentThreadShells.quietThreadShellAtom(threadRef),
        toolOverrides === null ? null : presentThreadShell(environmentId, shell(toolOverrides)),
      ),
      Atom.initialValue(
        apertureEnvironment.projects({ environmentId, input: {} }),
        AsyncResult.success({
          projects: [
            { entity: "research", project: "llm" },
            { entity: "research", project: "vision" },
          ],
        }),
      ),
    ],
  });
  const saved: Array<ThreadToolOverrides> = [];
  const setOverridesCommand: typeof threadEnvironment.setToolOverrides = {
    label: "test:set-tool-overrides",
    run: (_registry, { input }) =>
      Effect.sync(() => {
        saved.push(input.toolOverrides);
        return { sequence: 1 };
      }),
  };
  return {
    saved,
    ui: (
      <RegistryContext value={registry}>
        <ApertureProjectControl threadRef={threadRef} setOverridesCommand={setOverridesCommand} />
      </RegistryContext>
    ),
    [Symbol.dispose]: () => registry.dispose(),
  };
}

it("shows the attached project, and keeps the thread's other switches when it changes", async () => {
  const switches = { mcpServers: { github: true }, skills: { "grill-me": false } };
  using env = setup({ ...switches, aperture: { entity: "research", project: "llm" } });
  await using screen = await render(env.ui);
  const button = screen.getByRole("button", { name: "Aperture: research/llm" });
  await expect.element(button).toHaveTextContent("llm");
  await button.click();
  await expect
    .element(page.getByRole("menuitemradio", { name: "research/llm" }))
    .toHaveAttribute("aria-checked", "true");
  await page.getByRole("menuitemradio", { name: "research/vision" }).click();
  await button.click();
  await page.getByRole("menuitemradio", { name: "Default project" }).click();
  expect(env.saved).toEqual([
    { ...switches, aperture: { entity: "research", project: "vision" } },
    switches,
  ]);
});

it("attaches a draft before it is sent", async () => {
  using env = setup(null);
  const draftId = DraftId.make("draft-aperture-control");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId({ environmentId, projectId: ProjectId.make("project") }, draftId, {
      threadId,
    });
  await using screen = await render(env.ui);
  await screen.getByRole("button", { name: "Aperture: Default project" }).click();
  await page.getByRole("menuitemradio", { name: "research/llm" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Aperture: research/llm" }))
    .toBeVisible();
  expect(useComposerDraftStore.getState().getDraftSession(draftId)?.aperture).toEqual({
    entity: "research",
    project: "llm",
  });
  expect(env.saved).toEqual([]);
});

it("is absent while Aperture is off", async () => {
  using env = setup({ aperture: { entity: "research", project: "llm" } }, false);
  await using screen = await render(env.ui);
  expect(screen.container.querySelector("button")).toBeNull();
});
