import type { EmbedHost } from "./host";
import type { EmbeddedApp, EmbedOptions } from "./start";

export type { EmbeddedApp, EmbedOptions, EmbedTheme } from "./start";
export type { EmbedSettingsIndex, EmbedSettingsLink } from "./settings";

const ROOT_CLASS = "t3-embed";

function element(className: string, parent?: HTMLElement): HTMLElement {
  const node = document.createElement("div");
  node.className = className;
  parent?.append(node);
  return node;
}

/** Keeps the root's theme attributes on the elements the page places elsewhere. */
function mirrorRoot(root: HTMLElement, slots: readonly HTMLElement[]): void {
  const sync = () => {
    for (const slot of slots) {
      for (const name of slot.getAttributeNames()) {
        if (name !== "data-t3-embed-slot" && !root.hasAttribute(name)) slot.removeAttribute(name);
      }
      for (const { name, value } of root.attributes) {
        if (name !== "data-t3-embed-root") slot.setAttribute(name, value);
      }
    }
  };
  sync();
  new MutationObserver(sync).observe(root, { attributes: true });
}

function loadStyles(): Promise<void> {
  return new Promise((resolve, reject) => {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    // Written as text: Vite resolves a `new URL` beside the source, not beside the built entry.
    link.href = import.meta.url.replace(/[^/]*$/, "embed.css");
    link.addEventListener("load", () => resolve(), { once: true });
    link.addEventListener("error", () => reject(new Error("The app's styles did not load.")), {
      once: true,
    });
    document.head.append(link);
  });
}

let mounted: Promise<EmbeddedApp> | undefined;

/** Starts the app inside the page. A page has one app, so a second call returns the first. */
export function mount(options: EmbedOptions): Promise<EmbeddedApp> {
  mounted ??= start(options);
  return mounted;
}

async function start(options: EmbedOptions): Promise<EmbeddedApp> {
  const root = element(ROOT_CLASS);
  root.setAttribute("data-t3-embed-root", "");
  const host: EmbedHost = {
    root,
    popups: element("t3-embed-popups", root),
    sidebar: options.sidebar,
    main: options.main,
    settings: options.settings,
  };
  options.sidebar.setAttribute("data-t3-embed-slot", "sidebar");
  options.main.setAttribute("data-t3-embed-slot", "main");
  options.settings.setAttribute("data-t3-embed-slot", "settings");
  globalThis.__T3_EMBED__ = host;
  mirrorRoot(root, [options.sidebar, options.main, options.settings]);
  document.body.append(root);
  const [app] = await Promise.all([import("./start"), loadStyles()]);
  return app.startEmbeddedApp(host, options);
}
