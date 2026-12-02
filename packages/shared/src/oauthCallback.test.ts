import { describe, expect, it } from "vite-plus/test";

import { oauthCallbackUrl, pastedUrl } from "./oauthCallback.ts";

const redirectUri = "http://127.0.0.1:1455/auth/callback";
const state = "current-sign-in-state";

describe("OAuth callback addresses", () => {
  it("restores a browser-hidden HTTP scheme and accepts this sign-in's code", () => {
    const callback = oauthCallbackUrl(
      "127.0.0.1:1455/auth/callback?state=current-sign-in-state&code=approved",
      redirectUri,
      state,
    );

    expect(callback.toString()).toBe(
      "http://127.0.0.1:1455/auth/callback?state=current-sign-in-state&code=approved",
    );
  });

  it("accepts a provider error callback for the matching state", () => {
    const callback = oauthCallbackUrl(
      "http://127.0.0.1:1455/auth/callback?state=current-sign-in-state&error=access_denied",
      redirectUri,
      state,
    );

    expect(callback.searchParams.get("error")).toBe("access_denied");
  });

  it("rejects callbacks from another address or sign-in and ambiguous parameters", () => {
    for (const value of [
      "http://127.0.0.1:1456/auth/callback?state=current-sign-in-state&code=approved",
      "http://127.0.0.1:1455/auth/callback?state=old-state&code=approved",
      "http://127.0.0.1:1455/auth/callback?state=current-sign-in-state&code=one&code=two",
      "http://user@127.0.0.1:1455/auth/callback?state=current-sign-in-state&code=approved",
      "http://127.0.0.1:1455/auth/callback?state=current-sign-in-state&code=approved#fragment",
    ]) {
      expect(() => oauthCallbackUrl(value, redirectUri, state)).toThrow();
    }
  });

  it("requires one code or one error and trims pasted browser addresses", () => {
    expect(() =>
      oauthCallbackUrl(
        " 127.0.0.1:1455/auth/callback?state=current-sign-in-state",
        redirectUri,
        state,
      ),
    ).toThrow();
    expect(pastedUrl(" 127.0.0.1:1455/callback ").toString()).toBe(
      "http://127.0.0.1:1455/callback",
    );
  });
});
