import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { createFileRoute, notFound } from "@tanstack/react-router";
import * as Schema from "effect/Schema";

import { LinkedThreadPage } from "../components/chat/LinkedThreadPage";

const isEnvironmentId = Schema.is(EnvironmentId);
const isThreadId = Schema.is(ThreadId);

export const Route = createFileRoute(
  "/_chat/linked/$viaEnvironmentId/$linkedEnvironmentId/$linkedThreadId",
)({
  validateSearch: (search: Record<string, unknown>): { readonly connect?: true } =>
    search.connect === true ? { connect: true } : {},
  beforeLoad: ({ params }) => {
    if (
      !isEnvironmentId(params.viaEnvironmentId) ||
      !isEnvironmentId(params.linkedEnvironmentId) ||
      !isThreadId(params.linkedThreadId)
    ) {
      throw notFound();
    }
  },
  component: function LinkedThreadRoute() {
    const params = Route.useParams();
    const { connect } = Route.useSearch();
    return (
      <LinkedThreadPage
        viaEnvironmentId={EnvironmentId.make(params.viaEnvironmentId)}
        environmentId={EnvironmentId.make(params.linkedEnvironmentId)}
        threadId={ThreadId.make(params.linkedThreadId)}
        autoConnect={connect === true}
      />
    );
  },
});
