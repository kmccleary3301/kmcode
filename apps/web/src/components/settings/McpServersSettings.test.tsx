import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProviderDriverKind,
  type AgentMcpServer,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const environmentId = EnvironmentId.make("remote-device");

type UpdateSettings = (request: {
  readonly environmentId: EnvironmentId;
  readonly input: { readonly patch: ServerSettingsPatch };
}) => Promise<{ readonly _tag: "Success" }>;

const state = vi.hoisted(() => ({
  settings: null as ServerSettings | null,
  canConfigure: true,
  agentServers: [] as ReadonlyArray<AgentMcpServer>,
  updateSettings: vi.fn<UpdateSettings>(),
}));

vi.mock("../../hooks/useSettings", () => ({
  useEnvironmentSettings: () => state.settings?.mcpServers ?? {},
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({
    data: { servers: state.agentServers },
    dataUpdatedAt: 0,
    error: null,
    failure: null,
    isPending: false,
    isSuccess: true,
    refresh: () => undefined,
  }),
}));
vi.mock("../../state/server", () => ({
  serverEnvironment: {
    updateSettings: "updateSettings",
    agentMcpServers: () => "agentMcpServers",
  },
}));
vi.mock("../../state/session", () => ({
  useEnvironmentScope: () => state.canConfigure,
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => state.updateSettings,
}));
vi.mock("../ui/button", () => ({ Button: "button" }));
vi.mock("../ui/input", () => ({ Input: "input" }));
vi.mock("../ui/label", () => ({ Label: "label" }));
vi.mock("../ui/select", () => ({
  Select: "select",
  SelectItem: "option",
  SelectPopup: "select",
  SelectTrigger: "select",
  SelectValue: () => null,
}));
vi.mock("../ui/switch", () => ({ Switch: "input" }));
vi.mock("../ui/textarea", () => ({ Textarea: "textarea" }));

import { McpServersSettings } from "./McpServersSettings";

function input(renderer: ReactTestRenderer, label: string): ReactTestInstance {
  const found = renderer.root.findAll(
    (element) => element.type === "input" && element.props["aria-label"] === label,
  )[0];
  if (found === undefined) throw new Error(`Missing input: ${label}`);
  return found;
}

async function render(): Promise<ReactTestRenderer> {
  let renderer: ReactTestRenderer | undefined;
  await act(async () => {
    renderer = create(<McpServersSettings environmentId={environmentId} />);
  });
  if (renderer === undefined) throw new Error("Could not render MCP server settings.");
  return renderer;
}

describe("MCP server settings", () => {
  beforeEach(() => {
    state.settings = {
      ...DEFAULT_SERVER_SETTINGS,
      mcpServers: {
        docs: {
          enabled: true,
          transport: {
            type: "stdio",
            command: "docs-mcp",
            args: [],
            env: [
              {
                name: "TOKEN",
                value: "",
                sensitive: true,
                valueRedacted: true,
              },
            ],
          },
        },
      },
    };
    state.canConfigure = true;
    state.agentServers = [];
    state.updateSettings.mockReset().mockResolvedValue({ _tag: "Success" });
  });

  it("keeps a saved secret hidden and writes a replacement as a sensitive MCP value", async () => {
    const renderer = await render();

    const token = input(renderer, "Environment variables value 1");
    expect(token.props.value).toBe("");
    expect(token.props.type).toBe("password");

    await act(async () => {
      token.props.onChange({ target: { value: "replacement-token" } });
    });
    const form = renderer.root.findByType("form");
    await act(async () => {
      await form.props.onSubmit({ preventDefault: () => undefined });
    });

    expect(state.updateSettings).toHaveBeenCalledWith({
      environmentId,
      input: {
        patch: {
          mcpServers: {
            docs: {
              enabled: true,
              transport: {
                type: "stdio",
                command: "docs-mcp",
                args: [],
                env: [
                  {
                    name: "TOKEN",
                    value: "replacement-token",
                    sensitive: true,
                    valueRedacted: true,
                  },
                ],
              },
            },
          },
        },
      },
    });
  });

  it("saves a registered OAuth client with an HTTP MCP server", async () => {
    const renderer = await render();
    const transport = renderer.root
      .findAllByType("select")
      .find((element) => element.props.value === "stdio");
    if (transport === undefined) throw new Error("Missing MCP transport selector.");

    await act(async () => {
      transport.props.onValueChange("http");
    });
    const registerOAuth = renderer.root
      .findAllByType("button")
      .find((element) => String(element.props.children).includes("Register OAuth client"));
    if (registerOAuth === undefined) throw new Error("Missing OAuth client registration action.");

    await act(async () => {
      registerOAuth.props.onClick();
    });
    const url = renderer.root.findByProps({ id: "mcp-url-docs" });
    const clientId = renderer.root.findByProps({ id: "mcp-oauth-client-docs" });
    const clientSecret = renderer.root.findByProps({ id: "mcp-oauth-secret-docs" });
    await act(async () => {
      url.props.onChange({ target: { value: "https://mcp.example.com/mcp" } });
    });
    await act(async () => {
      clientId.props.onChange({ target: { value: "registered-client" } });
    });
    await act(async () => {
      clientSecret.props.onChange({ target: { value: "client-secret" } });
    });
    await act(async () => {
      await renderer.root.findByType("form").props.onSubmit({ preventDefault: () => undefined });
    });

    expect(state.updateSettings).toHaveBeenCalledWith({
      environmentId,
      input: {
        patch: {
          mcpServers: {
            docs: {
              enabled: true,
              transport: {
                type: "http",
                url: "https://mcp.example.com/mcp",
                headers: [],
                oauth: {
                  clientId: "registered-client",
                  clientSecret: {
                    name: "clientSecret",
                    value: "client-secret",
                    sensitive: true,
                  },
                },
              },
            },
          },
        },
      },
    });
  });

  it("allows editing and saving HTTP MCP servers whose URL uses an environment variable", async () => {
    const renderer = await render();
    const transport = renderer.root
      .findAllByType("select")
      .find((element) => element.props.value === "stdio");
    if (transport === undefined) throw new Error("Missing MCP transport selector.");

    await act(async () => {
      transport.props.onValueChange("http");
    });
    const url = renderer.root.findByProps({ id: "mcp-url-docs" });
    expect(url.props.type).toBe("text");

    await act(async () => {
      url.props.onChange({ target: { value: "${MCP_URL:-https://docs.example/mcp}" } });
    });
    await act(async () => {
      await renderer.root.findByType("form").props.onSubmit({ preventDefault: () => undefined });
    });

    expect(state.updateSettings).toHaveBeenCalledWith({
      environmentId,
      input: {
        patch: {
          mcpServers: {
            docs: {
              enabled: true,
              transport: {
                type: "http",
                url: "${MCP_URL:-https://docs.example/mcp}",
                headers: [],
              },
            },
          },
        },
      },
    });
  });

  it("imports discovered agent MCP servers and keeps distinct project args importable", async () => {
    state.agentServers = [
      {
        name: "docs",
        transport: {
          type: "stdio",
          command: "docs-mcp",
          args: ["--project", "beta"],
          env: [],
        },
        valuesToEnter: [],
        dropped: [],
        sources: [
          {
            agent: "Claude",
            driver: ProviderDriverKind.make("claudeAgent"),
            file: "~/.claude.json",
            project: "~/work/beta",
          },
        ],
      },
    ];
    const renderer = await render();
    const importButton = renderer.root
      .findAllByType("button")
      .find((element) => element.props["aria-label"] === "Import docs");
    if (importButton === undefined) throw new Error("Missing Import docs button.");

    await act(async () => {
      importButton.props.onClick();
    });
    await act(async () => {
      await renderer.root.findByType("form").props.onSubmit({ preventDefault: () => undefined });
    });

    expect(state.updateSettings).toHaveBeenCalledWith({
      environmentId,
      input: {
        patch: {
          mcpServers: {
            docs: state.settings?.mcpServers.docs,
            "docs-2": {
              enabled: true,
              transport: {
                type: "stdio",
                command: "docs-mcp",
                args: ["--project", "beta"],
                env: [],
              },
            },
          },
        },
      },
    });
  });
});
