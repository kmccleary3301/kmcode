import type { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { selectPreviewRuntime } from "./previewRuntime";

const PRIMARY_ENV = "env-primary" as EnvironmentId;
const REMOTE_ENV = "env-remote" as EnvironmentId;

describe("selectPreviewRuntime", () => {
  it("returns undefined when the environment does not support server browser", () => {
    expect(
      selectPreviewRuntime({
        isDesktopApp: true,
        environmentId: PRIMARY_ENV,
        primaryEnvironmentId: PRIMARY_ENV,
        supportsServerBrowser: false,
        url: "https://example.com",
      }),
    ).toBeUndefined();
  });

  it("uses server runtime on non-Electron web clients whenever supported", () => {
    expect(
      selectPreviewRuntime({
        isDesktopApp: false,
        environmentId: REMOTE_ENV,
        primaryEnvironmentId: PRIMARY_ENV,
        supportsServerBrowser: true,
        url: "https://preview.example.com/dashboard/",
      }),
    ).toBe("server");
  });

  it("keeps server runtime on Electron's primary environment so it renders natively via the desktop channel", () => {
    expect(
      selectPreviewRuntime({
        isDesktopApp: true,
        environmentId: PRIMARY_ENV,
        primaryEnvironmentId: PRIMARY_ENV,
        supportsServerBrowser: true,
        url: "https://example.com/docs",
      }),
    ).toBe("server");
  });

  it("uses Electron's native webview for non-loopback URLs and blank tabs on remote environments", () => {
    expect(
      selectPreviewRuntime({
        isDesktopApp: true,
        environmentId: REMOTE_ENV,
        primaryEnvironmentId: PRIMARY_ENV,
        supportsServerBrowser: true,
        url: "https://preview.example.com/experiment/",
      }),
    ).toBeUndefined();

    expect(
      selectPreviewRuntime({
        isDesktopApp: true,
        environmentId: REMOTE_ENV,
        primaryEnvironmentId: null,
        supportsServerBrowser: true,
        url: "github.com/org/repo",
      }),
    ).toBeUndefined();

    expect(
      selectPreviewRuntime({
        isDesktopApp: true,
        environmentId: REMOTE_ENV,
        primaryEnvironmentId: PRIMARY_ENV,
        supportsServerBrowser: true,
      }),
    ).toBeUndefined();
  });

  it.each([
    "http://localhost:3000",
    "http://127.0.0.1:5173/app",
    "http://127.0.0.2:8080/",
    "http://[::1]:4000",
    "http://app.localhost:3000",
    "http://localhost.:3000",
    "http://app.localhost.:3000",
    "localhost:3000",
  ])("keeps server runtime for remote loopback URL %s", (url) => {
    expect(
      selectPreviewRuntime({
        isDesktopApp: true,
        environmentId: REMOTE_ENV,
        primaryEnvironmentId: PRIMARY_ENV,
        supportsServerBrowser: true,
        url,
      }),
    ).toBe("server");
  });
});
