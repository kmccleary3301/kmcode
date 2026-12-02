import { EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { useFileDownload } from "./useFileDownload";

const state = vi.hoisted(() => ({
  canRead: true,
  createUrl: vi.fn(async () => ({
    _tag: "Success",
    value: { relativeUrl: "/api/assets/t/a.zip" },
  })),
  download: vi.fn(async () => {}),
}));

vi.mock("~/state/session", async (importOriginal) => {
  const actual = await importOriginal<object>();
  return {
    ...actual,
    useEnvironmentScope: () => state.canRead,
    readPreparedConnection: () => ({ httpBaseUrl: "https://host.example/" }),
  };
});
vi.mock("~/state/use-atom-query-runner", () => ({
  useAtomQueryRunner: () => state.createUrl,
}));
vi.mock("../media/mediaContent", () => ({ downloadMedia: state.download }));

const environmentId = EnvironmentId.make("env");

it("downloads the host file through an attachment asset URL only with file access", async () => {
  useFileDownload(environmentId)?.("/repo", Promise.resolve("/repo/dist/a.zip"));
  await vi.waitFor(() => {
    expect(state.download).toHaveBeenCalledWith("https://host.example/api/assets/t/a.zip", "a.zip");
  });
  expect(state.createUrl).toHaveBeenCalledWith({
    environmentId,
    input: {
      resource: {
        _tag: "draft-workspace-file",
        cwd: "/repo",
        path: "/repo/dist/a.zip",
      },
    },
  });
  state.canRead = false;
  expect(useFileDownload(environmentId)).toBeNull();
});
