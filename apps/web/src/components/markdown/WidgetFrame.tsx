import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { widgetCss } from "@stream-mdx/widget-theme";
import { widgetRecipeCss } from "@stream-mdx/widget-theme/react";
import { useHtmlRenderTheme } from "../../hooks/useHtmlRenderTheme";
import { observeResize } from "~/lib/observeResize";

const InWidget = createContext(false);
const widgetDocument = `<!doctype html><meta charset="utf-8"><style>${widgetCss}${widgetRecipeCss}body{display:flow-root;padding:8px}</style>`;

type WidgetFrameProps = { title: string; children: ReactNode };

// Only the outermost registered component needs an isolated stylesheet. The
// document is constant: neither the message nor any of its props enter srcdoc.
export function WidgetFrame(props: WidgetFrameProps) {
  return useContext(InWidget) ? <>{props.children}</> : <WidgetDocument {...props} />;
}

// Out here so React Compiler keeps the component: it skips one that writes to a value from state.
function paintTheme(body: HTMLElement, theme: ReturnType<typeof useHtmlRenderTheme>) {
  const { style } = body.ownerDocument.documentElement;
  style.colorScheme = theme.appearance;
  for (const [key, value] of Object.entries(theme.variables)) style.setProperty(key, value);
}

function WidgetDocument({ title, children }: WidgetFrameProps) {
  const theme = useHtmlRenderTheme();
  const frame = useRef<HTMLIFrameElement>(null);
  const [body, setBody] = useState<HTMLElement | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps the iframe document's color scheme and CSS variables aligned with the app theme.
  useLayoutEffect(() => {
    if (body) paintTheme(body, theme);
  }, [body, theme]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps the iframe's fixed-height element in sync with its measured document body.
  useLayoutEffect(() => {
    if (!body) return;
    return observeResize(body, () => {
      const height = String(Math.ceil(body.getBoundingClientRect().height));
      if (frame.current && frame.current.height !== height) frame.current.height = height;
    });
  }, [body]);
  return (
    <>
      <iframe
        title={title}
        ref={frame}
        sandbox="allow-same-origin"
        // The browser paints an empty document white until its own theme is in.
        className="block w-full border-0 transition-opacity duration-(--motion-arrive) ease-appear data-[ready=false]:opacity-0"
        data-ready={body !== null}
        srcDoc={widgetDocument}
        onLoad={(event) => setBody(event.currentTarget.contentDocument?.body ?? null)}
      />
      {body && createPortal(<InWidget.Provider value>{children}</InWidget.Provider>, body)}
    </>
  );
}
