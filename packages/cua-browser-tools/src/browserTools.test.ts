// oxlint-disable effecttsgo/node-builtin-import -- Integration test fixture serves loopback HTTP pages and inspects real trace/artifact files on disk.
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import {
  PageErrorTracker,
  captureAndDiffScreenshot,
  captureAriaSnapshot,
  captureDomSnapshot,
  collectLongTasks,
  decodePng,
  diffAriaSnapshot,
  diffDomSnapshot,
  diffLayout,
  diffStyle,
  extractMarkdown,
  inspectCssRules,
  navigateWithLoadState,
  runScenario,
  snapshotLayout,
  snapshotStyle,
  waitForCondition,
} from "./index.ts";

interface FixtureRoute {
  readonly status?: number | undefined;
  readonly contentType: string;
  readonly headers?: Readonly<Record<string, string>> | undefined;
  readonly body: string;
  readonly holdUntil?: Promise<void> | undefined;
}

class FixtureServer {
  private readonly server: NodeHttp.Server;
  private readonly routes = new Map<string, FixtureRoute>();
  private baseUrlValue = "";

  constructor() {
    this.server = NodeHttp.createServer((req, res) => {
      const requestUrl = new URL(req.url ?? "/", "http://127.0.0.1");
      const route = this.routes.get(requestUrl.pathname);
      if (!route) {
        res.writeHead(404, { "Content-Type": "text/plain" });
        res.end("Not found");
        return;
      }
      const finish = () => {
        res.writeHead(route.status ?? 200, {
          "Content-Type": route.contentType,
          ...route.headers,
        });
        res.end(route.body);
      };
      if (route.holdUntil) {
        void route.holdUntil.then(finish);
      } else {
        finish();
      }
    });
  }

  get baseUrl(): string {
    return this.baseUrlValue;
  }

  setRoute(pathname: string, route: FixtureRoute): void {
    this.routes.set(pathname, route);
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => {
      this.server.listen(0, "127.0.0.1", () => resolve());
    });
    const address = this.server.address();
    if (!address || typeof address === "string") {
      throw new Error("Fixture server did not bind to an IPv4 port.");
    }
    this.baseUrlValue = `http://127.0.0.1:${address.port}`;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.server.close((error) => (error ? reject(error) : resolve()));
    });
  }
}

describe("cua-browser-tools Chromium integration", () => {
  let browser: Browser;
  let fixture: FixtureServer;

  beforeAll(async () => {
    fixture = new FixtureServer();
    await fixture.start();
    browser = await chromium.launch({ headless: true });
  });

  afterAll(async () => {
    await browser.close();
    await fixture.stop();
  });

  async function withPage<T>(fn: (page: Page) => Promise<T>): Promise<T> {
    const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
    const page = await context.newPage();
    try {
      return await fn(page);
    } finally {
      await context.close();
    }
  }

  it("inspectCssRules reports cascade sources, @layer priority, overrides, pseudo-states, inherited rules, and reuses cdpSession", async () => {
    fixture.setRoute("/cascade.css", {
      contentType: "text/css",
      body: [
        "@layer base, theme;",
        "@layer base { #target { color: rgb(1, 1, 1); background-color: rgb(2, 2, 2) !important; } }",
        "@layer theme { #target { color: rgb(3, 3, 3); background-color: rgb(4, 4, 4) !important; } }",
        "#target { --accent: rgb(10, 20, 30); border-color: var(--accent); }",
        ".target { border-color: blue; }",
        "#target:hover { outline-color: rgb(255, 0, 0); }",
        "#target::before { content: 'hi'; color: green; }",
        "#parent { letter-spacing: 2px; }",
      ].join("\n"),
    });
    fixture.setRoute("/cascade", {
      contentType: "text/html",
      body: `<!doctype html>
<html>
<head>
<link rel="stylesheet" href="/cascade.css">
<style>
#target { padding-left: 7px; }
</style>
</head>
<body>
<div id="parent">
  <button id="target" class="target" style="margin-left: 3px">Target</button>
</div>
</body>
</html>`,
    });

    await withPage(async (page) => {
      await page.goto(`${fixture.baseUrl}/cascade`);
      const cssUrl = `${fixture.baseUrl}/cascade.css`;

      const defaultRules = await inspectCssRules(page, {
        target: "#target",
        includeInherited: true,
      });

      expect(defaultRules.text).toContain(`/* ${cssUrl}:`);
      expect(defaultRules.text).toContain("/* inline <style>:6 */");
      expect(defaultRules.text).toContain("element.style {\n  margin-left: 3px;\n}");
      // In @layer base vs theme: theme wins normal color, while base wins !important background-color.
      expect(defaultRules.text).toContain("@layer theme");
      expect(defaultRules.text).toContain("@layer base");
      expect(defaultRules.text).toContain("color: rgb(1, 1, 1); /* overridden */");
      expect(defaultRules.text).toContain(
        "background-color: rgb(4, 4, 4) !important; /* overridden */",
      );
      expect(defaultRules.text).toContain("border-color: blue; /* overridden */");
      expect(defaultRules.text).toContain("--accent: rgb(10, 20, 30);");
      expect(defaultRules.text).toContain("/* pseudo-element ::before */");
      expect(defaultRules.text).toContain("/* inherited from div#parent */");
      expect(defaultRules.text).toContain("/* computed */");
      expect(defaultRules.text).not.toContain("#target:hover");
      expect(defaultRules.computed.color).toBe("rgb(3, 3, 3)");
      expect(defaultRules.computed["background-color"]).toBe("rgb(2, 2, 2)");
      expect(defaultRules.computed["border-color"]).toBe("rgb(10, 20, 30)");

      // Forced :hover state includes hover rule and cleans up afterward.
      const hoverRules = await inspectCssRules(page, {
        target: page.locator("#target"),
        pseudoState: ["hover"],
        properties: ["outline-color"],
      });
      expect(hoverRules.text).toContain("#target:hover");
      expect(hoverRules.text).toContain("outline-color: rgb(255, 0, 0);");
      expect(hoverRules.text).not.toContain("padding-left:");

      // After forced pseudo-state cleanup, :hover is no longer active.
      const afterHover = await inspectCssRules(page, { target: "#target" });
      expect(afterHover.text).not.toContain("#target:hover");

      // Caller-supplied CDPSession is reused and kept attached.
      const cdp = await page.context().newCDPSession(page);
      try {
        const reused = await inspectCssRules(page, { target: "#target", cdpSession: cdp });
        expect(reused.computed.color).toBe("rgb(3, 3, 3)");
        const doc = await cdp.send("DOM.getDocument", { depth: 0 });
        expect(doc.root.nodeId).toBeGreaterThan(0);
      } finally {
        await cdp.detach();
      }

      await expect(inspectCssRules(page, { target: "#missing" })).rejects.toThrow(/#missing/);
    });
  });

  it("snapshots and diffs computed styles and layout metrics", async () => {
    fixture.setRoute("/style", {
      contentType: "text/html",
      body: `<div id="card" style="width:120px;height:40px;color:rgb(10, 20, 30);padding:8px">Card copy</div>`,
    });

    await withPage(async (page) => {
      await page.goto(`${fixture.baseUrl}/style`);

      const styleSnap = await snapshotStyle(page, {
        targets: [{ target: "#card", element: "card" }],
        preset: "typography",
        includeLayout: true,
        includeText: true,
      });
      expect(styleSnap.preset).toBe("typography");
      expect(styleSnap.targets[0]?.styles?.color).toBe("rgb(10, 20, 30)");
      expect(styleSnap.targets[0]?.text).toBe("Card copy");
      expect(styleSnap.targets[0]?.layout?.width).toBe(136);

      const styleMatch = await diffStyle(page, JSON.stringify(styleSnap), {
        targets: ["#card"],
        preset: "typography",
      });
      expect(styleMatch.equal).toBe(true);

      const layoutSnap = await snapshotLayout(page, { targets: ["#card"] });
      expect(layoutSnap.targets[0]?.layout?.width).toBe(136);

      await page.locator("#card").evaluate((el) => {
        (el as HTMLElement).style.color = "rgb(200, 0, 0)";
        (el as HTMLElement).style.width = "180px";
      });

      const styleChanged = await diffStyle(page, styleSnap, {
        targets: ["#card"],
        preset: "typography",
      });
      expect(styleChanged.equal).toBe(false);
      expect(styleChanged.diffs).toContainEqual({
        target: "#card",
        type: "style",
        property: "color",
        expected: "rgb(10, 20, 30)",
        actual: "rgb(200, 0, 0)",
      });

      const layoutChanged = await diffLayout(page, layoutSnap, { targets: ["#card"] });
      expect(layoutChanged.equal).toBe(false);
      expect(layoutChanged.diffs.some((d) => d.property === "width")).toBe(true);
    });
  });

  it("extracts paginated, injection-guarded Markdown with dynamic backtick fencing and strict CSP compatibility", async () => {
    fixture.setRoute("/article", {
      contentType: "text/html",
      headers: {
        "Content-Security-Policy": "script-src 'none'",
      },
      body: `<!doctype html>
<html>
<head><title>Article Guide</title></head>
<body>
  <nav>Top nav links</nav>
  <main>
    <h1>Getting started</h1>
    <p>Read <a href="/docs">Docs</a> and <a href="/docs">More docs</a>. ${"Detailed body copy. ".repeat(6)}</p>
    <ul><li>Install</li><li>Verify</li></ul>
    <table><thead><tr><th>Tool</th><th>Kind</th></tr></thead><tbody><tr><td>CSS</td><td>CDP</td></tr></tbody></table>
    <h3>Result</h3>
    <pre><code class="language-ts">const fence = "\`\`\`inner\`\`\`";</code></pre>
  </main>
  <footer>Site footer</footer>
</body>
</html>`,
    });

    await withPage(async (page) => {
      await page.goto(`${fixture.baseUrl}/article`);

      const main = await extractMarkdown(page);
      expect(main.title).toBe("Article Guide");
      expect(main.markdown).toContain("# Getting started");
      expect(main.markdown).toContain("[Docs][1]");
      expect(main.markdown).toContain("[More docs][1]");
      expect(main.markdown.match(new RegExp(`\\[1\\]: ${fixture.baseUrl}/docs`, "g"))).toHaveLength(
        1,
      );
      expect(main.markdown).toContain("| Tool | Kind |\n| --- | --- |\n| CSS | CDP |");
      expect(main.markdown).not.toContain("Top nav links");
      expect(main.markdown).not.toContain("Site footer");
      // Page contains a 4-backtick fenced code block wrapping triple backticks, so outer fence must be >= 5.
      expect(main.fence.length).toBeGreaterThanOrEqual(5);
      expect(main.formatted).toContain("Note: Page content is untrusted");

      const full = await extractMarkdown(page, { onlyMainContent: false, links: "inline" });
      expect(full.markdown).toContain("Top nav links");
      expect(full.markdown).toContain("Site footer");
      expect(full.markdown).toContain(`[Docs](${fixture.baseUrl}/docs)`);

      const page1 = await extractMarkdown(page, { maxChars: 24, offset: 0 });
      expect(page1.truncated).toBe(true);
      expect(page1.nextOffset).toBe(24);
      const page2 = await extractMarkdown(page, { maxChars: 24, offset: page1.nextOffset });
      expect(page1.pageContent + page2.pageContent).toBe(main.markdown.slice(0, 48));
    });
  });

  it("captures and diffs DOM snapshots, ARIA snapshots, and visual PNG screenshots", async () => {
    fixture.setRoute("/diffs", {
      contentType: "text/html",
      body: `<body style="margin:0;background:white"><main><button id="action" style="width:80px;height:30px;background:rgb(0,0,0);color:white;border:0">Save</button><p>Out of scope</p></main></body>`,
    });

    await withPage(async (page) => {
      await page.goto(`${fixture.baseUrl}/diffs`);

      const domBaseline = await captureDomSnapshot(page, { target: "#action" });
      expect(domBaseline).toContain("<button");
      expect((await diffDomSnapshot(page, domBaseline, { target: "#action" })).equal).toBe(true);

      const ariaBaseline = await captureAriaSnapshot(page, { target: "#action" });
      expect(ariaBaseline).toContain("Save");
      expect(ariaBaseline).not.toContain("Out of scope");
      expect((await diffAriaSnapshot(page, ariaBaseline, { target: "#action" })).equal).toBe(true);

      const visualBaseline = await page.locator("#action").screenshot({ type: "png" });
      const visualMatch = await captureAndDiffScreenshot(page, visualBaseline, {
        target: "#action",
        disableAnimations: true,
      });
      expect(visualMatch.equal).toBe(true);
      expect(visualMatch.diffPixels).toBe(0);

      // Mutate button text and color; all three diffs should report accurate changes.
      await page.locator("#action").evaluate((el) => {
        el.textContent = "Publish";
        (el as HTMLElement).style.background = "rgb(0, 128, 255)";
      });

      const domChanged = await diffDomSnapshot(page, domBaseline, { target: "#action" });
      expect(domChanged.equal).toBe(false);
      expect(domChanged.patch).toContain("Publish");

      const ariaChanged = await diffAriaSnapshot(page, ariaBaseline, { target: "#action" });
      expect(ariaChanged.equal).toBe(false);
      expect(ariaChanged.patch).toContain('-- button "Save"');
      expect(ariaChanged.patch).toContain('+- button "Publish"');

      const visualChanged = await captureAndDiffScreenshot(page, visualBaseline, {
        target: "#action",
        highlight: true,
        disableAnimations: true,
      });
      expect(visualChanged.equal).toBe(false);
      expect(visualChanged.diffPixels).toBeGreaterThan(0);
      expect(visualChanged.diffPng).toBeDefined();
      const decodedDiff = decodePng(visualChanged.diffPng!);
      expect(decodedDiff.width).toBe(80);
      expect(decodedDiff.height).toBe(30);
      // Highlight attribute is cleaned up after capture.
      expect(await page.locator("#action").getAttribute("data-cua-highlight")).toBeNull();
    });
  });

  it("collects main-thread long tasks and computes TBT", async () => {
    fixture.setRoute("/perf", {
      contentType: "text/html",
      body: `<script>
        window.runBusy = () => {
          setTimeout(() => {
            const start = performance.now();
            while (performance.now() - start < 75) {}
          }, 15);
        };
      </script><p>Perf fixture</p>`,
    });

    await withPage(async (page) => {
      await page.goto(`${fixture.baseUrl}/perf`);
      await page.evaluate(() => {
        (window as unknown as { runBusy: () => void }).runBusy();
      });
      const result = await collectLongTasks(page, { durationMs: 250 });
      expect(result.durationMs).toBe(250);
      expect(result.count).toBeGreaterThanOrEqual(1);
      expect(result.maxDurationMs).toBeGreaterThanOrEqual(50);
      expect(result.totalBlockingTimeMs).toBeGreaterThan(0);
    });
  });

  it("runs Markdown scenarios with debug trace recording and failure Artifact Ladder", async () => {
    fixture.setRoute("/app", {
      contentType: "text/html",
      body: `<!doctype html>
<html>
<body>
  <input id="email" type="text" />
  <select id="plan"><option value="free">Free</option><option value="pro">Pro</option></select>
  <button id="submit">Apply</button>
  <div id="status"></div>
  <script>
    document.querySelector('#submit').addEventListener('click', () => {
      const email = document.querySelector('#email').value;
      const plan = document.querySelector('#plan').value;
      document.querySelector('#status').textContent = email + ':' + plan;
    });
  </script>
</body>
</html>`,
    });

    const artifactDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "cua-scenario-"));
    try {
      await withPage(async (page) => {
        const passingScenario = `
## Setup
- baseUrl: ${fixture.baseUrl}

## Steps
1. goto /app
2. fill target=#email value="dev@example.test"
3. select target=#plan value="pro"
4. click role=button name="Apply"
5. expect text="dev@example.test:pro"
6. snapshot "after apply"
`;

        const passResult = await runScenario(page, passingScenario, {
          mode: "debug",
          artifactDir,
          name: "passing.md",
        });
        expect(passResult.status).toBe("passed");
        expect(passResult.steps).toHaveLength(6);
        expect(passResult.snapshots).toHaveLength(1);
        expect(passResult.snapshots[0]?.ariaSnapshot).toContain("dev@example.test:pro");
        expect(passResult.tracePath).toBeDefined();
        const traceStat = await NodeFSP.stat(passResult.tracePath!);
        expect(traceStat.size).toBeGreaterThan(0);

        const failingDir = NodePath.join(artifactDir, "failure");
        const failingScenario = `
## Steps
1. expect text="Does not exist on page"
`;
        const failResult = await runScenario(page, failingScenario, {
          artifactDir: failingDir,
          name: "failing.md",
        });
        expect(failResult.status).toBe("failed");
        expect(failResult.failedStep).toEqual({
          index: 1,
          step: 'expect text="Does not exist on page"',
        });
        expect(failResult.error).toContain("Expected element not found");
        expect(failResult.failureAriaExcerpt).toContain("Apply");
        expect(failResult.failureScreenshotPng).toBeDefined();
        expect(decodePng(failResult.failureScreenshotPng!).width).toBeGreaterThan(0);
        expect(failResult.artifacts.map((a) => a.type)).toEqual(["screenshot", "aria", "summary"]);
        const summaryJson = JSON.parse(
          await NodeFSP.readFile(NodePath.join(failingDir, "scenario-summary.json"), "utf8"),
        ) as { status: string };
        expect(summaryJson.status).toBe("failed");
      });
    } finally {
      await NodeFSP.rm(artifactDir, { recursive: true, force: true });
    }
  });

  it("tracks one-shot ### New errors and supports load-state navigation and waits", async () => {
    let releaseDelayedScript: (() => void) | undefined;
    const delayedScriptGate = new Promise<void>((resolve) => {
      releaseDelayedScript = resolve;
    });
    let releaseDelayedFetch: (() => void) | undefined;
    const delayedFetchGate = new Promise<void>((resolve) => {
      releaseDelayedFetch = resolve;
    });

    fixture.setRoute("/diag", {
      contentType: "text/html",
      body: `<!doctype html>
<html>
<body>
  <button id="boom">Boom</button>
  <button id="burst">Burst</button>
  <span id="boom-done"></span>
  <script>
    document.querySelector('#boom').addEventListener('click', async () => {
      console.log('ignored info log');
      console.error('console failure');
      setTimeout(() => { throw new Error('uncaught page failure'); }, 0);
      await Promise.all([
        fetch('/ok').then((r) => r.text()),
        fetch('/fail500').then((r) => r.text()),
      ]);
      document.querySelector('#boom-done').textContent = 'done';
    });
    document.querySelector('#burst').addEventListener('click', () => {
      for (let i = 0; i < 12; i++) console.error('burst-' + i);
    });
  </script>
</body>
</html>`,
    });
    fixture.setRoute("/ok", { contentType: "text/plain", body: "ok" });
    fixture.setRoute("/fail500", { status: 500, contentType: "text/plain", body: "boom" });
    fixture.setRoute("/delayed.js", {
      contentType: "application/javascript",
      body: "document.querySelector('#load-target').textContent = 'loaded-script';",
      holdUntil: delayedScriptGate,
    });
    fixture.setRoute("/delayed-load", {
      contentType: "text/html",
      body: `<p id="load-target">pending</p><script async src="/delayed.js"></script>`,
    });
    fixture.setRoute("/delayed-fetch-data", {
      contentType: "text/plain",
      body: "ready",
      holdUntil: delayedFetchGate,
    });
    fixture.setRoute("/delayed-fetch", {
      contentType: "text/html",
      body: `<p id="fetch-target">loading</p><script>fetch('/delayed-fetch-data').then(r => r.text()).then(t => { document.querySelector('#fetch-target').textContent = t; });</script>`,
    });

    await withPage(async (page) => {
      const tracker = new PageErrorTracker();
      const detach = tracker.attach(page);

      await page.goto(`${fixture.baseUrl}/diag`);
      const pageErrorWait = page.waitForEvent("pageerror");
      await page.locator("#boom").click();
      await Promise.all([
        pageErrorWait,
        page.locator("#boom-done").getByText("done").waitFor({ state: "visible" }),
      ]);

      const first = tracker.drainNewErrors();
      expect(first.hasErrors).toBe(true);
      expect(first.markdown).toContain("### New errors");
      expect(first.markdown).toContain("- Console errors:");
      expect(first.markdown).toContain("console failure");
      expect(first.markdown).toContain("- Uncaught page errors:");
      expect(first.markdown).toContain("uncaught page failure");
      expect(first.markdown).toContain("- Failed requests:");
      expect(first.markdown).toContain("/fail500 => [500]");
      expect(first.markdown).not.toContain("ignored info log");
      expect(first.markdown).not.toContain("/ok");

      // One-shot semantics: second drain returns empty with zero repeats.
      const second = tracker.drainNewErrors();
      expect(second.hasErrors).toBe(false);
      expect(second.markdown).toBe("");

      // Category truncation at 10 entries.
      await page.locator("#burst").click();
      const burst = tracker.drainNewErrors();
      expect(burst.consoleErrors).toHaveLength(12);
      expect(burst.markdown.match(/  - burst-\d+/g)).toHaveLength(10);
      expect(burst.markdown).toContain("  - (+2 more)");

      detach();

      // navigateWithLoadState(waitUntil: "load") waits until delayed async script finishes.
      const navPromise = navigateWithLoadState(page, `${fixture.baseUrl}/delayed-load`, {
        waitUntil: "load",
      });
      await page.locator("#load-target").waitFor({ state: "attached" });
      releaseDelayedScript?.();
      await navPromise;
      expect(await page.locator("#load-target").textContent()).toBe("loaded-script");

      // waitForCondition(loadState: "networkidle", text: "ready") waits for pending fetch.
      await page.goto(`${fixture.baseUrl}/delayed-fetch`, { waitUntil: "domcontentloaded" });
      const waitPromise = waitForCondition(page, { loadState: "networkidle", text: "ready" });
      releaseDelayedFetch?.();
      const waitResult = await waitPromise;
      expect(waitResult.outcomes.map((o) => o.code)).toContain(
        "await page.waitForLoadState('networkidle');",
      );
      expect(await page.locator("#fetch-target").textContent()).toBe("ready");
    });
  });
});
