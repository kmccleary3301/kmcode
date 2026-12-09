/**
 * Thin CLI entry.
 *
 * Every ACP agent spawns `t3 acp-mcp-bridge` while opening its session, and
 * terminal-fallback agents run `t3 acp-mcp-call` per tool call, so their
 * startup sits on first-message latency. Both dispatch here before the full
 * CLI module graph (seconds of evaluation) loads; bare `--version`/`-v` also
 * short-circuits without loading Effect or the CLI. Everything else defers to
 * the real CLI in ./binCli.ts.
 */
// @effect-diagnostics nodeBuiltinImport:off -- The service launcher starts before the CLI runtime.
import * as NodeFS from "node:fs";
import { isEntrypoint } from "./entrypoint.ts";
import { attachConsoleStdin } from "./cli/consoleStdin.ts";

if (
  isEntrypoint({
    moduleUrl: import.meta.url,
    entryPath: process.argv[1],
    runtimeMain: import.meta.main,
  })
) {
  if (process.platform === "linux") {
    // Write /proc/self/comm instead of setting process.title so /proc/self/cmdline and
    // `ps -ww -o args=` keep the full command line for SSH tunnel checks and monitors.
    try {
      NodeFS.writeFileSync("/proc/self/comm", "t3");
    } catch {}
  }

  attachConsoleStdin();

  const command = process.argv[2];
  if (process.argv.length === 3 && (command === "--version" || command === "-v")) {
    const { printCliVersion } = await import("./cliVersion.ts");
    printCliVersion();
  } else if (command === "acp-mcp-bridge" || command === "acp-mcp-call") {
    attachConsoleStdin();
    const { runAcpMcpCliFastPath } = await import("./mcp/AcpMcpStdioBridge.ts");
    await runAcpMcpCliFastPath(command, process.argv.slice(3));
  } else {
    attachConsoleStdin();
    const { runCli } = await import("./binCli.ts");
    runCli();
  }
}
