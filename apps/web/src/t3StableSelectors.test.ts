// oxlint-disable effecttsgo/node-builtin-import -- inspect authored renderer files on disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { describe, expect, it } from "vite-plus/test";

import {
  PREVIEW_ANNOTATION_THEME_CHANNEL,
  PREVIEW_ANNOTATION_THEME_OWNER,
} from "./browser/annotationTheme";
import { CLERK_PORTAL_RENDERER_OWNER } from "./components/clerk/clerkAppearance";
import { WEB_RENDERER_OWNERSHIP } from "./lib/webRendererOwnership";
import {
  T3_FORCED_COLORS_SURFACES,
  T3_PARTS,
  T3_ROOT_HOOK,
  T3_SELECTOR_CONTRACT_VERSION,
  T3_STATE_COVERAGE,
  T3_SURFACES,
  T3_VISIBLE_STATE_SEMANTICS,
} from "./t3StableSelectors";

const sourceDirectory = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const authoredFiles = NodeFS.readdirSync(sourceDirectory, { recursive: true })
  .map(String)
  .filter((file) => /\.(?:css|tsx?)$/u.test(file) && !/\.(?:test|gen)\.tsx?$/u.test(file))
  .map(
    (file) =>
      [
        file.split(NodePath.sep).join("/"),
        NodeFS.readFileSync(NodePath.join(sourceDirectory, file), "utf8"),
      ] as const,
  );
const sources = new Map(authoredFiles);
const coreStylesheet = sources.get("index.css");

// A CSS rule or a querySelector must not count as an element providing a hook.
const surfaces = new Set<string>();
const parts = new Set<string>();
const dynamicHooks: string[] = [];
for (const [file, source] of authoredFiles) {
  if (!file.endsWith(".tsx")) continue;
  for (const [, kind, value] of source.matchAll(
    /(?:\sdata-t3-(surface|part)=)["']([\w-]+)["']/gu,
  )) {
    (kind === "surface" ? surfaces : parts).add(value!);
  }
  for (const [, kind, value] of source.matchAll(
    /["']data-t3-(surface|part)["']:\s*["']([\w-]+)["']/gu,
  )) {
    (kind === "surface" ? surfaces : parts).add(value!);
  }
  for (const [, kind, expression] of source.matchAll(/data-t3-(surface|part)=\{([^}]+)\}/gu)) {
    const optional = /^\w+\s*\?\s*["']([\w-]+)["']\s*:\s*undefined$/u.exec(expression!);
    if (optional) (kind === "surface" ? surfaces : parts).add(optional[1]!);
    else dynamicHooks.push(`${file}: ${expression}`);
  }
}

type StaticAuditRule = {
  readonly name: string;
  readonly pattern: RegExp;
};

type StaticAuditAllowance = {
  readonly file: string;
  readonly rule: string;
  readonly match: string;
  readonly reason: string;
};

const staticAuditRules: readonly StaticAuditRule[] = [
  {
    name: "inline appearance property",
    pattern:
      /style=\{\{[^}]*\b(?:color|backgroundColor|borderColor|fontFamily)\s*:\s*["'`](?:#|rgb|hsl|[A-Za-z])/u,
  },
  { name: "Clerk appearance branch", pattern: /\bappearance=\{\{/u },
  { name: "renderer unsafe CSS escape", pattern: /\bunsafeCSS(?:Extra)?\s*:/u },
  {
    name: "raw authored CSS color",
    pattern:
      /^\s*(?:color|background(?:-color)?|border(?:-color)?|outline-color|accent-color)\s*:\s*(?:#|rgb\(|rgba\(|hsl\(|hsla\(|white\b|black\b)/u,
  },
  {
    name: "arbitrary Tailwind raw appearance",
    pattern:
      /(?:^|[\s"'`])(?:(?:[a-z][\w-]*\[[^\]]+\](?:\/[\w-]+)?|[a-z][\w-]*|\[[^\]]+\]):)*(?:(?:text|bg|from|via|to|border|outline|decoration|accent|caret|ring|shadow)-\[(?:#[\da-f]{3,8}\b|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^\]]*\)|(?:transparent|current|inherit|white|black|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)(?:-\d{2,3})?\b)[^\]]*\]|font-\[(?!(?:var\(|theme\(|--))[^\]]+\]|\[(?:(?:color|background(?:-color)?|border(?:-color)?|outline-color|accent-color|font(?:-family)?)\s*:\s*(?:#[\da-f]{3,8}\b|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^\]]*\)|(?:transparent|current|inherit|white|black|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)(?:-\d{2,3})?\b)[^\]]*)\]:)/iu,
  },
];

const staticAuditAllowances: readonly StaticAuditAllowance[] = [
  {
    file: "components/usage/UsageLimitsPooled.tsx",
    rule: "inline appearance property",
    match: "backgroundColor: `oklch(0.85 0.08 ${hue})`",
    reason: "account chips derive a stable per-address hue; no theme token can encode it",
  },
  {
    file: "components/clerk/T3ConnectSidebarSignIn.tsx",
    rule: "Clerk appearance branch",
    match: "appearance={{",
    reason: "Clerk requires its own appearance adapter",
  },
  {
    file: "components/diffs/StyledDiffCodeView.tsx",
    rule: "renderer unsafe CSS escape",
    match: "unsafeCSS: unsafeCSSExtra",
    reason: "Pierre diff renderer bridge combines audited base and caller CSS",
  },
  {
    file: "components/DiffPanel.tsx",
    rule: "renderer unsafe CSS escape",
    match: "unsafeCSSExtra:",
    reason: "lazy diffs hide Pierre's own line counts in favour of the panel's file stats",
  },
  {
    file: "components/files/FileBrowserPanel.tsx",
    rule: "renderer unsafe CSS escape",
    match: "unsafeCSS: PIERRE_TREE_UNSAFE_CSS",
    reason: "Pierre tree renderer bridge owns file-tree internals",
  },
  {
    file: "components/diffs/DiffFileTree.tsx",
    rule: "renderer unsafe CSS escape",
    match: "unsafeCSS: PIERRE_TREE_UNSAFE_CSS",
    reason: "Pierre tree renderer bridge owns file-tree internals",
  },
  {
    file: "components/files/FilePreviewPanel.tsx",
    rule: "renderer unsafe CSS escape",
    match: "unsafeCSS: FILE_LINK_REVEAL_UNSAFE_CSS",
    reason: "Pierre file-link reveal bridge owns third-party markup",
  },
  {
    file: "components/chat/TraitsSpeed.tsx",
    rule: "arbitrary Tailwind raw appearance",
    match: "text-[#d97757]",
    reason:
      "Claude fast mode uses the provider brand color; no semantic provider-color token exists",
  },
  ...[
    "text-[#d97757]",
    "text-[#26251E]",
    "dark:text-[#EDECEC]",
    "text-[#0F0F0F]",
    "dark:text-[#F5F5F5]",
    "text-[#211E1E]",
    "dark:text-[#F1ECEC]",
    "text-[#5b87bf]",
  ].map((match) => ({
    file: "components/chat/ProviderInstanceIcon.tsx",
    rule: "arbitrary Tailwind raw appearance",
    match,
    reason:
      "provider brand marks keep their vendor colors; no semantic provider-color token exists",
  })),
  {
    file: "components/files/BrowserDocumentFrame.tsx",
    rule: "inline appearance property",
    match: 'backgroundColor: "Canvas"',
    reason: "The document frame uses the system canvas color behind its page.",
  },
  ...(
    [
      [
        "components/chat/UserMessageReviewCommentCard.tsx",
        "unsafeCSS: DIFF_SURFACE_THEME_UNSAFE_CSS",
      ],
      ["components/pullRequest/guide/GuideExcerpt.tsx", "unsafeCSS: EXCERPT_UNSAFE_CSS"],
      ["components/pullRequest/guide/GuideFileDiff.tsx", "unsafeCSS: DIFF_VIEW_UNSAFE_CSS"],
    ] as const
  ).map(([file, match]) => ({
    file,
    rule: "renderer unsafe CSS escape",
    match,
    reason: "Pierre renders review diffs inside its shadow root.",
  })),
  {
    file: "components/files/pdfViewer.css",
    rule: "raw authored CSS color",
    match: "background: #4a90e266;",
    reason: "Text selection overlays the rendered PDF page.",
  },
  ...["background-color: #000;", "color: #fff;"].map((match) => ({
    file: "index.css",
    rule: "raw authored CSS color",
    match,
    reason: "The VS Code high-contrast code theme uses black and white.",
  })),
  ...[
    "background: #f5e6a8;",
    "background: rgba(42, 144, 80, 0.15);",
    "background: rgba(214, 64, 64, 0.15);",
  ].map((match) => ({
    file: "transcript.css",
    rule: "raw authored CSS color",
    match,
    reason: "The transcript defines its own selection and added/removed line tints.",
  })),
];

function auditAuthoredFiles(
  files: ReadonlyArray<readonly [string, string]> = authoredFiles,
): ReadonlyArray<string> {
  const violations: string[] = [];
  const rules = staticAuditRules.map((rule) => ({
    ...rule,
    pattern: new RegExp(rule.pattern.source, `${rule.pattern.flags}g`),
  }));
  for (const [file, content] of files) {
    const isCss = file.endsWith(".css");
    for (const line of content.split("\n")) {
      for (const rule of rules) {
        if (isCss && rule.name !== "raw authored CSS color") continue;
        if (!rule.pattern.test(line)) continue;
        rule.pattern.lastIndex = 0;
        for (const [match] of line.matchAll(rule.pattern)) {
          const allowance = staticAuditAllowances.find(
            (candidate) =>
              candidate.file === file &&
              candidate.rule === rule.name &&
              line.includes(candidate.match) &&
              (rule.name !== "arbitrary Tailwind raw appearance" ||
                match.replace(/^[\s"'`]+/u, "") === candidate.match),
          );
          if (!allowance) violations.push(`${file}: ${rule.name}: ${line.trim()}`);
        }
      }
    }
  }
  return violations;
}

describe("T3 stable selector contract", () => {
  it("keeps the v1 vocabulary on the renderer, not just in stylesheets", () => {
    expect(T3_SELECTOR_CONTRACT_VERSION).toBe(1);
    expect(T3_ROOT_HOOK).toBe("app");
    expect(sources.get("AppRoot.tsx")).toMatch(/\sdata-t3-app(?:\s|>)/u);
    expect(coreStylesheet).toContain(`[data-t3-${T3_ROOT_HOOK}]`);
    expect(dynamicHooks).toEqual([]);
    // In v1 these surfaces are exposed through their corresponding part on a parent surface.
    const partOnly = ["terminal-resize", "diff-gutter", "diff-comment", "preview-loading"];
    expect(
      T3_SURFACES.filter(
        (name) => !surfaces.has(name) && !(partOnly.includes(name) && parts.has(name)),
      ),
    ).toEqual([]);
    expect(T3_PARTS.filter((name) => !parts.has(name))).toEqual([]);
    expect(surfaces).toContain("preview-pdf");
  });

  it("keeps appearance bridges scoped to their owners", () => {
    expect(WEB_RENDERER_OWNERSHIP).toEqual({
      clerkPortal: "clerk-portal",
      pierreShadowRoot: "pierre-shadow-root",
      pierreWorker: "pierre-worker",
      ghosttyCanvas: "ghostty-canvas",
      previewIsolatedDocument: "preview-isolated-document",
    });
    expect(CLERK_PORTAL_RENDERER_OWNER).toBe(WEB_RENDERER_OWNERSHIP.clerkPortal);
    expect(PREVIEW_ANNOTATION_THEME_OWNER).toBe(WEB_RENDERER_OWNERSHIP.previewIsolatedDocument);
    expect(PREVIEW_ANNOTATION_THEME_CHANNEL).toBe("desktop-preview-annotation");
    expect(sources.get("terminal/ghostty/surface.ts")).toContain(
      'canvas.setAttribute("data-renderer-owner", WEB_RENDERER_OWNERSHIP.ghosttyCanvas)',
    );
  });

  it("uses existing visible-state semantics without a second state attribute", () => {
    expect(T3_STATE_COVERAGE.map(({ state }) => state)).toEqual(T3_VISIBLE_STATE_SEMANTICS);
    for (const coverage of T3_STATE_COVERAGE) {
      expect(coverage.surfaces.length).toBeGreaterThan(0);
      expect(coverage.evidence).not.toBe("");
      expect(coverage.nonApplicable).not.toBe("");
      if (coverage.semantic === "media" || coverage.semantic === "pseudo-class") {
        expect(coverage.selector).toMatch(/^[:@]/u);
      } else {
        expect(coverage.selector).toMatch(/aria-|data-|:disabled|role=/u);
      }
    }
    expect(
      authoredFiles.filter(([, source]) => source.includes("data-t3-state=")).map(([file]) => file),
    ).toEqual([]);
    for (const attribute of ["data-state=", "aria-expanded=", "aria-selected="]) {
      expect(
        authoredFiles.some(([file, source]) => file.endsWith(".tsx") && source.includes(attribute)),
      ).toBe(true);
    }
  });

  it("keeps high-contrast hooks available and respects system preferences", () => {
    expect(T3_FORCED_COLORS_SURFACES.filter((name) => !surfaces.has(name))).toEqual([]);
    expect(coreStylesheet).toContain("@media (forced-colors: active)");
    expect(coreStylesheet).toContain("@media (prefers-reduced-motion: reduce)");
    expect(coreStylesheet).toContain("accent-color: Highlight");
  });

  it("audits authored CSS and renderer source with file-scoped allowances", () => {
    expect(
      staticAuditAllowances.every(
        (entry) => entry.file && entry.rule && entry.match && entry.reason,
      ),
    ).toBe(true);
    expect(staticAuditAllowances).toContainEqual({
      file: "components/chat/TraitsSpeed.tsx",
      rule: "arbitrary Tailwind raw appearance",
      match: "text-[#d97757]",
      reason:
        "Claude fast mode uses the provider brand color; no semantic provider-color token exists",
    });
    expect(auditAuthoredFiles(), "unreviewed appearance escape (path, rule, match)").toEqual([]);
  });
  it("rejects analogous raw Tailwind colors, fonts, and appearance variants", () => {
    const rejected = auditAuthoredFiles([
      ["components/chat/Other.tsx", '<span className="text-[#d97758]">'],
      ["components/chat/Other.tsx", '<span className="bg-[#d97758]">'],
      ["components/chat/Other.tsx", '<span className="hover:text-[#d97758]">'],
      ["components/chat/Other.tsx", `<span className="font-['Comic_Sans']">`],
      ["components/chat/Other.tsx", '<span className="[color:#d97758]:text-foreground">'],
    ]);
    expect(rejected).toHaveLength(5);
    expect(
      rejected.every((violation) => violation.includes("arbitrary Tailwind raw appearance")),
    ).toBe(true);

    expect(
      auditAuthoredFiles([
        ["components/chat/TraitsSpeed.tsx", '<span className="text-[#d97757]">'],
      ]),
    ).toEqual([]);
    expect(
      auditAuthoredFiles([
        ["components/chat/TraitsSpeed.tsx", '<span className="hover:text-[#d97757]">'],
      ]),
    ).toHaveLength(1);
    expect(
      auditAuthoredFiles([["components/chat/Other.tsx", '<span className="text-[#d97757]">']]),
    ).toHaveLength(1);
    expect(
      auditAuthoredFiles([
        ["components/chat/TraitsSpeed.tsx", '<span className="text-[#d97757] text-[#d97758]">'],
      ]),
    ).toEqual([
      'components/chat/TraitsSpeed.tsx: arbitrary Tailwind raw appearance: <span className="text-[#d97757] text-[#d97758]">',
    ]);
    expect(
      auditAuthoredFiles([
        [
          "components/chat/Other.tsx",
          '<span className="text-[var(--provider-color)] font-[var(--font-sans)] supports-[backdrop-filter:blur(1px)]:bg-background">',
        ],
      ]),
    ).toEqual([]);
  });
});
