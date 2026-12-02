import { assert, it } from "@effect/vitest";
import { McpServerName, type ResolvedMcpServer } from "@t3tools/contracts";

import {
  environmentReferenceNames,
  expandEnvironmentReferences,
} from "./mcpEnvironmentReferences.ts";

it("finds environment references in MCP commands, arguments, HTTP config, and OAuth clients", () => {
  const servers: ReadonlyArray<ResolvedMcpServer> = [
    {
      name: McpServerName.make("docs"),
      transport: {
        type: "stdio",
        command: "${DOCS_COMMAND}",
        args: ["--token", "${DOCS_TOKEN}"],
        env: [{ name: "TOKEN", value: "${DOCS_TOKEN}", sensitive: false }],
      },
    },
    {
      name: McpServerName.make("gmail"),
      transport: {
        type: "http",
        url: "https://${MCP_HOST}/mcp",
        headers: [{ name: "Authorization", value: "Bearer ${DOCS_TOKEN}", sensitive: false }],
        oauth: {
          clientId: "${GOOGLE_CLIENT_ID}",
          clientSecret: {
            name: "clientSecret",
            value: "${GOOGLE_CLIENT_SECRET}",
            sensitive: true,
          },
        },
      },
    },
  ];

  assert.deepEqual(environmentReferenceNames(servers), [
    "DOCS_COMMAND",
    "DOCS_TOKEN",
    "MCP_HOST",
    "GOOGLE_CLIENT_ID",
    "GOOGLE_CLIENT_SECRET",
  ]);
});

it("expands set values and defaults, and leaves out servers with missing references", () => {
  const servers: ReadonlyArray<ResolvedMcpServer> = [
    {
      name: McpServerName.make("docs"),
      transport: {
        type: "stdio",
        command: "docs-mcp",
        args: ["--endpoint", "${DOCS_ENDPOINT:-https://docs.test}"],
        env: [
          { name: "TOKEN", value: "${DOCS_TOKEN}", sensitive: false },
          { name: "AUTH", value: "Bearer ${DOCS_TOKEN}", sensitive: false },
        ],
      },
    },
    {
      name: McpServerName.make("private"),
      transport: {
        type: "http",
        url: "https://private.test/mcp",
        headers: [{ name: "Authorization", value: "Bearer ${PRIVATE_TOKEN}", sensitive: false }],
      },
    },
  ];

  const result = expandEnvironmentReferences(servers, (name) =>
    name === "DOCS_TOKEN" ? "docs-secret" : undefined,
  );

  assert.deepEqual(result.missing, ["private PRIVATE_TOKEN"]);
  assert.deepEqual(result.servers, [
    {
      name: McpServerName.make("docs"),
      transport: {
        type: "stdio",
        command: "docs-mcp",
        args: ["--endpoint", "https://docs.test"],
        env: [
          { name: "TOKEN", value: "docs-secret", sensitive: false },
          { name: "AUTH", value: "Bearer docs-secret", sensitive: false },
        ],
      },
    },
  ]);
});
