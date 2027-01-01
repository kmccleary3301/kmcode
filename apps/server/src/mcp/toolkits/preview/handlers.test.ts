// oxlint-disable-next-line effecttsgo/node-builtin-import -- Real loopback HTTP server for cross-origin OOPIF test.
import * as NodeHttp from "node:http";

import { describe, expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  EnvironmentId,
  PreviewTabId,
  ProjectId,
  ProviderInstanceId,
  SecretProviderId,
  SecretRef,
  ThreadId,
  TurnItemId,
  type PreviewAutomationInspectResult,
  type PreviewAutomationRequest,
  type PreviewAutomationSnapshot,
  type PreviewAutomationStatus,
} from "@t3tools/contracts";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { flow } from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Stream from "effect/Stream";
import { chromium } from "playwright-core";

import { createPendingAttachmentId } from "../../../attachmentStore.ts";
import * as ServerSecretStore from "../../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../../config.ts";
import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as DesktopBrowserChannel from "../../../preview/DesktopBrowserChannel.ts";
import * as PreviewManager from "../../../preview/Manager.ts";
import * as PreviewAgentActivity from "../../../preview/PreviewAgentActivity.ts";
import * as PreviewBrowser from "../../../preview/PreviewBrowser.ts";
import * as ServerBrowser from "../../../preview/ServerBrowser.ts";
import * as LocalKeychainVault from "../../../secrets/LocalKeychainVault.ts";
import { BUILT_IN_SECRET_PROVIDER_DRIVER_LIST } from "../../../secrets/secretProviderDefinitions.ts";
import * as SecretRequests from "../../../secrets/SecretRequests.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell, liveThreadsLayer } from "../../McpToolAccess.testkit.ts";
import * as PreviewAutomationBroker from "../../PreviewAutomationBroker.ts";
import { claimPreviewRecording, layerSnapshot, layerStandard } from "./handlers.ts";
import { PreviewSnapshotToolkit, PreviewStandardToolkit } from "./tools.ts";

const withPreviewScope = flow(
  Effect.provideService(McpInvocationContext.McpInvocationContext, {
    environmentId: EnvironmentId.make("environment-1"),
    requestNamespace: "provider-session-1",
    thread: {
      threadId: ThreadId.make("thread-1"),
      providerSessionId: "provider-session-1",
      providerInstanceId: ProviderInstanceId.make("codex"),
    },
    client: undefined,
    capabilities: new Set(["preview"] as const),
    issuedAt: 1,
  }),
  Effect.provide(
    Layer.mergeAll(PreviewAutomationBroker.layer, liveThreadsLayer).pipe(
      Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    ),
  ),
);

it.effect("preview_open navigates the opened tab to a dev server in one tool call", () =>
  Effect.gen(function* () {
    const scope = yield* McpInvocationContext.McpInvocationContext;
    const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
    const connected = yield* Deferred.make<void>();
    const tabId = PreviewTabId.make("opened-tab");
    const target = {
      kind: "environment-port" as const,
      port: 3000,
      path: "/settings?tab=account",
    };
    const requests: PreviewAutomationRequest[] = [];
    const status = {
      available: true,
      visible: false,
      tabId,
      url: "http://localhost:3000/settings?tab=account",
      title: "Settings",
      loading: false,
    };
    const events = yield* broker.connect({
      clientId: "client-1",
      environmentId: scope.environmentId,
    });
    yield* Stream.runForEach(events, (event) => {
      if (event.type === "connected") return Deferred.succeed(connected, undefined);
      requests.push(event.request);
      return broker.respond({
        clientId: "client-1",
        connectionId: event.connectionId,
        requestId: event.request.requestId,
        ok: true,
        result: event.request.operation === "open" ? { ...status, url: "about:blank" } : status,
      });
    }).pipe(Effect.forkScoped);
    yield* Deferred.await(connected);
    const toolkit = yield* PreviewStandardToolkit.pipe(
      Effect.provide(McpToolAccess.HandlersLayer.layer(layerStandard)),
    );
    const results = yield* toolkit
      .handle("preview_open", {
        url: "http://localhost:3000",
        target,
        open: false,
        reuseExistingTab: false,
      })
      .pipe(Stream.unwrap, Stream.runCollect);
    expect(results.at(-1)?.result).toEqual(status);
    expect(requests.map(({ operation, input }) => ({ operation, input }))).toEqual([
      { operation: "open", input: { open: false, show: false, reuseExistingTab: false } },
      { operation: "navigate", input: { target } },
    ]);
    expect(requests[1]?.tabId).toBe(tabId);
    expect(requests[1]?.tabIdExplicit).toBe(true);
  }).pipe(withPreviewScope),
);

describe("preview_act blind secretRef validation and end-to-end vault autofill", () => {
  const sampleRef = SecretRef.make("secret-ref:0123456789abcdef0123456789abcdef");

  it.effect(
    "validates mutual exclusion between text and secretRef and rejects secretRef on non-text actions",
    () =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
        const connected = yield* Deferred.make<void>();
        const requests: PreviewAutomationRequest[] = [];
        const events = yield* broker.connect({
          clientId: "client-1",
          environmentId: scope.environmentId,
        });
        yield* Stream.runForEach(events, (event) => {
          if (event.type === "connected") return Deferred.succeed(connected, undefined);
          requests.push(event.request);
          return broker.respond({
            clientId: "client-1",
            connectionId: event.connectionId,
            requestId: event.request.requestId,
            ok: true,
            result: {},
          });
        }).pipe(Effect.forkScoped);
        yield* Deferred.await(connected);

        const toolkit = yield* PreviewStandardToolkit.pipe(
          Effect.provide(McpToolAccess.HandlersLayer.layer(layerStandard)),
        );
        const invokeAct = (params: Parameters<typeof toolkit.handle<"preview_act">>[1]) =>
          toolkit.handle("preview_act", params).pipe(Stream.unwrap, Stream.runCollect);

        // Both text and secretRef -> validation error.
        const both = yield* invokeAct({
          action: "type",
          locator: "#pw",
          text: "plain",
          secretRef: sampleRef,
        }).pipe(Effect.flip);
        expect(both._tag).toBe("OrchestratorMcpFailure");
        expect(both.message).toContain("exactly one of text or secretRef");

        // Neither text nor secretRef -> validation error.
        const neither = yield* invokeAct({
          action: "fill",
          locator: "#pw",
        }).pipe(Effect.flip);
        expect(neither._tag).toBe("OrchestratorMcpFailure");
        expect(neither.message).toContain("exactly one of text or secretRef");

        // Non-text action with secretRef -> validation error.
        const onClick = yield* invokeAct({
          action: "click",
          locator: "#submit",
          secretRef: sampleRef,
        }).pipe(Effect.flip);
        expect(onClick._tag).toBe("OrchestratorMcpFailure");
        expect(onClick.message).toContain("does not take secretRef");

        // Plaintext fill defaults clear=true and dispatches as type.
        yield* invokeAct({ action: "fill", locator: "#user", text: "alice" });
        expect(requests.find((req) => req.operation === "type")?.input).toMatchObject({
          locator: "#user",
          text: "alice",
          clear: true,
        });
      }).pipe(withPreviewScope),
  );

  it.effect(
    "stores a secret in LocalKeychainVault, resolves a one-use secretRef via SecretRequests, blindly fills a cross-origin loopback OOPIF via preview_act, blocks reuse and egress, and leaks zero secret bytes",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const secretValue = "vault-blind-oopif-secret-7731";
          const fileSystem = yield* FileSystem.FileSystem;
          const vaultDir = yield* fileSystem.makeTempDirectoryScoped({
            prefix: "t3-preview-keychain-e2e-",
          });

          // 1. Store secret in LocalKeychainVault and verify metadata-only listing hides raw value.
          const vault = yield* LocalKeychainVault.makeLocalKeychainVault({ vaultDir });
          const meta = yield* vault.put({
            id: "checkout-card",
            label: "Staging Card Secret",
            kind: "card",
            originHint: "http://localhost",
            last4: "7731",
            fields: { cvc: secretValue },
          });
          expect(meta.id).toBe("checkout-card");
          const listed = yield* vault.list;
          expect(listed).toHaveLength(1);
          expect(listed[0]?.label).toBe("Staging Card Secret");
          expect(JSON.stringify(listed)).not.toContain(secretValue);

          // 2. Spin up real cross-origin loopback servers (127.0.0.1 parent -> localhost OOPIF).
          const startServer = async (host: string, html: string) => {
            const server = NodeHttp.createServer((_req, res) => {
              res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
              res.end(html);
            });
            await new Promise<void>((resolve) => server.listen(0, host, () => resolve()));
            const addr = server.address();
            if (!addr || typeof addr === "string") throw new Error("Expected numeric port");
            return {
              url: `http://${host}:${addr.port}/`,
              close: () => new Promise<void>((resolve) => server.close(() => resolve())),
            };
          };
          const childServer = yield* Effect.acquireRelease(
            Effect.promise(() =>
              startServer(
                "localhost",
                `<input id="cvc" type="password" aria-label="Card Security Code" value="stale">`,
              ),
            ),
            (srv) => Effect.promise(() => srv.close()),
          );
          const parentServer = yield* Effect.acquireRelease(
            Effect.promise(() =>
              startServer(
                "127.0.0.1",
                `<h1>Checkout</h1><iframe src="${childServer.url}" width="320" height="120"></iframe>`,
              ),
            ),
            (srv) => Effect.promise(() => srv.close()),
          );

          // Launch real Chromium context for ServerBrowser.
          const realBrowser = yield* Effect.acquireRelease(
            Effect.promise(() => chromium.launch({ headless: true })),
            (b) => Effect.promise(() => b.close()),
          );
          const realContext = yield* Effect.acquireRelease(
            Effect.promise(() => realBrowser.newContext({ viewport: { width: 800, height: 600 } })),
            (ctx) => Effect.promise(() => ctx.close()),
          );

          const threadId = ThreadId.make("thread-blind-e2e");
          const projectId = ProjectId.make("project:mcp-test");
          const turnItemId = TurnItemId.make("turn-item:blind-e2e");
          const providerId = SecretProviderId.make("local-keychain");
          const envId = EnvironmentId.make("environment-e2e");

          const storedSecrets = new Map<string, Uint8Array>();
          let secretStatus: "pending" | "saved" | "declined" | "cancelled" = "pending";

          const threadLayer = Layer.succeed(
            ThreadManagementService.ThreadManagementService,
            ThreadManagementService.ThreadManagementService.of({
              getThreadShell: (id: ThreadId) => Effect.succeed(liveThreadShell(id)),
              getThreadRecords: () =>
                Effect.succeed({
                  thread: { projectId },
                  runs: [{ id: "run:mcp-test", status: "running" }],
                  turnItems: [
                    {
                      id: turnItemId,
                      threadId,
                      runId: "run:mcp-test",
                      nodeId: "node:1",
                      type: "secret_request",
                      label: "Card Security Code",
                      reason: "Fill checkout CVC",
                      secretStatus,
                    },
                  ],
                } as never),
              dispatch: (command: {
                readonly type: string;
                readonly secretStatus?: typeof secretStatus;
              }) =>
                Effect.sync(() => {
                  if (command.type === "secret_request.record" && command.secretStatus) {
                    secretStatus = command.secretStatus;
                  }
                  return {} as never;
                }),
            } as unknown as ThreadManagementService.ThreadManagementService["Service"]),
          );

          const secretStoreLayer = Layer.succeed(
            ServerSecretStore.ServerSecretStore,
            ServerSecretStore.ServerSecretStore.of({
              get: (name) => Effect.succeed(Option.fromNullishOr(storedSecrets.get(name))),
              set: (name, value) => Effect.sync(() => void storedSecrets.set(name, value)),
              create: (name, value) =>
                storedSecrets.has(name)
                  ? Effect.fail(
                      new ServerSecretStore.SecretStorePersistError({
                        resource: name,
                        cause: new PlatformError.PlatformError(
                          new PlatformError.SystemError({
                            _tag: "AlreadyExists",
                            module: "FileSystem",
                            method: "open",
                          }),
                        ),
                      } as never),
                    )
                  : Effect.sync(() => void storedSecrets.set(name, value)),
              getOrCreateRandom: (name, bytes) =>
                Effect.sync(() => {
                  const existing = storedSecrets.get(name);
                  if (existing) return existing;
                  const value = new Uint8Array(bytes).fill(5);
                  storedSecrets.set(name, value);
                  return value;
                }),
              remove: (name) => Effect.sync(() => void storedSecrets.delete(name)),
            }),
          );

          const baseDeps = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
          const resolverLayer = SecretResolver.layer({
            drivers: BUILT_IN_SECRET_PROVIDER_DRIVER_LIST,
            secretProviders: Effect.succeed({
              [providerId]: {
                kind: LocalKeychainVault.KEYCHAIN_PROVIDER_KIND,
                label: "Local Keychain",
                config: { vaultDir },
              },
            }),
          }).pipe(Layer.provide(baseDeps));

          const secretRequestsLayer = SecretRequests.layer.pipe(
            Layer.provide(Layer.mergeAll(baseDeps, resolverLayer, secretStoreLayer, threadLayer)),
          );

          const configLayer = ServerConfig.layerTest(process.cwd(), {
            prefix: "t3-preview-blind-e2e-",
          }).pipe(Layer.provideMerge(baseDeps));

          const brokerLayer = PreviewAutomationBroker.layer.pipe(Layer.provide(baseDeps));

          const agentActivityLayer = PreviewAgentActivity.layer;

          const desktopChannelLayer = Layer.succeed(
            DesktopBrowserChannel.DesktopBrowserChannel,
            DesktopBrowserChannel.DesktopBrowserChannel.of({
              available: false,
              attached: Stream.empty,
              detached: Stream.empty,
              focus: () => Effect.void,
              turn: () => Effect.void,
              awaitShown: () => Effect.succeed(false),
              open: () => Effect.succeed(null),
              release: () => Effect.void,
              send: () => Effect.void,
              events: () => Stream.empty,
              connected: () => Effect.succeed(false),
              shown: () => Effect.succeed(false),
              register: () => Effect.void,
            } as unknown as DesktopBrowserChannel.DesktopBrowserChannel["Service"]),
          );

          const envLayer = Layer.succeed(
            ServerEnvironment.ServerEnvironment,
            ServerEnvironment.ServerEnvironment.of({
              getEnvironmentId: Effect.succeed(envId),
              getDescriptor: Effect.die("unused"),
            } as unknown as ServerEnvironment.ServerEnvironment["Service"]),
          );

          const previewBrowserLayer = Layer.succeed(
            PreviewBrowser.PreviewBrowser,
            PreviewBrowser.PreviewBrowser.of({
              executable: Effect.succeed(chromium.executablePath()),
              install: Effect.void,
              status: Effect.succeed({ installed: true, installing: false }),
            } as unknown as PreviewBrowser.PreviewBrowser["Service"]),
          );

          const contextsProviderLayer = Layer.succeed(ServerBrowser.ServerBrowserContextsProvider, {
            presentAsChrome: async () => {},
            create: () => ({
              async contextFor() {
                return realContext;
              },
              async scratchPage() {
                return await realContext.newPage();
              },
              async connectDesktopPage() {
                throw new Error("unused");
              },
              async clearProfile() {},
              async close() {},
            }),
          });

          const serverBrowserLayer = ServerBrowser.layer.pipe(
            Layer.provideMerge(
              Layer.mergeAll(
                configLayer,
                brokerLayer,
                PreviewManager.layer.pipe(Layer.provide(baseDeps)),
                desktopChannelLayer,
                agentActivityLayer,
                envLayer,
                previewBrowserLayer,
                contextsProviderLayer,
                secretRequestsLayer,
                threadLayer,
              ),
            ),
          );

          const scope = {
            environmentId: envId,
            requestNamespace: "provider-session-e2e",
            thread: {
              threadId,
              providerSessionId: "provider-session-e2e",
              providerInstanceId: ProviderInstanceId.make("codex"),
            },
            client: undefined,
            capabilities: new Set(["preview"] as const),
            issuedAt: 1,
          };

          yield* Effect.gen(function* () {
            const browser = yield* ServerBrowser.ServerBrowser;
            const secretRequests = yield* SecretRequests.SecretRequests;

            // 3. Answer the secret request with the keychain:// reference -> mint one-use secret-ref:.
            yield* secretRequests.answer({
              threadId,
              turnItemId,
              answer: {
                type: "reference",
                reference: {
                  provider: providerId,
                  reference: LocalKeychainVault.formatKeychainReference("checkout-card", "cvc"),
                },
              },
            });
            const secretRef = Option.getOrThrow(
              yield* secretRequests.savedRef({ threadId, turnItemId }),
            );
            expect(secretRef.startsWith("secret-ref:")).toBe(true);

            const stdToolkit = yield* PreviewStandardToolkit.pipe(
              Effect.provide(McpToolAccess.HandlersLayer.layer(layerStandard)),
            );
            const snapToolkit = yield* PreviewSnapshotToolkit.pipe(
              Effect.provide(McpToolAccess.HandlersLayer.layer(layerSnapshot)),
            );

            const runStd = <Name extends keyof typeof stdToolkit.tools>(
              name: Name,
              params: Parameters<typeof stdToolkit.handle<Name>>[1],
            ) =>
              stdToolkit.handle(name, params).pipe(
                Stream.unwrap,
                Stream.runCollect,
                Effect.map((items) => items.at(-1)?.result),
              );

            const runSnap = (
              params: Parameters<typeof snapToolkit.handle<"preview_snapshot">>[1],
            ) =>
              snapToolkit.handle("preview_snapshot", params).pipe(
                Stream.unwrap,
                Stream.runCollect,
                Effect.map((items) => items.at(-1)?.result),
              );

            // 4. Open cross-origin page after yielding once so ServerBrowser registers with broker.
            yield* Effect.yieldNow;
            const opened = (yield* runStd("preview_open", {
              url: parentServer.url,
              open: false,
              reuseExistingTab: false,
            })) as PreviewAutomationStatus;
            expect(opened.tabId).toBeTruthy();
            const tabId = opened.tabId!;

            // Wait for cross-origin OOPIF to finish loading.
            const realPage = realContext
              .pages()
              .find((p) => p.url().startsWith("http://127.0.0.1"))!;
            yield* Effect.promise(() =>
              realPage.frameLocator("iframe").getByLabel("Card Security Code").waitFor(),
            );

            // 5. Start recording and take an initial snapshot to obtain the OOPIF aria-ref.
            yield* runStd("preview_recording_start", { tabId });
            const initialSnap = (yield* runSnap({ tabId })) as PreviewAutomationSnapshot;
            const cvcLine = String(initialSnap.accessibilityTree)
              .split("\n")
              .find((line) => line.includes('textbox "Card Security Code"'));
            const refMatch = /\[ref=([^\]]+)\]/.exec(cvcLine ?? "");
            expect(refMatch?.[1]).toBeTruthy();
            const oopifLocator = `aria-ref=${refMatch![1]}`;

            // 6. Blind fill the cross-origin OOPIF field via preview_act({ action: "fill", secretRef }).
            const actResult = yield* runStd("preview_act", {
              action: "fill",
              tabId,
              locator: oopifLocator,
              secretRef,
            });
            expect(actResult).toEqual({
              ok: true,
              secretFilled: true,
              sensitiveLocked: true,
            });
            expect(JSON.stringify(actResult)).not.toContain(secretValue);

            // Confirm the secret was actually injected into the cross-origin OOPIF input.
            const domValue = yield* Effect.promise(() =>
              realPage.frameLocator("iframe").locator("#cvc").inputValue(),
            );
            expect(domValue).toBe(secretValue);

            // 7. Reusing the same secretRef MUST fail loudly!
            const reuseFailure = yield* runStd("preview_act", {
              action: "fill",
              tabId,
              locator: oopifLocator,
              secretRef,
            }).pipe(Effect.flip);
            expect(reuseFailure._tag).toBe("OrchestratorMcpFailure");
            expect(reuseFailure.message).toContain("already used");
            expect(reuseFailure.message).not.toContain(secretValue);

            // 8. Egress lock blocks preview_evaluate, preview_inspect, preview_snapshot, and preview_recording_stop!
            const evalFailure = yield* runStd("preview_evaluate", {
              tabId,
              expression: "document.title",
            }).pipe(Effect.flip);
            expect(evalFailure).toMatchObject({
              _tag: "PreviewAutomationExecutionError",
              remoteTag: "BrowserSensitiveLockError",
            });
            expect(JSON.stringify(evalFailure)).not.toContain(secretValue);

            const inspectFailure = yield* runStd("preview_inspect", {
              tabId,
              kind: "markdown",
            }).pipe(Effect.flip);
            expect(inspectFailure).toMatchObject({
              _tag: "PreviewAutomationExecutionError",
              remoteTag: "BrowserSensitiveLockError",
            });
            expect(JSON.stringify(inspectFailure)).not.toContain(secretValue);

            const snapFailure = yield* runSnap({ tabId }).pipe(Effect.flip);
            expect(snapFailure).toMatchObject({
              _tag: "PreviewAutomationExecutionError",
              remoteTag: "BrowserSensitiveLockError",
            });

            const recStopFailure = yield* runStd("preview_recording_stop", { tabId }).pipe(
              Effect.flip,
            );
            expect(recStopFailure).toMatchObject({
              _tag: "PreviewAutomationExecutionError",
              remoteTag: "BrowserSensitiveLockError",
            });

            // 9. Even if sensitive lock is explicitly cleared, snapshot masks the secret inside the OOPIF!
            yield* browser.clearSensitiveLock!({ threadId, tabId });
            const postClearSnap = (yield* runSnap({ tabId })) as PreviewAutomationSnapshot;
            expect(JSON.stringify(postClearSnap)).not.toContain(secretValue);
            expect(String(postClearSnap.accessibilityTree)).toContain(
              'textbox "Card Security Code"',
            );
          }).pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
            Effect.provide(serverBrowserLayer),
          );
        }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
      ),
  );

  it.effect(
    "preview_inspect executes css_rules, style, layout, markdown, and perf on real Chromium and fails under sensitiveLock",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const pageServer = yield* Effect.acquireRelease(
            Effect.promise(async () => {
              const html = `<!doctype html>
            <html>
              <head>
                <title>Inspect Fixture</title>
                <style>
                  #hero {
                    color: rgb(12, 34, 56);
                    font-size: 24px;
                    width: 320px;
                    height: 80px;
                  }
                </style>
              </head>
              <body>
                <main>
                  <h1 id="hero">Inspectable Heading</h1>
                  <p>Some structured paragraph content for markdown extraction and pagination testing.</p>
                </main>
              </body>
            </html>`;
              const server = NodeHttp.createServer((_req, res) => {
                res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
                res.end(html);
              });
              await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
              const addr = server.address();
              if (!addr || typeof addr === "string") throw new Error("Expected numeric port");
              return {
                url: `http://127.0.0.1:${addr.port}/`,
                close: () => new Promise<void>((resolve) => server.close(() => resolve())),
              };
            }),
            (srv) => Effect.promise(() => srv.close()),
          );

          const realBrowser = yield* Effect.acquireRelease(
            Effect.promise(() =>
              chromium.launch({
                headless: true,
                args: ["--no-sandbox", "--disable-gpu"],
              }),
            ),
            (b) => Effect.promise(() => b.close()).pipe(Effect.ignore),
          );
          const realContext = yield* Effect.acquireRelease(
            Effect.promise(() => realBrowser.newContext({ viewport: { width: 800, height: 600 } })),
            (ctx) => Effect.promise(() => ctx.close()).pipe(Effect.ignore),
          );

          const envId = EnvironmentId.make("environment-inspect-e2e");
          const threadId = ThreadId.make("thread-inspect-e2e");
          const projectId = ProjectId.make("project-inspect-e2e");
          const baseDeps = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
          const threadLayer = Layer.succeed(
            ThreadManagementService.ThreadManagementService,
            ThreadManagementService.ThreadManagementService.of({
              getThreadShell: (id: ThreadId) =>
                Effect.succeed({ ...liveThreadShell(id), projectId }),
            } as unknown as ThreadManagementService.ThreadManagementService["Service"]),
          );
          const configLayer = ServerConfig.layerTest(process.cwd(), {
            prefix: "t3-preview-inspect-e2e-",
          }).pipe(Layer.provideMerge(baseDeps));
          const brokerLayer = PreviewAutomationBroker.layer.pipe(Layer.provide(baseDeps));
          const desktopChannelLayer = Layer.succeed(
            DesktopBrowserChannel.DesktopBrowserChannel,
            DesktopBrowserChannel.DesktopBrowserChannel.of({
              available: false,
              attached: Stream.empty,
              detached: Stream.empty,
              focus: () => Effect.void,
              turn: () => Effect.void,
              awaitShown: () => Effect.succeed(false),
              open: () => Effect.succeed(null),
              release: () => Effect.void,
              send: () => Effect.void,
              events: () => Stream.empty,
              connected: () => Effect.succeed(false),
              shown: () => Effect.succeed(false),
              register: () => Effect.void,
            } as unknown as DesktopBrowserChannel.DesktopBrowserChannel["Service"]),
          );
          const envLayer = Layer.succeed(
            ServerEnvironment.ServerEnvironment,
            ServerEnvironment.ServerEnvironment.of({
              getEnvironmentId: Effect.succeed(envId),
              getDescriptor: Effect.die("unused"),
            } as unknown as ServerEnvironment.ServerEnvironment["Service"]),
          );
          const previewBrowserLayer = Layer.succeed(
            PreviewBrowser.PreviewBrowser,
            PreviewBrowser.PreviewBrowser.of({
              executable: Effect.succeed(chromium.executablePath()),
              install: Effect.void,
              status: Effect.succeed({ installed: true, installing: false }),
            } as unknown as PreviewBrowser.PreviewBrowser["Service"]),
          );
          const contextsProviderLayer = Layer.succeed(ServerBrowser.ServerBrowserContextsProvider, {
            presentAsChrome: async () => {},
            create: () => ({
              async contextFor() {
                return realContext;
              },
              async scratchPage() {
                return await realContext.newPage();
              },
              async connectDesktopPage() {
                throw new Error("unused");
              },
              async clearProfile() {},
              async close() {},
            }),
          });
          const serverBrowserLayer = ServerBrowser.layer.pipe(
            Layer.provideMerge(
              Layer.mergeAll(
                configLayer,
                brokerLayer,
                PreviewManager.layer.pipe(Layer.provide(baseDeps)),
                desktopChannelLayer,
                PreviewAgentActivity.layer,
                envLayer,
                previewBrowserLayer,
                contextsProviderLayer,
                threadLayer,
              ),
            ),
          );

          const scope = {
            environmentId: envId,
            requestNamespace: "provider-session-inspect",
            thread: {
              threadId,
              providerSessionId: "provider-session-inspect",
              providerInstanceId: ProviderInstanceId.make("codex"),
            },
            client: undefined,
            capabilities: new Set(["preview"] as const),
            issuedAt: 1,
          };

          yield* Effect.gen(function* () {
            const browser = yield* ServerBrowser.ServerBrowser;
            const stdToolkit = yield* PreviewStandardToolkit.pipe(
              Effect.provide(McpToolAccess.HandlersLayer.layer(layerStandard)),
            );
            const snapToolkit = yield* PreviewSnapshotToolkit.pipe(
              Effect.provide(McpToolAccess.HandlersLayer.layer(layerSnapshot)),
            );
            const runStd = <Name extends keyof typeof stdToolkit.tools>(
              name: Name,
              params: Parameters<typeof stdToolkit.handle<Name>>[1],
            ) =>
              stdToolkit.handle(name, params).pipe(
                Stream.unwrap,
                Stream.runCollect,
                Effect.map((items) => items.at(-1)?.result),
              );
            const runSnap = (
              params: Parameters<typeof snapToolkit.handle<"preview_snapshot">>[1],
            ) =>
              snapToolkit.handle("preview_snapshot", params).pipe(
                Stream.unwrap,
                Stream.runCollect,
                Effect.map((items) => items.at(-1)?.result),
              );

            yield* Effect.yieldNow;
            const opened = (yield* runStd("preview_open", {
              url: pageServer.url,
              open: false,
              reuseExistingTab: false,
            })) as PreviewAutomationStatus;
            const tabId = opened.tabId!;

            // Verify aria-ref from preview_snapshot resolves cleanly in preview_inspect.
            const snap = (yield* runSnap({ tabId })) as PreviewAutomationSnapshot;
            const headingLine = String(snap.accessibilityTree)
              .split("\n")
              .find((line) => line.includes('heading "Inspectable Heading"'));
            const refMatch = /\[ref=([^\]]+)\]/.exec(headingLine ?? "");
            expect(refMatch?.[1]).toBeTruthy();

            const cssRules = (yield* runStd("preview_inspect", {
              tabId,
              kind: "css_rules",
              locator: `aria-ref=${refMatch![1]}`,
              properties: ["color", "font-size"],
            })) as PreviewAutomationInspectResult;
            expect(cssRules.kind).toBe("css_rules");
            expect(cssRules.data).toMatchObject({
              computed: { color: "rgb(12, 34, 56)", "font-size": "24px" },
            });

            const style = (yield* runStd("preview_inspect", {
              tabId,
              kind: "style",
              locator: "#hero",
              preset: "typography",
              includeLayout: true,
            })) as PreviewAutomationInspectResult;
            expect(style.kind).toBe("style");
            expect(style.data).toMatchObject({
              preset: "typography",
              targets: [
                expect.objectContaining({
                  target: "#hero",
                  styles: expect.objectContaining({
                    color: "rgb(12, 34, 56)",
                    "font-size": "24px",
                  }),
                  layout: expect.objectContaining({ width: 320, height: 80 }),
                }),
              ],
            });

            const layout = (yield* runStd("preview_inspect", {
              tabId,
              kind: "layout",
              targets: ["#hero"],
            })) as PreviewAutomationInspectResult;
            expect(layout.kind).toBe("layout");
            expect(layout.data).toMatchObject({
              targets: [
                expect.objectContaining({
                  target: "#hero",
                  layout: expect.objectContaining({ width: 320, height: 80 }),
                }),
              ],
            });

            const markdown = (yield* runStd("preview_inspect", {
              tabId,
              kind: "markdown",
              maxChars: 25,
            })) as PreviewAutomationInspectResult;
            expect(markdown.kind).toBe("markdown");
            expect(markdown.data).toMatchObject({
              title: "Inspect Fixture",
              truncated: true,
              nextOffset: 25,
              formatted: expect.stringContaining("Inspectable Heading"),
            });
            expect((markdown.data as Record<string, unknown>).fullFormatted).toBeUndefined();

            const perf = (yield* runStd("preview_inspect", {
              tabId,
              kind: "perf",
              durationMs: 25,
            })) as PreviewAutomationInspectResult;
            expect(perf.kind).toBe("perf");
            expect(perf.data).toMatchObject({
              durationMs: 25,
              count: expect.any(Number),
              totalBlockingTimeMs: expect.any(Number),
              maxDurationMs: expect.any(Number),
              entries: expect.any(Array),
            });

            // Sensitive lock MUST hard-deny preview_inspect across all kinds.
            yield* browser.enterSensitiveInterval!({
              threadId,
              tabId,
              reason: "privateTakeover",
            });
            for (const lockedInput of [
              { tabId, kind: "css_rules" as const, locator: "#hero" },
              { tabId, kind: "style" as const, locator: "#hero" },
              { tabId, kind: "layout" as const, locator: "#hero" },
              { tabId, kind: "markdown" as const },
              { tabId, kind: "perf" as const, durationMs: 10 },
            ]) {
              const failure = yield* runStd("preview_inspect", lockedInput).pipe(Effect.flip);
              expect(failure).toMatchObject({
                _tag: "PreviewAutomationExecutionError",
                remoteTag: "BrowserSensitiveLockError",
              });
            }

            // Clearing the sensitive lock restores inspection.
            yield* browser.clearSensitiveLock!({ threadId, tabId });
            const afterClear = (yield* runStd("preview_inspect", {
              tabId,
              kind: "layout",
              locator: "#hero",
            })) as PreviewAutomationInspectResult;
            expect(afterClear.kind).toBe("layout");
          }).pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
            Effect.provide(serverBrowserLayer),
          );
        }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
      ),
  );
});

describe("claimPreviewRecording", () => {
  it.effect("overlapping and repeated claims return the same retained recording", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const uploadedAttachmentId = createPendingAttachmentId(".webm");
      const pendingPath = path.join(config.attachmentsDir, `${uploadedAttachmentId}.webm`);
      yield* fileSystem.makeDirectory(config.attachmentsDir, { recursive: true });
      yield* fileSystem.writeFileString(pendingPath, "video!");
      const response = {
        id: "desktop-recording",
        tabId: "tab-1",
        path: "/desktop/recording.webm",
        mimeType: "video/webm",
        sizeBytes: 6,
        createdAt: "2026-09-07T00:00:00.000Z",
        uploadedAttachmentId,
      };
      const claim = claimPreviewRecording(ThreadId.make("thread-1"), response);
      const [first, second] = yield* Effect.all([claim, claim], { concurrency: "unbounded" });
      expect(first).toEqual(second);
      expect(yield* claim).toEqual(first);
      expect(yield* fileSystem.readFileString(first.path)).toBe("video!");
      expect(yield* fileSystem.exists(pendingPath)).toBe(false);
      const wrongThread = yield* claimPreviewRecording(ThreadId.make("thread-2"), response).pipe(
        Effect.result,
      );
      expect(wrongThread._tag).toBe("Failure");
      const wrongPath = yield* claimPreviewRecording(ThreadId.make("thread-1"), {
        ...response,
        uploadedAttachmentId: `../${uploadedAttachmentId}`,
      }).pipe(Effect.result);
      expect(wrongPath._tag).toBe("Failure");
    }).pipe(
      Effect.provide(
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-preview-recording-" }).pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );

  it.effect("rejects an incomplete uploaded recording and keeps the pending file", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const uploadedAttachmentId = createPendingAttachmentId(".webm");
      const pendingPath = path.join(config.attachmentsDir, `${uploadedAttachmentId}.webm`);
      yield* fileSystem.makeDirectory(config.attachmentsDir, { recursive: true });
      yield* fileSystem.writeFileString(pendingPath, "video!");
      const response = {
        id: "desktop-recording",
        tabId: "tab-1",
        path: "/desktop/recording.webm",
        mimeType: "video/webm",
        sizeBytes: 5,
        createdAt: "2026-09-07T00:00:00.000Z",
        uploadedAttachmentId,
      };
      const failure = yield* claimPreviewRecording(ThreadId.make("thread-1"), response).pipe(
        Effect.flip,
      );
      expect(failure._tag).toBe("PreviewAutomationRecordingTransferError");
      expect(yield* fileSystem.exists(pendingPath)).toBe(true);
    }).pipe(
      Effect.provide(
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-preview-recording-" }).pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );
});
