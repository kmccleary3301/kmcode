import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { ExecutionEnvironmentDescriptor } from "./environment.ts";
import {
  applyServerProviderCheckStamps,
  applyServerProviderDeltas,
  serverProviderCheckStamps,
  compactProviderModelCapabilities,
  expandProviderModelCapabilities,
  resolveEnvironmentMachineKind,
  ServerConfig,
  ServerObservability,
  ServerProvider,
  serverProviderDeltas,
  ServerProviders,
  ServerUpsertKeybindingResult,
} from "./server.ts";
import {
  applyServerSettingsWirePatch,
  decodeSparseServerSettings,
  DEFAULT_SERVER_SETTINGS,
  diffServerSettingsWire,
  encodeSparseServerSettings,
  SERVER_SETTINGS_DEFAULTS_DIGEST,
  ServerSettings,
  ServerSettingsUpdateResult,
} from "./settings.ts";

const decodeServerProvider = Schema.decodeUnknownSync(ServerProvider);
const decodeServerProviders = Schema.decodeUnknownSync(ServerProviders);
const decodeServerObservability = Schema.decodeUnknownSync(ServerObservability);
const decodeUpsertKeybindingResult = Schema.decodeUnknownSync(ServerUpsertKeybindingResult);
const decodeAvailableEditors = Schema.decodeUnknownSync(ServerConfig.fields.availableEditors);

const baseProviderSnapshot = {
  instanceId: "codex",
  driver: "codex",
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-04-10T00:00:00.000Z",
  models: [],
};

describe("ServerProvider", () => {
  it.each([undefined, true, false])("decodes workspace command discovery pending=%s", (pending) => {
    const workspace = {
      cwd: "/workspace/project",
      checkedAt: baseProviderSnapshot.checkedAt,
      slashCommands: [{ name: "compact" }],
      ...(pending === undefined ? {} : { slashCommandsPending: pending }),
      skills: [{ name: "project", path: "/workspace/project/SKILL.md", enabled: true }],
    };
    const parsed = decodeServerProvider({
      ...baseProviderSnapshot,
      workspaceSnapshots: [workspace],
    });
    expect(parsed.workspaceSnapshots).toEqual([workspace]);
  });

  it("defaults capability arrays when decoding provider snapshots", () => {
    const parsed = decodeServerProvider({
      instanceId: "codex",
      driver: "codex",
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: {
        status: "authenticated",
      },
      checkedAt: "2026-04-10T00:00:00.000Z",
      supportedRuntimeModes: ["approval-required", "future-mode", "full-access"],
      models: [],
    });

    expect(parsed.slashCommands).toEqual([]);
    expect(parsed.skills).toEqual([]);
    expect(parsed.supportedRuntimeModes).toEqual(["approval-required", "full-access"]);
    expect(parsed.versionAdvisory).toBeUndefined();
    expect(parsed.updateState).toBeUndefined();
  });

  it("defaults one-click update support when decoding older advisory snapshots", () => {
    const parsed = decodeServerProvider({
      instanceId: "codex",
      driver: "codex",
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: {
        status: "authenticated",
      },
      checkedAt: "2026-04-10T00:00:00.000Z",
      models: [],
      versionAdvisory: {
        status: "behind_latest",
        currentVersion: "1.0.0",
        latestVersion: "1.0.1",
        updateCommand: "npm install -g @openai/codex@latest",
        checkedAt: "2026-04-10T00:00:00.000Z",
        message: "Update available.",
      },
    });

    expect(parsed.versionAdvisory?.canUpdate).toBe(false);
  });

  it("decodes continuation group metadata", () => {
    const parsed = decodeServerProvider({
      instanceId: "codex_personal",
      driver: "codex",
      continuation: { groupKey: "codex:home:/Users/julius/.codex" },
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: {
        status: "authenticated",
      },
      checkedAt: "2026-04-10T00:00:00.000Z",
      models: [],
    });

    expect(parsed.continuation?.groupKey).toBe("codex:home:/Users/julius/.codex");
  });

  it("decodes optional legacy model metadata", () => {
    const parsed = decodeServerProvider({
      instanceId: "codex",
      driver: "codex",
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-04-10T00:00:00.000Z",
      models: [
        {
          slug: "gpt-5.4",
          name: "GPT-5.4",
          isCustom: false,
          isLegacy: true,
          capabilities: null,
        },
      ],
    });

    expect(parsed.models[0]?.isLegacy).toBe(true);
  });
});

describe("server config forward compatibility", () => {
  it("drops config issues with kinds this build does not know", () => {
    const parsed = decodeUpsertKeybindingResult({
      keybindings: [],
      issues: [
        { kind: "keybindings.invalid-entry", message: "Bad entry", index: 2 },
        { kind: "keybindings.future-issue", message: "From a newer server" },
      ],
    });

    expect(parsed.issues).toEqual([
      { kind: "keybindings.invalid-entry", message: "Bad entry", index: 2 },
    ]);
  });

  it("drops editor ids this build does not know", () => {
    const parsed = decodeAvailableEditors(["zed", "some-future-editor", "vscode"]);

    expect(parsed).toEqual(["zed", "vscode"]);
  });

  // A provider status this build has never seen (a new ServerProviderState,
  // ServerProviderAuthStatus, etc. member) previously failed the whole
  // `providers` array, taking every other provider down with it and, since
  // `providers` sits inside `ServerConfig`, failing the whole config decode —
  // an older client would drop its connection over one provider it can't
  // render. Dropping just that element keeps every other provider working.
  it("drops providers this build cannot decode instead of failing the whole array", () => {
    const decodedBase = decodeServerProvider(baseProviderSnapshot);

    const parsed = decodeServerProviders([
      baseProviderSnapshot,
      { ...baseProviderSnapshot, instanceId: "future", status: "some-future-status" },
    ]);

    expect(parsed).toEqual([decodedBase]);
  });

  it("drops usage windows this build cannot decode instead of failing the provider", () => {
    const parsed = decodeServerProvider({
      ...baseProviderSnapshot,
      usageLimits: {
        checkedAt: "2026-04-10T00:00:00.000Z",
        windows: [
          { id: "primary", kind: "session", label: "Session", usedPercent: 12 },
          { id: "future", kind: "some-future-kind", label: "Future", usedPercent: 1 },
          { id: "bad", kind: "weekly", label: "Weekly", usedPercent: 120 },
        ],
      },
    });

    expect(parsed.usageLimits?.windows).toEqual([
      { id: "primary", kind: "session", label: "Session", usedPercent: 12 },
    ]);
  });
});

describe("ServerObservability", () => {
  it("reads a server from before the log signal as exporting no logs", () => {
    const parsed = decodeServerObservability({
      logsDirectoryPath: "/tmp/t3/logs",
      localTracingEnabled: true,
      otlpTracesUrl: "https://collector.example.com/v1/traces",
      otlpTracesEnabled: true,
      otlpMetricsEnabled: false,
    });

    expect(parsed.otlpLogsEnabled).toBe(false);
    expect(parsed.otlpLogsUrl).toBeUndefined();
  });
});

describe("resolveEnvironmentMachineKind", () => {
  const decodeDescriptor = Schema.decodeUnknownSync(ExecutionEnvironmentDescriptor);
  const decodeSettings = Schema.decodeUnknownSync(ServerSettings);
  const descriptor = (platform: Record<string, unknown>) =>
    decodeDescriptor({
      environmentId: "env-1",
      label: "Box",
      platform: { os: "linux", arch: "x64", ...platform },
      serverVersion: "1.0.0",
      capabilities: {},
    });

  it("prefers the user's pick over what the server detected", () => {
    expect(
      resolveEnvironmentMachineKind({
        environment: descriptor({ machine: "mac-mini" }),
        settings: decodeSettings({ environmentIcon: "laptop" }),
      }),
    ).toBe("laptop");
  });

  it("uses detection when nothing is picked", () => {
    expect(
      resolveEnvironmentMachineKind({
        environment: descriptor({ machine: "mac-mini" }),
        settings: decodeSettings({}),
      }),
    ).toBe("mac-mini");
  });

  it("uses detection from a bare descriptor before connecting", () => {
    expect(resolveEnvironmentMachineKind({ environment: descriptor({ machine: "laptop" }) })).toBe(
      "laptop",
    );
  });

  it("falls back to a server for older servers and before connect", () => {
    expect(
      resolveEnvironmentMachineKind({
        environment: descriptor({}),
        settings: decodeSettings({}),
      }),
    ).toBe("server");
    expect(resolveEnvironmentMachineKind(null)).toBe("server");
  });

  it("drops a machine kind this build does not know instead of failing the descriptor", () => {
    const parsed = descriptor({ machine: "toaster" });

    expect(parsed.platform.machine).toBeUndefined();
    expect(
      resolveEnvironmentMachineKind({ environment: parsed, settings: decodeSettings({}) }),
    ).toBe("server");
  });
});

describe("model capability profiles", () => {
  const effort = {
    id: "effort",
    label: "Effort",
    type: "select",
    options: [
      { id: "low", label: "Low" },
      { id: "high", label: "High", isDefault: true },
    ],
  };
  const model = (slug: string, capabilities: unknown) => ({
    slug,
    name: slug,
    isCustom: false,
    capabilities,
  });
  const providers = decodeServerProviders([
    {
      ...baseProviderSnapshot,
      models: [
        model("a", { optionDescriptors: [effort] }),
        model("b", null),
        model("c", { optionDescriptors: [{ ...effort, id: "speed" }] }),
      ],
    },
    {
      ...baseProviderSnapshot,
      instanceId: "claudeAgent",
      models: [model("d", { optionDescriptors: [effort] })],
    },
  ]);

  it("send repeated option descriptors once and expand to the original models", () => {
    const compact = compactProviderModelCapabilities(providers);
    // Only the descriptors two models share move; the one-off stays inline.
    expect(Object.keys(compact.modelCapabilityProfiles ?? {})).toEqual(["p0"]);
    expect(compact.providers.flatMap((p) => (p.models ?? []).map((m) => m.capabilities))).toEqual([
      { optionProfileId: "p0" },
      null,
      providers[0]?.models[2]?.capabilities,
      { optionProfileId: "p0" },
    ]);
    expect(
      expandProviderModelCapabilities(compact.providers, compact.modelCapabilityProfiles),
    ).toEqual(providers);

    // Nothing repeated leaves the list as an older client reads it.
    const single = providers.slice(0, 1);
    expect(compactProviderModelCapabilities(single)).toEqual({ providers: single });
  });

  it("expand a delta that carries only some providers' models", () => {
    const next = providers.map((provider) => ({ ...provider, message: "Checked" }));
    const firstNext = next[0];
    const secondNext = next[1];
    const secondInitial = providers[1];
    if (firstNext === undefined || secondNext === undefined || secondInitial === undefined) {
      throw new Error("Expected test providers");
    }
    const deltas = serverProviderDeltas(providers, [
      { ...firstNext, models: [...firstNext.models, ...secondInitial.models] },
      secondNext,
    ]);
    expect(deltas[1]).not.toHaveProperty("models");
    const compact = compactProviderModelCapabilities(deltas);
    expect(compact.modelCapabilityProfiles).toEqual({
      p0: secondInitial.models[0]?.capabilities?.optionDescriptors,
    });
    const rebuilt = applyServerProviderDeltas(
      providers,
      expandProviderModelCapabilities(compact.providers, compact.modelCapabilityProfiles),
    );
    expect(rebuilt[0]?.models.map((m) => m.capabilities?.optionDescriptors?.[0]?.id)).toEqual([
      "effort",
      undefined,
      "speed",
      "effort",
    ]);
    expect(rebuilt[1]).toEqual(secondNext);
  });
});

describe("sparse server settings", () => {
  it("strips defaults and round-trips patches and sparse update replies", () => {
    expect(SERVER_SETTINGS_DEFAULTS_DIGEST).toMatch(/^[0-9a-f]{16}$/);
    expect(encodeSparseServerSettings(DEFAULT_SERVER_SETTINGS)).toEqual({});

    const updated = Schema.decodeSync(ServerSettings)({
      enableAssistantStreaming: false,
      observability: { otlpTracesUrl: "https://traces.example.test" },
    });
    const sparse = encodeSparseServerSettings(updated);
    expect(sparse).toEqual({
      enableAssistantStreaming: false,
      observability: { otlpTracesUrl: "https://traces.example.test" },
    });
    expect(decodeSparseServerSettings(sparse)).toEqual(updated);

    const patch = diffServerSettingsWire(DEFAULT_SERVER_SETTINGS, updated);
    expect(applyServerSettingsWirePatch(DEFAULT_SERVER_SETTINGS, patch)).toEqual(updated);

    const resetPatch = diffServerSettingsWire(updated, DEFAULT_SERVER_SETTINGS);
    expect(applyServerSettingsWirePatch(updated, resetPatch)).toEqual(DEFAULT_SERVER_SETTINGS);

    const encodeUpdate = Schema.encodeSync(ServerSettingsUpdateResult);
    const decodeUpdate = Schema.decodeUnknownSync(ServerSettingsUpdateResult);
    const wire = encodeUpdate({ ...updated, sparseWire: true as const });
    expect(wire).toEqual({
      _tag: "SparseServerSettings",
      settings: sparse,
    });
    expect(decodeUpdate(wire)).toEqual(updated);
  });
});

describe("serverProviderCheckStamps", () => {
  it("extracts and reapplies checkedAt-only changes while keeping unchanged providers by reference", () => {
    const initial = decodeServerProviders([
      baseProviderSnapshot,
      { ...baseProviderSnapshot, instanceId: "claudeAgent" },
    ]);
    const first = initial[0];
    const second = initial[1];
    if (first === undefined || second === undefined) {
      throw new Error("Expected test providers");
    }
    const polled = [
      { ...first, checkedAt: "2026-04-10T00:05:00.000Z" },
      second,
    ];
    const stamps = serverProviderCheckStamps(initial, polled);
    expect(stamps).toEqual([
      { instanceId: first.instanceId, checkedAt: "2026-04-10T00:05:00.000Z" },
    ]);
    const applied = applyServerProviderCheckStamps(initial, stamps);
    expect(applied[0]?.checkedAt).toBe("2026-04-10T00:05:00.000Z");
    expect(applied[1]).toBe(second);
  });
});
