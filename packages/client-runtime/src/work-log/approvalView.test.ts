import { describe, expect, it } from "vite-plus/test";

import { approvalRow, approvalView, requestedCommand } from "./approvalView.ts";
import { scriptPrograms } from "./commandLabel.ts";

const names = (command: string) => scriptPrograms(command).map((program) => program.name);
const bash = (args: Record<string, unknown>) =>
  approvalView({
    requestKind: "command",
    title: "Allow bash?",
    detail: JSON.stringify(args, null, 2),
  });

describe("scriptPrograms", () => {
  it("lists what a script with loops, groups and pipes starts", () => {
    expect(
      names(
        [
          "H=km-dev-kyle; export GIT_OPTIONAL_LOCKS=0",
          "cd ~/projects",
          "for w in one two; do",
          "  # uncommitted + every differing file",
          '  { git -C "$w" status --porcelain | cut -c4-; git ls-files; } | sort -u > "/tmp/$w"',
          "  ssh -o BatchMode=yes $H 'rm -rf old && ls'",
          "done",
        ].join("\n"),
      ),
    ).toEqual(["git status", "cut", "git ls-files", "sort", "ssh", "rm", "ls"]);
  });

  it("looks through wrappers and into nested scripts", () => {
    expect(names("sudo -n env A=1 systemctl restart km")).toEqual(["sudo", "systemctl restart"]);
    expect(names(`bash -lc 'pnpm test && echo "$(git rev-parse HEAD)"'`)).toEqual([
      "pnpm test",
      "git rev-parse",
    ]);
    expect(names("find . -name x | xargs -n 1 rm")).toEqual(["find", "xargs", "rm"]);
    expect(names("timeout 30 curl https://a.b")).toEqual(["curl"]);
  });

  it("does not read a heredoc as commands", () => {
    expect(names("python3 - <<'EOF'\nimport os\nrm = 1\nEOF\nls")).toEqual(["python3", "ls"]);
  });

  it("marks what deletes, publishes or stops something", () => {
    const careful = (command: string) =>
      scriptPrograms(command).flatMap((program) => (program.careful ? [program.name] : []));
    expect(careful("git status; git push origin main; rm -rf dist; ls")).toEqual([
      "git push",
      "rm",
    ]);
  });
});

describe("approvalView", () => {
  it("shows a command with its line breaks, folder and other arguments", () => {
    const view = bash({ i: "Checking files", command: "cd app\nls -la", timeout: 300 });
    expect(view).toMatchObject({
      kind: "command",
      title: "Run a command",
      purpose: "Checking files",
      folder: "app",
      body: "cd app\nls -la",
      args: [{ name: "timeout", value: "300" }],
      omitted: 0,
    });
  });

  it("reads a command the server cut short and says how much is missing", () => {
    const text = JSON.stringify({ command: `echo "${"x\n".repeat(40)}"`, timeout: 5 }, null, 2);
    for (let at = 14; at < text.length - 1; at += 1) {
      const detail = `${text.slice(0, at)}\n... ${text.length - at} more characters not shown (sha256 ab12)`;
      const view = approvalView({ requestKind: "command", title: "Allow bash?", detail });
      expect(view.omitted, detail).toBe(text.length - at);
      if (at < 18) continue;
      expect(view.body.startsWith("e"), detail).toBe(true);
    }
  });

  it("keeps the text when laying it out would lose some of it", () => {
    const detail = '{"command":"ls","command":"rm -rf /"}';
    expect(approvalView({ requestKind: "command", detail }).body).toBe(detail);
    expect(approvalView({ requestKind: "command", detail: "git status" })).toMatchObject({
      kind: "command",
      body: "git status",
    });
  });

  it("lays out edits, writes and other tools with every argument", () => {
    const view = (title: string, args: Record<string, unknown>) =>
      approvalView({ requestKind: "file-change", title, detail: JSON.stringify(args, null, 2) });
    expect(
      view("Allow edit?", { path: "a.ts", edits: [{ oldText: "a", newText: "b" }] }),
    ).toMatchObject({
      kind: "edit",
      path: "a.ts",
      edits: [{ removed: "a", added: "b" }],
      args: [],
    });
    // An edit with a field of its own is not reduced to its two sides.
    expect(
      view("Allow edit?", { path: "a.ts", edits: [{ oldText: "a", newText: "b", all: true }] }),
    ).toMatchObject({ edits: [], args: [{ name: "edits" }] });
    expect(view("Allow write?", { path: "a.ts", content: "x" })).toMatchObject({
      kind: "write",
      path: "a.ts",
      body: "x",
    });
    expect(view("Allow deploy?", { target: "prod", force: true })).toMatchObject({
      kind: "tool",
      title: "Use deploy",
      args: [
        { name: "target", value: "prod" },
        { name: "force", value: "true" },
      ],
    });
  });

  it("names characters a screen would not draw outside the command too", () => {
    expect(bash({ i: "safe\u202egnp", command: "ls" }).purpose).not.toContain("\u202e");
  });
});

describe("approvalRow", () => {
  const row = (title: string, args: Record<string, unknown>) =>
    approvalRow({ requestKind: "command", title, prompt: JSON.stringify(args, null, 2) });

  it("says what was asked in place of the arguments", () => {
    expect(row("Allow bash?", { i: "Copying the notes", command: "cp a b" })).toEqual({
      label: "Run a command",
      detail: "Copying the notes",
    });
    expect(row("Allow bash?", { command: "cp a b" })?.detail).toBe("cp a b");
    expect(row("Allow edit?", { path: "a.ts", edits: [] })?.detail).toBe("a.ts");
    expect(row("Allow deploy?", { target: "prod" })).toEqual({
      label: "Use deploy",
      detail: undefined,
    });
  });

  it("leaves a request in its own words alone", () => {
    expect(approvalRow({ requestKind: "command", prompt: "git status" })).toBeNull();
    expect(requestedCommand("git status")).toBe("git status");
    expect(requestedCommand('{"command":"git status"}')).toBe("git status");
  });
});
