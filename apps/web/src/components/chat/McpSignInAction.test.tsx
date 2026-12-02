import {
  EnvironmentId,
  ProviderThreadId,
  ThreadId,
  type ProviderMcpSignInCompleteInput,
  type ProviderMcpSignInStartInput,
} from "@t3tools/contracts";
import type { ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

type CommandResult<A> =
  | { readonly _tag: "Success"; readonly value: A }
  | { readonly _tag: "Failure"; readonly cause: unknown };
type StartCommand = (request: {
  readonly environmentId: EnvironmentId;
  readonly input: ProviderMcpSignInStartInput;
}) => Promise<
  CommandResult<{ readonly authorizationUrl: string | null; readonly signedInAt: string | null }>
>;
type CompleteCommand = (request: {
  readonly environmentId: EnvironmentId;
  readonly input: ProviderMcpSignInCompleteInput;
}) => Promise<CommandResult<{ readonly signedInAt: string }>>;

const environmentId = EnvironmentId.make("remote-device");
const threadId = ThreadId.make("thread-mcp-sign-in");
const providerThreadId = ProviderThreadId.make("provider-thread-mcp-sign-in");

const state = vi.hoisted(() => {
  const permissionAtom = {};
  const signedInAtom = {};
  const startCommand = { permissionAtom: () => permissionAtom };
  return {
    permissionAtom,
    signedInAtom,
    startCommand,
    completeCommand: {},
    allowed: true,
    signedIn: false,
    start: vi.fn<StartCommand>(),
    complete: vi.fn<CompleteCommand>(),
    openExternal: vi.fn(),
    copyToClipboard: vi.fn(),
    toastAdd: vi.fn(),
  };
});

vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: unknown) => (atom === state.permissionAtom ? state.allowed : state.signedIn),
}));
vi.mock("../../state/threads", () => ({
  threadEnvironment: {
    mcpSignInStart: state.startCommand,
    mcpSignInComplete: state.completeCommand,
    mcpSignedInAtom: () => state.signedInAtom,
  },
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: unknown) =>
    command === state.startCommand ? state.start : state.complete,
}));
vi.mock("../../hooks/useCopyToClipboard", () => ({
  useCopyToClipboard: () => ({ copyToClipboard: state.copyToClipboard, isCopied: false }),
}));
vi.mock("../../localApi", () => ({
  ensureLocalApi: () => ({ shell: { openExternal: state.openExternal } }),
}));
vi.mock("../../state/query", () => ({ formatEnvironmentQueryError: () => "Sign-in failed" }));
vi.mock("../ui/button", () => ({ Button: "button", InlineButton: "button" }));
vi.mock("../ui/dialog", () => ({
  Dialog: ({ open, children }: { readonly open: boolean; readonly children: ReactNode }) =>
    open ? children : null,
  DialogDescription: "p",
  DialogFooter: "footer",
  DialogHeader: "header",
  DialogPanel: "section",
  DialogPopup: "div",
  DialogTitle: "h2",
}));
vi.mock("../ui/input", () => ({ Input: "input" }));
vi.mock("../ui/toast", () => ({ toastManager: { add: state.toastAdd } }));

import { McpSignInAction } from "./McpSignInAction";

let renderer: ReactTestRenderer | undefined;

function render(): ReactTestRenderer {
  return create(
    <McpSignInAction
      environmentId={environmentId}
      threadId={threadId}
      providerThreadId={providerThreadId}
      server="docs"
      noticeAt={1_700_000_000_000}
    />,
  );
}

function textContent(element: ReactTestInstance): string {
  return element.children
    .map((child) => (typeof child === "string" ? child : textContent(child)))
    .join("");
}

function button(renderer: ReactTestRenderer, label: string): ReactTestInstance {
  const found = renderer.root
    .findAllByType("button")
    .find((element) => textContent(element) === label);
  if (found === undefined) throw new Error(`Missing button: ${label}`);
  return found;
}

describe("MCP sign-in action", () => {
  beforeEach(() => {
    state.allowed = true;
    state.signedIn = false;
    state.start.mockReset().mockResolvedValue({
      _tag: "Success",
      value: { authorizationUrl: "https://auth.example/sign-in", signedInAt: null },
    });
    state.complete.mockReset().mockImplementation(async () => {
      state.signedIn = true;
      return { _tag: "Success", value: { signedInAt: "2026-12-01T12:00:00.000Z" } };
    });
    state.openExternal.mockReset().mockResolvedValue(undefined);
    state.copyToClipboard.mockReset();
    state.toastAdd.mockReset();
  });

  it("starts sign-in, opens the authorization page, and completes from the pasted callback", async () => {
    await act(async () => {
      renderer = render();
    });

    await act(async () => {
      button(renderer!, "Sign in").props.onClick({ stopPropagation: () => undefined });
      await Promise.resolve();
    });
    expect(state.start).toHaveBeenCalledWith({
      environmentId,
      input: { threadId, providerThreadId, server: "docs" },
    });

    await act(async () => {
      button(renderer!, "Open sign-in page").props.onClick();
    });
    expect(state.openExternal).toHaveBeenCalledWith("https://auth.example/sign-in");

    const input = renderer!.root.findByType("input");
    await act(async () => {
      input.props.onChange({ target: { value: "http://localhost:54321/callback?code=abc" } });
    });
    await act(async () => {
      renderer!.root.findByType("form").props.onSubmit({ preventDefault: () => undefined });
      await Promise.resolve();
    });
    expect(state.complete).toHaveBeenCalledWith({
      environmentId,
      input: {
        threadId,
        providerThreadId,
        server: "docs",
        callbackUrl: "http://localhost:54321/callback?code=abc",
      },
    });
    expect(state.toastAdd).toHaveBeenCalledWith({
      type: "success",
      title: "Signed in to docs",
    });

    await act(async () => {
      renderer!.update(
        <McpSignInAction
          environmentId={environmentId}
          threadId={threadId}
          providerThreadId={providerThreadId}
          server="docs"
          noticeAt={1_700_000_000_000}
        />,
      );
    });
    expect(
      renderer!.root
        .findAllByType("span")
        .some((element) => element.children.join("") === "Signed in"),
    ).toBe(true);
  });

  it("hides the sign-in action without the destination environment grant", async () => {
    state.allowed = false;
    await act(async () => {
      renderer = render();
    });

    expect(renderer!.root.findAllByType("button")).toHaveLength(0);
  });
});
