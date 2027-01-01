// Electron allows one debugger per webContents; share the manager's attachment.

export interface CdpRelayTarget {
  readonly send: (
    method: string,
    params: Record<string, unknown>,
    sessionId: string | undefined,
    /** The extra session that sent it, such as a viewer's; the main connection has none. */
    owner?: string,
    /** Marks the frame-tree snapshot boundary before the host finishes the command. */
    received?: () => void,
  ) => Promise<unknown>;
  readonly sessionDetached?: (owner: string) => void;
  /** Called when an owned auto-attached child iframe session attaches. */
  readonly autoFrameAttached?: (targetId: string, sessionId: string) => void;
  /** Called when an owned auto-attached child session detaches (including pruned descendants). */
  readonly autoFrameDetached?: (sessionId: string) => void;
  /** Called when a manual child iframe session attaches via Target.attachToTarget. */
  readonly manualFrameAttached?: (sessionId: string) => void;
  /** Called when a manual child iframe session detaches. */
  readonly manualFrameDetached?: (sessionId: string) => void;
  /** Whether a page session, by owner as `send` names it, gets the page's screencast frames. */
  readonly receivesScreencast: (owner: string | undefined) => boolean;
  /** Acknowledges a native screencast frame, letting Chromium send the next one. */
  readonly ackScreencastFrame: (frameId: number) => void;
  /** The page's own CDP target id; Playwright keys the main frame by it. */
  readonly targetId: () => Promise<string>;
  readonly url: () => string;
  readonly title: () => string;
  readonly userAgent: () => string;
  /** The desktop and its server share a disk; download paths need no translation. */
  readonly setDownloadDirectory: (directory: string | null) => void;
}

export interface CdpRelayConnection {
  readonly receive: (raw: string) => void;
  readonly event: (method: string, params: unknown, sessionId: string | undefined) => void;
  readonly dispose: () => void;
}

const EXTRA_PAGE_NETWORK_EVENTS: ReadonlySet<string> = new Set([
  "Network.requestWillBeSent",
  "Network.responseReceived",
  "Network.requestWillBeSentExtraInfo",
  "Network.responseReceivedExtraInfo",
  "Network.dataReceived",
  "Network.loadingFinished",
  "Network.loadingFailed",
]);
const EXTRA_PAGE_RUNTIME_EVENTS: ReadonlySet<string> = new Set(["Runtime.consoleAPICalled"]);

interface CdpCommand {
  readonly id: number;
  readonly method: string;
  readonly params?: Record<string, unknown>;
  readonly sessionId?: string;
}

const isCommand = (value: unknown): value is CdpCommand =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as { id?: unknown }).id === "number" &&
  typeof (value as { method?: unknown }).method === "string";

// CDP values are plain JSON data, so their serialized size can be bounded before
// JSON.stringify allocates it. A string counts at its length unless it holds a
// character JSON may escape, which can take six code units.
const MAX_CDP_PAYLOAD_SIZE = 64 * 1024 * 1024;
const MAY_ESCAPE = /[^\x20\x21\x23-\x5b\x5d-\ud7ff\ue000-\uffff]/;
const serializedSize = (text: string) =>
  (MAY_ESCAPE.test(text) ? text.length * 6 : text.length) + 3;

const fitsPayloadBudget = (message: unknown) => {
  let remaining = MAX_CDP_PAYLOAD_SIZE;
  const visit = (value: unknown): boolean => {
    remaining -= typeof value === "string" ? serializedSize(value) : 26;
    if (remaining < 0) return false;
    if (typeof value !== "object" || value === null) return true;
    if (Array.isArray(value)) return value.every(visit);
    return Object.entries(value).every(([key, item]) => {
      remaining -= serializedSize(key);
      return visit(item);
    });
  };
  return visit(message);
};

const BROWSER_CONTEXT_ID = "t3-preview";
const ANNOUNCE = Symbol("announce");
const PAGE_SESSION_ID = "t3-preview-page";
const UNKNOWN_SESSION_CODE = -32001;

const SCOPED_AUTO_ATTACH_FILTER = [
  { type: "iframe", exclude: false },
  { type: "worker", exclude: false },
  { exclude: true },
] as const;

const ACKNOWLEDGED = new Set([
  "Target.setDiscoverTargets",
  "Browser.grantPermissions",
  "Browser.resetPermissions",
  "Browser.cancelDownload",
]);

const cdpErrorCodes = new WeakMap<Error, number>();
const cdpError = (code: number, message: string): Error => {
  const error = new Error(message);
  cdpErrorCodes.set(error, code);
  return error;
};

type AutoChildKind = "iframe" | "worker";

interface AutoChildSession {
  readonly sessionId: string;
  readonly targetId: string;
  readonly type: AutoChildKind;
  /** undefined for direct children of the main page; otherwise parent auto-attached sessionId. */
  readonly parentSessionId: string | undefined;
  targetInfo: Record<string, unknown>;
}

interface ManualChildSession {
  readonly sessionId: string;
  readonly targetId: string;
  /** The relay browser sessionId (e.g. "t3-preview-browser-1") or undefined if root attached it. */
  readonly browserSessionId: string | undefined;
  detaching?: boolean;
}

interface PendingManualAttach {
  readonly browserSessionId: string | undefined;
  sessionId?: string;
}

export function createCdpRelayConnection(
  target: CdpRelayTarget,
  write: (message: string) => void,
  close: () => void,
): CdpRelayConnection {
  let disposed = false;
  let closed = false;
  let initialized = false;
  let initialization: Promise<void> | undefined;
  let releaseInitialization: (() => void) | undefined;
  let initialEvents: Array<string> | undefined;
  let initialEventSize = 0;

  let attachRequested = false;
  let attached = false;
  let downloadEventsEnabled = false;

  let pageTargetIdPromise: Promise<string> | undefined;
  let resolvedPageTargetId: string | undefined;
  const getPageTargetId = () =>
    (pageTargetIdPromise ??= target.targetId().then(
      (id) => {
        resolvedPageTargetId = id;
        return id;
      },
      (cause) => {
        pageTargetIdPromise = undefined;
        throw cause;
      },
    ));

  /** Relay-created browser/page sessions share one real debugger; child sessions live in auto/manual maps. */
  const sessions = new Map<string, "browser" | "page">([[PAGE_SESSION_ID, "page"]]);
  const autoSessions = new Map<string, AutoChildSession>();
  const ownedIframeTargets = new Map<string, Set<string>>();
  const manualSessions = new Map<string, ManualChildSession>();
  const pendingManualAttaches = new Map<string, Array<PendingManualAttach>>();
  const autoDetaching = new Set<string>();

  const extraNetworkEnabled = new Set<string>();
  const extraRuntimeEnabled = new Set<string>();
  // Chromium sends a binding's calls only to the session that added it; the shared debugger sends them to all.
  const bindingsBySession = new Map<string, Set<string>>();
  // Each page session holds one unacknowledged frame and keeps the newest one skipped meanwhile.
  const unackedFrames = new Map<string, number>();
  const skippedFrames = new Map<string, Record<string, unknown>>();
  // Chromium keeps a few frames in flight and reuses one frame id per run, so pacing it means
  // leaving frames every session is busy for unacknowledged and releasing one per consumer ack.
  const heldNativeFrames: Array<number> = [];
  const releaseHeldFramesWithoutHolders = () => {
    if (skippedFrames.size === 0)
      for (const frameId of heldNativeFrames.splice(0)) target.ackScreencastFrame(frameId);
  };

  const sendIgnored = (
    method: string,
    params: Record<string, unknown>,
    sessionId: string | undefined,
  ) => {
    try {
      void Promise.resolve(target.send(method, params, sessionId)).catch(() => {});
    } catch {
      // Ignore synchronous teardown failures on a detached or mocked debugger.
    }
  };

  const registerManualSession = (
    sessionId: string,
    targetId: string,
    browserSessionId: string | undefined,
  ) => {
    if (manualSessions.has(sessionId)) return;
    manualSessions.set(sessionId, { sessionId, targetId, browserSessionId });
    target.manualFrameAttached?.(sessionId);
  };

  const pruneAutoSubtree = (rootSessionId: string) => {
    const queue = [rootSessionId];
    const pruned = new Set<string>();
    while (queue.length > 0) {
      const current = queue.shift()!;
      if (pruned.has(current)) continue;
      const entry = autoSessions.get(current);
      if (!entry) continue;
      pruned.add(current);
      autoSessions.delete(current);
      if (entry.type === "iframe") {
        const owned = ownedIframeTargets.get(entry.targetId);
        if (owned) {
          owned.delete(current);
          if (owned.size === 0) ownedIframeTargets.delete(entry.targetId);
        }
        target.autoFrameDetached?.(current);
        // Preserve hidden-guest input routing if an overlapping cross-process swap session survives.
        const surviving = ownedIframeTargets.get(entry.targetId)?.values().next().value;
        if (surviving !== undefined) target.autoFrameAttached?.(entry.targetId, surviving);
      } else {
        target.autoFrameDetached?.(current);
      }
      for (const [childSid, childEntry] of autoSessions) {
        if (childEntry.parentSessionId === current) queue.push(childSid);
      }
    }
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    closed = true;
    initialEvents = undefined;
    initialEventSize = 0;
    releaseInitialization?.();
    releaseInitialization = undefined;

    const manualIds = [...manualSessions.keys()];
    manualSessions.clear();
    for (const sessionId of manualIds) {
      target.manualFrameDetached?.(sessionId);
      sendIgnored("Target.detachFromTarget", { sessionId }, undefined);
    }

    const autoIds = [...autoSessions.keys()];
    autoSessions.clear();
    ownedIframeTargets.clear();
    pendingManualAttaches.clear();
    autoDetaching.clear();
    for (const sessionId of autoIds) {
      target.autoFrameDetached?.(sessionId);
    }

    // Disabling auto-attach detaches remaining auto children and keeps new OOPIFs from pausing while idle.
    sendIgnored(
      "Target.setAutoAttach",
      { autoAttach: false, waitForDebuggerOnStart: false, flatten: true },
      undefined,
    );

    unackedFrames.clear();
    skippedFrames.clear();
    bindingsBySession.clear();
    extraNetworkEnabled.clear();
    extraRuntimeEnabled.clear();
    releaseHeldFramesWithoutHolders();
  };

  const closeRelay = () => {
    dispose();
    close();
  };
  const finishInitialization = () => {
    const pending = initialEvents;
    initialized = true;
    initialEvents = undefined;
    initialEventSize = 0;
    if (!closed) for (const message of pending ?? []) write(message);
    releaseInitialization?.();
    releaseInitialization = undefined;
    initialization = undefined;
  };
  const send = (message: Record<string, unknown>) => {
    if (closed) return false;
    if (fitsPayloadBudget(message)) {
      const encoded = JSON.stringify(message);
      // Playwright installs renderer listeners after its first frame-tree reply. Other
      // sessions can consume events immediately, including viewers and raw CDP callers.
      if (
        initialEvents !== undefined &&
        message["sessionId"] === PAGE_SESSION_ID &&
        typeof message["method"] === "string" &&
        /^(?:(?:Page|Runtime)\.|Target\.(?:attachedToTarget|detachedFromTarget)$)/.test(
          message["method"],
        )
      ) {
        initialEventSize += encoded.length;
        if (initialEventSize > MAX_CDP_PAYLOAD_SIZE) closeRelay();
        else initialEvents.push(encoded);
      } else write(encoded);
      return !closed;
    }
    // An error reply fails only that command. A dropped event would leave
    // Playwright out of step with the page, so the relay closes instead.
    if (typeof message["id"] === "number") {
      write(
        JSON.stringify({
          id: message["id"],
          error: { code: -32000, message: "CDP payload too large" },
          ...(message["sessionId"] === undefined ? {} : { sessionId: message["sessionId"] }),
        }),
      );
      return false;
    }
    closeRelay();
    return false;
  };
  const sendFrame = (sessionId: string, params: Record<string, unknown>) => {
    unackedFrames.set(sessionId, params["sessionId"] as number);
    send({ method: "Page.screencastFrame", params, sessionId });
  };
  let sessionSequence = 0;
  const newSession = (kind: "browser" | "page") => {
    const sessionId = `t3-preview-${kind}-${++sessionSequence}`;
    sessions.set(sessionId, kind);
    return sessionId;
  };
  const targetInfo = async () => ({
    targetId: await getPageTargetId(),
    type: "page",
    title: target.title(),
    url: target.url(),
    attached: true,
    canAccessOpener: false,
    browserContextId: BROWSER_CONTEXT_ID,
  });

  const browserCommand = async (command: CdpCommand): Promise<unknown> => {
    if (ACKNOWLEDGED.has(command.method)) return {};
    switch (command.method) {
      case "Browser.setDownloadBehavior": {
        const directory = command.params?.["downloadPath"];
        const allowed = command.params?.["behavior"] !== "deny" && typeof directory === "string";
        // Browser-scoped behavior targets Electron's app session; preview paths belong to will-download.
        const result = await target.send(
          "Page.setDownloadBehavior",
          { behavior: command.params?.["behavior"] === "deny" ? "deny" : "default" },
          undefined,
        );
        target.setDownloadDirectory(allowed ? directory : null);
        downloadEventsEnabled = command.params?.["eventsEnabled"] === true;
        return result;
      }
      case "Browser.getVersion":
        return {
          protocolVersion: "1.3",
          product: "Electron",
          revision: "",
          userAgent: target.userAgent(),
          jsVersion: "",
        };
      case "Target.getTargetInfo":
        return {
          targetInfo: {
            targetId: "browser",
            type: "browser",
            title: "",
            url: "",
            attached: true,
            canAccessOpener: false,
          },
        };
      case "Target.getBrowserContexts":
        return { browserContextIds: [] };
      case "Target.getTargets":
        return { targetInfos: [await targetInfo()] };
      case "Target.attachToBrowserTarget":
        return { sessionId: newSession("browser") };
      case "Target.attachToTarget": {
        const targetId = command.params?.["targetId"];
        if (typeof targetId !== "string") {
          throw new Error("Only this preview tab's page and its child iframes can be attached.");
        }
        if (targetId === (await getPageTargetId())) {
          return { sessionId: newSession("page") };
        }
        const owned = ownedIframeTargets.get(targetId);
        if (!owned || owned.size === 0) {
          throw new Error("Only this preview tab's page and its child iframes can be attached.");
        }
        const waiter: PendingManualAttach = { browserSessionId: command.sessionId };
        const queue = pendingManualAttaches.get(targetId) ?? [];
        queue.push(waiter);
        pendingManualAttaches.set(targetId, queue);
        try {
          const reply = (await target.send(
            "Target.attachToTarget",
            { targetId, flatten: true },
            undefined,
          )) as { readonly sessionId?: string } | undefined;
          const nativeSessionId = reply?.sessionId;
          if (typeof nativeSessionId !== "string" || nativeSessionId.length === 0) {
            throw new Error("Electron debugger returned no sessionId for child iframe attach.");
          }
          if (closed) {
            sendIgnored("Target.detachFromTarget", { sessionId: nativeSessionId }, undefined);
            throw new Error("The preview relay closed while attaching the child iframe.");
          }
          registerManualSession(nativeSessionId, targetId, command.sessionId);
          return { sessionId: nativeSessionId };
        } finally {
          const remaining = pendingManualAttaches.get(targetId);
          if (remaining) {
            const idx = remaining.indexOf(waiter);
            if (idx >= 0) remaining.splice(idx, 1);
            if (remaining.length === 0) pendingManualAttaches.delete(targetId);
          }
        }
      }
      case "Target.detachFromTarget": {
        const sessionId = command.params?.["sessionId"];
        if (typeof sessionId !== "string" || sessionId === PAGE_SESSION_ID) return {};
        const relayKind = sessions.get(sessionId);
        if (relayKind === "browser") {
          sessions.delete(sessionId);
          for (const [manualSid, entry] of manualSessions) {
            if (entry.browserSessionId !== sessionId) continue;
            manualSessions.delete(manualSid);
            target.manualFrameDetached?.(manualSid);
            sendIgnored("Target.detachFromTarget", { sessionId: manualSid }, undefined);
          }
          return {};
        }
        if (relayKind === "page") {
          sessions.delete(sessionId);
          extraNetworkEnabled.delete(sessionId);
          extraRuntimeEnabled.delete(sessionId);
          bindingsBySession.delete(sessionId);
          unackedFrames.delete(sessionId);
          skippedFrames.delete(sessionId);
          releaseHeldFramesWithoutHolders();
          target.sessionDetached?.(sessionId);
          return {};
        }
        const manual = manualSessions.get(sessionId);
        if (manual) {
          manual.detaching = true;
          try {
            await Promise.resolve(
              target.send("Target.detachFromTarget", { sessionId }, undefined),
            ).catch(() => {});
          } finally {
            if (manualSessions.delete(sessionId)) {
              target.manualFrameDetached?.(sessionId);
            }
          }
          return {};
        }
        const auto = autoSessions.get(sessionId);
        if (auto) {
          const { parentSessionId } = auto;
          pruneAutoSubtree(sessionId);
          await Promise.resolve(
            target.send("Target.detachFromTarget", { sessionId }, parentSessionId),
          ).catch(() => {});
          return {};
        }
        return {};
      }
      case "Target.setAutoAttach": {
        if (attachRequested) return {};
        attachRequested = true;
        let info: Awaited<ReturnType<typeof targetInfo>>;
        try {
          info = await targetInfo();
        } catch (cause) {
          attachRequested = false;
          throw cause;
        }
        attached = true;
        return {
          [ANNOUNCE]: {
            method: "Target.attachedToTarget",
            params: { sessionId: PAGE_SESSION_ID, targetInfo: info, waitingForDebugger: false },
          },
        };
      }
      default:
        throw new Error(`Not supported for a desktop preview tab: ${command.method}`);
    }
  };

  let runtimeReset: Promise<unknown> | undefined;
  let autoAttachReset: Promise<unknown> | undefined;

  const pageCommand = (command: CdpCommand, received?: () => void): Promise<unknown> => {
    const sessionId = command.sessionId!;
    const isPageSession = sessions.get(sessionId) === "page";
    const isMainPage = sessionId === PAGE_SESSION_ID;
    const autoEntry = isPageSession ? undefined : autoSessions.get(sessionId);
    const manualEntry = isPageSession || autoEntry ? undefined : manualSessions.get(sessionId);
    const isAutoSession = autoEntry !== undefined;
    const isManualSession = manualEntry !== undefined && !manualEntry.detaching;

    if (!isPageSession && !isAutoSession && !isManualSession) {
      return Promise.reject(cdpError(UNKNOWN_SESSION_CODE, "Session with given id not found."));
    }

    const child = isPageSession ? undefined : sessionId;
    const owner = isPageSession && !isMainPage ? sessionId : undefined;

    // Electron's webview debugger can reach sibling tabs and host windows via Target.* and Browser.*.
    if (command.method.startsWith("Browser.")) {
      return Promise.reject(new Error(`Not supported on a preview session: ${command.method}`));
    }
    if (command.method.startsWith("Target.")) {
      if (command.method === "Target.setAutoAttach") {
        if (!isMainPage && !isAutoSession) {
          return Promise.reject(
            new Error("Target.setAutoAttach is only supported on the main page or auto children."),
          );
        }
        const autoAttach = command.params?.["autoAttach"] === true;
        const params: Record<string, unknown> = autoAttach
          ? {
              ...command.params,
              autoAttach: true,
              flatten: true,
              filter: SCOPED_AUTO_ATTACH_FILTER,
            }
          : {
              ...command.params,
              autoAttach: false,
              waitForDebuggerOnStart: false,
              flatten: true,
            };
        if (isMainPage) {
          if (!autoAttach) {
            return target.send("Target.setAutoAttach", params, undefined);
          }
          // Re-enabling auto-attach on the same debugger skips pre-existing OOPIFs unless reset first.
          autoAttachReset ??= getPageTargetId()
            .catch(() => undefined)
            .then(() =>
              Promise.resolve(
                target.send(
                  "Target.setAutoAttach",
                  { autoAttach: false, waitForDebuggerOnStart: false, flatten: true },
                  undefined,
                ),
              ).catch(() => undefined),
            );
          return autoAttachReset.then(() => {
            if (closed) throw new Error("The preview relay closed before enabling auto-attach.");
            return target.send("Target.setAutoAttach", params, undefined);
          });
        }
        return target.send("Target.setAutoAttach", params, child);
      }
      if (command.method === "Target.detachFromTarget") {
        if (!isMainPage && !isAutoSession) {
          return Promise.reject(
            new Error("Target.detachFromTarget is not supported on this session."),
          );
        }
        if (command.params?.["targetId"] !== undefined) {
          return Promise.reject(new Error("Detaching by targetId is not supported."));
        }
        const targetSessionId = command.params?.["sessionId"];
        if (typeof targetSessionId !== "string") return Promise.resolve({});
        if (sessions.has(targetSessionId) || manualSessions.has(targetSessionId)) {
          return Promise.reject(new Error("Cannot detach that session from this target."));
        }
        const entry = autoSessions.get(targetSessionId);
        if (!entry) return Promise.resolve({});
        if (entry.parentSessionId !== child) {
          return Promise.reject(new Error("Can only detach direct child sessions of this target."));
        }
        pruneAutoSubtree(targetSessionId);
        return Promise.resolve(
          target.send("Target.detachFromTarget", { sessionId: targetSessionId }, child),
        ).then(
          () => ({}),
          () => ({}),
        );
      }
      if (command.method === "Target.getTargetInfo") {
        if (isPageSession) {
          return targetInfo().then((info) => ({ targetInfo: info }));
        }
        // Strip any targetId param so child sessions can only inspect themselves.
        return target.send("Target.getTargetInfo", {}, child);
      }
      return Promise.reject(new Error(`Not supported on a preview session: ${command.method}`));
    }

    if (
      command.method === "Page.startScreencast" ||
      command.method === "Page.stopScreencast" ||
      command.method === "Page.screencastFrameAck"
    ) {
      if (!isPageSession) {
        return Promise.reject(new Error("Screencast is only supported on the page target."));
      }
      if (command.method === "Page.screencastFrameAck") {
        // A restart keeps the slot too, or restarting would let frames past an unacknowledged one.
        if (unackedFrames.get(sessionId) === command.params?.["sessionId"]) {
          unackedFrames.delete(sessionId);
          const skipped = skippedFrames.get(sessionId);
          skippedFrames.delete(sessionId);
          if (
            skipped !== undefined &&
            target.receivesScreencast(isMainPage ? undefined : sessionId)
          )
            sendFrame(sessionId, skipped);
          const released = heldNativeFrames.shift();
          if (released !== undefined) target.ackScreencastFrame(released);
        }
        return Promise.resolve({});
      }
      if (command.method === "Page.stopScreencast") {
        skippedFrames.delete(sessionId);
        releaseHeldFramesWithoutHolders();
      }
    }

    if (owner !== undefined) {
      if (command.method === "Network.enable") extraNetworkEnabled.add(owner);
      else if (command.method === "Runtime.enable") extraRuntimeEnabled.add(owner);
    }
    const binding = command.params?.["name"];
    if (isPageSession && typeof binding === "string") {
      if (command.method === "Runtime.addBinding") {
        const names = bindingsBySession.get(sessionId) ?? new Set();
        bindingsBySession.set(sessionId, names.add(binding));
      } else if (command.method === "Runtime.removeBinding") {
        bindingsBySession.get(sessionId)?.delete(binding);
      }
    }
    // Child frames/workers pause on auto-attach until resumed; only the main page can skip this command.
    if (command.method === "Runtime.runIfWaitingForDebugger" && isPageSession) {
      return Promise.resolve({});
    }
    // Playwright asks for this on every page; the host emulates focus only while it is in use.
    if (command.method === "Emulation.setFocusEmulationEnabled") return Promise.resolve({});
    // A frame can load after the snapshot while Playwright's empty world script waits for the reply.
    if (
      isMainPage &&
      command.method === "Page.addScriptToEvaluateOnNewDocument" &&
      command.params?.["source"] === "" &&
      typeof command.params["worldName"] === "string"
    ) {
      return target.send(
        command.method,
        { ...command.params, runImmediately: true },
        undefined,
        owner,
      );
    }
    // The shared debugger keeps Runtime enabled after an earlier connection, and a repeated
    // enable reports no existing contexts; Playwright waits for them, so reset once per connection.
    if (command.method === "Runtime.enable" && isPageSession) {
      runtimeReset ??= Promise.resolve(target.send("Runtime.disable", {}, undefined, owner)).catch(
        () => undefined,
      );
      return runtimeReset.then(() => {
        if (closed) throw new Error("The preview relay closed before enabling Runtime.");
        return target.send(command.method, command.params ?? {}, undefined, owner);
      });
    }
    return received === undefined
      ? target.send(command.method, command.params ?? {}, child, owner)
      : target.send(command.method, command.params ?? {}, child, owner, received);
  };

  return {
    dispose,
    receive: (raw) => {
      if (closed) return;
      let command: unknown;
      try {
        command = JSON.parse(raw);
      } catch {
        return;
      }
      if (!isCommand(command)) return;
      const initializesPage =
        !initialized &&
        initialization === undefined &&
        command.sessionId === PAGE_SESSION_ID &&
        command.method === "Page.getFrameTree";
      if (initializesPage)
        initialization = new Promise<void>((resolve) => {
          releaseInitialization = resolve;
        });
      const run = () =>
        command.sessionId === undefined || sessions.get(command.sessionId) === "browser"
          ? browserCommand(command)
          : pageCommand(
              command,
              initializesPage
                ? () => {
                    if (!closed) initialEvents = [];
                  }
                : undefined,
            );
      const result =
        initialization !== undefined &&
        !initializesPage &&
        command.sessionId === PAGE_SESSION_ID &&
        // Crash detection must work even when the renderer never returns its frame tree.
        command.method !== "Inspector.enable"
          ? initialization.then(() => {
              if (closed) throw new Error("The preview relay closed during initialization.");
              return run();
            })
          : run();
      const route = command.sessionId === undefined ? {} : { sessionId: command.sessionId };
      // Reply as commands finish so slow commands cannot block later replies.
      void result.then(
        (value) => {
          const announce =
            typeof value === "object" && value !== null && ANNOUNCE in value
              ? (value as { [ANNOUNCE]: Record<string, unknown> })[ANNOUNCE]
              : undefined;
          const sent = send({ id: command.id, result: announce ? {} : (value ?? {}), ...route });
          if (initializesPage) {
            if (sent) finishInitialization();
            else if (!closed) closeRelay();
          }
          if (announce) send(announce);
        },
        (cause: unknown) => {
          const code = cause instanceof Error ? (cdpErrorCodes.get(cause) ?? -32000) : -32000;
          send({
            id: command.id,
            error: {
              code,
              message: cause instanceof Error ? cause.message : String(cause),
            },
            ...route,
          });
          if (initializesPage && !closed) closeRelay();
        },
      );
    },
    event: (method, params, rawSessionId) => {
      if (closed || !attached) return;
      const outerSessionId = rawSessionId ? rawSessionId : undefined;

      if (method === "Target.attachedToTarget") {
        const payload = (params ?? {}) as {
          readonly sessionId?: unknown;
          readonly targetInfo?: Record<string, unknown>;
          readonly waitingForDebugger?: unknown;
        };
        const childSessionId =
          typeof payload.sessionId === "string" ? payload.sessionId : undefined;
        const info =
          typeof payload.targetInfo === "object" && payload.targetInfo !== null
            ? payload.targetInfo
            : undefined;
        const targetId = typeof info?.["targetId"] === "string" ? info["targetId"] : undefined;
        const waiting = payload.waitingForDebugger === true;

        // Manual attachToTarget emits Target.attachedToTarget before its promise resolves.
        const pending =
          outerSessionId === undefined && !waiting && targetId !== undefined
            ? pendingManualAttaches.get(targetId)
            : undefined;
        if (
          pending &&
          pending.length > 0 &&
          childSessionId !== undefined &&
          childSessionId.length > 0
        ) {
          const waiter = pending.shift()!;
          if (pending.length === 0) pendingManualAttaches.delete(targetId!);
          waiter.sessionId = childSessionId;
          registerManualSession(childSessionId, targetId!, waiter.browserSessionId);
          send({
            method: "Target.attachedToTarget",
            params,
            ...(waiter.browserSessionId === undefined
              ? {}
              : { sessionId: waiter.browserSessionId }),
          });
          return;
        }

        const parentEntry =
          outerSessionId === undefined ? undefined : autoSessions.get(outerSessionId);
        const validParentSession = outerSessionId === undefined || parentEntry !== undefined;
        const expectedParentTargetId =
          outerSessionId === undefined ? resolvedPageTargetId : parentEntry?.targetId;
        const type = info?.["type"];
        const parentId = info?.["parentId"];
        const isAllowedAutoChild =
          validParentSession &&
          childSessionId !== undefined &&
          childSessionId.length > 0 &&
          !sessions.has(childSessionId) &&
          targetId !== undefined &&
          targetId.length > 0 &&
          targetId !== resolvedPageTargetId &&
          (type === "iframe" || type === "worker") &&
          (typeof parentId !== "string" ||
            expectedParentTargetId === undefined ||
            parentId === expectedParentTargetId);

        if (!isAllowedAutoChild) {
          if (childSessionId !== undefined && childSessionId.length > 0) {
            autoDetaching.add(childSessionId);
            if (waiting) sendIgnored("Runtime.runIfWaitingForDebugger", {}, childSessionId);
            sendIgnored("Target.detachFromTarget", { sessionId: childSessionId }, outerSessionId);
          }
          return;
        }

        autoSessions.set(childSessionId, {
          sessionId: childSessionId,
          targetId,
          type,
          parentSessionId: outerSessionId,
          targetInfo: info!,
        });
        if (type === "iframe") {
          let owned = ownedIframeTargets.get(targetId);
          if (!owned) {
            owned = new Set();
            ownedIframeTargets.set(targetId, owned);
          }
          owned.add(childSessionId);
          target.autoFrameAttached?.(targetId, childSessionId);
        }
        send({
          method: "Target.attachedToTarget",
          params,
          sessionId: outerSessionId ?? PAGE_SESSION_ID,
        });
        return;
      }

      if (method === "Target.detachedFromTarget") {
        const payload = (params ?? {}) as { readonly sessionId?: unknown };
        const detachedSid = typeof payload.sessionId === "string" ? payload.sessionId : undefined;
        if (detachedSid === undefined) return;
        if (autoDetaching.delete(detachedSid)) return;

        const manual = manualSessions.get(detachedSid);
        if (manual) {
          manualSessions.delete(detachedSid);
          target.manualFrameDetached?.(detachedSid);
          send({
            method: "Target.detachedFromTarget",
            params,
            ...(manual.browserSessionId === undefined
              ? {}
              : { sessionId: manual.browserSessionId }),
          });
          return;
        }

        const auto = autoSessions.get(detachedSid);
        if (auto) {
          const routeTo = auto.parentSessionId ?? PAGE_SESSION_ID;
          pruneAutoSubtree(detachedSid);
          send({
            method: "Target.detachedFromTarget",
            params,
            sessionId: routeTo,
          });
          return;
        }
        return;
      }

      if (method.startsWith("Page.download")) method = method.replace("Page.", "Browser.");
      // Download events are the browser's; Playwright listens on its root session.
      if (method.startsWith("Browser.download")) {
        if (
          outerSessionId !== undefined &&
          !autoSessions.has(outerSessionId) &&
          !manualSessions.has(outerSessionId)
        ) {
          return;
        }
        if (downloadEventsEnabled) send({ method, params });
        return;
      }

      // Electron reports the page's own events with an empty session id.
      if (outerSessionId !== undefined) {
        const manual = manualSessions.get(outerSessionId);
        if (!autoSessions.has(outerSessionId) && (!manual || manual.detaching)) return;
        send({ method, params, sessionId: outerSessionId });
        return;
      }

      if (method.startsWith("Target.")) {
        if (method !== "Target.targetCrashed") return;
        const crashedTargetId = (params as { readonly targetId?: unknown } | undefined)?.targetId;
        if (typeof crashedTargetId === "string" && crashedTargetId !== resolvedPageTargetId) return;
      }

      if (method === "Page.screencastFrame") {
        const frame = (params ?? {}) as Record<string, unknown>;
        const frameId = frame["sessionId"];
        if (typeof frameId !== "number") return;
        let held = false;
        let delivered = false;
        for (const [id, kind] of sessions) {
          if (kind !== "page") continue;
          if (!target.receivesScreencast(id === PAGE_SESSION_ID ? undefined : id)) continue;
          if (unackedFrames.has(id)) {
            skippedFrames.set(id, frame);
            held = true;
          } else {
            sendFrame(id, frame);
            delivered = true;
          }
        }
        if (held && !delivered) heldNativeFrames.push(frameId);
        else target.ackScreencastFrame(frameId);
        return;
      }
      if (method === "Page.frameResized") {
        // Buffered frames belong to the previous viewport. Keep the consumer ack slots.
        skippedFrames.clear();
        releaseHeldFramesWithoutHolders();
      }
      const binding =
        method === "Runtime.bindingCalled"
          ? ((params as { name?: string } | null)?.name ?? "")
          : undefined;
      for (const [id, kind] of sessions) {
        if (kind !== "page") continue;
        if (binding !== undefined && !bindingsBySession.get(id)?.has(binding)) continue;
        if (id !== PAGE_SESSION_ID) {
          if (EXTRA_PAGE_NETWORK_EVENTS.has(method) && !extraNetworkEnabled.has(id)) continue;
          if (EXTRA_PAGE_RUNTIME_EVENTS.has(method) && !extraRuntimeEnabled.has(id)) continue;
        }
        send({ method, params, sessionId: id });
      }
    },
  };
}
