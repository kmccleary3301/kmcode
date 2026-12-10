import {
  htmlRenderThemeFragment,
  htmlRenderThemeMessage,
  htmlRenderResult,
  readHtmlRenderContentHeight,
  readHtmlRenderLinkRequest,
} from "@t3tools/shared/htmlRender";
import { Suspense, lazy, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useOwnerWindow } from "~/lib/ownerWindow";

import { useHtmlRenderTheme } from "~/hooks/useHtmlRenderTheme";
import { cn } from "~/lib/utils";

import { FileSurfaceLoading } from "./fileSurfaceChrome";

const PdfDocumentViewer = lazy(() => import("./PdfDocumentViewer"));

export const isPdfPreviewFile = (path: string): boolean =>
  /\.pdf$/i.test(path.split(/[?#]/, 1)[0] ?? "");

/**
 * Renders an HTML or PDF document from its URL. HTML runs in a sandboxed frame
 * with an opaque origin, so a page cannot reach the app's session or storage.
 * PDFs render in the themed PDF.js viewer with dark-ink support, selectable
 * text, search, outline/thumbnails, and live recompile preservation.
 * An agent's HTML render also wears the app theme.
 */
export function BrowserDocumentFrame(props: {
  readonly src: string;
  readonly title: string;
  readonly pdf: boolean;
  readonly htmlRender?: boolean;
}) {
  const className = "min-h-0 flex-1 border-0 bg-white";
  return props.pdf ? (
    <Suspense fallback={<FileSurfaceLoading />}>
      <PdfDocumentViewer src={props.src} title={props.title} />
    </Suspense>
  ) : props.htmlRender ? (
    <HtmlRenderDocument
      key={props.src}
      src={props.src}
      title={props.title}
      className="min-h-0 flex-1"
    />
  ) : (
    <iframe
      key={props.src}
      src={props.src}
      title={props.title}
      className={className}
      sandbox="allow-scripts allow-forms allow-popups"
    />
  );
}

/**
 * A sandboxed agent HTML render in the app theme. The page reads the theme from
 * its URL fragment before first paint, then follows changes posted to its
 * bootstrap. The first URL is kept for the frame's lifetime: signed asset URLs
 * re-mint while it stays mounted, and a new src would reload the page.
 */
export function HtmlRenderDocument(props: {
  readonly src: string;
  readonly title: string;
  readonly className?: string;
  /** Receives the page's content height whenever it changes, so an inline frame can fit it. */
  readonly onContentHeight?: (height: number) => void;
}) {
  const ownerWindow = useOwnerWindow();
  const theme = useHtmlRenderTheme();
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [src] = useState(() => `${props.src.split("#", 1)[0]}${htmlRenderThemeFragment(theme)}`);
  const [loaded, setLoaded] = useState(false);
  const postTheme = () => {
    frameRef.current?.contentWindow?.postMessage(htmlRenderThemeMessage(theme), "*");
  };
  useEffect(postTheme, [theme]);
  // The page cannot open windows itself (an inline page runs unopened, and
  // desktop sends any window to the browser). It asks the client, which opens
  // the link only while this frame has focus and the reader has just used the
  // app. A page can take focus by script, so this stops opens on load, not a
  // page that waits for the reader's next click or key.
  useEffect(() => {
    const openLink = (event: MessageEvent) => {
      const frame = frameRef.current;
      const request = readHtmlRenderLinkRequest(event.data);
      const view = frame?.ownerDocument.defaultView ?? ownerWindow;
      if (
        request === undefined ||
        frame === null ||
        view === null ||
        event.source !== frame.contentWindow ||
        frame.ownerDocument.activeElement !== frame ||
        view.navigator.userActivation?.isActive === false
      ) {
        return;
      }
      view.open(request.url, "_blank", "noopener,noreferrer");
      frame.contentWindow?.postMessage(htmlRenderResult(request.id), "*");
    };
    const frame = frameRef.current;
    const view = frame?.ownerDocument.defaultView ?? ownerWindow;
    if (!view) return;
    view.addEventListener("message", openLink);
    return () => view.removeEventListener("message", openLink);
  }, [ownerWindow]);
  const { onContentHeight } = props;
  // A page posts its height once per change, so listen from the commit that
  // inserts the frame; a passive effect could run after a fast page's first post.
  useLayoutEffect(() => {
    if (onContentHeight === undefined) return;
    const frame = frameRef.current;
    const view = frame?.ownerDocument.defaultView ?? ownerWindow;
    if (!view) return;
    const resize = (event: MessageEvent) => {
      const height = readHtmlRenderContentHeight(event.data);
      if (height !== undefined && event.source === frameRef.current?.contentWindow) {
        onContentHeight(height);
      }
    };
    view.addEventListener("message", resize);
    return () => view.removeEventListener("message", resize);
  }, [onContentHeight, ownerWindow]);
  return (
    <iframe
      ref={frameRef}
      src={src}
      title={props.title}
      // Never allow-same-origin: the opaque origin keeps the page out of the app's session.
      sandbox="allow-scripts allow-forms"
      allow="fullscreen"
      loading="lazy"
      onLoad={() => {
        setLoaded(true);
        // Covers a theme change that landed while the page was loading.
        postTheme();
      }}
      // A frame whose color scheme differs from its document's paints an opaque
      // canvas, so the blank document a frame starts with would flash white in
      // dark mode. Once the page is in, its prefers-color-scheme follows the app.
      className={cn("border-0 scheme-light", props.className)}
      style={loaded ? { colorScheme: theme.appearance } : undefined}
    />
  );
}
