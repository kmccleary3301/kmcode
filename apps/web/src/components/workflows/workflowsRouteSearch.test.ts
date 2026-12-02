import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { describe, expect, it } from "vite-plus/test";

import { routeParam, Route as WorkflowsRoute } from "../../routes/_chat.workflows";

function matchedSearch(url: string) {
  const root = createRootRoute();
  const chat = createRoute({ getParentRoute: () => root, id: "_chat" });
  const workflows = createRoute({
    getParentRoute: () => chat,
    path: "workflows",
    validateSearch: WorkflowsRoute.options.validateSearch,
  });
  const router = createRouter({
    routeTree: root.addChildren([chat.addChildren([workflows])]),
    history: createMemoryHistory({ initialEntries: [url] }),
  });
  return router.matchRoutes(router.latestLocation).at(-1)?.search;
}

describe("workflows route search", () => {
  it("cuts long env, run, and file parameters before a split emoji", () => {
    const env = "a".repeat(199);
    const run = "b".repeat(199);
    const file = "c".repeat(199);
    const search = matchedSearch(
      `/workflows?${new URLSearchParams({
        env: `${env}😀`,
        run: `${run}🐛`,
        file: `${file}🚀`,
      })}`,
    );

    expect(search).toMatchObject({ env, run, file });
  });

  it("drops blank and non-string env, run, and file parameters", () => {
    expect(routeParam(123)).toBeUndefined();
    expect(routeParam(456)).toBeUndefined();
    expect(routeParam(789)).toBeUndefined();

    const blank = matchedSearch("/workflows?env=%20&run=%20&file=%20");
    expect(blank?.env).toBeUndefined();
    expect(blank?.run).toBeUndefined();
    expect(blank?.file).toBeUndefined();

    const blankUntilTheLimit = `${"%20".repeat(200)}x`;
    const search = matchedSearch(`/workflows?env=${blankUntilTheLimit}&run=${blankUntilTheLimit}`);
    expect(search?.env).toBeUndefined();
    expect(search?.run).toBeUndefined();
  });
});
