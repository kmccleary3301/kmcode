import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

export const EMBED_ORIGINS_MAX_COUNT = 8;

// Plain names and IPv4 only: a CSP source cannot hold an IPv6 literal, and `new URL` lets `*` and `;` through.
const HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)*$/;
const LOOPBACK_HOST = /^(localhost|127(\.\d+){3})$/;

/** An exact `https://host[:port]`, or `http://` on a loopback host, written as browsers send it. */
export function isEmbedOrigin(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return (
      url.origin === value &&
      HOST.test(url.hostname) &&
      (url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK_HOST.test(url.hostname)))
    );
  } catch {
    return false;
  }
}

/** What a save accepts. One bad address refuses the whole save. */
export const EmbedOrigins = Schema.Array(
  Schema.String.check(
    Schema.makeFilter(
      (value) =>
        isEmbedOrigin(value) ||
        "Use an exact address such as https://aperture.example.com, with no path or wildcard. http:// works only for localhost and 127.0.0.1.",
    ),
  ),
).check(
  Schema.makeFilter(
    (origins) =>
      origins.length <= EMBED_ORIGINS_MAX_COUNT ||
      `At most ${EMBED_ORIGINS_MAX_COUNT} addresses may show KM Code.`,
  ),
);

/** What a load accepts. Bad entries drop alone, so a hand edit cannot reset settings or reach a header. */
export const StoredEmbedOrigins = Schema.Array(Schema.Unknown).pipe(
  Schema.decodeTo(
    Schema.Array(Schema.String),
    SchemaTransformation.transform<ReadonlyArray<string>, ReadonlyArray<unknown>>({
      decode: (values) => values.filter(isEmbedOrigin).slice(0, EMBED_ORIGINS_MAX_COUNT),
      encode: (values) => values,
    }),
  ),
);
