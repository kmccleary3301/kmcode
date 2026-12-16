import { msg } from "gt-react";

import { m } from "./i18n/messages";

export interface AppearanceFontLoadRequest {
  readonly family: string;
  readonly style?: "normal" | "italic" | "oblique";
  readonly weight?: number;
}

export interface AppearanceFontSet {
  readonly load: (font: string) => Promise<ReadonlyArray<FontFace>>;
}

export interface AppearanceFontLoadDiagnostic {
  readonly family: string;
  readonly code: "font-load-failed" | "font-load-timeout";
  readonly message: string;
  readonly recovery: string;
}

export interface AppearanceFontLoadResult {
  readonly loaded: readonly string[];
  readonly diagnostics: readonly AppearanceFontLoadDiagnostic[];
}

export interface AppearanceFontLoadOptions {
  readonly fontSet?: AppearanceFontSet;
  readonly timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 3_000;
const MAX_CACHE_ENTRIES = 64;
const TIMEOUT = Symbol("appearanceFontLoadTimeout");
let diagnostics: ReadonlyArray<AppearanceFontLoadDiagnostic> = [];
const listeners = new Set<() => void>();

function descriptor(request: AppearanceFontLoadRequest): string {
  const style =
    request.style === undefined || request.style === "normal" ? "" : `${request.style} `;
  const weight = request.weight === undefined ? "400" : String(request.weight);
  return `${style}${weight} 16px ${JSON.stringify(request.family)}`;
}

export function getAppearanceFontLoadDiagnostics(): ReadonlyArray<AppearanceFontLoadDiagnostic> {
  return diagnostics;
}

export function subscribeAppearanceFontLoadDiagnostics(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function setAppearanceFontLoadDiagnostics(
  next: ReadonlyArray<AppearanceFontLoadDiagnostic>,
): void {
  diagnostics = Object.freeze(next.map((diagnostic) => Object.freeze({ ...diagnostic })));
  for (const listener of listeners) listener();
}

export async function loadAppearanceFonts(
  requests: ReadonlyArray<AppearanceFontLoadRequest>,
  options: AppearanceFontLoadOptions = {},
): Promise<AppearanceFontLoadResult> {
  const fontSet = options.fontSet ?? (typeof document === "undefined" ? undefined : document.fonts);
  if (fontSet === undefined) return { loaded: [], diagnostics: [] };
  const timeoutMs =
    options.timeoutMs === undefined || !Number.isFinite(options.timeoutMs)
      ? DEFAULT_TIMEOUT_MS
      : Math.max(0, Math.min(DEFAULT_TIMEOUT_MS, options.timeoutMs));
  const loaded: string[] = [];
  const failures: AppearanceFontLoadDiagnostic[] = [];
  const seen = new Set<string>();
  await Promise.all(
    requests.map(async (request) => {
      const font = descriptor(request);
      if (seen.has(font)) return;
      seen.add(font);
      const { promise: timeout, resolve } = Promise.withResolvers<typeof TIMEOUT>();
      const timer = setTimeout(() => resolve(TIMEOUT), timeoutMs);
      try {
        const result = await Promise.race([fontSet.load(font).then(() => null), timeout]);
        if (result === TIMEOUT) {
          failures.push({
            family: request.family,
            code: "font-load-timeout",
            message: m(
              msg`Appearance font '${{ family: request.family }}' exceeded the load timeout.`,
            ),
            recovery: m(
              msg("Check the font asset or network, then retry; fallback text remains available."),
            ),
          });
        } else {
          loaded.push(request.family);
        }
      } catch {
        failures.push({
          family: request.family,
          code: "font-load-failed",
          message: m(
            msg`Appearance font '${{ family: request.family }}' failed to load; using its fallback stack.`,
          ),
          recovery: m(
            msg("Check the font asset declaration, then retry; fallback text remains available."),
          ),
        });
      } finally {
        clearTimeout(timer);
      }
    }),
  );
  loaded.sort();
  failures.sort((left, right) => left.family.localeCompare(right.family));
  return { loaded, diagnostics: failures };
}

export class AppearanceFontLoadCache {
  readonly #entries = new Map<string, Promise<AppearanceFontLoadResult>>();

  load(
    requests: ReadonlyArray<AppearanceFontLoadRequest>,
    options: AppearanceFontLoadOptions = {},
  ): Promise<AppearanceFontLoadResult> {
    const key = requests
      .map(
        (request) => `${request.family}\u0000${request.style ?? ""}\u0000${request.weight ?? ""}`,
      )
      .sort()
      .join("\u0001");
    const cached = this.#entries.get(key);
    if (cached !== undefined) return cached;
    while (this.#entries.size >= MAX_CACHE_ENTRIES) {
      const oldest = this.#entries.keys().next().value;
      if (oldest === undefined) break;
      this.#entries.delete(oldest);
    }
    const pending = loadAppearanceFonts(requests, options).then(
      (result) => {
        if (result.diagnostics.length > 0) this.#entries.delete(key);
        return result;
      },
      (error: unknown) => {
        this.#entries.delete(key);
        throw error;
      },
    );
    this.#entries.set(key, pending);
    return pending;
  }

  clear(): void {
    this.#entries.clear();
  }
}
