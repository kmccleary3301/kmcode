import {
  makeApertureEmbedHost,
  type ApertureEmbedHost,
  type ApertureEmbedHostFetchResult,
  type ApertureEmbedHostFetchRequest,
  type ApertureEmbedHostOptions,
} from "@t3tools/client-runtime/aperture/host";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { ApertureFetchError, type ApertureFetchStreamEvent } from "@t3tools/contracts/aperture";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ApertureEmbedMode, ApertureEmbedReference } from "@t3tools/shared/apertureEmbed";
import { useIsFocused } from "@react-navigation/native";
import * as Schema from "effect/Schema";
import { T, useGT, Var } from "gt-react-native";
import { useContext, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { AppState, Pressable, View } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { refreshAssetUrl, useAssetUrlState } from "../../state/assets";
import { useAtomCommand } from "../../state/use-atom-command";
import { uuidv4 } from "../../lib/uuid";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { apertureEnvironment } from "../../state/aperture";

import {
  APERTURE_EMBED_WEBVIEW_BASE_URL,
  apertureEmbedNavigationAllowed,
  apertureEmbedRuntimeOrigin,
  buildApertureEmbedWebViewDocument,
  readApertureEmbedFrameMessage,
  serializeApertureEmbedHostMessage,
} from "./apertureEmbedWebViewDocument";
import { apertureEmbedTheme } from "./apertureEmbedTheme";
import { ThreadMediaVisibleContext } from "./ThreadMarkdownVideo";

const MAX_FRAME_HEIGHT = 2000;
const READY_TIMEOUT_MS = 20_000;
const isApertureFetchError = Schema.is(ApertureFetchError);
const pinnedTimeFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

type EmbedIssue =
  | { readonly kind: "offline" | "unauthorized" | "unavailable"; readonly message: string }
  | { readonly kind: "embed"; readonly message: string; readonly detail?: string };

function apertureAsOfLabel(asOf: string): string {
  const time = Date.parse(asOf);
  return Number.isNaN(time) ? asOf : pinnedTimeFormat.format(time);
}

function apertureWebUrl(url: string | undefined): string | null {
  if (url === undefined) return null;
  try {
    const parsed = new URL(url);
    return (parsed.protocol === "https:" || parsed.protocol === "http:") &&
      parsed.username === "" &&
      parsed.password === ""
      ? url
      : null;
  } catch {
    return null;
  }
}

function fetchIssue(
  error: { readonly code: string; readonly message: string },
  messages: {
    readonly offline: string;
    readonly unauthorized: string;
    readonly invalidReference: string;
  },
): EmbedIssue | null {
  switch (error.code) {
    case "unreachable":
      return { kind: "offline", message: messages.offline };
    case "unauthorized":
    case "forbidden":
      return { kind: "unauthorized", message: messages.unauthorized };
    case "invalid_ref":
      return { kind: "unauthorized", message: messages.invalidReference };
    default:
      return null;
  }
}

/** A sandboxed Aperture figure or widget, with native-owned API access and no frame credentials. */
export function ThreadApertureEmbed(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly reference: ApertureEmbedReference;
  readonly frameWidth: number;
}) {
  const gt = useGT();
  const feedVisible = useContext(ThreadMediaVisibleContext);
  const screenFocused = useIsFocused();
  const { themeId, themeAppearance, themeVariables } = useAppearancePreferences();
  const theme = useMemo(
    () =>
      apertureEmbedTheme({
        appearance: themeAppearance,
        variables: themeVariables,
        themeId,
        override: props.reference.vizTheme,
      }),
    [props.reference.vizTheme, themeAppearance, themeId, themeVariables],
  );
  const [hasBeenVisible, setHasBeenVisible] = useState(feedVisible);
  const [appActive, setAppActive] = useState(AppState.currentState !== "background");
  const [mode, setMode] = useState<ApertureEmbedMode>(() =>
    props.reference.mode === "live"
      ? { kind: "live" }
      : { kind: "pinned", asOf: props.reference.asOf },
  );
  const [issue, setIssue] = useState<EmbedIssue | null>(null);
  const [linkOnly, setLinkOnly] = useState(false);
  const [frameStatus, setFrameStatus] = useState<{
    readonly key: string;
    readonly ready: boolean;
    readonly failed: boolean;
  }>({ key: "", ready: false, failed: false });
  const [contentHeight, setContentHeight] = useState<number>();
  const [frameGeneration, setFrameGeneration] = useState(0);
  const [widgetGeneration, setWidgetGeneration] = useState(0);
  const [runtimeOverride, setRuntimeOverride] = useState<{
    readonly referenceKey: string;
    readonly url: string;
  } | null>(null);
  const webView = useRef<WebView<object>>(null);
  const hostRef = useRef<ApertureEmbedHost | null>(null);
  const hostKeyRef = useRef<string | null>(null);
  const activeRequests = useRef(new Set<AbortController>());
  const referenceKey = JSON.stringify([
    props.environmentId,
    props.threadId,
    props.reference.refId,
    props.reference.kind,
    props.reference.entity,
    props.reference.project,
    props.reference.runtime.version,
  ]);
  const visible = feedVisible && appActive && screenFocused;
  const shouldLoadAssets = feedVisible || hasBeenVisible;

  // Delay the first mount, but keep the document across small scrolls.
  if (feedVisible && !hasBeenVisible) setHasBeenVisible(true);

  const widget = props.reference.kind === "widget" ? props.reference.widget : undefined;
  const invalidWidgetReference = props.reference.kind === "widget" && widget === undefined;
  const runtimeResource =
    shouldLoadAssets && !invalidWidgetReference
      ? { _tag: "aperture-runtime" as const, version: props.reference.runtime.version }
      : null;
  const runtimeAsset = useAssetUrlState(props.environmentId, runtimeResource);
  const runtimeUrl =
    runtimeOverride?.referenceKey === referenceKey
      ? runtimeOverride.url
      : runtimeAsset._tag === "Success"
        ? runtimeAsset.url
        : null;
  const widgetResource =
    shouldLoadAssets && widget !== undefined
      ? { _tag: "aperture-widget" as const, id: widget.id, version: widget.version }
      : null;
  const widgetAsset = useAssetUrlState(props.environmentId, widgetResource);
  const widgetKey =
    widget === undefined ? null : JSON.stringify([props.environmentId, widget.id, widget.version]);
  const [widgetUrlOverride, setWidgetUrlOverride] = useState<{
    readonly key: string;
    readonly url: string;
  } | null>(null);
  const widgetAssetUrl =
    widgetUrlOverride?.key === widgetKey
      ? widgetUrlOverride.url
      : widgetAsset._tag === "Success"
        ? widgetAsset.url
        : null;
  const [loadedWidget, setLoadedWidget] = useState<{
    readonly key: string;
    readonly code: string;
  } | null>(null);
  const widgetCode =
    widgetKey !== null && loadedWidget?.key === widgetKey ? loadedWidget.code : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancel the signed asset download when its widget leaves the viewport
  useEffect(() => {
    if (!visible || widgetKey === null || widgetAssetUrl === null) return;
    if (loadedWidget?.key === widgetKey) return;
    const controller = new AbortController();
    activeRequests.current.add(controller);
    void (async () => {
      const response = await fetch(widgetAssetUrl, {
        cache: "no-store",
        credentials: "omit",
        signal: controller.signal,
      });
      if (!response.ok) throw new Error("widget code request failed");
      return response.text();
    })()
      .then(
        (code) => {
          if (!controller.signal.aborted) {
            setIssue(null);
            setLoadedWidget({ key: widgetKey, code });
          }
        },
        () => {
          if (!controller.signal.aborted) {
            setIssue({ kind: "unavailable", message: gt`Aperture could not be loaded.` });
          }
        },
      )
      .finally(() => activeRequests.current.delete(controller));
    return () => {
      controller.abort();
      activeRequests.current.delete(controller);
    };
  }, [gt, loadedWidget?.key, visible, widgetAssetUrl, widgetKey]);

  const content = useMemo<ApertureEmbedHostOptions["content"] | null>(() => {
    const base = {
      kind: props.reference.kind,
      entity: props.reference.entity,
      project: props.reference.project,
    };
    if (props.reference.kind === "figure") {
      return props.reference.spec === undefined ? base : { ...base, spec: props.reference.spec };
    }
    if (widget === undefined || widgetCode === null) return null;
    return { ...base, widget: { ...widget, code: widgetCode } };
  }, [props.reference, widget, widgetCode]);

  const apertureFetch = useAtomCommand(apertureEnvironment.fetch, { reportFailure: false });
  const abortActiveRequests = useEffectEvent(() => {
    for (const controller of activeRequests.current) controller.abort();
    activeRequests.current.clear();
  });
  const performEmbedFetch = useEffectEvent(
    async (
      request: ApertureEmbedHostFetchRequest,
      onEvent: (event: ApertureFetchStreamEvent) => void,
      controller: AbortController,
    ): Promise<ApertureEmbedHostFetchResult> => {
      if (controller.signal.aborted) {
        return { _tag: "error", code: "aborted", message: gt`The embed cancelled the request.` };
      }
      const result = await apertureFetch({
        environmentId: props.environmentId,
        input: {
          request: {
            threadId: props.threadId,
            embedToken: props.reference.embedToken,
            mode: request.mode,
            method: request.method,
            path: request.path,
            body: request.body,
            accept: request.accept,
          },
          onEvent: (event) => {
            if (controller.signal.aborted) return;
            if (event.type === "head") {
              setIssue((current) =>
                current?.kind === "offline" || current?.kind === "unauthorized" ? null : current,
              );
            }
            onEvent(event);
          },
          signal: controller.signal,
        },
      });
      if (controller.signal.aborted || isAtomCommandInterrupted(result)) {
        return { _tag: "error", code: "aborted", message: gt`The embed cancelled the request.` };
      }
      if (result._tag === "Success") return { _tag: "end" };
      const failure = squashAtomCommandFailure(result);
      const error: Extract<ApertureEmbedHostFetchResult, { readonly _tag: "error" }> =
        isApertureFetchError(failure)
          ? { _tag: "error", code: failure.code, message: failure.message }
          : {
              _tag: "error",
              code: "unreachable",
              message: gt`KM Code could not reach its server.`,
            };
      const nextIssue = fetchIssue(error, {
        offline: gt`Aperture is unreachable from KM Code.`,
        unauthorized: gt`Aperture refused KM Code's API key.`,
        invalidReference: gt`This embed's signature is no longer valid.`,
      });
      if (nextIssue !== null) setIssue(nextIssue);
      return error;
    },
  );
  const runEmbedFetch = useEffectEvent(
    (
      request: ApertureEmbedHostFetchRequest,
      onEvent: (event: ApertureFetchStreamEvent) => void,
      hostSignal: AbortSignal,
    ): Promise<ApertureEmbedHostFetchResult> => {
      const controller = new AbortController();
      const abortFromHost = () => controller.abort();
      if (hostSignal.aborted || !visible) controller.abort();
      else hostSignal.addEventListener("abort", abortFromHost, { once: true });
      activeRequests.current.add(controller);
      return performEmbedFetch(request, onEvent, controller)
        .catch((): ApertureEmbedHostFetchResult =>
          controller.signal.aborted
            ? {
                _tag: "error",
                code: "aborted",
                message: gt`The embed cancelled the request.`,
              }
            : {
                _tag: "error",
                code: "unreachable",
                message: gt`KM Code could not reach its server.`,
              },
        )
        .finally(() => {
          hostSignal.removeEventListener("abort", abortFromHost);
          activeRequests.current.delete(controller);
        });
    },
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- native background events must stop in-flight host requests even before the next commit
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      const nextActive = nextState === "active";
      setAppActive(nextActive);
      if (!nextActive) abortActiveRequests();
    });
    return () => {
      subscription.remove();
      abortActiveRequests();
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pause the embedded runtime and stop its network activity off screen
  useEffect(() => {
    hostRef.current?.setVisible(visible);
    if (!visible) abortActiveRequests();
  }, [visible]);

  const runtimeOrigin = runtimeUrl === null ? null : apertureEmbedRuntimeOrigin(runtimeUrl);
  const frameWidth = Math.max(0, Math.round(props.frameWidth));
  const frameKey = JSON.stringify([
    referenceKey,
    runtimeUrl,
    widgetKey,
    frameGeneration,
    widgetGeneration,
    frameWidth,
    appActive,
    screenFocused,
  ]);
  const [identity, setIdentity] = useState(() => ({ key: frameKey, channel: uuidv4() }));
  if (identity.key !== frameKey) setIdentity({ key: frameKey, channel: uuidv4() });
  const channel = identity.channel;
  const document = useMemo(
    () =>
      runtimeUrl === null || runtimeOrigin === null
        ? null
        : buildApertureEmbedWebViewDocument(runtimeUrl, channel),
    [channel, runtimeOrigin, runtimeUrl],
  );
  const ready = frameStatus.key === frameKey && frameStatus.ready;
  const frameFailed = frameStatus.key === frameKey && frameStatus.failed;
  const frameMounted =
    hasBeenVisible &&
    appActive &&
    screenFocused &&
    frameWidth > 0 &&
    document !== null &&
    content !== null &&
    !linkOnly &&
    !frameFailed;

  // A document sends ready just once. Theme, mode and visibility updates go through
  // the established host, never a fresh host waiting on a second handshake.
  const connectHost = useEffectEvent((view: WebView<object>) => {
    if (content === null) return null;
    return makeApertureEmbedHost({
      post: (message) => {
        const serialized = serializeApertureEmbedHostMessage(channel, message);
        view.injectJavaScript(
          `window.__t3ApertureHostReceive&&window.__t3ApertureHostReceive(${JSON.stringify(serialized)});true;`,
        );
      },
      content,
      size: { width: frameWidth, maxHeight: MAX_FRAME_HEIGHT },
      theme,
      mode,
      visible,
      fetch: (request, onEvent, signal) => runEmbedFetch(request, onEvent, signal),
      onReady: () => {
        setIssue(null);
        setFrameStatus({ key: frameKey, ready: true, failed: false });
      },
      onProtocolMismatch: () => setLinkOnly(true),
      onSize: setContentHeight,
      onError: (error) =>
        setIssue({
          kind: "embed",
          message: error.message,
          ...(error.detail === undefined ? {} : { detail: error.detail }),
        }),
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- one host subscription per mounted WebView; dispose its streams on replacement
  useEffect(() => {
    if (!frameMounted || !webView.current) return;
    const host = connectHost(webView.current);
    if (!host) return;
    hostRef.current = host;
    hostKeyRef.current = frameKey;
    return () => {
      host.dispose();
      if (hostRef.current === host) {
        hostRef.current = null;
        hostKeyRef.current = null;
      }
    };
  }, [frameKey, frameMounted]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- update the current iframe in place when native colors change
  useEffect(() => {
    hostRef.current?.setTheme(theme);
  }, [theme]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancel the handshake deadline on ready, hide, or replacement
  useEffect(() => {
    if (!frameMounted || ready || !visible) return;
    const timer = setTimeout(() => {
      setIssue({ kind: "unavailable", message: gt`Aperture could not be loaded.` });
      setFrameStatus({ key: frameKey, ready: false, failed: true });
    }, READY_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [frameKey, frameMounted, gt, ready, visible]);

  const shownIssue: EmbedIssue | null =
    issue ??
    (linkOnly || invalidWidgetReference
      ? { kind: "unavailable", message: gt`Aperture could not be loaded.` }
      : runtimeResource !== null && runtimeUrl === null && runtimeAsset._tag === "Failure"
        ? { kind: "unavailable", message: gt`Aperture could not be loaded.` }
        : widgetResource !== null && widgetAssetUrl === null && widgetAsset._tag === "Failure"
          ? { kind: "unavailable", message: gt`Aperture could not be loaded.` }
          : runtimeUrl !== null && runtimeOrigin === null
            ? { kind: "unavailable", message: gt`Aperture could not be loaded.` }
            : null);
  const height = Math.min(MAX_FRAME_HEIGHT, Math.max(80, contentHeight ?? props.reference.height));
  const externalUrl = apertureWebUrl(props.reference.webUrl);
  const live = mode.kind === "live";
  const nextMode: ApertureEmbedMode = live
    ? { kind: "pinned", asOf: props.reference.asOf }
    : { kind: "live" };

  const loadRuntime = async (
    runtimeAsset: NonNullable<typeof runtimeResource>,
    controller: AbortController,
  ) => {
    const [nextRuntimeUrl, nextWidgetUrl] = await Promise.all([
      refreshAssetUrl(props.environmentId, runtimeAsset, controller.signal).catch(() => null),
      widgetResource === null
        ? Promise.resolve(null)
        : refreshAssetUrl(props.environmentId, widgetResource, controller.signal).catch(() => null),
    ]);
    if (controller.signal.aborted) return;

    const runtimeIsValid =
      nextRuntimeUrl !== null && apertureEmbedRuntimeOrigin(nextRuntimeUrl) !== null;
    if (runtimeIsValid && nextRuntimeUrl !== null) {
      setFrameStatus({ key: frameKey, ready: false, failed: false });
      setContentHeight(undefined);
      setRuntimeOverride({ referenceKey, url: nextRuntimeUrl });
      setFrameGeneration((current) => current + 1);
    } else {
      setIssue({ kind: "unavailable", message: gt`Aperture could not be loaded.` });
    }

    if (widgetResource !== null && widgetKey !== null && nextWidgetUrl !== null) {
      setWidgetUrlOverride({ key: widgetKey, url: nextWidgetUrl });
      setLoadedWidget(null);
      setWidgetGeneration((current) => current + 1);
    } else if (widgetResource !== null) {
      setIssue({ kind: "unavailable", message: gt`Aperture could not be loaded.` });
    }
  };
  const reloadRuntime = () => {
    if (runtimeResource === null) return;
    const controller = new AbortController();
    activeRequests.current.add(controller);
    setIssue(null);
    void loadRuntime(runtimeResource, controller).finally(() =>
      activeRequests.current.delete(controller),
    );
  };

  return (
    <View style={{ width: props.frameWidth, marginBottom: 8 }}>
      <View className="h-8 flex-row items-center gap-2">
        <Text numberOfLines={1} className="min-w-0 flex-1 text-xs font-medium text-foreground">
          {props.reference.title}
        </Text>
        {linkOnly ? null : (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: live }}
            className="shrink-0 rounded-md px-1.5 py-1"
            onPress={() => {
              hostRef.current?.setMode(nextMode);
              setMode(nextMode);
            }}
          >
            <Text className="text-2xs text-foreground-muted">
              {live ? gt`Live` : gt`Pinned · ${{ time: apertureAsOfLabel(props.reference.asOf) }}`}
            </Text>
          </Pressable>
        )}
        {externalUrl === null ? null : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Open in Aperture`}
            className="shrink-0 rounded-md px-1.5 py-1"
            onPress={() => void tryOpenExternalUrl(externalUrl)}
          >
            <Text className="text-2xs text-foreground-muted">{gt`Open in Aperture`}</Text>
          </Pressable>
        )}
        {linkOnly ? null : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Reload`}
            className="shrink-0 rounded-md px-1.5 py-1"
            onPress={() => reloadRuntime()}
          >
            <Text className="text-2xs text-foreground-muted">{gt`Reload`}</Text>
          </Pressable>
        )}
      </View>
      {linkOnly ? (
        <View>
          {shownIssue === null ? null : (
            <Text className="mb-1 text-xs text-destructive-foreground">{shownIssue.message}</Text>
          )}
          <Text className="text-xs text-foreground-muted">
            <T>
              This <Var>{props.reference.kind}</Var> needs a newer KM Code to show here.
            </T>
          </Text>
        </View>
      ) : (
        <View className="overflow-hidden rounded-md" style={{ height }}>
          {frameMounted ? (
            <WebView<object>
              key={frameKey}
              ref={webView}
              source={{ html: document ?? "", baseUrl: APERTURE_EMBED_WEBVIEW_BASE_URL }}
              accessibilityLabel={props.reference.title}
              style={{ flex: 1, backgroundColor: "transparent" }}
              javaScriptEnabled
              javaScriptCanOpenWindowsAutomatically={false}
              domStorageEnabled={false}
              incognito
              sharedCookiesEnabled={false}
              thirdPartyCookiesEnabled={false}
              allowFileAccess={false}
              allowFileAccessFromFileURLs={false}
              allowUniversalAccessFromFileURLs={false}
              setSupportMultipleWindows={false}
              onOpenWindow={() => undefined}
              onShouldStartLoadWithRequest={(request) =>
                apertureEmbedNavigationAllowed(request.url, request.isTopFrame, runtimeUrl ?? "")
              }
              onMessage={(event: WebViewMessageEvent) => {
                const message = readApertureEmbedFrameMessage(event.nativeEvent.data, channel);
                if (message !== null && hostKeyRef.current === frameKey) {
                  hostRef.current?.receive(message);
                }
              }}
              onError={() => {
                setIssue({ kind: "unavailable", message: gt`Aperture could not be loaded.` });
                setFrameStatus({ key: frameKey, ready: false, failed: true });
              }}
              onHttpError={() => {
                setIssue({ kind: "unavailable", message: gt`Aperture could not be loaded.` });
                setFrameStatus({ key: frameKey, ready: false, failed: true });
              }}
            />
          ) : null}
          {shownIssue === null && visible && !ready ? (
            <View pointerEvents="none" className="absolute inset-0 items-center justify-center">
              <AppActivityIndicator />
            </View>
          ) : null}
          {shownIssue === null || frameMounted ? null : (
            <View className="absolute inset-0 justify-center px-2">
              <Text className="text-xs text-destructive-foreground">{shownIssue.message}</Text>
              {shownIssue.kind === "embed" && shownIssue.detail !== undefined ? (
                <Text className="mt-1 text-2xs text-foreground-muted">{shownIssue.detail}</Text>
              ) : null}
            </View>
          )}
          {shownIssue !== null && frameMounted ? (
            <View
              pointerEvents="none"
              className="absolute inset-x-2 top-2 rounded-md bg-card/95 px-2 py-1"
            >
              <Text className="text-xs text-destructive-foreground">{shownIssue.message}</Text>
            </View>
          ) : null}
        </View>
      )}
    </View>
  );
}
