import { createEmbedHost } from "./host";
import type { EmbeddedApp, EmbedOptions } from "./start";

export type { EmbeddedApp, EmbedOptions, EmbedTheme } from "./start";
export type { EmbedPage } from "./page";
export type { EmbedSettingsIndex, EmbedSettingsLink } from "./settings";

const ROOT_CLASS = "t3-embed";

function element(className: string, parent?: HTMLElement): HTMLElement {
  const node = document.createElement("div");
  node.className = className;
  parent?.append(node);
  return node;
}

/** Keeps the root's theme on the elements the page places elsewhere, beside what the page gave them. */
function mirrorRoot(root: HTMLElement, slots: readonly HTMLElement[]): MutationObserver {
  let names = new Set<string>();
  let classes: readonly string[] = [];
  const sync = () => {
    const nextNames = new Set(root.getAttributeNames());
    nextNames.delete("class");
    nextNames.delete("data-t3-embed-root");
    const nextClasses = [...root.classList];
    for (const slot of slots) {
      for (const name of names) if (!nextNames.has(name)) slot.removeAttribute(name);
      for (const name of nextNames) slot.setAttribute(name, root.getAttribute(name) ?? "");
      slot.classList.remove(...classes.filter((name) => !nextClasses.includes(name)));
      slot.classList.add(...nextClasses);
    }
    names = nextNames;
    classes = nextClasses;
  };
  sync();
  const observer = new MutationObserver(sync);
  observer.observe(root, { attributes: true });
  return observer;
}

function loadStyles(link: HTMLLinkElement): Promise<void> {
  return new Promise((resolve, reject) => {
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

/**
 * Starts the app inside the page. A page has one app, so a second call returns the first. A start
 * that failed to load leaves nothing behind, and the next call tries again.
 */
export function mount(options: EmbedOptions): Promise<EmbeddedApp> {
  mounted ??= start(options).catch((error: unknown) => {
    mounted = undefined;
    throw error;
  });
  return mounted;
}

async function start(options: EmbedOptions): Promise<EmbeddedApp> {
  const root = element(ROOT_CLASS);
  root.setAttribute("data-t3-embed-root", "");
  const { sidebar, main, settings } = options;
  const host = createEmbedHost({
    root,
    popups: element("t3-embed-popups", root),
    sidebar,
    main,
    settings,
  });
  sidebar.setAttribute("data-t3-embed-slot", "sidebar");
  main.setAttribute("data-t3-embed-slot", "main");
  settings.setAttribute("data-t3-embed-slot", "settings");
  globalThis.__T3_EMBED__ = host;
  const mirror = mirrorRoot(root, [sidebar, main, settings]);
  const styles = document.createElement("link");
  document.body.append(root);
  try {
    const [app] = await Promise.all([import("./start"), loadStyles(styles)]);
    return await app.startEmbeddedApp(host, options);
  } catch (error) {
    host.dispose();
    mirror.disconnect();
    root.remove();
    styles.remove();
    globalThis.__T3_EMBED__ = undefined;
    throw error;
  }
}
