import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  serializeRenderedMarkdownFragment,
  serializeTableElementForChat,
  serializeTableElementToCsv,
  serializeTableElementToHtml,
  serializeTableElementToMarkdown,
} from "./markdown-clipboard";
import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts";
import {
  collectAssistantCitations,
  serializeAssistantCitation,
} from "@t3tools/shared/assistantCitations";

const TEXT_NODE = 3;
const ELEMENT_NODE = 1;
class FakeNode {
  static readonly TEXT_NODE = TEXT_NODE;
  static readonly ELEMENT_NODE = ELEMENT_NODE;
}

class FakeText extends FakeNode {
  readonly nodeType = TEXT_NODE;
  readonly childNodes: ReadonlyArray<never> = [];

  constructor(readonly textContent: string) {
    super();
  }
}

class FakeElement extends FakeNode {
  readonly nodeType = ELEMENT_NODE;
  checked = false;
  readonly childNodes: Array<FakeElement | FakeText> = [];
  readonly classList = {
    contains: (name: string) => this.classNames.includes(name),
  };

  constructor(
    readonly tagName: string,
    private readonly classNames: ReadonlyArray<string> = [],
    private readonly attributes: Readonly<Record<string, string>> = {},
  ) {
    super();
  }

  get localName(): string {
    return this.tagName.toLowerCase();
  }

  get textContent(): string {
    return this.childNodes.map((child) => child.textContent).join("");
  }

  get children(): ReadonlyArray<FakeElement> {
    return this.childNodes.filter((child): child is FakeElement => child instanceof FakeElement);
  }

  append(...children: Array<FakeElement | FakeText>): this {
    this.childNodes.push(...children);
    return this;
  }

  getAttribute(name: string): string | null {
    return this.attributes[name] ?? null;
  }

  hasAttribute(name: string): boolean {
    return Object.hasOwn(this.attributes, name);
  }

  closest(): FakeElement | null {
    return null;
  }

  /** Supports only the selectors markdown-clipboard actually asks for. */
  querySelector(selector: string): FakeElement | null {
    if (selector.includes(", ")) {
      for (const part of selector.split(", ")) {
        const match = this.querySelector(part);
        if (match) return match;
      }
      return null;
    }
    const childOnly = selector.startsWith(":scope > ");
    const [target, ...rest] = (childOnly ? selector.slice(":scope > ".length) : selector).split(
      " > ",
    );
    const matches = (element: FakeElement): boolean => {
      if (target === 'input[type="checkbox"]') {
        return element.tagName === "INPUT" && element.getAttribute("type") === "checkbox";
      }
      return element.tagName === target?.toUpperCase();
    };
    const search = (parent: FakeElement): FakeElement | null => {
      for (const child of parent.childNodes) {
        if (!(child instanceof FakeElement)) continue;
        if (matches(child)) {
          if (rest.length === 0) return child;
          const nested = child.querySelector(`:scope > ${rest.join(" > ")}`);
          if (nested) return nested;
        }
        if (!childOnly) {
          const nested = search(child);
          if (nested) return nested;
        }
      }
      return null;
    };
    return search(this);
  }
  /** Supports the `:scope > a > b` child paths the table serializer queries. */
  querySelectorAll(selector: string): FakeElement[] {
    return selector.split(", ").flatMap((part) =>
      part
        .replace(/^:scope > /, "")
        .split(" > ")
        .reduce<FakeElement[]>(
          (level, tag) =>
            level.flatMap((element) =>
              element.children.filter((child) => child.tagName === tag.toUpperCase()),
            ),
          [this],
        ),
    );
  }
}

function asNode(element: FakeElement): Node {
  return element as unknown as Node;
}

function shikiCodeLine(text: string): FakeElement {
  const token = new FakeElement("SPAN").append(new FakeText(text));
  return new FakeElement("SPAN", ["line"]).append(token);
}

/** Mirrors a rendered code block: select-none header chrome plus a shiki pre. */
function renderedCodeBlock(lines: ReadonlyArray<string>): FakeElement {
  const code = new FakeElement("CODE");
  lines.forEach((line, index) => {
    if (index > 0) code.append(new FakeText("\n"));
    code.append(shikiCodeLine(line));
  });
  return new FakeElement("DIV", ["chat-markdown-codeblock"]).append(
    new FakeElement("DIV", ["chat-markdown-codeblock-header", "select-none"]).append(
      new FakeText("sh"),
    ),
    new FakeElement("DIV", ["chat-markdown-shiki"]).append(new FakeElement("PRE").append(code)),
  );
}

describe("serializeRenderedMarkdownFragment", () => {
  it("copies a popover context reference once, without its details or nested label", () => {
    const reference = "[Review comment](t3-context://v1/review-comment/review-1)";
    const container = new FakeElement("DIV").append(
      new FakeText("Fix "),
      new FakeElement("BUTTON", [], { "data-markdown-copy": reference }).append(
        new FakeElement("SPAN", [], { "data-markdown-copy": reference }).append(
          new FakeText("Review comment"),
        ),
      ),
      new FakeText(" please"),
    );

    expect(serializeRenderedMarkdownFragment(asNode(container))).toBe(`Fix ${reference} please`);
  });

  beforeEach(() => {
    vi.stubGlobal("Node", { TEXT_NODE, ELEMENT_NODE });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("wraps inline code in backticks", () => {
    const paragraph = new FakeElement("P").append(
      new FakeText("run "),
      new FakeElement("CODE").append(new FakeText("git status")),
      new FakeText(" first"),
    );
    const container = new FakeElement("DIV").append(paragraph);

    expect(serializeRenderedMarkdownFragment(asNode(container))).toBe("run `git status` first");
  });

  describe.each([
    { parentLayout: "tight", childLayout: "tight" },
    { parentLayout: "tight", childLayout: "loose" },
    { parentLayout: "loose", childLayout: "tight" },
    { parentLayout: "loose", childLayout: "loose" },
  ])("$parentLayout parent with $childLayout child", ({ parentLayout, childLayout }) => {
    it.each([
      { parentChecked: null, childChecked: true, parent: "- Parent", child: "  - [x] Child" },
      {
        parentChecked: false,
        childChecked: true,
        parent: "- [ ] Parent",
        child: "      - [x] Child",
      },
      {
        parentChecked: true,
        childChecked: false,
        parent: "- [x] Parent",
        child: "      - [ ] Child",
      },
    ])("copies $parent with $child", ({ parentChecked, childChecked, parent, child }) => {
      const parentContent = parentLayout === "loose" ? new FakeElement("P") : new FakeElement("LI");
      if (parentChecked !== null) {
        const checkbox = new FakeElement("INPUT", [], { type: "checkbox" });
        checkbox.checked = parentChecked;
        parentContent.append(checkbox, new FakeText(" "));
      }
      parentContent.append(new FakeText("Parent"));
      const parentItem =
        parentLayout === "loose" ? new FakeElement("LI").append(parentContent) : parentContent;
      const checkbox = new FakeElement("INPUT", [], { type: "checkbox" });
      checkbox.checked = childChecked;
      const childContent = new FakeElement(childLayout === "loose" ? "P" : "LI").append(
        checkbox,
        new FakeText(" Child"),
      );
      const childItem =
        childLayout === "loose" ? new FakeElement("LI").append(childContent) : childContent;
      parentItem.append(new FakeText("\n"), new FakeElement("UL").append(childItem));
      const container = new FakeElement("DIV").append(
        new FakeElement("P").append(new FakeText("Before")),
        new FakeElement("UL").append(parentItem),
        new FakeElement("P").append(new FakeText("After")),
      );

      expect(serializeRenderedMarkdownFragment(asNode(container))).toBe(
        `Before\n\n${parent}${parentLayout === "loose" ? "\n\n" : "\n"}${child}\n\nAfter`,
      );
    });
  });

  it("copies the complete quote, source, and comment instead of the comment-only chip label", () => {
    const citation = {
      version: 1 as const,
      environmentId: EnvironmentId.make("environment-one"),
      threadId: ThreadId.make("thread-one"),
      messageId: MessageId.make("assistant-one"),
      text: "A complete quote, including the part hidden by the chip preview.",
      comment: "What does this mean?\nPlease expand on the hidden part.",
      start: 0,
      end: 66,
      prefix: "",
      suffix: "",
    };
    const anchor = new FakeElement("A", [], {
      "data-markdown-copy": serializeAssistantCitation(citation),
      href: "/environment-one/thread-one#citation",
    }).append(new FakeText("What does this mean?…"));
    const chip = new FakeElement("SPAN", [], {
      "data-markdown-copy": serializeAssistantCitation(citation),
    }).append(anchor, new FakeElement("BUTTON").append(new FakeText("Edit comment")));
    const container = new FakeElement("DIV").append(new FakeText("Explain "), chip);
    const copied = serializeRenderedMarkdownFragment(asNode(container));
    expect(copied).toBe(`Explain ${serializeAssistantCitation(citation)}`);
    expect(collectAssistantCitations(copied).map((entry) => entry.citation)).toEqual([citation]);
  });

  it("keeps a highlighted block code selection plain when its pre wrapper is outside the range", () => {
    const code = new FakeElement("CODE").append(
      shikiCodeLine("git show-ref --verify refs/remotes/origin/opt/deploy/dev"),
    );
    const container = new FakeElement("DIV").append(code);

    expect(serializeRenderedMarkdownFragment(asNode(container))).toBe(
      "git show-ref --verify refs/remotes/origin/opt/deploy/dev",
    );
  });

  it("keeps a multi-line code selection plain instead of inline-wrapping it", () => {
    const code = new FakeElement("CODE").append(new FakeText("first line\nsecond line"));
    const container = new FakeElement("DIV").append(code);

    expect(serializeRenderedMarkdownFragment(asNode(container))).toBe("first line\nsecond line");
  });

  it("keeps fences when a bare list item sits alongside the code block", () => {
    // serializeListItem emits "- " for an item with no text, so the item is
    // content the plain-code path would drop.
    const container = new FakeElement("DIV").append(
      new FakeElement("UL").append(new FakeElement("LI")),
      renderedCodeBlock(["pnpm test"]),
    );

    expect(serializeRenderedMarkdownFragment(asNode(container))).toBe("-\n\n```\npnpm test\n```");
  });

  it("keeps fences when a checkbox-only task item sits alongside the code block", () => {
    // The checkbox is a skipped tag, so the item renders no text of its own, but
    // it still carries the task state.
    const container = new FakeElement("DIV").append(
      new FakeElement("UL").append(
        new FakeElement("LI").append(new FakeElement("INPUT", [], { type: "checkbox" })),
      ),
      renderedCodeBlock(["pnpm test"]),
    );

    expect(serializeRenderedMarkdownFragment(asNode(container))).toBe(
      "- [ ]\n\n```\npnpm test\n```",
    );
  });

  it("still drops fences for a code block that is the whole list item", () => {
    // The item only wraps the block, so a selection that never left the pre
    // would drop the marker too.
    const container = new FakeElement("DIV").append(
      new FakeElement("UL").append(new FakeElement("LI").append(renderedCodeBlock(["pnpm test"]))),
      new FakeText("\n"),
    );

    expect(serializeRenderedMarkdownFragment(asNode(container))).toBe("pnpm test");
  });

  it("keeps fences when a file chip sits alongside the code block", () => {
    // The chip renders as a button, a skipped tag, but its data-markdown-copy
    // still contributes markdown, so the block is not the only visible content.
    const container = new FakeElement("DIV").append(
      renderedCodeBlock(["pnpm test"]),
      new FakeText("\n"),
      new FakeElement("BUTTON", [], { "data-markdown-copy": "`src/foo.ts`" }),
    );

    expect(serializeRenderedMarkdownFragment(asNode(container))).toBe(
      "```\npnpm test\n```\n\n`src/foo.ts`",
    );
  });

  it("omits fences when a selection past the last line drags in the whole code block", () => {
    // Dragging over the final newline ends the range after the pre, so the
    // fragment carries the block plus the empty head of the next paragraph.
    const container = new FakeElement("DIV").append(
      renderedCodeBlock(["printf '%s' 'TOKEN' | gh secret set CLOUDFLARE_API_TOKEN"]),
      new FakeText("\n"),
      new FakeElement("P").append(new FakeText("")),
    );

    expect(serializeRenderedMarkdownFragment(asNode(container))).toBe(
      "printf '%s' 'TOKEN' | gh secret set CLOUDFLARE_API_TOKEN",
    );
  });

  it("still fences a code block copied alongside prose", () => {
    const container = new FakeElement("DIV").append(
      new FakeElement("P").append(new FakeText("Run this:")),
      renderedCodeBlock(["gh workflow run Deploy --ref main"]),
    );

    expect(serializeRenderedMarkdownFragment(asNode(container))).toBe(
      "Run this:\n\n```\ngh workflow run Deploy --ref main\n```",
    );
  });

  it("uses a rendered card's explicit Markdown copy representation", () => {
    const card = new FakeElement("DIV", [], {
      "data-markdown-copy": "Hello World (Document template)\n\n",
    }).append(
      new FakeElement("SPAN").append(new FakeText("Hello World")),
      new FakeElement("SPAN").append(new FakeText("Document template")),
      new FakeElement("BUTTON").append(new FakeText("Use template")),
    );
    const container = new FakeElement("DIV").append(card);

    expect(serializeRenderedMarkdownFragment(asNode(container))).toBe(
      "Hello World (Document template)",
    );
  });

  it("keeps spaces next to and inside copied chat links (#47843)", () => {
    const padded = new FakeElement("P").append(
      new FakeText("see"),
      new FakeElement("A", [], { href: "https://example.com" }).append(new FakeText(" docs ")),
      new FakeText("now"),
    );
    expect(serializeRenderedMarkdownFragment(asNode(padded))).toBe(
      "see[ docs ](https://example.com)now",
    );

    const spaceOnly = new FakeElement("P").append(
      new FakeText("before"),
      new FakeElement("A", [], { href: "https://example.com" }).append(new FakeText(" ")),
      new FakeText("after"),
    );
    expect(serializeRenderedMarkdownFragment(asNode(spaceOnly))).toBe("before after");
  });

  it("escapes trailing # signs in copied headings (#47998)", () => {
    const wrap = (el: FakeElement) => asNode(new FakeElement("DIV").append(el));
    const h2 = new FakeElement("H2").append(new FakeText("C#"));
    const h3 = new FakeElement("H3").append(new FakeText("Section #"));
    const h4 = new FakeElement("H4").append(new FakeText("#"));
    expect(serializeRenderedMarkdownFragment(wrap(h2))).toBe("## C#");
    expect(serializeRenderedMarkdownFragment(wrap(h3))).toBe("### Section \\#");
    expect(serializeRenderedMarkdownFragment(wrap(h4))).toBe("#### \\#");
  });

  it("omits empty unselected inline code elements instead of emitting stray backticks (#48634)", () => {
    const paragraph = new FakeElement("P").append(
      new FakeText("before"),
      new FakeElement("CODE"),
    );
    expect(serializeRenderedMarkdownFragment(asNode(new FakeElement("DIV").append(paragraph)))).toBe(
      "before",
    );
  });

  it("escapes a trailing ! before a link so it does not become an image (#48642)", () => {
    const paragraph = new FakeElement("P").append(
      new FakeText("Done!"),
      new FakeElement("A", [], { href: "https://example.com" }).append(new FakeText("docs")),
    );
    expect(serializeRenderedMarkdownFragment(asNode(new FakeElement("DIV").append(paragraph)))).toBe(
      "Done\\![docs](https://example.com)",
    );
  });

  it("keeps inline Markdown literal in copied Windows drive paths (#50160)", () => {
    const paragraph = new FakeElement("P").append(
      new FakeText(String.raw`edit C:\proj\pkg\__init__.py and C:/temp/**bold**.txt`),
    );
    const copied = serializeRenderedMarkdownFragment(
      asNode(new FakeElement("DIV").append(paragraph)),
    );
    expect(copied).toBe(
      String.raw`edit C\:\proj\pkg\\\_\_init\_\_.py and C\:/temp/\*\*bold\*\*.txt`,
    );
  });

  it("encodes closing brackets in Windows drive-path link labels (#50458)", () => {
    const wrap = (el: FakeElement) => asNode(new FakeElement("DIV").append(el));
    const normal = new FakeElement("A", [], { href: "https://example.com" }).append(
      new FakeText("array[index]"),
    );
    expect(serializeRenderedMarkdownFragment(wrap(normal))).toBe(
      "[array\\[index\\]](https://example.com)",
    );

    const winBracket = new FakeElement("A", [], { href: "https://example.com" }).append(
      new FakeText("C:/work/a]b"),
    );
    expect(serializeRenderedMarkdownFragment(wrap(winBracket))).toBe(
      "[C:/work/a&#93;b](https://example.com)",
    );

    const winColonBracket = new FakeElement("A", [], { href: "https://example.com" }).append(
      new FakeText("C:]"),
    );
    expect(serializeRenderedMarkdownFragment(wrap(winColonBracket))).toBe(
      "[C:&#93;](https://example.com)",
    );
  });
});

function renderedFormula(tex: string): FakeElement {
  return new FakeElement("SPAN", [], {
    "data-markdown-math": "inline",
    "data-markdown-copy": `\\(${tex}\\)`,
  }).append(new FakeText(tex));
}

function renderedTable(...rows: Array<Array<FakeElement | FakeText>>): FakeElement {
  const row = (tag: string, cells: Array<FakeElement | FakeText>) =>
    new FakeElement("TR").append(...cells.map((cell) => new FakeElement(tag).append(cell)));
  const [head = [], ...body] = rows;
  return new FakeElement("TABLE").append(
    new FakeElement("THEAD").append(row("TH", head)),
    new FakeElement("TBODY").append(...body.map((cells) => row("TD", cells))),
  );
}

describe("copying rendered Markdown tables", () => {
  beforeEach(() => {
    vi.stubGlobal("Node", FakeNode);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps formula pipes as authored while escaping prose pipes", () => {
    const table = renderedTable(
      [new FakeText("Formula"), new FakeText("Note")],
      [renderedFormula("|x|"), new FakeText("a | b")],
      [renderedFormula("\\|x\\|"), new FakeElement("CODE").append(new FakeText("\\(c|d\\)"))],
      [
        new FakeElement("A", [], { href: "https://example.com/?q=a|b" }).append(
          new FakeText("norm "),
          renderedFormula("|y|"),
        ),
        new FakeText("e"),
      ],
      [
        new FakeElement("UL").append(
          new FakeElement("LI").append(renderedFormula("|z|"), new FakeText(" a | b")),
        ),
        new FakeElement("BLOCKQUOTE").append(new FakeElement("P").append(new FakeText("c | d"))),
      ],
    );
    const markdown = serializeTableElementToMarkdown(table as unknown as Element);

    expect(markdown).toContain(String.raw`\(|x|\)`);
    expect(markdown).toContain(String.raw`\(\|x\|\)`);
    expect(markdown).toContain(String.raw`a \| b`);
    expect(markdown).toContain(String.raw`c\|d`);
    expect(markdown).toContain(String.raw`norm \(|y|\)`);
    expect(markdown).toContain(String.raw`- \(|z|\) a \| b`);
    expect(markdown).toContain(String.raw`> c \| d`);
    expect(markdown).toContain(String.raw`https://example.com/?q=a\|b`);
  });
});
describe("copying rendered tables for rich and chat targets", () => {
  it("keeps safe inline markup and spans in the HTML table flavor", () => {
    const table = new FakeElement("TABLE").append(
      new FakeElement("THEAD").append(
        new FakeElement("TR").append(
          new FakeElement("TH", [], { colspan: "2" }).append(
            new FakeElement("STRONG").append(new FakeText("Title")),
          ),
        ),
      ),
      new FakeElement("TBODY").append(
        new FakeElement("TR").append(
          new FakeElement("TD").append(
            new FakeElement("A", [], { href: "javascript:alert(1)" }).append(
              new FakeText("unsafe link"),
            ),
          ),
        ),
      ),
    );

    const html = serializeTableElementToHtml(table as unknown as Element);

    expect(html).toContain('<th style="');
    expect(html).toContain('colspan="2"');
    expect(html).toContain("<strong>Title</strong>");
    expect(html).toContain("unsafe link");
    expect(html).not.toContain("javascript:");
  });

  it("aligns CJK text by grapheme width and keeps a preformatted chat flavor", () => {
    const table = renderedTable(
      [new FakeText("Name"), new FakeText("City")],
      [new FakeText("A"), new FakeText("東京")],
    );

    const payload = serializeTableElementForChat(table as unknown as Element);

    expect(payload.text).toContain("Name  City\n----  ----\nA     東京");
    expect(payload.html).toContain("<pre>Name  City");
  });
  it("keeps footer rows after body rows in Markdown and CSV", () => {
    const row = (tag: "TH" | "TD", text: string) =>
      new FakeElement("TR").append(new FakeElement(tag).append(new FakeText(text)));
    const table = new FakeElement("TABLE").append(
      new FakeElement("THEAD").append(row("TH", "Header")),
      new FakeElement("TFOOT").append(row("TD", "Footer")),
      new FakeElement("TBODY").append(row("TD", "Body")),
    );

    expect(serializeTableElementToMarkdown(table as unknown as Element)).toBe(
      "| Header |\n| --- |\n| Body |\n| Footer |",
    );
    expect(serializeTableElementToCsv(table as unknown as Element)).toBe("Header\nBody\nFooter");
  });

  it("keeps values under their headers across colspans and rowspans", () => {
    const cell = (tag: string, text: string, attributes: Record<string, string> = {}) =>
      new FakeElement(tag, [], attributes).append(new FakeText(text));
    const row = (...cells: FakeElement[]) => new FakeElement("TR").append(...cells);
    const table = new FakeElement("TABLE").append(
      new FakeElement("THEAD").append(row(cell("TH", "A"), cell("TH", "B"), cell("TH", "C"))),
      new FakeElement("TBODY").append(
        row(cell("TD", "wide", { colspan: "2" }), cell("TD", "c1")),
        row(cell("TD", "tall", { rowspan: "2" }), cell("TD", "b2"), cell("TD", "c2")),
        row(cell("TD", "b3"), cell("TD", "c3")),
      ),
    );

    expect(serializeTableElementToCsv(table as unknown as Element)).toBe(
      "A,B,C\nwide,,c1\ntall,b2,c2\n,b3,c3",
    );
  });

  it("counts supplementary CJK and skips combining marks in aligned chat text", () => {
    const table = renderedTable(
      [new FakeText("ID"), new FakeText("Value")],
      [new FakeText("𠮷"), new FakeText("w")],
      [new FakeText("𛀀"), new FakeText("v")],
      [new FakeText("A\u3099"), new FakeText("u")],
    );

    expect(serializeTableElementForChat(table as unknown as Element).text).toBe(
      ["```", "ID  Value", "--  -----", "𠮷  w", "𛀀  v", "A\u3099   u", "```"].join("\n"),
    );
  });

  it("counts text-style symbols as one column unless shown as emoji", () => {
    const table = renderedTable(
      [new FakeText("Name"), new FakeText("Note")],
      [new FakeText("Acme™"), new FakeText("a")],
      [new FakeText("©2026"), new FakeText("b")],
      [new FakeText("A↔B"), new FakeText("c")],
      [new FakeText("❤️"), new FakeText("d")],
    );

    expect(serializeTableElementForChat(table as unknown as Element).text).toBe(
      [
        "```",
        "Name   Note",
        "-----  ----",
        "Acme™  a",
        "©2026  b",
        "A↔B    c",
        "❤️     d",
        "```",
      ].join("\n"),
    );
  });
});
