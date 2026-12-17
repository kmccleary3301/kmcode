import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { serverEnvironment } from "../state/server";

import { useResourceTelemetry } from "../lib/resourceTelemetryState";
import { useEnvironments } from "../state/environments";

export function HostHealthSubscriptionKeeper() {
  const { environments } = useEnvironments();
  return (
    <>
      {environments.map((environment) =>
        environment.entry.enabled ? (
          <EnvironmentResourceTelemetrySubscription
            key={environment.environmentId}
            environmentId={environment.environmentId}
          />
        ) : null,
      )}
    </>
  );
}

function EnvironmentResourceTelemetrySubscription(props: {
  readonly environmentId: EnvironmentId;
}) {
  useResourceTelemetry(props.environmentId);
  useAtomValue(serverEnvironment.hostHealth({ environmentId: props.environmentId, input: {} }));
  useAtomValue(serverEnvironment.hostHealthLatest(props.environmentId));
  return null;
}
