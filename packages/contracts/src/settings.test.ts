import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import { AuthAccessWriteScope } from "./auth.ts";

import { DEFAULT_READ_ALOUD_SETTINGS } from "./readAloud.ts";
import { type CommandId, ProjectId } from "./baseSchemas.ts";
import {
  ProviderDriverKind,
  ProviderInstanceEnvironment,
  ProviderInstanceId,
} from "./providerInstance.ts";
import {
  ClientSettingsSchema,
  DEFAULT_PORT_AUTO_FORWARD_LIMIT,
  MAX_PORT_AUTO_FORWARD_LIMIT,
  MIN_PORT_AUTO_FORWARD_LIMIT,
  MAX_SIDEBAR_THREAD_PREVIEW_COUNT,
  MIN_SIDEBAR_THREAD_PREVIEW_COUNT,
  ClaudeSettings,
  coerceLegacyCuaSettings,
  DEFAULT_SERVER_SETTINGS,
  DEFAULT_TEXT_FONT_SIZE,
  requiredScopesForProjectMutation,
  resolveIdleCompaction,
  resolveProjectProviderInstanceEnabled,
  resolveProviderInstanceEnabled,
  ServerSettings,
  ServerSettingsPatch,
  requiredScopesForServerSettingsPatch,
  withIdleCompaction,
} from "./settings.ts";

const decodeClientSettings = Schema.decodeUnknownSync(ClientSettingsSchema);
const encodeClientSettings = Schema.encodeSync(ClientSettingsSchema);
const decodeServerSettings = Schema.decodeUnknownSync(ServerSettings);
const encodeProviderInstanceEnvironment = Schema.encodeSync(ProviderInstanceEnvironment);
const decodeProviderInstanceEnvironment = Schema.decodeSync(ProviderInstanceEnvironment);
// The environment variable shape builds released before secret references decode.
const decodeStringOnlyEnvironment = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({ name: Schema.String, value: Schema.String, sensitive: Schema.Boolean }),
  ),
);
const decodeServerSettingsPatch = Schema.decodeUnknownSync(ServerSettingsPatch);
const encodeServerSettings = Schema.encodeSync(ServerSettings);
const encodeServerSettingsPatch = Schema.encodeSync(ServerSettingsPatch);
const decodeClaudeSettings = Schema.decodeUnknownSync(ClaudeSettings);

it("keeps other client preferences when the page motion setting is missing or unknown", () => {
  expect(decodeClientSettings({}).pageTransitions).toBe("smooth");
  expect(
    decodeClientSettings({ pageTransitions: "unknown", pageSpeed: 0, panelGlideMs: 0 }),
  ).toMatchObject({
    pageTransitions: "smooth",
    pageSpeed: 100,
    panelGlideMs: 0,
  });
  const instant = decodeClientSettings({ pageTransitions: "instant" });
  expect(decodeClientSettings(encodeClientSettings(instant)).pageTransitions).toBe("instant");
});

it("keeps a chosen thinking icon across upgrades and falls back only for missing or unknown choices", () => {
  expect(decodeClientSettings({}).thinkingIcon).toBe("tilted");
  expect(decodeClientSettings({ thinkingIcon: "future", pageSpeed: 120 })).toMatchObject({
    thinkingIcon: "tilted",
    pageSpeed: 120,
  });
  for (const thinkingIcon of [
    "face",
    "bust",
    "statue",
    "brain",
    "tilted",
    "skeptical",
    "raised-brow",
  ]) {
    const settings = decodeClientSettings({ thinkingIcon });
    expect(decodeClientSettings(encodeClientSettings(settings)).thinkingIcon).toBe(thinkingIcon);
  }
});

describe("ClientSettings transcript style", () => {
  it("defaults to Minimal for existing clients", () => {
    expect(decodeClientSettings({}).transcriptStyle).toBe("minimal");
    expect(decodeClientSettings({ transcriptStyle: "default" }).transcriptStyle).toBe("minimal");
  });

  it.each(["minimal", "minimal-plus", "km", "terminal"])(
    "accepts the %s style",
    (transcriptStyle) => {
      expect(decodeClientSettings({ transcriptStyle }).transcriptStyle).toBe(transcriptStyle);
    },
  );

  it("rejects unknown styles", () => {
    expect(() => decodeClientSettings({ transcriptStyle: "unknown" })).toThrow();
  });
});

describe("ClientSettings recent models", () => {
  it("defaults to an empty list and decodes recorded picks", () => {
    const recentModels = [
      { provider: ProviderInstanceId.make("omp"), model: "anthropic/claude-haiku-4-5", usedAt: 1 },
    ];
    expect(decodeClientSettings({}).recentModels).toEqual([]);
    expect(decodeClientSettings({ recentModels }).recentModels).toEqual(recentModels);
  });
});

describe("ClientSettings live steps kept open", () => {
  it("defaults to two for existing clients", () => {
    expect(decodeClientSettings({}).liveStepsKeptOpen).toBe(2);
  });

  it.each([0, 2, 8])("accepts an offered count: %s", (value) => {
    expect(decodeClientSettings({ liveStepsKeptOpen: value }).liveStepsKeptOpen).toBe(value);
  });

  it.each([-1, 9, 2.5])("rejects a count outside the offered range: %s", (value) => {
    expect(() => decodeClientSettings({ liveStepsKeptOpen: value })).toThrow();
  });
});

describe("ClientSettings shimmer frame rate", () => {
  it("defaults to 30 fps for existing clients", () => {
    expect(decodeClientSettings({}).shimmerFrameRate).toBe(30);
  });

  it.each([12, 15, 24, 30, 60, 120])("accepts an offered rate: %s", (value) => {
    expect(decodeClientSettings({ shimmerFrameRate: value }).shimmerFrameRate).toBe(value);
  });

  it.each([0, 25, 29.5])("rejects a rate the picker does not offer: %s", (value) => {
    expect(() => decodeClientSettings({ shimmerFrameRate: value })).toThrow();
  });
});

describe("ClientSettings port forwarding", () => {
  it("defaults exclusions and the auto-forward limit for existing clients", () => {
    const settings = decodeClientSettings({});
    expect(settings.portForwardExclusions).toEqual([]);
    expect(settings.portAutoForwardLimit).toBe(DEFAULT_PORT_AUTO_FORWARD_LIMIT);
  });

  it.each([MIN_PORT_AUTO_FORWARD_LIMIT - 1, MAX_PORT_AUTO_FORWARD_LIMIT + 1, 2.5])(
    "rejects an auto-forward limit outside the allowed range: %s",
    (value) => {
      expect(() => decodeClientSettings({ portAutoForwardLimit: value })).toThrow();
    },
  );
  it("preserves visible suppression entries and rejects invalid excluded ports", () => {
    const exclusions = [
      { environmentId: "env-1", remotePort: 5173, hidden: false },
      { environmentId: "env-1", remotePort: 3000, hidden: true },
    ];
    expect(
      decodeClientSettings({ portForwardExclusions: exclusions }).portForwardExclusions,
    ).toEqual(exclusions);
    expect(() =>
      decodeClientSettings({
        portForwardExclusions: [{ environmentId: "", remotePort: 0, hidden: true }],
      }),
    ).toThrow();
  });
});

describe("storage cleanup settings", () => {
  it("keeps cleanup disabled for existing installations", () => {
    expect(decodeServerSettings({}).worktreeCleanup).toBeNull();
    expect(decodeServerSettings({}).storageCleanup).toEqual({
      worktreeAfterDays: null,
      worktreeSettledAfterDays: null,
      worktreeOnMerge: false,
      worktreeOnDelete: false,
      worktreeUnchanged: false,
      worktreeKeepWhen: "uncommitted-changes",
      browserArtifactsAfterDays: null,
      logsAfterDays: null,
    });
  });

  it("decodes older custom rules with the default local-file policy", () => {
    const settings = decodeServerSettings({
      worktreeCleanup: {
        mode: "custom",
        rules: {
          worktreeAfterDays: 8,
          worktreeOnMerge: false,
          worktreeOnDelete: false,
          worktreeUnchanged: false,
        },
      },
    });
    expect(settings.worktreeCleanup).toMatchObject({
      rules: { worktreeKeepWhen: "uncommitted-changes" },
    });
    expect(
      decodeServerSettingsPatch({ storageCleanup: { worktreeKeepWhen: "tracked-changes" } }),
    ).toEqual({ storageCleanup: { worktreeKeepWhen: "tracked-changes" } });
    expect(() =>
      decodeServerSettingsPatch({ storageCleanup: { worktreeKeepWhen: "unknown" } }),
    ).toThrow();
  });
});

describe("ServerSettings embed origins", () => {
  it("accepts exact addresses, needs the settings permission and is empty by default", () => {
    const embedOrigins = [
      "https://aperture.example.com",
      "https://box.tail1234.ts.net:8443",
      "https://192.168.1.50",
      "http://localhost:31704",
      "http://127.0.0.1:31704",
    ];
    const patch = decodeServerSettingsPatch({ embedOrigins });
    expect(patch).toEqual({ embedOrigins });
    expect(requiredScopesForServerSettingsPatch(patch)).toEqual([AuthAccessWriteScope]);
    expect(decodeServerSettings({ embedOrigins }).embedOrigins).toEqual(embedOrigins);
    expect(decodeServerSettings({}).embedOrigins).toEqual([]);
  });

  it.each([
    "http://aperture.example.com",
    "http://127.example.com",
    "https://aperture.example.com/",
    "https://aperture.example.com/research",
    "https://aperture.example.com?a=1",
    "https://user@aperture.example.com",
    "https://*.example.com",
    "https://a;script-src",
    "https://a.example https://b.example",
    "https://[::1]",
    "aperture.example.com",
    "file:///tmp",
    "'self'",
    "null",
    "*",
    "",
  ])("refuses to save %j and drops it from a hand-edited file", (origin) => {
    expect(() => decodeServerSettingsPatch({ embedOrigins: [origin] })).toThrow(
      "Use an exact address such as https://aperture.example.com",
    );
    expect(
      decodeServerSettings({ embedOrigins: [origin, "https://kept.example"] }).embedOrigins,
    ).toEqual(["https://kept.example"]);
  });

  it("refuses to save more than eight addresses", () => {
    const embedOrigins = Array.from({ length: 9 }, (_, index) => `https://host${index}.example`);
    expect(() => decodeServerSettingsPatch({ embedOrigins })).toThrow("At most 8 addresses");
    expect(decodeServerSettingsPatch({ embedOrigins: embedOrigins.slice(1) })).toBeDefined();
  });
});

describe("ServerSettings secret providers", () => {
  it("stores a provider environment secret reference in a layout older builds still decode", () => {
    const providerInstances = (secret: unknown) => ({
      codex: {
        driver: "codex",
        environment: [
          { name: "OPENAI_API_KEY", sensitive: true, value: "", secret },
          { name: "BASE_URL", value: "https://example.test" },
        ],
      },
    });
    const secret = { provider: "personal", reference: "op://Private/OpenAI/credential" };
    const environment = decodeServerSettings({ providerInstances: providerInstances(secret) })
      .providerInstances[ProviderInstanceId.make("codex")]?.environment;
    expect(environment).toEqual([
      { name: "OPENAI_API_KEY", value: secret, sensitive: true },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);

    const encoded = encodeProviderInstanceEnvironment(environment ?? []);
    expect(encoded).toEqual([
      { name: "OPENAI_API_KEY", value: "", sensitive: true, secret },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);
    expect(decodeProviderInstanceEnvironment(encoded)).toEqual(environment);
    expect(decodeStringOnlyEnvironment(encoded)).toEqual([
      { name: "OPENAI_API_KEY", value: "", sensitive: true },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);

    for (const invalid of [
      { provider: "My Vault", reference: "op://a/b/c" },
      { provider: "personal", reference: " " },
      { provider: "personal", reference: "op://Private/OpenAI\n/credential" },
      { provider: "personal", reference: "x".repeat(1025) },
    ]) {
      expect(() =>
        decodeServerSettings({ providerInstances: providerInstances(invalid) }),
      ).toThrow();
    }
  });
});

describe("custom model settings", () => {
  const capabilities = {
    optionDescriptors: [
      {
        id: "effort",
        label: "Reasoning",
        type: "select",
        options: [{ id: "high", label: "High", isDefault: true }],
      },
    ],
  };

  it("accepts legacy bare slugs alongside full entries", () => {
    const decoded = decodeClaudeSettings({
      customModels: ["bare-slug", { slug: "named", name: "Named", capabilities }],
    });
    expect(decoded.customModels).toEqual([
      "bare-slug",
      { slug: "named", name: "Named", capabilities },
    ]);
  });
});

describe("resolveIdleCompaction", () => {
  it("lets a Claude instance override the global default", () => {
    const settings = decodeServerSettings({
      idleCompaction: "off",
      providerInstances: {
        claude_work: { driver: "claudeAgent", config: { idleCompaction: "onReturn" } },
        claude_personal: { driver: "claudeAgent" },
      },
    });
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claude_work"))).toBe(
      "onReturn",
    );
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claude_personal"))).toBe("off");
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claudeAgent"))).toBe("off");
  });

  it("keeps the legacy switch a boolean, as shipped clients decode it", () => {
    const encode = Schema.encodeSync(Schema.toCodecJson(ServerSettings));
    for (const mode of ["onReturn", "beforeCacheExpires", "off"] as const) {
      const encoded = encode(withIdleCompaction(DEFAULT_SERVER_SETTINGS, mode)) as {
        readonly compactIdleThreads: unknown;
        readonly idleCompaction: unknown;
      };
      expect(encoded.compactIdleThreads).toBe(mode === "beforeCacheExpires");
      expect(encoded.idleCompaction).toBe(mode);
    }
  });
});

describe("ClientSettings quit confirmation", () => {
  it.each([
    [true, "hold"],
    [false, "direct"],
  ] as const)("migrates the legacy %s value to %s", (legacyValue, mode) => {
    const settings = decodeClientSettings({ confirmQuit: legacyValue });

    expect(settings.confirmQuit).toBe(mode);
    expect(encodeClientSettings(settings).confirmQuit).toBe(mode);
  });
});

describe("ClientSettings trackpad swipe navigation", () => {
  it("defaults to enabled while preserving an explicit opt-out", () => {
    expect(decodeClientSettings({}).trackpadSwipeNavigationEnabled).toBe(true);
    const settings = decodeClientSettings({ trackpadSwipeNavigationEnabled: false });
    expect(settings.trackpadSwipeNavigationEnabled).toBe(false);
  });
});

describe("provider enabled defaults", () => {
  it("resolves instance enabled state with explicit false winning", () => {
    const cursor = ProviderDriverKind.make("cursor");
    const codex = ProviderDriverKind.make("codex");
    expect(resolveProviderInstanceEnabled({ driver: cursor, config: {} })).toBe(false);
    expect(resolveProviderInstanceEnabled({ driver: codex, config: {} })).toBe(true);
    expect(
      resolveProviderInstanceEnabled({ driver: ProviderDriverKind.make("ollama"), config: {} }),
    ).toBe(true);
    expect(resolveProviderInstanceEnabled({ driver: cursor, enabled: true, config: {} })).toBe(
      true,
    );
    expect(resolveProviderInstanceEnabled({ driver: codex, enabled: false, config: {} })).toBe(
      false,
    );
    expect(resolveProviderInstanceEnabled({ driver: cursor, config: { enabled: true } })).toBe(
      true,
    );
    expect(
      resolveProviderInstanceEnabled({ driver: cursor, enabled: true, config: { enabled: false } }),
    ).toBe(false);
    expect(
      resolveProviderInstanceEnabled({ driver: codex, enabled: false, config: { enabled: true } }),
    ).toBe(false);
  });
});

describe("ServerSettings.sourceControlWritingStyle", () => {
  it.each([
    { legacy: "", mode: "repo_conventions", customInstructions: "" },
    {
      legacy: "  Prefer concise wording.\nKeep issue references.  ",
      mode: "custom",
      customInstructions: "Prefer concise wording.\nKeep issue references.",
    },
  ])("normalizes legacy writing style $legacy in snapshots only", ({ legacy, ...expected }) => {
    const style = { ...expected, followChangeRequestTemplates: true };
    for (const [input, normalized] of [
      [{ sourceControlWritingStyle: legacy }, { sourceControlWritingStyle: style }],
      [
        { projectSettingsOverrides: { project: { sourceControlWritingStyle: legacy } } },
        { projectSettingsOverrides: { project: { sourceControlWritingStyle: style } } },
      ],
    ] as const) {
      const settings = decodeServerSettings(input);
      expect(settings).toMatchObject(normalized);
      expect(encodeServerSettings(settings)).toMatchObject(normalized);
      expect(() => decodeServerSettingsPatch(input)).toThrow();
    }
  });
});

const decodeDeviceHostSettings = Schema.decodeSync(ServerSettings);

it("validates remote device hosts and rejects ambiguous host ids", () => {
  const host = { id: "mini", label: "Mac mini", target: "user@mini", port: 2222 };
  // Hosts saved before Expo hosts existed have no `kind`; they are SSH hosts.
  expect(decodeDeviceHostSettings({ deviceHosts: [host] }).deviceHosts).toEqual([
    { kind: "ssh", ...host },
  ]);
  expect(() => decodeDeviceHostSettings({ deviceHosts: [host, host] })).toThrow();
  expect(() => decodeDeviceHostSettings({ deviceHosts: [{ ...host, id: "local" }] })).toThrow();
  expect(() =>
    decodeDeviceHostSettings({ deviceHosts: [{ ...host, target: "-oProxyCommand=bad" }] }),
  ).toThrow();
  expect(() => decodeDeviceHostSettings({ deviceHosts: [{ ...host, port: 0 }] })).toThrow();
});

describe("ServerSettings project overrides across versions", () => {
  it("sends back an override key from a newer server when an older client edits the entry", () => {
    const projectId = ProjectId.make("project-a");
    // As an older client reads a newer server's settings, with one key it does not know.
    const entry = decodeServerSettings({
      projectSettingsOverrides: {
        [projectId]: { defaultAutoPull: true, addedByNewerServer: { mode: "kept" } },
      },
    }).projectSettingsOverrides[projectId];

    const sent = encodeServerSettingsPatch({
      projectSettingsOverrides: { [projectId]: { ...entry, defaultAutoPull: false } },
    });

    expect(decodeServerSettingsPatch(sent).projectSettingsOverrides?.[projectId]).toEqual({
      defaultAutoPull: false,
      addedByNewerServer: { mode: "kept" },
    });
  });
});

describe("resolveProjectProviderInstanceEnabled", () => {
  const projectId = "project-a" as ProjectId;
  const instanceId = ProviderInstanceId.make("codex_work");

  it("lets a project disable an instance the machine enabled", () => {
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        [instanceId]: { driver: ProviderDriverKind.make("codex"), enabled: true },
      },
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
      },
    };
    expect(resolveProjectProviderInstanceEnabled(settings, projectId, instanceId)).toBe(false);
  });

  it("enables the unconfigured built-in omp instance, as registry hydration does", () => {
    const omp = ProviderInstanceId.make("omp");
    expect(resolveProjectProviderInstanceEnabled(DEFAULT_SERVER_SETTINGS, projectId, omp)).toBe(
      true,
    );
    expect(resolveProjectProviderInstanceEnabled(DEFAULT_SERVER_SETTINGS, null, omp)).toBe(true);
  });
});

describe("requiredScopesForProjectMutation", () => {
  it("adds the settings scope only when a mutation carries scripts", () => {
    const projectId = "project-1" as ProjectId;
    const commandId = "command-1" as CommandId;
    expect(
      requiredScopesForProjectMutation({ type: "project.update", commandId, projectId }),
    ).toEqual(["orchestration:operate"]);
    expect(
      requiredScopesForProjectMutation({
        type: "project.update",
        commandId,
        projectId,
        scripts: [],
      }),
    ).toEqual(["orchestration:operate", "settings:write"]);
  });
});

describe("server model preferences", () => {
  it("distinguishes unmigrated lists from deliberately cleared lists", () => {
    expect(decodeServerSettings({})).toMatchObject({
      favorites: null,
      providerModelPreferences: null,
    });
    const input = { favorites: [], providerModelPreferences: {} };
    expect(encodeServerSettings(decodeServerSettings(input))).toMatchObject(input);
    expect(decodeServerSettingsPatch(input)).toEqual(input);
  });
});

it.each(["chatgpt", "openai"])(
  "disables retired %s read aloud without resetting other preferences",
  (provider) => {
    const settings = decodeClientSettings({
      speechCorrectionWord: "correct",
      readAloud: {
        ...DEFAULT_READ_ALOUD_SETTINGS,
        provider,
        speed: 1.25,
        backgroundPlayback: false,
      },
    });
    expect(settings.readAloud).toEqual({
      ...DEFAULT_READ_ALOUD_SETTINGS,
      provider: "off",
      speed: 1.25,
      backgroundPlayback: false,
    });
    expect(settings.speechCorrectionWord).toBe("correct");
  },
);
describe("ClientSettings legacy sidebar", () => {
  it("defaults off and preserves explicit opt-in", () => {
    expect(decodeClientSettings({}).legacySidebarEnabled).toBe(false);
    expect(decodeClientSettings({ legacySidebarEnabled: true }).legacySidebarEnabled).toBe(true);
  });
});

describe("ClientSettings sidebar preview count", () => {
  it("defaults to six and accepts the allowed bounds", () => {
    expect(decodeClientSettings({}).sidebarThreadPreviewCount).toBe(6);
    expect(
      decodeClientSettings({ sidebarThreadPreviewCount: MIN_SIDEBAR_THREAD_PREVIEW_COUNT })
        .sidebarThreadPreviewCount,
    ).toBe(MIN_SIDEBAR_THREAD_PREVIEW_COUNT);
    expect(
      decodeClientSettings({ sidebarThreadPreviewCount: MAX_SIDEBAR_THREAD_PREVIEW_COUNT })
        .sidebarThreadPreviewCount,
    ).toBe(MAX_SIDEBAR_THREAD_PREVIEW_COUNT);
  });

  it.each([MIN_SIDEBAR_THREAD_PREVIEW_COUNT - 1, MAX_SIDEBAR_THREAD_PREVIEW_COUNT + 1, 2.5])(
    "rejects a preview count outside the allowed range: %s",
    (value) => {
      expect(() => decodeClientSettings({ sidebarThreadPreviewCount: value })).toThrow();
    },
  );
});
describe("ClientSettings restored KM settings", () => {
  it("decodes expected defaults and explicit values", () => {
    expect(decodeClientSettings({})).toMatchObject({
      composerCollapseOnScroll: true,
      contextWindowMeterEnabled: false,
      planModeEnabled: false,
      toolDetail: "compact",
    });
    expect(
      decodeClientSettings({
        composerCollapseOnScroll: false,
        contextWindowMeterEnabled: true,
        planModeEnabled: true,
        toolDetail: "minimal",
      }),
    ).toMatchObject({
      composerCollapseOnScroll: false,
      contextWindowMeterEnabled: true,
      planModeEnabled: true,
      toolDetail: "minimal",
    });
  });

  it("rejects unsupported tool detail values", () => {
    expect(() => decodeClientSettings({ toolDetail: "verbose" })).toThrow();
  });
});

describe("client appearance settings", () => {
  it("defaults code-theme and text typography preferences and preserves selections", () => {
    expect(decodeClientSettings({})).toMatchObject({
      codeTheme: "app",
      fontFamilyText: "",
      fontSizeText: DEFAULT_TEXT_FONT_SIZE,
    });
    const selected = {
      codeTheme: "vscode-default-high-contrast",
      fontFamilyText: "Inter Variable",
      fontSizeText: 18,
    };
    expect(encodeClientSettings(decodeClientSettings(selected))).toMatchObject(selected);
    expect(encodeClientSettings(decodeClientSettings({ codeTheme: "dark" }))).toMatchObject({
      codeTheme: "dark",
    });
  });
});

describe("CUA trust and coexistence settings", () => {
  it("defaults to strict trust boundaries and accepts supported sparse CUA patches", () => {
    const defaults = decodeServerSettings({});
    expect(defaults.cua).toEqual({
      chromeApprovalMode: "interactive",
      chromeAutoConnectEnabled: false,
      pauseOnScreenLock: true,
      paymentConfirmationMode: "human_final_click",
      vaultIsolationMode: "standard",
      codexNativeCuaCoexistence: "kmcode_primary",
    });

    const patch = decodeServerSettingsPatch({
      cua: {
        chromeApprovalMode: "interactive",
        codexNativeCuaCoexistence: "codex_primary",
      },
    });
    expect(patch.cua).toEqual({
      chromeApprovalMode: "interactive",
      codexNativeCuaCoexistence: "codex_primary",
    });
  });

  it("rejects unsupported non-default CUA patch overrides with actionable messages", () => {
    expect(() =>
      decodeServerSettingsPatch({ cua: { chromeApprovalMode: "bypass_token" } }),
    ).toThrow(/host-managed token storage/u);
    expect(() => decodeServerSettingsPatch({ cua: { chromeAutoConnectEnabled: true } })).toThrow(
      /--autoConnect is not yet implemented/u,
    );
    expect(() => decodeServerSettingsPatch({ cua: { pauseOnScreenLock: false } })).toThrow(
      /isolated graphical worker/u,
    );
    expect(() =>
      decodeServerSettingsPatch({ cua: { paymentConfirmationMode: "link_out_of_band" } }),
    ).toThrow(/Out-of-band Link checkout confirmation/u);
    expect(() =>
      decodeServerSettingsPatch({ cua: { vaultIsolationMode: "sandboxed_agent" } }),
    ).toThrow(/sandboxed-agent vault isolation/u);
    expect(() => decodeServerSettingsPatch({ cua: { codexNativeCuaCoexistence: "both" } })).toThrow(
      /deprecated and equivalent to "kmcode_primary"/u,
    );
  });

  it("tolerantly decodes legacy CUA settings on read and coerces obsolete values with warnings", () => {
    const legacy = decodeServerSettings({
      cua: {
        chromeApprovalMode: "bypass_token",
        chromeAutoConnectEnabled: true,
        pauseOnScreenLock: false,
        paymentConfirmationMode: "link_out_of_band",
        vaultIsolationMode: "sandboxed_agent",
        codexNativeCuaCoexistence: "both",
      },
    });
    const coerced = coerceLegacyCuaSettings(legacy.cua);
    expect(coerced.settings).toEqual({
      chromeApprovalMode: "interactive",
      chromeAutoConnectEnabled: false,
      pauseOnScreenLock: true,
      paymentConfirmationMode: "human_final_click",
      vaultIsolationMode: "standard",
      codexNativeCuaCoexistence: "kmcode_primary",
    });
    expect(coerced.warnings).toHaveLength(6);
  });

  it("rejects invalid CUA policy values", () => {
    expect(() =>
      decodeServerSettings({
        cua: { chromeApprovalMode: "unapproved" },
      }),
    ).toThrow();
  });
});
