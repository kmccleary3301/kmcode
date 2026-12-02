import {
  resolveProductIdentity,
  type ProductIdentity,
  type ProductProfile,
} from "@t3tools/contracts";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Argument, Command } from "effect/cli";
import * as CliError from "effect/cli/CliError";

import * as NetService from "@t3tools/shared/Net";
import packageJson from "../package.json" with { type: "json" };
import { acpMcpBridgeCommand, acpMcpCallCommand } from "./cli/acpMcpBridge.ts";
import { authCommand } from "./cli/auth.ts";
import { appCommand } from "./cli/app.ts";
import { browserCommand } from "./cli/browser.ts";
import { connectCommand } from "./cli/connect.ts";
import { databaseCommand } from "./cli/database.ts";
import { pairCommand } from "./cli/pair.ts";
import { environmentCommand } from "./cli/environment.ts";
import { hasCloudPublicConfig } from "./cloud/publicConfig.ts";
import { resolveRuntimeProductProfile } from "./cloud/pinnedRuntime.ts";
import { sharedServerCommandFlags } from "./cli/config.ts";
import { projectCommand } from "./cli/project.ts";
import { threadCommand } from "./cli/thread.ts";
import { runDefaultServerCommand, serveCommand, startCommand } from "./cli/server.ts";
import { updateCommand } from "./cli/update.ts";
import { uninstallCommand } from "./cli/uninstall.ts";
import { serviceLauncherCommand } from "./cli/serviceLauncher.ts";
import { claudeHistoryCommand } from "./cli/claudeHistory.ts";
import { sshHelperCommand } from "./cli/sshHelper.ts";
import { serviceCommand } from "./cli/service.ts";
import { servicePreflightCommand } from "./cli/servicePreflight.ts";
import { themeCommand } from "./cli/theme.ts";
import { traceCommand } from "./cli/trace.ts";
import { triageCommand } from "./cli/triage.ts";
import { bannerCommand } from "./cli/banner.ts";

import * as ThreadLiveOverlay from "./orchestration-v2/ThreadLiveOverlay.ts";
const layerCliRuntime = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  FetchHttpClient.layer,
  NetService.layer,
  ThreadLiveOverlay.layer,
);

const selectedProductProfile: ProductProfile = resolveRuntimeProductProfile();
process.env.T3_PRODUCT_PROFILE = selectedProductProfile;

const connectPublicConfigMissingMessage =
  "T3 Connect commands are unavailable: this build is missing T3 Connect public configuration.";

class ConnectPublicConfigMissingError extends CliError.UserError {
  override get message() {
    return connectPublicConfigMissingMessage;
  }
}

const makeConnectUnavailableCommand = (identity: ProductIdentity) =>
  Command.make("connect", {
    command: Argument.String("command").pipe(Argument.variadic),
  }).pipe(
    Command.withDescription("T3 Connect is unavailable in builds without public configuration."),
    Command.unlisted,
    Command.withHandler(() =>
      Effect.fail(
        new CliError.ShowHelp({
          commandPath: [identity.cliBinaryName, "connect"],
          errors: [
            new ConnectPublicConfigMissingError({
              cause: connectPublicConfigMissingMessage,
            }),
          ],
        }),
      ),
    ),
  );

export const makeCli = ({
  cloudEnabled = hasCloudPublicConfig,
  profile = selectedProductProfile,
}: {
  readonly cloudEnabled?: boolean;
  readonly profile?: ProductProfile;
} = {}) => {
  const identity = resolveProductIdentity(profile);
  return Command.make(identity.cliBinaryName, { ...sharedServerCommandFlags }).pipe(
    Command.withDescription(`Run the ${identity.baseName} server.`),
    Command.withHandler(runDefaultServerCommand),
    Command.withSubcommands([
      Command.make("help").pipe(
        Command.withDescription("Show command help."),
        Command.withHandler(() =>
          Effect.fail(new CliError.ShowHelp({ commandPath: [identity.cliBinaryName], errors: [] })),
        ),
      ),
      acpMcpBridgeCommand,
      acpMcpCallCommand,
      startCommand,
      serveCommand,
      appCommand,
      pairCommand,
      environmentCommand,
      authCommand,
      databaseCommand,
      browserCommand,
      projectCommand,
      threadCommand,
      serviceCommand,
      updateCommand,
      uninstallCommand,
      serviceLauncherCommand,
      claudeHistoryCommand,
      sshHelperCommand,

      servicePreflightCommand,
      themeCommand,
      traceCommand,
      triageCommand,
      bannerCommand,
      cloudEnabled ? connectCommand : makeConnectUnavailableCommand(identity),
    ]),
  );
};

export const cli = makeCli();

export function runCli() {
  Command.run(cli, { version: packageJson.version }).pipe(
    Effect.scoped,
    Effect.provide(layerCliRuntime),
    NodeRuntime.runMain,
  );
}
