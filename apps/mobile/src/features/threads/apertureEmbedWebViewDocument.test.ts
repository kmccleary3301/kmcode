import { describe, expect, it } from "vite-plus/test";
import type { ApertureEmbedHostMessage } from "@t3tools/shared/apertureEmbed";

import {
  APERTURE_EMBED_WEBVIEW_BASE_URL,
  apertureEmbedNavigationAllowed,
  apertureEmbedRuntimeOrigin,
  readApertureEmbedFrameMessage,
  serializeApertureEmbedHostMessage,
} from "./apertureEmbedWebViewDocument";

const CHANNEL = "d6b30e4d-d9bd-4638-a180-3b43aa0cc49d";

const readyMessage = {
  v: 1,
  type: "embed/ready",
  protocol: 1,
  runtimeVersion: "1.0.0",
} as const;

describe("Aperture WebView transport", () => {
  it("accepts only valid frame messages wrapped for this WebView", () => {
    const wrapped = JSON.stringify({ channel: CHANNEL, message: readyMessage });

    expect(readApertureEmbedFrameMessage(wrapped, CHANNEL)).toEqual(readyMessage);
    expect(
      readApertureEmbedFrameMessage(
        JSON.stringify({
          channel: CHANNEL,
          message: { v: 1, type: "embed/ready", protocol: 2, runtimeVersion: "2.0.0" },
        }),
        CHANNEL,
      ),
    ).toEqual({ type: "embed/ready", v: 1, protocol: 2 });
    expect(
      readApertureEmbedFrameMessage(
        JSON.stringify({ channel: "another-webview", message: readyMessage }),
        CHANNEL,
      ),
    ).toBeNull();
    expect(
      readApertureEmbedFrameMessage(
        JSON.stringify({ channel: CHANNEL, message: { type: "embed/fetch" } }),
        CHANNEL,
      ),
    ).toBeNull();
  });

  it("preserves exact binary chunk bytes across the string-only native bridge", () => {
    const message: ApertureEmbedHostMessage = {
      v: 1,
      type: "embed/fetch-chunk",
      id: "response-1",
      bytes: new Uint8Array([0, 1, 2, 255]).buffer,
    };

    expect(JSON.parse(serializeApertureEmbedHostMessage(CHANNEL, message))).toEqual({
      channel: CHANNEL,
      message: { v: 1, type: "embed/fetch-chunk", id: "response-1" },
      bytesBase64: "AAEC/w==",
    });
  });

  it("limits WebView navigations to its wrapper and exact signed runtime URL", () => {
    const runtimeUrl = "https://env.example/api/assets/aperture.js?signature=secret";

    expect(apertureEmbedRuntimeOrigin(runtimeUrl)).toBe("https://env.example");
    expect(apertureEmbedRuntimeOrigin("javascript:alert(1)")).toBeNull();
    expect(apertureEmbedRuntimeOrigin("https://user:pass@env.example/runtime")).toBeNull();
    expect(apertureEmbedNavigationAllowed(runtimeUrl, false, runtimeUrl)).toBe(true);
    expect(apertureEmbedNavigationAllowed(runtimeUrl, undefined, runtimeUrl)).toBe(true);
    expect(apertureEmbedNavigationAllowed(`${runtimeUrl}#view`, false, runtimeUrl)).toBe(true);
    expect(
      apertureEmbedNavigationAllowed(
        "https://env.example/other?signature=secret",
        false,
        runtimeUrl,
      ),
    ).toBe(false);
    expect(apertureEmbedNavigationAllowed(runtimeUrl, true, runtimeUrl)).toBe(false);
    expect(
      apertureEmbedNavigationAllowed(APERTURE_EMBED_WEBVIEW_BASE_URL, undefined, runtimeUrl),
    ).toBe(true);
    expect(apertureEmbedNavigationAllowed(APERTURE_EMBED_WEBVIEW_BASE_URL, true, runtimeUrl)).toBe(
      true,
    );
  });
});
