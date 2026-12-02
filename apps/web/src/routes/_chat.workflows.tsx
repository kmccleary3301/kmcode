import { createFileRoute } from "@tanstack/react-router";

import { WorkflowsPage, type WorkflowsSearch } from "../components/workflows/WorkflowsPage";

export function routeParam(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const splitsSurrogatePair =
    value.length > 200 &&
    value.charCodeAt(199) >= 0xd800 &&
    value.charCodeAt(199) <= 0xdbff &&
    value.charCodeAt(200) >= 0xdc00 &&
    value.charCodeAt(200) <= 0xdfff;
  const result = value.slice(0, splitsSurrogatePair ? 199 : 200);
  return result.trim() === "" ? undefined : result;
}

export const Route = createFileRoute("/_chat/workflows")({
  validateSearch: (raw: Record<string, unknown>): WorkflowsSearch => ({
    // Always set, so a number or blank in the URL cannot fall through from the unvalidated search.
    env: routeParam(raw.env),
    run: routeParam(raw.run),
    ...(raw.tab === "needs-you" || raw.tab === "running" || raw.tab === "all"
      ? { tab: raw.tab }
      : {}),
    ...(typeof raw.kind === "string" ? { kind: raw.kind.slice(0, 100) } : {}),
    ...(raw.definitions === true || raw.definitions === "true" ? { definitions: true } : {}),
    file: routeParam(raw.file),
  }),
  component: WorkflowsPage,
});
