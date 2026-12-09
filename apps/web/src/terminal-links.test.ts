import { describe, expect, it } from "vite-plus/test";

import {
  collectWrappedTerminalLinkLine,
  extractTerminalLinks,
  isTerminalLinkActivation,
  isTerminalUrl,
  resolvePathLinkTarget,
  resolveTerminalLinkTarget,
  type TerminalBufferLineLike,
} from "./terminal-links";

function createBufferLine(text: string, isWrapped = false): TerminalBufferLineLike {
  return {
    isWrapped,
    translateToString: (trimRight = false) => (trimRight ? text.replace(/\s+$/u, "") : text),
  };
}

describe("extractTerminalLinks", () => {
  it.each([
    String.raw`C:\dev\ai-test\dir 1`,
    String.raw`C:\dev\ai-test\dir 1\test`,
    "C:\\",
    String.raw`\\server\my share\dir 1`,
    "/home/Jane Doe/project",
    String.raw`C:\dev\folder (draft)\name!`,
  ])("keeps the full PowerShell prompt path %s in one link", (path) => {
    expect(extractTerminalLinks(`PS ${path}> `)).toEqual([
      { kind: "path", text: path, start: 3, end: 3 + path.length },
    ]);
  });

  it("keeps links in a command separate from the PowerShell prompt path", () => {
    const path = String.raw`C:\dev\dir 1\test`;
    const prompt = `PS ${path}> `;
    const url = "https://example.com";
    expect(extractTerminalLinks(`${prompt}echo ${url}`)).toEqual([
      { kind: "path", text: path, start: 3, end: 3 + path.length },
      { kind: "url", text: url, start: prompt.length + 5, end: prompt.length + 5 + url.length },
    ]);
  });

  it("does not extend ordinary output paths through trailing prose", () => {
    const path = String.raw`C:\dev\project`;
    expect(extractTerminalLinks(`see ${path} for details`)).toEqual([
      { kind: "path", text: path, start: 4, end: 4 + path.length },
    ]);
  });
  it("finds http urls and path tokens", () => {
    const line =
      "failed at https://example.com/docs and src/components/ThreadTerminalDrawer.tsx:42";
    expect(extractTerminalLinks(line)).toEqual([
      {
        kind: "url",
        text: "https://example.com/docs",
        start: 10,
        end: 34,
      },
      {
        kind: "path",
        text: "src/components/ThreadTerminalDrawer.tsx:42",
        start: 39,
        end: 81,
      },
    ]);
  });

  it("classifies uppercase schemes as URLs at activation time too", () => {
    expect(isTerminalUrl("HTTPS://example.com/docs")).toBe(true);
    expect(isTerminalUrl("Http://example.com")).toBe(true);
    expect(isTerminalUrl("src/components/main.ts")).toBe(false);
    expect(isTerminalUrl("httpsdocs/readme.md")).toBe(false);
  });

  it("finds URLs regardless of scheme casing", () => {
    expect(extractTerminalLinks("open HTTPS://example.com/docs")).toEqual([
      {
        kind: "url",
        text: "HTTPS://example.com/docs",
        start: 5,
        end: 29,
      },
    ]);
  });

  it("trims trailing punctuation from links", () => {
    const line = "(https://example.com/docs), ./src/main.ts:12.";
    expect(extractTerminalLinks(line)).toEqual([
      {
        kind: "url",
        text: "https://example.com/docs",
        start: 1,
        end: 25,
      },
      {
        kind: "path",
        text: "./src/main.ts:12",
        start: 28,
        end: 44,
      },
    ]);
  });

  it("finds Windows absolute paths with forward slashes", () => {
    const line = "see C:/Users/someone/project/src/file.ts:42 for details";
    const path = "C:/Users/someone/project/src/file.ts:42";
    const start = line.indexOf(path);
    expect(extractTerminalLinks(line)).toEqual([
      {
        kind: "path",
        text: path,
        start,
        end: start + path.length,
      },
    ]);
  });

  it("trims trailing punctuation from Windows forward-slash paths", () => {
    const line = "(C:/tmp/x.ts).";
    expect(extractTerminalLinks(line)).toEqual([
      {
        kind: "path",
        text: "C:/tmp/x.ts",
        start: 1,
        end: 12,
      },
    ]);
  });

  it("keeps a trailing colon on URLs", () => {
    expect(extractTerminalLinks("GET https://example.test/items/foo:")).toEqual([
      { kind: "url", text: "https://example.test/items/foo:", start: 4, end: 35 },
    ]);
  });

  it.each([
    ["./main.go:10:5: undefined: x", "./main.go:10:5"],
    ["/home/dev/app/src/main.c:10:5: error: expected ';'", "/home/dev/app/src/main.c:10:5"],
    ["C:\\dev\\app\\src\\main.c:10:5: error: expected ';'", "C:\\dev\\app\\src\\main.c:10:5"],
    ["wrote ./out/report.txt:", "./out/report.txt"],
  ])("drops the colon that ends a compiler diagnostic location in %s", (line, text) => {
    const start = line.indexOf(text);
    expect(extractTerminalLinks(line)).toEqual([
      { kind: "path", text, start, end: start + text.length },
    ]);
  });
});

describe("collectWrappedTerminalLinkLine", () => {
  it("reconstructs a wrapped line from any physical row", () => {
    const firstSegment = "see https://example.com/a";
    const secondSegment = "/bc?x=1";
    const lines = [
      createBufferLine("prompt> "),
      createBufferLine(firstSegment),
      createBufferLine(secondSegment, true),
      createBufferLine("done"),
    ];

    const fromFirstRow = collectWrappedTerminalLinkLine(2, (index) => lines[index]);
    const fromWrappedRow = collectWrappedTerminalLinkLine(3, (index) => lines[index]);

    expect(fromFirstRow).toEqual({
      text: `${firstSegment}${secondSegment}`,
      segments: [
        {
          bufferLineNumber: 2,
          text: firstSegment,
          startIndex: 0,
          endIndex: firstSegment.length,
        },
        {
          bufferLineNumber: 3,
          text: secondSegment,
          startIndex: firstSegment.length,
          endIndex: firstSegment.length + secondSegment.length,
        },
      ],
    });
    expect(fromWrappedRow).toEqual(fromFirstRow);
  });

  it("preserves trailing spaces on continued segments for downstream offsets", () => {
    const firstSegment = "prefix   ";
    const secondSegment = "https://example.com/path";
    const lines = [createBufferLine(firstSegment), createBufferLine(secondSegment, true)];

    const wrappedLine = collectWrappedTerminalLinkLine(2, (index) => lines[index]);

    expect(wrappedLine?.text).toBe(`${firstSegment}${secondSegment}`);
    expect(extractTerminalLinks(wrappedLine?.text ?? "")).toEqual([
      {
        kind: "url",
        text: secondSegment,
        start: firstSegment.length,
        end: firstSegment.length + secondSegment.length,
      },
    ]);
  });
});

describe("resolvePathLinkTarget", () => {
  it("resolves relative paths against cwd", () => {
    expect(
      resolvePathLinkTarget(
        "src/components/ThreadTerminalDrawer.tsx:42:7",
        "/Users/julius/project",
      ),
    ).toBe("/Users/julius/project/src/components/ThreadTerminalDrawer.tsx:42:7");
  });

  it("keeps absolute paths unchanged", () => {
    expect(
      resolvePathLinkTarget("/Users/julius/project/src/main.ts:12", "/Users/julius/project"),
    ).toBe("/Users/julius/project/src/main.ts:12");
  });

  it("keeps Windows absolute paths with forward slashes unchanged", () => {
    expect(
      resolvePathLinkTarget("C:/Users/julius/project/src/main.ts:12", "C:\\Users\\julius\\project"),
    ).toBe("C:/Users/julius/project/src/main.ts:12");
  });

  it("keeps the line and column of a compiler diagnostic", () => {
    const [link] = extractTerminalLinks("/Users/julius/project/main.c:10:5: error: expected ';'");
    expect(resolvePathLinkTarget(link?.text ?? "", "/Users/julius/project")).toBe(
      "/Users/julius/project/main.c:10:5",
    );
  });
});

describe("isTerminalLinkActivation", () => {
  it("requires cmd on macOS", () => {
    expect(
      isTerminalLinkActivation(
        {
          metaKey: true,
          ctrlKey: false,
        },
        "MacIntel",
      ),
    ).toBe(true);
    expect(
      isTerminalLinkActivation(
        {
          metaKey: false,
          ctrlKey: true,
        },
        "MacIntel",
      ),
    ).toBe(false);
  });

  it("requires ctrl on non-macOS", () => {
    expect(
      isTerminalLinkActivation(
        {
          metaKey: false,
          ctrlKey: true,
        },
        "Win32",
      ),
    ).toBe(true);
    expect(
      isTerminalLinkActivation(
        {
          metaKey: true,
          ctrlKey: false,
        },
        "Linux",
      ),
    ).toBe(false);
  });
});

describe("terminal-links extended parsing (#47088-#51094)", () => {
  it("opens Gradle build script paths at the line that follows them (#47088)", () => {
    const line = "Build file '/repo/build.gradle' line: 24";
    expect(extractTerminalLinks(line)).toEqual([
      { kind: "path", text: "/repo/build.gradle:24", start: 12, end: 30 },
    ]);
  });

  it("opens bash, PHP, Perl, and directoryless Bash error paths at their line (#47119, #47398)", () => {
    expect(extractTerminalLinks("./deploy.sh: line 12: foo: command not found")).toEqual([
      { kind: "path", text: "./deploy.sh:12", start: 0, end: 11 },
    ]);
    expect(extractTerminalLinks("deploy.sh: line 12: foo: command not found")).toEqual([
      { kind: "path", text: "deploy.sh:12", start: 0, end: 9 },
    ]);
    expect(extractTerminalLinks("Fatal error in /var/www/index.php on line 42")).toEqual([
      { kind: "path", text: "/var/www/index.php:42", start: 15, end: 33 },
    ]);
    expect(extractTerminalLinks("syntax error at src/check.pl line 9")).toEqual([
      { kind: "path", text: "src/check.pl:9", start: 16, end: 28 },
    ]);
  });

  it("drops closing Markdown emphasis around URLs and paths (#47133, #47221, #47222, #47426)", () => {
    expect(extractTerminalLinks("(**https://example.com/docs**)")).toEqual([
      { kind: "url", text: "https://example.com/docs", start: 3, end: 27 },
    ]);
    expect(extractTerminalLinks("**(see https://example.com/docs)**")).toEqual([
      { kind: "url", text: "https://example.com/docs", start: 7, end: 31 },
    ]);
    expect(extractTerminalLinks("**see src/app.ts**")).toEqual([
      { kind: "path", text: "src/app.ts", start: 6, end: 16 },
    ]);
    expect(extractTerminalLinks("**(src/app.ts)**")).toEqual([
      { kind: "path", text: "src/app.ts", start: 3, end: 13 },
    ]);
  });

  it("does not pair closing quotes, escaped quotes, or apostrophes as path quotes (#50210)", () => {
    expect(extractTerminalLinks('say "done" and don\'t open src/a.ts')).toEqual([
      { kind: "path", text: "src/a.ts", start: 26, end: 34 },
    ]);
    expect(extractTerminalLinks('{"path": "my dir/a.txt"}')).toEqual([
      { kind: "path", text: "my dir/a.txt", start: 10, end: 22 },
    ]);
  });

  it("splits Markdown links labeled with a URL and opens local destination (#50485, #50951)", () => {
    expect(extractTerminalLinks("[https://example.com](https://docs.example.com/page)")).toEqual([
      { kind: "url", text: "https://example.com", start: 1, end: 20 },
      { kind: "url", text: "https://docs.example.com/page", start: 22, end: 51 },
    ]);
    expect(extractTerminalLinks("[https://example.com](file:///tmp/local.md)")).toEqual([
      { kind: "url", text: "https://example.com", start: 1, end: 20 },
      { kind: "path", text: "file:///tmp/local.md", start: 22, end: 42 },
    ]);
  });

  it.each([
    [
      "    at main (",
      "file:///tmp/esm/boom.mjs:2:9",
      ")",
      "file:///tmp/esm/boom.mjs#L2C9",
      "/tmp/esm/boom.mjs:2:9",
    ],
    [
      "    at main (",
      "file:///tmp/esm/boom.mjs#v1:2:9",
      ")",
      "file:///tmp/esm/boom.mjs#L2C9",
      "/tmp/esm/boom.mjs:2:9",
    ],
    [
      "**",
      "file:///tmp/esm/boom.mjs:2:9",
      "**",
      "file:///tmp/esm/boom.mjs#L2C9",
      "/tmp/esm/boom.mjs:2:9",
    ],
    [
      "    at main (",
      "file:///c%3A/my%20app/boom.mjs:10:15",
      ")",
      "file:///c:/my%20app/boom.mjs#L10C15",
      "c:/my app/boom.mjs:10:15",
    ],
  ])(
    "opens Node ESM stack frame %s%s%s at its location (#50584)",
    (prefix, frame, suffix, target, fsPath) => {
      const links = extractTerminalLinks(`${prefix}${frame}${suffix}`);
      expect(links).toEqual([
        { kind: "path", text: target, start: prefix.length, end: prefix.length + frame.length },
      ]);
      expect(resolveTerminalLinkTarget(links[0]?.text ?? "", "/repo")).toBe(target);
      expect(resolvePathLinkTarget(links[0]?.text ?? "", "/repo")).toBe(fsPath);
    },
  );

  it("extracts unquoted terminal paths under a project folder with spaces (#51094)", () => {
    const folder = "/Users/dev/my app";
    const line = "error at /Users/dev/my app/src/index.ts:12:4: boom";
    expect(extractTerminalLinks(line, folder)).toEqual([
      {
        kind: "path",
        text: "/Users/dev/my app/src/index.ts:12:4",
        start: 9,
        end: 44,
      },
    ]);
  });
});
