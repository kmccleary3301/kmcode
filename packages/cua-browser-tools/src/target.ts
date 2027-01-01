import type { Locator, Page } from "playwright-core";

export interface TargetDescriptor {
  readonly target?: string | undefined;
  readonly selector?: string | undefined;
  readonly locator?: Locator | undefined;
  readonly element?: string | undefined;
}

export type TargetInput = string | Locator | TargetDescriptor;

export interface ResolvedTarget {
  readonly locator: Locator;
  readonly target: string;
  readonly element?: string | undefined;
}

export function isLocator(value: unknown): value is Locator {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.evaluate === "function" &&
    typeof candidate.count === "function" &&
    typeof candidate.first === "function"
  );
}

export function resolveTargetLocator(page: Page, input: TargetInput): ResolvedTarget {
  if (typeof input === "string") {
    return {
      locator: page.locator(input),
      target: input,
    };
  }

  if (isLocator(input)) {
    return {
      locator: input,
      target: input.toString(),
    };
  }

  if (input.locator) {
    return {
      locator: input.locator,
      target: input.target ?? input.selector ?? input.locator.toString(),
      ...(input.element !== undefined ? { element: input.element } : {}),
    };
  }

  const selector = input.selector ?? input.target;
  if (!selector) {
    throw new Error("Target must specify a selector string, target string, or Playwright Locator.");
  }

  return {
    locator: page.locator(selector),
    target: selector,
    ...(input.element !== undefined ? { element: input.element } : {}),
  };
}

export async function requireTargetLocator(
  page: Page,
  input: TargetInput,
  options?: { readonly timeoutMs?: number | undefined },
): Promise<ResolvedTarget> {
  const resolved = resolveTargetLocator(page, input);
  if (options?.timeoutMs !== undefined && options.timeoutMs > 0) {
    try {
      await resolved.locator.first().waitFor({
        state: "attached",
        timeout: options.timeoutMs,
      });
    } catch (error) {
      throw new Error(`Target element not found: ${resolved.target}`, { cause: error });
    }
    return resolved;
  }

  const count = await resolved.locator.count();
  if (count === 0) {
    throw new Error(`Target element not found: ${resolved.target}`);
  }
  return resolved;
}

export function assertChromiumPage(page: Page, featureName: string): void {
  const browser = page.context().browser();
  if (!browser) return;
  const browserName = browser.browserType().name();
  if (browserName !== "chromium") {
    throw new Error(
      `${featureName} is only supported in Chromium (current browser: ${browserName}).`,
    );
  }
}
