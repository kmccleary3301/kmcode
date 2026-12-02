import { assert, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS, McpServerName, ProjectId } from "@t3tools/contracts";

import {
  materializeMcpServerSecrets,
  mcpServerSecretNames,
  planMcpServerSecrets,
  redactMcpServerSecrets,
} from "./mcpServerSecrets.ts";

const secretName = "mcp-env-ZG9jcw-env-VE9LRU4";

it("stores agent-provided MCP secrets and materializes them only for server use", () => {
  const next = {
    ...DEFAULT_SERVER_SETTINGS,
    mcpServers: {
      docs: {
        enabled: true,
        transport: {
          type: "stdio" as const,
          command: "docs-mcp",
          args: [],
          env: [{ name: "TOKEN", value: "docs-secret", sensitive: true }],
        },
      },
    },
  };

  const planned = planMcpServerSecrets(DEFAULT_SERVER_SETTINGS, next);
  assert.deepEqual(planned.changes, [{ kind: "write", secretName, value: "docs-secret" }]);
  assert.deepEqual(mcpServerSecretNames(planned.settings), [secretName]);
  assert.deepEqual(
    planned.settings.mcpServers.docs?.transport.type === "stdio"
      ? planned.settings.mcpServers.docs.transport.env
      : [],
    [{ name: "TOKEN", value: "", sensitive: true, valueRedacted: true }],
  );

  const materialized = materializeMcpServerSecrets(
    planned.settings,
    new Map([[secretName, "docs-secret"]]),
  );
  assert.equal(
    materialized.mcpServers.docs?.transport.type === "stdio"
      ? materialized.mcpServers.docs.transport.env[0]?.value
      : undefined,
    "docs-secret",
  );
  assert.notInclude(JSON.stringify(redactMcpServerSecrets(materialized)), "docs-secret");
});

it("keeps values already written to settings and stores OAuth client secrets separately", () => {
  const next = {
    ...DEFAULT_SERVER_SETTINGS,
    mcpServers: {
      docs: {
        enabled: true,
        transport: {
          type: "stdio" as const,
          command: "docs-mcp",
          args: [],
          env: [{ name: "TOKEN", value: "${DOCS_TOKEN}", sensitive: false }],
        },
      },
      gmail: {
        enabled: true,
        transport: {
          type: "http" as const,
          url: "https://gmail.test/mcp",
          headers: [],
          oauth: {
            clientId: "registered-client",
            clientSecret: { name: "clientSecret", value: "oauth-secret", sensitive: true },
          },
        },
      },
    },
    projectSettingsOverrides: {
      [ProjectId.make("project:settings-secret-test")]: {
        mcpServers: {
          docs: {
            enabled: true,
            transport: {
              type: "stdio" as const,
              command: "docs-mcp",
              args: [],
              env: [{ name: "TOKEN", value: "project-secret", sensitive: true }],
            },
          },
        },
      },
    },
  };

  const planned = planMcpServerSecrets(DEFAULT_SERVER_SETTINGS, next);
  assert.equal(planned.changes.length, 2);
  assert.equal(
    planned.settings.mcpServers.docs?.transport.type === "stdio"
      ? planned.settings.mcpServers.docs.transport.env[0]?.value
      : undefined,
    "${DOCS_TOKEN}",
  );
  assert.equal(
    planned.settings.mcpServers.gmail?.transport.type === "http"
      ? planned.settings.mcpServers.gmail.transport.oauth?.clientSecret?.value
      : undefined,
    "",
  );
  assert.deepEqual(
    mcpServerSecretNames(planned.settings).toSorted(),
    [
      "mcp-env-Z21haWw-oauth-Y2xpZW50U2VjcmV0",
      `mcp-project-cHJvamVjdDpzZXR0aW5ncy1zZWNyZXQtdGVzdA-ZG9jcw-env-VE9LRU4`,
    ].toSorted(),
  );
});
