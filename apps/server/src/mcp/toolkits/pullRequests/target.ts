import {
  SourceControlProviderKind,
  pullRequestHostOf,
  type OrchestrationProjectShell,
} from "@t3tools/contracts";
import { changeRequestUrlFor, parseChangeRequestUrl } from "@t3tools/shared/changeRequestUrl";
import { detectSourceControlProviderFromRemoteUrl } from "@t3tools/shared/sourceControl";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  PullRequestHostRequiredError,
  PullRequestTargetIncompleteError,
  PullRequestUrlInvalidError,
  type PullRequestTargetInput,
} from "./tools.ts";

export interface ResolvedPullRequestTarget {
  readonly host: string;
  readonly repository: string;
  readonly number: number;
  readonly url: string;
}

const projectHostAndProvider = (project: OrchestrationProjectShell | undefined) => {
  const identity = project?.repositoryIdentity;
  if (
    identity === undefined ||
    identity === null ||
    !Schema.is(SourceControlProviderKind)(identity.provider)
  ) {
    return { host: null, kind: null };
  }
  return { host: pullRequestHostOf(identity, identity.provider), kind: identity.provider };
};

// A known forge's change request URLs all parse, so anything else on its host is not one.
function hasKnownForge(host: string, project: OrchestrationProjectShell | undefined): boolean {
  const detected = detectSourceControlProviderFromRemoteUrl(`https://${host}`);
  if (detected !== null && detected.kind !== "unknown") return true;
  const projectHost = projectHostAndProvider(project);
  return projectHost.kind !== null && projectHost.host?.toLowerCase() === host;
}

/** Resolve either the URL an agent was given or a repository/number against its project host. */
export const resolvePullRequestTarget = Effect.fn("PullRequestsToolkit.resolveTarget")(function* (
  input: PullRequestTargetInput,
  project: OrchestrationProjectShell | undefined,
) {
  if (input.url !== undefined) {
    const parsed = parseChangeRequestUrl(input.url);
    if (parsed === null) {
      const url = URL.parse(input.url);
      if (
        url === null ||
        (url.protocol !== "https:" && url.protocol !== "http:") ||
        hasKnownForge(url.host.toLowerCase(), project) ||
        input.repository === undefined ||
        input.number === undefined
      ) {
        return yield* new PullRequestUrlInvalidError({});
      }
      return {
        host: url.host.toLowerCase(),
        repository: input.repository.toLowerCase(),
        number: input.number,
        url: input.url,
      } satisfies ResolvedPullRequestTarget;
    }
    const host = parsed.host.toLowerCase();
    const repository = parsed.repository.toLowerCase();
    return {
      host,
      repository,
      number: parsed.number,
      url: input.url,
    } satisfies ResolvedPullRequestTarget;
  }
  if (input.repository === undefined || input.number === undefined)
    return yield* new PullRequestTargetIncompleteError({});
  const projectHost = projectHostAndProvider(project);
  const host = (input.host ?? projectHost.host)?.toLowerCase();
  if (host === undefined) return yield* new PullRequestHostRequiredError({});
  const repository = input.repository.toLowerCase();
  const url =
    changeRequestUrlFor(
      host === projectHost.host ? projectHost.kind : null,
      host,
      repository,
      input.number,
      project?.repositoryIdentity?.locator.remoteUrl,
    ) ?? `https://${host}/${repository}/pull/${input.number}`;
  return {
    host,
    repository,
    number: input.number,
    url,
  } satisfies ResolvedPullRequestTarget;
});
