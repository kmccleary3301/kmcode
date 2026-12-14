import type { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { selectPreviewRuntime } from "./previewRuntime";

const PRIMARY_ENV = "env-primary" as EnvironmentId;
const REMOTE_ENV = "env-remote" as EnvironmentId;

const desktopRemote = {
  supportsServerBrowser: true,
  supportsNativePreview: true,
  desktopLoadsLoopback: false,
  environmentId: REMOTE_ENV,
  primaryEnvironmentId: PRIMARY_ENV,
} as const;

describe("selectPreviewRuntime", () => {
  it("keeps web and primary desktop previews on the server browser", () => {
    expect(
      selectPreviewRuntime({
        ...desktopRemote,
        supportsNativePreview: false,
        url: "https://preview.example.com",
      }),
    ).toBe("server");
    expect(
      selectPreviewRuntime({
        ...desktopRemote,
        environmentId: PRIMARY_ENV,
        url: "https://example.com",
      }),
    ).toBe("server");
  });

  it("routes remote desktop tabs natively unless they need the remote host's loopback", () => {
    expect(selectPreviewRuntime({ ...desktopRemote })).toBeUndefined();
    expect(
      selectPreviewRuntime({ ...desktopRemote, url: "https://preview.example.com/dashboard" }),
    ).toBeUndefined();
    expect(selectPreviewRuntime({ ...desktopRemote, url: "http://localhost:3000" })).toBe("server");
  });

  it("uses a desktop loopback tunnel for remote loopback tabs when available", () => {
    expect(
      selectPreviewRuntime({
        ...desktopRemote,
        desktopLoadsLoopback: true,
        url: "http://localhost:5173/app",
      }),
    ).toBeUndefined();
  });

  it.each([
    "http://127.0.0.2:8080/",
    "http://[::1]:4000",
    "http://app.localhost:3000",
    "localhost:3000",
  ])("recognizes remote loopback URL %s", (url) => {
    expect(selectPreviewRuntime({ ...desktopRemote, url })).toBe("server");
  });

  it("does not select server runtime when the environment cannot host a browser", () => {
    expect(
      selectPreviewRuntime({
        ...desktopRemote,
        supportsServerBrowser: false,
        url: "http://localhost:3000",
      }),
    ).toBeUndefined();
  });
});
