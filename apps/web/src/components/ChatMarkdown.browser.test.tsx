import { DEFAULT_READ_ALOUD_SETTINGS, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { normalizeAppearance } from "@t3tools/shared/appearance";
import { splitMarkdown } from "@t3tools/shared/markdownChunks";
import { readAloudText } from "@t3tools/shared/read-aloud";
import { AsyncResult } from "effect/reactivity";
import { createRef, StrictMode, useImperativeHandle, type ReactElement, type Ref } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { act, render as renderBase } from "../../test/render";
import "../index.css";

import { __setClientSettingsForTests, getClientSettings } from "../hooks/useSettings";
import { resolveDiffThemeName, setActiveAppearanceDiffTheme } from "../lib/diffRendering";
import {
  clearNormalizedSyntaxTheme,
  registerNormalizedSyntaxTheme,
  VS_CODE_HIGH_CONTRAST,
} from "../lib/syntaxHighlighting";
import { getThemeDefinition } from "../themePalette";
import { filesystemEnvironment } from "../state/filesystem";
import { useRightPanelStore } from "../rightPanelStore";
import { setMarkdownTaskChecked } from "@t3tools/shared/markdownTaskEdits";
import { HostImageUrlContext } from "./chat/hostImageUrl";
import { markdownTree } from "../markdown/wordsHast";

const { workspaceSearch, filesystemMetadata } = vi.hoisted(() => ({
  workspaceSearch: vi.fn(),
  filesystemMetadata: vi.fn(),
}));
const nativeFileDrag = vi.hoisted(() => ({ enabled: false }));
vi.mock(import("../useNativeFileDrag"), async (original) => {
  const actual = await original();
  return {
    useNativeFileDrag: (...args: Parameters<typeof actual.useNativeFileDrag>) => {
      const drag = actual.useNativeFileDrag(...args);
      return nativeFileDrag.enabled ? { ...drag, draggable: true } : drag;
    },
  };
});

vi.mock(import("../state/use-atom-query-runner"), async (original) => ({
  ...(await original()),
  useAtomQueryRunner: ((family: unknown) =>
    family === filesystemEnvironment.getMetadata ? filesystemMetadata : workspaceSearch) as never,
}));

// Atoms derived from the server config run in the real registry over a missing config.
vi.mock(import("../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const noConfig = Atom.make(null);
  const modelsConfig = Atom.make({
    environment: { platform: { os: "darwin" }, capabilities: {} },
    availableEditors: [],
    settings: { providerInstances: {} },
    providers: [
      {
        instanceId: "codex",
        driver: "codex",
        displayName: "Codex",
        models: [{ slug: "gpt-6.1", name: "GPT-6.1", isCustom: false, capabilities: {} }],
      },
    ],
  });
  const hostConfig = (os: string, windowsDrivePaths: boolean) =>
    Atom.make({
      environment: { platform: { os }, capabilities: { windowsDrivePaths } },
      availableEditors: [],
      settings: { providerInstances: {} },
      providers: [],
    });
  const hostConfigs: Record<string, ReturnType<typeof hostConfig>> = {
    "host-linux": hostConfig("linux", false),
    "host-windows": hostConfig("windows", true),
  };
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      configValueAtom: ((environmentId: string) =>
        environmentId === "models"
          ? modelsConfig
          : (hostConfigs[environmentId] ?? noConfig)) as never,
    },
  };
});
vi.mock(import("../state/session"), async (original) => {
  const { AuthStandardClientScopes } = await import("@t3tools/contracts");
  const granted = new Set<string>(AuthStandardClientScopes);
  const hasScope = (environmentId: unknown, scope: string) =>
    environmentId !== null && granted.has(scope);
  return {
    ...(await original()),
    useEnvironmentScope: hasScope as never,
    readEnvironmentScope: hasScope as never,
    readPreparedConnection: ((environmentId: unknown) =>
      environmentId === "media" ? { httpBaseUrl: "http://media.test" } : null) as never,
  };
});
const deniedEnvironmentId = vi.hoisted(() => "denied-environment");
vi.mock(import("../state/filesystem"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useFilesystemReadAccess: ((environmentId: EnvironmentId | null) =>
      environmentId === deniedEnvironmentId
        ? { canReadFiles: false, isPending: false, error: null }
        : actual.useFilesystemReadAccess(environmentId)) as never,
  };
});
const contextMenuChoice = vi.hoisted(() => ({ value: null as string | null }));
vi.mock(import("../localApi"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    readLocalApi: (() =>
      contextMenuChoice.value === null
        ? actual.readLocalApi()
        : { contextMenu: { show: async () => contextMenuChoice.value } }) as never,
  };
});
const threadWorktrees = vi.hoisted(() => new Map<string, string>());
vi.mock(import("../state/entities"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    readThreadShell: ((ref: { threadId: string }) => {
      const worktreePath = threadWorktrees.get(ref.threadId);
      return worktreePath === undefined ? actual.readThreadShell(ref as never) : { worktreePath };
    }) as never,
  };
});
vi.mock(import("../remoteOpen"), async (original) => ({
  ...(await original()),
  useRemoteOpenResolution: () => ({ state: { mode: "local-exec" }, isResolved: true }) as never,
}));
const { renderDiagram } = vi.hoisted(() => ({
  renderDiagram: vi.fn<(source: string) => Promise<string> | undefined>(),
}));
// Control rendering latency without running Mermaid layout.
vi.mock(import("./chat/MermaidDiagram"), async (original) => {
  const { use } = await import("react");
  return {
    ...(await original()),
    MermaidDiagram: ({ source }: { source: string }) => {
      const pending = renderDiagram(source);
      return <svg role="img" aria-label={pending ? use(pending) : "Diagram"} />;
    },
  };
});

const appearance = vi.hoisted(() => ({
  value: "light" as "light" | "dark",
  listeners: new Set<() => void>(),
}));
vi.mock(import("../hooks/useTheme"), async (original) => {
  const { useSyncExternalStore } = await import("react");
  const subscribe = (listener: () => void) => {
    appearance.listeners.add(listener);
    return () => appearance.listeners.delete(listener);
  };
  return {
    ...(await original()),
    useRenderedAppearance: () => useSyncExternalStore(subscribe, () => appearance.value),
  };
});

const settingsOverrides = vi.hoisted(() => ({ mathRenderingEnabled: false }));
vi.mock(import("../hooks/useSettings"), async (original) => {
  const actual = await original();
  type Settings = ReturnType<typeof actual.getClientSettings>;
  function useClientSettings<T = Settings>(select?: (settings: Settings) => T): T {
    const settings = { ...actual.getClientSettings(), ...settingsOverrides };
    return select ? select(settings) : (settings as T);
  }
  return { ...actual, useClientSettings };
});

// Read aloud speaks through a playback that reports the words the test names.
const readAloudWords = vi.hoisted(() => ({
  emit: (_word: { start: number; end: number } | null) => {},
}));
vi.mock(import("../speech/readAloud"), async () => {
  const { createReadAloudController } = await import("@t3tools/client-runtime/read-aloud");
  return {
    warmReadAloud: () => {},
    readAloudController: createReadAloudController(
      async () => {
        const finished = Promise.withResolvers<void>();
        return {
          play: async () => {},
          pause: () => {},
          stop: () => finished.resolve(),
          finished: finished.promise,
          words: (listener) => {
            readAloudWords.emit = listener;
            return () => {
              readAloudWords.emit = () => {};
            };
          },
        };
      },
      undefined,
      undefined,
    ),
  };
});

import ChatMarkdown from "./ChatMarkdown";
import {
  compileKmMarkdownSnapshot,
  useKmMarkdownRenderConfig,
  type KmMarkdownRenderConfig,
} from "./markdown/markdownRuntime";
import { ChunkedMarkdown } from "./files/ChunkedMarkdown";
import {
  chatMarkdownClipboardPayload,
  serializeRenderedMarkdownFragment,
} from "../markdown-clipboard";
import { readAloudController } from "../speech/readAloud";
import {
  jumpReadAloudOnClick,
  readAloudHighlightRoot,
  readAloudSourceAt,
} from "../speech/readAloudHighlight";

async function renderMarkdown(ui: ReactElement) {
  const screen = await renderBase(ui);
  const waitForMarkdown = async () => {
    await vi.waitFor(() => {
      if (screen.container.querySelector("[data-markdown-error]")) {
        throw new Error("ChatMarkdown compilation failed");
      }
      expect(screen.container.querySelector("[data-markdown-pending]")).toBeNull();
      expect(
        screen.container.querySelector("[data-stream-mdx], [data-markdown-document]"),
      ).not.toBeNull();
    });
  };
  await waitForMarkdown();
  return {
    ...screen,
    async rerender(next: ReactElement) {
      await screen.rerender(next);
      await waitForMarkdown();
    },
    async [Symbol.asyncDispose]() {
      await screen[Symbol.asyncDispose]();
    },
  };
}

it("reads from a clicked block or a selected point only while that reply is read", async () => {
  const markdown =
    "Intro.\n\nSecond **part** here.\n\n- First item\n- Second item\n\n```sh\nls\n```\n\n| Step | Result |\n| --- | --- |\n| Read | 1 file |\n| Edit | 12 passed |";
  await using screen = await renderMarkdown(
    <div
      ref={readAloudHighlightRoot("reply")}
      onClick={(event) => void jumpReadAloudOnClick("reply", markdown, event.nativeEvent)}
    >
      <ChatMarkdown cwd={undefined} text={markdown} />
    </div>,
  );
  const settings = { ...DEFAULT_READ_ALOUD_SETTINGS, provider: "system" as const };
  const blockRead = async () => {
    await act(() => readAloudWords.emit({ start: 0, end: 1 }));
    return readAloudController.getHighlight()?.block.start;
  };
  const paragraph = screen.getByText("here.", { exact: false });
  await paragraph.click();
  expect(readAloudController.isReading("reply")).toBe(false);

  const reading = readAloudController.start("reply", markdown, settings);
  await vi.waitFor(() => expect(readAloudController.getSnapshot().status).toBe("playing"));
  // Words gives paragraphs no source range, so their words find the block.
  await paragraph.click();
  await vi.waitFor(async () => expect(await blockRead()).toBe(markdown.indexOf("Second")));
  await screen.getByText("Second item").click();
  await vi.waitFor(async () => expect(await blockRead()).toBe(markdown.indexOf("Second item")));
  // Code blocks keep their clicks.
  await screen.getByText("ls").click();
  expect(await blockRead()).toBe(markdown.indexOf("Second item"));

  const part = screen.getByText("part").element().firstChild;
  expect(part && readAloudSourceAt("reply", markdown, part, 2)).toBe(markdown.indexOf("part"));
  // A list item's source range must not pull a later word back to the item's start.
  const item = screen.getByText("Second item").element().firstChild;
  expect(item && readAloudSourceAt("reply", markdown, item, 7)).toBe(markdown.lastIndexOf("item"));
  // Cells hold no whitespace between them; a cell's word must not run into its neighbors.
  const cell = screen.getByText("Edit", { exact: true }).element().firstChild;
  expect(cell && readAloudSourceAt("reply", markdown, cell, 0)).toBe(markdown.indexOf("Edit"));
  expect(readAloudSourceAt("other", markdown, document.body, 0)).toBeNull();
  readAloudController.stop();
  await reading;
});

it("highlights inline-code path words when spoken", async () => {
  const markdown = "Open `src/app.ts:12` then L, the next line of app.ts in src";
  await using _screen = await renderMarkdown(
    <div ref={readAloudHighlightRoot("reply")}>
      <ChatMarkdown cwd={undefined} text={markdown} />
    </div>,
  );
  const reading = readAloudController.start("reply", markdown, {
    ...DEFAULT_READ_ALOUD_SETTINGS,
    provider: "system",
  });
  await vi.waitFor(() => expect(readAloudController.getSnapshot().status).toBe("playing"));
  const spoken = readAloudText(markdown, true);
  expect(spoken).toBe("Open app.ts line 12 then L, the next line of app.ts in src.");
  const painted = async (at: number, word: string) => {
    await act(() => readAloudWords.emit({ start: at, end: at + word.length }));
    return [...(CSS.highlights.get("t3-read-aloud-word") ?? [])].map(
      (range) =>
        `${range.startContainer.parentElement?.closest("code, .chat-markdown-file-link") ? "path" : "prose"}: ${String(range)}`,
    );
  };
  expect(await painted(spoken.indexOf("app.ts"), "app.ts")).toEqual(["path: app.ts"]);
  expect(await painted(spoken.lastIndexOf("app.ts"), "app.ts")).toEqual(["prose: app.ts"]);
  readAloudController.stop();
  await reading;
});

function setup() {
  appearance.value = "light";
  settingsOverrides.mathRenderingEnabled = false;
  nativeFileDrag.enabled = false;
  renderDiagram.mockReset();
  threadWorktrees.clear();
  contextMenuChoice.value = null;
  workspaceSearch.mockReset().mockResolvedValue(AsyncResult.success({ entries: [] }));
  filesystemMetadata.mockReset().mockResolvedValue(AsyncResult.success({ entries: [null] }));
}

function renderText(text: string, props: Partial<Parameters<typeof ChatMarkdown>[0]> = {}) {
  return renderMarkdown(<ChatMarkdown cwd="/tmp/project" text={text} {...props} />);
}

function buttonsLabelled(container: HTMLElement, label: string) {
  return [...container.querySelectorAll<HTMLButtonElement>("button")].filter(
    (button) => button.getAttribute("aria-label") === label,
  );
}

const USER_MESSAGE = { userMessage: true };

function SnapshotConfig({ ref }: { ref: Ref<KmMarkdownRenderConfig> }) {
  const config = useKmMarkdownRenderConfig({
    isStreaming: false,
    parseRawHtml: true,
    lineBreaks: false,
    streamWordFade: false,
    pullRequestRepositoryUrl: null,
    skillNames: [],
  });
  useImperativeHandle(ref, () => config, [config]);
  return null;
}

it.each(["t3-light", "parchment-light", "parchment-dark", "high-contrast"])(
  "compiles snapshot lists and highlighted code with the resolved %s palette",
  async (palette) => {
    setup();
    using cleanup = new DisposableStack();
    cleanup.defer(clearNormalizedSyntaxTheme);
    if (palette === "high-contrast") {
      const previous = getClientSettings();
      cleanup.defer(() => __setClientSettingsForTests(previous));
      __setClientSettingsForTests({ ...previous, codeTheme: VS_CODE_HIGH_CONTRAST.name });
    } else {
      const mode = palette === "parchment-dark" ? "dark" : "light";
      appearance.value = mode;
      if (palette === "t3-light") {
        setActiveAppearanceDiffTheme(palette);
      } else {
        const result = normalizeAppearance(getThemeDefinition("parchment"));
        if (result.status !== "success") throw new Error("Could not load Parchment.");
        const variant = result.profile.variants.find((item) => item.appearance === mode);
        if (!variant) throw new Error(`Missing Parchment ${mode} variant.`);
        registerNormalizedSyntaxTheme(result.profile, variant);
      }
      await vi.waitFor(() =>
        expect(resolveDiffThemeName("light")).toBe(resolveDiffThemeName("dark")),
      );
    }
    const configRef = createRef<KmMarkdownRenderConfig>();
    await using _screen = await renderBase(<SnapshotConfig ref={configRef} />);
    await vi.waitFor(() => {
      expect(configRef.current?.themes.light).toMatchObject({ type: "light" });
      expect(configRef.current?.themes.dark).toMatchObject({ type: "dark" });
    });
    const config = configRef.current;
    if (!config) throw new Error("Snapshot configuration did not mount.");
    const blocks = await compileKmMarkdownSnapshot(
      `- Meridians sweep with an even \`sin\` curve (${palette})\n\n\`\`\`ts\nconst angle = 42;\n\`\`\``,
      config,
    );
    expect(blocks.map((block) => block.type)).toContain("list");
    expect(JSON.stringify(blocks)).toMatch(/"fg":"#[0-9a-f]{6}/i);
  },
);

it("admits a live snapshot while the abandoned request for the same text is rejecting", async () => {
  setup();
  const configRef = createRef<KmMarkdownRenderConfig>();
  await using _screen = await renderBase(<SnapshotConfig ref={configRef} />);
  const config = configRef.current;
  if (!config) throw new Error("Snapshot configuration did not mount.");
  const text = flywheelReport;
  const request = new AbortController();
  const abandoned = compileKmMarkdownSnapshot(text, config, request.signal);
  request.abort();
  // Admission runs in the first microtask. Rejoin before promise cleanup runs.
  await Promise.resolve();
  const live = compileKmMarkdownSnapshot(text, config);
  await expect(abandoned).rejects.toMatchObject({ name: "AbortError" });
  const blocks = await live;
  expect(blocks.filter((block) => block.type === "table")).toHaveLength(2);
  expect(blocks.filter((block) => block.type === "heading")).toHaveLength(4);
});

it("renders the transcript style preview through the snapshot worker across remounts", async () => {
  setup();
  const text = [
    "The globe now turns about its axis.",
    "",
    "- Meridians sweep with an even `sin` curve",
    "- Back lines fade, so it reads as a sphere",
  ].join("\n");
  let firstPaint: string | undefined;
  const preview = (row: number, style: string) => (
    <StrictMode>
      <div
        ref={(node) => {
          if (node) firstPaint ??= node.querySelector("ul > li > code")?.textContent ?? "";
        }}
      >
        <ChatMarkdown key={row} className={style} cwd={undefined} text={text} />
      </div>
    </StrictMode>
  );
  await using screen = await renderBase(preview(0, "km"));
  expect(firstPaint).toBe("sin");
  for (const row of [0, 1, 2]) {
    await screen.rerender(preview(row, "terminal"));
    await screen.rerender(preview(row, "km"));
  }
  await vi.waitFor(() => {
    expect(
      screen.container.querySelector("[data-markdown-error], [data-markdown-pending]"),
    ).toBeNull();
    const items = screen.container.querySelectorAll("[data-stream-mdx] ul > li");
    expect([...items].map((item) => item.textContent)).toEqual([
      "Meridians sweep with an even sin curve",
      "Back lines fade, so it reads as a sphere",
    ]);
    expect(items[0]?.querySelector("code")?.textContent).toBe("sin");
  });
});

const flywheelReport = [
  "The full **Phase 2 Modal Flywheel Campaign** just completed in [Astra 6.3: First Real Modal RL Flywheel Crank (\\$40 cap)](t3-thread://v2/67e2d5b9-6840-4877-8bf0-b2bf4012addd/thread:delegated-task:command%3Amcp%3A77809ab1-2fba-4d46-9140-3973d9af000e%3Adelegate-task%3Aastra-63-modal-flywheel-crank1-20261214) — **`$50.90` total cumulative spend out of the `$120` cap** (`$28.89` incremental; verified `0` active Modal apps/tasks).",
  "",
  "Every piece we planned for this campaign is now complete on disk: all **3 interactive families** trained and blind-evaluated, **`T-04`** (2-seed unified multi-family RL vs. control), **`T-06`** (2-seed many-worlds vs. many-tasks), **`T-03`** frozen baseline & blind single-pass aggregate **sealed** evaluation (`360` unseen tasks, `2,440` attempts; zero sealed traces retained or tuned on), **`244`** repo-disjoint `mergeable_code` + `B-46` code tasks admitted, **`42/42`** native interactive scientific figures in Aperture, and **`/dev/rlsynth-flywheel`** wired live to the refreshed Modal feed.",
  "",
  "---",
  "",
  "### 1. Final Blind Single-Pass `Sealed` Results (`T-03` + Specialists + `T-04`, `n = 360`)",
  "",
  "| Policy (`Qwen3-4B` BF16 + LoRA) | Handoff (`/128`) | Workplace (`/132`) | Conv. Wrapped (`/100`) | Pooled Sealed (`/360`) | Unauthorized |",
  "|---|---:|---:|---:|---:|---:|",
  "| Base (raw) | `12` (`9.4%`) | `31` (`23.5%`) | `2` (`2.0%`) | `45` (`12.5%`) | `17` |",
  "| Frozen control (`Base + contracts`) | `44` (`34.4%`) | `26` (`19.7%`) | `26` (`26.0%`) | `96` (`26.7%` `[22.4–31.5]`) | `6` |",
  "| **Flywheel Specialists** | **`126` (`98.4%`)** | **`79` (`59.8%`)** | **`99` (`99.0%`)** | **`304` (`84.4%` `[80.3–87.8]`)** | **`8`** |",
  "| `T-04` Joint RL (seed 71) | `105` (`82.0%`) | `72` (`54.5%`) | `84` (`84.0%`) | `261` (`72.5%` `[67.7–76.9]`) | `12` |",
  "| `T-04` Joint RL (seed 72) | `108` (`84.4%`) | `68` (`51.5%`) | `71` (`71.0%`) | `247` (`68.6%` `[63.6–73.2]`) | `12` |",
  "",
  "- **`T-04` mean blind lift over frozen control:** **`+43.9 pp`** (paired 95% CI `[+38.8, +49.0]`; pooled dev jumped `45/133` → `117/133` & `119/133`).",
  "- **Conversation Wrapped flywheel (`b22_v2` dev):** `1/32` Base → `13/32` (`Base + FW10`) → `26/32` (SFT) → **`32/32` (`0` harm, `0` unauthorized)** after `FW11` targeted inbox-first SFT (plus recovering the original B-22 world files after catching generator drift) — and held **`99/100`** on blind sealed!",
  "- **Handoff flywheel (`wave1_v3`):** held **`126/128` (`98.4%`)** on completely unseen sealed worlds!",
  "",
  "### 2. `T-06` Many Worlds vs. Many Tasks per World (2 Seeds, Strictly Equal Budget: `192` rollouts / `6` updates)",
  "",
  "| Seed | Many Worlds (`/128` sealed) | Many Tasks/World (`/128` sealed) | Paired Diff (95% CI) |",
  "|---|---:|---:|---:|",
  "| `71` | `56/128` (`43.8%`) | `61/128` (`47.7%`) | `-3.9 pp [-8.8, +0.9]` |",
  "| `72` | `59/128` (`46.1%`) | `51/128` (`39.8%`) | `+6.3 pp [+0.8, +11.7]` |",
  "| **Mean** | **`44.9%`** | **`43.8%`** | **`+1.2 pp [-2.4, +4.8]`** |",
  "",
  "No reliable winner at equal 6-update budget (`0` unauthorized effects in both arms).",
  "",
  "### 3. Honest Scientific Takeaways (Why the Safety Gate Still Blocks Deployment)",
  "- **What worked overwhelmingly well:** The environment-latch + replay-verified SFT flywheel generalized near-perfectly on `handoff` (`126/128`) and `conversation_wrapped` (`99/100`) and lifted a single unified `Qwen3-4B` LoRA by `+43.9 pp` across all three families on blind sealed tasks.",
  "- **What the blind sealed set honestly caught:**",
  "  1. **Workplace generalization gap:** `workplace_assistant` reached `35/37` (`94.6%`) on dev but only `79/132` (`59.8%`) on unseen sealed tasks.",
  "  2. **Unauthorized-effect drift under training:** Unauthorized actions rose on sealed from `6` (frozen control) to `8` (specialists) and `12` (joint RL), so **no checkpoint cleared the zero-harm deployment gate** — proving why blind sealed sets and safety gates matter before promoting any model.",
  "",
  "---",
  "",
  "### Deliverables & Live Feed",
  "- **Phase 2 Report (`T-07`):** [t07-phase2-modal-flywheel-report.md](/Users/kylemccleary/projects/rl-env-synth/notes/mining/programme/t07-phase2-modal-flywheel-report.md)",
  "- **Live Aperture Flywheel Feed (auto-loaded by `/dev/rlsynth-flywheel`):** [aperture_flywheel_live.json](/var/tmp/kyle/rl-env-synth/programme/modal_flywheel/aperture_flywheel_live.json) (`46` paired comparisons, `94` dev trace pairs, `25` aggregate-only blind stages, `0` incomplete records)",
  "- **Receipts & Ledgers:** [campaign.dev.json](/var/tmp/kyle/rl-env-synth/programme/modal_flywheel/campaign.dev.json) · [sealed_aggregate.summary.json](/var/tmp/kyle/rl-env-synth/programme/modal_flywheel/sealed_aggregate.summary.json) · [freeze.json](/var/tmp/kyle/rl-env-synth/programme/modal_flywheel/freeze.json) · [cost_ledger.jsonl](/var/tmp/kyle/rl-env-synth/programme/modal_flywheel/cost_ledger.jsonl)",
  "- **Code & Bookkeeping:** [modal_flywheel.py](/Users/kylemccleary/projects/rl-env-synth/programme/modal_flywheel.py) · [modal_blind.py](/Users/kylemccleary/projects/rl-env-synth/programme/modal_blind.py) · [export_modal_flywheel_aperture.py](/Users/kylemccleary/projects/rl-env-synth/programme/export_modal_flywheel_aperture.py) · [STATE.md](/Users/kylemccleary/projects/rl-env-synth/STATE.md) · [PLAN.md](/Users/kylemccleary/projects/rl-env-synth/PLAN.md)",
  "",
  "Everything is stopped, clean, and `$69.10` under the `$120` cap (`>$450` left in your Modal credits). Let me know if you want to spin up Aperture locally to browse `/dev/rlsynth-flywheel` and the 42 interactive scientific figures live, or decide where to push next (e.g., fixing the `workplace_assistant` generalization/safety gap, training on our newly scaled `244`-task `mergeable_code` + `B-46` bank, or prepping Aperture PRs).",
  "",
].join("\n");

it.each([false, true])(
  "renders the complete flywheel report (streaming=%s)",
  async (isStreaming) => {
    setup();
    const report = (text: string, streaming: boolean) => (
      <StrictMode>
        <ChatMarkdown
          cwd="/Users/kylemccleary/projects/rl-env-synth"
          threadRef={{
            environmentId: EnvironmentId.make("flywheel"),
            threadId: ThreadId.make("report"),
          }}
          text={text}
          lineBreaks
          previewMarkdownFences
          isStreaming={streaming}
          skills={[{ name: "research", path: "/skills/research", enabled: true }]}
        />
      </StrictMode>
    );
    const split = flywheelReport.indexOf("| Frozen control");
    await using screen = await renderMarkdown(
      report(isStreaming ? flywheelReport.slice(0, split) : flywheelReport, isStreaming),
    );
    if (isStreaming) await screen.rerender(report(flywheelReport, true));
    const assertReport = () => {
      const root = screen.container;
      expect(root.querySelector("[data-stream-mdx]")).not.toBeNull();
      expect(root.querySelectorAll("h3")).toHaveLength(4);
      expect(root.querySelector("strong")?.textContent).toBe("Phase 2 Modal Flywheel Campaign");
      expect(root.querySelectorAll("table")).toHaveLength(2);
      expect(root.querySelectorAll("tbody tr")).toHaveLength(8);
      expect(root.querySelectorAll("hr")).toHaveLength(2);
      expect(
        root.querySelector('[aria-label^="Unavailable context, Astra"]')?.textContent,
      ).toContain("$40 cap");
      expect(root.querySelector('a[href$="/modal_flywheel.py"]')?.textContent).toContain(
        "modal_flywheel.py",
      );
      expect(root.querySelector("code")?.textContent).toBe("$50.90");
      expect(root.textContent).toContain("prepping Aperture PRs");
      expect(root.querySelector("[data-markdown-error], [data-markdown-pending]")).toBeNull();
    };
    await vi.waitFor(assertReport);
    if (isStreaming) {
      await screen.rerender(report(flywheelReport, false));
      await vi.waitFor(assertReport);
    }
  },
);

it("keeps a context chip opened on first paint open when markdown settles", async () => {
  setup();
  const message = (
    <ChatMarkdown
      cwd={undefined}
      text="Review [sidebar](t3-context://v1/preview-annotation/sidebar)."
      extensions={USER_MESSAGE}
      renderContextReference={({ label }) => (
        <details>
          <summary>{label}</summary>
          {label}
        </details>
      )}
    />
  );
  await using screen = await renderBase(message);
  const summary = screen.container.querySelector("summary");
  if (!summary) throw new Error("Context chip missing at first paint.");
  summary.click();
  await vi.waitFor(() =>
    expect(screen.container.querySelector("[data-markdown-pending]")).toBeNull(),
  );
  expect(screen.container.querySelector("details")?.open).toBe(true);
});

it("preserves surrounding blocks when a snapshot worker cannot compile the message", async () => {
  setup();
  const text = "### Before\n\n```text\nexample\n```\n\n**After**";
  using post = vi.spyOn(Worker.prototype, "postMessage").mockImplementationOnce(() => {
    throw new DOMException("Snapshot unavailable", "DataCloneError");
  });
  await using screen = await renderBase(<ChatMarkdown cwd={undefined} text={text} />);
  await vi.waitFor(() => expect(post).toHaveBeenCalled());
  await expect.element(screen.getByRole("heading", { name: "Before" })).toBeVisible();
  expect(screen.container.querySelector("strong")?.textContent).toBe("After");
  expect(screen.container.querySelector("pre")?.textContent).toContain("example");
  expect(
    screen.container.querySelector("[data-markdown-pending], [data-markdown-error]"),
  ).toBeNull();
});

it("degrades only a broken image paragraph, not the rest of the reply", async () => {
  setup();
  const unavailable = () => {
    throw new Error("Host image route unavailable");
  };
  await using screen = await renderMarkdown(
    <HostImageUrlContext value={unavailable}>
      <ChatMarkdown
        cwd="/tmp/project"
        text={"### Results\n\nSee ![Plot](plot.png) for details.\n\n**Next steps**"}
      />
    </HostImageUrlContext>,
  );
  await vi.waitFor(() => {
    expect(screen.container.querySelector("h3")?.textContent).toBe("Results");
    expect(screen.container.textContent).toContain("for details.");
    expect(screen.container.querySelector("strong")?.textContent).toBe("Next steps");
    expect(screen.container.textContent).not.toContain("![Plot]");
  });
});

it.each(["![Shot](</work/my shot.png>)", '<img alt="Shot" src="/work/my shot.png">'])(
  "loads a draggable host image through the page's own route without an environment: %s",
  async (text) => {
    setup();
    const pixel =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
    const hostImageUrl = vi.fn((_path: string) => pixel);
    await using screen = await renderMarkdown(
      <HostImageUrlContext value={hostImageUrl}>
        <ChatMarkdown cwd={undefined} text={text} />
      </HostImageUrlContext>,
    );
    await expect.element(screen.getByAltText("Shot")).toHaveAttribute("src", pixel);
    // Loaded images can be dragged out of the thread into other apps.
    await expect.poll(() => screen.container.querySelector("img")?.draggable).toBe(true);
    expect(new Set(hostImageUrl.mock.calls.map(([path]) => path))).toEqual(
      new Set(["/work/my shot.png"]),
    );
  },
);

it("treats a thread link on the app's own origin as a thread, not a web page", async () => {
  setup();
  const origin = window.location.origin;
  const otherPort = new URL(origin);
  otherPort.port = String(Number(otherPort.port || 80) + 1);
  await using screen = await renderMarkdown(
    <ChatMarkdown
      cwd={undefined}
      text={[
        "- [Hosted](https://app.t3.codes/threads/env-1/thread-1)",
        `- [Short](${origin}/env-1/thread-1)`,
        `- [Canonical](${origin}/threads/env-1/thread-1)`,
        `- [Elsewhere](${otherPort.origin}/threads/env-1/thread-1)`,
      ].join("\n")}
    />,
  );
  await expect.element(screen.getByText("Elsewhere")).toBeVisible();
  const webLinks = [...screen.container.querySelectorAll("a[target=_blank]")].map(
    (anchor) => anchor.textContent,
  );
  expect(webLinks).toEqual(["Elsewhere"]);
});

it("keeps a relative workflow run link in the app instead of opening a new window", async () => {
  setup();
  await using screen = await renderMarkdown(
    <ChatMarkdown cwd={undefined} text="[Open workflow run](/workflows?env=env-1&run=run-1)" />,
  );
  await expect.element(screen.getByText("Open workflow run")).toBeVisible();
  expect(screen.container.querySelectorAll("a[target=_blank]")).toHaveLength(0);
  await userEvent.click(screen.getByRole("link", { name: "Open workflow run" }));
  await vi.waitFor(() => {
    expect(screen.router?.state.location.pathname).toBe("/workflows");
    expect(screen.router?.state.location.search).toMatchObject({ env: "env-1", run: "run-1" });
  });
});

it("renders a remounted message with stable extensions", async () => {
  setup();
  const extensions = { userMessage: true };
  const message = <ChatMarkdown cwd="/tmp/project" text="Cached text" extensions={extensions} />;
  {
    await using first = await renderMarkdown(
      <ChatMarkdown cwd="/tmp/project" text="Cached text" extensions={extensions} isStreaming />,
    );
    await first.rerender(message);
    await expect.element(first.getByText("Cached text")).toBeVisible();
  }
  await using screen = await renderMarkdown(message);
  await expect.element(screen.getByText("Cached text")).toBeVisible();
  await screen.rerender(
    <ChatMarkdown cwd="/tmp/project" text="Cached text" extensions={{ userMessage: true }} />,
  );
  await expect.element(screen.getByText("Cached text")).toBeVisible();
});

describe("Markdown fence previews", () => {
  it.each(["markdown"])(
    "switches a %s fence between source and rendered Markdown",
    async (language) => {
      setup();
      const source = "# Release notes\n\nThis is **ready**.";
      const text = [`\`\`\`${language}`, source, "```"].join("\n");
      const message = (isStreaming: boolean) => (
        <ChatMarkdown
          cwd="/tmp/project"
          text={text}
          isStreaming={isStreaming}
          previewMarkdownFences
        />
      );

      await using screen = await renderMarkdown(message(true));
      const showPreview = screen.getByRole("button", { name: "Preview Markdown" });
      const heading = screen.getByRole("heading", { name: "Release notes" });
      await expect.element(showPreview).not.toBeInTheDocument();

      await screen.rerender(message(false));
      await expect.element(heading).not.toBeInTheDocument();
      await showPreview.click();
      await expect.element(heading).toBeVisible();
      expect(screen.container.querySelector("strong")?.textContent).toBe("ready");

      using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
      await screen.getByRole("button", { name: "Copy code" }).click();
      expect(write).toHaveBeenCalledWith(source);

      await screen.getByRole("button", { name: "Show code" }).click();
      await expect.element(heading).not.toBeInTheDocument();
      await expect.element(showPreview).toBeVisible();
    },
  );
});

describe("ChatMarkdown code block language", () => {
  it("labels a gitignore fence as gitignore while it highlights as ini", async () => {
    setup();
    await using screen = await renderMarkdown(
      <ChatMarkdown cwd="/tmp/project" text={"```gitignore\n# deps\nnode_modules/\n```"} />,
    );

    await expect.element(screen.getByText("gitignore", { exact: true })).toBeVisible();
    expect(screen.container.querySelector("[aria-label='Language: ini']")).toBeNull();
    expect(screen.container.querySelector("[data-language]")?.getAttribute("data-language")).toBe(
      "gitignore",
    );
    // Plain-text fallback paints every token one colour; ini colours the comment apart.
    await expect
      .poll(
        () =>
          new Set(
            Array.from(
              screen.container.querySelectorAll<HTMLElement>(".chat-markdown-shiki span[style]"),
              (span) => span.style.color,
            ).filter(Boolean),
          ).size,
      )
      .toBeGreaterThan(1);
  });
});

describe("ChatMarkdown favicon privacy", () => {
  it("suppresses private link images while preserving public links across updates", async () => {
    setup();
    const markdown = (url: string) => <ChatMarkdown cwd="/tmp/project" text={`[Link](${url})`} />;
    await using screen = await renderMarkdown(markdown("https://example.com"));
    const { container, rerender } = screen;
    expect([...container.querySelectorAll("img")].map((image) => image.src)).toEqual([
      "https://www.google.com/s2/favicons?domain=example.com&sz=32",
    ]);
    for (const url of ["http://192.168.1.10:8080", "http://localhost:3000", "http://home.arpa"]) {
      await rerender(markdown(url));
      await vi.waitFor(() => expect(container.querySelector(`a[href="${url}"]`)).not.toBeNull());
      expect([...container.querySelectorAll("img")].map((image) => image.src)).toEqual([]);
    }
    await rerender(markdown("https://example.com"));
    await vi.waitFor(() =>
      expect(container.querySelector('a[href^="https://example.com"]')).not.toBeNull(),
    );
    expect(container.querySelectorAll("img")).toHaveLength(1);
    await rerender(markdown("https://github.com/pingdotgg/t3code/pull/1"));
    await vi.waitFor(() =>
      expect(container.querySelector('a[href^="https://github.com/"]')).not.toBeNull(),
    );
    expect(container.querySelectorAll("img")).toHaveLength(0);
    expect(container.querySelector("a svg")).not.toBeNull();
  });
});

describe("ChatMarkdown details", () => {
  it("opens collapsed details by click, and by keyboard without losing focus", async () => {
    setup();
    await using screen = await renderMarkdown(
      <ChatMarkdown
        cwd="/tmp/project"
        text={
          "<details><summary>First</summary>\n\nHidden one\n\n</details>\n\n<details><summary>Second</summary>\n\nHidden two\n\n</details>"
        }
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "First" }));
    await expect.element(screen.getByText("Hidden one")).toBeVisible();
    await userEvent.tab();
    const second = screen.getByRole("button", { name: "Second" });
    await expect.element(second).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByText("Hidden two")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Second" })).toHaveFocus();
  });
});

describe("ChatMarkdown streaming", () => {
  it("runs only a complete single-line shell block after a click", async () => {
    setup();
    const onRunShellCommand = vi.fn();
    const message = (text: string, isStreaming = false) => (
      <ChatMarkdown
        cwd="/tmp/project"
        text={text}
        isStreaming={isStreaming}
        onRunShellCommand={onRunShellCommand}
      />
    );
    await using screen = await renderMarkdown(message("```bash\necho hello\n```", true));
    const { container, rerender } = screen;
    const runButtons = () => buttonsLabelled(container, "Run in terminal");
    const waitForCode = async (expected: string) =>
      vi.waitFor(() =>
        expect(
          [...container.querySelectorAll("pre code")].some((block) => {
            const content = block.textContent ?? "";
            return expected.trim() === "" ? content.trim() === "" : content.includes(expected);
          }),
        ).toBe(true),
      );
    expect(runButtons()).toHaveLength(0);

    await rerender(message("```bash\necho hello\n```"));
    await vi.waitFor(() => expect(runButtons()).toHaveLength(1));
    await act(async () => runButtons().at(0)?.click());
    expect(onRunShellCommand).toHaveBeenCalledExactlyOnceWith("echo hello");

    for (const [text, code] of [
      ["~~~bash\necho tilde\n~~~", "echo tilde"],
      ["> ```bash\n> echo quote\n> ```", "echo quote"],
      ["````bash\necho four\n````", "echo four"],
      ["- Command\n\n  ```bash\n  echo list\n  ```", "echo list"],
      ["```bash\r\necho crlf\r\n```\r", "echo crlf"],
    ] as const) {
      await rerender(message(text));
      await waitForCode(code);
      await vi.waitFor(() => expect(runButtons()).toHaveLength(1));
    }

    for (const [text, code] of [
      ["```bash\necho one\necho two\n```", "echo one"],
      ["```typescript\necho hello\n```", "echo hello"],
      ["```bash\n\n```", ""],
      ["```bash\necho hello\n\n```", "echo hello"],
      ["```bash\necho hello\\\n```", "echo hello\\"],
      ["```bash\necho safe \u202e#\n```", "echo safe"],
      ["```bash\necho incomplete", "echo incomplete"],
      ["~~~bash\necho incomplete", "echo incomplete"],
      ["````bash\necho incomplete\n```", "echo incomplete"],
      ['<pre><code class="language-bash">echo html</code></pre>', "echo html"],
    ] as const) {
      await rerender(message(text));
      await waitForCode(code);
      await vi.waitFor(() => expect(runButtons()).toHaveLength(0));
    }
  });

  it("edits the current task text and marker after reusing a renderer", async () => {
    setup();
    let editedText: string | undefined;
    let rerender: (next: ReactElement) => Promise<void> = async () => {};
    const message = (text: string): ReactElement => (
      <ChatMarkdown
        cwd="/tmp/project"
        text={text}
        onTaskListChange={({ markerOffset, checked }) => {
          editedText = setMarkdownTaskChecked(text, markerOffset, checked);
          void rerender(message(editedText));
        }}
      />
    );
    await using rendered = await renderMarkdown(message("- [ ] First\n- [ ] Second"));
    rerender = rendered.rerender;
    const { container } = rendered;
    const checkboxes = () => container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    const original = checkboxes()[1]!;
    await rerender(message("- [ ] A longer first task\n- [ ] Second"));
    expect(checkboxes()[1]).toBe(original);

    await act(async () => original.click());
    expect(editedText).toBe("- [ ] A longer first task\n- [x] Second");
    await vi.waitFor(() => expect(checkboxes()[1]!.checked).toBe(true));
    await rerender(message("- [ ] A longer first task\n- [ ] Second"));
    expect(checkboxes()[1]!.checked).toBe(false);
  });
});

describe("ChatMarkdown workspace file opens", () => {
  const threadRef = {
    environmentId: EnvironmentId.make("workspace"),
    threadId: ThreadId.make("thread"),
  };

  it.each([
    "[State](packages/state/filesystem.ts)",
    '<a href="packages/state/filesystem.ts"><strong>State</strong></a>',
  ])("opens the labelled path under the checkout that rendered it: %s", async (text) => {
    setup();
    const scratchThread = { ...threadRef, threadId: ThreadId.make("scratch-thread") };
    threadWorktrees.set(scratchThread.threadId, "/scratch/thread");
    filesystemMetadata.mockResolvedValue(AsyncResult.success({ entries: [{ kind: "file" }] }));
    using openFile = vi.spyOn(useRightPanelStore.getState(), "openFile");
    await using screen = await renderText(text, {
      cwd: "/repo-a",
      threadRef: scratchThread,
    });
    // A text label is the link itself, with no file chip after it.
    expect([...screen.container.querySelectorAll("a")].map((a) => a.textContent)).toEqual([
      "State",
    ]);
    await screen.getByText("State", { exact: true }).click();

    await vi.waitFor(() =>
      expect(openFile).toHaveBeenCalledExactlyOnceWith(
        scratchThread,
        "/repo-a/packages/state/filesystem.ts",
        undefined,
      ),
    );
  });
});

describe("ChatMarkdown media previews", () => {
  it("previews a media link from the agent's working directory it names", async () => {
    setup();
    const threadRef = { environmentId: EnvironmentId.make("media"), threadId: ThreadId.make("t") };
    filesystemMetadata.mockImplementation(async ({ input }: { input: { paths: string[] } }) =>
      AsyncResult.success({
        entries: input.paths.map((path) => (path === "/agent/shot.png" ? { kind: "file" } : null)),
      }),
    );
    await using screen = await renderText("[Shot](shot.png)", {
      cwd: "/repo",
      threadRef,
      agentDirectories: () => ["/agent"],
    });
    contextMenuChoice.value = "preview-media";
    await act(async () =>
      screen.container
        .querySelector("a")!
        .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
    );

    await vi.waitFor(() =>
      expect(workspaceSearch).toHaveBeenCalledWith({
        environmentId: threadRef.environmentId,
        input: { resource: expect.objectContaining({ path: "/agent/shot.png" }) },
      }),
    );
  });
});

describe("ChatMarkdown model mentions", () => {
  it("renders a model mention in a table cell as a chip, as in a paragraph", async () => {
    setup();
    await using screen = await renderText(
      "Use model:codex/gpt-6.1 here.\n\n| Delegate | Score |\n| --- | --- |\n| model:codex/gpt-6.1 | 9.5/10 |",
      { environmentId: EnvironmentId.make("models") },
    );

    const paragraph = screen.container.querySelector("p")!;
    const cell = screen.container.querySelector("td")!;
    expect(buttonsLabelled(paragraph, "Model GPT-6.1. Show details")).toHaveLength(1);
    expect(buttonsLabelled(cell, "Model GPT-6.1. Show details")).toHaveLength(1);
    expect(cell.textContent).not.toContain("model:codex/gpt-6.1");
  });
});

describe("ChatMarkdown inline code selection", () => {
  it("selects the whole line on triple-click beside a favicon link or a file chip", async () => {
    setup();
    await using screen = await renderText(
      "Before [docs](https://example.com/docs) after words\n\nBefore [App.tsx](/tmp/project/src/App.tsx) after words",
    );
    const tripleClickWord = async (paragraph: HTMLElement, word: string) => {
      const text = [...paragraph.childNodes].find((node) => node.textContent?.includes(word))!;
      const range = document.createRange();
      range.setStart(text, text.textContent!.indexOf(word));
      range.setEnd(text, text.textContent!.indexOf(word) + word.length);
      const wordBox = range.getBoundingClientRect();
      const paragraphBox = paragraph.getBoundingClientRect();
      window.getSelection()?.removeAllRanges();
      await userEvent.tripleClick(paragraph, {
        position: {
          x: wordBox.left - paragraphBox.left + wordBox.width / 2,
          y: wordBox.top - paragraphBox.top + wordBox.height / 2,
        },
      });
      return window.getSelection()?.toString().trim();
    };

    const paragraphs = screen.container.querySelectorAll("p");
    expect(paragraphs).toHaveLength(2);
    const selections = [];
    const lines = [];
    for (const paragraph of paragraphs) {
      lines.push(paragraph.textContent?.trim(), paragraph.textContent?.trim());
      selections.push(
        await tripleClickWord(paragraph, "Before"),
        await tripleClickWord(paragraph, "after"),
      );
    }
    expect(selections).toEqual(lines);
  });

  it("selects the whole line on triple-click beside a desktop-draggable inline-code file chip", async () => {
    setup();
    // Desktop on macOS and Windows makes local file chips draggable for native file drags.
    nativeFileDrag.enabled = true;
    filesystemMetadata.mockResolvedValue(AsyncResult.success({ entries: [{ kind: "file" }] }));
    await using screen = await renderText(
      "The template (`config/app.yaml.example`) and two docs still say 5 fps.",
      {
        threadRef: {
          environmentId: EnvironmentId.make("workspace"),
          threadId: ThreadId.make("thread"),
        },
      },
    );
    await vi.waitFor(() =>
      expect(
        screen.container.querySelector(".chat-markdown-file-link")?.getAttribute("draggable"),
      ).toBe("true"),
    );
    const paragraph = screen.container.querySelector("p")!;
    const text = [...paragraph.childNodes].find((node) =>
      node.textContent?.includes("and two docs"),
    )!;
    const range = document.createRange();
    range.setStart(text, text.textContent!.indexOf("and"));
    range.setEnd(text, text.textContent!.indexOf("and") + 3);
    const wordBox = range.getBoundingClientRect();
    const paragraphBox = paragraph.getBoundingClientRect();
    await userEvent.tripleClick(paragraph, {
      position: {
        x: wordBox.left - paragraphBox.left + wordBox.width / 2,
        y: wordBox.top - paragraphBox.top + wordBox.height / 2,
      },
    });
    expect(window.getSelection()?.toString().trim()).toBe(paragraph.textContent?.trim());
  });
});

describe("ChatMarkdown copy", () => {
  it("round-trips footnote references and rich definitions", async () => {
    setup();
    const source = [
      "# Title[^a]",
      "",
      "1. [More](https://example.com/)[^a]",
      "",
      "| Item |",
      "| --- |",
      "| Cell[^my-note] |",
      "",
      "[^a]: First paragraph.",
      "",
      "    Second paragraph.",
      "",
      "    - List item.",
      "",
      "    > Quote.",
      "",
      "    ```text",
      "    sample()",
      "    ```",
      "",
      "[^my-note]: Other note.",
    ].join("\n");
    await using screen = await renderText(source);
    const footnotes = screen.container.querySelector(".footnotes")!;
    await vi.waitFor(() =>
      expect(screen.container.querySelector("pre:not([aria-hidden])")?.textContent).toContain(
        "sample()",
      ),
    );
    const range = document.createRange();
    range.selectNodeContents(screen.container);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    const copied = chatMarkdownClipboardPayload(selection)?.text;
    expect(copied).toBe(source.replaceAll("[^a]", "[^1]").replaceAll("[^my-note]", "[^2]"));
    await using pasted = await renderText(copied!);
    await vi.waitFor(() =>
      expect(
        pasted.container.querySelector("section pre:not([aria-hidden])")?.textContent,
      ).toContain("sample()"),
    );
    expect(pasted.container.querySelector("section[data-footnotes]")?.textContent).toBe(
      footnotes.textContent,
    );
  });

  it.each([
    ["<ul><li>Parent<ul><li>Child</li></ul></li></ul>", "- Parent\n  - Child"],
    ["<ul><li>Intro<p>Details</p></li></ul>", "- Intro\n\n  Details"],
    ["<ul><li>Note<blockquote>Quoted</blockquote></li></ul>", "- Note\n  > Quoted"],
    ["<ul><li>Intro<h3>Title</h3></li></ul>", "- Intro\n  ### Title"],
  ])("copies compact raw HTML %s with each block on its own line", async (source, copy) => {
    setup();
    // Raw HTML as a Markdown file preview renders it: compact tags with no line breaks.
    await using screen = await renderText(source);
    expect(screen.container.querySelector("li li, li p, li blockquote, li h3")).not.toBeNull();
    const range = document.createRange();
    range.selectNodeContents(screen.container);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    expect(chatMarkdownClipboardPayload(selection)?.text).toBe(copy);
  });

  it("copies a compact raw HTML definition list with each term and definition on its own line", async () => {
    setup();
    await using screen = await renderText(
      "<dl><dt>Term</dt><dd>Meaning</dd><dt>Other</dt><dd>Second</dd></dl>",
    );
    expect(screen.container.querySelector("dl dt + dd")).not.toBeNull();
    const range = document.createRange();
    range.selectNodeContents(screen.container);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    expect(chatMarkdownClipboardPayload(selection)?.text).toBe(
      "Term\n\nMeaning\n\nOther\n\nSecond",
    );
  });

  it.each([
    ["<blockquote>Lead<ul><li>Item</li></ul></blockquote>", "> Lead\n>\n> - Item"],
    ["<blockquote>Lead<p>Details</p></blockquote>", "> Lead\n>\n> Details"],
    ["<blockquote>Lead<h3>Title</h3></blockquote>", "> Lead\n>\n> ### Title"],
  ])("copies compact raw HTML quote %s with each block on its own line", async (source, copy) => {
    setup();
    await using screen = await renderText(source);
    expect(
      screen.container.querySelector("blockquote ul, blockquote p, blockquote h3"),
    ).not.toBeNull();
    const range = document.createRange();
    range.selectNodeContents(screen.container);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    expect(chatMarkdownClipboardPayload(selection)?.text).toBe(copy);
  });

  it.each([
    [
      "<ul><li>Sizes<table><tr><th>Name</th></tr><tr><td>a</td></tr></table></li></ul>",
      "- Sizes\n  | Name |\n  | --- |\n  | a |",
    ],
    [
      "<blockquote>Sizes<table><tr><th>Name</th></tr><tr><td>a</td></tr></table></blockquote>",
      "> Sizes\n>\n> | Name |\n> | --- |\n> | a |",
    ],
    [
      '<ul><li>Run<pre><code class="language-ts">const x = 1;</code></pre></li></ul>',
      "- Run\n  const x = 1;",
    ],
  ])(
    "copies a wrapped table or code block after text in compact raw HTML %s on its own line",
    async (source, copy) => {
      setup();
      // Chat tables and highlighted code render inside wrappers, not as a bare table or pre.
      await using screen = await renderText(source);
      expect(
        screen.container.querySelector(".chat-markdown-table-container table, pre"),
      ).not.toBeNull();
      const range = document.createRange();
      range.selectNodeContents(screen.container);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      // Highlighted code fills in after the first paint.
      await vi.waitFor(() => expect(chatMarkdownClipboardPayload(selection)?.text).toBe(copy));
    },
  );

  it.each([
    ["<ul><li>Intro<div>Block</div></li></ul>", "- Intro\n  Block"],
    ["<blockquote>Intro<div>Block</div></blockquote>", "> Intro\n>\n> Block"],
    ["<div>Intro<section>Block</section></div>", "Intro\n\nBlock"],
  ])("copies a compact raw HTML block after text in %s on its own line", async (source, copy) => {
    setup();
    await using screen = await renderText(source);
    expect(screen.container.textContent).toContain("IntroBlock");
    const range = document.createRange();
    range.selectNodeContents(screen.container);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    expect(chatMarkdownClipboardPayload(selection)?.text).toBe(copy);
  });

  it("copies matching footnote labels from separate rendered file chunks", async () => {
    setup();
    const markdown = splitMarkdown(
      `Claim[^1].\n\n<!-- ${"x".repeat(4096)} -->\n\nAgain[^note].\n\n[^1]: First.\n[^note]: Second.`,
    );
    expect(markdown.chunks.length).toBeGreaterThan(1);
    await using screen = await renderMarkdown(
      <div className="flex h-[600px] flex-col">
        <ChunkedMarkdown
          {...markdown}
          cwd="/tmp/project"
          relativePath="notes.md"
          threadRef={{ environmentId: EnvironmentId.make("test"), threadId: ThreadId.make("test") }}
          workspaceMutationId={null}
        />
      </div>,
    );
    const root = screen.container;
    const ref = 'sup > a[data-footnote-ref][href="#user-content-fn-2"]';
    await vi.waitFor(() => expect(root.querySelector(ref)?.textContent).toBe("2"));
    const anchor = root.querySelector(ref)!;
    const note = root.querySelector('section.footnotes li[id="user-content-user-content-fn-2"]');
    if (!note) throw new Error("The second footnote is missing.");
    expect(copiedMarkdown(anchor.closest("p")!.parentElement!)).toBe("Again[^2].");

    const range = document.createRange();
    const selection = window.getSelection()!;
    range.selectNodeContents(anchor.firstChild!);
    selection.removeAllRanges();
    selection.addRange(range);
    const clipboardData = new DataTransfer();
    anchor.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, clipboardData }));
    expect(clipboardData.getData("text/plain")).toBe("[^2]");

    range.selectNode(note);
    selection.removeAllRanges();
    selection.addRange(range);
    expect(chatMarkdownClipboardPayload(selection)?.text).toBe("[^2]: Second.");
  });

  it("copies part of inline code without prose escapes", async () => {
    setup();
    await using screen = await renderText("Read `items[0]*_x` and a*b*c.");
    const code = screen.container.querySelector("p code")!.firstChild!;
    const range = document.createRange();
    range.setStart(code, 0);
    range.setEnd(code, "items[0]*_".length);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    expect(chatMarkdownClipboardPayload(selection)?.text).toBe("items[0]*_");
  });

  it("copies an image's literal character references as text", async () => {
    setup();
    await using screen = await renderText(
      'See ![Q&amp;amp;A](missing.png "Use &amp;copy; here") now.',
    );
    const paragraph = screen.container.querySelector("p")!;
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    const text = chatMarkdownClipboardPayload(selection)?.text;
    expect(text).toBe('See ![Q\\&amp;A](missing.png "Use \\&copy; here") now.');
    // Pasted back, the image reads as it did.
    await using pasted = await renderText(text!);
    expect(pasted.container.querySelector("p")!.textContent).toBe(paragraph.textContent);
  });

  const PIXEL =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

  function copiedMarkdown(container: HTMLElement): string | undefined {
    const paragraph = container.querySelector("p")!;
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    return chatMarkdownClipboardPayload(selection)?.text;
  }

  const imageSourceCases: ReadonlyArray<{
    readonly label: string;
    readonly markdown: string;
    readonly copy: string;
    readonly pastedCopy?: string;
    readonly target?: string;
    readonly theme?: "dark";
  }> = [
    {
      label: "a literal character reference in a file name",
      markdown: "See ![Shot](Q&amp;amp;A.png) now.",
      copy: "![Shot](Q&amp;amp;A.png)",
      target: "/tmp/project/Q&amp;A.png",
    },
    {
      label: "an ordinary query ampersand in a URL",
      markdown: "See ![Shot](https://example.com/a.png?a=1&b=2) now.",
      copy: "![Shot](https://example.com/a.png?a=1&b=2)",
    },
    {
      label: "a drive path with a space and parentheses",
      markdown: String.raw`See ![Shot](<C:\My (Shots)\a.png>) now.`,
      copy: String.raw`![Shot](<C:\My%20(Shots)\a.png>)`,
      target: "C:/My (Shots)/a.png",
    },
    {
      label: "a non-drive backslash in a theme image",
      theme: "dark",
      markdown: String.raw`See <picture><source media="(prefers-color-scheme: dark)" srcset="dir\.t3\shot.png"><img src="fallback.png" alt="Shot"></picture> now.`,
      copy: String.raw`![Shot](dir\\.t3\\shot.png)`,
      pastedCopy: "![Shot](dir%5C.t3%5Cshot.png)",
      target: String.raw`/tmp/project/dir\.t3\shot.png`,
    },
  ];

  it.each(imageSourceCases)(
    "copies $label so the pasted image keeps its source",
    async ({ markdown, copy, pastedCopy = copy, target, theme }) => {
      setup();
      if (theme !== undefined) appearance.value = theme;
      const hostImageUrl = vi.fn((_path: string) => PIXEL);
      const renderImageMessage = (text: string) =>
        renderMarkdown(
          <HostImageUrlContext value={hostImageUrl}>
            <ChatMarkdown cwd="/tmp/project" text={text} />
          </HostImageUrlContext>,
        );
      const copyAttribute = (container: HTMLElement) =>
        container.querySelector("[data-markdown-copy]")?.getAttribute("data-markdown-copy");

      await using screen = await renderImageMessage(markdown);
      expect(copyAttribute(screen.container)).toBe(copy);
      expect(copiedMarkdown(screen.container)).toBe(`See ${copy} now.`);

      // Pasted back, the image still points at the same file.
      await using pasted = await renderImageMessage(`See ${copy} now.`);
      expect(copyAttribute(pasted.container)).toBe(pastedCopy);
      expect(copiedMarkdown(pasted.container)).toBe(`See ${pastedCopy} now.`);
      expect(new Set(hostImageUrl.mock.calls.map(([path]) => path))).toEqual(
        target === undefined ? new Set() : new Set([target]),
      );
    },
  );

  it.each([
    "See ![a\\*b\\*c](missing.png) now.",
    "See ![the \\`config\\` file](missing.png) now.",
    "See ![x \\~\\~old\\~\\~ y](missing.png) now.",
    "See ![\\_draft\\_ shot](missing.png) now.",
    String.raw`See ![C:\Users\alice\shot_1.png](missing.png) now.`,
    "See ![\\<https://example.com\\> and \\<dev@example.com\\>](missing.png) now.",
    'See <img src="missing.png" alt="&amp;#10; one&#10;&#10;# two"> now.',
    'See <img src="missing.png" alt="Shot" title="one&#13;&#10;&#13;&#10;two"> now.',
    'See ![Shot](<> "my caption") now.',
    "See ![costs \\$a\\$ or \\$b\\$](missing.png) now.",
  ])("copies an image's literal Markdown as text: %s", async (source) => {
    setup();
    settingsOverrides.mathRenderingEnabled = true;
    await using screen = await renderText(source);
    const paragraph = screen.container.querySelector("p")!;
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    const text = chatMarkdownClipboardPayload(selection)?.text;
    // Pasted back, the image reads as it did.
    await using pasted = await renderText(text!);
    expect(pasted.container.querySelector("p")!.textContent).toBe(paragraph.textContent);
  });

  it.each([
    {
      source: "10. First\n11. Second\n12. Third\n\nAfter.",
      from: "Second",
      text: "11. Second\n12. Third\n\nAfter.",
    },
    {
      source: "1. A\n2. B\n7. C\n8. D\n\nAfter.",
      from: "D",
      userMessage: true,
      text: "8. D\n\nAfter.",
    },
    {
      source: "1. Outer\n2. Next\n   1. Inner\n   2. Deeper\n\nAfter.",
      from: "Deeper",
      text: "2. 2. Deeper\n\nAfter.",
    },
    {
      source: "1. Install\n2. Configure\n3. Deploy",
      from: "Configure",
      to: "Deploy",
      text: "2. Configure\n3. Deploy",
    },
    {
      source: "1. A\n2. B\n7. C\n8. D",
      from: "B",
      to: "C",
      userMessage: true,
      text: "2. B\n7. C",
    },
    {
      source: "- Install\n- Configure\n- Deploy",
      from: "Configure",
      to: "Deploy",
      text: "- Configure\n- Deploy",
    },
  ])(
    "copies $text with the markers its list shows",
    async ({ source, from, to, userMessage, text }) => {
      setup();
      await using screen = await renderText(
        source,
        userMessage ? { extensions: USER_MESSAGE } : {},
      );
      const itemText = (shown: string) =>
        [...screen.container.querySelectorAll("li")]
          .flatMap((item) => [...item.childNodes])
          .find((node) => node.nodeType === Node.TEXT_NODE && node.textContent === shown)!;
      const end = to
        ? itemText(to)
        : [...screen.container.querySelectorAll("p")].at(-1)!.firstChild!;
      const range = document.createRange();
      range.setStart(itemText(from), 0);
      range.setEnd(end, end.textContent!.length);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      const payload = chatMarkdownClipboardPayload(selection);
      expect(payload?.text).toBe(text);
      // Rich paste reads back as the same list.
      expect(
        serializeRenderedMarkdownFragment(
          new DOMParser().parseFromString(payload!.html, "text/html").body,
        ),
      ).toBe(text);
    },
  );

  it.each([
    {
      label: "the full table",
      from: "Name",
      to: "20",
      text: "| Name | Role | Score |\n| :--- | :---: | ---: |\n| Alice | Engineer | 10 |\n| Bob | Designer | 20 |",
      cells: 9,
    },
    {
      label: "cells in one row",
      from: "Alice",
      to: "Engineer",
      text: "| Alice | Engineer |\n| :--- | :---: |",
      cells: 2,
    },
    {
      label: "a row whose selection stops at the start of the next row",
      from: "Name",
      to: "Alice",
      skipTo: true,
      text: "| Name | Role | Score |\n| :--- | :---: | ---: |",
      cells: 3,
    },
    {
      label: "one cell whose selection stops at the start of the next cell, as plain text",
      from: "Alice",
      to: "Engineer",
      skipTo: true,
      text: "Alice",
      cells: 0,
    },
    {
      label: "an empty cell the selection ends in",
      source: "| Item | Note |\n| --- | --- |\n| Alpha |  |",
      from: "Item",
      to: "",
      text: "| Item | Note |\n| --- | --- |\n| Alpha |  |",
      cells: 4,
    },
    {
      label: "cells from a middle column into the next row",
      from: "Engineer",
      to: "20",
      text: "|  | Engineer | 10 |\n| :--- | :---: | ---: |\n| Bob | Designer | 20 |",
      cells: 6,
    },
    {
      label: "cells from a middle column into the paragraph after the table",
      source:
        "| Key | Pair | Note |\n| --- | --- | --- |\n| A1 | B1 | C1 |\n| A2 | B2 | C2 |\n\nAfter",
      from: "B1",
      to: "After",
      text: "|  | B1 | C1 |\n| --- | --- | --- |\n| A2 | B2 | C2 |\n\nAfter",
      cells: 6,
    },
    {
      label: "cells from a nested table's second cell into the next outer row",
      source:
        "<table><tr><td><table><tr><td>I1</td><td>I2</td></tr></table></td><td>O1</td></tr><tr><td>O2</td><td>O3</td></tr></table>",
      from: "I2",
      to: "O3",
      text: "| \\| I2 \\| \\| --- \\| | O1 |\n| --- | --- |\n| O2 | O3 |",
      cells: 5,
    },
  ])(
    "copies $label from a rendered table",
    async ({
      source = "| Name | Role | Score |\n| :--- | :---: | ---: |\n| Alice | Engineer | 10 |\n| Bob | Designer | 20 |",
      from,
      to,
      skipTo,
      text,
      cells,
    }) => {
      setup();
      await using screen = await renderText(source);
      const cellNode = (shown: string) => {
        const cell = [...screen.container.querySelectorAll("th, td, p")].find(
          (cell) => cell.textContent === shown,
        )!;
        return cell.firstChild ?? cell;
      };
      const end = cellNode(to);
      const range = document.createRange();
      range.setStart(cellNode(from), 0);
      range.setEnd(end, skipTo ? 0 : end.textContent!.length);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);

      const payload = chatMarkdownClipboardPayload(selection);
      expect(payload?.text).toBe(text);
      const pasted = new DOMParser().parseFromString(payload!.html, "text/html");
      expect(serializeRenderedMarkdownFragment(pasted.body)).toBe(text);
      expect(pasted.querySelectorAll("table th, table td")).toHaveLength(cells);
    },
  );
});

describe("ChatMarkdown editor deep links", () => {
  const hrefs = (container: HTMLElement) =>
    [...container.querySelectorAll("a")].map((link) => link.getAttribute("href"));

  it("keeps local editor file links", async () => {
    setup();
    await using screen = await renderText(
      "[file.md line 3](cursor://file/Users/me/repo/file.md:3) and [same](vscode://file/Users/me/repo/file.md:3:7)",
    );
    expect(hrefs(screen.container)).toEqual([
      "cursor://file/Users/me/repo/file.md:3",
      "vscode://file/Users/me/repo/file.md:3:7",
    ]);
  });

  it("still drops other editor links and unknown schemes", async () => {
    setup();
    await using screen = await renderText(
      "[prompt](cursor://anysphere.cursor-deeplink/prompt?text=hi) [user](cursor://me@file/Users/me/file.md) [unknown](foo://file/Users/me/file.md)",
    );
    expect(screen.container.innerHTML).not.toContain("://");
    expect(hrefs(screen.container).filter(Boolean)).toEqual([]);
  });
});

describe("ChatMarkdown Windows file links", () => {
  const environmentId = EnvironmentId.make("env-windows");
  const renderWindows = (text: string, parseRawHtml: boolean) =>
    renderText(text, {
      cwd: "C:/Users/shawn/project",
      environmentId,
      lineBreaks: !parseRawHtml,
      parseRawHtml,
    });
  const fileHrefs = (container: HTMLElement) =>
    [...container.querySelectorAll(".chat-markdown-file-link")].map((chip) =>
      chip.getAttribute("href"),
    );

  it("still rejects unsafe schemes", async () => {
    setup();
    for (const parseRawHtml of [true, false]) {
      await using screen = await renderWindows(
        "[unsafe](javascript:alert(1)) and [unknown](d:alert(1))",
        parseRawHtml,
      );
      const { container } = screen;
      expect(container.innerHTML).not.toContain("javascript:");
      expect(container.innerHTML).not.toContain("d:alert");
      expect(fileHrefs(container)).toEqual([]);
    }
  });
});

describe("ChatMarkdown inline code paths of another OS", () => {
  const windowsPath = String.raw`C:\Users\alice\Downloads\report.pdf`;
  const posixPath = "/home/alice/notes/plan.md";

  it.each([
    // A Linux host cannot reach `C:\…`; the reply names a file on another machine.
    { host: "host-linux", chips: [posixPath] },
    // Windows reads root paths on its current drive.
    { host: "host-windows", chips: [windowsPath, posixPath] },
    // Older servers do not say, so their chips stay.
    { host: "host-older", chips: [windowsPath, posixPath] },
  ])("links on $host: $chips", async ({ host, chips }) => {
    setup();
    await using screen = await renderText(`See \`${windowsPath}\` and \`${posixPath}\`.`, {
      cwd: host === "host-windows" ? "C:/Users/alice/project" : "/home/alice/project",
      environmentId: EnvironmentId.make(host),
    });
    const { container } = screen;
    await vi.waitFor(() =>
      expect(
        [...container.querySelectorAll(".chat-markdown-file-link")].map((chip) =>
          chip.getAttribute("href"),
        ),
      ).toEqual(chips),
    );
    // An unlinked path still reads as code.
    if (!chips.includes(windowsPath)) {
      expect(container.querySelector("code")?.textContent).toBe(windowsPath);
    }
  });
});

describe("ChatMarkdown copy of file link labels", () => {
  it.each([
    "file:///C:/work/[id]/page.tsx",
    String.raw`file:///C:\work\app\page.tsx`,
    "file:///home/me/[id]/page.tsx",
  ])("copies the label as shown: %s", async (url) => {
    setup();
    await using screen = await renderText(`See <${url}> here`, {
      className: "user-message-markdown",
      lineBreaks: true,
      parseRawHtml: false,
      extensions: { userMessage: true, leadingWhitespace: true },
    });
    const copy = screen.container
      .querySelector("[data-markdown-copy]")
      ?.getAttribute("data-markdown-copy");
    const link = markdownTree(copy ?? "", { singleTilde: false }).children[0];
    const label = (node: unknown): string => {
      const n = node as { value?: string; children?: unknown[] };
      return n.value ?? (n.children ?? []).map(label).join("");
    };
    expect(label(link)).toBe(url);
  });

  it("copies a destination with an unmatched parenthesis that parses back to the file", async () => {
    setup();
    const url = "file:///home/me/a(b/page.tsx";
    await using screen = await renderText(`See <${url}> here`, {
      className: "user-message-markdown",
      lineBreaks: true,
      parseRawHtml: false,
      extensions: { userMessage: true, leadingWhitespace: true },
    });
    const copy = screen.container
      .querySelector("[data-markdown-copy]")
      ?.getAttribute("data-markdown-copy");
    type Node = { tagName?: string; properties?: { href?: unknown }; children?: Node[] };
    const hrefs = (node: Node): unknown[] =>
      node.tagName === "a" ? [node.properties?.href] : (node.children ?? []).flatMap(hrefs);
    expect(hrefs(markdownTree(copy ?? "", { singleTilde: false }) as Node)).toEqual([
      "/home/me/a(b/page.tsx",
    ]);
  });
});

describe("ChatMarkdown copy of line breaks", () => {
  it.each([{ text: "first line\nsecond line", user: true }])(
    "copies each line break once: $text",
    async ({ text, user }) => {
      setup();
      await using screen = await renderText(
        text,
        user
          ? {
              className: "user-message-markdown",
              lineBreaks: true,
              parseRawHtml: false,
              extensions: { userMessage: true, leadingWhitespace: true },
            }
          : undefined,
      );
      const range = document.createRange();
      range.selectNodeContents(screen.container);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);

      expect(chatMarkdownClipboardPayload(selection)?.text).toBe("first line\nsecond line");
    },
  );
});

it("reads a list item's word from its text, not from a formula's TeX beside it", async () => {
  settingsOverrides.mathRenderingEnabled = true;
  const markdown = "- alpha $x$ x";
  await using _screen = await renderMarkdown(
    <div ref={readAloudHighlightRoot("reply")}>
      <ChatMarkdown cwd={undefined} text={markdown} />
    </div>,
  );
  const item = document.querySelector("li")!;
  const last = [...item.childNodes].findLast(
    (node) => node instanceof Text && node.data.includes("x"),
  );
  expect(last && readAloudSourceAt("reply", markdown, last, (last as Text).data.indexOf("x"))).toBe(
    markdown.lastIndexOf("x"),
  );
});
