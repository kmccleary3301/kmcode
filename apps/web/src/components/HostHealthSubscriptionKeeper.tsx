import type { EnvironmentId } from "@t3tools/contracts";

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
  return null;
}
