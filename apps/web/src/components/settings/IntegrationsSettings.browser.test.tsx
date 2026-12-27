import {
  PrimaryConnectionTarget,
  type ConnectionCatalogEntry,
  type EnvironmentPresentation,
} from "@t3tools/client-runtime/connection";
import {
  ApertureConnectionError,
  AuthAccessWriteScope,
  AuthSettingsWriteScope,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ORCHESTRATION_PROTOCOL_VERSION,
  ServerConfig,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, type Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { AppAtomRegistryProvider, appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentPresentations } from "~/state/presentation";
import { serverEnvironment } from "~/state/server";
import { environmentSession } from "~/state/session";
import { render } from "../../../test/render";
import { BrowserSettingsPanel } from "./IntegrationsSettings";
import { SettingsScopeProvider } from "./SettingsScopeContext";
import { ToolsSettingsPanel } from "./ToolsSettingsPanel";

const ENVIRONMENT_ID = EnvironmentId.make("aperture-settings");
const decodeServerConfig = Schema.decodeSync(ServerConfig);
const aperture = {
  enabled: true,
  apiUrl: "https://api.aperture.example",
  webUrl: "https://aperture.example",
  defaultEntity: "research",
  defaultProject: "training",
  apiKey: "••••••",
};

function seedAtom<A>(atom: Atom.Atom<A>, value: A) {
  const unmount = appAtomRegistry.mount(atom);
  const previous = appAtomRegistry.get(atom);
  const node = appAtomRegistry.ensureNode(atom);
  node.setInitialValue(value);
  return {
    [Symbol.dispose]() {
      node.setInitialValue(previous);
      unmount();
    },
  };
}

function connectedEnvironment(writable = true) {
  const entry: ConnectionCatalogEntry = {
    target: new PrimaryConnectionTarget({
      environmentId: ENVIRONMENT_ID,
      label: "Laptop",
      httpBaseUrl: location.origin,
      wsBaseUrl: location.origin.replace(/^http/, "ws"),
    }),
    enabled: true,
    profile: Option.none(),
    alternateRoutes: [],
  };
  const config = decodeServerConfig({
    environment: {
      environmentId: ENVIRONMENT_ID,
      label: entry.target.label,
      platform: { os: "linux", arch: "x64" },
      serverVersion: "1.0.0",
      orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
      capabilities: { repositoryIdentity: true, sideChats: true, freshContext: true },
    },
    auth: {
      policy: "loopback-browser",
      bootstrapMethods: ["one-time-token"],
      sessionMethods: ["browser-session-cookie"],
      sessionCookieName: "t3_session",
    },
    cwd: "/workspace",
    keybindingsConfigPath: "/workspace/keybindings.json",
    keybindings: [],
    issues: [],
    providers: [],
    availableEditors: [],
    observability: {
      logsDirectoryPath: "/workspace/logs",
      localTracingEnabled: false,
      otlpTracesEnabled: false,
      otlpMetricsEnabled: false,
    },
    settings: { aperture },
  });
  const presentation: EnvironmentPresentation = {
    entry,
    connection: { phase: "connected", error: null, traceId: null },
    serverConfig: config,
    refusedRouteIds: [],
  };
  using stack = new DisposableStack();
  stack.use(
    seedAtom(environmentPresentations.presentationsAtom, new Map([[ENVIRONMENT_ID, presentation]])),
  );
  stack.use(
    seedAtom(
      environmentSession.sessionStateAtom(ENVIRONMENT_ID),
      AsyncResult.success({
        authenticated: true,
        auth: config.auth,
        scopes: writable ? [AuthSettingsWriteScope, AuthAccessWriteScope] : [],
      }),
    ),
  );
  return stack.move();
}

function renderConnectedPanel() {
  return render(
    <AppAtomRegistryProvider>
      <SettingsScopeProvider search={{ machine: ENVIRONMENT_ID }} onChange={() => {}}>
        <BrowserSettingsPanel />
      </SettingsScopeProvider>
    </AppAtomRegistryProvider>,
    { router: "/settings/browser" },
  );
}

it("keeps MCP settings discoverable from the former Integrations page without a connected environment", async () => {
  await using screen = await render(
    <SettingsScopeProvider search={{}} onChange={() => {}}>
      <BrowserSettingsPanel />
    </SettingsScopeProvider>,
    { router: "/settings/browser" },
  );
  await expect.element(screen.getByRole("button", { name: "Test connection" })).toBeDisabled();
  await screen.getByRole("link", { name: "Open Tools" }).click();
  await expect.poll(() => screen.router?.state.location.pathname).toBe("/settings/tools");
  await screen.rerender(
    <SettingsScopeProvider singleEnvironment search={{}} onChange={() => {}}>
      <ToolsSettingsPanel />
    </SettingsScopeProvider>,
  );
  await expect
    .element(screen.getByText("Choose a connected environment to configure its MCP servers."))
    .toBeVisible();
});

it("saves only the edited Aperture fields and never displays the stored key", async () => {
  using _environment = connectedEnvironment();
  let settings = { ...DEFAULT_SERVER_SETTINGS, aperture };
  const saved = Promise.withResolvers<void>();
  using updates = vi
    .spyOn(serverEnvironment.updateSettings, "run")
    .mockImplementation((_registry, { input: { patch } }) => {
      settings = { ...settings, aperture: { ...settings.aperture, ...patch.aperture } };
      return Effect.promise(() => saved.promise).pipe(Effect.as(settings));
    });
  await using screen = await renderConnectedPanel();
  const enabled = screen.getByRole("switch", { name: "Enable Aperture" });
  const test = screen.getByRole("button", { name: "Test connection" });
  const key = screen.getByLabelText("Aperture API key", { exact: true });
  const clear = screen.getByRole("button", { name: "Clear Aperture API key" });
  await expect.element(enabled).toBeChecked();
  await expect.element(test).toBeEnabled();
  await expect.element(key).toHaveValue("");
  await expect.element(clear).toBeEnabled();
  await enabled.click();
  await expect.element(enabled).not.toBeChecked();
  await expect.element(test).toBeDisabled();
  saved.resolve();
  await expect.element(test).toBeEnabled();

  for (const [label, initial, next] of [
    ["Aperture API URL", aperture.apiUrl, "  "],
    ["Aperture web URL", aperture.webUrl, " https://app.example "],
    ["Aperture default entity", aperture.defaultEntity, " vision "],
    ["Aperture default project", aperture.defaultProject, " baseline "],
  ] as const) {
    const input = screen.getByLabelText(label);
    await expect.element(input).toHaveValue(initial);
    await input.fill(next);
    await userEvent.keyboard("{Enter}");
    await expect.element(input).toHaveValue(next.trim());
  }
  await expect.element(test).toBeDisabled();
  await key.fill("  ");
  await userEvent.keyboard("{Enter}");
  await expect.element(clear).toBeEnabled();
  await key.fill(" replacement ");
  await userEvent.keyboard("{Enter}");
  await expect.element(key).toHaveValue("");
  await clear.click();
  await expect.element(clear).not.toBeInTheDocument();
  await expect.element(key).toHaveAttribute("placeholder", "Not set");
  await expect
    .poll(() => updates.mock.calls.map(([, request]) => request.input.patch))
    .toEqual([
      { aperture: { enabled: false } },
      { aperture: { apiUrl: "" } },
      { aperture: { webUrl: "https://app.example" } },
      { aperture: { defaultEntity: "vision" } },
      { aperture: { defaultProject: "baseline" } },
      { aperture: { apiKey: "replacement" } },
      { aperture: { apiKey: "" } },
    ]);
});

it("saves exact addresses that may show KM Code and keeps a rejected draft", async () => {
  using _environment = connectedEnvironment();
  using updates = vi
    .spyOn(serverEnvironment.updateSettings, "run")
    .mockImplementation((_registry, { input: { patch } }) =>
      Effect.succeed({
        ...DEFAULT_SERVER_SETTINGS,
        aperture,
        embedOrigins: patch.embedOrigins ?? [],
      }),
    );
  await using screen = await renderConnectedPanel();
  const section = screen.getByRole("region", { name: "Aperture" });
  const field = section.getByRole("textbox", { name: "Pages that may show KM Code" });
  await field.fill("https://aperture.example.com/research");
  await userEvent.tab();
  await expect
    .element(section.getByRole("alert"))
    .toHaveTextContent(
      "https://aperture.example.com/research is not an exact address. Use one like https://aperture.example.com, with no path or wildcard. http:// works only for localhost and 127.0.0.1.",
    );
  await expect.element(field).toHaveValue("https://aperture.example.com/research");
  expect(updates).not.toHaveBeenCalled();

  await field.fill("https://aperture.example.com\nhttp://127.0.0.1:31704\n");
  await userEvent.tab();
  await expect.element(section.getByRole("alert")).not.toBeInTheDocument();
  await expect
    .poll(() => updates.mock.calls.map(([, request]) => request.input.patch))
    .toEqual([{ embedOrigins: ["https://aperture.example.com", "http://127.0.0.1:31704"] }]);
});

it("tests the saved Aperture connection and replaces viewer and project feedback on failure", async () => {
  using _environment = connectedEnvironment();
  const response = Promise.withResolvers<void>();
  using testConnection = vi
    .spyOn(serverEnvironment.testApertureConnection, "run")
    .mockReturnValueOnce(
      Effect.promise(() => response.promise).pipe(
        Effect.as({
          viewer: { id: "user-1", name: "Ada", email: "ada@example.com" },
          projects: [{ name: "training", displayName: "Model training" }, { name: "baseline" }],
        }),
      ),
    );
  await using screen = await renderConnectedPanel();
  const section = screen.getByRole("region", { name: "Aperture" });
  const test = section.getByRole("button", { name: "Test connection" });
  const status = section.getByRole("status");
  await expect.element(test).toBeEnabled();
  await test.click();
  await expect.element(section.getByRole("button", { name: "Testing…" })).toBeDisabled();
  expect(testConnection).toHaveBeenCalledExactlyOnceWith(appAtomRegistry, {
    environmentId: ENVIRONMENT_ID,
    input: {},
  });
  response.resolve();
  await expect.element(status.getByText("Connected as Ada (ada@example.com)")).toBeVisible();
  await expect.element(status.getByText("Model training")).toBeVisible();
  await expect.element(status.getByText("baseline")).toBeVisible();
  if (import.meta.env.VITE_CAPTURE_APERTURE === "1") {
    const { innerWidth, innerHeight } = window;
    await using _viewport = {
      [Symbol.asyncDispose]: () => page.viewport(innerWidth, innerHeight),
    };
    await page.viewport(1024, 900);
    await section.screenshot({ path: "../../../../../.parity-shots/settings-aperture.png" });
  }

  testConnection.mockReturnValueOnce(
    Effect.fail(
      ApertureConnectionError.make({ code: "unauthorized", message: "Invalid API key." }),
    ),
  );
  await test.click();
  await expect
    .element(section.getByRole("alert"))
    .toHaveTextContent("Aperture connection failed (unauthorized): Invalid API key.");
  await expect.element(status).not.toBeInTheDocument();
  await expect.element(test).toBeEnabled();
});

it.each([
  { viewer: { id: "user-2", email: "bob@example.com" }, identity: "bob@example.com" },
  { viewer: { id: "user-3" }, identity: "user-3" },
])(
  "shows $identity when the Aperture viewer has no name or projects",
  async ({ viewer, identity }) => {
    using _environment = connectedEnvironment();
    using _connection = vi
      .spyOn(serverEnvironment.testApertureConnection, "run")
      .mockReturnValue(Effect.succeed({ viewer, projects: [] }));
    await using screen = await renderConnectedPanel();
    const section = screen.getByRole("region", { name: "Aperture" });
    await section.getByRole("button", { name: "Test connection" }).click();
    await expect
      .element(section.getByRole("status").getByText(`Connected as ${identity}`))
      .toBeVisible();
    await expect
      .element(section.getByText("No projects were returned for the configured entity."))
      .toBeVisible();
  },
);

it("disables Aperture testing without settings write access", async () => {
  using _environment = connectedEnvironment(false);
  await using screen = await renderConnectedPanel();
  const test = screen.getByRole("button", { name: "Test connection" });
  await expect.element(screen.getByLabelText("Aperture API URL")).toHaveValue(aperture.apiUrl);
  await expect.element(test).toBeDisabled();
  await expect.element(screen.getByRole("switch", { name: "Enable Aperture" })).toBeDisabled();
});
