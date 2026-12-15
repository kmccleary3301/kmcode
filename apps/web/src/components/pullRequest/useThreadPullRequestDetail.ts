import { resolvePullRequestDetailChecks } from "@t3tools/client-runtime/pull-request-checks";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type {
  EnvironmentId,
  PullRequestDetail,
  PullRequestRef,
  PullRequestState,
} from "@t3tools/contracts";

import { useLiveRefresh } from "~/hooks/useLiveRefresh";
import { usePullRequestChecksRefresh } from "~/hooks/usePullRequestChecksRefresh";
import { useServerConfigs } from "~/state/entities";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { useEnvironmentQuery } from "~/state/query";

/** Shares the thread details row's current pull request and checks reads with the composer dock. */
export function useThreadPullRequestDetail({
  environmentId,
  project,
  reference: linkedReference,
  number,
  fallbackState,
}: {
  environmentId: EnvironmentId;
  project: EnvironmentProject | null;
  reference: Pick<PullRequestRef, "host" | "repository" | "number"> | null | undefined;
  number: number;
  fallbackState: PullRequestState | undefined;
}): {
  readonly reference: PullRequestRef | null;
  readonly detail: PullRequestDetail | null;
  readonly refresh: () => void;
} {
  const serverConfigs = useServerConfigs();
  const capabilities = serverConfigs.get(environmentId)?.environment.capabilities;
  const repository = sourceControlClients.repositorySelector(project?.repositoryIdentity);
  const resolvedReference: PullRequestRef | null =
    capabilities?.pullRequests === true && project !== null
      ? linkedReference === null || linkedReference === undefined
        ? repository === null
          ? null
          : { projectId: project.id, repository, number }
        : { ...linkedReference, projectId: project.id }
      : null;

  const detailQuery = useEnvironmentQuery(
    resolvedReference === null
      ? null
      : pullRequestEnvironment.detail({
          environmentId,
          input: { ...resolvedReference, allowStale: false },
        }),
  );
  const supportsChecks = capabilities?.pullRequestChecks === true;
  const checksQuery = useEnvironmentQuery(
    supportsChecks && resolvedReference !== null && detailQuery.data !== null
      ? pullRequestEnvironment.checks({ environmentId, input: resolvedReference })
      : null,
  );
  const detail = resolvePullRequestDetailChecks(
    detailQuery.data,
    checksQuery.data,
    checksQuery.dataUpdatedAt >= detailQuery.dataUpdatedAt,
  );
  const open = resolvedReference !== null && (detail?.state ?? fallbackState) === "open";
  const refreshKey =
    `${environmentId}:${project?.id ?? ""}:${resolvedReference?.host ?? ""}:` +
    `${resolvedReference?.repository ?? ""}:${number}`;

  useLiveRefresh(detailQuery.isPending ? null : detailQuery.refresh, {
    enabled: open,
    key: `workspace-pr:${refreshKey}`,
    intervalMs: 10 * 60_000,
  });
  usePullRequestChecksRefresh({
    refresh: checksQuery.isPending || detailQuery.isPending ? null : checksQuery.refresh,
    enabled: open && supportsChecks && !(checksQuery.isSuccess && checksQuery.data === null),
    key: `workspace-pr-checks:${refreshKey}`,
    checks: detail?.checks ?? [],
  });

  return {
    reference: resolvedReference,
    detail,
    refresh: () => {
      detailQuery.refresh();
      checksQuery.refresh();
    },
  };
}
