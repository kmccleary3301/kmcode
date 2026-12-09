import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Tracer from "effect/Tracer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as HttpObservability from "./httpObservability.ts";

describe("HttpObservability.layer", () => {
  it.effect("redacts credential query parameters on HTTP client spans", () => {
    const spans: Array<Tracer.NativeSpan> = [];
    const tracer = Tracer.make({
      span: (options) => {
        const span = new Tracer.NativeSpan(options);
        spans.push(span);
        return span;
      },
    });
    const client = HttpClient.make((request) =>
      Effect.succeed(HttpClientResponse.fromWeb(request, new Response("ok"))),
    );
    const layer = HttpObservability.layer.pipe(Layer.provide(Layer.succeed(Tracer.Tracer, tracer)));
    return Effect.gen(function* () {
      yield* client.get("https://example.com/ws?wsTicket=secret&clientOs=linux&dpop=proof");
      const span = spans.find((candidate) => candidate.kind === "client")!;
      expect(span.attributes.get("url.full")).toBe(
        "https://example.com/ws?wsTicket=REDACTED&clientOs=linux&dpop=REDACTED",
      );
      expect(span.attributes.get("url.query")).toBe(
        "wsTicket=REDACTED&clientOs=linux&dpop=REDACTED",
      );
    }).pipe(Effect.provide(layer));
  });

  it("redacts the userinfo and every query value of a configured URL", () => {
    expect(
      HttpObservability.redactConfiguredUrl(
        "https://user:pass@collector.example/v1/traces?tenant=a&auth=secret#x",
      ),
    ).toBe("https://REDACTED:REDACTED@collector.example/v1/traces?tenant=REDACTED&auth=REDACTED#x");
    expect(HttpObservability.redactConfiguredUrl("http://localhost:4318/v1/traces")).toBe(
      "http://localhost:4318/v1/traces",
    );
  });

  it.effect("redacts every query parameter inside redactingEveryUrlParam", () => {
    const spans: Array<Tracer.NativeSpan> = [];
    const tracer = Tracer.make({
      span: (options) => {
        const span = new Tracer.NativeSpan(options);
        spans.push(span);
        return span;
      },
    });
    const client = HttpClient.make((request) =>
      Effect.succeed(HttpClientResponse.fromWeb(request, new Response("ok"))),
    );
    const layer = HttpObservability.layer.pipe(Layer.provide(Layer.succeed(Tracer.Tracer, tracer)));
    return Effect.gen(function* () {
      yield* client
        .post("https://collector.example/v1/traces?auth=secret&sig=123")
        .pipe(HttpObservability.redactingEveryUrlParam);
      const span = spans.find((candidate) => candidate.kind === "client")!;
      expect(span.attributes.get("url.full")).toBe(
        "https://collector.example/v1/traces?auth=REDACTED&sig=REDACTED",
      );
      expect(span.attributes.get("url.query")).toBe("auth=REDACTED&sig=REDACTED");
    }).pipe(Effect.provide(layer));
  });
});
