import { RegistryContext } from "@effect/atom-react";
import {
  AuthStandardClientScopes,
  EnvironmentId,
  ThreadId,
  type AuthSessionState,
} from "@t3tools/contracts";
import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type ConnectionCatalogEntry,
} from "@t3tools/client-runtime/connection";
import { setMarkdownTaskChecked } from "@t3tools/shared/markdownTaskEdits";
import * as Option from "effect/Option";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { type ComponentProps, type ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render, stubGlobal } from "../../test/render";
import "../index.css";
import { environmentCatalog } from "../connection/catalog";
import { environmentSession } from "../state/session";

import ChatMarkdownRenderer from "./ChatMarkdownStream";
import ChatMarkdownCompatibility from "./ChatMarkdown";
import {
  applyReportTheme,
  expectFlywheelReport,
  flywheelReport,
  reportCases,
} from "./ChatMarkdown.test-fixture";
import { canUseMarkdownFileShellActions } from "./chat/MarkdownFileLink.logic";
import {
  hasMarkdownFilePrimaryAction,
  shouldUseMarkdownFileBrowserPrimaryAction,
} from "./markdown/MarkdownLinks";
const markdownEnvironmentId = EnvironmentId.make("markdown-stream-test");
const markdownSession = {
  authenticated: true,
  auth: {
    policy: "loopback-browser",
    bootstrapMethods: ["one-time-token"],
    sessionMethods: ["browser-session-cookie"],
    sessionCookieName: "t3_session",
  },
  scopes: AuthStandardClientScopes,
} satisfies AuthSessionState;
const markdownCatalogEntry: ConnectionCatalogEntry = {
  target: new PrimaryConnectionTarget({
    environmentId: markdownEnvironmentId,
    label: "Markdown test",
    httpBaseUrl: "http://127.0.0.1:20658",
    wsBaseUrl: "ws://127.0.0.1:20658",
  }),
  profile: Option.none(),
  enabled: true,
};

function createMarkdownTestRegistry() {
  return AtomRegistry.make({
    initialValues: [
      Atom.initialValue(
        environmentCatalog.catalogAtom,
        AsyncResult.success({
          isReady: true,
          entries: new Map([[markdownEnvironmentId, markdownCatalogEntry]]),
        }),
        { skipInitialRun: true },
      ),
      Atom.initialValue(
        environmentCatalog.stateAtom(markdownEnvironmentId),
        AsyncResult.success(AVAILABLE_CONNECTION_STATE),
        { skipInitialRun: true },
      ),
      Atom.initialValue(
        environmentSession.sessionStateAtom(markdownEnvironmentId),
        AsyncResult.success(markdownSession),
        { skipInitialRun: true },
      ),
    ],
  });
}
function ChatMarkdown(props: ComponentProps<typeof ChatMarkdownRenderer>) {
  return <ChatMarkdownRenderer {...props} />;
}

async function renderChatMarkdown(element: ReactNode) {
  const registry = createMarkdownTestRegistry();
  const worker = stubGlobal("Worker", undefined);
  // Rerenders keep the provider; dropping it remounted the tree onto an unseeded registry.
  const withRegistry = (node: ReactNode) => (
    <RegistryContext.Provider value={registry}>{node}</RegistryContext.Provider>
  );
  try {
    const screen = await render(withRegistry(element));
    return {
      ...screen,
      rerender: (node: ReactNode) => screen.rerender(withRegistry(node)),
      async [Symbol.asyncDispose]() {
        try {
          await screen[Symbol.asyncDispose]();
        } finally {
          registry.dispose();
          worker[Symbol.dispose]();
        }
      },
    };
  } catch (error) {
    registry.dispose();
    worker[Symbol.dispose]();
    throw error;
  }
}

async function waitForMarkdown(root: ParentNode, expectedText?: string) {
  await vi.waitFor(() => {
    if (root.querySelector("[data-markdown-error]")) {
      throw new Error("ChatMarkdown compilation failed");
    }
    expect(root.querySelector("[data-markdown-pending]")).toBeNull();
    if (expectedText !== undefined) {
      expect(root.querySelector('[data-t3-part="markdown"]')?.textContent).toContain(expectedText);
    }
  });
}

async function renderChatMarkdownMarkup(element: ReactNode, expectedText?: string) {
  await using screen = await renderChatMarkdown(element);
  await waitForMarkdown(screen.container, expectedText);
  return screen.container.innerHTML;
}

async function renderChatMarkdownDocument(element: ReactNode, expectedText?: string) {
  return new DOMParser().parseFromString(
    await renderChatMarkdownMarkup(element, expectedText),
    "text/html",
  );
}

const trainingWidget = [
  '<Widget title="Training progress">',
  '<Metric label="Accuracy" value="94.2%" delta="+3.1%" />',
  '<LineChart data={[{"label":"Start","value":80},{"label":"End","value":94.2}]} format="percent" />',
  "<Progress value={72} />",
  "</Widget>",
].join("\n\n");

it.each([false, true])(
  "renders one themed data-only report in chat (streaming=%s)",
  async (isStreaming) => {
    const message = (text: string, streaming: boolean) => (
      <ChatMarkdown cwd={undefined} text={text} isStreaming={streaming} />
    );
    const content = `Sample readings\n\n${trainingWidget}\n\n| Check | Result |\n|---|---|\n| Smoke | Passed |\n\nReview the result.`;
    await using screen = await renderChatMarkdown(
      message(isStreaming ? "Sample readings" : content, isStreaming),
    );
    if (isStreaming) await screen.rerender(message(content, true));
    const report = () => screen.container.querySelector("iframe")?.contentDocument;
    await vi.waitFor(() => {
      expect(report()?.body.textContent).toContain("Accuracy");
      expect(report()?.body.textContent).toContain("+3.1%");
      expect(report()?.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe(
        "72",
      );
      expect(report()?.querySelector('[role="slider"]')?.getAttribute("aria-valuetext")).toBe(
        "End: 94.2%",
      );
    });
    await vi.waitFor(() =>
      expect(screen.container.querySelector("tbody td")?.textContent).toBe("Smoke"),
    );
    expect(screen.container.querySelectorAll("iframe")).toHaveLength(1);
    expect(report()?.querySelector("iframe")).toBeNull();
    expect(report()?.documentElement.style.getPropertyValue("--widget-accent")).not.toBe("");
    const frame = screen.container.querySelector("iframe");
    if (!frame) throw new Error("Missing report");
    await vi.waitFor(() => {
      const body = frame.contentDocument?.body;
      if (!body) throw new Error("Missing report content");
      expect(body.scrollWidth).toBeLessThanOrEqual(frame.clientWidth + 1);
      expect(body.getBoundingClientRect().height).toBeLessThanOrEqual(frame.clientHeight + 1);
    });
    if (import.meta.env.VITE_CAPTURE_WIDGETS === "1") {
      await screen.getByTitle(frame.title).screenshot({
        path: `../../../../.parity-shots/report-${isStreaming ? "live" : "snapshot"}.png`,
      });
    }
    if (isStreaming) {
      await screen.rerender(message(content, false));
      await waitForMarkdown(screen.container, "Review the result.");
      expect(report()?.body.textContent).toContain("94.2%");
    }
  },
);

it("keeps the colors of a code line while more of it streams in", async () => {
  const code = "const height = heights.get(key) ?? 0;\nconst total = height + 1;";
  const message = (length: number) => (
    <ChatMarkdown cwd={undefined} text={`\`\`\`ts\n${code.slice(0, length)}`} isStreaming />
  );
  await using screen = await renderChatMarkdown(message(5));
  const plainAgain: string[] = [];
  const colored = new Set<string>();
  using cleanup = new DisposableStack();
  const observer = cleanup.adopt(
    new MutationObserver(() => {
      for (const line of screen.container.querySelectorAll<HTMLElement>("[data-line]")) {
        const text = line.textContent;
        if (!text) continue;
        if (line.querySelector("[style]")) colored.add(line.dataset.line!);
        else if (colored.has(line.dataset.line!)) plainAgain.push(text);
      }
    }),
    (active) => active.disconnect(),
  );
  observer.observe(screen.container, { childList: true, characterData: true, subtree: true });
  for (let length = 6; length <= code.length; length += 1) {
    await screen.rerender(message(length));
    await vi.waitFor(() =>
      expect(screen.container.querySelector("pre")?.textContent.trimEnd()).toBe(
        code.slice(0, length).trimEnd(),
      ),
    );
  }
  await vi.waitFor(() => expect([...colored]).toEqual(["1", "2"]));
  expect(plainAgain).toEqual([]);
});

it("keeps code samples literal and does not run expressions from chat widget props", async () => {
  const text = [
    "```jsx",
    trainingWidget,
    "```",
    "",
    "<Progress value={window.innerWidth} />",
    "",
    '<Progress value={25} onClick="not allowed" />',
    "",
    '<Metric label="Tokens" value={22} trend={[4,0,-1]} href="/surprise" />',
    "",
    "After preview",
  ].join("\n");
  await using screen = await renderChatMarkdown(<ChatMarkdown cwd={undefined} text={text} />);
  await waitForMarkdown(screen.container, "After preview");
  expect(screen.container.querySelector("pre")?.textContent).toContain("Training progress");
  expect(screen.container.querySelector("iframe")).toBeNull();
});

it("groups adjacent readings and renders a trend without paragraph breaks", async () => {
  const text =
    '<Widget title="Throughput"><Metric label="Today" value={53} trend={[10,0,-1,53]} /><Metric label="Yesterday" value={28} /></Widget>';
  await using screen = await renderChatMarkdown(<ChatMarkdown cwd={undefined} text={text} />);
  await vi.waitFor(() => {
    const doc = screen.container.querySelector("iframe")?.contentDocument;
    expect(doc?.querySelectorAll(".smx-metric")).toHaveLength(2);
    expect(doc?.querySelector(".smx-metric svg")).not.toBeNull();
    expect(doc?.querySelector(".smx-metric + .smx-metric")).not.toBeNull();
  });
});

it("does not turn inert, inline or user-provided sample text into interactive widgets", async () => {
  const text = `${trainingWidget}\n\nEnd of sample`;
  await using screen = await renderChatMarkdown(
    <ChatMarkdown cwd={undefined} text={text} extensions={{ userMessage: true }} />,
  );
  await waitForMarkdown(screen.container, "End of sample");
  expect(screen.container.querySelector("iframe")).toBeNull();
  for (const props of [
    { inline: true },
    { extensions: { inert: true } },
    { parseRawHtml: false },
  ]) {
    await screen.rerender(<ChatMarkdown cwd={undefined} text={text} {...props} />);
    await waitForMarkdown(screen.container, "End of sample");
    expect(screen.container.querySelector("iframe")).toBeNull();
  }
});

it.each(reportCases)(
  "renders the full flywheel report in $mode mode (streaming=$isStreaming)",
  async ({ mode, isStreaming }) => {
    using cleanup = new DisposableStack();
    await applyReportTheme(mode, cleanup);
    const report = (text: string, streaming: boolean) => (
      <ChatMarkdownRenderer
        cwd="/Users/kylemccleary/projects/rl-env-synth"
        threadRef={{ environmentId: markdownEnvironmentId, threadId: ThreadId.make("report") }}
        text={text}
        isStreaming={streaming}
        lineBreaks
      />
    );
    const split = flywheelReport.indexOf("$50.90") + 2;
    await using screen = await renderChatMarkdown(
      report(isStreaming ? flywheelReport.slice(0, split) : flywheelReport, isStreaming),
    );
    if (isStreaming) {
      await waitForMarkdown(screen.container, "Phase 2 Modal Flywheel Campaign");
      await screen.rerender(report(flywheelReport, true));
    }
    await vi.waitFor(() => expectFlywheelReport(screen.container));
    const rule = screen.container.querySelector("hr");
    if (!rule) throw new Error("Missing Markdown divider");
    const divider = getComputedStyle(rule);
    expect(divider.borderTopColor).not.toBe(divider.color);
    if (mode === "dark") {
      const reference = document.createElement("span");
      reference.style.color = "var(--contrast-border)";
      rule.after(reference);
      expect(divider.borderTopColor).toBe(getComputedStyle(reference).color);
      reference.remove();
    }
    if (isStreaming) {
      await screen.rerender(report(flywheelReport, false));
      await vi.waitFor(() => expectFlywheelReport(screen.container));
    }
  },
);

describe("ChatMarkdown compatibility entry point", () => {
  it("renders through KM StreamMDX", async () => {
    const html = await renderChatMarkdownMarkup(
      <ChatMarkdownCompatibility cwd="/tmp/project" text="A **formatted** paragraph." />,
    );

    expect(html).toContain('data-stream-mdx=""');
  });
});

describe("ChatMarkdown bare anchor placeholders", () => {
  it.each(["<A>", "<a>", "<a >", "<a/>", "<A/>", "<a />"])(
    "preserves unmatched %s without linking later blocks",
    async (token) => {
      const text = `- **"From ${token}"** appears in the header.\n\n- **Tests:** cover inheritance.\n\nThe deferred move continues on B.\n\nSee <a href="https://example.com">the link</a>.`;
      const document = await renderChatMarkdownDocument(
        <ChatMarkdown cwd="/tmp/project" text={text} />,
      );

      expect(document.querySelector("strong")?.textContent).toBe(`"From ${token}"`);
      expect([...document.querySelectorAll("a")].map((link) => link.textContent)).toEqual([
        "the link",
      ]);
      expect(document.querySelectorAll("li")).toHaveLength(2);
      expect(
        [...document.querySelectorAll("p")].map((paragraph) => paragraph.textContent),
      ).toContain("The deferred move continues on B.");
    },
  );

  it.each(["</a>  ", "<div>more</div>\n</a>"])(
    "preserves a paired anchor closing in the raw block %s",
    async (closing) => {
      const document = await renderChatMarkdownDocument(
        <ChatMarkdown cwd="/tmp/project" text={`See <a>label\n\n${closing}\n\nfinish`} />,
      );
      expect(document.querySelector("p")?.textContent).toBe("See label");
    },
  );

  it("preserves a paired anchor after comment-looking raw text", async () => {
    const document = await renderChatMarkdownDocument(
      <ChatMarkdown cwd="/tmp/project" text="See <a>label<script><!-- </script> --></a>" />,
    );
    expect(document.querySelector("p")?.textContent).toBe("See label -->");
  });

  it.each(["<!-- </a> -->", '<div title="</a>">more</div>', '<script>"</a>"</script>'])(
    "ignores apparent closing anchors inside %s",
    async (html) => {
      const document = await renderChatMarkdownDocument(
        <ChatMarkdown cwd="/tmp/project" text={`Before <A>.\n\n${html}\n\nAfter.`} />,
      );
      expect(document.querySelector("p")?.textContent).toBe("Before <A>.");
      expect(document.querySelectorAll("a")).toHaveLength(0);
    },
  );

  it("preserves paired HTML anchors, details, markdown links, and inline code", async () => {
    const text =
      'Bare <a>label</a>, <a id="section"></a>, `<A>`, and [docs](https://example.com).\n\n<details><summary>More</summary>Details</details>';
    const document = await renderChatMarkdownDocument(
      <ChatMarkdown cwd="/tmp/project" text={text} />,
    );

    expect([...document.querySelectorAll("a")].map((link) => link.textContent)).toEqual([
      "label",
      "",
      "docs",
    ]);
    expect(document.querySelector("code")?.textContent).toBe("<A>");
    expect(document.querySelector("[data-markdown-details]")?.textContent).toContain("More");
  });
});
describe("ChatMarkdown GitHub alerts", () => {
  it("recognizes a quote marker and removes it from the rendered content", async () => {
    const document = await renderChatMarkdownDocument(
      <ChatMarkdown cwd="/tmp/project" text={"> [!NOTE]\n> The content of the note."} />,
    );
    const alert = document.querySelector('[role="note"]');

    expect(alert?.textContent).toContain("Note");
    expect(alert?.textContent).toContain("The content of the note.");
    expect(alert?.textContent).not.toContain("[!NOTE]");
  });

  it("keeps content after a marker-only paragraph", async () => {
    const document = await renderChatMarkdownDocument(
      <ChatMarkdown
        cwd="/tmp/project"
        text={"> [!WARNING]\n>\n> ### A heading\n>\n> And a paragraph."}
      />,
    );
    const alert = document.querySelector('[role="note"]');

    expect(alert?.textContent).toContain("Warning");
    expect(alert?.textContent).toContain("A heading");
    expect(alert?.textContent).toContain("And a paragraph.");
    expect(alert?.textContent).not.toContain("[!WARNING]");
  });

  it("recognizes alert markers before inline-formatted content", async () => {
    const document = await renderChatMarkdownDocument(
      <ChatMarkdown
        cwd="/tmp/project"
        text={"> [!NOTE]\n> **Medium Risk** Changes live transcript routing."}
      />,
    );
    const alert = document.querySelector('[role="note"]');

    expect(alert?.querySelector("strong")?.textContent).toBe("Medium Risk");
    expect(alert?.textContent).toContain("Changes live transcript routing.");
    expect(alert?.textContent).not.toContain("[!NOTE]");
  });

  it("normalizes alert marker case", async () => {
    const document = await renderChatMarkdownDocument(
      <ChatMarkdown cwd="/tmp/project" text={"> [!important]\n> Read this."} />,
    );
    const alert = document.querySelector('[role="note"]');

    expect(alert?.textContent).toContain("Important");
    expect(alert?.textContent).toContain("Read this.");
  });

  it("leaves a marker followed by same-line text as an ordinary quote", async () => {
    const document = await renderChatMarkdownDocument(
      <ChatMarkdown cwd="/tmp/project" text="> [!NOTE] an ordinary quote" />,
    );
    const markdown = document.querySelector('[data-t3-part="markdown"]');

    expect(markdown?.querySelector('[role="note"]')).toBeNull();
    expect(markdown?.textContent).toContain("[!NOTE] an ordinary quote");
  });

  it("leaves unknown alert markers as ordinary quote text", async () => {
    const document = await renderChatMarkdownDocument(
      <ChatMarkdown cwd="/tmp/project" text={"> [!DANGER]\n> Not one of GitHub's."} />,
    );
    const markdown = document.querySelector('[data-t3-part="markdown"]');

    expect(markdown?.querySelector('[role="note"]')).toBeNull();
    expect(markdown?.textContent).toContain("[!DANGER]");
    expect(markdown?.textContent).toContain("Not one of GitHub's.");
  });
});

describe("ChatMarkdown over-indented list recovery", () => {
  it("recovers same-line excess indentation as list text", async () => {
    const document = await renderChatMarkdownDocument(
      <ChatMarkdown
        cwd="/tmp/project"
        text={`why did you do this?

-       for (const step of rest.steps) {
-           if (step.request.body) {
-               step.request.body = "<redacted>";
-           }
-       }`}
      />,
    );
    const markdown = document.querySelector('[data-t3-part="markdown"]');
    const itemText = [...(markdown?.querySelectorAll("li") ?? [])].map((item) => item.textContent);

    expect(markdown?.querySelector("pre")).toBeNull();
    expect(itemText).toContain("for (const step of rest.steps) {");
    expect(itemText).toContain("if (step.request.body) {");
    expect(itemText.join("\n")).toContain("step.request.body =");
    expect(itemText.join("\n")).toContain("<redacted>");
  });

  it("parses inline Markdown in recovered list content", async () => {
    const document = await renderChatMarkdownDocument(
      <ChatMarkdown
        cwd="/tmp/project"
        text="-       **important** [docs](https://example.com) use `inline code`, not ~~plain text~~"
      />,
    );
    const markdown = document.querySelector('[data-t3-part="markdown"]');

    expect(markdown?.querySelector("strong")?.textContent).toBe("important");
    expect(markdown?.querySelector('a[href="https://example.com"]')?.textContent).toBe("docs");
    expect(markdown?.querySelector("code")?.textContent).toBe("inline code");
    expect(markdown?.querySelector("del")?.textContent).toBe("plain text");
  });

  it("keeps inline Markdown in a paragraph that follows a list", async () => {
    const document = await renderChatMarkdownDocument(
      <ChatMarkdown
        cwd="/tmp/project"
        text={"- one\n- two\n\nwe should ***heavily*** use `inline code` here"}
      />,
    );
    const paragraph = document.querySelector('[data-t3-part="markdown"] ul + p');

    expect(paragraph?.querySelector("strong")?.textContent).toBe("heavily");
    expect(paragraph?.querySelector("code")?.textContent).toBe("inline code");
    expect(paragraph?.textContent).not.toContain("*");
  });

  it("preserves recovered blocks separated by blank lines", async () => {
    const document = await renderChatMarkdownDocument(
      <ChatMarkdown
        cwd="/tmp/project"
        text={`-       **first block**

        [second block](https://example.com)`}
      />,
    );
    const markdown = document.querySelector('[data-t3-part="markdown"]');

    expect(markdown?.querySelector("strong")?.textContent).toBe("first block");
    expect(markdown?.querySelector('a[href="https://example.com"]')?.textContent).toBe(
      "second block",
    );
  });

  it("recursively recovers nested lists in a list item's tail", async () => {
    const document = await renderChatMarkdownDocument(
      <ChatMarkdown
        cwd="/tmp/project"
        text={`-       first block

        -       nested block`}
      />,
    );
    const markdown = document.querySelector('[data-t3-part="markdown"]');
    const outerItem = markdown?.querySelector("li");

    expect(markdown?.querySelector("pre")).toBeNull();
    expect(outerItem?.querySelector("ul li")?.textContent).toContain("nested block");
  });

  it("preserves fenced code inside list items", async () => {
    const document = await renderChatMarkdownDocument(
      <ChatMarkdown
        cwd="/tmp/project"
        text={`- \`\`\`ts
  const value = 1;
  \`\`\``}
      />,
    );
    const code = document.querySelector("li pre code");

    expect(code?.textContent).toContain("const value = 1;");
  });

  it("preserves indented code that begins below the list marker", async () => {
    const document = await renderChatMarkdownDocument(
      <ChatMarkdown
        cwd="/tmp/project"
        text={`-
      const value = 1;`}
      />,
    );
    const code = document.querySelector("li pre code");

    expect(code?.textContent).toBe("const value = 1;");
  });

  it("preserves same-line code blocks without excess indentation", async () => {
    const document = await renderChatMarkdownDocument(
      <ChatMarkdown cwd="/tmp/project" text="-     const value = 1;" />,
    );
    const code = document.querySelector("li pre code");

    expect(code?.textContent).toBe("const value = 1;");
  });
});

describe("ChatMarkdown context references", () => {
  it("renders text and image references through the chip renderer, with readable fallback", async () => {
    const text =
      "See [Terminal output](t3-context://v1/terminal/term-1) and ![Error image](t3-context://v1/image/img-1).";
    await using screen = await renderChatMarkdown(
      <ChatMarkdown
        cwd={undefined}
        text={text}
        renderContextReference={({ kind, label }) => (
          <button>
            {kind}: {label}
          </button>
        )}
      />,
    );
    await waitForMarkdown(screen.container, "Terminal output");

    expect(
      Array.from(screen.container.querySelectorAll("button"), (button) => button.textContent),
    ).toEqual(["terminal: Terminal output", "image: Error image"]);
    expect(screen.container.querySelectorAll("img")).toHaveLength(0);
    expect(screen.container.querySelectorAll("a")).toHaveLength(0);

    await screen.rerender(<ChatMarkdown cwd={undefined} text={text} />);
    await waitForMarkdown(screen.container, "Terminal output");
    const markdown = screen.container.querySelector('[data-t3-part="markdown"]');
    expect(markdown?.textContent).toContain("Error image");
    expect(markdown?.textContent).not.toContain("term-1");
    expect(screen.container.querySelectorAll("img")).toHaveLength(0);
  });

  it("reads formatted context labels through nested markup instead of the context id", async () => {
    await using screen = await renderChatMarkdown(
      <ChatMarkdown
        cwd={undefined}
        text="See [**Bold** `code`](t3-context://v1/terminal/term-1)."
        renderContextReference={({ kind, label }) => (
          <button>
            {kind}: {label}
          </button>
        )}
      />,
    );
    await waitForMarkdown(screen.container);

    expect(
      Array.from(screen.container.querySelectorAll("button"), (button) => button.textContent),
    ).toEqual(["terminal: Bold code"]);
  });
});
describe("ChatMarkdown favicon privacy", () => {
  it("suppresses private link images while preserving public links across updates", async () => {
    const markdown = (url: string) => <ChatMarkdown cwd="/tmp/project" text={`[Link](${url})`} />;
    await using screen = await renderChatMarkdown(markdown("https://example.com"));
    await waitForMarkdown(screen.container);
    expect(screen.container.querySelectorAll("img")).toHaveLength(1);
    expect(screen.container.querySelector("img")?.getAttribute("src")).toBe(
      "https://www.google.com/s2/favicons?domain=example.com&sz=32",
    );

    // The previous snapshot stays visible while a changed text recompiles; assert on the new one.
    const rerenderLink = async (url: string) => {
      await screen.rerender(markdown(url));
      await vi.waitFor(() => {
        const href = screen.container.querySelector<HTMLAnchorElement>("a[href]")?.href;
        expect(href).toBe(new URL(url).href);
      });
    };
    for (const url of ["http://192.168.1.10:8080", "http://localhost:3000", "http://home.arpa"]) {
      await rerenderLink(url);
      expect(screen.container.querySelectorAll("img")).toHaveLength(0);
    }

    await rerenderLink("https://example.com");
    expect(screen.container.querySelectorAll("img")).toHaveLength(1);

    await rerenderLink("https://github.com/pingdotgg/t3code/pull/1");
    expect(screen.container.querySelectorAll("img")).toHaveLength(0);
    expect(screen.container.querySelector("a svg")).not.toBeNull();
  });
});

describe("ChatMarkdown bare URLs", () => {
  it("links a bare URL through its port and query, nested URL included", async () => {
    const urls = [
      "http://127.0.0.1:3152/dev/run-curves?preset=dominated&theme=nature",
      "http://127.0.0.1:3152/dev/paper?base=http://127.0.0.1:59410&project=pufferlib/paper",
    ];
    const document = await renderChatMarkdownDocument(
      <ChatMarkdown
        cwd="/tmp/project"
        text={`URLs:\n${urls.map((url) => `- ${url}`).join("\n")}`}
      />,
      "pufferlib/paper",
    );

    expect(
      [...document.querySelectorAll("a")].map((anchor) => anchor.getAttribute("href")),
    ).toEqual(urls);
  });
});

describe("ChatMarkdown SVG graphics", () => {
  const svg =
    '<svg id="model-svg" viewBox="0 0 10 20" onload="alert(1)"><title>Box</title><script>alert(2)</script><foreignObject><div>x</div></foreignObject><rect width="10" height="20"/></svg>';

  it.each([svg, `\`\`\`svg\n${svg}\n\`\`\``])(
    "isolates a completed graphic and toggles its source: %s",
    async (source) => {
      const expand = vi.fn();
      await using screen = await renderChatMarkdown(
        <ChatMarkdown
          cwd={undefined}
          text={`${source}\n\nAfter the graphic.`}
          onImageExpand={expand}
        />,
      );
      await waitForMarkdown(screen.container, "After the graphic.");
      expect(screen.container.querySelector("#model-svg, script")).toBeNull();
      const image = screen.container.querySelector('img[alt="Box"]');
      const url = image?.getAttribute("src") ?? "";
      expect(url).toMatch(/^data:image\/svg\+xml/u);
      const decoded = decodeURIComponent(url);
      expect(decoded).toContain('xmlns="http://www.w3.org/2000/svg"');
      expect(decoded).toContain("<rect");
      expect(decoded).not.toMatch(/onload|<script|foreignObject|After the graphic/iu);
      await userEvent.click(screen.getByRole("button", { name: "Expand graphic" }));
      expect(expand).toHaveBeenCalledWith({
        images: [{ src: expect.stringMatching(/^data:image\/svg\+xml/u), name: "SVG graphic" }],
        index: 0,
      });
      await userEvent.click(screen.getByRole("button", { name: "Show code" }));
      expect(screen.container.querySelector("img")).toBeNull();
      expect(screen.container.querySelector("pre")?.textContent).toContain("model-svg");
      await userEvent.click(screen.getByRole("button", { name: "Show graphic" }));
      expect(screen.container.querySelector('img[alt="Box"]')).not.toBeNull();
    },
  );

  it("explains an incomplete SVG in a closed fence and keeps the authored source", async () => {
    const document = await renderChatMarkdownDocument(
      <ChatMarkdown cwd={undefined} text={"```svg\n<svg><rect\n```"} />,
    );
    expect(document.body.textContent).toContain("Unable to render graphic");
    expect(document.querySelector("pre")?.textContent).toContain("<svg><rect");
    expect(document.querySelector("img")).toBeNull();
  });
});

describe("ChatMarkdown Mermaid controls", () => {
  it("uses KM diagram actions and toggles to source code without native copy", async () => {
    const source = "```mermaid\nflowchart TD\n  A --> B\n```";
    await using screen = await renderChatMarkdown(
      <ChatMarkdown cwd="/tmp/project" text={source} />,
    );
    await waitForMarkdown(screen.container);
    expect(screen.getByRole("button", { name: "Show code" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy code" })).toBeTruthy();
    await vi.waitFor(() => {
      expect(screen.container.querySelector(".stream-mdx-mermaid-diagram svg")).not.toBeNull();
    });
    expect(screen.getByRole("button", { name: "Expand diagram" }).query()).not.toBeNull();
    expect(screen.getByRole("button", { name: "Copy diagram code" }).query()).toBeNull();
    expect(
      screen.container.querySelector(".chat-markdown-mermaid")?.getAttribute("data-markdown-copy"),
    ).toBe(source);

    await userEvent.click(screen.getByRole("button", { name: "Show code" }));
    await vi.waitFor(() => {
      expect(screen.getByRole("button", { name: "Show diagram" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Expand diagram" }).query()).toBeNull();
      expect(screen.container.querySelector('[data-t3-part="code"]')?.textContent).toContain(
        "flowchart TD",
      );
    });
  });
});
describe("ChatMarkdown fenced Markdown previews", () => {
  it("toggles a closed Markdown fence between source and a rendered preview", async () => {
    const source = "```markdown\n# Previewed heading\n\n**bold text**\n```";
    await using screen = await renderChatMarkdown(
      <ChatMarkdown cwd="/tmp/project" text={source} previewMarkdownFences />,
    );
    await waitForMarkdown(screen.container);
    expect(screen.getByRole("button", { name: "Preview Markdown" })).toBeTruthy();
    expect(screen.container.querySelector("h1")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Preview Markdown" }));
    await vi.waitFor(() => {
      expect(screen.getByRole("button", { name: "Show code" })).toBeTruthy();
      expect(screen.container.querySelectorAll("h1")).toHaveLength(1);
      expect(screen.container.querySelectorAll("strong")).toHaveLength(1);
    });

    await userEvent.click(screen.getByRole("button", { name: "Show code" }));
    await vi.waitFor(() => {
      expect(screen.getByRole("button", { name: "Preview Markdown" })).toBeTruthy();
      expect(screen.container.querySelector("h1")).toBeNull();
    });
  });

  it("keeps the preview toggle out of non-assistant Markdown by default", async () => {
    const document = await renderChatMarkdownDocument(
      <ChatMarkdown cwd="/tmp/project" text={"```markdown\n# Still source\n```"} />,
      "Still source",
    );

    expect(document.querySelector('button[aria-label="Preview Markdown"]')).toBeNull();
  });
});

it.each([
  { surface: "assistant prose", className: "" },
  { surface: "reasoning trace", className: "thinking-trace" },
])(
  "keeps $surface fallback metrics stable as its block settles",
  async ({ surface, className }) => {
    const text = `First-paint metrics for ${surface}.`;
    const fallbackText = `${text}\n\n[^unused]: keep the synchronous document fallback active.`;
    const message = (currentText: string) => (
      <div className="km-transcript" data-transcript-style="minimal">
        <ChatMarkdown cwd="/tmp/project" text={currentText} className={className} />
      </div>
    );
    await using screen = await renderChatMarkdown(message(fallbackText));
    const fallbackParagraph = screen.container.querySelector("[data-markdown-document] p");
    if (!(fallbackParagraph instanceof HTMLParagraphElement)) {
      throw new Error("Fallback Markdown paragraph was not rendered");
    }
    const fallbackRange = document.createRange();
    fallbackRange.selectNodeContents(fallbackParagraph);
    const fallbackRoot = screen.container.querySelector('[data-t3-part="markdown"]');
    if (!fallbackRoot) throw new Error("Fallback Markdown root was not rendered");
    const fallbackTextTop =
      fallbackRange.getBoundingClientRect().top - fallbackRoot.getBoundingClientRect().top;
    const fallbackBoxHeight = fallbackRoot.getBoundingClientRect().height;

    await screen.rerender(message(text));
    await waitForMarkdown(screen.container, text);
    const settledParagraph = screen.container.querySelector(".markdown-v2-output p");
    if (!(settledParagraph instanceof HTMLParagraphElement)) {
      throw new Error("Settled Markdown paragraph was not rendered");
    }
    const settledRange = document.createRange();
    settledRange.selectNodeContents(settledParagraph);
    const settledRoot = screen.container.querySelector('[data-t3-part="markdown"]');
    if (!settledRoot) throw new Error("Settled Markdown root was not rendered");
    const settledTextTop =
      settledRange.getBoundingClientRect().top - settledRoot.getBoundingClientRect().top;
    const settledBoxHeight = settledRoot.getBoundingClientRect().height;

    expect(Math.abs(settledTextTop - fallbackTextTop)).toBeLessThan(0.5);
    expect(Math.abs(settledBoxHeight - fallbackBoxHeight)).toBeLessThan(0.5);
  },
);

describe("ChatMarkdown streaming", () => {
  it("keeps the last safe blocks until a finished Markdown snapshot is ready", async () => {
    const initialText = "The answer is still arriving.";
    const finalText = `${initialText}\n\n| Step | Result |\n| --- | --- |\n| Read | Ready |\n\nAll checks pass.`;
    const message = (text: string, isStreaming: boolean) => (
      <ChatMarkdown cwd="/tmp/project" text={text} isStreaming={isStreaming} />
    );
    await using screen = await renderChatMarkdown(message(initialText, true));
    await waitForMarkdown(screen.container, initialText);

    let paintedRawTableSyntax = false;
    const observer = new MutationObserver(() => {
      if (screen.container.querySelector('[data-t3-part="markdown"]')?.textContent?.includes("|")) {
        paintedRawTableSyntax = true;
      }
    });
    observer.observe(screen.container, { characterData: true, childList: true, subtree: true });
    await screen.rerender(message(finalText, false));
    await waitForMarkdown(screen.container, "All checks pass.");
    observer.disconnect();

    expect(paintedRawTableSyntax).toBe(false);
    expect(
      Array.from(screen.container.querySelectorAll("tbody td"), (cell) => cell.textContent),
    ).toEqual(["Read", "Ready"]);
  });

  it("keeps fading words in finished blocks and staggers complete table rows", async () => {
    const message = (text: string) => (
      <div className="km-transcript" data-transcript-style="minimal">
        <ChatMarkdown cwd="/tmp/project" text={text} isStreaming streamWordFade />
      </div>
    );
    let text = "Opening";
    await using screen = await renderChatMarkdown(message(text));
    for (const [selector, word, next] of [
      ["p", "Opening", "## Heading"],
      ["h2", "Heading", "- First"],
      ["li", "First", "> Quote"],
      ["blockquote", "Quote", "| Column |\n| --- |\n| Alpha |\n| Beta |"],
    ] as const) {
      await waitForMarkdown(screen.container, word);
      const span = screen.container.querySelector(selector + " .stream-word");
      expect(span?.textContent).toBe(word);
      text += "\n\n" + next;
      await screen.rerender(message(text));
      await waitForMarkdown(
        screen.container,
        next.startsWith("|") ? "Beta" : next.split(" ").at(-1)!,
      );
      expect(screen.container.querySelector(selector + " .stream-word")).toBe(span);
    }
    await waitForMarkdown(screen.container, "Beta");
    const rows = [...screen.container.querySelectorAll("tr")];
    expect(rows.map((row) => row.textContent)).toEqual(["Column", "Alpha", "Beta"]);
    expect(
      getComputedStyle(screen.container.querySelector("li")!, "::marker").animationName,
    ).not.toBe("none");
    const delays = rows.map((row) => Number.parseFloat(getComputedStyle(row).animationDelay));
    expect(delays[1]).toBeGreaterThan(delays[0]!);
    expect(delays[2]).toBeGreaterThan(delays[1]!);
    const control = screen.container.querySelector(".chat-markdown-table-container button")!;
    expect(getComputedStyle(control).visibility).toBe("hidden");
    await screen.rerender(message(text + "\n\nAfter"));
    await waitForMarkdown(screen.container, "After");
    expect(screen.container.querySelector("tbody tr:last-child")).toBe(rows.at(-1));
    expect(getComputedStyle(control).visibility).toBe("visible");
  });

  it.each([
    { surface: "thinking", lineBreaks: true, streamWordFade: true },
    { surface: "reply", lineBreaks: false, streamWordFade: true },
    { surface: "reduced motion", lineBreaks: false, streamWordFade: false },
  ])("keeps settled $surface spans visible while later markup is open", async (options) => {
    const message = (text: string, isStreaming = true) => (
      <ChatMarkdown
        cwd="/tmp/project"
        text={text}
        isStreaming={isStreaming}
        lineBreaks={options.lineBreaks}
        streamWordFade={options.streamWordFade}
      />
    );
    let text = "Check `firstValue` before **saving**. ";
    await using screen = await renderChatMarkdown(message(text));
    await waitForMarkdown(screen.container, "saving");
    const code = screen.container.querySelector("code");
    const strong = screen.container.querySelector("strong");
    expect(code?.textContent).toBe("firstValue");
    expect(strong?.textContent).toBe("saving");

    const context = "More context for this paragraph. ".repeat(20);
    for (const [chunk, visible] of [
      ["Read `secondValue", "secondValue"],
      ["` and **verify", "verify"],
      [`**. ${context}Check \`thirdValue`, "thirdValue"],
      ["` and compare $x", "compare"],
      [`$ ${context.repeat(12)}Check \`pastBudget`, "pastBudget"],
    ] as const) {
      text += chunk;
      await screen.rerender(message(text));
      await waitForMarkdown(screen.container, visible);
      expect(screen.container.querySelector("code")).toBe(code);
      expect(screen.container.querySelector("strong")).toBe(strong);
    }

    await screen.rerender(message(`${text}\` with \`unfinished`, false));
    await waitForMarkdown(screen.container, "`unfinished");
    expect(screen.container.querySelector("code")?.textContent).toBe("firstValue");
  });

  it("matches the static render after appending chunks across Markdown split points", async () => {
    const text = [
      "# Streaming parity",
      "",
      "A **formatted** paragraph with `inline code`.",
      "",
      "- first item",
      "- second item",
      "",
      "> a quoted line",
      "",
      "```ts",
      "const answer = 42;",
      "```",
      "",
      "Final line.",
    ].join("\n");
    const staticDocument = await renderChatMarkdownDocument(
      <ChatMarkdown cwd="/tmp/project" text={text} />,
    );
    const expectedText = staticDocument.querySelector('[data-t3-part="markdown"]')?.textContent;
    if (expectedText === null || expectedText === undefined) {
      throw new Error("Static ChatMarkdown output was not rendered");
    }
    const splitPoints = [
      1,
      text.indexOf("**") + 1,
      text.indexOf("\n-") + 2,
      text.indexOf("```ts") + 4,
      Math.floor(text.length / 2),
      text.length - 1,
    ]
      .filter((point) => point > 0 && point < text.length)
      .filter((point, index, points) => points.indexOf(point) === index)
      .sort((left, right) => left - right);
    await using screen = await renderChatMarkdown(
      <ChatMarkdown cwd="/tmp/project" text="" isStreaming />,
    );
    for (const end of [...splitPoints, text.length]) {
      await screen.rerender(
        <ChatMarkdown cwd="/tmp/project" text={text.slice(0, end)} isStreaming />,
      );
    }
    await screen.rerender(<ChatMarkdown cwd="/tmp/project" text={text} isStreaming={false} />);
    await waitForMarkdown(screen.container, expectedText);
    expect(screen.container.querySelector('[data-t3-part="markdown"]')?.textContent).toBe(
      expectedText,
    );
  });

  it("renders every file link and codespan when history mounts beyond the compiler queue limit", async () => {
    const document = await renderChatMarkdownDocument(
      <>
        {Array.from({ length: 40 }, (_, index) => (
          <section key={index} data-history-message={index}>
            <ChatMarkdown
              cwd="/tmp/project"
              text={`History ${index}: [packet_${index}.md](/tmp/history/packet_${index}.md:12) and \`span_${index}\`.`}
            />
          </section>
        ))}
      </>,
    );
    for (let index = 0; index < 40; index += 1) {
      const message = document.querySelector(`[data-history-message="${index}"]`);
      expect(message?.querySelector("code")?.textContent).toBe(`span_${index}`);
      expect(
        message?.querySelector(".chat-markdown-file-link")?.getAttribute("data-markdown-copy"),
      ).toContain(`/tmp/history/packet_${index}.md:12`);
      expect(message?.textContent).not.toContain(`\`span_${index}\``);
    }
  });
  it("re-parses completed long nested items after streamed chunk boundaries", async () => {
    const path = "/tmp/agent-session-42/docs/a_b.md:18";
    const item = `The **finished emphasis** and \`inline_code\` link to [a_b.md:18](${path}); escaped \\*\\*stars\\*\\* and \`**code text**\` stay literal. ${"completed context ".repeat(36)}`;
    expect(item.length).toBeGreaterThan(512);
    const text = `- Section\n  - ${item}\n  - Follow-up **sibling** and \`tail_code\`.`;
    const assertSemantics = (root: ParentNode) => {
      const markdown = root.querySelector('[data-t3-part="markdown"]');
      expect(markdown).not.toBeNull();
      expect(
        Array.from(markdown?.querySelectorAll("strong") ?? [], (node) => node.textContent),
      ).toEqual(["finished emphasis", "sibling"]);
      expect(
        Array.from(markdown?.querySelectorAll("code") ?? [], (node) => node.textContent),
      ).toEqual(["inline_code", "**code text**", "tail_code"]);
      expect(
        markdown?.querySelector(".chat-markdown-file-link")?.getAttribute("data-markdown-copy"),
      ).toContain(path);
      expect(markdown?.textContent).toContain("completed context completed context");
      expect(markdown?.textContent).toContain("**stars**");
      expect(markdown?.textContent).not.toContain("**finished emphasis**");
      expect(markdown?.textContent).not.toContain("`inline_code`");
      expect(markdown?.textContent).not.toContain(`[a_b.md:18](${path})`);
    };
    const snapshot = await renderChatMarkdownDocument(
      <ChatMarkdown cwd="/tmp/project" text={text} />,
    );
    assertSemantics(snapshot);

    const itemStart = text.indexOf(item);
    const strongOpen = text.indexOf("**", itemStart);
    const strongClose = text.indexOf("**", strongOpen + 2);
    const codeOpen = text.indexOf("`", itemStart);
    const codeClose = text.indexOf("`", codeOpen + 1);
    const linkStart = text.indexOf("[a_b.md:18]", itemStart);
    const linkEnd = text.indexOf("](", linkStart);
    const lineSelector = text.indexOf(":18", linkStart);
    const delimiterSplitPoints = [
      strongOpen + 1,
      strongOpen + 2,
      strongClose + 1,
      strongClose + 2,
      codeOpen,
      codeOpen + 1,
      codeClose,
      codeClose + 1,
      linkStart + 1,
      linkEnd + 1,
      linkEnd + 2,
      text.indexOf("_", linkStart) + 1,
      lineSelector + 2,
      itemStart + 511,
      itemStart + 512,
      itemStart + 513,
      text.length - 1,
    ]
      .filter((point) => point > 0 && point < text.length)
      .filter((point, index, points) => points.indexOf(point) === index)
      .sort((left, right) => left - right);

    for (const chunkEnds of [[text.length], delimiterSplitPoints]) {
      await using screen = await renderChatMarkdown(
        <ChatMarkdown cwd="/tmp/project" text="" isStreaming />,
      );
      for (const end of [...chunkEnds, text.length]) {
        await screen.rerender(
          <ChatMarkdown cwd="/tmp/project" text={text.slice(0, end)} isStreaming />,
        );
      }
      await screen.rerender(<ChatMarkdown cwd="/tmp/project" text={text} isStreaming={false} />);
      await vi.waitFor(() => assertSemantics(screen.container));
    }
  });

  it("runs only a complete single-line shell block after a click", async () => {
    const onRunShellCommand = vi.fn();
    const message = (text: string, isStreaming = false) => (
      <ChatMarkdown
        cwd="/tmp/project"
        text={text}
        isStreaming={isStreaming}
        onRunShellCommand={onRunShellCommand}
      />
    );
    await using screen = await renderChatMarkdown(message("```bash\necho hello\n```", true));
    await waitForMarkdown(screen.container, "echo hello");
    expect(screen.getByRole("button", { name: "Run in terminal" }).query()).toBeNull();

    await screen.rerender(message("```bash\necho hello\n```"));
    await waitForMarkdown(screen.container, "echo hello");
    await userEvent.click(screen.getByRole("button", { name: "Run in terminal" }));
    expect(onRunShellCommand).toHaveBeenCalledExactlyOnceWith("echo hello");

    for (const text of [
      "~~~bash\necho tilde\n~~~",
      "> ```bash\n> echo quote\n> ```",
      "````bash\necho four\n````",
    ]) {
      await screen.rerender(message(text));
      const expectedText = text.includes("tilde")
        ? "echo tilde"
        : text.includes("quote")
          ? "echo quote"
          : "echo four";
      await waitForMarkdown(screen.container, expectedText);
      expect(screen.container.querySelector('[data-t3-part="markdown"]')?.textContent).toContain(
        expectedText,
      );
      expect(screen.getByRole("button", { name: "Run in terminal" })).toBeTruthy();
    }

    for (const text of [
      "```bash\necho one\necho two\n```",
      "```typescript\necho hello\n```",
      "```bash\n\n```",
      "```bash\necho hello\n\n```",
      "```bash\necho hello\\\n```",
      "```bash\necho safe \u202e#\n```",
      "```bash\necho incomplete",
      "~~~bash\necho incomplete",
      "````bash\necho incomplete\n```",
      '<pre><code class="language-bash">echo html</code></pre>',
    ]) {
      const previousText = screen.container.querySelector('[data-t3-part="markdown"]')?.textContent;
      const expectedText = text.includes("echo one")
        ? "echo one"
        : text.includes("typescript")
          ? "echo hello"
          : text.includes("echo safe")
            ? "echo safe"
            : text.includes("incomplete")
              ? "echo incomplete"
              : text.includes("echo html")
                ? "echo html"
                : undefined;
      await screen.rerender(message(text));
      if (expectedText === undefined) {
        await vi.waitFor(() =>
          expect(screen.container.querySelector('[data-t3-part="markdown"]')?.textContent).not.toBe(
            previousText,
          ),
        );
      } else {
        await waitForMarkdown(screen.container, expectedText);
        expect(screen.container.querySelector('[data-t3-part="markdown"]')?.textContent).toContain(
          expectedText,
        );
      }
      expect(screen.getByRole("button", { name: "Run in terminal" }).query()).toBeNull();
    }
  });

  it("keeps code controls and wrapping available when streamed code changes", async () => {
    await using screen = await renderChatMarkdown(
      <ChatMarkdown cwd="/tmp/project" text={"```text\ninitial\n```"} isStreaming />,
    );
    await waitForMarkdown(screen.container, "initial");
    const codeBlock = screen.container.querySelector('[data-language="text"]');
    const initialWrap = codeBlock?.getAttribute("data-wrap") === "true";
    const wrapLabel = initialWrap ? "Disable line wrap" : "Wrap lines";
    await userEvent.click(screen.getByRole("button", { name: wrapLabel }));

    await screen.rerender(
      <ChatMarkdown cwd="/tmp/project" text={"```text\nrecovered\n```"} isStreaming />,
    );
    await waitForMarkdown(screen.container, "recovered");
    const updatedCodeBlock = screen.container.querySelector('[data-language="text"]');

    expect(updatedCodeBlock?.textContent).toContain("recovered");
    expect(updatedCodeBlock?.getAttribute("data-wrap")).toBe(String(!initialWrap));
    expect(
      screen.getByRole("button", { name: initialWrap ? "Wrap lines" : "Disable line wrap" }),
    ).toBeTruthy();
  });
  it("preserves code controls and details while streaming text grows", async () => {
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockImplementation(async () => {});
    const text = [
      "```text",
      "First code block",
      "```",
      "",
      "<details><summary>More</summary>",
      "",
      "Details content",
      "",
      "</details>",
      "",
      "Streaming reply",
    ].join("\n");

    try {
      await using screen = await renderChatMarkdown(
        <ChatMarkdown cwd="/tmp/project" text={text} isStreaming />,
      );
      await waitForMarkdown(screen.container, "Streaming reply");
      const codeBlock = screen.container.querySelector('[data-language="text"]');
      const initialWrap = codeBlock?.getAttribute("data-wrap") === "true";
      const wrapLabel = initialWrap ? "Disable line wrap" : "Wrap lines";
      await userEvent.click(screen.getByRole("button", { name: wrapLabel }));
      await userEvent.click(screen.getByRole("button", { name: "Copy code" }));
      await userEvent.click(screen.getByRole("button", { name: "More" }));
      await vi.waitFor(() => {
        expect(
          screen.container
            .querySelector("[data-markdown-details]")
            ?.getAttribute("data-markdown-details-open"),
        ).toBe("true");
      });
      expect(writeText).toHaveBeenCalledWith("First code block\n");

      for (let index = 0; index < 10; index += 1) {
        await screen.rerender(
          <ChatMarkdown cwd="/tmp/project" text={`${text} ${index}`} isStreaming />,
        );
        await waitForMarkdown(screen.container, "Streaming reply");
      }

      const currentCodeBlock = screen.container.querySelector('[data-language="text"]');
      expect(currentCodeBlock?.textContent).toContain("First code block");
      expect(currentCodeBlock?.getAttribute("data-wrap")).toBe(String(!initialWrap));
      expect(
        screen.container
          .querySelector("[data-markdown-details]")
          ?.getAttribute("data-markdown-details-open"),
      ).toBe("true");
      const updatedText = text.replace("First code block", "Updated code block");
      await screen.rerender(<ChatMarkdown cwd="/tmp/project" text={updatedText} isStreaming />);
      await waitForMarkdown(screen.container, "Updated code block");
      await userEvent.click(screen.getByRole("button", { name: /Copy code|Copied/ }));
      await vi.waitFor(() => expect(writeText).toHaveBeenLastCalledWith("Updated code block\n"));
    } finally {
      writeText.mockRestore();
    }
  });
  it("copies bare fenced code blocks without fence markers or list indentation", async () => {
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockImplementation(async () => {});
    const text = [
      "1. First item.",
      "2. Run this on the VPS:",
      "",
      "   ```",
      "   gcloud auth login --no-launch-browser",
      "   ```",
      "",
      "~~~",
      "echo bare-tilde",
      "~~~",
    ].join("\n");

    try {
      await using screen = await renderChatMarkdown(
        <ChatMarkdown cwd="/tmp/project" text={text} />,
      );
      await waitForMarkdown(screen.container, "echo bare-tilde");
      const copyButtons = screen.container.querySelectorAll<HTMLButtonElement>(
        'button[aria-label="Copy code"]',
      );
      expect(copyButtons.length).toBe(2);

      await userEvent.click(copyButtons.item(0));
      await vi.waitFor(() =>
        expect(writeText).toHaveBeenNthCalledWith(1, "gcloud auth login --no-launch-browser\n"),
      );

      await userEvent.click(copyButtons.item(1));
      await vi.waitFor(() => expect(writeText).toHaveBeenNthCalledWith(2, "echo bare-tilde\n"));
    } finally {
      writeText.mockRestore();
    }
  });
  it("edits the current task text and marker after reusing a renderer", async () => {
    let editedText = "- [ ] First\n- [ ] Second";
    const onTaskListChange = ({
      markerOffset,
      checked,
    }: {
      readonly markerOffset: number;
      readonly checked: boolean;
    }) => {
      editedText = setMarkdownTaskChecked(editedText, markerOffset, checked);
    };
    await using screen = await renderChatMarkdown(
      <ChatMarkdown cwd="/tmp/project" text={editedText} onTaskListChange={onTaskListChange} />,
    );
    await waitForMarkdown(screen.container, "Second");
    editedText = "- [ ] A longer first task\n- [ ] Second";
    await screen.rerender(
      <ChatMarkdown cwd="/tmp/project" text={editedText} onTaskListChange={onTaskListChange} />,
    );
    await waitForMarkdown(screen.container, "A longer first task");

    const checkboxes =
      screen.container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    const secondTask = checkboxes.item(1);
    if (!secondTask) throw new Error("Expected a second task checkbox");
    await userEvent.click(secondTask);
    expect(editedText).toBe("- [ ] A longer first task\n- [x] Second");
    await screen.rerender(
      <ChatMarkdown cwd="/tmp/project" text={editedText} onTaskListChange={onTaskListChange} />,
    );
    await vi.waitFor(() => {
      expect(
        screen.container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]').item(1)
          ?.checked,
      ).toBe(true);
    });
  });
});

describe("canUseMarkdownFileShellActions", () => {
  const environmentId = EnvironmentId.make("environment-1");

  it("allows editor and file manager actions for local environments", () => {
    expect(canUseMarkdownFileShellActions(environmentId, "local-exec", true)).toBe(true);
  });

  it("hides shell actions until the environment mode is resolved", () => {
    expect(canUseMarkdownFileShellActions(environmentId, "local-exec", false)).toBe(false);
  });

  it("hides editor and file manager actions for remote environments", () => {
    expect(canUseMarkdownFileShellActions(environmentId, "remote-links", true)).toBe(false);
    expect(canUseMarkdownFileShellActions(environmentId, "remote-unavailable", true)).toBe(false);
  });

  it("hides shell actions when no environment owns the markdown", () => {
    expect(canUseMarkdownFileShellActions(null, "local-exec", true)).toBe(false);
  });
});

describe("hasMarkdownFilePrimaryAction", () => {
  it("keeps the chip interactive when an editor, browser, or panel can open it", () => {
    expect(
      hasMarkdownFilePrimaryAction({
        canOpenInEditor: true,
        canOpenInBrowser: false,
        canOpenInPanel: false,
      }),
    ).toBe(true);
    expect(
      hasMarkdownFilePrimaryAction({
        canOpenInEditor: false,
        canOpenInBrowser: true,
        canOpenInPanel: false,
      }),
    ).toBe(true);
    expect(
      hasMarkdownFilePrimaryAction({
        canOpenInEditor: false,
        canOpenInBrowser: false,
        canOpenInPanel: true,
      }),
    ).toBe(true);
  });

  it("removes the link affordance when no primary action can open the file", () => {
    expect(
      hasMarkdownFilePrimaryAction({
        canOpenInEditor: false,
        canOpenInBrowser: false,
        canOpenInPanel: false,
      }),
    ).toBe(false);
  });
});

describe("ChatMarkdown skill chips", () => {
  it("updates digit-leading skill labels when discovered skills change", async () => {
    const text = "Use $2spec with a $20k budget.";
    await using screen = await renderChatMarkdown(<ChatMarkdown cwd="/tmp/project" text={text} />);
    await waitForMarkdown(screen.container);
    const labels = (label: string) =>
      Array.from(screen.container.querySelectorAll("span"), (node) => node.textContent).filter(
        (value) => value === label,
      );
    expect(labels("2Spec")).toHaveLength(0);

    const skills = [
      { name: "2spec", path: "/skills/2spec", enabled: true, displayName: "2Spec" },
      { name: "20k", path: "/skills/20k", enabled: true, displayName: "MoneySkill" },
    ];
    await screen.rerender(<ChatMarkdown cwd="/tmp/project" text={text} skills={skills} />);
    await vi.waitFor(() => expect(labels("2Spec")).toHaveLength(1));
    expect(labels("MoneySkill")).toHaveLength(0);

    await screen.rerender(<ChatMarkdown cwd="/tmp/project" text={text} skills={[]} />);
    await vi.waitFor(() => expect(labels("2Spec")).toHaveLength(0));
  });
});

describe("ChatMarkdown file option chips", () => {
  it("keeps the fallback button text selectable", async () => {
    const html = await renderChatMarkdownMarkup(
      <ChatMarkdown cwd="/tmp/project" text="[Source](/tmp/project/src/main.ts)" />,
    );

    expect(html).toContain("<button");
    expect(html).toContain('aria-haspopup="menu"');
    expect(html).toContain("select-text");
  });

  it.each([true, false])(
    "renders Codex file citations as file chips with parseRawHtml=%s",
    async (parseRawHtml) => {
      const document = await renderChatMarkdownDocument(
        <ChatMarkdown
          cwd="/tmp/project"
          text={
            'Created :codex-file-citation{path="/tmp/project/outputs/report.xlsx" purpose="output"}.'
          }
          lineBreaks={!parseRawHtml}
          parseRawHtml={parseRawHtml}
        />,
      );
      const markdown = document.querySelector('[data-t3-part="markdown"]');
      const chip = markdown?.querySelector(".chat-markdown-file-link");

      expect(markdown?.textContent).not.toContain("codex-file-citation");
      expect(chip).not.toBeNull();
      expect([
        "[report.xlsx](/tmp/project/outputs/report.xlsx)",
        "[report.xlsx](</tmp/project/outputs/report.xlsx>)",
      ]).toContain(chip?.getAttribute("data-markdown-copy"));
      expect(markdown?.textContent).toContain("report.xlsx");
    },
  );

  it("leaves an unfinished streaming citation visible until it is complete", async () => {
    const html = await renderChatMarkdownMarkup(
      <ChatMarkdown
        cwd="/tmp/project"
        text={'Created :codex-file-citation{path="/tmp/project/outputs/report.xlsx"'}
        isStreaming
      />,
      ":codex-file-citation",
    );

    expect(html).toContain(":codex-file-citation");
    expect(html).not.toContain("chat-markdown-file-link");
  });

  it("leaves malformed and similarly named file directives literal", async () => {
    for (const text of [
      ':codex-file-citation{purpose="output"}',
      ':codex-file-citation-extra{path="/tmp/project/outputs/report.xlsx"}',
    ]) {
      const document = await renderChatMarkdownDocument(
        <ChatMarkdown cwd="/tmp/project" text={text} />,
      );
      const markdown = document.querySelector('[data-t3-part="markdown"]');

      expect(markdown?.textContent).toContain(text);
      expect(markdown?.querySelector(".chat-markdown-file-link")).toBeNull();
    }
  });

  it("preserves Codex file citation examples inside code", async () => {
    const directive = ':codex-file-citation{path="/tmp/project/outputs/report.xlsx"}';
    const html = await renderChatMarkdownMarkup(
      <ChatMarkdown
        cwd="/tmp/project"
        text={`Example: \`${directive}\`\n\n\`\`\`text\n${directive}\n\`\`\``}
      />,
    );

    expect(html.match(/:codex-file-citation/g)).toHaveLength(2);
    expect(html).not.toContain("chat-markdown-file-link");
  });

  it("preserves escaped Codex file citations as literal text", async () => {
    const html = await renderChatMarkdownMarkup(
      <ChatMarkdown
        cwd="/tmp/project"
        text={'Example: \\:codex-file-citation{path="/tmp/project/outputs/report.xlsx"}'}
      />,
    );

    expect(html).toContain(":codex-file-citation");
    expect(html).not.toContain("chat-markdown-file-link");
  });

  it("does not create a nested link for citations inside link text", async () => {
    const directive = ':codex-file-citation{path="/tmp/project/outputs/report.xlsx"}';
    const document = await renderChatMarkdownDocument(
      <ChatMarkdown cwd="/tmp/project" text={`[See ${directive}](https://example.com)`} />,
    );
    const markdown = document.querySelector('[data-t3-part="markdown"]');

    expect(markdown?.textContent).toContain("codex-file-citation");
    expect(markdown?.querySelector(".chat-markdown-file-link")).toBeNull();
  });

  it("renders file citations created by over-indented list recovery", async () => {
    const document = await renderChatMarkdownDocument(
      <ChatMarkdown
        cwd="/tmp/project"
        text={'-       Created :codex-file-citation{path="/tmp/project/outputs/report.xlsx"}'}
      />,
    );
    const markdown = document.querySelector('[data-t3-part="markdown"]');

    expect(markdown?.querySelector("pre")).toBeNull();
    expect(markdown?.textContent).toContain("Created ");
    expect(markdown?.querySelector(".chat-markdown-file-link")).not.toBeNull();
    expect(markdown?.textContent).toContain("report.xlsx");
  });

  it("disambiguates Codex citations with the same basename", async () => {
    const html = await renderChatMarkdownMarkup(
      <ChatMarkdown
        cwd="/tmp/project"
        text={
          'Changed :codex-file-citation{path="/tmp/project/src/index.ts"} and :codex-file-citation{path="/tmp/project/test/index.ts"}.'
        }
      />,
    );

    expect(html).toContain("index.ts · project/src");
    expect(html).toContain("index.ts · project/test");
  });

  it("preserves rejected citations created by over-indented list recovery", async () => {
    const malformed = await renderChatMarkdownDocument(
      <ChatMarkdown
        cwd="/tmp/project"
        text={'Leading text before list.\n\n-       Bad :codex-file-citation{purpose="output"}'}
      />,
    );
    const nestedLink = await renderChatMarkdownDocument(
      <ChatMarkdown
        cwd="/tmp/project"
        text={
          'Leading text before list.\n\n-       [Bad :codex-file-citation{path="/tmp/project/report.xlsx"}](https://example.com)'
        }
      />,
    );
    const malformedMarkdown = malformed.querySelector('[data-t3-part="markdown"]');
    const nestedLinkMarkdown = nestedLink.querySelector('[data-t3-part="markdown"]');

    expect(malformedMarkdown?.querySelector("li")?.textContent).toContain(
      'Bad :codex-file-citation{purpose="output"}',
    );
    expect(nestedLinkMarkdown?.textContent).toContain(
      'Bad :codex-file-citation{path="/tmp/project/report.xlsx"}',
    );
  });
});

const ARTIFACT_TEMPLATE_DIRECTIVE =
  '::artifact-template{skill_name="artifact-template-hello-world" skill_directory="/Users/test/.codex/skills/artifact-template-hello-world" display_name="Hello World" artifact_kind="document"}';

describe("ChatMarkdown artifact-template cards", () => {
  it.each([true, false])(
    "renders the Codex result card with parseRawHtml=%s",
    async (parseRawHtml) => {
      const document = await renderChatMarkdownDocument(
        <ChatMarkdown
          cwd="/tmp/project"
          text={ARTIFACT_TEMPLATE_DIRECTIVE}
          parseRawHtml={parseRawHtml}
          onUseArtifactTemplate={() => undefined}
        />,
      );
      const markdown = document.querySelector('[data-t3-part="markdown"]');
      const card = markdown?.querySelector("[data-chat-markdown-artifact-template]");

      expect(markdown?.textContent).not.toContain("::artifact-template");
      expect(card).not.toBeNull();
      expect(card?.getAttribute("data-artifact-kind")).toBe("document");
      expect(card?.getAttribute("data-markdown-copy")).toBe("Hello World (Document template)\n\n");
      expect(card?.getAttribute("data-skill-name")).toBe("artifact-template-hello-world");
      expect(markdown?.textContent).toContain("Hello World");
      expect(markdown?.textContent).toContain("Document template");
      expect(markdown?.textContent).toContain("Use template");
      expect(markdown?.querySelector("p > div")).toBeNull();
    },
  );

  it("renders a passive card outside a composer-backed timeline", async () => {
    const document = await renderChatMarkdownDocument(
      <ChatMarkdown cwd="/tmp/project" text={ARTIFACT_TEMPLATE_DIRECTIVE} />,
    );
    const markdown = document.querySelector('[data-t3-part="markdown"]');

    expect(markdown?.querySelector("[data-chat-markdown-artifact-template]")).not.toBeNull();
    expect(markdown?.textContent).not.toContain("Use template");
  });

  it("leaves malformed and unfinished artifact-template directives literal", async () => {
    const malformed =
      '::artifact-template{skill_name="artifact-template-hello-world" display_name="Hello World" artifact_kind="document"}';
    const unfinished = ARTIFACT_TEMPLATE_DIRECTIVE.slice(0, -1);

    for (const text of [malformed, unfinished]) {
      const document = await renderChatMarkdownDocument(
        <ChatMarkdown cwd="/tmp/project" text={text} />,
      );
      const markdown = document.querySelector('[data-t3-part="markdown"]');
      expect(markdown?.textContent).toContain("::artifact-template");
      expect(markdown?.querySelector("[data-chat-markdown-artifact-template]")).toBeNull();
    }
  });

  it("leaves escaped and similarly named artifact-template directives literal", async () => {
    for (const text of [
      `\\${ARTIFACT_TEMPLATE_DIRECTIVE}`,
      ARTIFACT_TEMPLATE_DIRECTIVE.replace("::artifact-template", "::artifact-template-extra"),
    ]) {
      const document = await renderChatMarkdownDocument(
        <ChatMarkdown cwd="/tmp/project" text={text} />,
      );
      const markdown = document.querySelector('[data-t3-part="markdown"]');

      expect(markdown?.textContent).toContain("::artifact-template");
      expect(markdown?.querySelector("[data-chat-markdown-artifact-template]")).toBeNull();
    }
  });

  it("preserves artifact-template examples inside code", async () => {
    const document = await renderChatMarkdownDocument(
      <ChatMarkdown
        cwd="/tmp/project"
        text={`\`${ARTIFACT_TEMPLATE_DIRECTIVE}\`\n\n\`\`\`text\n${ARTIFACT_TEMPLATE_DIRECTIVE}\n\`\`\``}
      />,
    );
    const markdown = document.querySelector('[data-t3-part="markdown"]');

    expect(markdown?.textContent.match(/::artifact-template/g)).toHaveLength(2);
    expect(markdown?.querySelector("[data-chat-markdown-artifact-template]")).toBeNull();
  });
});

describe("ChatMarkdown heading levels", () => {
  it("exposes headings below the host heading without changing their tags", async () => {
    const document = await renderChatMarkdownDocument(
      <ChatMarkdown
        cwd="/tmp/project"
        text={"# Top\n\n## Section\n\n###### Fine print"}
        headingLevelOffset={3}
      />,
    );

    expect(document.querySelector("h1")?.textContent).toBe("Top");
    expect(document.querySelector("h1")?.getAttribute("data-t3-part")).toBe("heading");
    expect(document.querySelector("h1")?.getAttribute("aria-level")).toBe("4");
    expect(document.querySelector("h2")?.textContent).toBe("Section");
    expect(document.querySelector("h2")?.getAttribute("aria-level")).toBe("5");
    expect(document.querySelector("h6")?.textContent).toBe("Fine print");
    expect(document.querySelector("h6")?.getAttribute("aria-level")).toBe("6");
  });

  it("leaves heading levels alone when the markdown is not nested", async () => {
    const document = await renderChatMarkdownDocument(
      <ChatMarkdown cwd="/tmp/project" text="# Top" />,
    );
    const heading = document.querySelector("h1");

    expect(heading?.getAttribute("data-t3-part")).toBe("heading");
    expect(heading?.hasAttribute("aria-level")).toBe(false);
    expect(heading?.textContent).toBe("Top");
  });
});

describe("shouldUseMarkdownFileBrowserPrimaryAction", () => {
  it("uses the browser when it is the only available primary action", () => {
    expect(
      shouldUseMarkdownFileBrowserPrimaryAction({
        iconPath: "/tmp/report.html",
        canOpenInEditor: false,
        canOpenInBrowser: true,
        canOpenInPanel: false,
      }),
    ).toBe(true);
  });

  it("preserves the normal editor and panel defaults for HTML files", () => {
    expect(
      shouldUseMarkdownFileBrowserPrimaryAction({
        iconPath: "/tmp/report.html",
        canOpenInEditor: true,
        canOpenInBrowser: true,
        canOpenInPanel: false,
      }),
    ).toBe(false);
    expect(
      shouldUseMarkdownFileBrowserPrimaryAction({
        iconPath: "/tmp/report.html",
        canOpenInEditor: false,
        canOpenInBrowser: true,
        canOpenInPanel: true,
      }),
    ).toBe(false);
  });

  it("opens PDF files in the file preview panel by default when available", () => {
    expect(
      shouldUseMarkdownFileBrowserPrimaryAction({
        iconPath: "/tmp/report.pdf",
        canOpenInEditor: true,
        canOpenInBrowser: true,
        canOpenInPanel: true,
      }),
    ).toBe(false);
    expect(
      shouldUseMarkdownFileBrowserPrimaryAction({
        iconPath: "/tmp/report.pdf",
        canOpenInEditor: false,
        canOpenInBrowser: true,
        canOpenInPanel: false,
      }),
    ).toBe(true);
  });
});

describe("ChatMarkdown Windows file links", () => {
  const environmentId = markdownEnvironmentId;

  it.each([true, false])("preserves drive paths with parseRawHtml=%s", async (parseRawHtml) => {
    const document = await renderChatMarkdownDocument(
      <ChatMarkdown
        cwd="C:/Users/shawn/project"
        environmentId={environmentId}
        text="[Open](C:/Users/shawn/project/src/main.ts)"
        lineBreaks={!parseRawHtml}
        parseRawHtml={parseRawHtml}
      />,
    );
    const link = document.querySelector('a[href="C:/Users/shawn/project/src/main.ts"]');

    expect(link).not.toBeNull();
    expect(link?.closest(".chat-markdown-file-link")).not.toBeNull();
    expect(link?.textContent).toContain("main.ts");
  });

  it.each([true, false])("normalizes backslashes with parseRawHtml=%s", async (parseRawHtml) => {
    const markdown = String.raw`[Open](C:\Users\shawn\project\src\main.ts)`;
    const document = await renderChatMarkdownDocument(
      <ChatMarkdown
        cwd="C:/Users/shawn/project"
        environmentId={environmentId}
        text={markdown}
        lineBreaks={!parseRawHtml}
        parseRawHtml={parseRawHtml}
      />,
    );
    const link = document.querySelector('a[href="C:/Users/shawn/project/src/main.ts"]');

    expect(link).not.toBeNull();
    expect(link?.closest(".chat-markdown-file-link")).not.toBeNull();
    expect(link?.textContent).toContain("main.ts");
  });

  it.each([true, false])(
    "keeps backslashes CommonMark would read as escapes with parseRawHtml=%s",
    async (parseRawHtml) => {
      const markdown = String.raw`[settings](C:\Users\shawn\.claude\settings.json)`;
      const document = await renderChatMarkdownDocument(
        <ChatMarkdown
          cwd="C:/Users/shawn/project"
          environmentId={environmentId}
          text={markdown}
          lineBreaks={!parseRawHtml}
          parseRawHtml={parseRawHtml}
        />,
      );
      const link = document.querySelector('a[href="C:/Users/shawn/.claude/settings.json"]');

      expect(link).not.toBeNull();
      expect(link?.closest(".chat-markdown-file-link")).not.toBeNull();
      expect(link?.textContent).toContain("settings.json");
    },
  );

  it.each([true, false])(
    "distinguishes same-named backslash paths with parseRawHtml=%s",
    async (parseRawHtml) => {
      const document = await renderChatMarkdownDocument(
        <ChatMarkdown
          cwd="C:/Users/shawn/project"
          environmentId={environmentId}
          text={String.raw`[Source](C:\Users\shawn\project\src\index.ts) and [Test](C:\Users\shawn\project\test\index.ts)`}
          lineBreaks={!parseRawHtml}
          parseRawHtml={parseRawHtml}
        />,
      );
      const markdown = document.querySelector('[data-t3-part="markdown"]');

      expect(markdown?.textContent).toContain("index.ts · project/src");
      expect(markdown?.textContent).toContain("index.ts · project/test");
    },
  );

  it.each([true, false])(
    "does not disambiguate the same file in links and inline code with parseRawHtml=%s",
    async (parseRawHtml) => {
      const path = String.raw`C:\Users\shawn\project\src\main.ts`;
      const document = await renderChatMarkdownDocument(
        <ChatMarkdown
          cwd="C:/Users/shawn/project"
          environmentId={environmentId}
          text={`[Source](${path}) and \`${path}\``}
          lineBreaks={!parseRawHtml}
          parseRawHtml={parseRawHtml}
        />,
      );
      const markdown = document.querySelector('[data-t3-part="markdown"]');

      expect(markdown?.querySelectorAll(".chat-markdown-file-link")).toHaveLength(2);
      expect(markdown?.textContent).not.toContain("main.ts ·");
    },
  );

  it.each([true, false])("preserves reference links with parseRawHtml=%s", async (parseRawHtml) => {
    const document = await renderChatMarkdownDocument(
      <ChatMarkdown
        cwd="C:/Users/shawn/project"
        environmentId={environmentId}
        text={"[Open][source]\n\n[source]: C:/Users/shawn/project/src/main.ts"}
        lineBreaks={!parseRawHtml}
        parseRawHtml={parseRawHtml}
      />,
    );
    const link = document.querySelector('a[href="C:/Users/shawn/project/src/main.ts"]');

    expect(link).not.toBeNull();
    expect(link?.closest(".chat-markdown-file-link")).not.toBeNull();
    expect(link?.textContent).toContain("main.ts");
  });

  it.each([true, false])(
    "still rejects unsafe schemes with parseRawHtml=%s",
    async (parseRawHtml) => {
      const document = await renderChatMarkdownDocument(
        <ChatMarkdown
          cwd="C:/Users/shawn/project"
          environmentId={environmentId}
          text="[unsafe](javascript:alert(1)) and [unknown](d:alert(1)) and [handler](vscode://ms-vscode.remote-server/command?x)"
          lineBreaks={!parseRawHtml}
          parseRawHtml={parseRawHtml}
        />,
      );
      const markdown = document.querySelector('[data-t3-part="markdown"]');

      expect(markdown?.querySelector('a[href^="javascript:"]')).toBeNull();
      expect(markdown?.querySelector('a[href^="vscode:"]')).toBeNull();
      expect(markdown?.textContent).not.toContain("d:alert");
      expect(markdown?.querySelector(".chat-markdown-file-link")).toBeNull();
    },
  );
});

describe("ChatMarkdown math and graphics safety", () => {
  it("keeps short subscripts out of scrollbars while letting wide inline math scroll", async () => {
    await using screen = await renderChatMarkdown(
      <div style={{ width: 240 }}>
        <ChatMarkdown
          cwd={undefined}
          text={`1. History $h_t$, action $a_t^*$, reasoning $z_t$.\n\nWide $${"x".repeat(60)}$`}
        />
      </div>,
    );
    const outputs = () =>
      screen.container.querySelectorAll<HTMLElement>(
        '[data-markdown-math="inline"] .chat-markdown-katex-output',
      );
    await vi.waitFor(() => expect(outputs()).toHaveLength(4));
    await document.fonts.ready;
    const formulas = [...outputs()];
    const wide = formulas.pop()!;
    for (const formula of formulas) {
      expect(formula.scrollWidth).toBe(formula.clientWidth);
      expect(formula.offsetHeight).toBe(formula.clientHeight);
    }
    wide.scrollLeft = 20;
    expect(wide.scrollLeft).toBeGreaterThan(0);
  });

  it("typesets accessible inline and display math without trusting TeX links", async () => {
    const document = await renderChatMarkdownDocument(
      <ChatMarkdown
        cwd="/tmp/project"
        text={
          "Inline $x^2$ and legacy $$y^2$$ costs $20 and $30.\n\n$$\n\\frac{1}{2}\n$$\n\n$$\\href{javascript:alert(1)}{unsafe}$$"
        }
      />,
    );
    const markdown = document.querySelector('[data-t3-part="markdown"]');

    expect(markdown?.querySelectorAll("math msup")).toHaveLength(2);
    expect(markdown?.textContent).toContain("costs $20 and $30.");
    expect(markdown?.querySelector("math mfrac")).not.toBeNull();
    expect(markdown?.querySelector('math[display="block"]')).not.toBeNull();
    expect(markdown?.querySelector('a[href^="javascript:"]')).toBeNull();
  });

  it("keeps emphasis that spans two currency amounts on one line", async () => {
    const document = await renderChatMarkdownDocument(
      <ChatMarkdown
        cwd="/tmp/project"
        text={
          "- **The recorded total is about $0.02.** The earlier turn cost $0.084.\n- Between $5 and $x^2$ we pay $20 for *one $30 item*."
        }
      />,
    );
    const markdown = document.querySelector('[data-t3-part="markdown"]');

    expect(
      Array.from(markdown?.querySelectorAll("strong, em") ?? [], (node) => node.textContent),
    ).toEqual(["The recorded total is about $0.02.", "one $30 item"]);
    expect(markdown?.querySelectorAll("math msup")).toHaveLength(1);
    expect(markdown?.textContent).toContain("The earlier turn cost $0.084.");
    expect(markdown?.textContent).toContain("Between $5 and");
  });

  it("links files whose names contain `$` instead of typesetting the path", async () => {
    const routes = "/tmp/project/apps/web/src/routes";
    const document = await renderChatMarkdownDocument(
      <ChatMarkdown
        cwd="/tmp/project"
        text={`See [projects.$projectKey.tsx](${routes}/projects.$projectKey.tsx) and [_chat.$environmentId.$threadId.tsx](${routes}/_chat.$environmentId.$threadId.tsx), which cost $x^2$.`}
      />,
    );
    const markdown = document.querySelector('[data-t3-part="markdown"]');

    expect(
      Array.from(
        markdown?.querySelectorAll(".chat-markdown-file-link") ?? [],
        (chip) => chip.textContent,
      ),
    ).toEqual(["projects.$projectKey.tsx", "_chat.$environmentId.$threadId.tsx"]);
    expect(markdown?.querySelectorAll("math")).toHaveLength(1);
    expect(markdown?.querySelectorAll("math msup")).toHaveLength(1);
  });

  it.each([false, true])(
    "keeps math inside link labels even when the destination contains dollars (streaming=%s)",
    async (isStreaming) => {
      const text = [
        "[ref$.]: /tmp/guide.md",
        "Open [draft$.tsx](/tmp/draft$.tsx), [notes$$.md](/tmp/notes$$.md), or [guide$][ref$.].",
        "See [$f[x](y)$](#plot) for the $n$th term.",
        "End of examples.",
      ].join("\n\n");
      const document = await renderChatMarkdownDocument(
        <ChatMarkdown
          cwd="/tmp"
          environmentId={markdownEnvironmentId}
          text={text}
          isStreaming={isStreaming}
        />,
        "End of examples.",
      );

      const links = [...document.querySelectorAll("a.chat-markdown-file-link")];
      expect(links.map((link) => link.getAttribute("href"))).toEqual([
        "/tmp/draft$.tsx",
        "/tmp/notes$$.md",
        "/tmp/guide.md",
      ]);
      expect(links[0]?.textContent).toBe("draft$.tsx");
      const plot = document.querySelector('a[href="#plot"] math annotation');
      expect(plot?.textContent).toBe("f[x](y)");
      expect(
        Array.from(document.querySelectorAll("math annotation"), (node) => node.textContent),
      ).toEqual(["f[x](y)", "n"]);
    },
  );

  it("keeps prose currency and filename dollars literal without disabling label math", async () => {
    const name = "route.$x$th.tsx";
    const path = `/tmp/${name}`;
    const fileLink = `[${name}](${path})`;
    const text = [
      "It costs $5. Open [source](/tmp/draft$.tsx).",
      `${fileLink}[Read \`]\` for the $n$th term](${path})`,
    ].join("\n\n");
    const document = await renderChatMarkdownDocument(
      <ChatMarkdown cwd="/tmp" environmentId={markdownEnvironmentId} text={text} />,
    );

    expect(document.querySelector("p")?.textContent).toContain("It costs $5. Open");
    expect(document.querySelector('a[href="/tmp/draft$.tsx"]')).not.toBeNull();
    const [chip, describedChip] = document.querySelectorAll(
      `a.chat-markdown-file-link[href="${path}"]`,
    );
    expect(chip?.textContent).toBe(name);
    expect(chip?.getAttribute("data-markdown-copy")).toBe(fileLink);
    const description = describedChip?.closest("span[data-markdown-copy]");
    expect(description?.querySelector("code")?.textContent).toBe("]");
    expect(description?.querySelector("math annotation")?.textContent).toBe("n");
    expect(document.querySelectorAll("math")).toHaveLength(1);
  });

  it("renders a dollar in the destination before the streaming paragraph is finalized", async () => {
    const path = "/tmp/routes/$thread.tsx";
    const text = `Open [source](${path}).`;
    const assertLink = (root: ParentNode) => {
      const link = root.querySelector(`p a.chat-markdown-file-link[href="${path}"]`);
      expect(link?.textContent, root.querySelector("p")?.outerHTML).toBe("$thread.tsx");
      expect(root.querySelector("math")).toBeNull();
      expect(root.querySelector("p")?.textContent).toContain("Open source");
    };
    const message = (content: string, isStreaming: boolean) => (
      <ChatMarkdown
        cwd="/tmp"
        environmentId={markdownEnvironmentId}
        text={content}
        isStreaming={isStreaming}
      />
    );
    assertLink(await renderChatMarkdownDocument(message(text, false)));
    await using screen = await renderChatMarkdown(message("Open ", true));
    await waitForMarkdown(screen.container, "Open");
    for (const end of [text.indexOf("]") + 1, text.indexOf("$") + 1, text.length - 1]) {
      await screen.rerender(message(text.slice(0, end), true));
    }
    await vi.waitFor(() => assertLink(screen.container));
    await screen.rerender(message(text, false));
    await vi.waitFor(() => {
      assertLink(screen.container);
      expect(screen.container.querySelector("p")?.textContent?.endsWith(".")).toBe(true);
    });
  });

  it("keeps authored SVG as escaped source while the response streams", async () => {
    const document = await renderChatMarkdownDocument(
      <ChatMarkdown
        cwd="/tmp/project"
        isStreaming
        text={
          '<svg id="hostile-model-svg" xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script><text>Label</text></svg>'
        }
      />,
      "hostile-model-svg",
    );
    const markdown = document.querySelector('[data-t3-part="markdown"]');

    expect(markdown?.textContent).toContain("<svg");
    expect(markdown?.querySelector("#hostile-model-svg")).toBeNull();
    expect(markdown?.querySelector("script")).toBeNull();
  });

  it.each([false, true])(
    "renders custom LaTeX macros including paired delimiters and overrides (streaming=%s)",
    async (isStreaming) => {
      const mathMacros = {
        "\\E": "\\mathbb{E}",
        "\\VV": "\\mathcal{V}",
        "\\Sfar": "S_{\\mathrm{far}}",
        "\\FG": "\\mathrm{FG}",
        "\\notiff": "\\not\\iff",
        "\\vec": "\\operatorname{vec}",
        "\\norm": "\\@ifstar{\\pdstar@norm}{\\pdplain@norm}",
        "\\pdstar@norm": "\\left\\lVert #1 \\right\\rVert",
        "\\pdplain@norm": "\\lVert #1 \\rVert",
      };
      const text = [
        "Distribution over $\\VV$ with $\\FG(B)$, $\\Sfar$, $A \\notiff B$, $\\vec(X)$, and $\\norm*{\\frac{1}{2}}_2$.",
        "",
        "$$",
        "I_t = \\E\\bigl[ g_t \\mid \\bm{X} \\bigr] = \\sum_{y \\in \\VV} \\pi(y)",
        "$$",
      ].join("\n");
      const document = await renderChatMarkdownDocument(
        <ChatMarkdown
          cwd="/tmp/project"
          isStreaming={isStreaming}
          mathMacros={mathMacros}
          text={text}
        />,
        "Distribution over",
      );
      const markdown = document.querySelector('[data-t3-part="markdown"]');
      expect(markdown?.querySelectorAll(".chat-markdown-math-source")).toHaveLength(0);
      expect(markdown?.querySelectorAll(".katex-error")).toHaveLength(0);
      expect(markdown?.querySelectorAll("math").length).toBeGreaterThanOrEqual(7);
      expect(markdown?.querySelector('math[display="block"]')).not.toBeNull();
    },
  );

  it.each([false, true])(
    "re-renders custom macros including non-letter macros when mathMacros arrives asynchronously (streaming=%s)",
    async (isStreaming) => {
      const text = "Far set $\\Sfar$ and indicator $\\1_{A}$.";
      await using screen = await renderChatMarkdown(
        <ChatMarkdown cwd="/tmp/project" isStreaming={isStreaming} mathMacros={{}} text={text} />,
      );
      await vi.waitFor(() => {
        expect(screen.container.querySelectorAll("math").length).toBeGreaterThanOrEqual(2);
      });

      await screen.rerender(
        <ChatMarkdown
          cwd="/tmp/project"
          isStreaming={isStreaming}
          mathMacros={{
            "\\Sfar": "S_{\\mathrm{far}}",
            "\\1": "\\mathbb{1}",
          }}
          text={text}
        />,
      );
      await vi.waitFor(() => {
        expect(screen.container.querySelectorAll(".chat-markdown-math-source")).toHaveLength(0);
        expect(screen.container.querySelectorAll(".katex-error")).toHaveLength(0);
        expect(screen.container.innerHTML).not.toContain("#cc0000");
        expect(screen.container.textContent).toContain("far");
      });
    },
  );
});
