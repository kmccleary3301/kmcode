import { EnvironmentId, type PeerLinkSummary } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { linkThroughRoutes } from "./peerLinks.ts";

const now = DateTime.makeUnsafe("2026-11-01T00:00:00.000Z");
const expiresAt = DateTime.makeUnsafe("2027-11-01T00:00:00.000Z");
const id = (name: string) => EnvironmentId.make(`environment-${name}`);

function link(
  name: string,
  access: PeerLinkSummary["access"],
  status: PeerLinkSummary["status"] = "reachable",
): PeerLinkSummary {
  return {
    environmentId: id(name),
    label: `Machine ${name}`,
    urls: [`https://${name}.example.test`],
    access,
    linkedAt: now,
    expiresAt,
    lastReachedAt: now,
    lastError: null,
    status,
  };
}

describe("linkThroughRoutes", () => {
  it("offers only reachable full-access links held by another environment", () => {
    const routes = linkThroughRoutes({
      sourceEnvironmentId: id("source"),
      hosts: [
        {
          environmentId: id("via"),
          links: [
            link("target", "full-access"),
            link("read-only", "read-only"),
            link("unreachable", "full-access", "unreachable"),
            link("source", "full-access"),
          ],
        },
        { environmentId: id("source"), links: [link("source-host-target", "full-access")] },
      ],
      now,
    });

    expect([...routes.values()]).toEqual([
      {
        viaEnvironmentId: id("via"),
        environmentId: id("target"),
        label: "Machine target",
        urls: ["https://target.example.test"],
      },
    ]);
  });
});
