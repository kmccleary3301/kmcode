import { type ProductProfile, rebrandUpstreamProductText } from "@t3tools/contracts";

// Source text of a `msg(...)` or msg`...` call. Desktop GT hashes it at runtime to find the
// translation, so it keeps upstream's text there and `m()` renames the resolved string instead.
const MESSAGE_SOURCE =
  /\bmsg\s*(?:\(\s*(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)|`(?:[^`\\]|\\.)*`)/gsu;

const PRODUCT_SOURCE =
  /[\\/](?:apps[\\/](?:web|desktop)|packages[\\/](?:client-runtime|contracts|shared))[\\/]src[\\/]/u;

export interface ProductBrandingTransformOptions {
  readonly profile: ProductProfile;
  // True where GT hashes message text at runtime (desktop); the web compiler hashes at build time.
  readonly keepMessageSources: boolean;
}

/**
 * A bundler `transform` hook that renames upstream's product in app source. "KM Code" and
 * "T3 Code" are the same length, so no column moves and the incoming sourcemap stays valid.
 */
export function productBrandingTransform(options: ProductBrandingTransformOptions) {
  const rebrand = (text: string) => rebrandUpstreamProductText(text, options.profile);
  return (code: string, id: string): { readonly code: string; readonly map: null } | null => {
    if (
      options.profile === "upstream" ||
      id.includes("node_modules") ||
      !PRODUCT_SOURCE.test(id) ||
      !code.includes("T3 Code")
    ) {
      return null;
    }
    if (!options.keepMessageSources) return { code: rebrand(code), map: null };
    let branded = "";
    let cursor = 0;
    for (const match of code.matchAll(MESSAGE_SOURCE)) {
      branded += rebrand(code.slice(cursor, match.index)) + match[0];
      cursor = match.index + match[0].length;
    }
    return { code: branded + rebrand(code.slice(cursor)), map: null };
  };
}
