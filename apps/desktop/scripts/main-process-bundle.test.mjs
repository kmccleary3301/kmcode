import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeVM from "node:vm";
import * as NodeURL from "node:url";
import { build } from "vite-plus/pack";
import { assert, it } from "vite-plus/test";

import desktopConfig from "../vite.config.ts";

it("keeps lazy Linux imports and worker bundles from executing desktop startup twice", async () => {
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-desktop-bundle-"));
  try {
    const workerEntries = [
      "src/backend/DesktopBackendRecoveryWorker.ts",
      "src/cua/DesktopCuaWorker.ts",
      "src/electron/WindowsForegroundFocusWorker.ts",
      "src/snapShot/GlobalShiftShortcutWorker.ts",
      "src/snapShot/RegionSnapShotWorker.ts",
      "src/snapShot/SnapShotAccessibilityWorker.ts",
    ];
    await Promise.all([
      NodeFSP.mkdir(NodePath.join(directory, "src/backend"), { recursive: true }),
      NodeFSP.mkdir(NodePath.join(directory, "src/cua"), { recursive: true }),
      NodeFSP.mkdir(NodePath.join(directory, "src/electron"), { recursive: true }),
      NodeFSP.mkdir(NodePath.join(directory, "src/snapShot"), { recursive: true }),
    ]);
    await Promise.all([
      NodeFSP.writeFile(
        NodePath.join(directory, "src/main.ts"),
        `import { shared } from "./shared.ts";
process.emit("startup", shared.value);
void import("./linux.ts").then(({ result }) => process.emit("ready", result));`,
      ),
      NodeFSP.writeFile(
        NodePath.join(directory, "src/shared.ts"),
        "export const shared = { value: 42 };",
      ),
      NodeFSP.writeFile(
        NodePath.join(directory, "src/linux.ts"),
        'import { shared } from "./shared.ts"; export const result = shared.value + 1;',
      ),
      ...workerEntries.map((entry) =>
        NodeFSP.writeFile(
          NodePath.join(directory, entry),
          'import { shared } from "../shared.ts"; process.emit("worker", shared.value);',
        ),
      ),
    ]);
    assert.ok(Array.isArray(desktopConfig.pack));
    const fixtureEntries = new Set(["src/main.ts", ...workerEntries]);
    for (const packConfig of desktopConfig.pack) {
      if (!Array.isArray(packConfig.entry)) continue;
      if (!packConfig.entry.some((entry) => fixtureEntries.has(entry))) continue;
      await build({
        ...packConfig,
        config: false,
        cwd: directory,
        tsconfig: false,
        sourcemap: false,
        onSuccess: undefined,
        logLevel: "silent",
      });
    }

    const outputDirectory = NodePath.join(directory, "dist-electron");
    const filenames = (await NodeFSP.readdir(outputDirectory, { recursive: true })).filter(
      (filename) => filename.endsWith(".cjs"),
    );
    const sources = new Map(
      await Promise.all(
        filenames.map(async (filename) => {
          const path = NodePath.join(outputDirectory, filename);
          return [path, await NodeFSP.readFile(path, "utf8")];
        }),
      ),
    );
    const modules = new Map();
    const startups = [];
    const workers = [];
    const ready = Promise.withResolvers();
    const load = (filename, cacheModule = true) => {
      const cached = modules.get(filename);
      if (cached) return cached.exports;
      const module = { exports: {} };
      if (cacheModule) modules.set(filename, module);
      const source = sources.get(filename);
      assert.ok(source, `Missing bundle: ${filename}`);
      NodeVM.runInNewContext(source, {
        exports: module.exports,
        module,
        require: (specifier) => load(NodePath.resolve(NodePath.dirname(filename), specifier)),
        process: {
          emit: (event, value) => {
            if (event === "startup") startups.push(value);
            if (event === "worker") workers.push(value);
            if (event === "ready") ready.resolve(value);
          },
        },
      });
      return module.exports;
    };

    load(NodePath.join(outputDirectory, "main.cjs"), false);
    assert.equal(await ready.promise, 43);
    assert.deepEqual(startups, [42]);
    for (const entry of workerEntries) {
      load(NodePath.join(outputDirectory, entry.replace(/^src\//, "").replace(/\.ts$/, ".cjs")));
    }
    assert.deepEqual(
      workers,
      workerEntries.map(() => 42),
    );
    assert.deepEqual(startups, [42]);
  } finally {
    await NodeFSP.rm(directory, { recursive: true, force: true });
  }
});

it("loads the emitted packaged boot entry and backend cache preload", async () => {
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-desktop-boot-"));
  try {
    const entries = ["src/boot.ts", "src/compileCache.ts"];
    assert.ok(Array.isArray(desktopConfig.pack));
    for (const packConfig of desktopConfig.pack) {
      if (!Array.isArray(packConfig.entry)) continue;
      if (!packConfig.entry.some((entry) => entries.includes(entry))) continue;
      await build({
        ...packConfig,
        entry: packConfig.entry.map((entry) =>
          NodeURL.fileURLToPath(new URL(`../${entry}`, import.meta.url)),
        ),
        outDir: NodePath.join(directory, "dist-electron"),
        config: false,
        cwd: directory,
        tsconfig: false,
        sourcemap: false,
        onSuccess: undefined,
        logLevel: "silent",
      });
    }
    const outputDirectory = NodePath.join(directory, "dist-electron");
    const fixture = `console.log(require('node:module').getCompileCacheDir() ? 'cached' : 'uncached');`;
    await NodeFSP.writeFile(NodePath.join(outputDirectory, "main.cjs"), fixture);
    await NodeFSP.writeFile(
      NodePath.join(outputDirectory, "backend.mjs"),
      `import { getCompileCacheDir } from 'node:module'; console.log(getCompileCacheDir() ? 'cached' : 'uncached');`,
    );
    for (const disabled of [false, true]) {
      for (const args of [
        [NodePath.join(outputDirectory, "boot.cjs")],
        [
          "--require",
          NodePath.join(outputDirectory, "compileCache.cjs"),
          NodePath.join(outputDirectory, "backend.mjs"),
        ],
      ]) {
        const child = NodeChildProcess.spawnSync(process.execPath, args, {
          encoding: "utf8",
          env: {
            ...process.env,
            APPIMAGE: "",
            NODE_COMPILE_CACHE: undefined,
            NODE_DISABLE_COMPILE_CACHE: disabled ? "1" : undefined,
            XDG_CACHE_HOME: directory,
            TMPDIR: directory,
            TEMP: directory,
            TMP: directory,
          },
        });
        assert.equal(child.status, 0, child.stderr);
        assert.equal(child.stdout.trim(), disabled ? "uncached" : "cached");
      }
    }
  } finally {
    await NodeFSP.rm(directory, { recursive: true, force: true });
  }
});

it("bundles cua-hud-preload as a self-contained sandboxed preload wiring HUD state and actions", async () => {
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-desktop-cua-hud-"));
  try {
    assert.ok(Array.isArray(desktopConfig.pack));
    const packConfig = desktopConfig.pack.find(
      (config) => Array.isArray(config.entry) && config.entry.includes("src/cua-hud-preload.ts"),
    );
    assert.ok(packConfig, "Missing vite pack entry for src/cua-hud-preload.ts");
    await build({
      ...packConfig,
      config: false,
      cwd: NodePath.join(import.meta.dirname, ".."),
      outDir: directory,
      sourcemap: false,
      onSuccess: undefined,
      logLevel: "silent",
    });

    const emittedFiles = (await NodeFSP.readdir(directory)).filter((name) => name.endsWith(".cjs"));
    assert.deepEqual(emittedFiles, ["cua-hud-preload.cjs"]);
    const source = await NodeFSP.readFile(NodePath.join(directory, "cua-hud-preload.cjs"), "utf8");

    const requiredModules = [];
    const sent = [];
    const ipcListeners = new Map();
    const createElement = () => {
      const listeners = new Map();
      return {
        dataset: {},
        style: {},
        textContent: "",
        hidden: false,
        disabled: false,
        addEventListener: (event, fn) => listeners.set(event, fn),
        trigger: (event, payload = {}) => listeners.get(event)?.(payload),
      };
    };
    const elements = new Map([
      ["dot", createElement()],
      ["status", createElement()],
      ["target", createElement()],
      ["takeover", createElement()],
      ["stop", createElement()],
    ]);
    const docListeners = new Map();
    const winListeners = new Map();
    const documentStub = {
      readyState: "loading",
      documentElement: { dataset: {} },
      getElementById: (id) => elements.get(id) ?? null,
      addEventListener: (event, fn) => docListeners.set(event, fn),
    };
    const windowStub = {
      addEventListener: (event, fn) => winListeners.set(event, fn),
    };

    NodeVM.runInNewContext(source, {
      document: documentStub,
      window: windowStub,
      require: (specifier) => {
        requiredModules.push(specifier);
        assert.equal(specifier, "electron");
        return {
          ipcRenderer: {
            on: (channel, listener) => ipcListeners.set(channel, listener),
            send: (channel, payload) => sent.push({ channel, payload }),
          },
        };
      },
    });

    assert.deepEqual(requiredModules, ["electron"]);
    const onState = ipcListeners.get("cua-hud:state");
    assert.equal(typeof onState, "function");

    onState(
      {},
      { phase: "seeing", label: "Seeing", target: "Calculator", color: "#3b82f6", pulsing: true },
    );
    documentStub.readyState = "interactive";
    winListeners.get("DOMContentLoaded")?.();

    assert.equal(documentStub.documentElement.dataset.phase, "seeing");
    assert.equal(elements.get("dot").dataset.phase, "seeing");
    assert.equal(elements.get("dot").dataset.pulsing, "true");
    assert.equal(elements.get("dot").style.backgroundColor, "#3b82f6");
    assert.equal(elements.get("status").textContent, "Seeing");
    assert.equal(elements.get("target").textContent, "Calculator");
    assert.equal(elements.get("target").hidden, false);

    elements.get("takeover").trigger("click");
    elements.get("stop").trigger("click");
    let prevented = false;
    docListeners.get("keydown")?.({ key: "Escape", preventDefault: () => (prevented = true) });

    assert.equal(prevented, true);
    assert.deepEqual(sent, [
      { channel: "cua-hud:action", payload: "takeover" },
      { channel: "cua-hud:action", payload: "stop" },
      { channel: "cua-hud:action", payload: "takeover" },
    ]);
  } finally {
    await NodeFSP.rm(directory, { recursive: true, force: true });
  }
});
