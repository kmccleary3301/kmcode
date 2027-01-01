import * as NodeWS from "@effect/platform-node/NodeWS";
import { LINK_BLOCKED_ORIGINS } from "@kmcode/cua-core/contract";
import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  CHROME_RELAY_PROTOCOL_VERSION,
  ChromeRelayServer,
  PLAYWRIGHT_EXTENSION_ID,
} from "./ChromeRelayServer.ts";

interface ExtensionCommandRecord {
  readonly id: number;
  readonly method: string;
  readonly params: ReadonlyArray<unknown>;
}

interface CdpMessage {
  readonly id?: number;
  readonly sessionId?: string;
  readonly method?: string;
  readonly params?: Record<string, unknown>;
  readonly result?: Record<string, unknown>;
  readonly error?: {
    readonly code: number;
    readonly message: string;
    readonly data?: Record<string, unknown>;
  };
}

class MockCwsExtensionClient {
  readonly ws: NodeWS.WebSocket;
  readonly receivedCommands: Array<ExtensionCommandRecord> = [];
  private nextCreatedTabId = 200;
  private readonly tabUrls = new Map<number, { url: string; title: string }>();

  constructor(url: string, headers?: Record<string, string>) {
    this.ws = new NodeWS.WebSocket(url, headers !== undefined ? { headers } : undefined);
    this.ws.on("message", (raw: NodeWS.RawData) => {
      const msg = JSON.parse(raw.toString()) as ExtensionCommandRecord;
      this.receivedCommands.push(msg);
      this.respond(msg);
    });
  }

  async waitOpen(): Promise<void> {
    if (this.ws.readyState === NodeWS.WebSocket.OPEN) return;
    await new Promise<void>((resolve, reject) => {
      this.ws.once("open", () => resolve());
      this.ws.once("error", (err: Error) => reject(err));
    });
  }

  announceTab(tab: { readonly id: number; readonly url: string; readonly title: string }): void {
    this.tabUrls.set(tab.id, { url: tab.url, title: tab.title });
    this.sendEvent("chrome.tabs.onCreated", [tab]);
  }

  sendEvent(method: string, params: ReadonlyArray<unknown> = []): void {
    this.ws.send(JSON.stringify({ method, params }));
  }

  close(code = 1000, reason = "mock extension closed"): void {
    if (
      this.ws.readyState === NodeWS.WebSocket.OPEN ||
      this.ws.readyState === NodeWS.WebSocket.CONNECTING
    ) {
      this.ws.close(code, reason);
    }
  }

  private respond(msg: ExtensionCommandRecord): void {
    if (msg.method === "chrome.debugger.attach" || msg.method === "chrome.debugger.detach") {
      this.ws.send(JSON.stringify({ id: msg.id, result: {} }));
      return;
    }

    if (msg.method === "chrome.tabs.create") {
      const props = (msg.params[0] as { readonly url?: string } | undefined) ?? {};
      const id = this.nextCreatedTabId++;
      const url = props.url ?? "about:blank";
      const title = "Created Tab";
      this.tabUrls.set(id, { url, title });
      this.ws.send(JSON.stringify({ id: msg.id, result: { id, url, title } }));
      return;
    }

    if (msg.method === "chrome.tabs.remove") {
      const tabId = msg.params[0] as number;
      this.tabUrls.delete(tabId);
      this.ws.send(JSON.stringify({ id: msg.id, result: {} }));
      return;
    }

    if (msg.method === "chrome.debugger.sendCommand") {
      const target = msg.params[0] as { readonly tabId: number; readonly sessionId?: string };
      const cdpMethod = msg.params[1] as string;
      const cdpParams = (msg.params[2] as Record<string, unknown> | undefined) ?? {};

      if (cdpMethod === "Target.getTargetInfo") {
        const meta = this.tabUrls.get(target.tabId) ?? {
          url: "https://example.com",
          title: "Example",
        };
        this.ws.send(
          JSON.stringify({
            id: msg.id,
            result: {
              targetInfo: {
                targetId: `tab-${target.tabId}`,
                type: "page",
                url: meta.url,
                title: meta.title,
              },
            },
          }),
        );
        return;
      }

      if (cdpMethod === "Network.setBlockedURLs") {
        this.ws.send(JSON.stringify({ id: msg.id, result: {} }));
        return;
      }

      if (cdpMethod === "Network.getCookies") {
        this.ws.send(
          JSON.stringify({
            id: msg.id,
            result: {
              cookies: [{ name: "tab_session", value: "scoped-only", domain: "example.com" }],
            },
          }),
        );
        return;
      }

      if (cdpMethod === "Page.navigate") {
        const nextUrl = typeof cdpParams["url"] === "string" ? cdpParams["url"] : "";
        const existing = this.tabUrls.get(target.tabId);
        if (existing !== undefined) {
          this.tabUrls.set(target.tabId, { url: nextUrl, title: existing.title });
        }
        this.ws.send(JSON.stringify({ id: msg.id, result: { frameId: `frame-${target.tabId}` } }));
        return;
      }

      this.ws.send(JSON.stringify({ id: msg.id, result: { echoedMethod: cdpMethod } }));
      return;
    }

    this.ws.send(JSON.stringify({ id: msg.id, result: {} }));
  }
}

class RealCdpWsClient {
  readonly ws: NodeWS.WebSocket;
  readonly events: Array<CdpMessage> = [];
  private nextId = 1;
  private readonly pending = new Map<number, (msg: CdpMessage) => void>();
  private readonly eventWaiters: Array<{
    readonly predicate: (msg: CdpMessage) => boolean;
    readonly resolve: (msg: CdpMessage) => void;
  }> = [];
  readonly closed: Promise<{ readonly code: number; readonly reason: string }>;

  constructor(url: string, headers?: Record<string, string>) {
    this.ws = new NodeWS.WebSocket(url, headers !== undefined ? { headers } : undefined);
    this.closed = new Promise((resolve) => {
      this.ws.once("close", (code: number, reason: Buffer) => {
        resolve({ code, reason: reason.toString("utf8") });
      });
    });
    this.ws.on("message", (raw: NodeWS.RawData) => {
      const msg = JSON.parse(raw.toString()) as CdpMessage;
      if (typeof msg.id === "number") {
        const resolver = this.pending.get(msg.id);
        if (resolver !== undefined) {
          this.pending.delete(msg.id);
          resolver(msg);
          return;
        }
      }
      this.events.push(msg);
      for (let i = this.eventWaiters.length - 1; i >= 0; i--) {
        const waiter = this.eventWaiters[i]!;
        if (waiter.predicate(msg)) {
          this.eventWaiters.splice(i, 1);
          waiter.resolve(msg);
        }
      }
    });
  }

  async waitOpen(): Promise<void> {
    if (this.ws.readyState === NodeWS.WebSocket.OPEN) return;
    await new Promise<void>((resolve, reject) => {
      this.ws.once("open", () => resolve());
      this.ws.once("error", (err: Error) => reject(err));
    });
  }

  send(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<CdpMessage> {
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      this.ws.send(
        JSON.stringify({
          id,
          method,
          ...(params !== undefined ? { params } : {}),
          ...(sessionId !== undefined ? { sessionId } : {}),
        }),
      );
    });
  }

  waitForEvent(predicate: (msg: CdpMessage) => boolean): Promise<CdpMessage> {
    const existing = this.events.find(predicate);
    if (existing !== undefined) return Promise.resolve(existing);
    return new Promise((resolve) => {
      this.eventWaiters.push({ predicate, resolve });
    });
  }

  close(): void {
    if (
      this.ws.readyState === NodeWS.WebSocket.OPEN ||
      this.ws.readyState === NodeWS.WebSocket.CONNECTING
    ) {
      this.ws.close(1000, "client done");
    }
  }
}

function expectUpgradeRejection(url: string, headers?: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const ws = new NodeWS.WebSocket(url, headers !== undefined ? { headers } : undefined);
    ws.once("unexpected-response", (_req, res) => {
      const status = res.statusCode ?? 0;
      res.resume();
      ws.terminate();
      resolve(status);
    });
    ws.once("open", () => {
      ws.terminate();
      reject(new Error(`Expected WebSocket upgrade to ${url} to fail, but it succeeded`));
    });
    ws.once("error", () => {
      // `unexpected-response` already resolves with the HTTP status code.
    });
  });
}

const activeServers: Array<ChromeRelayServer> = [];

async function startRelay(): Promise<ChromeRelayServer> {
  const server = new ChromeRelayServer({ clientId: "test-chrome-relay" });
  await server.start();
  activeServers.push(server);
  return server;
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const server = activeServers.pop()!;
    await server.stop();
  }
});

describe("ChromeRelayServer", () => {
  it("completes Protocol v2 handshake & tab attach over real loopback WebSockets and builds interactive connect URLs", async () => {
    const server = await startRelay();

    expect(server.wsHost()).toMatch(/^ws:\/\/127\.0\.0\.1:\d+$/u);
    expect(server.cdpEndpoint()).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/cdp\/[0-9a-f-]+$/u);
    expect(server.extensionEndpoint()).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/extension\/[0-9a-f-]+$/u);

    // Interactive connect URL omits `token` by default (even if bypassToken is passed without opt-in).
    const interactiveUrl = new URL(
      server.buildConnectUrl({ clientName: "KMCode Agent", bypassToken: "ignored-without-opt-in" }),
    );
    expect(interactiveUrl.protocol).toBe("chrome-extension:");
    expect(interactiveUrl.hostname).toBe(PLAYWRIGHT_EXTENSION_ID);
    expect(interactiveUrl.pathname).toBe("/connect.html");
    expect(interactiveUrl.searchParams.get("mcpRelayUrl")).toBe(server.extensionEndpoint());
    expect(interactiveUrl.searchParams.get("protocolVersion")).toBe(
      String(CHROME_RELAY_PROTOCOL_VERSION),
    );
    expect(interactiveUrl.searchParams.get("client")).toBe(
      JSON.stringify({ name: "KMCode Agent" }),
    );
    expect(interactiveUrl.searchParams.has("token")).toBe(false);

    // Explicit opt-in includes `token`.
    const tokenUrl = new URL(
      server.buildConnectUrl({
        clientName: "KMCode Agent",
        allowBypassToken: true,
        bypassToken: "explicit-token-123",
      }),
    );
    expect(tokenUrl.searchParams.get("token")).toBe("explicit-token-123");

    // Mock CWS extension connects with chrome-extension:// Origin and completes Protocol v2 handshake.
    const extension = new MockCwsExtensionClient(server.extensionEndpoint(), {
      Origin: `chrome-extension://${PLAYWRIGHT_EXTENSION_ID}`,
    });
    await extension.waitOpen();
    extension.announceTab({ id: 101, url: "https://example.com/app", title: "Example App" });
    extension.sendEvent("extension.initialized", []);
    await server.ready();

    // Enforces strictly one extension connection.
    const duplicateExtensionStatus = await expectUpgradeRejection(server.extensionEndpoint(), {
      Origin: `chrome-extension://${PLAYWRIGHT_EXTENSION_ID}`,
    });
    expect(duplicateExtensionStatus).toBe(409);

    // Real CDP WS client connects without Origin and enables auto-attach.
    const cdp = new RealCdpWsClient(server.cdpEndpoint());
    await cdp.waitOpen();

    // Enforces strictly one CDP client.
    const duplicateCdpStatus = await expectUpgradeRejection(server.cdpEndpoint());
    expect(duplicateCdpStatus).toBe(409);

    const attachedPromise = cdp.waitForEvent((msg) => msg.method === "Target.attachedToTarget");
    const autoAttachResponse = await cdp.send("Target.setAutoAttach", {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: true,
    });
    expect(autoAttachResponse.error).toBeUndefined();
    expect(autoAttachResponse.result).toEqual({});

    const attachedEvent = await attachedPromise;
    const sessionId = attachedEvent.params?.["sessionId"] as string;
    expect(sessionId).toContain("test-chrome-relay:tab:101");
    expect(attachedEvent.params?.["targetInfo"]).toMatchObject({
      targetId: "tab-101",
      url: "https://example.com/app",
      title: "Example App",
      attached: true,
    });

    // Verify FilteredChromeRelay installed Network.setBlockedURLs with all 12 LINK_BLOCKED_ORIGINS.
    const blocklistCommand = extension.receivedCommands.find(
      (cmd) =>
        cmd.method === "chrome.debugger.sendCommand" && cmd.params[1] === "Network.setBlockedURLs",
    );
    expect(blocklistCommand).toBeDefined();
    const blockedUrls = (blocklistCommand!.params[2] as { readonly urls: ReadonlyArray<string> })
      .urls;
    expect(blockedUrls).toHaveLength(LINK_BLOCKED_ORIGINS.length);
    expect(blockedUrls).toContain("https://app.link.com/*");

    const infoResponse = await cdp.send("Target.getTargetInfo", {}, sessionId);
    expect(infoResponse.error).toBeUndefined();
    expect(infoResponse.result?.["targetInfo"]).toMatchObject({
      targetId: "tab-101",
      url: "https://example.com/app",
    });

    cdp.close();
    extension.close();
  });

  it("rejects browser Origin headers with HTTP 403 on /cdp/<uuid> and non-extension Origin on /extension/<uuid>", async () => {
    const server = await startRelay();

    // Non-extension Origin rejected on /extension/<uuid>.
    expect(
      await expectUpgradeRejection(server.extensionEndpoint(), {
        Origin: "https://evil.example",
      }),
    ).toBe(403);

    const extension = new MockCwsExtensionClient(server.extensionEndpoint());
    await extension.waitOpen();
    extension.sendEvent("extension.initialized", []);
    await server.ready();

    // ANY Origin header is rejected with 403 on /cdp/<uuid>.
    expect(
      await expectUpgradeRejection(server.cdpEndpoint(), {
        Origin: "https://evil.example",
      }),
    ).toBe(403);
    expect(
      await expectUpgradeRejection(server.cdpEndpoint(), {
        Origin: "http://localhost:3000",
      }),
    ).toBe(403);
    expect(
      await expectUpgradeRejection(server.cdpEndpoint(), {
        Origin: `chrome-extension://${PLAYWRIGHT_EXTENSION_ID}`,
      }),
    ).toBe(403);

    // Unknown paths return 404.
    expect(await expectUpgradeRejection(`${server.wsHost()}/cdp/not-a-valid-uuid`)).toBe(404);

    extension.close();
  });

  it("hard-blocks unshared tabs, browser-wide Storage.getCookies, and Stripe Link blocked origins over the real WebSocket wire", async () => {
    const server = await startRelay();

    const extension = new MockCwsExtensionClient(server.extensionEndpoint(), {
      Origin: `chrome-extension://${PLAYWRIGHT_EXTENSION_ID}`,
    });
    await extension.waitOpen();
    extension.announceTab({ id: 101, url: "https://merchant.example/cart", title: "Cart" });
    extension.sendEvent("extension.initialized", []);
    await server.ready();

    const cdp = new RealCdpWsClient(server.cdpEndpoint());
    await cdp.waitOpen();

    const attachedPromise = cdp.waitForEvent((msg) => msg.method === "Target.attachedToTarget");
    await cdp.send("Target.setAutoAttach", {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: true,
    });
    const attachedEvent = await attachedPromise;
    const attachedSessionId = attachedEvent.params?.["sessionId"] as string;
    const commandsAfterAttach = extension.receivedCommands.length;

    // (c) REFUSED(unshared_tab) on unshared tab attach and unshared session command.
    const unsharedAttach = await cdp.send("Target.attachToTarget", { targetId: "tab-999" });
    expect(unsharedAttach.error?.message).toContain("REFUSED(unshared_tab)");
    expect(unsharedAttach.error?.data?.["refusalCode"]).toBe("unshared_tab");

    const unsharedCommand = await cdp.send(
      "Runtime.evaluate",
      { expression: "document.cookie" },
      "unshared-session-999",
    );
    expect(unsharedCommand.error?.message).toContain("REFUSED(unshared_tab)");
    expect(unsharedCommand.error?.data?.["refusalCode"]).toBe("unshared_tab");
    expect(extension.receivedCommands.length).toBe(commandsAfterAttach);

    // (d) REFUSED(profile_scope_blocked) on Storage.getCookies (both browser- and tab-scoped),
    // while tab-scoped Network.getCookies succeeds.
    const browserCookies = await cdp.send("Storage.getCookies", {});
    expect(browserCookies.error?.message).toContain("REFUSED(profile_scope_blocked)");
    expect(browserCookies.error?.data?.["refusalCode"]).toBe("profile_scope_blocked");

    const tabScopedStorageCookies = await cdp.send("Storage.getCookies", {}, attachedSessionId);
    expect(tabScopedStorageCookies.error?.message).toContain("REFUSED(profile_scope_blocked)");
    expect(tabScopedStorageCookies.error?.data?.["refusalCode"]).toBe("profile_scope_blocked");
    expect(extension.receivedCommands.length).toBe(commandsAfterAttach);

    const tabNetworkCookies = await cdp.send("Network.getCookies", {}, attachedSessionId);
    expect(tabNetworkCookies.error).toBeUndefined();
    expect(tabNetworkCookies.result?.["cookies"]).toEqual([
      { name: "tab_session", value: "scoped-only", domain: "example.com" },
    ]);

    // (e) REFUSED(blocked_origin) on Page.navigate & Target.createTarget to Stripe Link approval origin,
    // while merchant Stripe Checkout succeeds.
    const commandsBeforeBlocked = extension.receivedCommands.length;
    const blockedNavigate = await cdp.send(
      "Page.navigate",
      { url: "https://app.link.com/activity/approve/123" },
      attachedSessionId,
    );
    expect(blockedNavigate.error?.message).toContain("REFUSED(blocked_origin)");
    expect(blockedNavigate.error?.data?.["refusalCode"]).toBe("blocked_origin");

    const blockedCreateTarget = await cdp.send("Target.createTarget", {
      url: "https://app.link.com/activity/approve/123",
    });
    expect(blockedCreateTarget.error?.message).toContain("REFUSED(blocked_origin)");
    expect(blockedCreateTarget.error?.data?.["refusalCode"]).toBe("blocked_origin");
    expect(extension.receivedCommands.length).toBe(commandsBeforeBlocked);

    const allowedNavigate = await cdp.send(
      "Page.navigate",
      { url: "https://checkout.stripe.com/pay/cs_test" },
      attachedSessionId,
    );
    expect(allowedNavigate.error).toBeUndefined();
    expect(allowedNavigate.result).toMatchObject({ frameId: "frame-101" });

    const allowedCreateTarget = await cdp.send("Target.createTarget", {
      url: "https://checkout.stripe.com/pay/cs_test_new",
    });
    expect(allowedCreateTarget.error).toBeUndefined();
    expect(allowedCreateTarget.result?.["targetId"]).toBe("tab-200");

    // Closing an attached target succeeds; closing an unknown target returns false without calling chrome.tabs.remove.
    const closeUnknown = await cdp.send("Target.closeTarget", { targetId: "tab-999" });
    expect(closeUnknown.result).toEqual({ success: false });

    const closeCreated = await cdp.send("Target.closeTarget", { targetId: "tab-200" });
    expect(closeCreated.result).toEqual({ success: true });

    cdp.close();
    extension.close();
  });

  it("cleanly tears down the CDP client on extension disconnect with zero stale reacquisition", async () => {
    const server = await startRelay();

    const extension = new MockCwsExtensionClient(server.extensionEndpoint(), {
      Origin: `chrome-extension://${PLAYWRIGHT_EXTENSION_ID}`,
    });
    await extension.waitOpen();
    extension.announceTab({ id: 101, url: "https://example.com", title: "Example" });
    extension.sendEvent("extension.initialized", []);
    await server.ready();

    const cdp = new RealCdpWsClient(server.cdpEndpoint());
    await cdp.waitOpen();

    const attachedPromise = cdp.waitForEvent((msg) => msg.method === "Target.attachedToTarget");
    await cdp.send("Target.setAutoAttach", {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: true,
    });
    await attachedPromise;
    expect(server.relay.listAttachedTabs()).toHaveLength(1);

    // Extension WebSocket disconnects -> CDP client is torn down immediately.
    extension.close(1001, "service worker unloaded");
    const cdpClose = await cdp.closed;
    expect(cdpClose.code).toBe(1001);
    expect(cdpClose.reason).toContain("Extension disconnected");

    // Zero stale tabs or attachments remain.
    expect(server.relay.isDisconnected()).toBe(true);
    expect(server.relay.listAttachedTabs()).toEqual([]);
    expect(server.relay.listKnownTabs()).toEqual([]);

    // Zero stale reacquisition: neither CDP nor extension may rebind the dead session.
    expect(await expectUpgradeRejection(server.cdpEndpoint())).toBe(503);
    expect(
      await expectUpgradeRejection(server.extensionEndpoint(), {
        Origin: `chrome-extension://${PLAYWRIGHT_EXTENSION_ID}`,
      }),
    ).toBe(410);
  });
});
