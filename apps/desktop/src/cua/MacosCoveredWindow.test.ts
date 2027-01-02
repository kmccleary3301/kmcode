// oxlint-disable effecttsgo/node-builtin-import -- Stages a stand-in for the native window helper.

import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { expect, it } from "vite-plus/test";

import { createMacosWindowHolder } from "./MacosCoveredWindow.ts";

it("lets the agent look at a window when the helper hangs or dies, then starts another", async () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "covered-window-"));
  const helper = NodePath.join(dir, "helper");
  NodeFS.writeFileSync(
    helper,
    `#!${process.execPath}
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { hold } = JSON.parse(line);
  if (hold === 3) process.exit(1);
  if (hold !== 4) console.log(JSON.stringify({ type: "held", windowId: hold, asleep: hold === 2 }));
});
`,
    { mode: 0o755 },
  );
  const holder = createMacosWindowHolder(helper, 2_000);
  expect(await Promise.all(["1", "2", "1"].map(holder.hold))).toEqual([true, false, true]);
  expect(await holder.hold("3")).toBe(true);
  expect(await holder.hold("2")).toBe(false);
  // An answer that never comes is not taken from the next window's.
  expect(await Promise.all(["4", "2"].map(holder.hold))).toEqual([true, false]);
  holder.dispose();
  NodeFS.rmSync(dir, { recursive: true, force: true });
});
