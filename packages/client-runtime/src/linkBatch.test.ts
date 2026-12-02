import { EnvironmentId, PeerLinkError } from "@t3tools/contracts";
import * as Result from "effect/Result";
import { describe, expect, it } from "vite-plus/test";

import {
  linkBackOffer,
  linkBatchCandidates,
  linkBatchSummary,
  linkListState,
  runLinkBatch,
} from "./linkBatch.ts";
import type { LinkableMachine } from "./linkRequest.ts";

const id = (name: string) => EnvironmentId.make(`environment-${name}`);
const machine = (name: string, overrides: Partial<LinkableMachine> = {}): LinkableMachine => ({
  environmentId: id(name),
  label: name,
  machine: "server",
  connected: true,
  linked: false,
  urls: [`https://${name}.example.ts.net`, "http://100.64.0.1:3773"],
  ...overrides,
});

describe("linkBatchCandidates", () => {
  it("offers only connected unlinked machines with an address and pairing permission", () => {
    const machines = [
      machine("ready"),
      machine("linked", { linked: true }),
      machine("offline", { connected: false }),
      machine("viewer"),
      machine("no-address", { urls: [] }),
    ];
    expect(
      linkBatchCandidates(
        machines,
        new Set([id("ready"), id("linked"), id("offline"), id("no-address")]),
        "loaded",
      ).map(({ machine: candidate, blocked }) => [candidate.label, blocked]),
    ).toEqual([
      ["ready", null],
      ["linked", "linked"],
      ["offline", "not_connected"],
      ["viewer", "no_access"],
      ["no-address", "no_address"],
    ]);
  });

  it("does not offer machines before the source environment's link list resolves", () => {
    const machines = [machine("one"), machine("two")];
    const writable = new Set(machines.map((entry) => entry.environmentId));
    expect(linkListState({ data: null, error: null })).toBe("loading");
    expect(linkListState({ data: null, error: "offline" })).toBe("failed");
    expect(linkBatchCandidates(machines, writable, "failed").map(({ blocked }) => blocked)).toEqual(
      ["links_unknown", "links_unknown"],
    );
  });
});

describe("linkBackOffer", () => {
  const source = {
    environmentId: id("source"),
    connected: true,
    writable: true,
    urls: ["https://source.example.ts.net"],
  };
  const target = { connected: true, offersLinks: true, writable: true, links: [] };

  it("offers a reverse link only when both sessions can make it safely", () => {
    expect(linkBackOffer({ source, target })).toEqual({ kind: "offered" });
    expect(
      linkBackOffer({
        source,
        target: {
          ...target,
          links: [{ environmentId: source.environmentId, status: "reachable" }],
        },
      }),
    ).toEqual({ kind: "hidden" });
    expect(linkBackOffer({ source: { ...source, urls: [] }, target })).toEqual({
      kind: "blocked",
      reason: "source_no_address",
    });
  });
});

describe("runLinkBatch", () => {
  it("keeps pairing codes out of failure details and refreshes once after a successful batch", async () => {
    const machines = [machine("box"), machine("vps")];
    let refreshes = 0;
    const outcomes = await runLinkBatch({
      machines,
      access: "read-only",
      mint: async (environmentId) => Result.succeed(`code-${environmentId}`),
      link: async (input) =>
        input.expectedLabel === "vps"
          ? Result.fail(new PeerLinkError({ reason: "pairing_rejected", message: "Refused." }))
          : Result.fail(new Error(`Request failed: ${JSON.stringify(input)}`)),
      refreshLinks: () => {
        refreshes += 1;
      },
    });
    expect(outcomes.get(id("box"))).toEqual({ kind: "failed", failure: "other", detail: null });
    expect(outcomes.get(id("vps"))).toEqual({
      kind: "failed",
      failure: "code_refused",
      detail: "Refused.",
    });
    expect(linkBatchSummary(outcomes)).toEqual({
      linked: 0,
      failed: [id("box"), id("vps")],
    });
    expect(refreshes).toBe(0);
  });

  it("uses a distinct one-use code for each link and refreshes once on success", async () => {
    const machines = [machine("box"), machine("vps")];
    const inputs: Array<string> = [];
    let refreshes = 0;
    const outcomes = await runLinkBatch({
      machines,
      access: "read-only",
      mint: async (environmentId) => Result.succeed(`code-${environmentId}`),
      link: async (input) => {
        inputs.push(input.pairingCode);
        return Result.succeed(null);
      },
      refreshLinks: () => {
        refreshes += 1;
      },
    });
    expect(outcomes.size).toBe(2);
    expect(inputs.toSorted()).toEqual([`code-${id("box")}`, `code-${id("vps")}`]);
    expect(refreshes).toBe(1);
  });
});
