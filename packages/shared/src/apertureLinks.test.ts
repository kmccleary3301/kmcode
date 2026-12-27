import { describe, expect, it } from "vite-plus/test";

import { apertureObjectHref, apertureRunPath, parseApertureObjectHref } from "./apertureLinks.ts";
import { parseThreadLinkHref } from "./threadLinks.ts";

const WEB = "https://aperture.example.com";

describe("parseApertureObjectHref", () => {
  it.each([
    ["/research/llm", "/research/llm"],
    ["/research/llm/", "/research/llm"],
    ["/research/llm/runs/7hjxw8ew?tab=logs#step-3", "/research/llm/runs/7hjxw8ew"],
    ["/research/llm/sweeps/s1", "/research/llm/sweeps/s1"],
    ["/research/llm/machines/gpu-1", "/research/llm/machines/gpu-1"],
    ["/research/llm/jobs/west/4312", "/research/llm/jobs/west/4312"],
    ["/research/my project/runs/é(1)", "/research/my%20project/runs/%C3%A9%281%29"],
    ["/research/llm/runs/a%20b%2Fc", "/research/llm/runs/a%20b%2Fc"],
    ["/shell/projects/llm/runs/x?source=research&q=loss", "/research/llm/runs/x"],
    ["/shell/projects/llm?source=research", "/research/llm"],
  ])("reads %s", (address, path) => {
    expect(parseApertureObjectHref(WEB + address, WEB)).toBe(path);
  });

  it.each([
    "/",
    "/research",
    "/research//runs/x",
    "/research/llm/runs",
    "/research/llm/runs/x/logs",
    "/research/llm/files/x",
    "/shell/projects/llm/runs/x",
    "/shell/projects/llm/runs/x?source=..",
    "/shell/rl/llm?source=research",
    "/research/llm/jobs/4312",
    "/research/llm/runs/%",
    "/research/llm/runs/%00",
    "/research/llm/runs/..",
    "/research/llm/runs/%2E%2e",
    "/research/llm/runs/..%2F..%2Fsecret",
    "/research/llm/runs/a%5C..",
    "/research/llm/x/../runs/y",
    "/research/llm/runs\\..\\x",
    "/research/./runs/x",
    "/assets/index.js",
    "/API/v1",
    "/%61pi/v1/runs/x",
    "/_next/static",
    `/research/llm/runs/${"x".repeat(1024)}`,
  ])("refuses %s", (address) => {
    expect(parseApertureObjectHref(WEB + address, WEB)).toBeNull();
  });

  it("accepts only the configured origin and base path", () => {
    const run = "/research/llm/runs/x";
    expect(parseApertureObjectHref(`${WEB}/lab${run}`, `${WEB}/lab/`)).toBe(run);
    expect(parseApertureObjectHref(`${WEB}${run}`, `${WEB}/lab`)).toBeNull();
    expect(parseApertureObjectHref(`${WEB}/labs${run}`, `${WEB}/lab`)).toBeNull();
    expect(parseApertureObjectHref(`${WEB}/lab/..${run}`, `${WEB}/lab`)).toBeNull();
    for (const origin of [
      "http://aperture.example.com",
      "https://aperture.example.com:8443",
      "https://aperture.example.com.evil.test",
      "https://user@aperture.example.com",
    ]) {
      expect(parseApertureObjectHref(origin + run, WEB)).toBeNull();
    }
    expect(parseApertureObjectHref(WEB + run, "")).toBeNull();
    expect(parseApertureObjectHref(run, WEB)).toBeNull();
  });

  it("leaves thread links to the thread parser", () => {
    for (const href of [
      "t3-thread://v2/env-1/thread-1",
      "https://app.t3.codes/threads/env-1/thread-1",
    ]) {
      expect(parseThreadLinkHref(href)).not.toBeNull();
      expect(parseApertureObjectHref(href, WEB)).toBeNull();
    }
  });

  it("reads back the addresses it writes", () => {
    const path = apertureRunPath("research", "my (new) project", "a/b");
    const href = apertureObjectHref(path, `${WEB}/lab/`);
    expect(href).toBe(`${WEB}/lab/research/my%20%28new%29%20project/runs/a%2Fb`);
    expect(parseApertureObjectHref(href ?? "", `${WEB}/lab`)).toBe(path);
  });
});
