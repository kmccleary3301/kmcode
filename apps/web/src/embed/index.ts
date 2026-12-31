import { createEmbedHost, type EmbedHost } from "./host";
import type { EmbeddedApp, EmbedOptions } from "./start";
import type { EmbeddedTranscript, TranscriptOptions } from "./transcript";

export type { EmbedPage } from "./page";
export type { EmbedSettingsIndex, EmbedSettingsLink } from "./settings";
export type { EmbeddedApp, EmbedOptions } from "./start";
export type { EmbedTheme } from "./theme";
export type { EmbeddedTranscript, TranscriptOptions } from "./transcript";
export type { TranscriptStep, TranscriptTurn } from "./transcriptItems";

const ROOT_CLASS = "t3-embed";

function element(className: string, parent?: HTMLElement): HTMLElement {
  const node = document.createElement("div");
  node.className = className;
  parent?.append(node);
  return node;
}

/** Keeps the root's theme on the elements the page places elsewhere, beside what the page gave them. */
function mirrorRoot(root: HTMLElement) {
  const slots = new Set<HTMLElement>();
  let names = new Set<string>();
  let classes: readonly string[] = [];
  const read = () => {
    const nextNames = new Set(root.getAttributeNames());
    nextNames.delete("class");
    nextNames.delete("data-t3-embed-root");
    return { nextNames, nextClasses: [...root.classList] };
  };
  const dress = (slot: HTMLElement) => {
    const { nextNames, nextClasses } = read();
    for (const name of names) if (!nextNames.has(name)) slot.removeAttribute(name);
    for (const name of nextNames) slot.setAttribute(name, root.getAttribute(name) ?? "");
    slot.classList.remove(...classes.filter((name) => !nextClasses.includes(name)));
    slot.classList.add(...nextClasses);
  };
  const observer = new MutationObserver(() => {
    slots.forEach(dress);
    const { nextNames, nextClasses } = read();
    names = nextNames;
    classes = nextClasses;
  });
  observer.observe(root, { attributes: true });
  return {
    add: (slot: HTMLElement) => {
      dress(slot);
      slots.add(slot);
    },
    remove: (slot: HTMLElement) => slots.delete(slot),
    disconnect: () => observer.disconnect(),
  };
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

interface OpenPage {
  readonly host: EmbedHost;
  readonly mirror: ReturnType<typeof mirrorRoot>;
  readonly styled: Promise<void>;
  readonly close: () => void;
  /** The app and the transcripts that use it. */
  users: number;
}

let openPage: OpenPage | undefined;

/** The root, the popups and the styles that the app and every transcript on the page share. */
function sharedPage(): OpenPage {
  if (openPage) return openPage;
  const root = element(ROOT_CLASS);
  root.setAttribute("data-t3-embed-root", "");
  const host = createEmbedHost(root, element("t3-embed-popups", root));
  const mirror = mirrorRoot(root);
  const link = document.createElement("link");
  globalThis.__T3_EMBED__ = host;
  document.body.append(root);
  openPage = {
    host,
    mirror,
    styled: loadStyles(link),
    users: 0,
    close: () => {
      host.dispose();
      mirror.disconnect();
      root.remove();
      link.remove();
      globalThis.__T3_EMBED__ = undefined;
      openPage = undefined;
    },
  };
  return openPage;
}

/** Runs one of the page's users. One that fails leaves nothing behind, and the next call tries again. */
async function withPage<T>(
  slots: Readonly<Record<string, HTMLElement>>,
  load: (page: OpenPage) => Promise<T>,
): Promise<T> {
  const page = sharedPage();
  page.users += 1;
  for (const [name, slot] of Object.entries(slots)) {
    slot.setAttribute("data-t3-embed-slot", name);
    page.mirror.add(slot);
  }
  try {
    const [result] = await Promise.all([load(page), page.styled]);
    return result;
  } catch (error) {
    for (const slot of Object.values(slots)) page.mirror.remove(slot);
    page.users -= 1;
    if (page.users === 0) page.close();
    throw error;
  }
}

let mounted: Promise<EmbeddedApp> | undefined;

/** Starts the app inside the page. A page has one app, so a second call returns the first. */
export function mount(options: EmbedOptions): Promise<EmbeddedApp> {
  const { sidebar, main, settings } = options;
  mounted ??= withPage({ sidebar, main, settings }, async ({ host, styled }) => {
    const [app] = await Promise.all([import("./start"), styled]);
    const leave = host.settle({ sidebar, main, settings });
    try {
      return await app.startEmbeddedApp(host, options);
    } catch (error) {
      leave();
      throw error;
    }
  }).catch((error: unknown) => {
    mounted = undefined;
    throw error;
  });
  return mounted;
}

/**
 * Shows a recorded agent in the app's own timeline, in an element of the page. It needs no server
 * and no session, and a page can show several.
 */
export async function mountTranscript(options: TranscriptOptions): Promise<EmbeddedTranscript> {
  const page = sharedPage();
  const transcript = await withPage({ transcript: options.element }, async ({ styled }) => {
    const [{ startTranscript }] = await Promise.all([import("./transcript"), styled]);
    return startTranscript(options);
  });
  return {
    ...transcript,
    dispose: () => {
      transcript.dispose();
      page.mirror.remove(options.element);
    },
  };
}
