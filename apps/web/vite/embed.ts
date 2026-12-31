// oxlint-disable effecttsgo/node-builtin-import -- A Vite plugin reads the images it emits while the build runs.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

import postcss, { type AtRule, type Rule } from "postcss";
import type { Plugin } from "vite-plus";

const require = NodeModule.createRequire(import.meta.url);

/** What is used of postcss-selector-parser, whose own types are a circle the compiler gives up on. */
interface SelectorNode {
  readonly type: string;
  readonly value?: string;
  readonly parent?: SelectorNode;
  readonly nodes: readonly SelectorNode[];
  readonly spaces: { before: string };
  readonly walk: (visit: (node: SelectorNode) => void) => void;
  readonly insertBefore: (before: SelectorNode, node: SelectorNode) => void;
  readonly replaceWith: (node: SelectorNode) => void;
}
interface SelectorParser {
  (transform?: (selectors: { each: (visit: (selector: SelectorNode) => void) => void }) => void): {
    readonly processSync: (selector: string) => string;
    readonly astSync: (selector: string) => { readonly first: SelectorNode };
  };
  readonly className: (options: { readonly value: string }) => SelectorNode;
  readonly universal: () => SelectorNode;
}
const selectorParser: SelectorParser = require("postcss-selector-parser");

/** The class of every element the app draws in when another page shows it. See src/embed/host.ts. */
const SCOPE = "t3-embed";

// The page that shows the app keeps its own <html> and <body>. What the app writes to or reads from
// its document root goes to the embed root instead. Comparisons stay: they ask what has focus.
const ROOT = "globalThis.__T3_EMBED__.root";
const ROOT_READS: ReadonlyArray<readonly [RegExp, string]> = [
  [/(?<![.\w]|[=!]==?\s*)document\.documentElement\b(?!\.tagName|\.firstElementChild)/g, ROOT],
  [
    /\bconst \{ documentElement, body \} = document;/g,
    `const documentElement = ${ROOT}, body = ${ROOT};`,
  ],
  [/(?<![.\w])document\.body(?=\.(?:append|appendChild|style)\b)/g, ROOT],
  [/(?<=getComputedStyle\()document\.body(?=\))/g, ROOT],
  // The same for a document a module was handed, which may be a pop-out window's. Sizes stay.
  [
    /(?<![=!]==?\s*)\b(doc|view\.document|(?:[\w$]+\.)*ownerDocument)\.documentElement\b(?!\.client|\)\.fontSize)/g,
    "globalThis.__T3_EMBED__.rootOf($1)",
  ],
  [
    /\b(doc|(?:[\w$]+\.)*ownerDocument)\.body(?=\.(?:append|(?:has|remove|toggle)Attribute)\()/g,
    "globalThis.__T3_EMBED__.rootOf($1)",
  ],
  // The fallback of a portal target, and the target of a drag ghost.
  [/(?<=(?:\?\?|,)\s*)document\.body(?=,?\s*\))/g, "globalThis.__T3_EMBED__.popups"],
];

// The app listens on the window and the document, where the page's keys go too. Every listener for a
// key or a paste goes through the embed, which passes on what is meant for the app.
const KEY_TYPES = `(?=["'](?:keydown|keypress|paste|copy|cut|beforeinput)["'])`;
const KEY_LISTENER = new RegExp(
  String.raw`(?<![.\w$])([\w$]+(?:\??\.[\w$]+)*)\??\.(add|remove)EventListener\(\s*${KEY_TYPES}`,
  "g",
);
const MISSED_KEY_LISTENER = new RegExp(String.raw`EventListener\(\s*${KEY_TYPES}`);

// The app names its public images by their place on its own site.
const PUBLIC_IMAGE = /\bsrc="(\/mascot\/[^"]+)"/g;

/** Points the app's document root and public images at the embed, in the app's own modules. */
export function embedRootPlugin(webRoot: string): Plugin {
  const sourceRoot = `${webRoot}/src/`;
  return {
    name: "t3code:embed-root",
    enforce: "pre",
    transform(code, id) {
      if (!id.startsWith(sourceRoot) || id.includes("/src/embed/")) return;
      let next = code.replace(PUBLIC_IMAGE, (_, path: string) => {
        const reference = this.emitFile({
          type: "asset",
          name: NodePath.basename(path),
          source: NodeFS.readFileSync(`${webRoot}/public${path}`),
        });
        return `src={import.meta.ROLLUP_FILE_URL_${reference}}`;
      });
      for (const [pattern, replacement] of ROOT_READS) next = next.replace(pattern, replacement);
      next = next.replace(
        KEY_LISTENER,
        (_, target: string, action: string) =>
          `globalThis.__T3_EMBED__.${action === "add" ? "listen" : "unlisten"}(${target}, `,
      );
      if (MISSED_KEY_LISTENER.test(next)) {
        this.error(
          `${id} hears keys in a way vite/embed.ts does not know, so it would take the page's.`,
        );
      }
      return next === code ? undefined : { code: next, map: null };
    },
  };
}

const DOCUMENT_TAGS = new Set(["html", "body"]);
// Classes the app puts on its document root.
const ROOT_CLASSES = new Set(["dark", "wco", "no-transitions"]);

const isScope = (node: SelectorNode) => node.type === "class" && node.value === SCOPE;
const firstCompound = (selector: SelectorNode) => {
  const end = selector.nodes.findIndex((node) => node.type === "combinator");
  return end === -1 ? selector.nodes : selector.nodes.slice(0, end);
};

/** Puts a selector under the scope, unless it starts there. */
function scopeStart(selector: SelectorNode): void {
  const start = firstCompound(selector);
  const [first] = start;
  if (!first || start.some(isScope)) return;
  // `:is(html.dark, .note) p` starts at the root in one branch and not in the other.
  const choice = start.find(
    (node) =>
      node.type === "pseudo" &&
      /^:(?:is|where)$/.test(node.value ?? "") &&
      node.nodes.some((branch) => firstCompound(branch).some(isScope)),
  );
  if (choice !== undefined) return choice.nodes.forEach(scopeStart);
  first.spaces.before = "";
  // Zero specificity, so the app's own rules keep the order they had.
  for (const node of selectorParser().astSync(`:where(.${SCOPE}) x`).first.nodes.slice(0, 2)) {
    selector.insertBefore(first, node);
  }
}

const scopeSelector = selectorParser((selectors) => {
  selectors.each((selector) => {
    selector.walk((node) => {
      if (node.type === "class" && ROOT_CLASSES.has(node.value ?? "")) {
        node.parent?.insertBefore(node, selectorParser.className({ value: SCOPE }));
        return;
      }
      const isRoot =
        (node.type === "pseudo" && (node.value === ":root" || node.value === ":host")) ||
        (node.type === "tag" && DOCUMENT_TAGS.has(node.value ?? ""));
      if (isRoot) node.replaceWith(selectorParser.className({ value: SCOPE }));
    });
    // The app's own container is everything under the root, so it adds nothing to a rule that starts there.
    const fromRoot = firstCompound(selector).some(isScope);
    selector.walk((node) => {
      if (node.type !== "id" || node.value !== "root") return;
      node.replaceWith(
        fromRoot ? selectorParser.universal() : selectorParser.className({ value: SCOPE }),
      );
    });
    scopeStart(selector);
  });
});

const isKeyframes = (rule: Rule) =>
  rule.parent?.type === "atrule" && /keyframes$/i.test((rule.parent as AtRule).name);
const isNested = (rule: Rule) => {
  for (let parent = rule.parent; parent; parent = parent.parent as typeof parent) {
    if (parent.type === "rule") return true;
  }
  return false;
};

/** Keeps the app's styles on the app's elements, in layers of its own above the page's. */
function scopeEmbedCss(css: string): string {
  const root = postcss.parse(css);
  root.walkRules((rule) => {
    if (!isKeyframes(rule) && !isNested(rule))
      rule.selector = scopeSelector.processSync(rule.selector);
  });
  // The page brings the interface font. A second face of the same name would replace the page's.
  root.walkAtRules("font-face", (rule) => {
    rule.walkDecls("font-family", ({ value }) => {
      if (/^["']?Inter["']?$/.test(value)) rule.remove();
    });
  });
  root.walkAtRules("layer", (rule) => {
    rule.params = rule.params
      .split(",")
      .map((name) => `${SCOPE}-${name.trim()}`)
      .join(", ");
  });
  return root.toString();
}

/** One stylesheet, `embed.css`, that the entry loads itself, and the license that travels with a copy. */
export function embedFilesPlugin(repoRoot: string): Plugin {
  return {
    name: "t3code:embed-files",
    apply: "build",
    enforce: "post",
    generateBundle: {
      order: "post",
      handler(_options, bundle) {
        this.emitFile({
          type: "asset",
          fileName: "LICENSE",
          source: NodeFS.readFileSync(`${repoRoot}/LICENSE`),
        });
        for (const file of Object.values(bundle)) {
          if (file.type !== "asset" || !file.fileName.endsWith(".css")) continue;
          const source =
            typeof file.source === "string" ? file.source : new TextDecoder().decode(file.source);
          file.source = scopeEmbedCss(source);
        }
      },
    },
  };
}
