import { ASSISTANT_CITATION_MAX_TEXT_LENGTH } from "@t3tools/contracts/assistantCitations";
import {
  HTML_RENDER_CITE_HEIGHT,
  htmlRenderCiteTop,
} from "@t3tools/client-runtime/html-render-citation";
import { requireOptionalNativeModule } from "expo";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { useIsFocused, useNavigation } from "@react-navigation/native";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  HTML_RENDER_NATIVE_OPEN_IMAGE_SCRIPT,
  HTML_RENDER_NATIVE_SELECTION_SCRIPT,
  readHtmlRenderSelection,
  htmlRenderFileName,
  htmlRenderFrameHeight,
  htmlRenderThemeFragment,
  htmlRenderThemeMessage,
  readHtmlRenderImageRequest,
  type HtmlRenderReference,
  type HtmlRenderTheme,
} from "@t3tools/shared/htmlRender";
import { T, useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import {
  Dimensions,
  findNodeHandle,
  Platform,
  View,
  type ColorValue,
  type ViewInstance,
} from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";

import { useBarOverlap } from "../../components/ui/useBarInset";
import { Button } from "../../components/ui/Button";
import { PressScale } from "../../components/ui/PressScale";
import { SymbolView } from "../../components/ui/AppSymbol";
import { FilePreviewModal, type FilePreviewSource } from "../../components/ui/FilePreviewModal";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { mobileHtmlRenderTheme } from "../../lib/htmlRenderTheme";
import { useCutWebViewLoad } from "../../lib/useCutWebViewLoad";
import { useOpenPullRequest } from "../../native/useOpenPullRequest";
import { refreshAssetUrl, useAssetUrlState, useNewSession } from "../../state/assets";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { webViewDecelerationRate } from "../../lib/webViewDecelerationRate";

const ROW_BOTTOM_MARGIN = 8;
const ACTION_ROW_HEIGHT = 48;
const FULL_SCREEN_GUTTER = 16;
const MAX_REMEMBERED_APPEARANCES = 128;
const enhancedAppearanceByAttachment = new Map<string, boolean>();

function rememberedEnhancedAppearance(attachmentId: string) {
  return enhancedAppearanceByAttachment.get(attachmentId) ?? false;
}

function rememberEnhancedAppearance(attachmentId: string, enhanced: boolean) {
  enhancedAppearanceByAttachment.delete(attachmentId);
  enhancedAppearanceByAttachment.set(attachmentId, enhanced);
  if (enhancedAppearanceByAttachment.size > MAX_REMEMBERED_APPEARANCES) {
    const oldestAttachment = enhancedAppearanceByAttachment.keys().next().value;
    if (oldestAttachment !== undefined) enhancedAppearanceByAttachment.delete(oldestAttachment);
  }
}

export function useHtmlRenderAppearance(attachmentId: string, initialEnhanced = false) {
  const isFocused = useIsFocused();
  const [enhanced, setEnhancedState] = useState(
    () => enhancedAppearanceByAttachment.get(attachmentId) ?? initialEnhanced,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps the current choice in module storage across screen focus.
  useEffect(() => {
    rememberEnhancedAppearance(attachmentId, enhanced);
  }, [attachmentId, enhanced]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Re-syncs the component with its attachment's stored appearance on focus.
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- Focus restores the choice from module storage, outside React state.
    if (isFocused) setEnhancedState(rememberedEnhancedAppearance(attachmentId));
  }, [attachmentId, isFocused]);
  const setEnhanced = (next: boolean) => {
    rememberEnhancedAppearance(attachmentId, next);
    setEnhancedState(next);
  };
  return { enhanced, setEnhanced };
}

// A completed document can have a stalled font, script or compositor callback.
const PAINT_LIMIT_MS = 1_000;
// A script that failed before it drew anything leaves a page nobody can read.
const EMPTY_LIMIT_MS = 3_000;
const pagePaint =
  Platform.OS === "android"
    ? requireOptionalNativeModule<{ pageReady(tag: number, navigation: number): Promise<boolean> }>(
        "T3ListEase",
      )
    : null;

function PageLoading() {
  return (
    <View
      collapsable={false}
      pointerEvents="none"
      className="absolute inset-0 justify-center overflow-hidden bg-thread-canvas"
    >
      <View className="absolute inset-0 justify-evenly px-4">
        {Array.from({ length: 12 }, (_, index) => (
          <View key={index} className="gap-3">
            <View className="h-2 rounded bg-subtle" />
            <View className="h-2 w-2/3 rounded bg-subtle" />
          </View>
        ))}
      </View>
      <View
        collapsable={false}
        className="flex-row items-center justify-center gap-2 self-center rounded-full bg-thread-canvas px-4 py-3"
      >
        <AppActivityIndicator />
        <Text className="text-sm text-foreground-muted">
          <T>Loading…</T>
        </Text>
      </View>
    </View>
  );
}

export function useHtmlRenderTheme() {
  const { themeId, themeAppearance, themeVariables, systemColorsActive } =
    useAppearancePreferences();
  return mobileHtmlRenderTheme({
    themeId,
    appearance: themeAppearance,
    variables: themeVariables,
    systemColors: systemColorsActive,
    platform: Platform.OS,
  });
}

function postTheme(view: WebView<object> | null, theme: HtmlRenderTheme) {
  view?.injectJavaScript(
    `window.postMessage(${JSON.stringify(htmlRenderThemeMessage(theme))}, "*"); true;`,
  );
}
function postAppearance(view: WebView<object> | null, enhanced: boolean) {
  view?.injectJavaScript(
    `window.postMessage(${JSON.stringify({
      jsonrpc: "2.0",
      method: "t3/notifications/widget-appearance",
      params: { enhanced },
    })}, "*"); true;`,
  );
}

const FAILURE_SCRIPT = `(() => {
  const fail = (event) => { if (event.type !== "error" || event instanceof ErrorEvent) window.t3Failed = true; };
  addEventListener("error", fail);
  addEventListener("unhandledrejection", fail);
})(); true;`;

// Fixed and absolutely positioned pages need no in-flow content, so ask what is drawn.
// After a script failed, a canvas can still be blank and an svg can have nothing in it.
// Layout gets a frame before the request for Chromium's fence.
const pageLayoutScript = (id: number) => `(() => {
  const media = /^(img|video|iframe|object|embed|input|button)$|-/i;
  const clear = /^(transparent|rgba\\(.*, 0\\))$/;
  const ground = [document.body, document.documentElement]
    .map((element) => element && getComputedStyle(element).backgroundColor)
    .find((color) => color && !clear.test(color));
  const painted = (canvas) => {
    try {
      const copy = document.createElement("canvas");
      copy.width = Math.min(512, canvas.width);
      copy.height = Math.min(512, canvas.height);
      const pen = copy.getContext("2d");
      pen.drawImage(canvas, 0, 0, copy.width, copy.height);
      return pen.getImageData(0, 0, copy.width, copy.height).data.some(Boolean);
    } catch { return true; }
  };
  const drawn = (element) => {
    const box = element.getBoundingClientRect();
    if (!box.width || !box.height) return false;
    const tag = element.tagName.toLowerCase();
    if (tag === "canvas") return !window.t3Failed || painted(element);
    if (tag === "svg") return !window.t3Failed || element.childElementCount > 0;
    if (media.test(tag) || element.shadowRoot) return true;
    if (element.childElementCount > 0) return false;
    const { backgroundImage, borderTopWidth, backgroundColor } = getComputedStyle(element);
    return backgroundImage !== "none" || parseFloat(borderTopWidth) > 0 ||
      (!clear.test(backgroundColor) && backgroundColor !== ground);
  };
  const empty = () => !document.body || (!document.body.innerText.trim() &&
    !Array.from(document.body.querySelectorAll("*")).some(drawn));
  const tell = (empty) => window.ReactNativeWebView.postMessage(
    JSON.stringify({type: "t3-page-layout", id: ${id}, empty}));
  const look = () => empty() ? setTimeout(look, 100) : tell(false);
  document.fonts.ready.then(() => requestAnimationFrame(() => requestAnimationFrame(() => {
    if (empty()) tell(true);
    look();
  })));
})(); true;`;

const OVERFLOW_MESSAGE_TYPE = "t3-html-render-overflow";

const OVERFLOW_SCRIPT = `(function(){var last;function report(){var d=document.documentElement,b=document.body;var x=Math.max(d.scrollWidth,b?b.scrollWidth:0)>window.innerWidth+1,y=Math.max(d.scrollHeight,b?b.scrollHeight:0)>window.innerHeight+1,o=x+","+y;if(o===last)return;last=o;window.ReactNativeWebView.postMessage(JSON.stringify({type:${JSON.stringify(OVERFLOW_MESSAGE_TYPE)},x:x,y:y}));}report();if(window.ResizeObserver){var r=new ResizeObserver(report);r.observe(document.documentElement);if(document.body)r.observe(document.body);}window.addEventListener("resize",report);})();true;`;

type Overflow = { readonly x: boolean; readonly y: boolean };

const NO_OVERFLOW: Overflow = { x: false, y: false };

function readOverflowMessage(message: unknown): Overflow | null {
  return typeof message === "object" &&
    message !== null &&
    "type" in message &&
    message.type === OVERFLOW_MESSAGE_TYPE &&
    "x" in message &&
    typeof message.x === "boolean" &&
    "y" in message &&
    typeof message.y === "boolean"
    ? { x: message.x, y: message.y }
    : null;
}

function parseMessage(data: string): unknown {
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
}

function imagePreviewSource(message: unknown): FilePreviewSource | null {
  const request = readHtmlRenderImageRequest(message);
  if (request === undefined) return null;
  const gallery = request.images.map((image) => ({
    kind: "image" as const,
    uri: image.src,
    name: image.name,
  }));
  const selected = gallery[request.index];
  return selected ? { ...selected, gallery } : null;
}

const withoutFragment = (url: string) => url.split("#", 1)[0];

type PageFailure = "connection" | "missing" | "access" | "unavailable" | "empty";

export function HtmlRenderWebView(props: {
  readonly uri: string;
  readonly title: string;
  readonly onCite?: ((text: string) => boolean) | undefined;
  readonly nested: boolean;
  readonly onLoad?: () => void;
  readonly enhanced: boolean;
  readonly setEnhanced: (enhanced: boolean) => void;
  readonly onLoadError?: (reason: PageFailure) => void;
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const [selected, setSelected] = useState("");
  const barOverlap = useBarOverlap();
  const [citeTop, setCiteTop] = useState(8);
  const container = useRef<ViewInstance>(null);
  const theme = useHtmlRenderTheme();
  const openLink = useOpenPullRequest();
  const [initialTheme] = useState(theme);
  const [generation, setGeneration] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const navigation = useRef(0);
  const paintLimit = useRef<ReturnType<typeof setTimeout>>(undefined);
  const pending = pagePaint !== null && !loaded;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- discard the deadline with the native page
  useEffect(() => () => clearTimeout(paintLimit.current), []);
  const invalidatePage = () => {
    clearTimeout(paintLimit.current);
    navigation.current++;
  };
  const reveal = (id: number) => {
    if (navigation.current !== id || !container.current) return;
    clearTimeout(paintLimit.current);
    setLoaded(true);
  };
  const [overflow, setOverflow] = useState(NO_OVERFLOW);
  const [preview, setPreview] = useState<FilePreviewSource | null>(null);
  const webView = useRef<WebView<object>>(null);
  const crashes = useRef(0);
  const shownTheme = useRef<HtmlRenderTheme | null>(null);
  const source = { uri: props.uri + htmlRenderThemeFragment(initialTheme) };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- posts theme changes into the already loaded WebView
  useEffect(() => {
    if (shownTheme.current === null || shownTheme.current === theme) return;
    shownTheme.current = theme;
    postTheme(webView.current, theme);
  }, [theme]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Pushes the selected appearance into the native WebView after load.
  useEffect(() => {
    if (loaded) postAppearance(webView.current, props.enhanced);
  }, [loaded, props.enhanced]);
  const restart = () => {
    invalidatePage();
    crashes.current += 1;
    if (crashes.current > 1) {
      props.onLoadError?.("unavailable");
      return;
    }
    setSelected("");
    shownTheme.current = null;
    setLoaded(false);
    setOverflow(NO_OVERFLOW);
    setGeneration((value) => value + 1);
  };
  const cutLoad = useCutWebViewLoad(() => props.onLoadError?.("connection"));
  const scrollable = !props.nested || overflow.x || overflow.y;
  return (
    <View
      ref={container}
      nativeID={props.nested && pending ? "thread-page-pending" : undefined}
      collapsable={false}
      style={
        props.nested
          ? { flex: 1 }
          : {
              flex: 1,
              paddingHorizontal: FULL_SCREEN_GUTTER,
              backgroundColor: theme.variables["--background"],
            }
      }
    >
      <WebView<object>
        key={generation}
        ref={webView}
        source={source}
        accessibilityLabel={props.title}
        style={{ flex: 1, backgroundColor: "transparent" }}
        allowsInlineMediaPlayback
        contentInsetAdjustmentBehavior={props.nested ? "never" : "automatic"}
        bounces={!props.nested}
        showsVerticalScrollIndicator={!props.nested}
        showsHorizontalScrollIndicator={!props.nested}
        scrollEnabled={scrollable}
        decelerationRate={webViewDecelerationRate}
        // Android's patched WebView always keeps horizontal drags. Only pages
        // with vertical overflow hold vertical drags until they reach an edge.
        nestedScrollEnabled={props.nested && overflow.y}
        overScrollMode={props.nested ? "never" : "always"}
        // iOS asks about subframes too, and the default list cancels srcdoc iframes.
        originWhitelist={["http://*", "https://*", "about:srcdoc"]}
        onShouldStartLoadWithRequest={(request) =>
          request.isTopFrame === false ||
          withoutFragment(request.url) === withoutFragment(props.uri)
        }
        onOpenWindow={(event) => {
          const url = event.nativeEvent.targetUrl;
          if (/^https?:/i.test(url)) void openLink(url);
        }}
        pointerEvents={pending ? "none" : "auto"}
        onLoadStart={() => {
          cutLoad.handleLoadStart();
          invalidatePage();
          if (pagePaint) setLoaded(false);
        }}
        onLoadProgress={cutLoad.handleLoadProgress}
        onLoad={(event) => void (event.nativeEvent.loading || props.onLoad?.())}
        onLoadEnd={(event) => {
          cutLoad.handleLoadEnd();
          if ("code" in event.nativeEvent) return;
          shownTheme.current = theme;
          if (theme !== initialTheme) postTheme(webView.current, theme);
          if (!pagePaint) {
            setLoaded(true);
            return;
          }
          const id = navigation.current;
          clearTimeout(paintLimit.current);
          paintLimit.current = setTimeout(() => reveal(id), PAINT_LIMIT_MS);
          webView.current?.injectJavaScript(pageLayoutScript(id));
        }}
        onError={() => props.onLoadError?.("connection")}
        onHttpError={(event) => {
          if (withoutFragment(event.nativeEvent.url) !== withoutFragment(props.uri)) return;
          const status = event.nativeEvent.statusCode;
          props.onLoadError?.(
            status === 401 || status === 403
              ? "access"
              : status === 404 || status === 410
                ? "missing"
                : "unavailable",
          );
        }}
        onContentProcessDidTerminate={restart}
        onRenderProcessGone={restart}
        {...(pagePaint ? { injectedJavaScriptBeforeContentLoaded: FAILURE_SCRIPT } : {})}
        injectedJavaScript={
          (props.nested ? OVERFLOW_SCRIPT : "") +
          HTML_RENDER_NATIVE_OPEN_IMAGE_SCRIPT +
          HTML_RENDER_NATIVE_SELECTION_SCRIPT
        }
        onMessage={(event: WebViewMessageEvent) => {
          const message = parseMessage(event.nativeEvent.data);
          if (
            pagePaint &&
            typeof message === "object" &&
            message !== null &&
            "type" in message &&
            message.type === "t3-page-layout" &&
            "id" in message &&
            message.id === navigation.current
          ) {
            const id = navigation.current;
            if ("empty" in message && message.empty === true) {
              clearTimeout(paintLimit.current);
              paintLimit.current = setTimeout(() => {
                if (props.onLoadError) props.onLoadError("empty");
                else reveal(id);
              }, EMPTY_LIMIT_MS);
              return;
            }
            const tag = findNodeHandle(container.current);
            if (tag != null)
              void pagePaint.pageReady(tag, id).then(
                (ready) => {
                  if (ready) reveal(id);
                },
                () => reveal(id),
              );
            return;
          }
          const image = imagePreviewSource(message);
          if (image !== null) {
            setPreview(image);
            return;
          }
          const selection = readHtmlRenderSelection(message);
          if (selection !== undefined) setSelected(selection?.text ?? "");
          if (selection && props.nested) {
            container.current?.measureInWindow((_x, top, _width, height) =>
              setCiteTop(
                htmlRenderCiteTop({
                  selection,
                  frame: { top, height },
                  screen: { top: 0, height: Dimensions.get("window").height },
                }),
              ),
            );
          }
          const next = props.nested ? readOverflowMessage(message) : null;
          if (next !== null) setOverflow(next);
        }}
      />
      <FilePreviewModal source={preview} onRequestClose={() => setPreview(null)} />
      {props.onCite && selected ? (
        <PressScale
          accessibilityRole="button"
          className="absolute right-3"
          contentClassName="min-h-10 justify-center rounded-full bg-raised px-4 shadow-lg shadow-adaptive-black-a10-a20"
          style={{
            top: props.nested ? citeTop : barOverlap + 8,
            minHeight: HTML_RENDER_CITE_HEIGHT,
          }}
          onPress={() => {
            if (selected.length > ASSISTANT_CITATION_MAX_TEXT_LENGTH) {
              Dialog.alert(
                gt`Quote is too long`,
                gt`Select up to ${{ max: ASSISTANT_CITATION_MAX_TEXT_LENGTH.toLocaleString(locale) }} characters to cite.`,
              );
              return;
            }
            if (props.onCite?.(selected)) setSelected("");
          }}
        >
          <Text className="text-foreground">{gt({
            context: "verb, quote selected text",
          })`Cite`}</Text>
        </PressScale>
      ) : null}
      {pending ? (
        <PageLoading />
      ) : loaded ? null : (
        <View pointerEvents="none" className="absolute inset-0 items-center justify-center">
          <AppActivityIndicator />
        </View>
      )}
    </View>
  );
}

/** Mounted only for a page that failed: a thread can show many that need not follow the connection. */
function NewSessionListener(props: {
  readonly environmentId: EnvironmentId;
  readonly onSession: () => void;
}) {
  useNewSession(props.environmentId, props.onSession);
  return null;
}

export function ThreadHtmlRender(props: {
  readonly onCite?: ((text: string) => boolean) | undefined;
  readonly citeItemId: string | undefined;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly render: HtmlRenderReference;
  readonly frameWidth: number;
  readonly iconColor: ColorValue;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const { attachmentId, title } = props.render;
  const { enhanced, setEnhanced } = useHtmlRenderAppearance(attachmentId);
  const height = htmlRenderFrameHeight(props.render, props.frameWidth);
  const fileName = htmlRenderFileName(title);
  const resource = {
    _tag: "attachment" as const,
    attachmentId,
    fileName,
    mimeType: "text/html",
    disposition: "inline" as const,
  };
  const asset = useAssetUrlState(props.environmentId, resource);
  const refresh = () => refreshAssetUrl(props.environmentId, resource).catch(() => null);
  // Signed URLs are re-minted periodically; following them would reload the page.
  const [uri, setUri] = useState<string | null>(null);
  if (uri === null && asset._tag === "Success") setUri(asset.url);
  const [failure, setFailure] = useState<PageFailure | null>(null);
  const [attempt, setAttempt] = useState(0);
  const retried = useRef(false);
  const handleLoadError = (cause: PageFailure) => {
    // Only expired credentials can be fixed by refreshing a signed URL.
    if (retried.current || cause !== "access") {
      setFailure(cause);
      return;
    }
    retried.current = true;
    void refresh().then((next) => {
      setFailure(next === null ? cause : null);
      if (next === null) return;
      if (next !== uri) setUri(next);
      else setAttempt((value) => value + 1);
    });
  };
  const reload = () => {
    retried.current = false;
    setFailure(null);
    if (uri === null) void refresh().then((next) => next !== null && setUri(next));
  };

  if (failure !== null || (uri === null && asset._tag === "Failure")) {
    const reason =
      failure === "connection"
        ? gt`Connection lost while loading the page.`
        : failure === "missing"
          ? gt`This page is no longer available.`
          : failure === "empty"
            ? gt`This page did not show anything.`
            : failure !== null
              ? gt`Page unavailable`
              : asset._tag === "Failure" && asset.reason === "disconnected"
                ? gt`Disconnected`
                : asset._tag === "Failure" && asset.reason === "missing-file-access"
                  ? gt`This connection cannot read host files. Pair again with a new link to view it.`
                  : gt`Could not load the page file.`;
    return (
      <View
        style={{ minHeight: 96, marginBottom: ROW_BOTTOM_MARGIN }}
        className="flex-row items-center gap-3 py-3"
      >
        {failure !== null ? (
          <NewSessionListener environmentId={props.environmentId} onSession={reload} />
        ) : null}
        <Text className="flex-1 text-sm text-foreground-muted">{reason}</Text>
        <View>
          <Button label={gt`Try again`} tone="secondary" onPress={reload} />
        </View>
      </View>
    );
  }

  return (
    <View style={{ marginBottom: ROW_BOTTOM_MARGIN }}>
      <View
        style={{ height: ACTION_ROW_HEIGHT }}
        className="flex-row items-start justify-end gap-2"
      >
        {uri !== null ? (
          <PressScale
            accessibilityRole="switch"
            accessibilityLabel={gt`Enhanced layout`}
            accessibilityState={{ checked: enhanced }}
            hitSlop={8}
            contentClassName={`h-10 w-10 items-center justify-center rounded-full ${
              enhanced ? "bg-primary/10" : "bg-subtle"
            }`}
            onPress={() => setEnhanced(!enhanced)}
          >
            <SymbolView
              name="textformat.size"
              size={16}
              tintColor={props.iconColor}
              type="monochrome"
            />
          </PressScale>
        ) : null}
        {uri !== null ? (
          <PressScale
            accessibilityRole="button"
            accessibilityLabel={gt`Open ${{ title }}`}
            hitSlop={8}
            contentClassName="h-10 w-10 items-center justify-center rounded-full bg-subtle"
            onPress={() =>
              navigation.navigate("ThreadAttachment", {
                environmentId: String(props.environmentId),
                threadId: String(props.threadId),
                attachmentId,
                name: fileName,
                mimeType: "text/html",
                sizeBytes: "0",
                htmlRender: "1",
                ...(props.citeItemId ? { citeItemId: props.citeItemId } : {}),
                htmlAppearance: enhanced ? "1" : "0",
              })
            }
          >
            <SymbolView
              name="arrow.up.left.and.arrow.down.right"
              size={16}
              tintColor={props.iconColor}
              type="monochrome"
            />
          </PressScale>
        ) : null}
      </View>
      <View style={{ height }}>
        {uri !== null ? (
          <HtmlRenderWebView
            key={`${uri}:${attempt}`}
            uri={uri}
            title={title}
            onCite={props.onCite}
            enhanced={enhanced}
            setEnhanced={setEnhanced}
            nested
            onLoadError={handleLoadError}
          />
        ) : pagePaint ? (
          <View nativeID="thread-page-pending" className="flex-1">
            <PageLoading />
          </View>
        ) : (
          <View className="flex-1 items-center justify-center">
            <AppActivityIndicator />
          </View>
        )}
      </View>
    </View>
  );
}
