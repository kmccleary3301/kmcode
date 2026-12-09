import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Headers from "effect/http/Headers";
import * as Tracer from "effect/Tracer";

const REDACTED_QUERY_PARAMETER =
  /(^|[?&])(wsTicket|dpop|token|pairingUrl|code|state|challenge|access_token|api_key|apikey|key|X-Goog-Credential)=[^&#]*/g;

const ALL_QUERY_VALUES = /(^|[?&])([^=&#?]+)=[^&#]*/g;

const redactUrlValue = (value: string) => value.replace(REDACTED_QUERY_PARAMETER, "$1$2=REDACTED");

/**
 * `url` with its userinfo and every query value redacted, for a URL an operator configured,
 * whose credentials can sit under any parameter name.
 */
export const redactConfiguredUrl = (url: string): string => {
  try {
    const parsed = new URL(url);
    let userinfoRedacted = false;
    if (parsed.username !== "" || parsed.password !== "") {
      if (parsed.username !== "") {
        parsed.username = "REDACTED";
      }
      if (parsed.password !== "") {
        parsed.password = "REDACTED";
      }
      userinfoRedacted = true;
    }
    if (parsed.search.length > 0) {
      const redactedSearch = parsed.search.replace(ALL_QUERY_VALUES, "$1$2=REDACTED");
      const base = parsed.href;
      const searchIndex = base.indexOf(parsed.search);
      if (searchIndex >= 0) {
        return `${base.slice(0, searchIndex)}${redactedSearch}${base.slice(searchIndex + parsed.search.length)}`;
      }
    }
    return userinfoRedacted ? parsed.href : url;
  } catch {
    return url
      .replace(/([a-z][a-z0-9+.-]*:\/\/)([^/@?#]+)@/i, "$1REDACTED@")
      .replace(ALL_QUERY_VALUES, "$1$2=REDACTED");
  }
};

const makeRedactingTracer = (
  tracer: Tracer.Tracer,
  redactFull: (value: string) => string,
  redactQuery: (value: string) => string,
) =>
  Tracer.make({
    span(options) {
      const span = tracer.span(options);
      return new Proxy(span, {
        get(target, property) {
          if (property === "attribute") {
            return (key: string, value: unknown) =>
              target.attribute(
                key,
                typeof value === "string"
                  ? key === "url.full"
                    ? redactFull(value)
                    : key === "url.query"
                      ? redactQuery(value)
                      : value
                  : value,
              );
          }
          return Reflect.get(target, property, target);
        },
      });
    },
  });

const redactingTracer = (tracer: Tracer.Tracer) =>
  makeRedactingTracer(tracer, redactUrlValue, redactUrlValue);

const redactingEveryParamTracer = (tracer: Tracer.Tracer) =>
  makeRedactingTracer(
    tracer,
    redactConfiguredUrl,
    (query) => query.replace(ALL_QUERY_VALUES, "$1$2=REDACTED"),
  );

/** Redacts every query value in the URLs of HTTP requests and spans `effect` makes. */
export const redactingEveryUrlParam = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.updateService(effect, Tracer.Tracer, redactingEveryParamTracer);

export const layer = Layer.mergeAll(
  Layer.effect(
    Headers.CurrentRedactedNames,
    // `expo-session` carries the `eas login` session secret on Expo API requests.
    Effect.map(Headers.CurrentRedactedNames, (names) => [...names, "dpop", "expo-session"]),
  ),
  // This Effect version exposes redacted-name configuration for headers only.
  Layer.effect(Tracer.Tracer, Effect.map(Tracer.Tracer, redactingTracer)),
);
