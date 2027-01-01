// oxlint-disable effecttsgo/node-builtin-import -- Spawns an external headless Chromium process to verify connectOverCDP transport parity.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { chromium } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import {
  PageErrorTracker,
  captureAndDiffScreenshot,
  captureAriaSnapshot,
  captureDomSnapshot,
  collectLongTasks,
  diffAriaSnapshot,
  diffDomSnapshot,
  extractMarkdown,
  inspectCssRules,
  runScenario,
  snapshotLayout,
  snapshotStyle,
} from "./index.ts";

async function launchExternalCdpChromium(): Promise<{
  readonly cdpUrl: string;
  readonly close: () => Promise<void>;
}> {
  const userDataDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "cua-cdp-profile-"));
  const executablePath = chromium.executablePath();
  const child = NodeChildProcess.spawn(
    executablePath,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      "--remote-debugging-address=127.0.0.1",
      `--user-data-dir=${userDataDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "about:blank",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );

  const cdpUrl = await new Promise<string>((resolve, reject) => {
    let stderr = "";
    const onData = (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
      const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match?.[1]) {
        cleanup();
        resolve(match[1]);
      }
    };
    const onExit = (code: number | null) => {
      cleanup();
      reject(new Error(`Chromium exited early (${String(code)}): ${stderr}`));
    };
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };
    const cleanup = () => {
      child.stderr.off("data", onData);
      child.off("exit", onExit);
      child.off("error", onError);
    };
    child.stderr.on("data", onData);
    child.on("exit", onExit);
    child.on("error", onError);
  });

  return {
    cdpUrl,
    close: async () => {
      if (child.exitCode === null) {
        const exited = new Promise<void>((resolve) => {
          child.once("exit", () => resolve());
        });
        child.kill("SIGTERM");
        await exited;
      }
      await NodeFSP.rm(userDataDir, { recursive: true, force: true });
    },
  };
}

describe("external CDP-connected Chromium parity", () => {
  let externalBrowser: { readonly cdpUrl: string; readonly close: () => Promise<void> };
  let server: NodeHttp.Server;
  let baseUrl: string;

  beforeAll(async () => {
    server = NodeHttp.createServer((req, res) => {
      if (req.url === "/fail") {
        res.writeHead(503, { "Content-Type": "text/plain" });
        res.end("unavailable");
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(`<!doctype html>
<html>
<head>
  <title>CDP Parity</title>
  <style>
    #hero { color: rgb(12, 34, 56); width: 100px; height: 32px; }
    #hero:hover { color: rgb(255, 0, 0); }
  </style>
</head>
<body>
  <main>
    <h1 id="hero">CDP Parity Heading</h1>
    <p>Paragraph text long enough to trigger main content scoring across external CDP sessions.</p>
    <button id="emit">Emit Error</button>
  </main>
  <script>
    document.querySelector('#emit').addEventListener('click', () => {
      console.error('cdp-console-error');
      fetch('/fail');
    });
  </script>
</body>
</html>`);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Server failed to bind");
    }
    baseUrl = `http://127.0.0.1:${address.port}`;
    externalBrowser = await launchExternalCdpChromium();
  });

  afterAll(async () => {
    await externalBrowser.close();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  });

  it("runs every browser tool identically over chromium.connectOverCDP", async () => {
    const browser = await chromium.connectOverCDP(externalBrowser.cdpUrl);
    try {
      const context = browser.contexts()[0] ?? (await browser.newContext());
      const page = await context.newPage();
      const tracker = new PageErrorTracker();
      const detach = tracker.attach(page);

      try {
        await page.goto(baseUrl);

        const css = await inspectCssRules(page, { target: "#hero", pseudoState: ["hover"] });
        expect(css.text).toContain("#hero:hover");
        expect(css.computed.color).toBe("rgb(255, 0, 0)");

        const styles = await snapshotStyle(page, { targets: ["#hero"], preset: "typography" });
        expect(styles.targets[0]?.styles?.color).toBe("rgb(12, 34, 56)");

        const layout = await snapshotLayout(page, { targets: ["#hero"] });
        expect(layout.targets[0]?.layout?.width).toBe(100);

        const md = await extractMarkdown(page);
        expect(md.title).toBe("CDP Parity");
        expect(md.markdown).toContain("# CDP Parity Heading");

        const dom = await captureDomSnapshot(page, { target: "#hero" });
        expect((await diffDomSnapshot(page, dom, { target: "#hero" })).equal).toBe(true);

        const aria = await captureAriaSnapshot(page, { target: "#hero" });
        expect((await diffAriaSnapshot(page, aria, { target: "#hero" })).equal).toBe(true);

        const baselinePng = await page.locator("#hero").screenshot({ type: "png" });
        const visual = await captureAndDiffScreenshot(page, baselinePng, { target: "#hero" });
        expect(visual.equal).toBe(true);

        const perf = await collectLongTasks(page, { durationMs: 25 });
        expect(perf.durationMs).toBe(25);
        expect(typeof perf.count).toBe("number");

        const scenario = await runScenario(
          page,
          `## Steps\n1. expect text="CDP Parity Heading"\n2. snapshot "cdp-check"`,
        );
        expect(scenario.status).toBe("passed");
        expect(scenario.snapshots[0]?.ariaSnapshot).toContain("CDP Parity Heading");

        const failResp = page.waitForResponse((r) => r.url().endsWith("/fail"));
        await page.locator("#emit").click();
        await failResp;

        const errors = tracker.drainNewErrors();
        expect(errors.hasErrors).toBe(true);
        expect(errors.markdown).toContain("cdp-console-error");
        expect(errors.markdown).toContain("/fail => [503]");
        expect(tracker.drainNewErrors().hasErrors).toBe(false);
      } finally {
        detach();
        await page.close();
      }
    } finally {
      await browser.close();
    }
  });
});
