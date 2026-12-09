// @effect-diagnostics nodeBuiltinImport:off - The CLI test exercises its local filesystem boundary.
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { NodeHttpServer } from "@effect/platform-node";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as NetService from "@t3tools/shared/Net";
import * as ThreadLiveOverlay from "../orchestration-v2/ThreadLiveOverlay.ts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as TestConsole from "effect/testing/TestConsole";
import { CliError, Command } from "effect/cli";

import { cli } from "../binCli.ts";
import * as ServerConfig from "../config.ts";
import { descriptorOf, servePeer } from "../peer/PeerLinks.testkit.ts";

const layerCliRuntime = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  FetchHttpClient.layer,
  NetService.layer,
  ThreadLiveOverlay.layer,
);
const runCli = (args: ReadonlyArray<string>) => Command.runWith(cli, { version: "0.0.0" })(args);

it.effect("links another server with its pairing code and persists the link", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-environment-cli-" });
      const { settingsPath } = yield* ServerConfig.deriveServerPaths(baseDir, undefined);
      yield* fs.makeDirectory(NodePath.dirname(settingsPath), { recursive: true });
      yield* fs.writeFileString(settingsPath, JSON.stringify({ linkedEnvironmentsEnabled: true }));

      const peer = yield* Layer.build(Layer.fresh(NodeHttpServer.layerTest)).pipe(
        Effect.flatMap((server) =>
          servePeer(descriptorOf("environment-cli-peer", "Build machine"), Layer.empty).pipe(
            Effect.provideContext(server),
          ),
        ),
      );

      const second = yield* Layer.build(Layer.fresh(NodeHttpServer.layerTest)).pipe(
        Effect.flatMap((server) =>
          servePeer(descriptorOf("environment-cli-second", "Spare machine"), Layer.empty).pipe(
            Effect.provideContext(server),
          ),
        ),
      );

      const pairing = yield* peer.auth.issuePairingCredential({
        access: "auto",
        purpose: "peer-link",
      });

      yield* runCli([
        "environment",
        "link",
        peer.url,
        "--pairing-code",
        pairing.credential,
        "--access",
        "auto",
        "--base-dir",
        baseDir,
      ]);
      const secondPairing = yield* second.auth.issuePairingCredential({
        access: "auto",
        purpose: "peer-link",
      });
      const batchPath = NodePath.join(baseDir, "links.txt");
      yield* fs.writeFileString(
        batchPath,
        `${peer.url} ${pairing.credential}\n${second.url} ${secondPairing.credential}\n`,
      );
      const conflict = yield* runCli([
        "environment",
        "link",
        "--from",
        batchPath,
        "--url",
        "http://ignored.invalid",
        "--access",
        "auto",
        "--base-dir",
        baseDir,
      ]).pipe(Effect.flip);
      expect(conflict).toMatchObject({
        _tag: "EnvironmentLinkUsageError",
        detail: "--from takes its addresses and pairing codes from the file.",
      });

      yield* runCli([
        "environment",
        "link",
        "--from",
        batchPath,
        "--access",
        "auto",
        "--base-dir",
        baseDir,
      ]);
      expect(yield* second.linkedSessions).toHaveLength(1);

      expect(yield* peer.linkedSessions).toHaveLength(1);
      yield* runCli(["environment", "list", "--json", "--base-dir", baseDir]);
      const listed = yield* TestConsole.logLines;
      const output = listed.filter((line): line is string => typeof line === "string").join("\n");
      expect(output).toContain("environment-cli-peer");
      expect(output).toContain("Build machine");
      expect(output).not.toContain(pairing.credential);
      expect(output).toContain("environment-cli-second");
      expect(output).toContain("Spare machine");

      yield* runCli(["environment", "unlink", "environment-cli-peer", "--base-dir", baseDir]);
      expect(yield* peer.linkedSessions).toHaveLength(0);
    }),
  ).pipe(Effect.provide(Layer.mergeAll(layerCliRuntime, TestConsole.layer))),
);

it.effect(
  "rejects a blank environment id during unlink argument parsing without opening state",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-environment-unlink-cli-" });

        const error = yield* runCli(["environment", "unlink", "--base-dir", baseDir, " "]).pipe(
          Effect.flip,
        );

        expect(CliError.isCliError(error)).toBe(true);
        if (!CliError.isCliError(error) || error._tag !== "ShowHelp") {
          expect.unreachable(`Expected ShowHelp, got ${String(error)}`);
        }
        expect(error.errors[0]).toMatchObject({
          _tag: "InvalidValue",
          option: "environment-id",
          value: " ",
        });
        expect(yield* fs.readDirectory(baseDir)).toEqual([]);

        // Padded nonblank IDs stay untrimmed so unlink never targets a different peer key.
        yield* runCli(["environment", "unlink", "--base-dir", baseDir, " env-123 "]);
        const lines = yield* TestConsole.logLines;
        expect(lines).toContain("No linked environment  env-123 .\n");
      }),
    ).pipe(Effect.provide(Layer.mergeAll(layerCliRuntime, TestConsole.layer))),
);
