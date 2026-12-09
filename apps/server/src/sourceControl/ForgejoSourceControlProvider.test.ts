import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { ChildProcessSpawner } from "effect/process";

import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as ForgejoCli from "./ForgejoCli.ts";
import * as ForgejoSourceControlProvider from "./ForgejoSourceControlProvider.ts";
import { ForgejoPullRequestSchema, toForgejoChangeRequest } from "./forgejoPullRequests.ts";

const decodeForgejoPullRequest = Schema.decodeUnknownEffect(ForgejoPullRequestSchema);

function processOutput(stdout: string): VcsProcess.VcsProcessOutput {
  return {
    exitCode: ChildProcessSpawner.ExitCode(0),
    stdout,
    stderr: "",
    stdoutTruncated: false,
    stderrTruncated: false,
  };
}

it.effect("treats a deleted fork as cross-repository", () =>
  Effect.gen(function* () {
    const changeRequest = toForgejoChangeRequest(
      yield* decodeForgejoPullRequest({
        number: 42,
        title: "PR from deleted fork",
        html_url: "https://forgejo.example/maria/project/pulls/42",
        state: "closed",
        merged: true,
        base: {
          ref: "main",
          sha: "base",
          repo: { full_name: "maria/project", owner: { login: "maria" } },
        },
        head: { ref: "refs/pull/42/head", sha: "head", repo: null },
      }),
    );

    expect(changeRequest).toMatchObject({
      headRefName: "refs/pull/42/head",
      isCrossRepository: true,
      headRepositoryNameWithOwner: null,
      headRepositoryOwnerLogin: null,
    });
  }),
);

it.effect("treats same repository with different letter case as same-repository", () =>
  Effect.gen(function* () {
    const changeRequest = toForgejoChangeRequest(
      yield* decodeForgejoPullRequest({
        number: 43,
        title: "PR with different repo casing",
        html_url: "https://forgejo.example/maria/project/pulls/43",
        state: "open",
        merged: false,
        base: {
          ref: "main",
          sha: "base",
          repo: { full_name: "Maria/Project", owner: { login: "Maria" } },
        },
        head: {
          ref: "feature",
          sha: "head",
          repo: { full_name: "maria/project", owner: { login: "maria" } },
        },
      }),
    );

    expect(changeRequest.isCrossRepository).toBe(false);
  }),
);

it.effect("matches fork pull requests regardless of repository or owner letter case", () =>
  Effect.gen(function* () {
    const provider = yield* ForgejoSourceControlProvider.make.pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.mock(ForgejoCli.ForgejoCli)({
            resolveRepository: () =>
              Effect.succeed({
                command: "fj" as const,
                login: "forgejo.example",
                repository: "maria/project",
                baseUrl: "https://forgejo.example",
              }),
            api: (input) =>
              Effect.succeed(
                processOutput(
                  input.path.includes("page=1")
                    ? JSON.stringify([
                        {
                          number: 12,
                          title: "Fork PR",
                          html_url: "https://forgejo.example/maria/project/pulls/12",
                          state: "open",
                          merged: false,
                          base: {
                            ref: "main",
                            sha: "base",
                            repo: { full_name: "maria/project", owner: { login: "maria" } },
                          },
                          head: {
                            ref: "feature",
                            sha: "head",
                            repo: { full_name: "Alice/Renamed", owner: { login: "Alice" } },
                          },
                        },
                      ])
                    : "[]",
                ),
              ),
          }),
          Layer.mock(VcsProcess.VcsProcess)({}),
          FileSystem.layerNoop({}),
        ),
      ),
    );

    const pulls = yield* provider.listChangeRequests({
      cwd: "/repo",
      headSelector: "alice:feature",
      source: { refName: "feature", owner: "alice", repository: "alice/renamed" },
      state: "open",
    });

    expect(pulls.map((pr) => pr.number)).toEqual([12]);
  }),
);
