import { expect, it } from "@effect/vitest";
import { NodeHttpServer } from "@effect/platform-node";
import * as Base64 from "effect/encoding/Base64";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { McpProtocol, McpServer } from "effect/ai";
import { HttpBody, HttpClient, HttpClientResponse, HttpRouter } from "effect/http";

const eventName = "milestones";
const callbackUrl = "http://callback.test/events";
const decodeJsonText = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));

const PollResponse = Schema.Struct({
  result: Schema.Struct({
    events: Schema.Array(
      Schema.Struct({
        eventId: Schema.String,
        name: Schema.String,
        timestamp: Schema.String,
        data: Schema.Struct({ value: Schema.String }),
      }),
    ),
  }),
});

it.effect("registers MCP events for polling and webhook delivery", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const webhookDelivered = yield* Deferred.make<void>();
      const webhookBodies: Array<string> = [];
      const webhookHttpClient = HttpClient.make((request) =>
        Effect.gen(function* () {
          const body =
            request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "";
          const parsed = decodeJsonText(body);
          if (
            typeof parsed === "object" &&
            parsed !== null &&
            "type" in parsed &&
            parsed.type === "verification" &&
            "challenge" in parsed &&
            typeof parsed.challenge === "string"
          ) {
            return HttpClientResponse.fromWeb(
              request,
              new Response(JSON.stringify({ challenge: parsed.challenge }), {
                status: 200,
                headers: { "content-type": "application/json" },
              }),
            );
          }
          webhookBodies.push(body);
          yield* Deferred.succeed(webhookDelivered, undefined);
          return HttpClientResponse.fromWeb(request, new Response(null, { status: 202 }));
        }),
      );
      const callbackGuard = Layer.succeed(McpServer.CallbackGuard, {
        check: (url: URL) =>
          url.hostname === "callback.test"
            ? Effect.void
            : Effect.fail(
                new McpServer.CallbackRejected({ message: "Unexpected test callback host" }),
              ),
        allowsPlaintext: (url: URL) => url.hostname === "callback.test",
      });
      const webhooks = McpServer.layerEventWebhooks({
        principal: Effect.succeed("mcp-events-test"),
      }).pipe(
        Layer.provide(
          Layer.mergeAll(Layer.succeed(HttpClient.HttpClient, webhookHttpClient), callbackGuard),
        ),
      );
      const registration = Layer.effectDiscard(
        McpServer.registerEvent({
          name: eventName,
          parameters: Schema.Struct({}),
          payload: Schema.Struct({ value: Schema.String }),
          poll: (_args, request) =>
            Effect.succeed({
              events: [
                {
                  eventId: "poll-event",
                  timestamp: "2026-01-01T00:00:00.000Z",
                  data: { value: "polled" },
                },
              ],
              cursor: request.cursor,
            }),
          stream: (_args, request) =>
            Effect.succeed({
              cursor: request.cursor,
              items: Stream.make({
                _tag: "Event" as const,
                cursor: "webhook-cursor",
                eventId: "webhook-event",
                timestamp: "2026-01-01T00:00:01.000Z",
                data: { value: "delivered" },
              }),
            }),
        }),
      ).pipe(
        Layer.provideMerge(webhooks),
        Layer.provideMerge(
          McpServer.layerHttp({
            name: "MCP Events test",
            version: "1.0.0",
            path: "/mcp",
            protocols: [McpProtocol.v2026_07_28],
          }),
        ),
      );
      yield* HttpRouter.serve(registration, {
        disableListenLog: true,
        disableLogger: true,
      }).pipe(Layer.build);
      const httpClient = yield* HttpClient.HttpClient;
      const requestMetadata = {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientCapabilities": {},
        "io.modelcontextprotocol/clientInfo": { name: "mcp-events-test", version: "1.0.0" },
      };
      const post = (method: "events/poll" | "events/subscribe", id: number, params: object) =>
        httpClient.post("/mcp", {
          headers: {
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": "2026-07-28",
            "mcp-method": method,
            "mcp-name": eventName,
          },
          body: HttpBody.text(
            JSON.stringify({
              jsonrpc: "2.0",
              id,
              method,
              params: { ...params, _meta: requestMetadata },
            }),
            "application/json",
          ),
        });

      const pollResponse = yield* post("events/poll", 1, {
        name: eventName,
        arguments: {},
        cursor: null,
      });
      expect(pollResponse.status).toBe(200);
      const pollResult = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(PollResponse))(
        yield* pollResponse.text,
      );
      expect(pollResult.result.events[0]?.data.value).toBe("polled");

      const subscribeResponse = yield* post("events/subscribe", 2, {
        name: eventName,
        arguments: {},
        cursor: null,
        delivery: {
          url: callbackUrl,
          secret: `whsec_${Base64.encode(new Uint8Array(32).fill(1))}`,
        },
      });
      expect(subscribeResponse.status).toBe(200);
      yield* Deferred.await(webhookDelivered);
      const webhookResult = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(
          Schema.Struct({
            eventId: Schema.String,
            name: Schema.String,
            data: Schema.Struct({ value: Schema.String }),
          }),
        ),
      )(webhookBodies[0] ?? "");
      expect(webhookResult.name).toBe(eventName);
      expect(webhookResult.data.value).toBe("delivered");
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);
